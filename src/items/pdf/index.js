// PDF item: the pdf.js viewer embedded as-is in a same-origin iframe — the Zotero fork of
// pdf.js (vendor/pdfjs, pinned; see its VERSION file), not the official build. Everything is
// pdf.js's own: rendering, text selection, the n / N controls, wheel paging, find (Ctrl+F),
// zoom, and — crucially — highlighting, which the viewer does natively. pinboard adds only
// three things: it tells the viewer which file to open, it persists the viewer's highlights
// into board.json, and it hands the viewer the board's theme mode so the fork's renderer can
// paint the page dark on a dark board (see viewer.js).
//
// Why the fork rather than the official viewer: the fork's Blender recolours page content
// AS IT IS PAINTED — text and vectors onto a paper/ink gradient, images classified so photos
// are dimmed rather than inverted — which upstream has never had (mozilla/pdf.js#2071). A CSS
// filter would invert every photo; the official viewer's pageColors collapses to greyscale.
//
// Why wholesale rather than hand-built on the pdf.js core: the viewer's selection, paging
// and highlight tools are battle-tested; re-implementing them on the core library cost
// several rounds and never matched. The HTML item already frames a document this way; a PDF
// is the same shape with a different `src`.
//
// The contract half is pure and safe to import in Node — the viewer URL is resolved lazily
// (see viewerUrl()), never at module scope. `mount` is the only export that touches the DOM.
import { mediaUrl, placeholder, withCaptureFields, CAPTURE_CONTROLS, COLORS } from '../common.js';
import { uid } from '../../core/ids.js';
import { connectViewer } from './viewer.js';
import { pageSize as pdfPageSize } from './size.js';

export const type = 'pdf';
export const extensions = ['pdf'];
// No key table entries: the page keys are the item's own and land inside the iframe's
// document (an interacted item owns the keyboard; the board focuses the frame), where the
// viewer bridge handles Ctrl+PageUp/Down and routes them through the board's goToPage.
export const mime = (file) => file?.type === 'application/pdf';

const num = (v, fallback) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };

// The colour choice is read strictly: anything but the three words loads as inherit, so a
// hand-edited board can never hand the viewer a mode it does not know.
function normalizeColor(c) {
  return COLORS.includes(c) ? c : 'inherit';
}
// Written only when it forces a mode. `inherit` IS the default, so a board whose PDFs all
// follow the board must stay byte-identical to one saved before the field existed.
function serializeColor(it) {
  return it.color === 'light' || it.color === 'dark' ? { color: it.color } : {};
}

// The colour button's one step. Pure. An unknown value (which the model never holds) reads
// as inherit — indexOf's -1 is sent to the END of the cycle, not the start, so the step from
// it lands on light exactly as a step from inherit would.
export function nextColor(c) {
  const i = COLORS.indexOf(c);
  return COLORS[(Math.max(0, i) + 1) % COLORS.length];
}

// Which mode the viewer paints this PDF in: the item's own choice when it forces one, else
// the board's resolved mode ('light' | 'dark' — the board has already resolved 'system').
// Pure, and the one place the two inputs are combined: the board asks for it through the
// registry (so it never names this type), the mount asks for it for the very first frame.
export function resolveMode(itemColor, boardMode) {
  if (itemColor === 'light' || itemColor === 'dark') return itemColor;
  return boardMode === 'light' ? 'light' : 'dark';
}

// Page (1-based) and highlights. v1 boards have no highlights; v2 highlights (rects) fail
// the quadPoints check and load as none (D-22); a missing/garbage field simply loads as none.
// The highlight validator is HANDED IN by core/state.js (which owns the ids and the schema)
// so this module never imports the model — the model imports it.
function normalizeOwn(p, normalizeHighlight) {
  return {
    page: Math.max(1, Math.floor(num(p?.page, 1))),
    highlights: Array.isArray(p?.highlights) ? p.highlights.map(normalizeHighlight).filter(Boolean) : [],
    color: normalizeColor(p?.color),
  };
}
function serializeOwn(it) {
  // Only ever persisted on PDF items; omitted entirely when there are none, so boards
  // without highlights serialise exactly as they did in v1.
  const o = { page: it.page ?? 1 };
  const hl = Array.isArray(it.highlights) ? it.highlights : [];
  if (hl.length) o.highlights = hl.map((h) => ({ id: h.id, pageIndex: h.pageIndex, quadPoints: h.quadPoints, rect: h.rect, rotation: h.rotation, outlines: h.outlines, color: h.color, opacity: h.opacity, thickness: h.thickness, deleted: h.deleted }));
  Object.assign(o, serializeColor(it));
  return o;
}

// A duplicated PDF's highlights are its own: every highlight gets a fresh id (the viewer's
// replay replaces editors BY ID, so a shared id would make an undo on the copy also remove
// the original's — D-23), and their arrays are copied so an edit on one copy's points never
// moves the other's. The item id itself is regenerated by the caller.
function copyOwn(item) {
  if (!Array.isArray(item.highlights)) return item;
  return { ...item, highlights: item.highlights.map((h) => ({ ...h, id: uid('hl'), quadPoints: [...h.quadPoints], rect: [...h.rect], color: [...h.color], outlines: h.outlines.map((o) => [...o]) })) };
}
// The capture field (`url`) rides along after the page and highlights.
const fields = withCaptureFields({ normalize: normalizeOwn, serialize: serializeOwn, copy: copyOwn });
export const normalize = fields.normalize;
export const serialize = fields.serialize;
export const copy = fields.copy;
// The colour button's glyph per choice, monochrome like the pin (U+FE0E asks for the text
// form, or the emoji font would paint it in its own colours). Half-circle = follows the
// board, sun = light, moon = dark — the toolbar's mode button speaks the same pictures.
const COLOR_GLYPH = { inherit: '\u{25D0}\u{FE0E}', light: '\u{2600}\u{FE0E}', dark: '\u{263E}\u{FE0E}' };
const COLOR_WORD = { inherit: 'follows the board', light: 'light', dark: 'dark' };

// What this type offers in the item control bar: its colour button FIRST, so it reads left
// of anything a captured file also offers (the re-download, the scripts box, the spinner).
// A PDF always has a colour choice, so the button has no `when`.
export const controls = Object.freeze([
  {
    kind: 'cycle', id: 'color', field: 'color', values: COLORS, glyphs: COLOR_GLYPH,
    label: (it) => `PDF colour: ${COLOR_WORD[it.color] ?? COLOR_WORD.inherit}`,
    title: (it) => `PDF colour: ${COLOR_WORD[it.color] ?? COLOR_WORD.inherit} (click for ${COLOR_WORD[nextColor(it.color)]})`,
  },
  ...CAPTURE_CONTROLS,
]);

// Page size in PDF points, for sizing a newly imported item. The viewer fits the page to
// its container, so the item's aspect should be the page's.
export async function initialSize(src) {
  const p = await pdfPageSize(mediaUrl(src), viewerUrl(), workerUrl());
  return { w: p.w, h: p.h };
}

// A new PDF opens on page 1 with no highlights.
export const defaults = () => ({ page: 1, highlights: [] });

// A new item of this type from an imported file: just the size. The model's normalize fills
// in every other default (page 1, no highlights), so import never learns them.
export const create = (src) => initialSize(src);

// The host's only direct pdf.js use is page sizing on import. It loads the viewer's OWN
// library (build/pdfjs/build/pdf.mjs) so library and worker are the same build — bundling
// the npm pdfjs-dist as well produced a 5.x host talking to a 6.x worker ("Unknown action
// from worker: test"). Dynamic import from build/: pdf.js is not part of bundle.js.
// Resolved on first use, inside the browser, so importing this module in Node is safe.
export function viewerUrl() {
  return new URL('./pdfjs/build/pdf.mjs', document.baseURI).href;
}
export function workerUrl() {
  return new URL('./pdfjs/build/pdf.worker.mjs', document.baseURI).href;
}

export function mount(item, ctx = {}) {
  if (!item.src) return { el: placeholder(item, 'PDF'), destroy() {} };
  const frame = document.createElement('iframe');
  frame.className = 'item-pdf-frame';
  // `file=` is resolved by the viewer against ITS OWN directory (build/pdfjs/web/), so it
  // must be an absolute path from the server root: media/ lives at the project root.
  const file = '/' + mediaUrl(item.src).replace(/^\.+\//, '');
  frame.src = `/pdfjs/web/viewer.html?file=${encodeURIComponent(file)}#page=${item.page ?? 1}`;
  // Same origin is required: the host reads the viewer's PDFViewerApplication to persist
  // highlights, and writes window.theme into it for dark mode. Scripts are required for the
  // viewer itself. pinboard only opens files the user placed in media/ — the same accepted
  // trade-off the HTML item makes.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('tabindex', '-1');
  frame.setAttribute('title', 'PDF');

  // The mode this PDF is painted in from its first frame: its own colour choice over the
  // board's. The bridge is built with it (so onLoaded writes it before any page paint), and
  // `lastMode` remembers it so a board theme change that resolves to the same mode is a
  // no-op for this view — a PDF forced light has nothing to repaint when the board flips.
  const initialMode = resolveMode(item.color, ctx.board?.themeMode);
  const bridge = connectViewer(frame, item, { ...ctx, modeAtMount: () => initialMode });
  let lastMode = initialMode;

  // The page's own proportions, so a proportional resize has a true shape to lock to. The
  // viewer fits the page to its container, so the item's box is the page's shape until the
  // user stretches it; reporting the page aspect (not the box's) lets a Ctrl-then-release
  // drag put a stretched PDF back. `pageSize` caches per file, so this is the same load
  // import already paid. It is undefined until the page is read; the board falls back to
  // the box's pointer-down ratio in that window, and a resolution that lands after destroy
  // is harmless — nothing reads a destroyed view.
  let aspect;
  pdfPageSize(mediaUrl(item.src), viewerUrl(), workerUrl())
    .then((p) => { if (p.w > 0 && p.h > 0) aspect = p.w / p.h; })
    .catch(() => { /* a file pdf.js cannot read keeps no aspect; resize still works */ });

  return {
    el: frame,
    kind: 'pdf',
    setInteract(on) { frame.tabIndex = on ? 0 : -1; },
    // Keys land inside the frame: an interacted PDF owns the keyboard, and pdf.js — which
    // binds its own page keys — is what should receive them. The bridge writes the page it
    // lands on back to the model.
    focus() { frame.focus({ preventScroll: true }); },
    // Keys land in the frame's document; the board listens there for the modifier key too.
    keyDocument() { return frame.contentDocument ?? null; },
    // The board calls this on every theme change with the item's RESOLVED mode (the board
    // asks this type's resolveMode, so a forced colour is already applied). A repeat of the
    // mode the view already shows is dropped here, in the view — never in the bridge, whose
    // onLoaded reads `current` after mount returns and must always hold the newest value.
    setMode(mode) {
      if (mode === lastMode) return;
      lastMode = mode;
      bridge.setMode(mode);
    },
    get numPages() { return bridge.numPages; },
    get aspect() { return aspect; },
    // Jump to a page (1-based). The board's goToPage (the item control bar's page control)
    // calls it; the viewer's own page keys inside the iframe need no host-side route.
    setPage(page) { bridge.setPage(page); },
    destroy() { bridge.destroy(); frame.removeAttribute('src'); frame.src = 'about:blank'; },
  };
}
