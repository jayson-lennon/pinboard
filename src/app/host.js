// The contribution surface. A slice receives a `host` and never imports another slice.
//
// This is pinboard's `SliceHost`: the one object a slice may hand things to. It is built by
// app/main.js, passed to every slice's activate(host) by app/bootstrap.js, and it is the
// ONLY cross-slice edge (scripts/check_architecture.mjs fails the build on any other).
//
// What a slice can contribute, and nothing else:
//   registerCell(key, value) / cell(key, onReady?)   private storage: written by its owner,
//                                          read by others; `onReady` is called with the value
//                                          if the owner has not activated yet (a board that
//                                          mounts restored views during its own activate)
//   attachBindings(bindings)                       keybinds as data ({ slice, keys, desc, when, run })
//   registerSlot(name, mount)              a toolbar slot the shell renders; mount(toolbarEl)
//   setMode(mode, tool) / onMode(fn)       BOARD | INTERACT | DRAW, with the active tool
//   setSpotlight(on) / onSpotlight(fn)     the board dims all but the selected item; the draw
//                                          slice dims its stroke layer to match (screen state)
//   setLayer(notes) / onLayer(fn)          which layer is showing: false is the canvas, true
//                                          the speaker notes layer (screen state, never saved)
//   setLeader(isLeader) / onLeader(fn)     whether this page is the leader: the one page whose
//                                          edits and saves count (published by the sync slice;
//                                          replayed to a late subscriber)
//   onTheme(fn)                            the themes slice publishes each theme/mode change:
//                                          fn(themeId, modeOfTheme, userMode, palettePair)
//   toast(text)                            a transient message in the shell's toast area
//   store()                                the one Store (model + history + events)
//   emit(kind)                             'change' | 'tab' | 'camera' — no slice-private payload
//
// A slice reads another slice's STATE only through a cell the owner registered. It never
// reaches into another slice's module or object.

export class Host {
  constructor(store) {
    this._store = store;
    this._cells = new Map();
    this._cellWaiters = new Map(); // key -> [fn(value)]: consumers that asked before the owner activated
    this._bindings = [];
    this._slots = new Map();      // name -> mount(toolbarEl)
    this._modeListeners = new Set();
    this._spotlightListeners = new Set();
    this._spotlight = false;     // screen state: true while the board dims all but the selection
    this._layerListeners = new Set();
    this._layer = false;         // screen state: true while the speaker notes layer is showing
    this._leaderListeners = new Set();
    this._roleKnown = false;
    this._roleKnownListeners = new Set();
    // True until the sync slice says otherwise. A page that is alone on a board is its
    // leader, and every slice must behave as an editor from the first paint — persistence
    // saves, the board takes input — so the default is the single-device behaviour. A page
    // that turns out to be a follower is told within its first moments on the socket.
    this._leader = true;
    this._themeListeners = new Set();
    this._theme = null;           // the latest published theme facts, replayed to late subscribers
    this._toastFn = null;
    this._mode = { mode: 'BOARD', tool: null };
  }

  // ---------- state: the one store ----------
  store() { return this._store; }
  emit(kind = 'change') { this._store.emit(kind); }

  // ---------- cells ----------
  registerCell(key, value) {
    if (this._cells.has(key)) throw new Error(`host: cell "${key}" is already registered`);
    this._cells.set(key, value);
    // A consumer that asked before the owner activated — the board mounts a restored board
    // during its own activate, and the import slice registers its lookups after it — is
    // answered now, once, the way onTheme replays to a late subscriber.
    for (const fn of this._cellWaiters.get(key) ?? []) fn(value);
    this._cellWaiters.delete(key);
    return value;
  }
  cell(key, onReady) {
    const value = this._cells.get(key);
    if (value !== undefined || !onReady) return value;
    let waiters = this._cellWaiters.get(key);
    if (!waiters) this._cellWaiters.set(key, (waiters = []));
    waiters.push(onReady);
    return undefined;
  }

  // ---------- keybinds as data ----------
  // A key is bound once, across the whole table. The table is about the board, and an
  // interacted item owns its own keys outside it, so no key ever needs two meanings here.
  attachBindings(bindings) {
    for (const r of bindings) {
      for (const k of r.keys) {
        const clash = this._bindings.find((x) => x.keys.includes(k));
        if (clash) throw new Error(`host: "${k}" is bound by both "${clash.slice}" and "${r.slice}"`);
      }
    }
    this._bindings.push(...bindings);
  }
  bindings() { return this._bindings; }

  // ---------- toolbar slots ----------
  registerSlot(name, mount) { this._slots.set(name, mount); }
  slots() { return [...this._slots.entries()]; }

  // ---------- mode ----------
  setMode(mode, tool = null) {
    this._mode = { mode, tool };
    for (const fn of this._modeListeners) fn(mode, tool);
  }
  get mode() { return this._mode.mode; }
  get tool() { return this._mode.tool; }
  onMode(fn) { this._modeListeners.add(fn); return () => this._modeListeners.delete(fn); }

  // ---------- spotlight (published by the board; the draw slice dims its stroke layer) ----------
  // Screen state, not board state: it is never emitted on the store. The latest value is
  // remembered and replayed to a late subscriber, so the draw layer (which activates after
  // the board) always starts consistent with the board.
  setSpotlight(on) { this._spotlight = !!on; for (const fn of this._spotlightListeners) fn(this._spotlight); }
  onSpotlight(fn) {
    this._spotlightListeners.add(fn);
    fn(this._spotlight);
    return () => this._spotlightListeners.delete(fn);
  }

  // ---------- the showing layer (published by the notes slice; the board, draw and connections follow) ----------
  // Which of a tab's two layers is showing: false is the canvas, true the speaker notes
  // layer. Like the spotlight it is screen state and is never emitted on the store — a toggle
  // marks nothing dirty, schedules no save and pushes no history entry — and the latest value
  // is replayed to a late subscriber, so a slice that activates after the flag first moves
  // still starts consistent with it.
  setLayer(notes) {
    this._layer = !!notes;
    for (const fn of this._layerListeners) fn(this._layer);
  }
  onLayer(fn) {
    this._layerListeners.add(fn);
    fn(this._layer);
    return () => this._layerListeners.delete(fn);
  }

  // ---------- leadership (published by the sync slice; read by any) ----------
  // Whether this page is the leader. It is NOT screen state like the spotlight: it decides
  // whether an edit may happen at all, so persistence, the key dispatcher and every input
  // surface read it. The latest value is remembered and replayed to a late subscriber, as
  // onTheme and onLayer are, so a slice that subscribes after the socket answered still
  // starts in the right role.
  setLeader(isLeader) {
    this._leader = !!isLeader;
    for (const fn of this._leaderListeners) fn(this._leader);
  }
  get leader() { return this._leader; }
  // Has this page's role been settled? False until the sync socket's first frame, and
  // forever true after. Persistence waits on it: a save sent before the role is known names
  // no page, and the server refuses every save that is not the connected leader's. A page
  // whose server is gone is released by the heartbeat's offline edge (setServerGone).
  // The server named this page's role. Listeners are not re-run: the role itself is
  // published through setLeader, and a listener that re-ran here would see a role it has
  // already been told.
  setRoleKnown() {
    this._roleKnown = true;
    for (const fn of this._roleKnownListeners) fn();
  }
  onRoleKnown(fn) {
    this._roleKnownListeners.add(fn);
    if (this._roleKnown) fn();
    return () => this._roleKnownListeners.delete(fn);
  }
  get roleKnown() { return this._roleKnown; }
  // The server is gone, so no hello is coming. The hold on saves is released — a page
  // with no server still queues its edits and must not lose them — but the release lets
  // nothing out that can land: every save needs a server to reach, and a page that was a
  // follower is still one (host.leader is not touched here). Released by the heartbeat's
  // offline edge — the one component that knows the server is down — never by a socket
  // closing, which flaps through every reconnect and would let a save out in the gap before
  // a hello.
  setServerGone() {
    this._roleKnown = true;
    for (const fn of this._roleKnownListeners) fn();
  }
  onLeader(fn) {
    this._leaderListeners.add(fn);
    fn(this._leader);
    return () => this._leaderListeners.delete(fn);
  }

  // ---------- theme (published by the themes slice; read by any) ----------
  // Themes apply BEFORE the slices that read them are built (so the first paint is already
  // themed), so the latest facts are remembered: a slice that subscribes later receives the
  // current theme at once, and never misses it because it was not yet listening.
  onTheme(fn) {
    this._themeListeners.add(fn);
    if (this._theme) fn(...this._theme);
    return () => this._themeListeners.delete(fn);
  }
  publishTheme(...facts) { this._theme = facts; for (const fn of this._themeListeners) fn(...facts); }

  // ---------- toasts ----------
  // The shell installs the actual shower; slices only call toast().
  setToast(fn) { this._toastFn = fn; }
  toast(text) { this._toastFn?.(text); }
}
