// pinboard board model and undo history. Pure data + pure functions; no DOM.
//
// board.json shape (version 1):
// {
//   version: 1,
//   railSide: 'left' | 'right',
//   currentTab: <index into tabs>,
//   tabs: [ { id, name, camera: {x, y, scale}, items: [Item], strokes: [Stroke] } ]
// }
// Item: { id, type: 'pdf'|'image'|'video'|'html', src, x, y, w, h, rotation,
//         page (pdf, 1-based), start/end (video, seconds; end null = play to file end) }
// Stroke: { id, tool: 'freehand'|'line'|'arrow'|'rect'|'ellipse', color, width, points: [x0,y0,x1,y1,...] }
//   points is a flat array (Konva's native form). line/arrow/rect/ellipse use exactly
//   two points: start corner, end corner.

let nextId = 1;
export function resetIds(n = 1) { nextId = n; }
export function uid(prefix = 'id') {
  nextId += 1;
  return `${prefix}_${nextId.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export const ITEM_TYPES = ['pdf', 'image', 'video', 'html'];
export const STROKE_TOOLS = ['freehand', 'line', 'arrow', 'rect', 'ellipse'];
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 32;

export function clampScale(v) {
  const n = Number(v);
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number.isFinite(n) && n > 0 ? n : 1));
}

export function makeTab(name = 'Tab') {
  return { id: uid('tab'), name, camera: { x: 0, y: 0, scale: 1 }, items: [], strokes: [] };
}

export function emptyBoard(railSide = 'right') {
  return { version: 1, railSide: railSide === 'left' ? 'left' : 'right', currentTab: 0, tabs: [makeTab('Tab 1')] };
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeItem(it) {
  if (!it || typeof it !== 'object' || !ITEM_TYPES.includes(it.type)) return null;
  const out = {
    id: typeof it.id === 'string' && it.id ? it.id : uid('it'),
    type: it.type,
    src: typeof it.src === 'string' ? it.src : '',
    x: num(it.x, 0),
    y: num(it.y, 0),
    w: Math.max(1, num(it.w, 100)),
    h: Math.max(1, num(it.h, 100)),
    rotation: num(it.rotation, 0),
  };
  if (it.type === 'pdf') out.page = Math.max(1, Math.floor(num(it.page, 1)));
  if (it.type === 'video') {
    out.start = Math.max(0, num(it.start, 0));
    out.end = it.end == null || it.end === '' ? null : Math.max(0, num(it.end, null) ?? 0);
    if (out.end != null && out.end < out.start) out.end = null;
  }
  return out;
}

export function normalizeStroke(s) {
  if (!s || typeof s !== 'object' || !STROKE_TOOLS.includes(s.tool)) return null;
  // points is a flat [x0, y0, x1, y1, ...] array (Konva's native form). Accept the
  // older [[x,y],...] pair form too so a hand-edited file still loads.
  let pts = [];
  if (Array.isArray(s.points)) {
    const flat = s.points.length && Array.isArray(s.points[0]) ? s.points.flat() : s.points;
    pts = flat.map(Number).filter(Number.isFinite);
  }
  if (pts.length < 4 || pts.length % 2) return null;
  return {
    id: typeof s.id === 'string' && s.id ? s.id : uid('st'),
    tool: s.tool,
    color: typeof s.color === 'string' ? s.color : '#ff3b30',
    width: Math.max(0.5, num(s.width, 4)),
    points: pts,
  };
}

// Loads a board from disk (or anything) into a well-formed object. Missing or
// malformed fields fall back to defaults so one bad file never blocks the app.
export function normalize(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const tabs = Array.isArray(b.tabs) && b.tabs.length ? b.tabs : [makeTab('Tab 1')];
  const out = {
    version: 1,
    railSide: b.railSide === 'left' ? 'left' : 'right',
    currentTab: 0,
    tabs: tabs.map((t) => ({
      id: (t && typeof t.id === 'string' && t.id) || uid('tab'),
      name: (t && typeof t.name === 'string' && t.name) || 'Tab',
      camera: {
        x: num(t?.camera?.x, 0),
        y: num(t.camera?.y, 0),
        scale: clampScale(t?.camera?.scale ?? 1),
      },
      items: Array.isArray(t?.items) ? t.items.map(normalizeItem).filter(Boolean) : [],
      strokes: Array.isArray(t?.strokes) ? t.strokes.map(normalizeStroke).filter(Boolean) : [],
    })),
  };
  const ct = Number(b.currentTab);
  out.currentTab = Number.isInteger(ct) && ct >= 0 && ct < out.tabs.length ? ct : 0;
  return out;
}

// Plain JSON for the wire / disk. Only persisted fields; no view state.
export function serialize(board) {
  return JSON.stringify({
    version: 1,
    railSide: board.railSide,
    currentTab: board.currentTab,
    tabs: board.tabs.map((t) => ({
      id: t.id,
      name: t.name,
      camera: { x: t.camera.x, y: t.camera.y, scale: t.camera.scale },
      items: t.items.map((it) => {
        const o = { id: it.id, type: it.type, src: it.src, x: it.x, y: it.y, w: it.w, h: it.h, rotation: it.rotation };
        if (it.type === 'pdf') o.page = it.page ?? 1;
        if (it.type === 'video') { o.start = it.start ?? 0; o.end = it.end ?? null; }
        return o;
      }),
      strokes: t.strokes.map((s) => ({ id: s.id, tool: s.tool, color: s.color, width: s.width, points: s.points })),
    })),
  });
}

// ---------- history (undo/redo) ----------
// Commands are { label, undo(), redo() } closures over the board model. Views
// re-render from the model after undo/redo; nothing from the DOM is stored here.

export class History {
  constructor(limit = 200) {
    this.limit = limit;
    this.stack = [];
    this.index = -1; // index of the last applied command
  }
  get canUndo() { return this.index >= 0; }
  get canRedo() { return this.index < this.stack.length - 1; }
  push(cmd) {
    this.stack.length = this.index + 1;
    this.stack.push(cmd);
    if (this.stack.length > this.limit) this.stack.shift();
    this.index = this.stack.length - 1;
  }
  undo() {
    if (!this.canUndo) return false;
    const cmd = this.stack[this.index];
    this.index -= 1;
    cmd.undo();
    return true;
  }
  redo() {
    if (!this.canRedo) return false;
    this.index += 1;
    const cmd = this.stack[this.index];
    cmd.redo();
    return true;
  }
  clear() { this.stack = []; this.index = -1; }
}

// A live board wrapper: owns the data, emits change notifications, and keeps history.
export class Store {
  constructor(board = emptyBoard()) {
    this.board = normalize(board);
    this.history = new History();
    this.listeners = new Set();
    this.dirty = false;
  }
  on(fn) { this.listeners.add(fn); this.listeners.delete(fn); this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind = 'change', extra = {}) {
    this.dirty = true;
    for (const fn of this.listeners) fn(kind, extra);
  }
  get tab() { return this.board.tabs[this.board.currentTab]; }
  get tabIndex() { return this.board.currentTab; }

  // Each mutation takes a snapshot-free approach: commands record before/after.
  commit(label, apply, revert) {
    apply();
    this.history.push({ label, undo: revert, redo: apply });
    this.emit('change', { label });
  }
}
