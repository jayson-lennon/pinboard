//! The sync socket: the one thing that knows which open page is the leader.
//!
//! Every open page holds one websocket to `/sync`. The server is the only authority on
//! roles: it names a page the leader when it connects and no page holds leadership, and it
//! moves leadership only when a follower asks. A follower never sends a board; the leader's
//! board reaches every follower through the page's socket, so nothing a follower does can
//! reach `board.json`.
//!
//! What each page sends, as one JSON object per text frame:
//!   `{"claim":1}`     a follower takes leadership (a leader's own claim is a no-op)
//!   `{"view":{…}}`    the leader's active tab and camera, forwarded to every follower
//!
//! What each page receives:
//!   `{"hello":{"id":N,"role":"leader"|"follower","leader":N|null,"board":{…}|null,"seq":n,"view":{…}?}}`
//!                     the first frame: the page's own id (its saves name it), its role,
//!                     the leader's id, board.json as it is on disk, and the leader's view
//!                     when there is one
//!   `{"role":"leader"|"follower","leader":N}`   this page took leadership, or lost it to another
//!   `{"role":null,"leader":null}`               the leader went away; every follower keeps its role
//!   `{"board":{…},"seq":n}`   a save landed; every page gets the board it wrote
//!   `{"view":{…}}`            the leader moved; followers get it
//!   `{"error":"…"}`           a frame the server could not read; the socket stays open
//!
//! The board never travels on the way IN. A leader saves through `/save` as it always did,
//! the server writes it, and only then hands the same bytes to every page — so the board a
//! follower holds and the board on disk are one value that cannot disagree.
//!
//! `seq` counts saved boards since the server started, and is what tells a page a board it
//! already holds from a new one.
//!
//! The board held here is whatever was last saved — never parsed beyond "it is JSON",
//! exactly as `/save` has always treated it. It has ONE job: telling the pages that are
//! already connected about a save. A page that joins is handed the board ON DISK, read as
//! it joins, never the held copy — so the file stays the only truth, and a board.json
//! changed underneath the server (a restore, a checkout, a hand edit) is what the next page
//! opens on, exactly as a single device would have.
//!
//! With no leader connected (a script, the Rust tests, a board nobody has open) `/save`
//! still writes, as it always did: one device with no socket is the device that has always
//! existed.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tracing::instrument;

use crate::BoardState;

/// The folder token a `/sync` request names, the same one `/save` carries.
pub const FOLDER_QUERY: &str = "folder";

/// A page's role, as the page is told it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// The one page whose saves are accepted.
    Leader,
    /// A page that only receives.
    Follower,
}

impl Role {
    /// The word the wire uses.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Role::Leader => "leader",
            Role::Follower => "follower",
        }
    }
}

/// The last board saved, and how many saves have landed.
#[derive(Debug, Clone, PartialEq)]
pub struct Current {
    /// The board as last saved, parsed.
    pub board: Value,
    /// How many boards have been saved since the server started.
    pub seq: u64,
}

/// What the leader is looking at: its active tab and that tab's camera, unparsed.
type View = Value;

/// The channel one page's socket is fed through.
type Out = mpsc::UnboundedSender<String>;

/// Everything the sync socket and `/save` share: who is connected, who leads, and the board.
///
/// Locked as one unit on purpose. Leadership changes and page departures each read two facts
/// — the leader's id and the set of pages — and the two must never be seen out of step, or
/// two pages could each be told they are the leader.
#[derive(Default)]
struct Pages {
    /// Every connected page, by id.
    connected: HashMap<u64, Out>,
    /// The page that holds leadership, while it is connected.
    leader: Option<u64>,
    /// The next page id.
    next_id: u64,
}

/// The slice's shared state.
pub struct Sync {
    pages: Mutex<Pages>,
    /// The board as last saved, and how many saves have landed.
    current: Mutex<Option<Current>>,
    /// The leader's last view, kept so a page that connects late is not shown a stale frame.
    view: Mutex<Option<View>>,
    seq: AtomicU64,
}

impl Default for Sync {
    fn default() -> Self {
        Self {
            pages: Mutex::new(Pages::default()),
            current: Mutex::new(None),
            view: Mutex::new(None),
            seq: AtomicU64::new(0),
        }
    }
}

/// A poisoned lock means a thread panicked mid-update. Every value here is rebuilt from the
/// pages still connected, so carrying on is safe and better than taking the server down.
fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A page as it is known the moment its socket is accepted.
pub struct Welcome {
    /// The page's own id.
    pub id: u64,
    /// Its role.
    pub role: Role,
    /// The leader's id, when one is connected.
    pub leader: Option<u64>,
    /// How many boards have been saved since the server started.
    pub seq: u64,
    /// The leader's view, when there is a leader and it has sent one.
    pub view: Option<View>,
}

impl Welcome {
    /// The first frame a page receives. `board` is the board.json on disk as this page
    /// joined — null when there is none yet, which a fresh project answers the same way.
    #[must_use]
    fn hello(&self, board: Option<&Value>) -> Value {
        let mut hello = serde_json::Map::new();
        hello.insert("id".into(), json!(self.id));
        hello.insert("role".into(), json!(self.role.as_str()));
        hello.insert("leader".into(), json!(self.leader));
        hello.insert("board".into(), board.cloned().unwrap_or(Value::Null));
        hello.insert("seq".into(), json!(self.seq));
        if let Some(view) = &self.view {
            hello.insert("view".into(), view.clone());
        }
        json!({ "hello": Value::Object(hello) })
    }
}

impl Sync {
    /// The state the slice is mounted with.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A page connected. It becomes the leader when nobody holds leadership; otherwise it is
    /// a follower. Returns its welcome and the channel its socket is fed through.
    pub fn join(&self) -> (Welcome, mpsc::UnboundedReceiver<String>) {
        let (out, inbox) = mpsc::unbounded_channel::<String>();
        let (id, role, leader) = {
            let mut pages = locked(&self.pages);
            let id = pages.next_id;
            pages.next_id += 1;
            let role = if pages.leader.is_none() {
                pages.leader = Some(id);
                Role::Leader
            } else {
                Role::Follower
            };
            pages.connected.insert(id, out.clone());
            (id, role, pages.leader)
        };
        tracing::debug!(id, role = role.as_str(), "page joined");
        (
            Welcome {
                id,
                role,
                leader,
                seq: self.seq.load(Ordering::SeqCst),
                view: locked(&self.view).clone(),
            },
            inbox,
        )
    }

    /// A page's socket closed. Leadership is not handed on: a follower whose leader goes away
    /// stays a follower until someone takes leadership.
    pub fn leave(&self, id: u64) {
        let mut pages = locked(&self.pages);
        pages.connected.remove(&id);
        if pages.leader == Some(id) {
            pages.leader = None;
            tracing::debug!(id, "the leader left");
            // Tell every remaining page there is no leader, so no follower believes it is
            // following one. The role each keeps is its own, so the frame names no role.
            let line = json!({ "role": null, "leader": null }).to_string();
            for out in pages.connected.values() {
                let _ = out.send(line.clone());
            }
        } else {
            tracing::debug!(id, "a follower left");
        }
    }

    /// `id` asks for leadership. A follower always gets it: the page that was leader is told
    /// it is a follower now. A leader's own claim changes nothing.
    pub fn claim(&self, id: u64) {
        let mut pages = locked(&self.pages);
        if !pages.connected.contains_key(&id) {
            return;
        }
        let Some(previous) = pages.leader else {
            pages.leader = Some(id);
            let line = json!({ "role": Role::Leader.as_str(), "leader": id }).to_string();
            if let Some(out) = pages.connected.get(&id) {
                let _ = out.send(line);
            }
            return;
        };
        if previous == id {
            return;
        }
        pages.leader = Some(id);
        tracing::debug!(from = previous, to = id, "leadership taken");
        for (other, out) in &pages.connected {
            let role = if *other == id {
                Role::Leader
            } else {
                Role::Follower
            };
            let line = json!({ "role": role.as_str(), "leader": id }).to_string();
            let _ = out.send(line);
        }
    }

    /// Is `id` the leader? `None` when `id` is not connected.
    #[must_use]
    pub fn role_of(&self, id: u64) -> Option<Role> {
        let pages = locked(&self.pages);
        if !pages.connected.contains_key(&id) {
            return None;
        }
        Some(if pages.leader == Some(id) {
            Role::Leader
        } else {
            Role::Follower
        })
    }

    /// The leader's view. Kept for late joiners and forwarded to every other page.
    pub fn view(&self, id: u64, view: &Value) {
        let pages = locked(&self.pages);
        if pages.leader != Some(id) {
            return;
        }
        *locked(&self.view) = Some(view.clone());
        let line = json!({ "view": view }).to_string();
        for (other, out) in &pages.connected {
            if *other != id {
                let _ = out.send(line.clone());
            }
        }
    }

    /// A save landed: the board every page is shown is now this one.
    pub fn saved(&self, board: &Value) {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        *locked(&self.current) = Some(Current {
            board: board.clone(),
            seq,
        });
    }

    /// Tell every connected page the board that just saved, so each holds what is on disk.
    pub fn announce(&self) {
        let current = locked(&self.current).clone();
        let Some(current) = current else {
            return;
        };
        let line = json!({ "board": current.board, "seq": current.seq }).to_string();
        for out in locked(&self.pages).connected.values() {
            let _ = out.send(line.clone());
        }
    }

    /// Send one page its own line. A page that is gone is not an error: its socket ended
    /// first and it will be forgotten in a moment.
    pub fn tell(&self, id: u64, line: String) {
        let pages = locked(&self.pages);
        if let Some(out) = pages.connected.get(&id) {
            let _ = out.send(line);
        }
    }

    /// The state a handler reads: how many pages are connected and whether one leads.
    #[must_use]
    pub fn census(&self) -> (usize, Option<u64>) {
        let pages = locked(&self.pages);
        (pages.connected.len(), pages.leader)
    }
}

/// The query a `/sync` request carries.
#[derive(serde::Deserialize)]
pub struct SyncQuery {
    /// The folder token, the same one `/save` names.
    pub folder: Option<String>,
}

/// `GET /sync`: upgrade the page's websocket and run it until the page goes away.
///
/// The folder check comes first, as on `/save`: a page the server has moved out from under
/// must not be told it leads a board that is no longer its own.
#[instrument(level = "debug", skip_all)]
pub async fn sync(
    State(state): State<BoardState>,
    axum::extract::Query(q): axum::extract::Query<SyncQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if q.folder.as_deref() != Some(state.project.folder_token()) {
        tracing::debug!("sync for another folder; refused");
        return pinboard_host::json_error(
            axum::http::StatusCode::CONFLICT,
            &json!({
                "error": "another project folder is being served",
                "folder": state.project.folder_token(),
            }),
        );
    }
    // No cap below `/save`'s: a board is the user's to grow, and a frame limit would drop a
    // follower the moment its board grew past it. Chromium sends frames of about 128 KiB, so
    // the frame limit only ever matters for a client that is not a browser.
    ws.max_message_size(usize::MAX)
        .max_frame_size(usize::MAX)
        .on_upgrade(move |socket| run(state, socket))
}

/// One page's socket, from the welcome to the close.
///
/// The socket is split: a reader task owns the incoming half and this loop owns the outgoing
/// half, because a pending `recv` borrows the whole socket and would leave no way to send
/// while the page is quiet. The loop ends when the reader ends — the page closed, or its
/// connection dropped — or when a send fails, and either way the page is then forgotten.
/// Waiting only on the outgoing channel left a page in the table forever once its socket
/// had closed, still holding leadership.
async fn run(state: BoardState, socket: WebSocket) {
    use futures_util::{SinkExt, StreamExt};

    // The board this page opens on is the board.json on disk, read as it joins — never a
    // copy held in memory. The file is the only truth: a leader writes it, the static slice
    // serves a fresh page from it, and a joining page is handed the same bytes. A board
    // changed underneath the server (a restore, a checkout) is therefore what the next page
    // opens on, exactly as it would have been with no socket at all.
    let board = read_board(Arc::clone(&state.project)).await;
    let (welcome, mut inbox) = state.sync.join();
    let id = welcome.id;
    let (mut sink, stream) = socket.split();
    if sink
        .send(Message::text(welcome.hello(board.as_ref()).to_string()))
        .await
        .is_err()
    {
        state.sync.leave(id);
        return;
    }
    let mut reader = tokio::spawn(read_half(Arc::clone(&state.sync), id, stream));
    let reason = loop {
        tokio::select! {
            line = inbox.recv() => {
                let Some(line) = line else { break "the page's channel closed"; };
                if sink.send(Message::text(line)).await.is_err() { break "a send failed"; }
            }
            ended = &mut reader => {
                if ended.is_err() { break "the reader panicked"; }
                break "the page closed";
            }
        }
    };
    reader.abort();
    let _ = sink.close().await;
    tracing::debug!(id, reason, "page left");
    state.sync.leave(id);
}

/// `board.json` as it is on disk right now, parsed. `None` when there is no file yet (a
/// fresh project) or it is not JSON — so a page opens on nothing, as a page with no server
/// would, and a malformed file is left for the leader's next save to replace.
async fn read_board(project: Arc<pinboard_host::Project>) -> Option<Value> {
    match tokio::fs::read(project.board()).await {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes).ok(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            tracing::warn!(%error, "board.json could not be read for a joining page");
            None
        }
    }
}

/// Read one page's frames until it closes, and act on each. Ends on the page's close, on a
/// read error, or when the task is aborted because the writer could not send any more.
async fn read_half(
    sync: Arc<Sync>,
    id: u64,
    mut stream: futures_util::stream::SplitStream<WebSocket>,
) {
    use futures_util::StreamExt as _;
    while let Some(Ok(frame)) = stream.next().await {
        match frame {
            Message::Text(text) => {
                if let Err(error) = on_frame(&sync, id, &text) {
                    tracing::debug!(%error, "sync frame refused");
                    // A malformed frame is not a reason to drop a page from a board it is
                    // still reading, so it is answered and the socket stays open. The answer
                    // goes out through the page's own channel, behind whatever it is owed.
                    sync.tell(id, json!({ "error": error }).to_string());
                }
            }
            // A ping is answered by the library itself; a binary frame is not ours.
            Message::Binary(_) | Message::Ping(_) | Message::Pong(_) => {}
            Message::Close(_) => break,
        }
    }
}

/// One text frame from page `id`. `Err` is sent back to that page as `{"error": …}` and
/// the socket stays open — a malformed frame is not a reason to drop a page from a board it
/// is still reading.
fn on_frame(sync: &Sync, id: u64, text: &str) -> Result<(), String> {
    let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let Some(object) = value.as_object() else {
        return Err("expected an object".to_owned());
    };
    if object.contains_key("claim") {
        sync.claim(id);
    }
    if let Some(view) = object.get("view") {
        sync.view(id, view);
    }
    Ok(())
}
