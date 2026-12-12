// The sync session: one page's side of the socket, as a state machine with no DOM.
//
// The server decides the role (see crates/pinboard-board/src/sync.rs for the wire), and
// this side checks it against what it knows and the server may not: its own history. A page
// becomes the leader in exactly two ways: it is the first page ever to open the board, or a
// human pressed the role control on that page. Two rules keep that true across a server that
// has forgotten everything (a restart, a long disconnect):
//
//   a page that has been a follower REFUSES a hello that names it leader — it would otherwise
//   hold a seat nobody gave it, on a board from before it went away — and stays a follower
//
//   a page that LED, and is named follower by a hello whose seat nobody claimed, RECLAIMS —
//   the server's blank memory demoted it, not a hand. A seat another page CLAIMED is a hand
//   on another device, and that it obeys.
//
// This class holds the socket, reads what arrives, and calls back with what each frame MEANS:
//   onRole(leader)        this page is the leader or a follower
//   onBoard(board, seq)   the leader saved; here is the board
//   onView(view)          the leader moved; followers get its tab and camera
//   onGone()              the leader went away; no page leads now
//
// What it sends is deliberately tiny. A follower sends only a claim. A leader sends its
// view, and its board never travels on this socket at all — it saves through POST /save as
// it always did, and the server hands the saved board to every page. So there is exactly
// one writer of board.json and no second path that could disagree with it.
//
// The socket is injected (`makeSocket` returns a WebSocket-like object) so the unit tier
// drives the state machine with a fake and no network.
import { reconcile } from '../core/reconcile.js';

// A socket that is OPEN can still be dead: a network that dropped without a reset leaves the
// browser believing it is connected, and nothing ever says otherwise — no close, no error. So
// on every healthy heartbeat the page sends a beat and expects the same frame back. A socket
// that has swallowed BEATS_MISSED beats in a row is closed by this side, and the ordinary
// reopen takes over. The count is "in a row", so one slow answer costs nothing.
const BEATS_MISSED = 2;

// How long to wait before reopening a socket that closed, and the most the wait grows to.
// A server restart is seconds; the backoff keeps a dead server from being hammered while
// an open page waits for it.
const RETRY_MS = 500;
const RETRY_MAX_MS = 8000;

export class Session {
  // deps: { store, setLeader, makeSocket, url, pageToken, onGone, applyView, timers }
  //   setLeader(isLeader)   the host's publication
  //   makeSocket(url)       returns a socket with addEventListener/close/send
  //   url()                 the sync URL, carrying the folder token and this page's token
  //   pageToken             this page's identity, made once per page load: the same value
  //                         names its saves, so a save is attributed before any hello
  //   applyView(view)       a follower puts the leader's tab and camera on screen
  //   boardSettled(board)   called after a received board is in the model and the slices
  //                         have re-rendered, so a view can be applied over the NEW board
  //
  // The timer functions are bound in their defaults: they are called as methods on this
  // object (`this.setTimer(...)`), and a browser timer function invoked with the wrong `this`
  // is rejected as an illegal invocation.
  // setRoleKnown() is called ONCE, when the server has named this page's role.
  constructor({ store, setLeader, setRoleKnown = () => {}, makeSocket, url, pageToken, applyView = () => {}, boardSettled = () => {}, onGone = () => {}, setTimer = setTimeout.bind(globalThis), clearTimer = clearTimeout.bind(globalThis) }) {
    if (!pageToken) throw new Error('a session needs a page token');
    this.store = store;
    this.setLeader = setLeader;
    this.setRoleKnown = setRoleKnown;
    this.makeSocket = makeSocket;
    this.url = url;
    this.applyView = applyView;
    this.boardSettled = boardSettled;
    this.onGone = onGone;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.socket = null;        // the open socket, or null while closed
    this.leader = true;        // mirrored from the host, so sends know what to do
    this.page = pageToken;     // this page's identity on the server. Its own token, known
                               // before the socket opens, so a save is never unattributed
    this.roleKnown = false;    // is the role settled for the CURRENT connection? False until
                               // its hello names one and — see onClose — false again on every
                               // drop, so no save leaves before the next hello has named it
    this.settled = false;      // has ANY hello ever named this page's role? Once true it stays
                               // true: it is what tells a page that led before from one that
                               // has never been named anything
    this.wasFollower = false;  // has this page EVER been a follower? Once true it stays true:
                               // the only way back to leader is the role control
    this.seq = null;           // the save count of the last board applied
    this.retry = RETRY_MS;     // the current reopen wait
    this.beatsOut = 0;         // beats sent since the last one was answered
    this.pendingView = null;   // a view that arrived before this page's first board
    this.closed = false;       // close() was asked for: do not reopen
  }

  // Open the socket. Safe to call again: an open socket is kept.
  open() {
    if (this.socket || this.closed) return;
    const socket = this.makeSocket(this.url());
    this.socket = socket;
    socket.addEventListener('open', () => this.onOpen(socket));
    socket.addEventListener('message', (e) => this.onMessage(socket, e.data));
    socket.addEventListener('close', () => this.onClose(socket));
    // A failed connection also fires close; there is nothing to do on error itself.
    socket.addEventListener('error', () => {});
  }

  // Close for good (the page is going away).
  close() {
    this.closed = true;
    this.clearTimer(this.retryTimer);
    this.socket?.close();
    this.socket = null;
  }

  onOpen(socket) {
    if (socket !== this.socket) return;
    // A socket that answered is a live server: the next drop reopens promptly.
    this.retry = RETRY_MS;
  }

  onMessage(socket, data) {
    if (socket !== this.socket) return;
    let frame;
    try { frame = JSON.parse(data); } catch { return; }   // not ours: ignore
    if (frame.beat !== undefined) { this.beatsOut = 0; return; }
    if (frame.hello) { this.onHello(frame.hello); return; }
    if (frame.role !== undefined && frame.role !== null) { this.become(frame.role === 'leader'); return; }
    if (frame.role === null) { this.onGone(); return; }
    if (frame.board) { this.onBoard(frame.board, frame.seq); return; }
    if (frame.view) { this.onView(frame.view); return; }
  }

  // The first frame: this page's role, the board on disk as the server read it, and the
  // leader's view.
  //
  // The board on disk is taken by every page EXCEPT one that is resuming as leader, and the
  // role is settled first because which of the two this is depends on it:
  //
  //   a newcomer named leader (the first page ever)   the board it was served at boot and
  //     the hello's board are two reads of one file; it applies the hello's, so what it holds
  //     is what is on disk NOW, whatever happened to the file while it loaded
  //   a follower                                      its first paint must already be the
  //     leader's board
  //   a leader RESUMING (it led before this socket)   keeps its own model. It is the only
  //     writer, so it is AHEAD of the file by up to a second of unsaved edits, and taking
  //     the file would discard them
  onHello(hello) {
    this.seq = hello.seq ?? null;
    const namedLeader = hello.role === 'leader';
    const resuming = namedLeader && this.settled && this.leader;
    // A page that has been a follower is never promoted by a hello. The server that says so
    // has forgotten this page — it restarted, or the disconnect outlasted its memory — and
    // the board this page holds is from before that. It stays a follower and says so back,
    // so the server stops believing it leads; only the role control makes a leader.
    if (namedLeader && this.wasFollower) {
      this.refuse(hello);
      return;
    }
    // The mirror: this page led before this socket, and a hello names it a follower. That is
    // either a hand on another device — the seat's holder CLAIMED it, and the click wins — or
    // a server that restarted and has forgotten who led, which may have named some other page
    // to the empty seat on its way back. Only the first is a demotion; the second is reclaimed.
    if (this.reclaims(namedLeader, hello)) {
      // It asks for its seat back and the role stays UNSETTLED until the server grants it.
      // The page knows it is the leader, but the server must agree before a save can land,
      // and a save let out here would be refused and stranded — the server has not processed
      // the claim yet. The board is kept dirty and the grant's role frame lifts the hold.
      this.claim();
      return;
    }
    if (!resuming && hello.board) this.applyBoard(hello.board);
    // A board just applied, then the role: a follower's first paint must already be the
    // leader's board, and `become` lets input surfaces settle on a model that is final.
    this.become(namedLeader);
    // A leader's view that was already waiting: put it on screen over the board just applied.
    if (!this.leader && hello.view) this.onView(hello.view);
  }

  // Must this page take its seat back rather than accept the hello? True for a page that led
  // before this socket, is named a follower now, and has never been a follower by anyone's
  // choice — and whose seat was not CLAIMED by another page.
  //
  // It stays the leader while it asks: the role is not published and `wasFollower` is not
  // set, because nothing here is a demotion. The page IS the leader; only the server has yet
  // to be told. Were it marked a follower here, a socket that dropped again before the claim
  // was answered would be refused its own seat by the follower rule on the next hello. The
  // server's answer settles it either way: a role frame naming this page leader confirms, and
  // one naming another page — its claim lost to a hand that arrived first — is obeyed.
  reclaims(namedLeader, hello) {
    return !namedLeader && this.settled && this.leader && !this.wasFollower && hello.claimed !== true;
  }

  // The server named this page leader and this page will not have it. It stays a follower,
  // takes the board on disk (this page's is stale — that is the whole reason it refuses),
  // and asks the server for the one role it will accept. The claim below is NOT a claim to
  // lead: it is this page telling the server which page it is, so the server can correct
  // its own table; what it answers names this page a follower.
  refuse(hello) {
    if (hello.board) this.applyBoard(hello.board);
    this.become(false);
    this.send({ release: 1 });
  }

  // The server said which page leads. Publishing it is the whole effect on the slices: every
  // one that reads leadership re-evaluates on the publish. The undo stack is cleared here,
  // because it belongs to no slice: its entries are closures over the model AS IT WAS, and a
  // follower's model is continually replaced by the leader's. An entry kept across a
  // takeover would, once the page led again, put an item back where it was on a board that
  // no longer exists.
  become(leader) {
    // The role FIRST. Lifting the hold releases a save that was waiting, and every gate it
    // passes must already read the truth — so a page named follower is a follower before
    // anything it held can leave. (The other order sent a follower's boot save out the
    // moment its hello said follower.)
    if (!leader) this.wasFollower = true;
    if (leader !== this.leader) {
      this.leader = leader;
      if (!leader) this.store.history.clear();
      this.setLeader(leader);
    }
    // The role for THIS connection is settled. Until then nothing may save: a save sent
    // before the server has named this page names no page the server knows, and is refused.
    // It is published every time the hold was down rather than once, because it goes down
    // again on every socket drop (see onClose) and each return must lift it.
    this.settled = true;
    if (!this.roleKnown) {
      this.roleKnown = true;
      this.setRoleKnown();
    }
  }

  // A saved board. The server forwards its own write, so this is exactly what is on disk.
  onBoard(board, seq) {
    // A board this page already has is not applied twice, and a leader applies none: the
    // server does not send one (it made the board and already holds it), but a frame in
    // flight during a role change can still land.
    if (this.leader || (this.seq != null && seq === this.seq)) return;
    this.seq = seq;
    this.applyBoard(board);
  }

  // Merge the arrived board into the live model and tell every slice it changed. The
  // reconcile keeps every held object, so a re-render is all the slices need.
  applyBoard(board) {
    reconcile(this.store.board, board);
    this.store.emit('tab');
    this.store.emit('change');
    this.boardSettled(this.store.board);
  }

  // The leader's view. A follower applies it at once; the leader ignores its own echo
  // (the server does not send one, but a frame in flight during a role change can land).
  onView(view) {
    if (this.leader) return;
    this.pendingView = view;
    this.applyView(view);
    this.pendingView = null;
  }

  // The socket closed — the server went away, or this page's connection dropped. Reopen
  // with backoff, under the SAME token. A role is NOT changed here: a follower that lost its
  // leader stays a follower, and a leader that lost the server keeps its board until it can
  // save again. What the page was is kept on this side, so it is the same page when it
  // returns whatever the server remembers.
  //
  // The hold on saves comes DOWN again here, because the role is no longer settled for the
  // connection that will carry them. A server that has restarted knows no page, and a save
  // that left before the new hello — the heartbeat's "the server is back" save does exactly
  // that, as the socket is still backing off — would be refused and left stranded. The hello
  // lifts the hold again, by the role it names.
  onClose(socket) {
    if (socket !== this.socket) return;
    this.socket = null;
    if (this.closed) return;
    this.dropped();
  }

  // The socket is gone and the page is staying: settle what a drop means. Its own doc is on
  // onClose; this is the half that a socket found dead (see `beat`) runs as well, having
  // already been forgotten.
  dropped() {
    if (this.roleKnown) {
      this.roleKnown = false;
      this.setRoleKnown(false);
    }
    const wait = this.retry;
    this.retry = Math.min(RETRY_MAX_MS, this.retry * 2);
    this.retryTimer = this.setTimer(() => this.open(), wait);
  }

  // ---------- liveness ----------
  // Called on every healthy heartbeat. On a socket that is not open there is nothing to
  // prove — it is already reconnecting — so the count is left alone rather than reset: a
  // socket that comes back and stays silent is still closed, rather than forgiven.
  beat() {
    if (!this.socket || this.socket.readyState !== 1) return;
    this.beatsOut += 1;
    if (this.beatsOut > BEATS_MISSED) {
      // Nothing has come back for two whole intervals: this socket is dead and only this side
      // knows it. It is forgotten FIRST, so its own close event and any late answer to the
      // last beat are ignored on arrival (`socket !== this.socket`), then it is closed, and
      // the drop is handled as every drop is: the hold on saves comes down and the reopen
      // follows with backoff.
      const dead = this.socket;
      this.socket = null;
      dead.close();
      this.dropped();
      return;
    }
    this.send({ beat: 1 });
  }

  // ---------- sending ----------

  // A follower takes leadership. The server confirms it with a role frame; nothing is
  // assumed here, so a claim that raced another page's is settled by the server alone.
  claim() {
    this.send({ claim: 1 });
  }

  // The leader's view, sent when the store says the leader looked somewhere else. Only a
  // leader sends: a follower emits the same events while APPLYING a board, and those must
  // not echo back as a view of their own.
  publishView() {
    if (!this.leader) return;
    const tab = this.store.board.currentTab;
    const { x, y, scale } = this.store.tab.camera;
    this.send({ view: { tab, camera: { x, y, scale } } });
  }

  send(frame) {
    // A closing or closed socket silently drops a send in the browser; only an OPEN one
    // is written to, so a claim is never lost to a socket that is half gone.
    if (this.socket && this.socket.readyState === 1) this.socket.send(JSON.stringify(frame));
  }
}
