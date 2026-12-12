//! The sync socket: who is the leader, what a follower receives, and that a follower cannot
//! write. These run the real router on a real loopback listener and connect real sockets to
//! it, because the role is a fact about a page's connection and nothing less will show it.
//!
//! A page is known by a token it presents in the socket URL and names in every save. These
//! pin the rule the slice exists for: a page becomes the leader only by being the first page
//! ever to open the board or by a hand on the role control, and only a connected leader's
//! save is written. Every other save — a follower's, a stranger's, a departed leader's, one
//! that names no page at all — is refused and nothing reaches disk.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]

use std::net::SocketAddr;
use std::sync::Arc;

use axum::http::StatusCode;
use futures_util::{SinkExt, StreamExt};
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
    Live { dir, folder, addr }
}

/// One open page: a websocket to `/sync`, under a token it chose.
struct Page {
    token: String,
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
}

impl Page {
    /// Open the board as a brand-new page, under a token nobody has used, and read the hello.
    async fn open(live: &Live) -> (Self, Value) {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Self::connect(live, &format!("page-{n}")).await
    }

    /// Connect as the page that holds `token`, and read the hello. The same token is how a
    /// page that dropped is recognised when it comes back.
    async fn connect(live: &Live, token: &str) -> (Self, Value) {
        let url = format!("ws://{}/sync?folder={}&t={token}", live.addr, live.folder);
        let (socket, _) = connect_async(url).await.expect("connect /sync");
        let mut page = Self {
            token: token.to_owned(),
            socket,
        };
        let hello = page.recv_json().await;
        (page, at(&hello, &["hello"]))
    }

    /// The token this page is known to the server by, which its saves name.
    fn token(&self) -> &str {
        &self.token
    }

    /// The next text frame, parsed.
    async fn recv_json(&mut self) -> Value {
        let frame = self.socket.next().await.expect("a frame").expect("ok");
        match frame {
            Message::Text(text) => serde_json::from_str(text.as_str()).expect("json"),
            other => panic!("expected text, got {other:?}"),
        }
    }

    /// True when no frame at all reaches this socket inside `how_long`. The one place a test
    /// waits on a clock: "nothing is ever said" has no condition to poll, and a frame that
    /// was sent arrives on loopback in microseconds, so the wait is short and bounded.
    async fn silent_for(&mut self, how_long: std::time::Duration) -> bool {
        match tokio::time::timeout(how_long, self.socket.next()).await {
            Ok(Some(Ok(frame))) => panic!("expected silence, was told {frame:?}"),
            Ok(Some(Err(error))) => panic!("socket error while waiting for silence: {error}"),
            Ok(None) => panic!("socket closed while waiting for silence"),
            Err(_elapsed) => true,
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

/// `POST /save` as the page whose token is `page` (or as no page at all when `None`), over a
/// socket to the live server — the way a browser's save arrives.
async fn save(live: &Live, page: Option<&str>, body: &str) -> (StatusCode, String) {
    let query = match page {
        Some(page) => format!("folder={}&page={page}", live.folder),
        None => format!("folder={}", live.folder),
    };
    let client = reqwest::Client::new();
    let response = client
        .post(format!("http://{}/save?{query}", live.addr))
        .body(body.to_owned())
        .send()
        .await
        .expect("send");
    let status = response.status();
    let body = response.text().await.expect("body");
    (status, body)
}

/// board.json as it is on disk, or `None` when there is none.
fn on_disk(live: &Live) -> Option<String> {
    std::fs::read_to_string(live.dir.path().join("board.json")).ok()
}

/// Read `path` out of a JSON frame, each segment a key. `Null` where the path is absent, so
/// an assertion on a missing field fails on the value and not on a panic.
fn at(value: &Value, path: &[&str]) -> Value {
    let mut at = value;
    for key in path {
        at = match (key.parse::<usize>().ok(), at.get(key)) {
            (_, Some(found)) => found,
            (Some(i), None) => at.get(i).unwrap_or(&Value::Null),
            (None, None) => &Value::Null,
        };
    }
    at.clone()
}

/// A board the leader saves.
const SAVED: &str = r#"{"version": 3, "tabs": [{"name": "Saved"}]}"#;
/// A different board, so two saves are told apart on disk.
const OTHER: &str = r#"{"version": 3, "tabs": [{"name": "Other"}]}"#;

/// How long a test waits to be sure a page was told nothing.
const SILENCE: std::time::Duration = std::time::Duration::from_millis(150);

// ---------------------------------------------------------------- the first page

#[rstest::rstest]
#[tokio::test]
async fn the_first_page_to_connect_is_the_leader() {
    // Given no page has connected.
    let live = live();

    // When a page connects.
    let (page, hello) = Page::open(&live).await;

    // Then its hello says it is the leader, newly named, and names itself as the one led by.
    assert_eq!(at(&hello, &["role"]), "leader");
    assert_eq!(at(&hello, &["fresh"]), true);
    assert_eq!(at(&hello, &["leader"]), json!(page.token()));
}

#[rstest::rstest]
#[tokio::test]
async fn a_second_page_is_a_follower() {
    // Given a leader is connected.
    let live = live();
    let (leader, _) = Page::open(&live).await;

    // When a second page connects.
    let (_follower, hello) = Page::open(&live).await;

    // Then it is a follower, and the hello names the leader.
    assert_eq!(at(&hello, &["role"]), "follower");
    assert_eq!(at(&hello, &["leader"]), json!(leader.token()));
}

#[rstest::rstest]
#[tokio::test]
async fn a_sync_with_no_page_token_is_refused_before_the_upgrade() {
    // Given a server.
    let live = live();

    // When a socket opens naming no page token.
    let url = format!("ws://{}/sync?folder={}", live.addr, live.folder);
    let refused = connect_async(url).await;

    // Then it is not upgraded, so no page joins without an identity.
    assert!(refused.is_err(), "a socket with no token must be refused");
}

#[rstest::rstest]
#[tokio::test]
async fn a_sync_for_another_folder_is_refused_before_the_upgrade() {
    // Given a server serving one folder.
    let live = live();

    // When a socket opens naming another.
    let url = format!("ws://{}/sync?folder=somewhere-else&t=page", live.addr);
    let refused = connect_async(url).await;

    // Then it is not upgraded: a page must not be told it leads a board that is not its own.
    assert!(refused.is_err());
}

// ---------------------------------------------------------------- taking leadership

#[rstest::rstest]
#[tokio::test]
async fn a_follower_takes_leadership_when_it_claims() {
    // Given a leader and a follower.
    let live = live();
    let (mut leader, _) = Page::open(&live).await;
    let (mut follower, hello) = Page::open(&live).await;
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
    let (mut leader, _) = Page::open(&live).await;

    // When the leader claims.
    leader.send_json(json!({ "claim": 1 })).await;

    // Then it is told nothing: no frame at all reaches its socket.
    assert!(leader.silent_for(SILENCE).await);
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_that_took_leadership_can_save_and_the_old_leader_cannot() {
    // Given a follower that has claimed and been told it leads.
    let live = live();
    let (old, _) = Page::open(&live).await;
    let (mut new, _) = Page::open(&live).await;
    new.send_json(json!({ "claim": 1 })).await;
    assert_eq!(at(&new.recv_json().await, &["role"]), "leader");

    // When the old leader saves and the new one saves.
    let (refused, _) = save(&live, Some(old.token()), OTHER).await;
    let (written, _) = save(&live, Some(new.token()), SAVED).await;

    // Then the old leader's is refused, the new leader's is written, and the file holds it.
    assert_eq!(refused, StatusCode::FORBIDDEN);
    assert_eq!(written, StatusCode::OK);
    assert_eq!(on_disk(&live).as_deref(), Some(SAVED));
}

// ---------------------------------------------------------------- who may write

#[rstest::rstest]
#[tokio::test]
async fn a_follower_cannot_save() {
    // Given a leader and a follower.
    let live = live();
    let (_leader, _) = Page::open(&live).await;
    let (follower, hello) = Page::open(&live).await;
    assert_eq!(at(&hello, &["role"]), "follower");

    // When the follower posts a save.
    let (status, _) = save(&live, Some(follower.token()), SAVED).await;

    // Then it is refused with 403 and nothing is written.
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
}

#[rstest::rstest]
#[tokio::test]
async fn a_save_that_names_no_page_is_refused_even_with_no_leader_connected() {
    // Given a server nobody has connected to.
    let live = live();

    // When a save naming no page arrives.
    let (status, _) = save(&live, None, SAVED).await;

    // Then it is refused, and nothing was written.
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
}

#[rstest::rstest]
#[tokio::test]
async fn a_save_from_a_page_the_server_has_never_seen_is_refused() {
    // Given a leader, connected.
    let live = live();
    let (_leader, _) = Page::open(&live).await;

    // When a save arrives naming a page that never opened a socket.
    let (status, _) = save(&live, Some("never-connected"), SAVED).await;

    // Then it is refused: a token alone makes no page a leader.
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_cannot_take_leadership_by_saving() {
    // Given a leader and a follower.
    let live = live();
    let (_leader, _) = Page::open(&live).await;
    let (follower, _) = Page::open(&live).await;

    // When the follower saves, then saves again.
    save(&live, Some(follower.token()), SAVED).await;
    let (status, _) = save(&live, Some(follower.token()), OTHER).await;

    // Then both are refused, so the second did not ride on the first.
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
}

#[rstest::rstest]
#[tokio::test]
async fn nothing_is_written_while_no_leader_is_connected() {
    // Given a leader, which then goes away.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let token = leader.token().to_owned();
    drop(leader);

    // When its save arrives after it has gone — in flight as it closed.
    let (status, _) = save(&live, Some(&token), SAVED).await;

    // Then it is refused: a seat held for a departed leader does not let its save through.
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
}

// ---------------------------------------------------------------- a leader's save

#[rstest::rstest]
#[tokio::test]
async fn a_leaders_save_is_written_and_reaches_every_follower() {
    // Given a leader and two followers.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (mut one, _) = Page::open(&live).await;
    let (mut two, _) = Page::open(&live).await;

    // When the leader saves a board.
    let (status, _) = save(&live, Some(leader.token()), SAVED).await;

    // Then it is 200, the file holds exactly it, and each follower is told that board.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_disk(&live).as_deref(), Some(SAVED));
    for follower in [&mut one, &mut two] {
        let told = follower.recv_json().await;
        assert_eq!(at(&told, &["board", "tabs", "0", "name"]), "Saved");
        assert_eq!(at(&told, &["seq"]), 1);
    }
}

#[rstest::rstest]
#[tokio::test]
async fn a_leader_is_not_told_its_own_save() {
    // Given a leader, which saves.
    let live = live();
    let (mut leader, _) = Page::open(&live).await;

    // When it saves.
    save(&live, Some(leader.token()), SAVED).await;

    // Then no frame at all reaches its socket: it made the board and already holds it.
    assert!(leader.silent_for(SILENCE).await);
}

// ---------------------------------------------------------------- the leader going away

#[rstest::rstest]
#[tokio::test]
async fn the_leader_leaving_tells_no_page_it_leads() {
    // Given a leader and a follower.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (mut follower, _) = Page::open(&live).await;

    // When the leader goes away.
    drop(leader);

    // Then the follower is told there is no leader, and is NOT told it leads.
    let told = follower.recv_json().await;
    assert_eq!(told.get("role"), Some(&Value::Null));
    assert_eq!(told.get("leader"), Some(&Value::Null));
    assert!(follower.silent_for(SILENCE).await);
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_opening_while_a_departed_leaders_seat_is_held_is_a_follower() {
    // Given a leader that went away a moment ago, its seat held — and a follower still
    // connected, which is who the seat is held FOR.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (witness, _) = Page::open(&live).await;
    drop(leader);

    // When a page opens.
    let (page, hello) = Page::open(&live).await;

    // Then it is a follower, and it cannot write: nobody is promoted into a held seat.
    assert_eq!(at(&hello, &["role"]), "follower");
    let (status, _) = save(&live, Some(page.token()), SAVED).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
    drop(witness);
}

#[rstest::rstest]
#[tokio::test]
async fn a_leader_that_returns_inside_the_grace_period_resumes_and_keeps_its_board() {
    // Given a leader that saved, then dropped — while a follower stayed on the board, which
    // is whose sake the seat is held for.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (_witness, _) = Page::open(&live).await;
    let token = leader.token().to_owned();
    save(&live, Some(&token), SAVED).await;
    drop(leader);

    // When it reconnects.
    let (leader, hello) = Page::connect(&live, &token).await;

    // Then it is the leader again and NOT newly named, so it keeps the board it holds.
    assert_eq!(at(&hello, &["role"]), "leader");
    assert_eq!(at(&hello, &["fresh"]), false);
    // And its save is still the one that is written.
    let (status, _) = save(&live, Some(leader.token()), OTHER).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_disk(&live).as_deref(), Some(OTHER));
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_claiming_inside_the_grace_period_takes_the_seat() {
    // Given a leader that went away, its seat held, and a follower still connected.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (mut follower, _) = Page::open(&live).await;
    drop(leader);

    // When the follower claims: a hand outranks a seat held for a page that may not return.
    follower.send_json(json!({ "claim": 1 })).await;

    // Then it is told no leader first (the departure), then that it leads — and its save is
    // written at once.
    assert_eq!(follower.recv_json().await.get("role"), Some(&Value::Null));
    assert_eq!(at(&follower.recv_json().await, &["role"]), "leader");
    let (status, _) = save(&live, Some(follower.token()), SAVED).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_disk(&live).as_deref(), Some(SAVED));
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_that_reconnects_while_the_leader_is_away_stays_a_follower() {
    // Given a leader and a follower; the leader goes away — its seat held — and a second
    // follower stays, so the board is not empty and nothing is forgotten.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (witness, _) = Page::open(&live).await;
    let (follower, _) = Page::open(&live).await;
    let token = follower.token().to_owned();
    drop(follower);
    drop(leader);

    // When the follower comes back. The leader's seat is still held.
    let (follower, hello) = Page::connect(&live, &token).await;

    // Then it is a follower still: reconnecting is not a claim.
    assert_eq!(at(&hello, &["role"]), "follower");
    let (status, _) = save(&live, Some(follower.token()), SAVED).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
    drop(witness);
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_that_reconnects_and_wants_to_lead_must_claim() {
    // Given a leader and two followers; the leader goes away, and so does one follower, while
    // the other stays — so the board is not empty and the departed are remembered.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (witness, _) = Page::open(&live).await;
    let (follower, _) = Page::open(&live).await;
    let token = follower.token().to_owned();
    drop(follower);
    drop(leader);

    // When it comes back and then claims.
    let (mut follower, hello) = Page::connect(&live, &token).await;
    assert_eq!(at(&hello, &["role"]), "follower");
    follower.send_json(json!({ "claim": 1 })).await;

    // Then it leads, and its save is written.
    assert_eq!(at(&follower.recv_json().await, &["role"]), "leader");
    let (status, _) = save(&live, Some(&token), SAVED).await;
    assert_eq!(status, StatusCode::OK);
    drop(witness);
}

// ---------------------------------------------------------------- liveness

#[rstest::rstest]
#[tokio::test]
async fn a_beat_is_answered_with_the_same_frame() {
    // Given a follower with an open socket.
    let live = live();
    let (_leader, _) = Page::open(&live).await;
    let (mut follower, _) = Page::open(&live).await;

    // When it sends a beat.
    follower.send_json(json!({ "beat": 1 })).await;

    // Then the same frame comes back, and nothing else does.
    assert_eq!(follower.recv_json().await, json!({ "beat": 1 }));
    assert!(follower.silent_for(SILENCE).await);
}

#[rstest::rstest]
#[tokio::test]
async fn a_leader_beat_is_answered_too() {
    // Given a leader with an open socket.
    let live = live();
    let (mut leader, _) = Page::open(&live).await;

    // When it sends a beat, alongside a view.
    leader
        .send_json(json!({ "beat": 1, "view": { "tab": 0 } }))
        .await;

    // Then the beat is answered — a leader's socket can die as silently as a follower's.
    assert_eq!(
        leader.recv_json().await,
        json!({ "beat": 1, "view": { "tab": 0 } })
    );
}

// ---------------------------------------------------------------- whether the seat was claimed

#[rstest::rstest]
#[tokio::test]
async fn a_seat_a_page_is_named_to_is_not_claimed() {
    // Given the first page, named leader because nobody else was.
    let live = live();
    let (_leader, leader_hello) = Page::open(&live).await;
    assert_eq!(at(&leader_hello, &["claimed"]), false);

    // When a second page connects, and reads who leads.
    let (_follower, hello) = Page::open(&live).await;

    // Then the holder did not claim: a leader that returns to this hello reclaims.
    assert_eq!(at(&hello, &["claimed"]), false);
}

#[rstest::rstest]
#[tokio::test]
async fn a_seat_a_follower_takes_by_claiming_is_claimed() {
    // Given a leader and a follower.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (mut claimant, _) = Page::open(&live).await;

    // When the follower claims, and the old leader drops and returns.
    claimant.send_json(json!({ "claim": 1 })).await;
    let token = leader.token().to_owned();
    drop(leader);
    let (_leader, hello) = Page::connect(&live, &token).await;

    // Then the hello names it a follower of a CLAIMED seat: a hand took it, and it obeys.
    assert_eq!(at(&hello, &["role"]), "follower");
    assert_eq!(at(&hello, &["claimed"]), true);
    assert_eq!(at(&hello, &["leader"]), json!(claimant.token()));
}

#[rstest::rstest]
#[tokio::test]
async fn a_claimed_seat_keeps_being_claimed_while_its_holder_drops_and_returns() {
    // Given a follower that claimed, and then drops.
    let live = live();
    let (_first, _) = Page::open(&live).await;
    let (mut claimant, _) = Page::open(&live).await;
    claimant.send_json(json!({ "claim": 1 })).await;
    let token = claimant.token().to_owned();
    drop(claimant);

    // When it comes back, and a page opens beside it.
    let (_claimant, own) = Page::connect(&live, &token).await;
    assert_eq!(at(&own, &["role"]), "leader");
    let (_other, hello) = Page::open(&live).await;

    // Then the seat is still claimed: a drop does not turn a hand into an accident.
    assert_eq!(at(&hello, &["claimed"]), true);
}

// ---------------------------------------------------------------- the last page leaving

#[rstest::rstest]
#[tokio::test]
async fn a_page_opening_after_the_last_one_left_is_the_leader() {
    // Given a leader that closed — a device reloading its one tab — moments ago.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    drop(leader);

    // When a page opens.
    let (page, hello) = Page::open(&live).await;

    // Then it is the leader, with no click: nobody is on the board to hold the seat for.
    assert_eq!(at(&hello, &["role"]), "leader");
    let (status, _) = save(&live, Some(page.token()), SAVED).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_disk(&live).as_deref(), Some(SAVED));
}

#[rstest::rstest]
#[tokio::test]
async fn a_leader_returning_after_the_last_page_left_is_not_recognised() {
    // Given a leader that saved, and was then the last page to leave.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let token = leader.token().to_owned();
    save(&live, Some(&token), SAVED).await;
    drop(leader);

    // When it comes back — inside what would have been its grace period.
    let (leader, hello) = Page::connect(&live, &token).await;

    // Then nothing is remembered: it is a NEW page, named leader because nobody else is
    // there, and told so — so it takes the board from disk rather than trusting its own.
    assert_eq!(at(&hello, &["role"]), "leader");
    assert_eq!(at(&hello, &["fresh"]), true);
    assert_eq!(at(&hello, &["claimed"]), false);
    let (status, _) = save(&live, Some(leader.token()), OTHER).await;
    assert_eq!(status, StatusCode::OK);
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_returning_after_the_last_page_left_is_a_new_page_and_leads() {
    // Given a leader and a follower, and the follower is the last to leave.
    let live = live();
    let (leader, _) = Page::open(&live).await;
    let (follower, _) = Page::open(&live).await;
    let token = follower.token().to_owned();
    drop(leader);
    drop(follower);

    // When the old follower comes back.
    let (follower, hello) = Page::connect(&live, &token).await;

    // Then the server knows it not: it is the first page of a new board, and is named leader.
    // (The PAGE still knows it was a follower, and refuses — see the session's tests. The
    // server's half is only that it remembers nothing across an empty board.)
    assert_eq!(at(&hello, &["role"]), "leader");
    let (status, _) = save(&live, Some(follower.token()), SAVED).await;
    assert_eq!(status, StatusCode::OK);
}

// ---------------------------------------------------------------- releasing

#[rstest::rstest]
#[tokio::test]
async fn a_page_named_leader_that_releases_becomes_a_follower_and_cannot_write() {
    // Given the first page, named leader because nobody else was.
    let live = live();
    let (mut page, hello) = Page::open(&live).await;
    assert_eq!(at(&hello, &["role"]), "leader");

    // When it releases: it knows it has been a follower, and only a hand makes a leader.
    page.send_json(json!({ "release": 1 })).await;

    // Then it is a follower: told no page leads, and its save is refused with nothing written.
    let told = page.recv_json().await;
    assert_eq!(told.get("role"), Some(&Value::Null));
    assert_eq!(told.get("leader"), Some(&Value::Null));
    let (status, _) = save(&live, Some(page.token()), SAVED).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(on_disk(&live), None);
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_already_connected_when_a_seat_is_released_is_not_promoted() {
    // Given a leader and a follower; the leader then releases.
    let live = live();
    let (mut leader, _) = Page::open(&live).await;
    let (mut follower, follower_hello) = Page::open(&live).await;
    assert_eq!(at(&follower_hello, &["role"]), "follower");
    leader.send_json(json!({ "release": 1 })).await;

    // When the follower has been told the seat is empty.
    assert_eq!(follower.recv_json().await.get("role"), Some(&Value::Null));

    // Then it is a follower still — a seat emptied beside it is not a promotion — and
    // nothing is written until it claims, and then it is.
    let (status, _) = save(&live, Some(follower.token()), SAVED).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    follower.send_json(json!({ "claim": 1 })).await;
    assert_eq!(at(&follower.recv_json().await, &["role"]), "leader");
    let (status, _) = save(&live, Some(follower.token()), SAVED).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(on_disk(&live).as_deref(), Some(SAVED));
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_opening_after_a_release_is_the_leader_because_nobody_ever_led() {
    // Given a page that was named leader and released.
    let live = live();
    let (mut first, _) = Page::open(&live).await;
    first.send_json(json!({ "release": 1 })).await;

    // When a page opens.
    let (page, hello) = Page::open(&live).await;

    // Then it is the leader: it is a NEW page, nobody holds the seat, and the board it holds
    // is the file's. (A page that knows it was a follower refuses this hello itself.)
    assert_eq!(at(&hello, &["role"]), "leader");
    let (status, _) = save(&live, Some(page.token()), SAVED).await;
    assert_eq!(status, StatusCode::OK);
}

// ---------------------------------------------------------------- the view

#[rstest::rstest]
#[tokio::test]
async fn a_follower_is_shown_the_leader_view() {
    // Given a leader and a follower.
    let live = live();
    let (mut leader, _) = Page::open(&live).await;
    let (mut follower, _) = Page::open(&live).await;

    // When the leader sends its view.
    leader
        .send_json(json!({ "view": { "tab": 1, "camera": { "x": 10, "y": 20, "scale": 2 } } }))
        .await;

    // Then the follower is told it, exactly.
    assert_eq!(
        follower.recv_json().await,
        json!({ "view": { "tab": 1, "camera": { "x": 10, "y": 20, "scale": 2 } } })
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_late_page_is_shown_the_saved_board_and_the_leader_view() {
    // Given a leader that saved and sent its view.
    let live = live();
    let (mut leader, _) = Page::open(&live).await;
    leader
        .send_json(json!({ "view": { "tab": 1, "camera": { "x": 10, "y": 20, "scale": 2 } } }))
        .await;
    save(&live, Some(leader.token()), SAVED).await;

    // When a page joins late.
    let (page, hello) = Page::open(&live).await;

    // Then it opens on the saved board, with the leader's view, and is a follower.
    assert_eq!(at(&hello, &["board", "tabs", "0", "name"]), "Saved");
    assert_eq!(at(&hello, &["seq"]), 1);
    assert_eq!(at(&hello, &["view", "camera", "scale"]), 2);
    assert_eq!(at(&hello, &["role"]), "follower");
    drop(page);
}

#[rstest::rstest]
#[tokio::test]
async fn a_follower_view_is_dropped() {
    // Given a leader and a follower.
    let live = live();
    let (mut leader, _) = Page::open(&live).await;
    let (mut follower, _) = Page::open(&live).await;

    // When the follower sends a view.
    follower
        .send_json(json!({ "view": { "tab": 0, "camera": { "x": 1, "y": 2, "scale": 3 } } }))
        .await;

    // Then the leader is told nothing: no frame at all reaches its socket.
    assert!(leader.silent_for(SILENCE).await);
}

// ---------------------------------------------------------------- what a page opens on

#[rstest::rstest]
#[tokio::test]
async fn a_page_joining_a_server_with_a_board_on_disk_opens_on_it() {
    // Given a board.json already on disk.
    let live = live();
    std::fs::write(live.dir.path().join("board.json"), SAVED).expect("seed");

    // When a page connects.
    let (_page, hello) = Page::open(&live).await;

    // Then its hello carries that board.
    assert_eq!(at(&hello, &["board", "tabs", "0", "name"]), "Saved");
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_joining_after_the_file_changed_opens_on_the_file() {
    // Given a leader, and a board.json that then changes underneath the server.
    let live = live();
    let (_leader, _) = Page::open(&live).await;
    std::fs::write(live.dir.path().join("board.json"), SAVED).expect("seed");
    std::fs::write(live.dir.path().join("board.json"), OTHER).expect("replace");

    // When a page joins.
    let (_page, hello) = Page::open(&live).await;

    // Then it opens on the file as it is now: nothing held in memory stands in for it.
    assert_eq!(at(&hello, &["board", "tabs", "0", "name"]), "Other");
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_joining_a_fresh_project_opens_on_no_board() {
    // Given a project with no board.json.
    let live = live();

    // When a page connects.
    let (_page, hello) = Page::open(&live).await;

    // Then its hello carries no board.
    assert_eq!(at(&hello, &["board"]), Value::Null);
}

#[rstest::rstest]
#[tokio::test]
async fn the_grace_period_is_thirty_seconds() {
    // Given the server's grace period.
    // When it is read.
    // Then it is long enough to outlast a client's backoff (which tops out at 8 s) and no
    // longer: a seat held is a seat nobody else may take by opening the board.
    assert_eq!(
        pinboard_board::sync::GRACE,
        std::time::Duration::from_secs(30)
    );
}
