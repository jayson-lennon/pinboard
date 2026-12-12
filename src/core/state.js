// pinboard board model and undo history. Pure data + pure functions; no DOM.
//
// board.json shape (version 3):
// {
//   version: 3,
//   railSide: 'left' | 'right',
//   railWidth: <px, integer> (optional; default 200 = --rail-w in core/base.css; clamped to
//              MIN_RAIL_WIDTH..MAX_RAIL_WIDTH here, and to half the window by the shell),
//   theme: '<id of a theme file in build/themes/>' (default 'sonokai'; older boards may say
//          'dark' or 'light', which resolve to the renamed themes),
//   mode: 'light' | 'dark' | 'system' (default 'system' — follows the OS),
//   connectionsAbove: <bool, optional; written only when true> — connections paint above
//              strokes instead of below items,
//   currentTab: <index into tabs>,
//   tabs: [ { id, name, limitMinutes (optional; written only when not 5), camera: {x, y, scale}, items: [Item], strokes: [Stroke], connections: [Connection] (optional; written only when non-empty) } ]
// }
// Connection: { id, from: <item id>, to: <item id>, arrow (optional: 'from'|'to'|'both';
//   absent = none), color (optional; absent = the active theme's accent),
//   width (optional; absent = DEFAULT_CONNECTION_WIDTH) }
//   A connection stores no geometry: its endpoints are always the two items' centres, so a
//   move, resize or rotate of either item moves the line with no stale value. A connection
//   whose endpoints are not both on its own tab is dropped at load, and so is one whose two
//   ends are on different layers: a connection belongs to ONE board layer, is drawn by that
//   layer's own view and can be acted on only while that layer is showing, so a line between
//   the two would belong to neither.
// Item: { id, type: 'pdf'|'image'|'video'|'audio'|'html'|'markdown'|'text'|'link'|'label'|'card', src (a pins/ path, or the URL for a link), x, y, w, h, rotation,
//         page (pdf, 1-based), start/end (video, seconds; end null = play to file end),
//         text/color/fontSize/font/bold/italic (label: the label IS its content — no file; src is '') ,
//         importSize (optional): { w, h, fontSize? } — the box the item had when it was created
//           (its file's natural fit, a label's default box at its default font). Never changed
//           afterwards; a double-click on a corner grip restores it. Absent on a board saved
//           before the field existed, so the reset is a no-op there.
//         highlights (pdf): the pdf.js viewer's own highlight annotations, serialised —
//         see normalizeHighlight(). Page-space, so they survive item resize/move/rotation. }
// Every item and every stroke is on exactly one of a tab's two LAYERS: the canvas or the
// speaker notes layer. The canvas is the default and is written nowhere; an item or stroke on
// the speaker notes layer carries `notes: true` (optional, written only when set — see
// isNotes / withNotes below). Nothing moves between the layers after it is created.
// Stroke: { id, tool: 'freehand'|'line'|'arrow'|'rect'|'ellipse', color, width, points: [x0,y0,x1,y1,...], notes? }
//   points is a flat array (Konva's native form). line/arrow/rect/ellipse use exactly
//   two points: start corner, end corner.
//
// Version history: v1 had no highlights; v2 had page-space rect highlights (hand-built text
// layer); v3 has pdf.js viewer highlight annotations. normalize() reads any version and
// always produces the current shape (PDF items get highlights: [] when missing; v2 rects
// cannot become viewer annotations and load as none). theme/mode were
// added inside v3 (optional fields): an older board simply loads dark + system. railWidth was
// added the same way (optional): an older board loads the 200px default. limitMinutes was
// added the same way (optional, per tab): an older board loads 5 for every tab, and a tab at
// the default writes no key so the board stays byte-identical.

export const SCHEMA_VERSION = 3;

// ids live in core/ids.js (dependency-free) so item types can mint them without an import
// cycle through this module. Re-exported here for the callers that already import them from state.
export { resetIds, uid } from './ids.js';
import { uid } from './ids.js';
// Every item type, from the registry — this module never names one. The registry's modules
// are pure at import (their mount is the only DOM-touching export), so state stays importable
// in Node. core imports items/ for this list alone; that is the one core→items edge and it is
// sanctioned by the architecture check (items/ holds contracts, not a slice implementation).
import { types as registeredTypes, byName as typeByName } from '../items/index.js';
export const ITEM_TYPES = registeredTypes().map((t) => t.type);
export const THEME_MODES = ['light', 'dark', 'system'];
export const DEFAULT_THEME = 'sonokai'; // the default dark theme's id (themes/sonokai.css)
export const DEFAULT_MODE = 'system';
export const STROKE_TOOLS = ['freehand', 'line', 'arrow', 'rect', 'ellipse'];
// A connection's arrowhead: none, at the from end, at the to end, or both. Order is the
// dropdown's order. The on-disk field is absent for 'none' (the default), so a plain
// connection writes no arrow key.
export const CONNECTION_ARROWS = ['none', 'from', 'to', 'both'];
export const DEFAULT_CONNECTION_WIDTH = 3;
export const CONNECTION_WIDTH_MIN = 1;
export const CONNECTION_WIDTH_MAX = 24;
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 32;

export function clampScale(v) {
  const n = Number(v);
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number.isFinite(n) && n > 0 ? n : 1));
}

// The tab rail's width in px. core has no window, so the ceiling here is a generous constant;
// the shell passes the real bound (half the window) as `max` when it applies and drags.
export const DEFAULT_RAIL_WIDTH = 200; // == --rail-w in core/base.css (the pre-JS fallback)
export const MIN_RAIL_WIDTH = 60;
export const MAX_RAIL_WIDTH = 4000;
export function clampRailWidth(w, max = MAX_RAIL_WIDTH) {
  const n = Number(w);
  const v = Number.isFinite(n) ? Math.round(n) : DEFAULT_RAIL_WIDTH;
  return Math.min(Math.max(MIN_RAIL_WIDTH, Math.round(max)), Math.max(MIN_RAIL_WIDTH, v));
}

// A tab's time limit, in minutes. The shell's tab timer turns the elapsed time into a colour
// relative to this; the default is what every new tab gets and what an older board loads. The
// floor is a tenth of a minute so a short beat can be half a minute; the ceiling is an hour,
// past which the colour ramp stops meaning anything to a presenter.
export const DEFAULT_LIMIT_MIN = 5;
export const MIN_LIMIT_MIN = 0.1;
export const MAX_LIMIT_MIN = 60;
export function clampLimit(v) {
  // Only a real number counts: a numeric string is junk and loads the default, as with every
  // other strictly-read field, rather than being coerced.
  const n = typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? Math.min(MAX_LIMIT_MIN, Math.max(MIN_LIMIT_MIN, n)) : DEFAULT_LIMIT_MIN;
}

export function makeTab(name = 'Tab') {
  return { id: uid('tab'), name, limitMinutes: DEFAULT_LIMIT_MIN, camera: { x: 0, y: 0, scale: 1 }, items: [], strokes: [], connections: [] };
}

export function emptyBoard(railSide = 'right') {
  return { version: SCHEMA_VERSION, railSide: railSide === 'left' ? 'left' : 'right', railWidth: DEFAULT_RAIL_WIDTH, theme: DEFAULT_THEME, mode: DEFAULT_MODE, connectionsAbove: false, currentTab: 0, tabs: [makeTab('Tab 1')] };
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// ---------- the speaker notes layer ----------
// Every item and every stroke is on exactly one of a tab's two layers: the canvas or the
// speaker notes layer. The canvas is the default and is stored as the ABSENCE of the field,
// so a board with nothing on the notes layer is saved byte for byte as it was before the
// layer existed. Read strictly — only the boolean true counts — so junk in a hand-edited
// board (a string, a 1) loads on the canvas rather than hiding content a recording needs.

// Is this item or stroke on the speaker notes layer?
export function isNotes(x) { return x?.notes === true; }

// `record` placed on the speaker notes layer: the same object with `notes: true`, or the
// object itself when it already carries the flag. The one way anything is PUT on the layer —
// at creation, by whichever route created it; nothing moves between layers afterwards.
export function withNotes(record) {
  if (!record || record.notes === true) return record;
  return { ...record, notes: true };
}

// Highlights belong to PDF items only. A highlight is a pdf.js highlight ANNOTATION in the
// viewer's own serialised shape (HighlightEditor.serialize()): page-space `quadPoints`
// (8 numbers per box: 4 corners x,y), `rect`, `outlines`, `color` [r,g,b] 0..255 integers, `opacity`,
// `thickness`, and a 0-based `pageIndex`. `id` is pinboard's. Malformed entries are dropped,
// never thrown on.
//
// Version history: v2 stored highlights as page-space rects { page, color, rects }. Those
// cannot be converted (no quad-points/outlines to restore a viewer editor from), so they
// load as none rather than as highlights that would render wrong.
export function normalizeHighlight(h) {
  if (!h || typeof h !== 'object') return null;
  if (!Array.isArray(h.quadPoints) || h.quadPoints.length === 0 || h.quadPoints.length % 8 !== 0) return null;
  if (!h.quadPoints.every((v) => Number.isFinite(Number(v)))) return null;
  const rect = Array.isArray(h.rect) && h.rect.length === 4 && h.rect.every((v) => Number.isFinite(Number(v)))
    ? h.rect.map(Number) : null;
  if (!rect) return null;
  // Colour is [r,g,b] as 0..255 integers — what HighlightEditor.serialize() emits and
  // deserialize() takes. Boards saved by the first v3 build hold the value divided by 255
  // (every component <= 1 with at least one fractional); those are multiplied back so they
  // render as the colour that was picked instead of near-black.
  const rawColor = Array.isArray(h.color) ? h.color.map(Number) : [];
  const isColor = rawColor.length === 3 && rawColor.every(Number.isFinite);
  const clamp = (c) => Math.min(255, Math.max(0, Math.round(c)));
  const color = !isColor
    ? [255, 58, 48]
    : rawColor.every((c) => c >= 0 && c <= 1) && rawColor.some((c) => !Number.isInteger(c))
      ? rawColor.map((c) => Math.round(c * 255))
      : rawColor.map(clamp);
  const outlines = Array.isArray(h.outlines)
    ? h.outlines.filter((o) => Array.isArray(o)).map((o) => o.map(Number))
    : [];
  return {
    id: typeof h.id === 'string' && h.id ? h.id : uid('hl'),
    annotationType: 9, // AnnotationEditorType.HIGHLIGHT
    pageIndex: Math.max(0, Math.floor(num(h.pageIndex, 0))),
    quadPoints: h.quadPoints.map(Number),
    rect,
    rotation: num(h.rotation, 0),
    outlines,
    color,
    opacity: Math.min(1, Math.max(0, num(h.opacity, 1))),
    thickness: Math.max(0, num(h.thickness, 0)),
    deleted: h.deleted === true,
  };
}

export function normalizeItem(it) {
  if (!it || typeof it !== 'object') return null;
  const type = typeByName(it.type);
  if (!type) return null;
  // Base geometry first, then the type's own fields in the type's order — this is the
  // on-disk key order and the byte-identity test pins it. `pinned` is a base field because
  // it is about the board's filename chip, not about the file, so no type owns it; it is
  // read strictly, so junk in a hand-edited board loads as unpinned.
  const importSize = normalizeImportSize(it.importSize);
  return {
    id: typeof it.id === 'string' && it.id ? it.id : uid('it'),
    type: it.type,
    src: typeof it.src === 'string' ? it.src : '',
    x: num(it.x, 0),
    y: num(it.y, 0),
    w: Math.max(1, num(it.w, 100)),
    h: Math.max(1, num(it.h, 100)),
    rotation: num(it.rotation, 0),
    pinned: it.pinned === true,
    ...type.normalize(it, normalizeHighlight),
    // Last: no type owns it and none may clobber it. Omitted when absent, so a board saved
    // before the field existed round-trips byte-identically and its reset is a no-op.
    ...(importSize ? { importSize } : {}),
    // The speaker notes layer flag, last of all for the same reason: written only when set.
    ...(it.notes === true ? { notes: true } : {}),
  };
}

// The size an item had at creation, or null when the stored value is not one. Only a finite
// positive w and h count; fontSize is kept only when finite and positive (a label's).
export function normalizeImportSize(s) {
  if (!s || typeof s !== 'object') return null;
  const w = num(s.w, NaN), h = num(s.h, NaN);
  if (!(w > 0) || !(h > 0)) return null;
  const out = { w, h };
  const fs = num(s.fontSize, NaN);
  if (fs > 0) out.fontSize = fs;
  return out;
}

// The on-disk form: w and h in that order, fontSize only when there is one.
export function serializeImportSize(s) {
  return { w: s.w, h: s.h, ...(s.fontSize ? { fontSize: s.fontSize } : {}) };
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
    // The speaker notes layer flag, last: written only when set, like an item's.
    ...(s.notes === true ? { notes: true } : {}),
  };
}

// A connection between two items, as stored. No geometry: the endpoints are the items'
// centres, solved at draw time. Junk fields fall back to their defaults and a connection
// that does not name two ids is dropped by normalize (it cannot be drawn without both).
// `arrow`/`color`/`width` are written only when they differ from the default, so a plain
// connection stays short on disk.
export function normalizeConnection(c) {
  if (!c || typeof c !== 'object') return null;
  const from = typeof c.from === 'string' && c.from ? c.from : null;
  const to = typeof c.to === 'string' && c.to ? c.to : null;
  if (!from || !to || from === to) return null;
  const color = typeof c.color === 'string' && /^#[0-9a-f]{6}$/i.test(c.color) ? c.color.toLowerCase() : null;
  const n = {
    id: typeof c.id === 'string' && c.id ? c.id : uid('cn'),
    from,
    to,
    arrow: CONNECTION_ARROWS.includes(c.arrow) && c.arrow !== 'none' ? c.arrow : null,
    color,
    width: Number.isFinite(Number(c.width)) ? Math.min(CONNECTION_WIDTH_MAX, Math.max(CONNECTION_WIDTH_MIN, Number(c.width))) : DEFAULT_CONNECTION_WIDTH,
  };
  return n;
}

// The on-disk form, keys in the on-disk order, defaults omitted.
export function serializeConnection(c) {
  return {
    id: c.id,
    from: c.from,
    to: c.to,
    ...(c.arrow ? { arrow: c.arrow } : {}),
    ...(c.color ? { color: c.color } : {}),
    ...(c.width !== DEFAULT_CONNECTION_WIDTH ? { width: c.width } : {}),
  };
}

// Loads a board from disk (or anything) into a well-formed object. Missing or
// malformed fields fall back to defaults so one bad file never blocks the app.
export function normalize(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const tabs = Array.isArray(b.tabs) && b.tabs.length ? b.tabs : [makeTab('Tab 1')];
  const out = {
    version: SCHEMA_VERSION,
    railSide: b.railSide === 'left' ? 'left' : 'right',
    // Optional (added inside v3, like theme/mode): a missing or junk width loads the default.
    railWidth: clampRailWidth(b.railWidth),
    // theme/mode are optional (added inside v3). A missing or junk value loads the default:
    // an old board with neither opens dark + system. A saved theme id that is no longer
    // installed is kept as-is here (the model doesn't know what's installed) and themes.js
    // falls back at apply time.
    theme: typeof b.theme === 'string' && b.theme ? b.theme : DEFAULT_THEME,
    mode: THEME_MODES.includes(b.mode) ? b.mode : DEFAULT_MODE,
    // Optional (added inside v3): a missing or junk value loads below items.
    connectionsAbove: b.connectionsAbove === true,
    currentTab: 0,
    tabs: tabs.map((t) => {
      const items = Array.isArray(t?.items) ? t.items.map(normalizeItem).filter(Boolean) : [];
      const strokes = Array.isArray(t?.strokes) ? t.strokes.map(normalizeStroke).filter(Boolean) : [];
      // A connection names two items on its own tab; one that does not is dropped, so the
      // invariant (no stored connection points at an absent item) holds the moment a board
      // is read. Both endpoints must be distinct ids that exist here, and be on the same
      // layer: a connection belongs to one board layer alone, so one that straddles is dropped.
      const byId = new Map(items.map((i) => [i.id, i]));
      const connections = Array.isArray(t?.connections)
        ? t.connections.map(normalizeConnection).filter((c) => c && byId.has(c.from) && byId.has(c.to) && isNotes(byId.get(c.from)) === isNotes(byId.get(c.to)))
        : [];
      return {
        id: (t && typeof t.id === 'string' && t.id) || uid('tab'),
        name: (t && typeof t.name === 'string' && t.name) || 'Tab',
        // Optional (added inside v3): a missing or junk limit loads the default. Only a finite
        // number counts — a string is junk, as with the other strictly-read fields.
        limitMinutes: clampLimit(t?.limitMinutes),
        camera: {
          x: num(t?.camera?.x, 0),
          y: num(t.camera?.y, 0),
          scale: clampScale(t?.camera?.scale ?? 1),
        },
        items,
        strokes,
        connections,
      };
    }),
  };
  const ct = Number(b.currentTab);
  out.currentTab = Number.isInteger(ct) && ct >= 0 && ct < out.tabs.length ? ct : 0;
  return out;
}

// A JSON writer that keeps board.json readable by people and agents. Objects and arrays are
// indented two spaces, EXCEPT a value that is "compact enough" stays on one line: any array of
// numbers (a stroke's flat `points`, a highlight's `quadPoints`, an rgb triple) however long,
// and any object/array whose one-line form is <= INLINE_MAX characters (`camera`, a `line`
// stroke, a short item). Without the numeric-array rule a 600-point freehand stroke would be
// ~1,200 lines of one number each — far worse to read than one long line. Output is valid JSON
// and round-trips exactly through JSON.parse.
const INLINE_MAX = 70;
export function prettyJson(value, indent = '') {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const compact = JSON.stringify(value);
  const numericArray = Array.isArray(value) && value.every((v) => typeof v === 'number');
  if (numericArray) return '[' + value.join(', ') + ']';
  if (compact.length <= INLINE_MAX) return compact;
  const inner = indent + '  ';
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return '[\n' + value.map((v) => inner + prettyJson(v, inner)).join(',\n') + '\n' + indent + ']';
  }
  const entries = Object.entries(value);
  if (!entries.length) return '{}';
  return '{\n' + entries.map(([k, v]) => inner + JSON.stringify(k) + ': ' + prettyJson(v, inner)).join(',\n') + '\n' + indent + '}';
}

// Pretty-printed JSON for disk (board.json). Only persisted fields; no view state. The same
// object is also what the wire sends — /save writes the body verbatim — so the file on disk is
// exactly this text.
export function serialize(board) {
  return prettyJson({
    version: SCHEMA_VERSION,
    railSide: board.railSide,
    railWidth: board.railWidth,
    theme: board.theme,
    mode: board.mode,
    // Written only when true, like `pinned`: a board saved before the field existed stays
    // byte-identical.
    ...(board.connectionsAbove ? { connectionsAbove: true } : {}),
    currentTab: board.currentTab,
    tabs: board.tabs.map((t) => ({
      id: t.id,
      name: t.name,
      // Written only when it differs from the default, for the same reason `pinned` is written
      // only when true: a board whose tabs are all at 5 stays byte-identical to one saved before
      // the field existed, which the preservation fixtures pin.
      ...(t.limitMinutes !== DEFAULT_LIMIT_MIN ? { limitMinutes: t.limitMinutes } : {}),
      camera: { x: t.camera.x, y: t.camera.y, scale: t.camera.scale },
      items: t.items.map((it) => {
        const type = typeByName(it.type);
        return {
          id: it.id, type: it.type, src: it.src, x: it.x, y: it.y, w: it.w, h: it.h, rotation: it.rotation,
          // Written only when true: an unpinned board must stay byte-identical to one saved
          // before the field existed.
          ...(it.pinned ? { pinned: true } : {}),
          ...(type ? type.serialize(it) : {}),
          // Same rule as `pinned`: a board from before the field existed must not grow a key.
          ...(it.importSize ? { importSize: serializeImportSize(it.importSize) } : {}),
          // The speaker notes layer flag, last: written only when the item is on that layer.
          ...(it.notes === true ? { notes: true } : {}),
        };
      }),
      strokes: t.strokes.map((s) => ({ id: s.id, tool: s.tool, color: s.color, width: s.width, points: s.points, ...(s.notes === true ? { notes: true } : {}) })),
      // Written only when the tab holds any: a board with no connections must stay
      // byte-identical to one saved before the field existed.
      ...(t.connections && t.connections.length ? { connections: t.connections.map(serializeConnection) } : {}),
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
