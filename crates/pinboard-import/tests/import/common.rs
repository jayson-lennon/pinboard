//! Shared arrangement for the import slice's tests: a scratch project, the slice's router
//! driven in-process, a fake capture runner, and a tiny "web" on a loopback socket.
//!
//! The server under test is the slice's own router through `oneshot` (no socket, no
//! process), the runner is injected through `activate_with`, and only the fake remote —
//! which the probe and the download must actually reach over TCP — is a real listener.

use std::ffi::OsStr;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use axum::response::Response;
use http_body_util::BodyExt;
use pinboard_host::{Project, SliceHost};
use serde_json::Value;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

/// One call the fake runner received: `(url, options, executable, scratch)`. `scratch` is
/// the directory the job made for the CLI's `$TMPDIR`, and whether it was still there when
/// the runner ran is what the scratch tests read from it.
pub type RunnerCall = (
    String,
    serde_json::Map<String, Value>,
    Option<String>,
    std::path::PathBuf,
);
/// One request the fake web received: `(method, path-with-query)`.
pub type WebRequest = (String, String);

/// The HTML the fake web serves at `/page`, with a title a capture is asserted to find.
pub const PAGE: &[u8] = b"<html><head><title>Job Page</title></head><body>hi</body></html>";

/// The bytes served at `/pic.png`: the PNG signature, then filler.
pub const PAGE_PNG: &[u8] = b"\x89PNG fake but labelled";

/// The slice's router over a scratch project, with the static and board slices mounted
/// too so a test can read a file back through `GET` or seed a board through `/save`.
pub struct Serve {
    pub dir: TempDir,
    pub router: Router,
}

impl Serve {
    /// A scratch project with the slice mounted over a [`FakeRunner`], and the handles to
    /// read that runner's calls, steer its answer, and hand its request log to the web.
    pub fn fake() -> (Self, Handles) {
        Self::with_tool_path(None)
    }

    /// A scratch project whose video tools — `ffprobe` and `ffmpeg` — are searched for on
    /// `tool_path` (`None` is the process's own `PATH`). Mounted over a [`FakeRunner`]
    /// exactly as [`Serve::fake`]. The tests pass a directory holding fakes, since
    /// `std::env::set_var` is `unsafe` and the crate forbids it.
    pub fn with_tool_path(tool_path: Option<Arc<OsStr>>) -> (Self, Handles) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let calls = Arc::default();
        let runner_result = Arc::new(Mutex::new(Ok(DEFAULT_FAKE_PAGE.into())));
        let requests = Arc::default();
        let runner = Arc::new(FakeRunner {
            calls: Arc::clone(&calls),
            result: Arc::clone(&runner_result),
        });
        let mut host = SliceHost::new(project);
        pinboard_static::activate(&mut host);
        pinboard_board::activate(&mut host);
        pinboard_import::activate_with_probe(&mut host, runner, tool_path);
        let serve = Self {
            dir,
            router: host.finish(),
        };
        let handles = Handles {
            requests,
            calls,
            runner_result,
        };
        (serve, handles)
    }

    /// A project at `dir` with the slice mounted over `runner` of the caller's choosing.
    pub fn with_dir_and_runner(
        dir: TempDir,
        runner: Arc<dyn pinboard_import::capture::CaptureRunner>,
    ) -> (Self, Handles) {
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let calls = Arc::default();
        let runner_result = Arc::new(Mutex::new(Ok(DEFAULT_FAKE_PAGE.into())));
        let requests = Arc::default();
        let mut host = SliceHost::new(project);
        pinboard_static::activate(&mut host);
        pinboard_board::activate(&mut host);
        pinboard_import::activate_with(&mut host, runner);
        let serve = Self {
            dir,
            router: host.finish(),
        };
        let handles = Handles {
            requests,
            calls,
            runner_result,
        };
        (serve, handles)
    }

    pub fn path(&self, rel: &str) -> std::path::PathBuf {
        self.dir.path().join(rel)
    }

    pub fn read(&self, rel: &str) -> Vec<u8> {
        std::fs::read(self.path(rel)).expect("read")
    }

    pub async fn get(&self, path: &str) -> (StatusCode, Vec<u8>) {
        let (status, _, body) = self
            .request(
                Request::builder()
                    .uri(path)
                    .body(Body::empty())
                    .expect("request"),
            )
            .await;
        (status, body)
    }

    /// Put a board.json on disk, as a test's arrangement. A real one is written only by the
    /// leader's save over the sync socket (`pinboard-board` tests that); these tests are
    /// about what an import may and may not touch, and they start from the file existing.
    pub fn seed_board(&self, body: &[u8]) {
        std::fs::write(self.path("board.json"), body).expect("write board.json");
    }

    pub async fn post(&self, path: &str, body: &[u8]) -> (StatusCode, Vec<u8>) {
        let (status, _, body) = self
            .request(
                Request::builder()
                    .method("POST")
                    .uri(path)
                    .header(axum::http::header::CONTENT_TYPE, "application/octet-stream")
                    .body(Body::from(body.to_vec()))
                    .expect("request"),
            )
            .await;
        (status, body)
    }

    async fn request(&self, request: Request<Body>) -> (StatusCode, HeaderMap, Vec<u8>) {
        let response: Response = tower::ServiceExt::oneshot(self.router.clone(), request)
            .await
            .expect("oneshot");
        let status = response.status();
        let headers = response.headers().clone();
        let body = response
            .into_body()
            .collect()
            .await
            .expect("body")
            .to_bytes()
            .to_vec();
        (status, headers, body)
    }

    /// Start a job and return its id.
    pub async fn start(&self, url: &str, name: Option<&str>, scripts: bool) -> String {
        let mut path = format!("/import?url={}&job=1", encode(url));
        if let Some(name) = name {
            let _ = write!(path, "&name={}", encode(name));
        }
        if scripts {
            path.push_str("&scripts=1");
        }
        let (status, body) = self.post(&path, b"").await;
        assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
        json_of(&body)
            .get("job")
            .and_then(Value::as_str)
            .expect("job id")
            .to_owned()
    }

    /// Poll a job until it is finished, and return the final reply.
    /// Waits on the condition, never on a clock.
    pub async fn wait(&self, job: &str) -> Value {
        let mut polls = 0u32;
        loop {
            let (status, body) = self.get(&format!("/import?job={job}")).await;
            if status == StatusCode::OK {
                let reply = json_of(&body);
                if reply.get("status").and_then(Value::as_str) != Some("running") {
                    return reply;
                }
            }
            polls += 1;
            assert!(polls < 2_000, "job {job} never finished");
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    }
}

/// What the fake runner answers unless a test says otherwise.
pub const DEFAULT_FAKE_PAGE: &str =
    "<html><head><title>Fake Capture</title></head><body>fake</body></html>";

/// What a test holds to read the fake web and steer the fake runner. Give `requests` to
/// [`Web::start`] so the web records into the same log the test reads.
#[derive(Clone)]
pub struct Handles {
    pub requests: Arc<Mutex<Vec<(String, String)>>>,
    pub calls: Arc<Mutex<Vec<RunnerCall>>>,
    pub runner_result: Arc<Mutex<Result<String, String>>>,
}

/// The fake runner: records its call and returns the page, or fails when told.
pub struct FakeRunner {
    calls: Arc<Mutex<Vec<RunnerCall>>>,
    result: Arc<Mutex<Result<String, String>>>,
}

impl pinboard_import::capture::CaptureRunner for FakeRunner {
    fn capture<'a>(
        &'a self,
        url: &'a str,
        opts: &'a serde_json::Map<String, Value>,
        executable: Option<&'a str>,
        scratch: &'a std::path::Path,
    ) -> futures_util::future::BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            self.calls.lock().expect("calls").push((
                url.to_owned(),
                opts.clone(),
                executable.map(str::to_owned),
                scratch.to_path_buf(),
            ));
            self.result.lock().expect("result").clone()
        })
    }
}

/// The fake "web", replies chosen by path:
/// `/page` HTML with a title; `/noext` a JPEG with no extension in its path; `/x.pdf`
/// claims to be HTML (a mislabelling site); `/nohead` refuses HEAD with 405; `/doc.pdf`
/// a real PDF; `/clip.mp4` a video; `/clip.mkv` a Matroska video, `/nomkv` the same type at
/// an address with no extension; anything else 404. Every request is recorded.
pub struct Web {
    pub port: u16,
}

impl Web {
    pub async fn start(requests: Arc<Mutex<Vec<WebRequest>>>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(serve(socket, Arc::clone(&requests)));
            }
        });
        Self { port }
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }
}

async fn serve(mut socket: tokio::net::TcpStream, requests: Arc<Mutex<Vec<WebRequest>>>) {
    let mut buf = vec![0u8; 8192];
    let n = socket.read(&mut buf).await.unwrap_or(0);
    let text = String::from_utf8_lossy(buf.get(..n).unwrap_or(&[])).into_owned();
    let mut parts = text.split_whitespace();
    let method = parts.next().unwrap_or("").to_owned();
    let raw = parts.next().unwrap_or("/").to_owned();
    let path = raw.split('?').next().unwrap_or("/").to_owned();
    requests
        .lock()
        .expect("requests")
        .push((method.clone(), raw.clone()));

    if method == "HEAD" && path.starts_with("/nohead") {
        let _ = socket.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        return;
    }
    let Some((ctype, data)) = reply(&path) else {
        let _ = socket
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return;
    };
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        data.len()
    );
    let _ = socket.write_all(head.as_bytes()).await;
    if method != "HEAD" {
        let _ = socket.write_all(&data).await;
    }
    let _ = socket.shutdown().await;
}

fn reply(path: &str) -> Option<(&'static str, Vec<u8>)> {
    match true {
        _ if path.starts_with("/page") => Some(("text/html; charset=utf-8", PAGE.to_vec())),
        _ if path.starts_with("/noext") => Some(("image/jpeg", b"\xff\xd8 jpeg".to_vec())),
        _ if path.starts_with("/x.pdf") => Some(("text/html", PAGE.to_vec())),
        _ if path.starts_with("/nohead") => Some(("text/html", PAGE.to_vec())),
        _ if path.starts_with("/doc.pdf") => Some(("application/pdf", b"%PDF-1.4 fake".to_vec())),
        _ if path.starts_with("/clip.mp4") => Some(("video/mp4", b"\x00\x00 fake mp4".to_vec())),
        _ if path.starts_with("/clip.mkv") => {
            Some(("video/x-matroska", b"\x1a\x45\xdf\xa3 fake mkv".to_vec()))
        }
        _ if path.starts_with("/nomkv") => {
            Some(("video/x-matroska", b"\x1a\x45\xdf\xa3 fake mkv".to_vec()))
        }
        _ if path.starts_with("/pic.png") => Some(("image/png", PAGE_PNG.to_vec())),
        _ if path.starts_with("/big.png") => {
            Some(("image/png", vec![0u8; pinboard_import::MAX_DOWNLOAD + 10]))
        }
        _ => None,
    }
}

/// One tracing subscriber for the whole test binary, installed once, keeping every line
/// in a global buffer; a test reads the lines that mention its job id, which are the
/// phases the default console shows at `info`.
static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());
static INSTALL: std::sync::Once = std::sync::Once::new();

/// A handle to the captured lines. Install the subscriber on first use.
pub struct Captured;

impl Captured {
    /// The lines that mention `job`'s short id, in order.
    pub fn lines_with(job: &str) -> Vec<String> {
        LINES
            .lock()
            .expect("lines")
            .iter()
            .filter(|l| l.contains(job))
            .cloned()
            .collect()
    }
}

/// Install the capturing subscriber (once per process) and hand out a handle.
pub fn capture_tracing() -> Captured {
    INSTALL.call_once(|| {
        use tracing_subscriber::layer::SubscriberExt as _;
        use tracing_subscriber::util::SubscriberInitExt as _;
        tracing_subscriber::registry().with(CaptureLayer).init();
        // Tests run in parallel: a job in another test may already have hit the capture
        // callsites before this subscriber existed and cached them as never-enabled. The
        // rebuild re-asks the now-installed subscriber about every registered callsite.
        tracing::callsite::rebuild_interest_cache();
    });
    Captured
}

/// The layer: every event's message and fields on one line.
struct CaptureLayer;

/// Writes `message` then `field=value` pairs, each followed by a space.
struct LineVisitor(String);

#[expect(
    clippy::use_debug,
    reason = "tracing records most fields as Debug; this is the one place a test reads them back"
)]
impl tracing::field::Visit for LineVisitor {
    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        use std::fmt::Write as _;
        let line = &mut self.0;
        if field.name() == "message" {
            let _ = write!(line, "{value:?} ");
        } else {
            let _ = write!(line, "{}={value:?} ", field.name());
        }
    }

    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        use std::fmt::Write as _;
        let line = &mut self.0;
        if field.name() == "message" {
            let _ = write!(line, "{value} ");
        } else {
            let _ = write!(line, "{}={value} ", field.name());
        }
    }
}

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for CaptureLayer {
    /// Only what the real subscriber shows by default: `info` and above. The phases these
    /// tests assert on are the console lines, and a job's `debug`/`trace` detail
    /// (the status polls, single-file's timing) is the `-v` log, not the default one.
    fn enabled(
        &self,
        metadata: &tracing::Metadata<'_>,
        _ctx: tracing_subscriber::layer::Context<'_, S>,
    ) -> bool {
        *metadata.level() <= tracing::Level::INFO
    }

    fn on_event(
        &self,
        event: &tracing::Event<'_>,
        _ctx: tracing_subscriber::layer::Context<'_, S>,
    ) {
        let _ = self;
        let mut visitor = LineVisitor(String::new());
        event.record(&mut visitor);
        LINES.lock().expect("lines").push(visitor.0);
    }
}

/// `json.loads(body)`.
pub fn json_of(body: &[u8]) -> Value {
    serde_json::from_slice(body).expect("json")
}

/// `json.loads(body)["path"]` as a `String`.
pub fn path_of(body: &[u8]) -> String {
    json_of(body)
        .get("path")
        .and_then(Value::as_str)
        .expect("path is a string")
        .to_owned()
}

/// `json.loads(body)["error"]` as a `String`.
pub fn error_of(body: &[u8]) -> String {
    json_of(body)
        .get("error")
        .and_then(Value::as_str)
        .expect("error is a string")
        .to_owned()
}

/// sha256 hex of `data`.
pub fn sha(data: &[u8]) -> String {
    use sha2::Digest as _;
    format!("{:x}", sha2::Sha256::digest(data))
}

/// `urllib.parse.quote(s, safe="")`: every reserved character percent-encoded.
pub fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'~' => {
                out.push(b as char);
            }
            _ => {
                let _ = write!(out, "%{b:02X}");
            }
        }
    }
    out
}

/// A runner that records its call and then never answers, until the test releases it. For
/// the tests that need a job to be *in flight* — two captures at once, or a scratch
/// directory that must still exist while the CLI would be running.
pub struct BlockingRunner {
    /// Every call so far, as [`FakeRunner`] records them.
    pub calls: Arc<Mutex<Vec<RunnerCall>>>,
    /// Released by the test; each call waits on it before answering.
    pub release: Arc<tokio::sync::Notify>,
}

impl pinboard_import::capture::CaptureRunner for BlockingRunner {
    fn capture<'a>(
        &'a self,
        url: &'a str,
        opts: &'a serde_json::Map<String, Value>,
        executable: Option<&'a str>,
        scratch: &'a std::path::Path,
    ) -> futures_util::future::BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            self.calls.lock().expect("calls").push((
                url.to_owned(),
                opts.clone(),
                executable.map(str::to_owned),
                scratch.to_path_buf(),
            ));
            self.release.notified().await;
            Ok(DEFAULT_FAKE_PAGE.into())
        })
    }
}
