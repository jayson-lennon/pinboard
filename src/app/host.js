// The contribution surface. A slice receives a `host` and never imports another slice.
//
// This is pinboard's `SliceHost`: the one object a slice may hand things to. It is built by
// app/main.js, passed to every slice's activate(host) by app/bootstrap.js, and it is the
// ONLY cross-slice edge (scripts/check_architecture.mjs fails the build on any other).
//
// What a slice can contribute, and nothing else:
//   registerCell(key, value) / cell(key)   private storage: written by its owner, read by others
//   attachBindings(bindings)                       keybinds as data ({ slice, keys, desc, when, run })
//   registerSlot(name, mount)              a toolbar slot the shell renders; mount(toolbarEl)
//   setMode(mode, tool) / onMode(fn)       BOARD | INTERACT | DRAW, with the active tool
//   setSpotlight(on) / onSpotlight(fn)     the board dims all but the selected item; the draw
//                                          slice dims its stroke layer to match (screen state)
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
    this._bindings = [];
    this._slots = new Map();      // name -> mount(toolbarEl)
    this._modeListeners = new Set();
    this._spotlightListeners = new Set();
    this._spotlight = false;     // screen state: true while the board dims all but the selection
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
    return value;
  }
  cell(key) { return this._cells.get(key); }

  // ---------- keybinds as data ----------
  // A key is bound once per scope: `home` may be the video's and the audio's, never two
  // bindings that fire under the SAME active scope. 'always' fires under every scope and
  // 'selected' under every scope with a selection, so those two must be unique per key
  // across the whole table; a type-scoped binding clashes only with another binding that would fire
  // under that type — an 'always' binding, a 'selected' binding, or the same type.
  attachBindings(bindings) {
    for (const r of bindings) {
      for (const k of r.keys) {
        const clash = this._bindings.find((x) => x.keys.includes(k) && (r.when === 'always' || r.when === 'selected' || x.when === 'always' || x.when === 'selected' || x.when === r.when));
        if (clash) throw new Error(`host: "${k}" (${r.when}) is bound by both "${clash.slice}" (${clash.when}) and "${r.slice}"`);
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
