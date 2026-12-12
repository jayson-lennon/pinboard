//! The sync socket: the one thing that knows which open page is the leader.
//!
//! Every open page holds one websocket to `/sync`. The server is the only authority on
//! roles, and a page becomes the leader in exactly two ways: it is the first page to open
//! the board, or a human pressed the role control on that page. Nothing else moves
//! leadership — in particular a page that reconnects after a drop is never promoted, because
//! a page that vanished and came back holds a board nobody has seen since. The server
//! enforces that for a page it remembers, and a page it has forgotten enforces it itself:
//! named leader on its return, it sends `release`, sits down as a follower, and waits.
//!
//! A page is KNOWN to the server by a token it makes for itself at boot (`t` in the socket
//! URL, `page` in a save). The token is what lets a page that reconnects be recognised as
//! the page it was: its role is kept across the drop, so a follower that comes back is a
//! follower, and a leader that comes back inside the grace period resumes its seat.
//!
//! Only the connected leader's save is written. With no leader connected nothing is
//! written at all — not a save that names no page, not a page the server has never seen.
//! A follower cannot change the board by construction: there is no state of the server in
//! which its save is accepted.
//!
//! What each page sends, as one JSON object per text frame:
//!   `{"claim":1}`     a follower takes leadership (a leader's own claim is a no-op)
//!   `{"release":1}`   a page named leader that will not have it gives the seat back
//!   `{"view":{…}}`    the leader's active tab and camera, forwarded to every follower
//!
//! What each page receives:
//!   `{"hello":{"id":T,"role":"leader"|"follower","leader":T|null,"fresh":true|false,"claimed":true|false,"board":{…}|null,"seq":n,"view":{…}?}}`
//!                     the first frame: the page's own token, its role, the leader's token,
//!                     whether this page is being NAMED leader now rather than resuming as
//!                     one, whether the leader holds the seat because a page CLAIMED it (a
//!                     hand on the role control) rather than was named to it, board.json as
//!                     it is on disk, and the leader's view when there is one
//!   `{"role":"leader"|"follower","leader":N}`   this page took leadership, or lost it to another
//!   `{"role":null,"leader":null}`               the leader went away; every follower keeps its role
//!   `{"board":{…},"seq":n}`   a save landed; every FOLLOWER gets the board as written
//!   `{"view":{…}}`            the leader moved; followers get it
//!   `{"beat":1}`              ↔ a liveness probe, answered with the same frame
//!   `{"error":"…"}`           a frame the server could not read; the socket stays open
//!
//! The board never travels on the way IN. A leader saves through `/save` as it always did,
//! the server writes it, and only then hands the same bytes to every page — so the board a
//! follower holds and the board on disk are one value that cannot disagree.
//!
//! `seq` counts saved boards since the server started, and is what tells a page a board it
//! already holds from a new one.
//!
//! The server holds no board. A save's bytes are written to disk and handed to the pages
//! that are connected, and then let go; a page that joins is handed board.json as it is on
//! disk, read as it joins. The file is the only truth — a board.json changed underneath the
//! server (a restore, a checkout, a hand edit) is what the next page opens on, exactly as a
//! single device would have seen it.
//!
//! `seq` counts saved boards since the server started, and is what tells a page a board it
//! already holds from a new one.
//!
//! The token in the URL is the page's identity and nothing else. It is not a secret: it
//! names a page so the server can tell one page's save from another's, and the page that
//! holds it is the only thing that ever sends it.
//!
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

/// What the leader is looking at: its active tab and that tab's camera, unparsed.
type View = Value;

/// The channel one page's socket is fed through.
type Out = mpsc::UnboundedSender<String>;

/// How long a leader's seat is held after its socket drops.
///
/// A drop is usually a blip — a laptop sleeping, a wifi hole — and the page reopens its
/// socket at once (0.5 s at first, backing off). Inside this window the seat is the departed
/// leader's and no page is promoted into it, so a leader that comes back resumes as leader.
/// It costs nothing to hold: the one thing it blocks is an automatic promotion, which never
/// happens anyway, and a follower's explicit claim takes the seat at once.
pub const GRACE: std::time::Duration = std::time::Duration::from_secs(30);

/// One page the server knows about, connected or — inside the grace period — recently gone.
struct Known {
    /// Its role, kept across a drop so a returning page is the page it was.
    role: Role,
    /// The channel its socket is fed through, while it is connected.
    out: Option<Out>,
    /// When its socket dropped, while it is gone. A page is remembered for the grace period
    /// and then forgotten, so a server that runs for days does not keep every tab that was
    /// ever opened on the board.
    gone: Option<std::time::Instant>,
}

/// Everything the sync socket and `/save` share: who is connected, who leads, and the board.
///
/// Locked as one unit on purpose. Leadership changes and page departures each read two facts
/// — the leader's id and the set of pages — and the two must never be seen out of step, or
/// two pages could each be told they are the leader.
#[derive(Default)]
struct Pages {
    /// Every page the server knows, by token. A page stays here through the grace period
    /// after its socket drops, so it is recognised when it returns.
    known: HashMap<String, Known>,
    /// The page that holds leadership, while anyone does.
    leader: Option<String>,
    /// When the leader's seat was vacated by a drop and not by a claim. Inside `GRACE` of
    /// this instant the seat is still the departed leader's: no page is promoted into it,
    /// and the leader that returns resumes. After it the seat is vacant for real.
    vacated: Option<std::time::Instant>,
    /// Whether the leader holds the seat because a page CLAIMED it — a hand on the role
    /// control — rather than because it was the first page, or resumed after a drop. It is
    /// what tells a leader that comes back to a server which has forgotten it whether its
    /// demotion was someone's click (which it obeys) or the server's blank memory (which it
    /// reclaims from). See [`Sync::claim`].
    claimed: bool,
}

impl Pages {
    /// Forget every page whose grace period has run out. Until then a departed page is
    /// remembered: the leader's seat is held for it and no page is promoted into the gap.
    /// After it the seat is vacant for real, and a page that returns is one the server has
    /// never seen. Such a page is named leader if nobody holds the seat — and refuses, by
    /// `release`, if it knows it was a follower; the server's memory is short and the
    /// page's is not, which is why the rule is checked on both sides.
    fn expire_grace(&mut self) {
        self.known.retain(|_, known| {
            known.gone.is_none_or(|at| {
                let held = at.elapsed() < GRACE;
                if !held {
                    tracing::debug!(role = known.role.as_str(), "a departed page was forgotten");
                }
                held
            })
        });
        if self.vacated.is_some_and(|at| at.elapsed() >= GRACE) {
            if self.leader.is_some() {
                tracing::debug!("the leader's seat was released");
            }
            self.leader = None;
            self.vacated = None;
        }
    }
}

/// The slice's shared state.
pub struct Sync {
    pages: Mutex<Pages>,
    /// The leader's last view, kept so a page that connects late is not shown a stale frame.
    view: Mutex<Option<View>>,
    seq: AtomicU64,
}

impl Default for Sync {
    fn default() -> Self {
        Self {
            pages: Mutex::new(Pages::default()),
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
    /// Its token, the identity it presented.
    pub token: String,
    /// Its role.
    pub role: Role,
    /// Whether this page is being NAMED leader now — it is new and nobody leads, or its seat
    /// was taken and given back — rather than resuming as the leader it already was. A page
    /// named leader now takes the board from disk; one resuming keeps its own.
    pub fresh: bool,
    /// Whether the leader holds the seat because a page claimed it (a hand on the role
    /// control) rather than was named to it.
    pub claimed: bool,
    /// The leader's token, when one holds leadership.
    pub leader: Option<String>,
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
        hello.insert("id".into(), json!(self.token));
        hello.insert("role".into(), json!(self.role.as_str()));
        hello.insert("fresh".into(), json!(self.fresh));
        hello.insert("claimed".into(), json!(self.claimed));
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

    /// A page connected, presenting `token`. It is recognised if the server already knows
    /// that token and keeps the role it had; otherwise it is new, and becomes the leader when
    /// nobody holds leadership — the one way a page is promoted with nobody pressing
    /// anything. Returns its welcome and the channel its socket is fed through.
    pub fn join(&self, token: &str) -> (Welcome, mpsc::UnboundedReceiver<String>) {
        let (out, inbox) = mpsc::unbounded_channel::<String>();
        let mut pages = locked(&self.pages);
        pages.expire_grace();
        let token = token.to_owned();
        let (role, fresh) = match pages.known.get_mut(&token) {
            // A page the server knows, coming back. It is what it was: a follower is never
            // promoted by reconnecting, and a leader whose seat was held for it resumes.
            Some(known) => {
                let role = known.role;
                known.out = Some(out.clone());
                known.gone = None;
                if role == Role::Leader {
                    pages.vacated = None;
                }
                (role, false)
            }
            None => {
                let role = if pages.leader.is_none() {
                    pages.leader = Some(token.clone());
                    // Named to an empty seat: the first page, or the first to return to a
                    // server that restarted. Nobody's hand is behind it.
                    pages.claimed = false;
                    Role::Leader
                } else {
                    Role::Follower
                };
                pages.known.insert(
                    token.clone(),
                    Known {
                        role,
                        out: Some(out.clone()),
                        gone: None,
                    },
                );
                (role, role == Role::Leader)
            }
        };
        tracing::debug!(token, role = role.as_str(), fresh, "page joined");
        (
            Welcome {
                token,
                role,
                fresh,
                claimed: pages.claimed,
                leader: pages.leader.clone(),
                seq: self.seq.load(Ordering::SeqCst),
                view: locked(&self.view).clone(),
            },
            inbox,
        )
    }

    /// A page's socket closed. Its seat is HELD for the grace period rather than freed at
    /// once, so a leader on a blip that reopens its socket is recognised and resumes, and no
    /// page is promoted into the gap. Leadership is never handed on automatically: a
    /// follower whose leader goes away stays a follower until someone takes leadership.
    pub fn leave(&self, token: &str) {
        let mut pages = locked(&self.pages);
        pages.expire_grace();
        let Some(known) = pages.known.get_mut(token) else {
            return;
        };
        known.out = None;
        known.gone = Some(std::time::Instant::now());
        let leader_left = pages.leader.as_deref() == Some(token);
        if leader_left {
            pages.vacated = Some(std::time::Instant::now());
            tracing::debug!(token, "the leader left; its seat is held");
            // Tell every remaining page there is no leader to follow, so no follower believes
            // it is following one. The role each keeps is its own, so the frame names no role.
            let line = json!({ "role": null, "leader": null }).to_string();
            for other in pages.known.values() {
                if let Some(out) = &other.out {
                    let _ = out.send(line.clone());
                }
            }
        } else {
            tracing::debug!(token, "a follower left");
        }
        // The grace period protects a leader that is coming back while OTHER pages are on the
        // board: they must not be promoted into the gap, and it must resume. With this page
        // gone there is nobody left to protect, and a held seat would only do harm — the next
        // page to open the board would be named a follower of nobody, unable to edit, for the
        // whole grace period. A device that reloads its one tab is exactly that page. So when
        // the last socket closes the slate is wiped: no seat, no roles, nothing remembered.
        if pages.known.values().all(|known| known.out.is_none()) {
            pages.known.clear();
            pages.leader = None;
            pages.vacated = None;
            pages.claimed = false;
            tracing::debug!("the last page left; nothing is remembered");
        }
    }

    /// `token` asks for leadership: a human pressed the role control on that page. A
    /// follower always gets it, even inside another leader's grace period — the press is
    /// someone saying they will lead now, which outranks a seat held for a page that may
    /// never come back. The page that was leader is told it is a follower now. A leader's
    /// own claim changes nothing.
    pub fn claim(&self, token: &str) {
        let mut pages = locked(&self.pages);
        let Some(known) = pages.known.get_mut(token) else {
            return;
        };
        if known.out.is_none() {
            return;
        }
        if pages.leader.as_deref() == Some(token) {
            return;
        }
        let from = pages.leader.take();
        pages.vacated = None;
        pages.claimed = true;
        pages.leader = Some(token.to_owned());
        if let Some(known) = pages.known.get_mut(token) {
            known.role = Role::Leader;
        }
        if let Some(from) = &from
            && let Some(known) = pages.known.get_mut(from)
        {
            known.role = Role::Follower;
        }
        tracing::debug!(from = ?from, to = token, "leadership taken");
        for (other, known) in &pages.known {
            let role = if other == token {
                Role::Leader
            } else {
                Role::Follower
            };
            let line = json!({ "role": role.as_str(), "leader": token }).to_string();
            if let Some(out) = &known.out {
                let _ = out.send(line);
            }
        }
    }

    /// `token` was named leader and will not have it: the page knows it has been a
    /// follower, and only the role control makes a leader of it. It becomes a follower and
    /// the seat is left empty — nobody is promoted into it, ever — so every page is told
    /// there is no leader to follow until one of them takes the seat by hand.
    pub fn release(&self, token: &str) {
        let mut pages = locked(&self.pages);
        pages.expire_grace();
        let is_leader = pages.leader.as_deref() == Some(token);
        match pages.known.get_mut(token) {
            Some(known) => known.role = Role::Follower,
            None => return,
        }
        if !is_leader {
            return;
        }
        pages.leader = None;
        pages.vacated = None;
        pages.claimed = false;
        tracing::debug!(token, "a page named leader released the seat");
        // The frame the leader's departure sends: no leader now. Every other page keeps its
        // own role, so the frame names none.
        let line = json!({ "role": null, "leader": null }).to_string();
        for other in pages.known.values() {
            if let Some(out) = &other.out {
                let _ = out.send(line.clone());
            }
        }
    }

    /// May `token` write the board? True only for the leader, and only while it is
    /// connected — a leader whose socket has dropped holds its seat for the grace period
    /// but does not write in that time, because nobody can vouch for the board it holds.
    /// False for every other page, and for every page while nobody leads: this is the whole
    /// of the save rule, and there is no exception to it anywhere in the slice.
    #[must_use]
    pub fn is_leader(&self, token: &str) -> bool {
        let mut pages = locked(&self.pages);
        pages.expire_grace();
        pages.leader.as_deref() == Some(token)
            && pages
                .known
                .get(token)
                .is_some_and(|known| known.out.is_some())
    }

    /// The leader's view. Kept for late joiners and forwarded to every other page.
    pub fn view(&self, token: &str, view: &Value) {
        let pages = locked(&self.pages);
        if pages.leader.as_deref() != Some(token) {
            return;
        }
        *locked(&self.view) = Some(view.clone());
        let line = json!({ "view": view }).to_string();
        for (other, known) in &pages.known {
            if other != token
                && let Some(out) = &known.out
            {
                let _ = out.send(line.clone());
            }
        }
    }

    /// Tell every FOLLOWER the board that just saved, as the exact bytes written to
    /// disk, so each holds what is on disk and not a re-derivation of it.
    ///
    /// The leader is not told: it made this board, it already holds it, and a frame the size
    /// of the board written to the one socket certain to discard it is pure cost. Returns the
    /// save's number, which the hello carries so a page can tell a board it has from a new one.
    pub fn announce(&self, board: &str) -> u64 {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let line = format!(r#"{{"board":{board},"seq":{seq}}}"#);
        let pages = locked(&self.pages);
        for (token, known) in &pages.known {
            if pages.leader.as_deref() == Some(token) {
                continue;
            }
            if let Some(out) = &known.out {
                let _ = out.send(line.clone());
            }
        }
        seq
    }

    /// Send one page its own line. A page that is gone is not an error: its socket ended
    /// first and it will be forgotten in a moment.
    pub fn tell(&self, token: &str, line: String) {
        let pages = locked(&self.pages);
        if let Some(out) = pages.known.get(token).and_then(|known| known.out.as_ref()) {
            let _ = out.send(line);
        }
    }
}

/// The query a `/sync` request carries.
#[derive(serde::Deserialize)]
pub struct SyncQuery {
    /// The folder token, the same one `/save` names.
    pub folder: Option<String>,
    /// The page's token: its identity across reconnects, the same one its saves name. A
    /// request with none is refused before the upgrade — a page with no identity cannot be
    /// told a role, and could not save under the rule either.
    pub t: String,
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
    let token = q.t;
    // A token is an opaque string the page made up; it only has to be usable as a map key
    // and short enough that a URL of them is not a burden. Anything else is refused rather
    // than trimmed into something that might collide with another page's.
    if token.is_empty()
        || token.len() > 128
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        tracing::debug!("sync with no usable page token; refused");
        return pinboard_host::json_error(
            axum::http::StatusCode::BAD_REQUEST,
            &json!({ "error": "a page token is required" }),
        );
    }
    // No cap below `/save`'s: a board is the user's to grow, and a frame limit would drop a
    // follower the moment its board grew past it. Chromium sends frames of about 128 KiB, so
    // the frame limit only ever matters for a client that is not a browser.
    ws.max_message_size(usize::MAX)
        .max_frame_size(usize::MAX)
        .on_upgrade(move |socket| run(state, socket, token))
}

/// One page's socket, from the welcome to the close.
///
/// The socket is split: a reader task owns the incoming half and this loop owns the outgoing
/// half, because a pending `recv` borrows the whole socket and would leave no way to send
/// while the page is quiet. The loop ends when the reader ends — the page closed, or its
/// connection dropped — or when a send fails, and either way the page is then forgotten.
/// Waiting only on the outgoing channel left a page in the table forever once its socket
/// had closed, still holding leadership.
async fn run(state: BoardState, socket: WebSocket, token: String) {
    use futures_util::{SinkExt, StreamExt};

    // The board this page opens on is the board.json on disk, read as it joins — never a
    // copy held in memory. The file is the only truth: a leader writes it, the static slice
    // serves a fresh page from it, and a joining page is handed the same bytes. A board
    // changed underneath the server (a restore, a checkout) is therefore what the next page
    // opens on, exactly as it would have been with no socket at all.
    let board = read_board(Arc::clone(&state.project)).await;
    let (welcome, mut inbox) = state.sync.join(&token);
    let (mut sink, stream) = socket.split();
    if sink
        .send(Message::text(welcome.hello(board.as_ref()).to_string()))
        .await
        .is_err()
    {
        state.sync.leave(&token);
        return;
    }
    let mut reader = tokio::spawn(read_half(Arc::clone(&state.sync), token.clone(), stream));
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
    tracing::debug!(token, reason, "page left");
    state.sync.leave(&token);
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
    token: String,
    mut stream: futures_util::stream::SplitStream<WebSocket>,
) {
    use futures_util::StreamExt as _;
    while let Some(Ok(frame)) = stream.next().await {
        match frame {
            Message::Text(text) => {
                if let Err(error) = on_frame(&sync, &token, &text) {
                    tracing::debug!(%error, "sync frame refused");
                    // A malformed frame is not a reason to drop a page from a board it is
                    // still reading, so it is answered and the socket stays open. The answer
                    // goes out through the page's own channel, behind whatever it is owed.
                    sync.tell(&token, json!({ "error": error }).to_string());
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
fn on_frame(sync: &Sync, token: &str, text: &str) -> Result<(), String> {
    let value: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let Some(object) = value.as_object() else {
        return Err("expected an object".to_owned());
    };
    if object.contains_key("claim") {
        sync.claim(token);
    }
    if object.contains_key("release") {
        sync.release(token);
    }
    if let Some(view) = object.get("view") {
        sync.view(token, view);
    }
    // A beat is answered at once, whatever the page's role. It is how a page tells a socket
    // that is silently dead — a network that dropped with no reset, which a browser never
    // surfaces — from one that is merely quiet: an idle board sends nothing for hours.
    if object.contains_key("beat") {
        sync.tell(token, text.to_owned());
    }
    Ok(())
}
