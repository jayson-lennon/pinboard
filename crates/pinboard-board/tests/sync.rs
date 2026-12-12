//! The sync socket: who is the leader, what a follower receives, and that a follower cannot
//! write. The roles live on the connection — a websocket is the page's identity — so these
//! run the real router on a real loopback listener and connect real sockets to it.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]

use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use pinboard_host::{Project, SliceHost};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

/// A server on a free loopback port with the board slice mounted, and the folder token its
/// pages must name.
struct Live {
    dir: TempDir,
    folder: String,
    addr: SocketAddr,
    router: Router,
}

/// A scratch project whose board slice answers on a real loopback port.
///
/// The server runs on its own thread with its own single-thread runtime. It must not share
/// the test's runtime: the handler spawns a reader task per page and holds it across the
/// page's whole life, and a test runtime is torn down the moment the test returns.
fn live() -> Live {
    let dir = tempfile::tempdir().expect("tempdir");
    let project = Arc::new(Project::open(dir.path()).expect("open"));
    let folder = project.folder_token().to_owned();
    let mut host = SliceHost::new(Arc::clone(&project));
    pinboard_board::activate(&mut host);
    let router = host.finish();
    let (tx, rx) = std::sync::mpsc::channel();
    let server_router = router.clone();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
            tx.send(listener.local_addr().expect("addr"))
                .expect("send addr");
            axum::serve(listener, server_router).await.expect("serve");
        });
    });
    let addr = rx.recv().expect("the server's address");
    Live {
        dir,
        folder,
        addr,
        router,
    }
}

/// One open page: a websocket to `/sync`.
struct Page {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
}

impl Page {
    /// Connect and read the hello.
    async fn connect(live: &Live) -> (Self, Value) {
        let url = format!("ws://{}/sync?folder={}", live.addr, live.folder);
        let (socket, _) = connect_async(url).await.expect("connect /sync");
        let mut page = Self { socket };
        let hello = page.recv_json().await;
        (page, at(&hello, &["hello"]))
    }

    /// The next text frame, parsed.
    async fn recv_json(&mut self) -> Value {
        let frame = self.socket.next().await.expect("a frame").expect("ok");
        match frame {
            Message::Text(text) => serde_json::from_str(text.as_str()).expect("json"),
            other => panic!("expected text, got {other:?}"),
        }
    }

    /// Send one JSON object as a text frame.
    async fn send_json(&mut self, value: Value) {
        self.socket
            .send(Message::text(value.to_string()))
            .await
            .expect("send");
    }
}

/// `POST /save` as page `page` (or as no connected page when `None`).
async fn save(live: &Live, page: Option<u64>, body: &str) -> (StatusCode, String) {
    let query = match page {
        Some(page) => format!("folder={}&page={page}", live.folder),
        None => format!("folder={}", live.folder),
    };
    let request = Request::builder()
        .method("POST")
        .uri(format!("/save?{query}"))
        .body(Body::from(body.to_owned()))
        .expect("request");
    let response: Response = tower::ServiceExt::oneshot(live.router.clone(), request)
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

/// Read `path` out of a JSON frame, each segment a key. `None` where the path is absent, so
/// an assertion on a missing field fails on the value and not on a panic.
fn at(value: &Value, path: &[&str]) -> Value {
    let mut at = value;
    for key in path {
        at = match at.get(key) {
            Some(found) => found,
            None => match (key.parse::<usize>().ok(), at.get(key)) {
                (Some(i), _) => at.get(i).unwrap_or(&Value::Null),
                (None, found) => found.unwrap_or(&Value::Null),
            },
        };
    }
    at.clone()
}

/// `hello.id`: the page's own id on the socket.
fn id(hello: &Value) -> u64 {
    at(hello, &["id"])
        .as_u64()
        .expect("the hello names the page")
}

#[rstest::rstest]
#[tokio::test]
async fn the_first_page_to_connect_is_the_leader() {
    // Given no page has connected.
    let live = live();

    // When a page connects.
    let (_page, hello) = Page::connect(&live).await;

    // Then its hello says it is the leader, and names itself as the one it follows.
    assert_eq!(at(&hello, &["role"]), "leader");
    assert_eq!(at(&hello, &["leader"]), json!(id(&hello)));
}

#[rstest::rstest]
#[tokio::test]
async fn a_second_page_is_a_follower() {
    // Given a leader is connected.
    let live = live();
    let (_leader, leader_hello) = Page::connect(&live).await;

    // When a second page connects.
    let (_follower, hello) = Page::connect(&live).await;

    // Then it is a follower, and the hello names the leader.
    assert_eq!(at(&hello, &["role"]), "follower");
    assert_eq!(at(&hello, &["leader"]), json!(id(&leader_hello)));
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_takes_leadership_when_it_claims() {
    // Given a leader and a follower.
    let live = live();
    let (mut leader, _) = Page::connect(&live).await;
    let (mut follower, hello) = Page::connect(&live).await;
    assert_eq!(at(&hello, &["role"]), "follower");

    // When the follower claims.
    follower.send_json(json!({ "claim": 1 })).await;

    // Then the old leader is told it is a follower, and the claimer that it is the leader.
    assert_eq!(at(&leader.recv_json().await, &["role"]), "follower");
    assert_eq!(at(&follower.recv_json().await, &["role"]), "leader");
}

#[rstest::rstest]
#[tokio::test]
async fn a_leaders_own_claim_changes_nothing() {
    // Given a leader.
    let live = live();
    let (mut leader, _) = Page::connect(&live).await;

    // When the leader claims.
    leader.send_json(json!({ "claim": 1 })).await;

    // Then it is told nothing: the next frame it would read is its own, so none arrives.
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(200), leader.recv_json())
            .await
            .is_err()
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_cannot_save() {
    // Given a leader and a follower.
    let live = live();
    let (_leader, _) = Page::connect(&live).await;
    let (_follower, follower_hello) = Page::connect(&live).await;
    assert_eq!(at(&follower_hello, &["role"]), "follower");

    // When the follower posts a save.
    let (status, _) = save(&live, Some(id(&follower_hello)), r#"{"tabs": []}"#).await;

    // Then it is refused with 403 and nothing is written.
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!live.dir.path().join("board.json").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn a_leaders_save_is_written_and_reaches_every_page() {
    // Given a leader and a follower.
    let live = live();
    let (mut leader, leader_hello) = Page::connect(&live).await;
    let (mut follower, _) = Page::connect(&live).await;

    // When the leader saves a board.
    let (status, _) = save(
        &live,
        Some(id(&leader_hello)),
        r#"{"version": 3, "tabs": [{"name": "One"}]}"#,
    )
    .await;

    // Then it is 200, the file holds it, and both pages are told the board.
    assert_eq!(status, StatusCode::OK);
    assert!(live.dir.path().join("board.json").is_file());
    for page in [&mut leader, &mut follower] {
        let told = page.recv_json().await;
        assert_eq!(at(&told, &["board", "tabs", "0", "name"]), "One");
        assert_eq!(at(&told, &["seq"]), 1);
    }
}

#[rstest::rstest]
#[tokio::test]
async fn a_save_with_no_leader_connected_is_written() {
    // Given a server nobody has connected to.
    let live = live();

    // When a page that is not on the socket posts a save.
    let (status, _) = save(&live, None, r#"{"tabs": []}"#).await;

    // Then it is written, as it always was.
    assert_eq!(status, StatusCode::OK);
    assert!(live.dir.path().join("board.json").is_file());
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_is_shown_the_leader_view() {
    // Given a leader and a follower.
    let live = live();
    let (mut leader, _) = Page::connect(&live).await;
    let (mut follower, _) = Page::connect(&live).await;

    // When the leader sends its view.
    leader
        .send_json(json!({ "view": { "tab": 1, "camera": { "x": 5, "y": 6, "scale": 2 } } }))
        .await;

    // Then the follower receives it, and the leader does not hear its own frame back.
    assert_eq!(
        follower.recv_json().await,
        json!({ "view": { "tab": 1, "camera": { "x": 5, "y": 6, "scale": 2 } } })
    );
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(200), leader.recv_json())
            .await
            .is_err()
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_view_is_dropped() {
    // Given a leader and a follower.
    let live = live();
    let (mut leader, _) = Page::connect(&live).await;
    let (mut follower, _) = Page::connect(&live).await;

    // When the follower sends a view.
    follower
        .send_json(json!({ "view": { "tab": 3, "camera": { "x": 0, "y": 0, "scale": 1 } } }))
        .await;

    // Then the leader is sent nothing.
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(200), leader.recv_json())
            .await
            .is_err()
    );
}

#[rstest::rstest]
#[tokio::test]
async fn the_leader_leaving_tells_no_page_it_leads() {
    // Given a leader and a follower.
    let live = live();
    let (leader, _) = Page::connect(&live).await;
    let (mut follower, _) = Page::connect(&live).await;

    // When the leader's socket closes.
    drop(leader);

    // Then the follower is told there is no leader, and it is still a follower when asked.
    let told = follower.recv_json().await;
    assert_eq!(told, json!({ "role": Value::Null, "leader": Value::Null }));
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_joining_after_the_leader_left_is_the_leader() {
    // Given a leader that has gone away, and a follower still connected.
    let live = live();
    let (leader, _) = Page::connect(&live).await;
    let (mut follower, _) = Page::connect(&live).await;
    drop(leader);
    assert_eq!(at(&follower.recv_json().await, &["leader"]), Value::Null);

    // When a new page connects.
    let (_late, hello) = Page::connect(&live).await;

    // Then it is the leader — leadership is free again, not the follower's by default.
    assert_eq!(at(&hello, &["role"]), "leader");
}

#[rstest::rstest]
#[tokio::test]
async fn a_late_page_is_shown_the_saved_board() {
    // Given a leader has saved a board.
    let live = live();
    let (_leader, leader_hello) = Page::connect(&live).await;
    save(
        &live,
        Some(id(&leader_hello)),
        r#"{"version": 3, "tabs": [{"name": "Saved"}]}"#,
    )
    .await;

    // When a page joins late.
    let (_late, hello) = Page::connect(&live).await;

    // Then its hello carries the saved board, and the save count it goes with.
    assert_eq!(at(&hello, &["board", "tabs", "0", "name"]), "Saved");
    assert_eq!(at(&hello, &["seq"]), 1);
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_joining_after_the_file_changed_opens_on_the_file() {
    // Given a leader has saved, and the file was then changed underneath the server.
    let live = live();
    let (_leader, leader_hello) = Page::connect(&live).await;
    save(
        &live,
        Some(id(&leader_hello)),
        r#"{"version": 3, "tabs": [{"name": "Saved"}]}"#,
    )
    .await;
    std::fs::write(
        live.dir.path().join("board.json"),
        br#"{"version": 3, "tabs": [{"name": "Restored"}]}"#,
    )
    .expect("rewrite board");

    // When a page joins.
    let (_late, hello) = Page::connect(&live).await;

    // Then it opens on what is on disk, not on what the server remembers saving.
    assert_eq!(at(&hello, &["board", "tabs", "0", "name"]), "Restored");
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_joining_a_fresh_project_opens_on_no_board() {
    // Given a server with no board.json.
    let live = live();

    // When a page connects.
    let (_page, hello) = Page::connect(&live).await;

    // Then its hello carries no board, as a page with no server would have loaded none.
    assert_eq!(at(&hello, &["board"]), Value::Null);
}

#[rstest::rstest]
#[tokio::test]
async fn a_sync_for_another_folder_is_refused_before_the_upgrade() {
    // Given a server serving one folder.
    let live = live();

    // When a socket asks for /sync naming another folder.
    let url = format!("ws://{}/sync?folder=deadbeef", live.addr);
    let refused = connect_async(url).await;

    // Then the handshake is refused outright — no socket, no role.
    assert!(refused.is_err());
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_joining_a_server_with_a_board_on_disk_opens_on_it() {
    // Given a board.json on disk that no page has saved.
    let live = live();
    std::fs::write(
        live.dir.path().join("board.json"),
        br#"{"version": 3, "tabs": [{"name": "On disk"}]}"#,
    )
    .expect("write board");

    // When a page connects.
    let (_page, hello) = Page::connect(&live).await;

    // Then its hello carries the file's board.
    assert_eq!(at(&hello, &["board", "tabs", "0", "name"]), "On disk");
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_cannot_take_leadership_by_saving() {
    // Given a leader has saved, and a follower is connected.
    let live = live();
    let (_leader, leader_hello) = Page::connect(&live).await;
    save(
        &live,
        Some(id(&leader_hello)),
        r#"{"tabs": [{"name": "Leader"}]}"#,
    )
    .await;
    let (_follower, follower_hello) = Page::connect(&live).await;

    // When the follower saves a different board.
    save(
        &live,
        Some(id(&follower_hello)),
        r#"{"tabs": [{"name": "Follower"}]}"#,
    )
    .await;

    // Then the file still holds the leader's board.
    let on_disk = std::fs::read_to_string(live.dir.path().join("board.json")).expect("read");
    assert!(on_disk.contains("Leader") && !on_disk.contains("Follower"));
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_that_took_leadership_can_save() {
    // Given a leader and a follower, and the follower has claimed.
    let live = live();
    let (mut old, old_hello) = Page::connect(&live).await;
    let (mut new, new_hello) = Page::connect(&live).await;
    new.send_json(json!({ "claim": 1 })).await;
    assert_eq!(at(&old.recv_json().await, &["role"]), "follower");
    assert_eq!(at(&new.recv_json().await, &["role"]), "leader");

    // When the old leader saves and the new one saves.
    let (refused, _) = save(&live, Some(id(&old_hello)), r#"{"tabs": []}"#).await;
    let (written, _) = save(
        &live,
        Some(id(&new_hello)),
        r#"{"tabs": [{"name": "New"}]}"#,
    )
    .await;

    // Then the old leader's is refused and the new leader's is written.
    assert_eq!(refused, StatusCode::FORBIDDEN);
    assert_eq!(written, StatusCode::OK);
    let on_disk = std::fs::read_to_string(live.dir.path().join("board.json")).expect("read");
    assert!(on_disk.contains("New"));
}
