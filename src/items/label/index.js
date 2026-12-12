// Label item: editable text that lives ON the item, in board.json. The one item type with no
// file: it is created on the board (`T` or the Label button), never imported, and its text and
// formatting are plain fields on the item record.
//
// It behaves like a text object in a vector graphics package:
//   - corner grips scale the font and the box proportionally; the height then re-flows to the
//     text (the board applies the view's `fit`, exactly as it does for an image's aspect);
//   - a right-edge midpoint grip changes ONLY the width, so the text re-wraps;
//   - double-click drops the shield and edits in place (the board's standard INTERACT gesture).
//
// The text is live HTML at its stored font size — never an image and never a CSS scale — so it
// is crisp at every size.
//
// The contract half is pure and safe to import in Node. `mount` is the only DOM-touching export.
import { FAMILIES, PLACEHOLDER, LABEL_FONTS, DEFAULT_TEXT_COLOR, DEFAULT_FONT_SIZE } from '../text-fonts.js';
import { mountTextToolbar } from '../text-format.js';
import { isSubmitKey } from '../common.js';

export const type = 'label';

// A label claims no file: it has no extension and no MIME type, so forFile() never returns it.
export const extensions = [];
export const keys = [];

export const mime = () => false;

export const initialSize = () => ({ w: 320, h: 48 });

export const DEFAULT_COLOR = DEFAULT_TEXT_COLOR;
const MIN_FONT = 4;
const MAX_FONT = 400;

export const FONTS = LABEL_FONTS;
export const FONT_MIN = MIN_FONT;
export const FONT_MAX = MAX_FONT;

const num = (v, fallback) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };

// The six persisted fields, in on-disk order. Junk repairs to the default rather than throwing:
// a board is never blocked by one bad label.
export function normalize(n) {
  return {
    text: typeof n?.text === 'string' ? n.text : '',
    color: typeof n?.color === 'string' && /^#[0-9a-f]{6}$/i.test(n.color) ? n.color.toLowerCase() : DEFAULT_COLOR,
    fontSize: Math.min(MAX_FONT, Math.max(MIN_FONT, num(n?.fontSize, DEFAULT_FONT_SIZE))),
    font: FONTS.includes(n?.font) ? n.font : 'sans',
    bold: n?.bold === true,
    italic: n?.italic === true,
  };
}

export function serialize(it) {
  return { text: it.text ?? '', color: it.color ?? DEFAULT_COLOR, fontSize: it.fontSize ?? 16, font: it.font ?? 'sans', bold: it.bold === true, italic: it.italic === true };
}

// A new label: empty, default size, default formatting. (Its colour is overridden with the
// current stroke colour by whatever creates it.)
export const defaults = () => normalize({});

// Map a stored font face to a CSS font-family. Generic families only: every system has them,
// nothing is loaded, and a board renders the same on any machine.
export function fontFamily(face) { return FAMILIES[FONTS.includes(face) ? face : 'sans']; }

export function mount(item, ctx = {}) {
  const board = ctx.board;
  const store = board?.store;

  // ---------- static render ----------
  // The mounted element. It holds the text layer (wiped on every render) and, as a SIBLING of
  // that layer, the measuring probe — so re-rendering can never remove the probe.
  const el = document.createElement('div');
  el.className = 'item-label-text';
  const text = document.createElement('div');
  text.className = 'item-label-layer';
  // The measuring probe: same font, padding and width as the text, but sized by its content.
  const probe = document.createElement('div');
  probe.className = 'item-label-probe';
  probe.setAttribute('aria-hidden', 'true');
  el.append(text, probe);

  function applyStyles(target) {
    const t = target || text;
    t.style.color = item.color;
    t.style.fontSize = `${item.fontSize}px`;
    t.style.fontFamily = fontFamily(item.font);
    t.style.fontWeight = item.bold ? '600' : '400';
    t.style.fontStyle = item.italic ? 'italic' : 'normal';
  }

  function renderStatic() {
    if (editing) return;                       // the textarea is the truth while editing
    applyStyles();
    const empty = !item.text;
    text.textContent = empty ? PLACEHOLDER : item.text;
    el.dataset.empty = empty ? '1' : '0';
  }

  // The box the text calls for at the current width: { w, h }, or null when the stored height
  // already matches. Reported to the board (which owns the model), never applied here.
  //
  // `el` fills the wrapper (inset: 0), so its own scrollHeight is always the BOX's height,
  // never the text's — measuring it would make a stale stored height look correct forever. The
  // natural height comes from an inline probe: a sibling span with the same font, padding and
  // width, whose height IS the wrapped text's.
  function measure() {
    if (!probe.isConnected) return null;
    const styled = ta || text;
    probe.style.fontSize = styled.style.fontSize;
    probe.style.fontFamily = styled.style.fontFamily;
    probe.style.fontWeight = styled.style.fontWeight;
    probe.style.fontStyle = styled.style.fontStyle;
    probe.textContent = item.text || PLACEHOLDER;
    // The LAYOUT height, never getBoundingClientRect(): the probe lives inside the item's
    // rotated wrapper, and a client rect is the tilted SCREEN box — a 34px label reads 236px
    // at 45°. Feeding that back through fit grew the box on every rotate frame, and with it
    // (handles are clamped to min(w, h)) every handle. offsetHeight ignores transforms.
    const h = probe.offsetHeight;
    if (!h || Math.abs(h - item.h) < 1) return null;
    return { w: item.w, h };
  }
  function reportFit() { const f = measure(); if (f) ctx.onFit?.(item, f); }

  // ---------- editing (INTERACT: double-click, the board's standard gesture) ----------
  let editing = false;
  let ta = null;
  let editBefore = '';

  function enterEdit(selectAll) {
    if (editing) return;
    editing = true;
    editBefore = item.text;
    text.textContent = '';
    el.dataset.empty = '0';
    el.classList.add('editing');
    ta = document.createElement('textarea');
    ta.className = 'item-label-input';
    ta.value = item.text;
    ta.placeholder = PLACEHOLDER;
    ta.rows = 1;
    ta.setAttribute('spellcheck', 'false');
    applyStyles(ta);
    // Every keystroke lands in the model at once, so a save during the edit keeps what was typed.
    ta.addEventListener('input', () => { item.text = ta.value; reportFit(); });
    // Escape leaves editing (the board's exitInteract keeps the label selected), and so does
    // Ctrl+Enter: the deliberate finish, as opposed to Escape the universal cancel. Stopping
    // either key here keeps it from the app's bindings, which never see keys typed in a field.
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || isSubmitKey(e)) { e.preventDefault(); e.stopPropagation(); ctx.exitInteract?.(item); }
    });
    // A window focus loss blurs the textarea; that is not "leave editing". Only the board's
    // interact state ends a session, so blur does nothing.
    text.appendChild(ta);
    ta.focus();
    if (selectAll) ta.select();
    else ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function leaveEdit() {
    if (!editing) return;
    editing = false;
    const after = item.text;
    const before = editBefore;
    ta?.remove();
    ta = null;
    renderStatic();
    if (after === before) return;
    // ONE history entry per editing session, never per keystroke (the limit is 200 entries).
    const setText = (t) => { item.text = t; renderStatic(); reportFit(); };
    store?.history.push({ label: 'edit label', undo: () => setText(before), redo: () => setText(after) });
    ctx.emit?.();
    ctx.onFit && reportFit();
  }

  renderStatic();

  // The mini toolbar: built once, placed by the board while the label is the selected item.
  // It calls back into the board's api (never the model directly); after any change the view
  // re-renders, so syncing here keeps the controls showing the item's true state.
  let tbApi = { get: () => item, set() {}, palette: () => [] };
  const tb = mountTextToolbar({
    get: () => item,
    set: (patch) => tbApi.set(patch),
    palette: () => tbApi.palette(),
  });

  // Grip drags, applied from the pointer-down snapshot (`start`) every frame. The board
  // supplies `corner` (the proportional corner geometry) and the pointer points `from`/`to`.
  function applyGrip(handle, delta, start, target) {
    if (delta.corner) {
      // Corner: proportional box (the board's unchanged math) + the font scaled by the same
      // factor. The height is then corrected by the re-measured text (reportFit).
      const k = delta.corner.w / start.w;
      Object.assign(target, delta.corner);
      target.fontSize = Math.min(MAX_FONT, Math.max(MIN_FONT, start.fontSize * k));
    }
    else if (delta.edge) {
      // Right edge: width only (the board's solved geometry keeps the left edge still under
      // any rotation). The font is untouched; the text re-wraps and the height follows.
      Object.assign(target, delta.edge);
    }
    view.resize();
  }

  const view = {
    el,
    kind: 'label',
    // Model fields a grip drag changes beyond the geometry: snapshotted with it for undo.
    fields: ['fontSize'],
    applyGrip,
    wantsEdgeGrip: true,
    setInteract(on, opts) { if (on) enterEdit(!!opts?.selectAll); else leaveEdit(); },
    // The item's own keys, for the two surfaces the textarea is not: the wrapper and the mini
    // toolbar (which lives outside the wrapper). Ctrl+Enter finishes the edit from either.
    onKey(e) {
      if (!isSubmitKey(e)) return false;
      ctx.exitInteract?.(item);
      return true;
    },
    resize() { applyStyles(ta || text); reportFit(); },
    // Refresh from the model (after undo/redo or a format patch): re-render and re-measure.
    refresh() { if (editing) { ta.value = item.text; applyStyles(ta); } renderStatic(); reportFit(); tb.sync(); },
    // The board calls this with its api whenever it places the toolbar.
    toolbar(api) { tbApi = api; tb.sync(); return tb.el; },
    destroy() { off?.(); leaveEdit(); tb.destroy(); },
  };

  // Undo/redo restores the model but does not re-mount the view; re-render from it.
  const off = store?.on((kind) => { if (kind === 'change') renderStatic(); });

  // The content-driven height on mount (the image item's `fit` path): corrects a stale `h`
  // with no emit. Computed lazily so the board measures after the element is in the DOM.
  Object.defineProperty(view, 'fit', { get: () => (editing ? null : measure()), enumerable: true });

  return view;
}
