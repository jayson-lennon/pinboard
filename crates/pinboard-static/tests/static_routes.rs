//! The static routes and their Range answers. The router is the slice's own `activate`
//! output, driven in-process with `oneshot`, so no socket and no process.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]
#![allow(
    clippy::indexing_slicing,
    reason = "a test reads the JSON keys it arranged for by name and the one warning by position"
)]

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use axum::response::Response;
use http_body_util::BodyExt;
use pinboard_host::{Config, Modifier, Project, SliceHost};
use tempfile::TempDir;

/// The 16384 bytes served as `pins/clip.bin`: 0..=255, 64 times.
fn clip() -> Vec<u8> {
    (0..=255u8).cycle().take(16_384).collect()
}

/// A scratch project with a `pins/clip.bin` and the slice's router over it.
struct Serve {
    dir: TempDir,
    folder: String,
    router: Router,
}

impl Serve {
    fn new() -> Self {
        Self::with(Config::default())
    }

    /// The slice's router serving a project under `config`.
    fn with(config: Config) -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir pins");
        std::fs::write(dir.path().join("pins").join("clip.bin"), clip()).expect("write clip");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let folder = project.folder_token().to_owned();
        let mut host = SliceHost::with_config(Arc::clone(&project), Arc::new(config));
        pinboard_static::activate(&mut host);
        Self {
            dir,
            folder,
            router: host.finish(),
        }
    }

    fn path(&self, rel: &str) -> std::path::PathBuf {
        self.dir.path().join(rel)
    }

    async fn get(&self, path: &str) -> (StatusCode, HeaderMap, Vec<u8>) {
        self.request(
            Request::builder()
                .uri(path)
                .body(Body::empty())
                .expect("request"),
        )
        .await
    }

    async fn get_with(&self, path: &str, range: &str) -> (StatusCode, HeaderMap, Vec<u8>) {
        self.request(
            Request::builder()
                .uri(path)
                .header(header::RANGE, range)
                .body(Body::empty())
                .expect("request"),
        )
        .await
    }

    async fn head(&self, path: &str) -> (StatusCode, HeaderMap, Vec<u8>) {
        self.request(
            Request::builder()
                .method("HEAD")
                .uri(path)
                .body(Body::empty())
                .expect("request"),
        )
        .await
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
}

/// `data[range]`, as a Vec, or empty when the range is out of bounds — never a panic.
fn window(data: &[u8], start: usize, end: usize) -> Vec<u8> {
    data.get(start..end).unwrap_or(&[]).to_vec()
}

/// `data[start..]`, as a Vec.
fn tail(data: &[u8], start: usize) -> Vec<u8> {
    data.get(start..).unwrap_or(&[]).to_vec()
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers
        .get(name)
        .expect("header present")
        .to_str()
        .expect("utf8")
}

#[rstest::rstest]
#[tokio::test]
async fn index_served_at_root() {
    // Given a project.
    let serve = Serve::new();

    // When GET /.
    let (status, headers, body) = serve.get("/").await;

    // Then it is 200, HTML, and the app.
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&body).contains("pinboard"));
    assert!(header(&headers, "content-type").starts_with("text/html"));
}

/// The body of the configuration script element in `page`, or `None` when there is none.
fn config_script(page: &str) -> Option<&str> {
    let open = format!(
        "<script id=\"{}\" type=\"application/json\">",
        pinboard_static::CONFIG_SCRIPT_ID
    );
    let start = page.find(&open)? + open.len();
    let (_, rest) = page.split_at(start);
    let end = rest.find("</script>")?;
    let (body, _) = rest.split_at(end);
    Some(body)
}

#[rstest::rstest]
#[tokio::test]
async fn the_document_carries_the_configuration_ahead_of_the_bundle() {
    // Given a configuration that is not the defaults.
    let serve = Serve::with(Config {
        zoom_step: 2.5,
        zoom_duration: 400,
        grid_angle: 55.0,
        interact_modifier: Modifier::Ctrl,
    });

    // When GET /.
    let (status, _, body) = serve.get("/").await;
    let page = String::from_utf8_lossy(&body).into_owned();

    // Then one JSON script holds the four values, and it comes before the bundle's script.
    assert_eq!(status, StatusCode::OK);
    let json = config_script(&page).expect("the configuration script");
    let value: serde_json::Value = serde_json::from_str(json).expect("the script is JSON");
    assert_eq!(value["zoomStep"], 2.5);
    assert_eq!(value["zoomDuration"], 400);
    assert_eq!(value["gridAngle"], 55.0);
    assert_eq!(value["interactModifier"], "ctrl");
    let script_at = page
        .find(&format!("id=\"{}\"", pinboard_static::CONFIG_SCRIPT_ID))
        .expect("the element");
    let bundle_at = page.find("src=\"./bundle.js\"").expect("the bundle");
    assert!(
        script_at < bundle_at,
        "the configuration must precede the bundle:\n{page}"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn the_document_without_a_config_holds_the_defaults() {
    // Given the slice on the default configuration, as a test with no file runs it.
    let serve = Serve::new();

    // When GET /.
    let (_, _, body) = serve.get("/").await;
    let page = String::from_utf8_lossy(&body).into_owned();

    // Then the script's step is the old per-notch amount, and the rest are the defaults.
    let value: serde_json::Value =
        serde_json::from_str(config_script(&page).expect("the script")).expect("JSON");
    assert_eq!(value["zoomStep"], (100_f64 * 0.0015).exp());
    assert_eq!(value["zoomDuration"], 150);
    assert_eq!(value["gridAngle"], 35.0);
    assert_eq!(value["interactModifier"], "alt");
}

#[rstest::rstest]
#[tokio::test]
async fn index_html_by_name_carries_the_same_configuration() {
    // Given a configuration, and GET /index.html — the catch-all's path to the document.
    let serve = Serve::with(Config {
        zoom_step: 3.0,
        ..Config::default()
    });
    let (_, _, body) = serve.get("/index.html").await;
    let page = String::from_utf8_lossy(&body).into_owned();

    // When the script is read.
    let value: serde_json::Value =
        serde_json::from_str(config_script(&page).expect("the script")).expect("JSON");

    // Then it is the configuration.
    assert_eq!(value["zoomStep"], 3.0);
}

#[rstest::rstest]
#[tokio::test]
async fn a_project_index_html_override_carries_the_configuration_too() {
    // Given a project with its own index.html, which wins over the embedded one.
    let serve = Serve::with(Config {
        zoom_step: 3.0,
        ..Config::default()
    });
    std::fs::write(
        serve.path("index.html"),
        b"<!doctype html><html><body><script type=\"module\" src=\"./x.js\"></script></body></html>",
    )
    .expect("write");

    // GET /.
    let (status, _, body) = serve.get("/").await;
    let page = String::from_utf8_lossy(&body).into_owned();

    // Then the override is served, with the configuration spliced ahead of its script.
    assert_eq!(status, StatusCode::OK);
    assert!(
        page.contains("src=\"./x.js\""),
        "the override is served: {page}"
    );
    let value: serde_json::Value =
        serde_json::from_str(config_script(&page).expect("the script")).expect("JSON");
    assert_eq!(value["zoomStep"], 3.0);
}

#[rstest::rstest]
#[tokio::test]
async fn the_bundle_and_other_assets_carry_no_configuration() {
    // Given a configuration and a project.
    let serve = Serve::with(Config {
        zoom_step: 3.0,
        ..Config::default()
    });

    // When GET the bundle, a project file, and a missing path.
    let (_, _, bundle) = serve.get("/bundle.js").await;
    let (_, _, served_clip) = serve.get("/pins/clip.bin").await;
    let (status, _, _) = serve.get("/nope.js").await;

    // Then none of them is touched: the bundle has no script element, the clip is the
    // exact bytes written, and the missing path is still 404.
    let bundle = String::from_utf8_lossy(&bundle).into_owned();
    assert!(
        !bundle.contains(CONFIG_ID_IN_PAGE),
        "the bundle was spliced"
    );
    assert_eq!(served_clip, clip());
    assert_eq!(status, StatusCode::NOT_FOUND);
}

const CONFIG_ID_IN_PAGE: &str = "id=\"pinboard-config\"";

#[rstest::rstest]
#[tokio::test]
async fn a_range_on_the_document_is_answered_with_the_whole_page() {
    // Given a configuration.
    let serve = Serve::with(Config::default());

    // When GET / with a Range.
    let (status, headers, body) = serve.get_with("/", "bytes=0-9").await;

    // Then the whole page answers, 200 with no Content-Range: a range into a spliced
    // document would be a range into a body the client never saw.
    assert_eq!(status, StatusCode::OK);
    assert!(headers.get(header::CONTENT_RANGE).is_none());
    assert!(body.len() > 10);
}

#[rstest::rstest]
#[tokio::test]
async fn head_of_the_document_carries_the_spliced_length_and_no_body() {
    // Given a configuration.
    let serve = Serve::with(Config::default());

    // When HEAD /.
    let (status, headers, body) = serve.head("/").await;

    // Then the headers are a GET's, the length is the spliced page's, and there is no body.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, Vec::<u8>::new());
    let len: usize = header(&headers, "content-length")
        .parse()
        .expect("a length");
    let (_, _, get) = serve.get("/").await;
    assert_eq!(len, get.len());
}

#[rstest::rstest]
#[tokio::test]
async fn the_document_content_type_is_still_html_with_the_charset() {
    // Given a configuration.
    let serve = Serve::with(Config::default());

    // When GET /.
    let (_, headers, _) = serve.get("/").await;

    // Then the type is what it was before the splice.
    assert!(header(&headers, "content-type").starts_with("text/html"));
}

#[rstest::rstest]
fn the_splice_escapes_an_angle_bracket_so_no_value_can_close_the_tag() {
    // Given a page with one script, and a JSON body carrying markup.
    let page = b"<html><body><script src=\"./b.js\"></script></body></html>";

    // When it is spliced.
    let out = pinboard_static::splice_config(page, "{\"k\":\"</script><b>\"}");

    // Then the result parses back to the same value, and nothing in the element can end it.
    let out = String::from_utf8(out).expect("utf8");
    let json = config_script(&out).expect("the script");
    let value: serde_json::Value = serde_json::from_str(json).expect("JSON");
    assert_eq!(value["k"], "</script><b>");
    assert_eq!(out.matches("</script>").count(), 2, "{out}");
}

#[rstest::rstest]
#[tokio::test]
async fn missing_board_is_204_not_404() {
    // Given a project with no board.json.
    let serve = Serve::new();
    assert!(!serve.path("board.json").exists());

    // When GET /board.json.
    let (status, headers, body) = serve.get("/board.json").await;

    // Then it is 204 with no body and no-store, so a fresh project loads with a clean console.
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(body.len(), 0);
    assert_eq!(header(&headers, "cache-control"), "no-store");
}

#[rstest::rstest]
#[tokio::test]
async fn a_saved_board_is_a_normal_file() {
    // Given a project with a board.json on disk.
    let serve = Serve::new();
    std::fs::write(serve.path("board.json"), br#"{"n": 1}"#).expect("write board");

    // When GET /board.json.
    let (status, _, body) = serve.get("/board.json").await;

    // Then it is 200 with the file's bytes.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, br#"{"n": 1}"#);
}

#[rstest::rstest]
#[tokio::test]
async fn ping_is_204_with_no_body() {
    // Given a project.
    let serve = Serve::new();

    // When GET /ping.
    let (status, headers, body) = serve.get("/ping").await;

    // Then it is 204, bodiless, never cached, and carries the served folder's token.
    assert_eq!(
        status,
        StatusCode::NO_CONTENT,
        "the heartbeat's probe is answered 'alive, here is my folder'"
    );
    assert_eq!(body.len(), 0);
    assert_eq!(
        header(&headers, "cache-control"),
        "no-store",
        "a cached answer would hide a dead server"
    );
    assert_eq!(
        header(&headers, "x-pinboard-folder"),
        serve.folder,
        "the probe names the folder a page must belong to"
    );
    // And the token is the canonical root as lowercase hex, so both sides compare one string.
    let canonical = std::fs::canonicalize(serve.dir.path()).expect("canonical");
    let expected: String = canonical
        .to_string_lossy()
        .bytes()
        .fold(String::new(), |mut out, b| {
            use std::fmt::Write as _;
            let _ = write!(out, "{b:02x}");
            out
        });
    assert_eq!(serve.folder, expected);
}

#[rstest::rstest]
#[tokio::test]
async fn ping_answers_head_like_get() {
    // Given a project.
    let serve = Serve::new();

    // When HEAD /ping.
    let (status, headers, body) = serve.head("/ping").await;

    // Then it is 204 with no body, and the folder header the GET carries.
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        body.len(),
        0,
        "a HEAD never carries the body do_GET did not write"
    );
    assert_eq!(header(&headers, "x-pinboard-folder"), serve.folder);
}

#[rstest::rstest]
#[tokio::test]
async fn a_project_file_named_ping_cannot_shadow_the_probe() {
    // Given a project with a file named `ping` in its root.
    let serve = Serve::new();
    std::fs::write(serve.path("ping"), b"not the probe").expect("write ping");

    // When GET /ping.
    let (status, _, body) = serve.get("/ping").await;

    // Then it is the probe's 204, not the file.
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(body.len(), 0);
}

#[rstest::rstest]
#[tokio::test]
async fn a_missing_file_is_404() {
    // Given a project.
    let serve = Serve::new();

    // When GET a path that is neither a project file nor an embedded asset.
    let (status, _, _) = serve.get("/pins/nope.bin").await;

    // Then it is 404.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
#[tokio::test]
async fn an_embedded_asset_is_served_at_its_root_path() {
    // Given a project with no bundle.js of its own.
    let serve = Serve::new();

    // When GET /bundle.js.
    let (status, headers, body) = serve.get("/bundle.js").await;

    // Then the embedded bundle answers, as JavaScript.
    assert_eq!(status, StatusCode::OK);
    assert!(!body.is_empty(), "the bundle has bytes");
    assert!(header(&headers, "content-type").contains("javascript"));
}

#[rstest::rstest]
#[tokio::test]
async fn a_project_file_wins_over_the_embedded_asset_of_the_same_name() {
    // Given a project with its own bundle.js beside the embedded one.
    let serve = Serve::new();
    std::fs::write(serve.path("bundle.js"), b"root wins").expect("write");

    // When GET /bundle.js.
    let (_, _, body) = serve.get("/bundle.js").await;

    // Then the project file is served, as it won over build/.
    assert_eq!(body, b"root wins");
}

#[rstest::rstest]
#[tokio::test]
async fn the_pdfjs_tree_is_served_under_pdfjs() {
    // Given a project.
    let serve = Serve::new();

    // When GET the viewer's worker, the path the viewer resolves relative to itself.
    let (status, headers, _) = serve.get("/pdfjs/build/pdf.worker.mjs").await;

    // Then it is 200 and JavaScript, the type `.mjs` is given by hand.
    assert_eq!(status, StatusCode::OK);
    assert!(header(&headers, "content-type").contains("javascript"));
}

#[rstest::rstest]
#[tokio::test]
async fn a_symlink_to_a_file_outside_the_project_is_served() {
    // Given a project whose pins/ holds a symlink to a file in a folder outside it.
    let serve = Serve::new();
    let pool = tempfile::tempdir().expect("tempdir");
    std::fs::write(pool.path().join("clip.webm"), clip()).expect("write");
    std::os::unix::fs::symlink(pool.path().join("clip.webm"), serve.path("pins/link"))
        .expect("symlink");

    // When GET the symlink.
    let (status, headers, body) = serve.get("/pins/link").await;

    // Then it is 200 with the target's bytes, and the target's length as Content-Length.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, clip());
    assert_eq!(header(&headers, "content-length"), "16384");
}

#[rstest::rstest]
#[tokio::test]
async fn a_symlink_outside_the_project_answers_a_range() {
    // Given a project whose pins/ holds a symlink to a file in a folder outside it.
    let serve = Serve::new();
    let pool = tempfile::tempdir().expect("tempdir");
    std::fs::write(pool.path().join("clip.webm"), clip()).expect("write");
    std::os::unix::fs::symlink(pool.path().join("clip.webm"), serve.path("pins/link"))
        .expect("symlink");

    // When GET the symlink asking for its first four bytes.
    let (status, headers, body) = serve.get_with("/pins/link", "bytes=0-3").await;

    // Then it is 206 with exactly those bytes of the target.
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(body, vec![0, 1, 2, 3]);
    assert_eq!(header(&headers, "content-range"), "bytes 0-3/16384");
}

#[rstest::rstest]
#[tokio::test]
async fn a_symlink_whose_target_is_under_a_dot_directory_outside_the_project_is_served() {
    // Given a pool in a dot-directory outside the project, and a pins/ symlink into it.
    let serve = Serve::new();
    let hidden = tempfile::tempdir().expect("tempdir");
    let pool = hidden.path().join(".pool");
    std::fs::create_dir_all(&pool).expect("mkdir pool");
    std::fs::write(pool.join("clip.webm"), clip()).expect("write");
    std::os::unix::fs::symlink(pool.join("clip.webm"), serve.path("pins/link")).expect("symlink");

    // When GET the symlink.
    let (status, _, body) = serve.get("/pins/link").await;

    // Then it is 200: the dotfile rule reads the requested path, never the target's.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, clip());
}

#[rstest::rstest]
#[tokio::test]
async fn a_symlink_whose_target_is_missing_is_404() {
    // Given a project whose pins/ holds a symlink to a file that is not there.
    let serve = Serve::new();
    let pool = tempfile::tempdir().expect("tempdir");
    std::os::unix::fs::symlink(pool.path().join("gone.webm"), serve.path("pins/link"))
        .expect("symlink");

    // When GET the symlink.
    let (status, _, _) = serve.get("/pins/link").await;

    // Then it is 404: there are no bytes to serve.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
#[tokio::test]
async fn a_dotfile_under_the_project_is_404() {
    // Given a project whose pins/ holds a dotfile — the hash index's shape.
    let serve = Serve::new();
    std::fs::write(serve.path("pins/.hashes.json"), b"{}").expect("write");

    // When GET the dotfile by its path.
    let (status, _, _) = serve.get("/pins/.hashes.json").await;

    // Then it is 404: a dotfile under the project is infrastructure, never served.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
#[tokio::test]
async fn a_file_inside_a_dot_directory_under_pins_is_404() {
    // Given a project whose pins/ holds a dot-directory with a file in it — anything a
    // tool might leave beside the pins.
    let serve = Serve::new();
    let inside = serve.path("pins/.capture-0a1b2c3d4e5f7080/SingletonCookie");
    std::fs::create_dir_all(inside.parent().expect("parent")).expect("mkdir");
    std::fs::write(&inside, b"12184937885433465233").expect("write");

    // When GET the file by its path, dot-directory and all.
    let (status, _, _) = serve
        .get("/pins/.capture-0a1b2c3d4e5f7080/SingletonCookie")
        .await;

    // Then it is 404: the rule reads every component below the root, so a directory that
    // merely starts with a dot is infrastructure too, whatever it holds.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
#[tokio::test]
async fn a_full_get_has_accept_ranges() {
    // Given the 16384-byte clip.
    let serve = Serve::new();

    // When GET it whole.
    let (status, headers, body) = serve.get("/pins/clip.bin").await;

    // Then it is 200 with Accept-Ranges and the whole file.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(header(&headers, "accept-ranges"), "bytes");
    assert_eq!(body, clip());
}

#[rstest::rstest]
#[tokio::test]
async fn a_range_with_start_and_end() {
    // Given the clip.
    let serve = Serve::new();

    // When GET bytes=100-199.
    let (status, headers, body) = serve.get_with("/pins/clip.bin", "bytes=100-199").await;

    // Then 206 with the Content-Range, a 100-byte length, and those bytes.
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(header(&headers, "content-range"), "bytes 100-199/16384");
    assert_eq!(header(&headers, "content-length"), "100");
    assert_eq!(body, window(&clip(), 100, 200));
}

#[rstest::rstest]
#[tokio::test]
async fn an_open_ended_range() {
    // Given the clip.
    let serve = Serve::new();

    // When GET bytes=16000-.
    let (status, headers, body) = serve.get_with("/pins/clip.bin", "bytes=16000-").await;

    // Then 206 to the end.
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(header(&headers, "content-range"), "bytes 16000-16383/16384");
    assert_eq!(body, tail(&clip(), 16000));
}

#[rstest::rstest]
#[tokio::test]
async fn a_suffix_range() {
    // Given the clip.
    let serve = Serve::new();

    // When GET bytes=-100.
    let (status, headers, body) = serve.get_with("/pins/clip.bin", "bytes=-100").await;

    // Then 206 with the last 100 bytes.
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(header(&headers, "content-range"), "bytes 16284-16383/16384");
    assert_eq!(body, tail(&clip(), 16_284));
}

#[rstest::rstest]
#[tokio::test]
async fn an_unsatisfiable_range_is_the_bare_416() {
    // Given the clip.
    let serve = Serve::new();

    // When GET bytes=99999-.
    let (status, headers, body) = serve.get_with("/pins/clip.bin", "bytes=99999-").await;

    // Then 416 with `Content-Range: bytes */16384` and no body.
    assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(header(&headers, "content-range"), "bytes */16384");
    assert_eq!(body.len(), 0);
}

#[rstest::rstest]
#[tokio::test]
async fn a_malformed_range_is_the_json_416() {
    // Given the clip.
    let serve = Serve::new();

    // When GET with a Range in a form that is not accepted.
    let (status, headers, body) = serve.get_with("/pins/clip.bin", "items=0-1").await;

    // Then 416 with the JSON body — the other 416 shape.
    assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(header(&headers, "content-type"), "application/json");
    assert_eq!(body, br#"{"error":"unsupported range"}"#);
}

#[rstest::rstest]
#[tokio::test]
async fn a_head_carries_the_headers_and_no_body() {
    // Given the clip.
    let serve = Serve::new();

    // When HEAD it.
    let (status, headers, body) = serve.head("/pins/clip.bin").await;

    // Then the status and headers are the GET's, with no body.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(header(&headers, "content-length"), "16384");
    assert_eq!(body.len(), 0);
}

#[rstest::rstest]
#[tokio::test]
async fn a_project_file_carries_last_modified() {
    // Given the clip on disk.
    let serve = Serve::new();

    // When GET it.
    let (_, headers, _) = serve.get("/pins/clip.bin").await;

    // Then Last-Modified is the file's mtime.
    assert!(headers.contains_key(header::LAST_MODIFIED));
}

#[rstest::rstest]
#[tokio::test]
async fn an_embedded_asset_carries_no_last_modified() {
    // Given the embedded bundle.
    let serve = Serve::new();

    // When GET it.
    let (_, headers, _) = serve.get("/bundle.js").await;

    // Then there is no Last-Modified: an embedded asset has no mtime, and a fake one
    // would make If-Modified-Since lie.
    assert!(!headers.contains_key(header::LAST_MODIFIED));
}

#[rstest::rstest]
#[tokio::test]
async fn a_range_on_an_embedded_asset() {
    // Given the embedded bundle.
    let serve = Serve::new();

    // When GET its first 10 bytes.
    let (status, headers, body) = serve.get_with("/bundle.js", "bytes=0-9").await;

    // Then 206 with those bytes and the whole size in the Content-Range.
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    let expected = format!(
        "bytes 0-9/{}",
        pinboard_assets::find("bundle.js")
            .expect("embedded")
            .bytes
            .len()
    );
    assert_eq!(header(&headers, "content-range"), expected);
    assert_eq!(body.len(), 10);
}

#[rstest::rstest]
#[tokio::test]
async fn the_cache_control_is_no_cache() {
    // Given a project file.
    let serve = Serve::new();

    // When GET it.
    let (_, headers, _) = serve.get("/pins/clip.bin").await;

    // Then Cache-Control is exactly `no-cache`.
    assert_eq!(header(&headers, "cache-control"), "no-cache");
}

#[rstest::rstest]
#[tokio::test]
async fn a_directory_is_404() {
    // Given a project with a pins/ folder.
    let serve = Serve::new();

    // When GET the folder itself.
    let (status, _, _) = serve.get("/pins").await;

    // Then it is 404: only a regular file is ever served.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
#[tokio::test]
async fn a_traversal_out_of_the_project_is_404() {
    // Given a project.
    let serve = Serve::new();

    // When GET a path with enough `..` to leave it (already-normalised by the client).
    let (status, _, _) = serve.get("/../etc/passwd").await;

    // Then it is 404, never the file.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
fn clip_is_16384_bytes_of_the_expected_pattern() {
    // Given the fixture builder.
    // When building it.
    let data = clip();

    // Then it is the clip: 16384 bytes, 0..=255 sixty-four times.
    assert_eq!(data.len(), 16_384);
    assert_eq!(data.first(), Some(&0));
    assert_eq!(data.get(255), Some(&255));
    assert_eq!(data.get(256), Some(&0));
}
