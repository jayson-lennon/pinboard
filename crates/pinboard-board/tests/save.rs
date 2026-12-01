//! `POST /save`, ported test for test from `test/test_server.py`.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use http_body_util::BodyExt;
use pinboard_host::{Project, SliceHost};
use tempfile::TempDir;

struct Serve {
    dir: TempDir,
    router: Router,
}

impl Serve {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let mut host = SliceHost::new(Arc::clone(&project));
        pinboard_board::activate(&mut host);
        Self {
            dir,
            router: host.finish(),
        }
    }

    fn board(&self) -> Option<Vec<u8>> {
        std::fs::read(self.dir.path().join("board.json")).ok()
    }

    async fn post(&self, path: &str, body: &[u8]) -> (StatusCode, Vec<u8>) {
        let request = Request::builder()
            .method("POST")
            .uri(path)
            .body(Body::from(body.to_vec()))
            .expect("request");
        let response: Response = tower::ServiceExt::oneshot(self.router.clone(), request)
            .await
            .expect("oneshot");
        let status = response.status();
        let body = response
            .into_body()
            .collect()
            .await
            .expect("body")
            .to_bytes()
            .to_vec();
        (status, body)
    }
}

#[rstest::rstest]
#[tokio::test]
async fn save_writes_board_json() {
    // Given a project.
    let serve = Serve::new();
    let payload = br#"{"version": 1, "tabs": []}"#;

    // When POST /save with it.
    let (status, body) = serve.post("/save", payload).await;

    // Then 200 {"ok": true} and the file holds exactly that JSON.
    assert_eq!(status, StatusCode::OK);
    let replied = serde_json::from_slice::<serde_json::Value>(&body).expect("json");
    assert_eq!(replied.get("ok"), Some(&serde_json::Value::Bool(true)));
    assert_eq!(serve.board().as_deref(), Some(payload.as_slice()));
}

#[rstest::rstest]
#[tokio::test]
async fn save_accepts_a_board_over_the_former_cap() {
    // Given a project and a valid board over the 64 MiB the port once capped.
    let serve = Serve::new();
    let payload = format!("{{\"note\": \"{}\"}}", "a".repeat(65 * 1024 * 1024));

    // When POST /save with it.
    let (status, body) = serve.post("/save", payload.as_bytes()).await;

    // Then 200 {"ok": true} and the file holds exactly the body.
    assert_eq!(status, StatusCode::OK);
    let replied = serde_json::from_slice::<serde_json::Value>(&body).expect("json");
    assert_eq!(replied.get("ok"), Some(&serde_json::Value::Bool(true)));
    assert_eq!(serve.board().as_deref(), Some(payload.as_bytes()));
}

#[rstest::rstest]
#[tokio::test]
async fn save_rejects_invalid_json_and_keeps_the_old_file() {
    // Given a board already saved.
    let serve = Serve::new();
    serve.post("/save", br#"{"n": 1}"#).await;
    let before = serve.board();

    // When POST /save with something that is not JSON.
    let (status, _) = serve.post("/save", b"{not json").await;

    // Then 400, and the file is unchanged.
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(serve.board(), before);
}

#[rstest::rstest]
#[tokio::test]
async fn save_leaves_no_temp_files() {
    // Given a project.
    let serve = Serve::new();

    // When POST /save.
    serve.post("/save", br#"{"ok": 1}"#).await;

    // Then no `.board.*.tmp` stray remains in the project root.
    let leftovers: Vec<String> = std::fs::read_dir(serve.dir.path())
        .expect("read_dir")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(".board."))
        .collect();
    assert_eq!(leftovers, Vec::<String>::new());
}

#[rstest::rstest]
#[tokio::test]
async fn save_overwrites_the_existing_file() {
    // Given two saves in a row.
    let serve = Serve::new();

    // When the second one lands.
    serve.post("/save", br#"{"n": 1}"#).await;
    serve.post("/save", br#"{"n": 2}"#).await;

    // Then the file is the second board.
    let board =
        serde_json::from_slice::<serde_json::Value>(&serve.board().expect("board")).expect("json");
    assert_eq!(board, serde_json::json!({ "n": 2 }));
}

#[rstest::rstest]
#[tokio::test]
async fn an_empty_body_is_invalid_json() {
    // Given a project.
    let serve = Serve::new();

    // When POST /save with no body.
    let (status, body) = serve.post("/save", b"").await;

    // Then 400 with the Python's error — an empty body is not JSON.
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, br#"{"error":"invalid JSON"}"#);
}
