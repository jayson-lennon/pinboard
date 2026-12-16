//! The import slice: getting bytes into `pins/`.
//!
//! A port of `server.py`'s `_import`, `_import_path`, `_import_url` and `_hash_lookup`,
//! plus — on the same path, `&job=1` — the capture jobs in [`capture`]. The dispatch is the
//! Python's, keyed on which query key is present, with blank values kept so an empty
//! `?path=` picks its own branch and gets that branch's "missing" answer:
//!
//! | Method | Query                    | Handler                                  |
//! | ------ | ------------------------ | ---------------------------------------- |
//! | GET    | `hash=<sha256>`          | the de-dupe lookup (a miss is 200/null)  |
//! | GET    | `job=<id>`               | a job's status ([`capture`])              |
//! | GET    | `strip=<pins path>`      | where a video's thumbnail sheet stands    |
//! | GET    | `subs=<pins path>`       | where a video's subtitles stand           |
//! | POST   | `path=<local path>`      | copy a local file in by its path          |
//! | POST   | `url=<addr>&job=1`       | start a capture job ([`capture`])         |
//! | POST   | `url=<addr>`             | download a remote image                   |
//! | POST   | `sidecar[=&<video>]`     | a dropped subtitle file, as a video's sidecar |
//! | POST   | (otherwise)              | an upload: the body is the bytes          |
//!
//! Every writer lands in `pins/` through the host's writers, never anywhere else.
//!
//! Logging: each handler is one `debug` span naming the branch it took and what the branch
//! produced — the path written, the bytes, whether a file was already in the show. The
//! de-dupe lookup and the thumbnail-sheet start log beneath it. A status poll logs one
//! `trace` line with its answer, so at -vv a capture can be watched as the client sees it.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod capture;
mod fetch;
pub mod filmstrip;
mod probe;
pub mod subtitles;

use std::ffi::OsStr;
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use marked_path::MarkedPathAccess as _;
use pinboard_host::{Project, SliceHost, find_by_hash, json_error, write_pin};
use serde::Deserialize;
use tracing::instrument;

/// The slice's handler state: the project, the job table, the capture runner, the
/// thumbnail-sheet table, and where the server looks for `ffprobe` and `ffmpeg`.
#[derive(Clone)]
pub struct ImportState {
    project: Arc<Project>,
    jobs: Arc<capture::Jobs>,
    runner: Arc<dyn capture::CaptureRunner>,
    /// Where every video tool is looked up. `None` is the process's own `PATH`, which is
    /// what production wants; the tests pass a directory holding fakes, because
    /// `std::env::set_var` is `unsafe` on this edition and the crate forbids it.
    tool_path: Option<Arc<OsStr>>,
    /// Every video's thumbnail sheet, by pins path.
    strips: filmstrip::Strips,
    /// Every video's subtitles, by pins path.
    subs: subtitles::Subs,
}

impl ImportState {
    /// What `ffprobe` learned about a video file just landed in `pins/` — `None` for
    /// anything else, or when it cannot answer. One place decides what a "video file" is:
    /// by extension, the same way the front end's registry matches one.
    #[instrument(level = "debug", skip_all)]
    async fn video_of(&self, path: &str) -> Option<probe::VideoStream> {
        if !is_video_file(path) {
            tracing::debug!("not a video extension; no probe");
            return None;
        }
        let file = self.project.file_of(path)?;
        probe::probe_stream(&file, self.tool_path.as_deref()).await
    }

    /// Start the thumbnail sheet of a video just landed in `pins/` and say where it stands.
    ///
    /// The sheet is rendered off the request's path, so this answers at once. A file with no
    /// duration to spread thumbnails over gets no sheet and no job: there is nothing to
    /// render, and the reply must not promise one.
    #[instrument(level = "debug", skip_all)]
    async fn start_strip(
        &self,
        path: &str,
        video: Option<probe::VideoStream>,
    ) -> Option<serde_json::Value> {
        if !is_video_file(path) {
            return None;
        }
        let Some(video) = video.filter(|v| v.duration_s.is_some()) else {
            tracing::debug!("no duration to spread thumbnails over; no sheet");
            return Some(serde_json::json!({ "status": "none" }));
        };
        if let filmstrip::StripStatus::Done(geometry) =
            self.strips.lookup(&self.project, path).await
        {
            tracing::debug!(
                thumbs = geometry.count,
                "sheet already rendered; reusing it"
            );
            return Some(strip_done(path, &geometry));
        }
        self.strips.start(
            &self.project,
            path,
            self.tool_path.as_deref(),
            filmstrip::VideoFacts {
                duration_s: video.duration_s.unwrap_or(0.0),
                height_px: video.height_px,
                width_px: video.width_px,
            },
        );
        Some(serde_json::json!({ "status": "running" }))
    }
}

/// The `done` shape of a sheet on a reply: its path and its geometry, which is what the
/// player needs to cut one cell out of it.
fn strip_done(path: &str, geometry: &filmstrip::Geometry) -> serde_json::Value {
    serde_json::json!({
        "status": "done",
        "path": format!("{path}-strip.jpg"),
        "cols": geometry.cols,
        "rows": geometry.rows,
        "interval": geometry.interval,
        "count": geometry.count,
        "w": geometry.w,
        "h": geometry.h,
    })
}

/// The extensions the front end's video item claims. The server has no registry to ask —
/// it must not import the client's — so the list is repeated here, and only here.
const VIDEO_EXTS: [&str; 6] = ["mp4", "webm", "mov", "m4v", "ogv", "mkv"];

/// Whether a `pins/` path ends in one of [`VIDEO_EXTS`], case-insensitively.
fn is_video_file(path: &str) -> bool {
    let ext = path
        .rsplit_once('.')
        .map_or_else(String::new, |(_, e)| e.to_ascii_lowercase());
    VIDEO_EXTS.contains(&ext.as_str())
}

/// Mount `/import` for both methods, capturing through the real `single-file` CLI —
/// resolved from `PATH` here, once, as the Python resolved it at import.
pub fn activate(host: &mut SliceHost) {
    let runner = Arc::new(capture::SingleFile::detect(host.project()));
    activate_with(host, runner);
}

/// Mount `/import` with a capture runner of the caller's choosing. The composition root
/// passes the real one; the tests pass a fake so no browser runs.
pub fn activate_with(host: &mut SliceHost, runner: Arc<dyn capture::CaptureRunner>) {
    activate_with_probe(host, runner, None);
}

/// Mount `/import` with a capture runner and the `PATH` the frame-rate probe searches for
/// `ffprobe`. `None` is the process's own `PATH`. Only the tests pass a directory — one
/// holding a fake `ffprobe` — since `std::env::set_var` is `unsafe` and the crate forbids it.
pub fn activate_with_probe(
    host: &mut SliceHost,
    runner: Arc<dyn capture::CaptureRunner>,
    probe_path: Option<Arc<OsStr>>,
) {
    let state = ImportState {
        project: Arc::clone(host.project()),
        jobs: Arc::new(capture::Jobs::default()),
        runner,
        tool_path: probe_path,
        strips: filmstrip::Strips::default(),
        subs: subtitles::Subs::default(),
    };
    host.mount(
        axum::Router::new()
            .route("/import", axum::routing::post(post_import).get(get_import))
            .with_state(state)
            // An upload's body IS the dropped file, and axum refuses any `Bytes` body over
            // its 2 MB default before the handler runs. The Python read `Content-Length`
            // bytes with no cap, and the user drops files of hundreds of megabytes, so the
            // limit is off here — and only here: this is the one route that extracts `Bytes`.
            // The server is single-user and listens on loopback unless the user binds a
            // network address themselves; the request cap is not where a boundary would live.
            .layer(axum::extract::DefaultBodyLimit::disable()),
    );
}

/// Every key the Python's dispatch read, optional and blank-preserving (`keep_blank_values`):
/// `Some("")` is a key that was present and empty, `None` one that was absent.
#[derive(Debug, Default, Deserialize)]
pub struct ImportQuery {
    /// `name`: the file name for an upload, or a capture's exact output name.
    pub name: Option<String>,
    /// `path`: a local path to copy into `pins/`.
    pub path: Option<String>,
    /// `url`: a remote address to fetch.
    pub url: Option<String>,
    /// `hash`: a sha256 hex digest to look up among `pins/`.
    pub hash: Option<String>,
    /// `job`: a capture job id (GET) or `1` to start one (POST).
    pub job: Option<String>,
    /// `scripts=1`: keep the page's scripts for this one capture.
    pub scripts: Option<String>,
    /// `strip=<pins path>` (GET): where that video's thumbnail sheet stands.
    pub strip: Option<String>,
    /// `subs=<pins path>` (GET): where that video's subtitles stand.
    pub subs: Option<String>,
    /// `sidecar=<pins path of a video>` (POST): the body is a subtitle file the user
    /// dropped for that video. Present and blank, the server finds the one video in
    /// `pins/` with the file name's stem.
    pub sidecar: Option<String>,
}

/// The one `{"error": …}` shape with a detail, as the Python's `_json` sent it.
fn error(status: StatusCode, error: &str, detail: Option<String>) -> Response {
    let body = match detail {
        Some(detail) => serde_json::json!({ "error": error, "detail": detail }),
        None => serde_json::json!({ "error": error }),
    };
    json_error(status, &body)
}

/// The one `{"path": …, "bytes": …}` success shape, plus `"fps"` when the file is a video
/// `ffprobe` could read. The Python's reply had two keys; the third is the one deliberate
/// addition of the port, and it is present only when there is a rate to carry.
fn written(
    path: &str,
    bytes: usize,
    video: Option<probe::VideoStream>,
    strip: Option<serde_json::Value>,
) -> Response {
    let mut body = serde_json::Map::new();
    body.insert("path".into(), serde_json::json!(path));
    body.insert("bytes".into(), serde_json::json!(bytes));
    add_rate(&mut body, video.and_then(|v| v.rate));
    if let Some(strip) = strip {
        body.insert("strip".into(), strip);
    }
    axum::Json(body).into_response()
}

/// Put the frame rate on a reply, under `"fps"`, only when there is one.
fn add_rate(body: &mut serde_json::Map<String, serde_json::Value>, fps: Option<probe::FrameRate>) {
    if let Some(rate) = fps {
        body.insert("fps".into(), serde_json::json!(rate.per_second()));
    }
}

/// `GET /import`: the hash lookup, or a job's status when `job` is present. Never reads a
/// body — a POST with an empty body sends no `Content-Length` and would deadlock on one.
async fn get_import(State(state): State<ImportState>, Query(q): Query<ImportQuery>) -> Response {
    // The status reads are polls (their access-log line is trace), so their one line of
    // substance is trace too: at -vv a capture can be followed as the client sees it.
    if let Some(job) = &q.job {
        let (response, status) = capture::job_status(&state.jobs, &q);
        tracing::trace!(job = job.trim(), status, "job status");
        return response;
    }
    if let Some(path) = &q.strip {
        let (response, status) = strip_status(&state, path).await;
        tracing::trace!(strip = path, status, "strip status");
        return response;
    }
    if let Some(path) = &q.subs {
        let (response, status) = subs_status(&state, path).await;
        tracing::trace!(subs = path, status, "subs status");
        return response;
    }
    hash_lookup(&state, &q).await
}

/// `GET /import?subs=<pins path>`: where that video's subtitles stand, by pins path and
/// never by a job id, so a reload, a remount, or a second drop of the same file all learn it
/// the same way. The first ask is what starts the extraction, so a video dropped before this
/// existed and a de-duplicated re-drop are covered with no button. A path that is not a video
/// in `pins/` is `none`, never an error: the client stops asking.
/// Also the `"status"` the reply carries, for the log line.
async fn subs_status(state: &ImportState, path: &str) -> (Response, &'static str) {
    let inside_pins = pinboard_host::stored_path(path).is_some();
    let status = if inside_pins && is_video_file(path) {
        state
            .subs
            .status(state.project.as_ref(), path, state.tool_path.as_deref())
            .await
    } else {
        subtitles::SubsStatus::None
    };
    let (subs, status) = match status {
        subtitles::SubsStatus::Running => (serde_json::json!({ "status": "running" }), "running"),
        subtitles::SubsStatus::Done(path) => (
            serde_json::json!({ "status": "done", "path": path }),
            "done",
        ),
        subtitles::SubsStatus::None => (serde_json::json!({ "status": "none" }), "none"),
    };
    (
        axum::Json(serde_json::json!({ "subs": subs })).into_response(),
        status,
    )
}

/// `GET /import?strip=<pins path>`: where that video's thumbnail sheet stands, by pins
/// path and never by a job id, so a reload, a remount, or a second drop of the same file all
/// learn it the same way. A path that is not a video in `pins/` is `none`, never an error:
/// the client stops asking, exactly as it does for a render that failed.
/// Also the `"status"` the reply carries, for the log line.
async fn strip_status(state: &ImportState, path: &str) -> (Response, &'static str) {
    let inside_pins = pinboard_host::stored_path(path).is_some();
    let status = if inside_pins && is_video_file(path) {
        state.strips.lookup(&state.project, path).await
    } else {
        filmstrip::StripStatus::None
    };
    let (strip, status) = match status {
        filmstrip::StripStatus::Running => (serde_json::json!({ "status": "running" }), "running"),
        filmstrip::StripStatus::Done(geometry) => (strip_done(path, &geometry), "done"),
        filmstrip::StripStatus::None => (serde_json::json!({ "status": "none" }), "none"),
    };
    (
        axum::Json(serde_json::json!({ "strip": strip })).into_response(),
        status,
    )
}

/// `POST /import`: the Python's dispatch order.
#[instrument(
    level = "debug",
    skip_all,
    fields(body_bytes = body.len(), by = tracing::field::Empty)
)]
async fn post_import(
    State(state): State<ImportState>,
    Query(q): Query<ImportQuery>,
    body: Bytes,
) -> Response {
    // The hash on a POST is ignored: a POST is an upload.
    if let Some(path) = &q.path {
        tracing::Span::current().record("by", "path");
        tracing::debug!("import by path");
        return import_path(&state, path).await;
    }
    if q.url.is_some() && q.job.is_some() {
        tracing::Span::current().record("by", "capture job");
        tracing::debug!("import by capture job");
        return capture::start_job(&state, &q);
    }
    if let Some(url) = &q.url {
        tracing::Span::current().record("by", "image url");
        tracing::debug!("import by image url");
        return import_url(&state, url).await;
    }
    if let Some(video) = &q.sidecar {
        tracing::Span::current().record("by", "sidecar");
        tracing::debug!("import as a video's sidecar");
        return import_sidecar(&state, video, &q, body).await;
    }
    let name = q.name.as_deref().unwrap_or("");
    tracing::Span::current().record("by", "upload");
    tracing::debug!(name, "import by upload");
    // The body IS the dropped file and it is moved onto the blocking pool, not copied.
    match write_pin(&state.project, name, body.to_vec()).await {
        Some((path, bytes)) => written_with_strip(&state, &path, bytes).await,
        None => error(StatusCode::BAD_REQUEST, "missing filename", None),
    }
    .into_response()
}

/// `POST /import?sidecar=<video>&name=<file>`: a subtitle file the user dropped, written
/// as that video's sidecar under the exact `<video>.srt` name, replacing whatever sat
/// there. With `sidecar` present and blank the video is not named: the one video in
/// `pins/` whose stem matches the dropped file's is found, and 404 (no video) or 409
/// (several) names the dropped file when the match is not unique — so the client can say
/// why in a toast and nothing is written. The reply is the usual `{"path", "bytes"}`.
#[instrument(level = "debug", skip_all, fields(video = tracing::field::Empty))]
async fn import_sidecar(
    state: &ImportState,
    video: &str,
    q: &ImportQuery,
    body: Bytes,
) -> Response {
    let video = match target_video(state, video, q.name.as_deref().unwrap_or("")).await {
        Ok(video) => video,
        Err(response) => return response,
    };
    tracing::Span::current().record("video", &video);
    let Some(sidecar) = subtitles::store_sidecar(&state.project, &video, body.to_vec()).await
    else {
        return error(StatusCode::BAD_REQUEST, "missing filename", None);
    };
    state.subs.note_stored(&video, &sidecar);
    written(&sidecar, body.len(), None, None)
}

/// The `pins/` path of the video a dropped subtitle file is for: the one the request
/// names, checked to be a video in `pins/`; or, when it names none, the one video in
/// `pins/` whose stem matches the dropped file's. `Err` is the refusal, already a response.
async fn target_video(state: &ImportState, video: &str, dropped: &str) -> Result<String, Response> {
    if !video.trim().is_empty() {
        let stored = pinboard_host::stored_path(video)
            .filter(|_| is_video_file(video))
            .map(|stored| stored.to_string_lossy().replace('\\', "/"));
        return stored.ok_or_else(|| error(StatusCode::BAD_REQUEST, "not a video in pins", None));
    }
    let Some(stem) = stem_of(dropped.trim()) else {
        return Err(error(StatusCode::BAD_REQUEST, "missing filename", None));
    };
    match subtitles::videos_with_stem(&state.project, &stem)
        .await
        .as_slice()
    {
        [] => Err(error(
            StatusCode::NOT_FOUND,
            "no video with that name",
            None,
        )),
        [one] => Ok(one.clone()),
        _ => Err(error(
            StatusCode::CONFLICT,
            "several videos with that name",
            None,
        )),
    }
}

/// A file name up to its last dot, lowercased — `movie.srt` → `movie`. `None` when the name
/// has no extension or nothing before it.
fn stem_of(name: &str) -> Option<String> {
    let (stem, _) = name.rsplit_once('.')?;
    (!stem.is_empty()).then(|| stem.to_lowercase())
}

/// `GET /import?hash=<sha256>`: the de-dupe lookup. A bad digest is 400; a miss is 200 with
/// a null path, never a 404 — Chromium logs every 404 as a console error, and a first-time
/// import is always a miss. The scan itself is off the request thread (see `find_by_hash`).
///
/// A hit carries the file's frame rate and the state of its thumbnail sheet too, exactly as
/// a fresh upload would: the client never uploads the bytes again for a file already in
/// `pins/`, so this reply is the only place a second drop of the same video can learn them.
#[instrument(level = "debug", skip_all)]
async fn hash_lookup(state: &ImportState, q: &ImportQuery) -> Response {
    let digest = q.hash.as_deref().unwrap_or("").trim().to_lowercase();
    if !is_sha256(&digest) {
        tracing::debug!("not a sha256 digest");
        return error(StatusCode::BAD_REQUEST, "bad hash", None);
    }
    let Some(path) = find_by_hash(&state.project, &digest).await else {
        return axum::Json(serde_json::json!({ "path": serde_json::Value::Null })).into_response();
    };
    let video = state.video_of(&path).await;
    let strip = state.start_strip(&path, video).await;
    let mut body = serde_json::Map::new();
    body.insert("path".into(), serde_json::json!(path));
    add_rate(&mut body, video.and_then(|v| v.rate));
    if let Some(strip) = strip {
        body.insert("strip".into(), strip);
    }
    axum::Json(body).into_response()
}

/// Exactly 64 hex characters, the Python's `HASH_RE`.
fn is_sha256(digest: &str) -> bool {
    digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `POST /import?path=<local path>`: copy a file from a path pasted from a file manager,
/// which the browser cannot read. Only a regular file is taken: a missing path is 404 and
/// anything else — a directory, a relative path — is 400, so the browser treats a failed
/// path as plain text and never shows an item for it. A leading `~` expands.
#[instrument(level = "debug", skip_all)]
async fn import_path(state: &ImportState, path: &str) -> Response {
    if path.is_empty() {
        return error(StatusCode::BAD_REQUEST, "missing path", None);
    }
    let full = expand_user(path, std::env::var("HOME").ok().as_deref());
    let Ok(full) = marked_path::MarkedPathBuf::<marked_path::Absolute>::new(full) else {
        tracing::debug!("relative path refused");
        return error(StatusCode::BAD_REQUEST, "path must be absolute", None);
    };
    // stat, not read: a directory answers 400 before any bytes are touched.
    let Ok(meta) = tokio::fs::metadata(&full).await else {
        tracing::debug!(path = %full, "no such file");
        return error(StatusCode::NOT_FOUND, "not found", None);
    };
    if !meta.is_file() {
        tracing::debug!(path = %full, "not a regular file");
        return error(StatusCode::BAD_REQUEST, "not a regular file", None);
    }
    tracing::debug!(path = %full, bytes = meta.len(), "reading local file");
    // A pasted path can be any size of file; the read is a whole-file blocking read and
    // belongs on the pool, not on a worker. The name is taken first: the closure consumes
    // the path.
    let name = data_name(&full);
    let read = tokio::task::spawn_blocking(move || std::fs::read(full.as_path())).await;
    let Ok(Ok(data)) = read else {
        return error(StatusCode::NOT_FOUND, "not found", None);
    };
    match write_pin(&state.project, &name, data).await {
        Some((path, bytes)) => written_with_strip(state, &path, bytes).await,
        None => error(StatusCode::BAD_REQUEST, "missing filename", None),
    }
}

/// The reply for a file just landed in `pins/`: its rate and, for a video, where its
/// thumbnail sheet stands. The sheet's render is started here and runs off the request.
#[instrument(level = "debug", skip_all)]
async fn written_with_strip(state: &ImportState, path: &str, bytes: usize) -> Response {
    let video = state.video_of(path).await;
    let strip = state.start_strip(path, video).await;
    written(path, bytes, video, strip)
}

/// The pasted path's file name — what the file is called under pins/. Read before the path
/// is moved into the blocking closure, since the closure consumes it.
fn data_name(full: &marked_path::MarkedPathBuf<marked_path::Absolute>) -> String {
    full.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

/// `os.path.expanduser` for a leading `~`: the home directory replaces it. No `~user`
/// lookup — the Python's did one, but no pinboard user pastes another account's home. The
/// home is a parameter so the expansion is pure and testable without touching the process
/// environment (`std::env::set_var` is `unsafe` on edition 2024, and this crate forbids
/// `unsafe`).
fn expand_user(path: &str, home: Option<&str>) -> std::path::PathBuf {
    match (path.strip_prefix("~/"), path == "~") {
        (Some(rest), _) => home.map_or_else(
            || path.into(),
            |home| std::path::Path::new(&home).join(rest),
        ),
        (None, true) => home.map_or_else(|| path.into(), std::path::PathBuf::from),
        _ => std::path::PathBuf::from(path),
    }
}

/// The user agent the Python sent on every outbound request.
pub const USER_AGENT: &str = "pinboard";

/// A remote image larger than this is refused rather than written into the project.
pub const MAX_DOWNLOAD: usize = 50 * 1024 * 1024;

/// The probe's request timeout.
pub const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// `POST /import?url=<addr>`: a remote image named in pasted HTML, fetched once so the board
/// never needs the network again. Only http(s) is fetched, only an image reply is kept, and
/// the reply's status is the Python's: 400 for a scheme, 415 for a non-image, 502 for a
/// fetch that failed (with the status or the error as `detail`), 413 over the limit.
#[instrument(level = "debug", skip_all)]
async fn import_url(state: &ImportState, url: &str) -> Response {
    if !is_http(url) {
        tracing::debug!("not http(s); not fetched");
        return error(StatusCode::BAD_REQUEST, "unsupported scheme", None);
    }
    let (ctype, data) = match fetch::fetch(url, "image/*").await.into_image_result() {
        Ok(ok) => ok,
        Err((status, body)) => return json_error(status, &body),
    };
    if !ctype.starts_with("image/") {
        tracing::debug!(%ctype, "reply is not an image; dropped");
        return error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "not an image", None);
    }
    let name = url_filename(url, &ctype, None);
    // A fetched URL is an image or nothing (above), so there is never a frame rate to probe
    // and never a thumbnail sheet to render.
    match write_pin(&state.project, &name, data).await {
        Some((path, bytes)) => written(&path, bytes, None, None),
        None => error(StatusCode::BAD_REQUEST, "missing filename", None),
    }
}

/// http:// or https://, case-insensitively.
fn is_http(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// The extension a downloaded image gets when its URL carries none: the MIME type's, or
/// `.img` for an image type the Python's table did not know.
pub fn image_ext(ctype: &str) -> &'static str {
    match ctype {
        "image/png" => ".png",
        "image/jpeg" => ".jpg",
        "image/gif" => ".gif",
        "image/webp" => ".webp",
        "image/avif" => ".avif",
        "image/svg+xml" => ".svg",
        "image/bmp" => ".bmp",
        _ => ".img",
    }
}

/// The `pins/` file name for a downloaded file: the URL's last path segment (query and
/// fragment dropped, sanitised), with the type's extension appended when the segment has
/// none — so the registry matches it by extension exactly as it would a dropped file.
pub fn url_filename(url: &str, ctype: &str, exts: Option<&dyn Fn(&str) -> &'static str>) -> String {
    let path = url
        .split('#')
        .next()
        .unwrap_or(url)
        .split('?')
        .next()
        .unwrap_or(url);
    let seg = path
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("image");
    let seg = pinboard_host::sanitize(seg).unwrap_or_else(|| "image".into());
    if has_extension(&seg) {
        seg
    } else {
        let ext = exts.map_or_else(|| image_ext(ctype), |table| table(ctype));
        format!("{seg}{ext}")
    }
}

/// `os.path.splitext(seg)[1]` non-empty: a dot after the first character.
fn has_extension(seg: &str) -> bool {
    seg.rfind('.').is_some_and(|i| i > 0)
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;

    use super::expand_user;

    #[rstest]
    #[case("~/tilde-file.txt", Some("/home/u"), "/home/u/tilde-file.txt")]
    #[case("~", Some("/home/u"), "/home/u")]
    #[case("/abs/file.txt", Some("/home/u"), "/abs/file.txt")]
    #[case("~/tilde-file.txt", None, "~/tilde-file.txt")]
    fn import_path_expands_a_leading_tilde(
        #[case] path: &str,
        #[case] home: Option<&str>,
        #[case] expected: &str,
    ) {
        // Given a pasted path and a HOME.
        // When expanding it.
        let full = expand_user(path, home);

        // Then a leading ~ is the home directory; anything else is itself.
        assert_eq!(full, std::path::PathBuf::from(expected));
    }
}
