// The sync slice: the leader and the followers.
//
// Every open page holds one socket to the server (session.js holds the protocol;
// crates/pinboard-board/src/sync.rs is the server's side). The server names the first page
// to connect the leader and every later one a follower, and moves leadership only when a
// follower asks. A page is KNOWN to the server by a token it makes once per page load: a
// page that reconnects is the page it was, so a follower that comes back is a follower.
// This slice owns three things and nothing else:
//
//   THE ROLE. Published through host.setLeader, with the replay-to-a-late-subscriber the
//   spotlight and the showing layer have. Every slice that behaves differently as a
//   follower reads host.onLeader — persistence stops saving, the board stops taking input —
//   and none of them imports this one.
//
//   THE ROLE CONTROL. A toolbar toggle reading "Leader" or "Follower". A follower's click
//   claims leadership; a leader's click does nothing, because there is nothing to take.
//
//   THE FOLLOWER GATE. While this page is a follower, a capture-phase listener on #app
//   stops every pointer and wheel event before any slice sees one. It is ONE gate rather
//   than a check in each of a dozen handlers. The one element that passes it is the role
//   control, which carries data-live. (The speaker notes toggle is a KEY, not a button, so
//   it never meets this gate; the app's key dispatcher lets a follower that one binding.)
//
// This slice never touches the board or a view. A received board is merged into the live
// model by core/reconcile and announced with the store's own 'tab' and 'change' events, so
// the board, the draw slice and the shell re-render by the paths they already have. The
// leader's view lands the same way: in the MODEL (the current tab, and the tab's camera),
// announced with 'tab' or 'camera'. The board already rebuilds its camera from the model on
// 'tab', and on 'camera' it now adopts the model's camera — a no-op for a leader, whose
// camera the model was just written from.
import { Session } from './session.js';
import { mountSyncToolbar } from './toolbar.js';

export function activate(host) {
  const app = document.getElementById('app');
  const store = host.store();

  // This page's identity, made once per page load and never kept anywhere: the same token
  // opens the socket again after a drop and names every save. It is what lets the server
  // tell a page that comes back from a page that is new, which is the whole of why a
  // follower is never promoted by reconnecting. It is not a secret — it only has to be
  // unique among the pages of one server.
  const pageToken = makePageToken();

  // The socket URL. The folder token rides in the query, as a save's does, so the server
  // refuses a page whose project was swapped out from under it before the upgrade, and the
  // page token rides beside it so the server knows WHO is connecting.
  const url = () => {
    const folder = host.cell('bootFolder');
    const own = `t=${pageToken}`;
    return folder == null ? `sync?${own}` : `sync?folder=${encodeURIComponent(folder)}&${own}`;
  };

  // Put the leader's view into the model. The tab switches through the same events the
  // shell's own select emits — the index first, then 'tab' — so the board tears down and
  // re-renders for the new tab exactly as a click on the rail would. A tab switch carries
  // its camera with it (the board builds its camera from the model on 'tab'), so the camera
  // is written BEFORE the switch, and a camera that moved on the same tab is a 'camera'.
  const applyView = (view) => {
    const b = store.board;
    const tab = view.tab;
    const camera = view.camera;
    const tabKnown = Number.isInteger(tab) && tab >= 0 && tab < b.tabs.length;
    const cameraKnown = camera && [camera.x, camera.y, camera.scale].every(Number.isFinite);
    if (cameraKnown && tabKnown) Object.assign(b.tabs[tab].camera, camera);
    if (tabKnown && b.currentTab !== tab) {
      b.currentTab = tab;
      store.emit('tab');
      store.emit('change');
      return;
    }
    if (cameraKnown) store.emit('camera');
  };

  const session = new Session({
    store,
    setLeader: (isLeader) => host.setLeader(isLeader),
    // The argument is the hold's new state and must be forwarded: the session calls this
    // with false on every socket drop, to re-arm the hold on saves. A wrapper that dropped
    // it lifted the hold on every drop instead — and the heartbeat's "server is back" save
    // then reached a server that had not yet named this page, and was refused.
    setRoleKnown: (known) => host.setRoleKnown(known),
    makeSocket: (u) => new WebSocket(u),
    url,
    pageToken,
    applyView,
  });

  // ---------- the role ----------
  // The control and the gate both follow the published role. onLeader replays the current
  // value, so the page is marked from the moment the slice exists.
  const controls = [];
  host.onLeader((isLeader) => {
    app.dataset.role = isLeader ? 'leader' : 'follower';
    for (const c of controls) c.setRole(isLeader);
  });

  // ---------- the follower gate ----------
  // Capture phase on #app, before any slice's listener. A follower's press, drag, click or
  // wheel ends here, so nothing downstream — the board's pan, an item's drag, the rail's
  // tab click, the wheel's zoom — can act on it.
  const GATED = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'dblclick', 'mousedown', 'mouseup', 'wheel', 'dragstart', 'dragover', 'drop', 'contextmenu'];
  const gate = (e) => {
    if (host.leader) return;
    if (e.target.closest?.('[data-live]')) return;
    e.preventDefault();
    e.stopPropagation();
  };
  for (const kind of GATED) app.addEventListener(kind, gate, true);

  // ---------- the role control ----------
  host.registerSlot('sync', (toolbar) => {
    const control = mountSyncToolbar(toolbar, { onClaim: () => session.claim() });
    controls.push(control);
    control.setRole(host.leader);
    return control;
  });

  // ---------- the leader's view ----------
  // On every tab and camera event. A follower emits the same events while APPLYING a board
  // or a view; session.publishView sends nothing unless this page is the leader.
  store.on((kind) => { if (kind === 'tab' || kind === 'camera') session.publishView(); });

  // ---------- boot ----------
  // Opened after every slice has activated, so a hello naming this page a follower lands on
  // a built app: the board exists to re-render, persistence is listening and can be gated,
  // and the toolbar holds the control to be marked.
  session.open();
  // The page going away closes the socket at once, so the server does not hold a vanished
  // leader until the connection times out.
  window.addEventListener('pagehide', () => session.close());

  return { session, claim: () => session.claim(), pageToken };
}

// This page's token: 16 random bytes in hex, behind a letter so the server accepts it
// (non-empty, 128 bytes or fewer, letters, digits, dash and underscore only).
//
// crypto.getRandomValues is the one crypto function that does not need a secure context, so
// it exists on every page that can load the app — a device reaching the server by a LAN
// address over plain http included, where randomUUID and crypto.subtle do not. If it is
// missing anyway the page cannot be told apart from another, and a page with no identity
// must not join a board: the error is thrown rather than a shared token quietly used.
function makePageToken() {
  const bytes = new Uint8Array(16);
  if (!globalThis.crypto?.getRandomValues) throw new Error('no randomness for a page token');
  globalThis.crypto.getRandomValues(bytes);
  let out = 'p';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}
