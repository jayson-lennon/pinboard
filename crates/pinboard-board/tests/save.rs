//! `POST /save`, ported test for test from `test/test_server.py`.
//!
//! Every save here is the LEADER'S: a page that may write is one the sync socket has named
//! the leader, so the fixture is a server with one leader page open on it — what a browser
//! opening the board is. The role rule itself is tested over the socket in `sync.rs`; what
//! this file pins is the write and the folder guard, which never see a role.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]

use std::sync::Arc;

use axum::http::StatusCode;
use futures_util::StreamExt as _;
use pinboard_host::{Project, SliceHost};
use tempfile::TempDir;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

struct Serve {
    dir: TempDir,
    folder: String,
    /// Where the server listens; every request in this file goes to it over the wire.
    addr: std::net::SocketAddr,
    /// The page whose saves these tests post: the board's one leader, kept open for the
    /// life of the fixture. Dropping it would vacate the seat and refuse every later save.
    /// It is never read after the hello — the leader is told nothing — and is kept for its
    /// aliveness alone, which is why the field is named for that and not for its contents.
    #[expect(
        dead_code,
        reason = "the socket is held, not read: a leader that stays open IS the fixture"
    )]
    leader: WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>,
    leader_token: String,
}

impl Serve {
    /// A server with the board slice on a real loopback port, and one leader page open.
    async fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let folder = project.folder_token().to_owned();
        let mut host = SliceHost::new(Arc::clone(&project));
        pinboard_board::activate(&mut host);
        let served = host.finish();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            axum::serve(listener, served).await.expect("serve");
        });
        // The first page to open the board is its leader. Its socket is never written to
        // after the hello — a leader is not told its own saves — so the hello is the one
        // frame this reads, and nothing is left queued behind it.
        let token = "the-one-page".to_owned();
        let url = format!("ws://{addr}/sync?folder={folder}&t={token}");
        let (mut leader, _) = connect_async(url).await.expect("connect /sync");
        let hello = leader.next().await.expect("a frame").expect("ok");
        assert!(
            matches!(hello, Message::Text(_)),
            "the first frame is the hello"
        );
        Self {
            dir,
            folder,
            addr,
            leader,
            leader_token: token,
        }
    }

    /// `POST /save` as the leader, naming this server's own folder. A leader is not told
    /// about its own saves, so nothing is left queued on its socket to drain.
    async fn post(&self, body: &[u8]) -> (StatusCode, Vec<u8>) {
        self.post_to(
            &format!("/save?folder={}&page={}", self.folder, self.leader_token),
            body,
        )
        .await
    }

    /// `POST` to this live server, as the one request a client without a page can make.
    async fn post_to(&self, path: &str, body: &[u8]) -> (StatusCode, Vec<u8>) {
        let client = reqwest::Client::new();
        let response = client
            .post(format!("http://{addr}{path}", addr = self.addr))
            .body(body.to_vec())
            .send()
            .await
            .expect("send");
        let status = response.status();
        let body = response.bytes().await.expect("body").to_vec();
        (status, body)
    }

    /// board.json as it is on disk.
    fn board(&self) -> Option<Vec<u8>> {
        std::fs::read(self.dir.path().join("board.json")).ok()
    }
}

#[rstest::rstest]
#[tokio::test]
async fn save_writes_board_json() {
    // Given a project.
    let serve = Serve::new().await;
    let payload = br#"{"version": 1, "tabs": []}"#;

    // When POST /save with it.
    let (status, body) = serve.post(payload).await;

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
    let serve = Serve::new().await;
    let payload = format!("{{\"note\": \"{}\"}}", "a".repeat(65 * 1024 * 1024));

    // When POST /save with it.
    let (status, body) = serve.post(payload.as_bytes()).await;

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
    let serve = Serve::new().await;
    serve.post(br#"{"n": 1}"#).await;
    let before = serve.board();

    // When POST /save with something that is not JSON.
    let (status, _) = serve.post(b"{not json").await;

    // Then 400, and the file is unchanged.
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(serve.board(), before);
}

#[rstest::rstest]
#[tokio::test]
async fn save_leaves_no_temp_files() {
    // Given a project.
    let serve = Serve::new().await;

    // When POST /save.
    serve.post(br#"{"ok": 1}"#).await;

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
    let serve = Serve::new().await;

    // When the second one lands.
    serve.post(br#"{"n": 1}"#).await;
    serve.post(br#"{"n": 2}"#).await;

    // Then the file is the second board.
    let board =
        serde_json::from_slice::<serde_json::Value>(&serve.board().expect("board")).expect("json");
    assert_eq!(board, serde_json::json!({ "n": 2 }));
}

#[rstest::rstest]
#[tokio::test]
async fn an_empty_body_is_invalid_json() {
    // Given a project.
    let serve = Serve::new().await;

    // When POST /save with no body.
    let (status, body) = serve.post(b"").await;

    // Then 400 with the Python's error — an empty body is not JSON.
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body, br#"{"error":"invalid JSON"}"#);
}

#[rstest::rstest]
#[tokio::test]
async fn a_save_naming_another_folder_is_refused_and_writes_nothing() {
    // Given a board already saved and a save naming a different project's folder.
    let serve = Serve::new().await;
    serve.post(br#"{"n": 1}"#).await;
    let before = serve.board();

    // When a save arrives tagged with another folder.
    let (status, body) = serve.post_to("/save?folder=deadbeef", br#"{"n": 2}"#).await;

    // Then it is refused with 409 and the file still holds the first board.
    assert_eq!(status, StatusCode::CONFLICT);
    let replied = serde_json::from_slice::<serde_json::Value>(&body).expect("json");
    assert_eq!(
        replied.get("folder").and_then(serde_json::Value::as_str),
        Some(serve.folder.as_str()),
        "the refusal names the folder actually being served"
    );
    assert_eq!(serve.board(), before);
}

#[rstest::rstest]
#[tokio::test]
async fn a_save_with_no_folder_is_refused_and_writes_nothing() {
    // Given a project with no board.
    let serve = Serve::new().await;

    // When a save arrives with no folder token at all.
    let (status, _) = serve.post_to("/save", br#"{"n": 1}"#).await;

    // Then it is refused with 409 and nothing was written.
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(serve.board(), None);
}
