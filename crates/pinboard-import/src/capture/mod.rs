//! The capture jobs: a pasted web address becomes a file in `pins/`, in the background.
//!
//! A capture takes seconds to a minute — headless Chromium loading and serialising a page —
//! so it runs as a task and the client polls. The job table is a dict under a lock: a
//! finished job is handed out once and then dropped, so the table never grows past the jobs
//! in flight.
//!
//! The `single-file` CLI is behind [`CaptureRunner`], so the tests can replace it. The real
//! runner spawns the CLI; the tests inject a fake. The e2e tier is the only place the real
//! one runs.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

mod options;
mod probe;
mod repair;
mod runner;

use marked_path::MarkedPathAccess as _;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::ImportQuery;
use axum::http::StatusCode;
use axum::response::IntoResponse as _;
use axum::response::Response;
use pinboard_host::{Project, json_error, write_pin_exact};
use serde_json::json;
use tracing::Instrument as _;

pub use options::{default_capture, load_capture_options, resolve_chromium};
pub use probe::{Kind, probe};
pub use repair::unescape_script_bodies;
pub use runner::{CaptureRunner, SingleFile};

/// A job's result as the client reads it: `running`, `done` with the file, or `error`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Job {
    /// Still running; answered any number of times.
    Running,
    /// Finished; answered once, then the job is forgotten.
    Done {
        /// The project-relative path that was written.
        path: String,
        /// `page` for a SingleFile capture, `file` for a download.
        kind: String,
        /// The Content-Type the file was classified as.
        ctype: String,
    },
    /// Failed; answered once, then the job is forgotten.
    Error(String),
}

impl Job {
    /// The JSON sent for this job.
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            Self::Running => json!({ "status": "running" }),
            Self::Done { path, kind, ctype } => {
                json!({ "status": "done", "path": path, "kind": kind, "type": ctype })
            }
            Self::Error(error) => json!({ "status": "error", "error": error }),
        }
    }

    fn is_finished(&self) -> bool {
        !matches!(self, Self::Running)
    }
}

/// The job table: every job in flight, behind one lock.
#[derive(Default)]
pub struct Jobs {
    table: Mutex<HashMap<String, Job>>,
}

impl Jobs {
    /// Lock the table. A poisoned lock means another job's thread panicked while holding
    /// it; the table is a plain map, so carrying on under the poison is safe and better than
    /// taking every job down with it.
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Job>> {
        self.table
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Insert a running job and return the id it will be answered under. `Err` only when the
    /// OS RNG refuses, which is a machine out of entropy and not a client's fault.
    fn insert_running(&self) -> Result<String, String> {
        let id = new_job_id()?;
        self.lock().insert(id.clone(), Job::Running);
        Ok(id)
    }

    /// A job's status. A finished job is removed by the read, so it is answered exactly once;
    /// after that the id is unknown.
    fn take(&self, id: &str) -> Option<Job> {
        let mut table = self.lock();
        match table.get(id) {
            Some(job) if job.is_finished() => table.remove(id),
            Some(job) => Some(job.clone()),
            None => None,
        }
    }

    fn finish(&self, id: &str, job: Job) {
        self.lock().insert(id.to_owned(), job);
    }
}

/// `secrets.token_hex(8)`: 16 hex characters from the OS RNG.
fn new_job_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|error| format!("the OS RNG refused: {error}"))?;
    Ok(hex(&bytes))
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
            let _ = write!(out, "{b:02x}");
            out
        })
}

/// `POST /import?url=<addr>&job=1`: start a capture and answer `{"job": "<id>"}` at once.
/// A non-http(s) scheme is 400 before any job exists.
pub fn start_job(state: &crate::ImportState, q: &ImportQuery) -> Response {
    let Some(url) = &q.url else {
        return json_error(
            StatusCode::BAD_REQUEST,
            &json!({ "error": "unsupported scheme" }),
        );
    };
    if !is_http(url) {
        return json_error(
            StatusCode::BAD_REQUEST,
            &json!({ "error": "unsupported scheme" }),
        );
    }
    let name = q
        .name
        .as_deref()
        .filter(|n| !n.is_empty())
        .map(str::to_owned);
    let scripts = q.scripts.as_deref() == Some("1");
    let Ok(id) = state.jobs.insert_running() else {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            &json!({ "error": "the OS RNG refused" }),
        );
    };
    let project = Arc::clone(&state.project);
    let runner = Arc::clone(&state.runner);
    let jobs = Arc::clone(&state.jobs);
    let logged = JobLog::new(&id);
    let task_log = logged.clone();
    let task_url = url.clone();
    let task_id = id.clone();
    // The job's own span, named for the job, so every phase line beneath it prints under
    // one heading at -v. It is detached from the request's span on purpose: the request
    // ends at the 200, and the work outlives it.
    let job_span = tracing::debug_span!(
        target: "pinboard_import::capture::job",
        parent: None,
        "capture job",
        job = logged.id(),
        url,
        name = name.as_deref().unwrap_or(""),
        scripts,
    );
    tokio::spawn(
        async move {
            let job = run_job(
                &task_log,
                &task_id,
                &project,
                runner.as_ref(),
                &task_url,
                name.as_deref(),
                scripts,
            )
            .await;
            jobs.finish(&task_id, job);
        }
        .instrument(job_span),
    );
    tracing::info!(job = logged.id(), url, "capture start");
    axum::Json(json!({ "job": id })).into_response()
}

/// `GET /import?job=<id>`: what became of it. A finished job is answered once, then 404.
/// Also the `"status"` the reply carries, for the caller's log line.
pub fn job_status(jobs: &Arc<Jobs>, q: &ImportQuery) -> (Response, &'static str) {
    let id = q.job.as_deref().unwrap_or("").trim();
    match jobs.take(id) {
        Some(job) => {
            let status = match &job {
                Job::Running => "running",
                Job::Done { .. } => "done",
                Job::Error(_) => "error",
            };
            (axum::Json(job.to_json()).into_response(), status)
        }
        None => (
            json_error(StatusCode::NOT_FOUND, &json!({ "error": "unknown job" })),
            "unknown",
        ),
    }
}

fn is_http(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// The job id a phase line is logged under: its first eight characters. Every line of one
/// job carries it, so a user watching the terminal can tell one capture's phases from
/// another's.
#[derive(Clone)]
pub struct JobLog(String);

impl JobLog {
    fn new(id: &str) -> Self {
        Self(id.chars().take(8).collect())
    }

    fn id(&self) -> &str {
        &self.0
    }
}

/// The body of a job: decide what the URL is, fetch it accordingly, and return the outcome.
/// Every failure is one line on the console and an error job; nothing here panics.
async fn run_job(
    log: &JobLog,
    id: &str,
    project: &Project,
    runner: &dyn CaptureRunner,
    url: &str,
    name: Option<&str>,
    scripts: bool,
) -> Job {
    let started = std::time::Instant::now();
    match run_job_inner(log, id, project, runner, url, name, scripts).await {
        Ok(job) => {
            if let Job::Done { path, .. } = &job {
                // The size on disk ("497 B, 2.1s"): the caller learns what landed without
                // opening the file.
                let bytes = project
                    .file_of(path)
                    .map_or(0, |p| p.metadata().map_or(0, |m| m.len()));
                tracing::info!(
                    job = log.id(),
                    elapsed = ?started.elapsed(),
                    path,
                    bytes,
                    "capture done",
                );
            }
            job
        }
        Err(error) => {
            tracing::info!(job = log.id(), elapsed = ?started.elapsed(), %error, "capture failed");
            Job::Error(error)
        }
    }
}

async fn run_job_inner(
    log: &JobLog,
    id: &str,
    project: &Project,
    runner: &dyn CaptureRunner,
    url: &str,
    name: Option<&str>,
    scripts: bool,
) -> Result<Job, String> {
    let (kind, ctype) = probe(url).await?;
    tracing::info!(job = log.id(), kind = as_str(kind), %ctype, "capture probing");
    let (mut opts, configured) = load_capture_options(project);
    if scripts {
        // The item's own choice for this one capture; the options file stays the base.
        opts.insert("blockScripts".into(), json!(false));
    }
    // `$CHROME_PATH` is read here, at job start, so a changed environment is honoured
    // without a restart.
    let chrome_path = std::env::var("CHROME_PATH").ok().filter(|p| !p.is_empty());
    let executable = resolve_chromium(configured, chrome_path)?;
    let block_scripts = opts
        .get("blockScripts")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    match kind {
        Kind::Page => {
            tracing::info!(
                job = log.id(),
                scripts = if block_scripts { "blocked" } else { "kept" },
                "capture running single-file"
            );
            tracing::debug!(
                job = log.id(),
                chromium = executable.as_deref().unwrap_or(""),
                "single-file starting",
            );
            let before = std::time::Instant::now();
            // The directory the CLI's `$TMPDIR` points at for this one capture. Made here,
            // after every early return above, and removed below whatever the runner answers,
            // so a job that never spawns the CLI leaves nothing and one that ends badly
            // leaves no more than one that ends well. Named for the job: two captures in one
            // project at once never share it. A dot-name, so the static server treats it as
            // infrastructure and never serves a file out of it.
            let html = capture_page(log, id, runner, url, &opts, executable.as_deref()).await?;
            tracing::debug!(
                job = log.id(),
                bytes = html.len(),
                elapsed_ms = before.elapsed().as_millis() as u64,
                "single-file returned",
            );
            if html.trim().is_empty() {
                return Err("empty capture".into());
            }
            // A re-download that would overwrite a PDF item's file with a page (the site now
            // serves HTML where the PDF was) is refused, not written.
            if name.is_some_and(|n| n.to_ascii_lowercase().ends_with(".pdf")) {
                return Err("not a PDF".into());
            }
            let fname = name.map_or_else(|| page_filename(url, &html), str::to_owned);
            // The CLI escapes every `</` in a classic script body, which breaks a regex
            // literal ending in `<`; the file is repaired before it is written, so the
            // capture shows the page a browser shows. With scripts blocked the CLI has
            // emptied every body, so what it printed is written exactly. The page's name and
            // title come from the CLI's bytes and are unaffected by the repair.
            let html = if block_scripts {
                html
            } else {
                unescape_script_bodies(&html).into_owned()
            };
            let (path, _) = write_pin_exact(project, &fname, html.into_bytes())
                .await
                .ok_or("missing filename")?;
            Ok(Job::Done {
                path,
                kind: "page".into(),
                ctype: "text/html".into(),
            })
        }
        Kind::File => {
            let data = download(url).await?;
            // The .pdf rule trusts the suffix; the bytes are inspected afterwards, as Zotero does.
            if name.is_some_and(|n| n.to_ascii_lowercase().ends_with(".pdf"))
                && !data.starts_with(b"%PDF-")
            {
                return Err("not a PDF".into());
            }
            let fname = name.map_or_else(
                || crate::url_filename(url, &ctype, Some(&file_ext)),
                str::to_owned,
            );
            let (path, _) = write_pin_exact(project, &fname, data)
                .await
                .ok_or("missing filename")?;
            Ok(Job::Done {
                path,
                kind: "file".into(),
                ctype,
            })
        }
    }
}

/// Run the CLI for one page capture and return its HTML. The capture's scratch directory
/// — `<tmpdir>/pb-<job>` — is made here, after every early return the job has taken above,
/// and removed here whatever the runner answers, so a job that never spawns the CLI leaves
/// nothing and one that ends badly leaves no more than one that ends well. Named for the
/// job: two captures at once never share it.
///
/// It lives in the OS temp dir and NOT under the project, and its name is short on
/// purpose: Chromium binds its singleton as an AF_UNIX socket at
/// `<TMPDIR>/org.chromium.Chromium.XXXXXX/SingletonSocket`, the kernel caps that path at
/// 108 bytes, and Chromium's own part of it is a fixed 55. A scratch under a project folder
/// spent the project's whole path on that budget, and a capture from a project more than a
/// few folders deep died with "The browser exited unexpectedly". `/tmp/pb-<16 hex>` leaves
/// over thirty bytes to spare whatever the project is called or where it lives. Named from
/// the job's FULL id, not the eight characters the log shows: the log's is for a person to
/// match lines by, and a scratch name has to be unique across every job there has ever been.
async fn capture_page(
    log: &JobLog,
    id: &str,
    runner: &dyn CaptureRunner,
    url: &str,
    opts: &serde_json::Map<String, serde_json::Value>,
    executable: Option<&str>,
) -> Result<String, String> {
    let scratch = std::env::temp_dir().join(format!("pb-{id}"));
    let scratch = scratch.as_path();
    tokio::fs::create_dir_all(scratch)
        .await
        .map_err(|error| format!("could not create the capture's scratch directory: {error}"))?;
    let answer = runner.capture(url, opts, executable, scratch).await;
    // A removal that fails is one line, never a failed capture: the page is in hand, and
    // a leftover directory under pins/ is a smaller harm than a capture lost to
    // housekeeping. A directory that is already gone is not a failure.
    let removed = tokio::fs::remove_dir_all(scratch).await;
    if let Err(error) = removed
        && tokio::fs::try_exists(scratch).await.unwrap_or(true)
    {
        tracing::warn!(
            job = log.id(),
            path = %scratch.display(),
            %error,
            "could not remove the capture's scratch directory"
        );
    }
    answer
}

fn as_str(kind: Kind) -> &'static str {
    match kind {
        Kind::Page => "page",
        Kind::File => "file",
    }
}

/// The extension a downloaded file gets when its URL carries none: the MIME type's, or
/// `.img`.
pub fn file_ext(ctype: &str) -> &'static str {
    match ctype {
        "image/png" => ".png",
        "image/jpeg" => ".jpg",
        "image/gif" => ".gif",
        "image/webp" => ".webp",
        "image/avif" => ".avif",
        "image/svg+xml" => ".svg",
        "image/bmp" => ".bmp",
        "application/pdf" => ".pdf",
        "video/mp4" => ".mp4",
        "video/webm" => ".webm",
        "video/ogg" => ".ogv",
        "video/quicktime" => ".mov",
        "video/x-matroska" => ".mkv",
        "audio/mpeg" => ".mp3",
        "audio/ogg" => ".ogg",
        "audio/wav" | "audio/x-wav" => ".wav",
        "audio/webm" => ".weba",
        "audio/mp4" => ".m4a",
        "audio/aac" => ".aac",
        "audio/flac" => ".flac",
        _ => ".img",
    }
}

/// The bytes at `url`, bounded, as one line on failure. The probe already named the type;
/// the download's own reply is what is kept.
async fn download(url: &str) -> Result<Vec<u8>, String> {
    crate::fetch::fetch(url, "*/*")
        .await
        .into_job_result()
        .map(|(_, data)| data)
}

/// `<title>…</title>`, case-insensitive, across lines. Compiled once; the one `expect` is at
/// initialisation, where the test suite would catch a pattern that does not compile.
#[expect(
    clippy::expect_used,
    reason = "a static regex that does not compile is a bug the tests catch"
)]
static TITLE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(r"(?is)<title[^>]*>(.*?)</title>").expect("a static pattern")
});

/// The `pins/` name of a captured page: its `<title>`, else the host, else `page`,
/// sanitised, cut to 80 characters, `.html`.
pub fn page_filename(url: &str, html: &str) -> String {
    let title = TITLE
        .captures(html)
        .and_then(|c| c.get(1))
        .map(|m| collapse_ws(m.as_str()))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| host_of(url));
    let safe = pinboard_host::sanitize(&title).unwrap_or_else(|| "page".into());
    let cut: String = safe.chars().take(80).collect();
    format!("{cut}.html")
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn host_of(url: &str) -> String {
    let after_scheme = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() {
        "page".into()
    } else {
        host.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use rstest::rstest;

    use super::file_ext;

    #[rstest]
    #[case::matroska("video/x-matroska", ".mkv")]
    #[case::unknown("video/x-nothing", ".img")]
    fn file_ext_names_the_extension_for_the_type_or_falls_back_to_img(
        #[case] ctype: &str,
        #[case] expected: &str,
    ) {
        // Given a downloaded file whose address carries no extension, reported with this type.
        // When naming the extension it is saved under.
        let ext = file_ext(ctype);

        // Then it is the table's answer for the type, or `.img` for a type it does not know.
        assert_eq!(ext, expected);
    }
}
