// PDF item: one page of a PDF rendered with pdf.js, pinned to item.page (1-based).
// The worker must be a separate file (build/pdf.worker.min.mjs) — bundling it fails.
//
// Layers inside .item-pdf (bottom → top):
//   canvas            the rendered page
//   .textLayer        pdf.js TextLayer, INTERACT only — invisible spans over the words
//                     so text can be selected with the cursor and copied
//   .item-pdf-controls  ‹ n / N › page controls (always visible in BOARD and INTERACT)
//
// In BOARD mode the item's shield sits above all of this, so nothing here is reachable
// and the board pans/zooms/drags over the item as over any other.
import * as pdfjsLib from 'pdfjs-dist';
import { mediaUrl, placeholder } from './common.js';
import { expandToLineBoxes, highlightAt, lineBoxesFromSpans, makeHighlight, rectsFromSelection } from './highlights.js';

const WORKER_SRC = new URL('./pdf.worker.min.mjs', document.baseURI).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_SRC;

const docCache = new Map(); // src -> { promise, refs }
function loadDoc(src) {
  let entry = docCache.get(src);
  if (!entry) {
    const promise = pdfjsLib.getDocument({ url: mediaUrl(src) }).promise;
    entry = { promise, refs: 0 };
    docCache.set(src, entry);
    promise.catch(() => docCache.delete(src));
  }
  entry.refs += 1;
  return entry;
}

export async function mount(item, ctx = {}) {
  if (!item.src) return { el: placeholder(item, 'PDF'), destroy() {} };
  const wrap = document.createElement('div');
  wrap.className = 'item-pdf';
  const canvas = document.createElement('canvas');
  canvas.className = 'item-pdf-canvas';
  wrap.appendChild(canvas);
  // Highlight layer sits BETWEEN the canvas and the text layer: translucent boxes in
  // the pen colour, above the page pixels, under the selectable text.
  const hlLayer = document.createElement('div');
  hlLayer.className = 'item-pdf-highlights';
  wrap.appendChild(hlLayer);

  let entry;
  try {
    entry = loadDoc(item.src);
  } catch (e) {
    return { el: placeholder(item, 'PDF', 'Could not load') };
  }
  let doc = null;
  let renderTask = null;
  let destroyed = false;

  try {
    doc = await entry.promise;
  } catch {
    docCache.delete(item.src);
    return { el: placeholder(item, 'PDF', 'File not found or not a PDF') };
  }
  if (destroyed) return { el: wrap, destroy() {} };

  const numPages = doc.numPages;
  const api = {
    el: wrap,
    kind: 'pdf',
    numPages,
    page: clampPage(item.page),
    async setPage(p) {
      api.page = clampPage(p);
      item.page = api.page;
      await render();
    },
    async next() { return api.setPage(api.page + 1); },
    async prev() { return api.setPage(api.page - 1); },
    setInteract(on) {
      const was = api.interact;
      api.interact = !!on;
      wrap.classList.toggle('interact', api.interact);
      // Leaving INTERACT must drop the text layer AT ONCE — invariant I7 (no pointer-
      // events leak in BOARD mode) must not depend on an async render finishing.
      // Entering INTERACT builds it after the current page render (see render()).
      if (was && !api.interact) removeTextLayer();
      else if (!was && api.interact) render();
    },
    destroy() {
      destroyed = true;
      renderTask?.cancel();
      entry.refs -= 1;
      if (entry.refs <= 0) { docCache.delete(item.src); doc?.destroy(); }
    },

    // ---- highlights (model lives on the item; history entries are pushed by main.js) ----
    // Page-space rects of the current text selection inside THIS item, or [] if none.
    selectionRects() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return [];
      const range = sel.getRangeAt(0);
      const tl = wrap.querySelector('.textLayer');
      // Only a selection that actually lives in this item's text layer counts.
      if (!tl || !tl.contains(range.commonAncestorContainer)) return [];
      const pageBox = canvas.getBoundingClientRect();
      // clientRects and pageBox are SCREEN px; #item-layer carries the camera as a CSS
      // transform, so screen = CSS * camera.scale. Convert to CSS px by also dividing by
      // the camera scale, THEN by the render scale (CSS px per page unit). Missing the
      // camera factor made every rect wrong at any zoom other than 100%.
      const cam = ctx.board?.camera?.scale || 1;
      const k = renderScale * cam; // page units per screen px
      const selRects = rectsFromSelection(range.getClientRects(), { x: pageBox.left, y: pageBox.top }, k);
      // Snap to line boxes: the highlight covers the whole line (pitch-high), so
      // consecutive lines form one band with no gaps. Line boxes come from the spans.
      const spanRects = [...tl.querySelectorAll('span')]
        .filter((sp) => sp.textContent.length)
        .map((sp) => { const r = sp.getBoundingClientRect(); return [(r.left - pageBox.left) / k, (r.top - pageBox.top) / k, r.width / k, r.height / k]; });
      return expandToLineBoxes(selRects, lineBoxesFromSpans(spanRects));
    },
    addHighlight(id, color) {
      const rects = api.selectionRects();
      if (!rects.length) return null;
      const h = makeHighlight({ id, page: api.page, color, rects });
      if (!Array.isArray(item.highlights)) item.highlights = [];
      item.highlights.push(h);
      renderHighlights();
      window.getSelection().removeAllRanges();
      return h;
    },
    removeHighlight(id) {
      const list = item.highlights || [];
      const i = list.findIndex((h) => h.id === id);
      if (i < 0) return null;
      const [h] = list.splice(i, 1);
      renderHighlights();
      return h;
    },
    // Re-draw from the model (after undo/redo or an external change).
    refreshHighlights() { renderHighlights(); },
  };

  function clampPage(p) { return Math.min(numPages, Math.max(1, Math.floor(Number(p) || 1))); }

  let textLayer = null;
  let textLayerAbort = null; // listeners for the selection-flow port (pdf.js viewer #bindMouse)
  let textLayerPage = 0;
  let textLayerScale = '';
  let renderSeq = 0;
  let renderScale = 1;        // CSS px per page unit for the current render (NOT a DOM read)
  let pendingLayerBox = null; // canvas box within the wrapper; applied to the text layer when built

  // ---- page controls: ‹ n / N › ----
  const controls = document.createElement('div');
  controls.className = 'item-pdf-controls';
  const prev = document.createElement('button');
  prev.type = 'button'; prev.className = 'pdf-prev'; prev.textContent = '‹'; prev.title = 'Previous page';
  const next = document.createElement('button');
  next.type = 'button'; next.className = 'pdf-next'; next.textContent = '›'; next.title = 'Next page';
  const label = document.createElement('span');
  label.className = 'pdf-label'; label.title = 'Click to type a page number';
  const input = document.createElement('input');
  input.type = 'text'; input.className = 'pdf-input'; input.inputMode = 'numeric'; input.setAttribute('aria-label', 'Page number');
  controls.append(prev, label, next, input);
  wrap.appendChild(controls);

  function syncControls() {
    const multi = numPages > 1;
    prev.disabled = !multi || api.page <= 1;
    next.disabled = !multi || api.page >= numPages;
    prev.style.display = next.style.display = multi ? '' : 'none';
    label.textContent = multi ? `${api.page} / ${numPages}` : '';
  }

  function goPage(delta) {
    const p = api.page + delta;
    if (p < 1 || p > numPages || p === api.page) return;
    ctx.board?.pdfGoTo?.(item, p); // history entry + toast live in main.js
  }
  function commitInput() {
    const v = parseInt(input.value, 10);
    endInput(true);
    if (!Number.isFinite(v)) return;
    const p = clampPage(v);
    if (p !== api.page) ctx.board?.pdfGoTo?.(item, p);
  }
  function beginInput() {
    if (numPages <= 1) return;
    controls.classList.add('editing');
    input.value = String(api.page);
    input.focus(); input.select();
  }
  function endInput() {
    controls.classList.remove('editing');
    input.blur();
  }
  prev.addEventListener('click', (e) => { e.stopPropagation(); goPage(-1); });
  next.addEventListener('click', (e) => { e.stopPropagation(); goPage(1); });
  label.addEventListener('click', (e) => { e.stopPropagation(); beginInput(); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commitInput(); }
    else if (e.key === 'Escape') { e.preventDefault(); endInput(); }
  });
  input.addEventListener('blur', () => endInput());
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  // Mouse-wheel over the page flips pages in INTERACT only (in BOARD the wheel zooms
  // the board — the shield is up and this listener is never reached).
  wrap.addEventListener('wheel', (e) => {
    if (!api.interact) return;
    e.preventDefault(); e.stopPropagation();
    goPage(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });
  controls.addEventListener('pointerdown', (e) => e.stopPropagation());

  api.resize = () => render();
  // Click a highlight in INTERACT → delete it (via main.js so it is undoable).
  // The listener lives on the WRAP, not the highlight layer: in INTERACT the text layer
  // (z 2) sits above the highlights (z 1), so a click on a highlighted word lands on a
  // transparent text span. Hit-test the page-space rects for whatever was clicked.
  wrap.addEventListener('pointerdown', (e) => {
    if (!api.interact || e.button !== 0) return;
    const h = highlightAtPagePoint(e.clientX, e.clientY);
    if (!h) return;
    e.preventDefault(); e.stopPropagation();
    ctx.board?.pdfRemoveHighlight?.(item, h.id);
  });
  syncControls();
  await render();
  return api;

  // ---- rendering ----
  async function render() {
    if (destroyed) return;
    const seq = ++renderSeq;
    renderTask?.cancel();
    const page = await doc.getPage(api.page);
    if (destroyed || seq !== renderSeq) return;
    const viewport0 = page.getViewport({ scale: 1 });
    // Fit the page into the item box (CSS pixels). The canvas is drawn at scale*dpr for
    // crispness; the text layer is built in that same device-pixel space and scaled
    // back by 1/dpr with a CSS transform, so canvas and text can never drift apart.
    const dpr = Math.min(2, ctx.devicePixelRatio || window.devicePixelRatio || 1);
    const scale = Math.min(item.w / viewport0.width, item.h / viewport0.height);
    const viewport = page.getViewport({ scale: scale * dpr });
    renderScale = scale; // CSS px per page unit; canvas.style.width = viewport0 * scale
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const cssW = Math.floor(viewport.width / dpr), cssH = Math.floor(viewport.height / dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    // Overlay layers (highlights, text) sit over the CANVAS box, not the wrapper: the
    // wrapper is `place-items: center` and may have a different aspect (hand-edited
    // board.json), in which case the canvas is letterboxed and the wrapper origin and
    // the canvas origin differ. Page-unit rects are relative to the canvas.
    // Letterbox offset = canvas origin within the wrapper. The wrapper is the CSS
    // origin (canvas.style.width/height are set above, so this needs no layout read).
    const padX = Math.max(0, (item.w - cssW) / 2), padY = Math.max(0, (item.h - cssH) / 2);
    const box = { left: padX, top: padY, width: cssW, height: cssH };
    // Highlight layer: an explicit box over the canvas (we own this element entirely).
    Object.assign(hlLayer.style, { left: `${box.left}px`, top: `${box.top}px`, right: 'auto', bottom: 'auto', width: `${box.width}px`, height: `${box.height}px` });
    pendingLayerBox = box;
    syncControls();
    renderTask = page.render({ canvasContext: canvas.getContext('2d'), canvas, viewport });
    try { await renderTask.promise; } catch { /* cancelled */ }
    if (destroyed || seq !== renderSeq) return;
    renderHighlights();
    if (api.interact) await buildTextLayer(page, viewport, dpr, seq);
    else removeTextLayer();
  }

  // Draw the current page's highlights from the model. Rects are page units; multiply by
  // the current scale (CSS px per page unit) so they land on their words at any size.
  function renderHighlights() {
    hlLayer.innerHTML = '';
    const list = Array.isArray(item.highlights) ? item.highlights : [];
    const mine = list.filter((h) => h.page === api.page);
    if (!mine.length) return;
    const k = renderScale; // CSS px per page unit (set in render(); never measured)
    for (const h of mine) {
      for (const [x, y, w, hh] of h.rects) {
        const b = document.createElement('div');
        b.className = 'item-pdf-highlight';
        b.dataset.id = h.id;
        b.style.left = `${x * k}px`;
        b.style.top = `${y * k}px`;
        b.style.width = `${w * k}px`;
        b.style.height = `${hh * k}px`;
        b.style.background = h.color;
        hlLayer.appendChild(b);
      }
    }
  }
  function highlightAtPagePoint(clientX, clientY) {
    const box = canvas.getBoundingClientRect();
    // clientX/box are SCREEN px; the camera transform scales the layer. Page units per
    // screen px = 1 / (renderScale * camera.scale).
    const k = 1 / (renderScale * (ctx.board?.camera?.scale || 1));
    const px = (clientX - box.left) * k, py = (clientY - box.top) * k;
    // A small pad (2 page units) keeps thin lines clickable.
    return highlightAt(Array.isArray(item.highlights) ? item.highlights : [], api.page, px, py, 2);
  }

  function removeTextLayer() {
    textLayerAbort?.abort(); textLayerAbort = null;
    textLayer?.cancel();
    textLayer = null;
    textLayerPage = 0;
    textLayerScale = '';
    wrap.querySelector('.item-pdf-textbox')?.remove();
    wrap.querySelector('.item-pdf-nohint')?.remove();
  }

  async function buildTextLayer(page, viewport, dpr, seq) {
    // Reuse the current layer when it is already for this page and this size.
    if (textLayer && textLayerPage === api.page && textLayerScale === scaleKey(viewport)) return;
    removeTextLayer();
    // An OUTER box we own, placed over the canvas (not the wrapper: the wrapper may
    // be letterboxed with a different aspect). pdf.js's TextLayer constructor rewrites
    // its own container's inset/width/height, so it lives INSIDE this box with inset:0.
    // render() always sets pendingLayerBox before building; the fallback only guards order.
    const box = pendingLayerBox || { left: 0, top: 0, width: item.w, height: item.h };
    const outer = document.createElement('div');
    outer.className = 'item-pdf-textbox';
    Object.assign(outer.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const container = document.createElement('div');
    container.className = 'textLayer';
    // pdf.js positions spans in device pixels (viewport.scale * dpr); undo it with a
    // scale from the box's origin so spans line up with the canvas 1:1 in CSS px.
    container.style.setProperty('--total-scale-factor', String(viewport.scale));
    container.style.transform = `scale(${1 / dpr})`;
    outer.appendChild(container);
    try {
      textLayer = new pdfjsLib.TextLayer({
        textContentSource: page.streamTextContent(),
        container,
        viewport,
      });
      textLayerPage = api.page;
      textLayerScale = scaleKey(viewport);
      wrap.appendChild(outer);
      await textLayer.render();
      textLayerAbort = bindSelectionFlow(wrap, container);
    } catch (e) {
      console.error('pinboard: pdf text layer failed', e);
      removeTextLayer();
    }
    if (destroyed || seq !== renderSeq || !textLayer) return;
    // A page with no extractable text (scanned) gets a one-line hint.
    if (!container.querySelector('span')) {
      container.remove();
      const hint = document.createElement('div');
      hint.className = 'item-pdf-nohint';
      hint.textContent = 'No selectable text on this page.';
      outer.appendChild(hint);
    }
  }
  function scaleKey(vp) { return `${vp.width}x${vp.height}`; }

}

export async function pageSize(src) {
  const entry = loadDoc(src);
  try {
    const doc = await entry.promise;
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    const k = Math.min(1, 640 / vp.width, 800 / vp.height);
    return { w: Math.round(vp.width * k), h: Math.round(vp.height * k), pages: doc.numPages };
  } catch {
    return { w: 480, h: 640, pages: 0 };
  }
}

// A collapsed Range at the text position nearest to (x, y): the line whose vertical
// band is closest (ties → the one above), then the character offset within it.
function nearestTextRange(container, x, y) {
  const spans = [...container.querySelectorAll('span')].filter((sp) => sp.textContent.length);
  if (!spans.length) return null;
  const rows = new Map();
  for (const sp of spans) { const r = sp.getBoundingClientRect(); const key = Math.round(r.top / 4); if (!rows.has(key) || r.left < rows.get(key).left) rows.set(key, { left: r.left, top: r.top, bottom: r.bottom, spans: [] }); rows.get(key).spans.push(sp); }
  const lines = [...rows.values()].sort((a, b) => a.top - b.top);
  // A point belongs to the line whose band it is in, where a band extends to the MIDPOINT
  // of the gap to the neighbouring line (ties → the line above). This replaces a ±1px
  // band + nearest-distance pass, which was sensitive to sub-pixel span rects.
  let line = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const prev = lines[i - 1], next = lines[i + 1];
    const topLim = prev ? (prev.bottom + l.top) / 2 : l.top;      // above the first line: open
    const botLim = next ? (l.bottom + next.top) / 2 : l.bottom;   // below the last line: open
    if (y >= topLim && y <= botLim) { line = l; break; }
  }
  // True when the point is above every line or below every line (not merely in a gap).
  const aboveAll = y < lines[0].top, belowAll = y > lines[lines.length - 1].bottom;
  if (!line) line = aboveAll ? lines[0] : lines[lines.length - 1];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node; const nodes = [];
  while ((node = walker.nextNode())) if (line.spans.includes(node.parentElement)) nodes.push(node);
  if (!nodes.length) return null;
  const range = document.createRange();
  const first = nodes[0], last = nodes[nodes.length - 1];
  const fl = first.parentElement.getBoundingClientRect(), ll = last.parentElement.getBoundingClientRect();
  // Above the first line → the very start of the text; below the last → the very end.
  // (A point past the text vertically means "everything up to here", whatever its x.)
  if (aboveAll) { range.setStart(first, 0); range.collapse(true); return range; }
  if (belowAll) { range.setStart(last, last.length); range.collapse(true); return range; }
  if (x <= fl.left + 1) { range.setStart(first, 0); range.collapse(true); return range; }
  if (x >= ll.right - 1) { range.setStart(last, last.length); range.collapse(true); return range; }
  let best = null;
  for (const n of nodes) {
    for (let i = 0; i < n.length; i++) {
      const rr = document.createRange(); rr.setStart(n, i); rr.setEnd(n, i + 1);
      const cr = rr.getBoundingClientRect(); if (!cr.width && !cr.height) continue;
      const cx = cr.left + cr.width / 2, d = Math.abs(cx - x);
      if (!best || d < best.d) best = { d, node: n, offset: i, cx };
    }
  }
  if (!best) { range.setStart(first, 0); range.collapse(true); return range; }
  range.setStart(best.node, x > best.cx ? best.offset + 1 : best.offset); range.collapse(true);
  return range;
}

// Selection for the text layer. pdf.js's spans are absolutely positioned islands with
// gaps between lines (11px spans on a 14px pitch); the browser's own drag hit-testing
// fails in those gaps, and its anchor/focus orientation is unpredictable once an
// invisible sentinel is in the flow. So we OWN the drag: pointerdown fixes the anchor
// (exactly, when the press is on a span; otherwise the nearest text position), every
// pointermove sets the focus the same way, and the range is written explicitly with
// the anchor kept as the selection's anchor. Returns an AbortController.
function bindSelectionFlow(wrap, container) {
  const ac = new AbortController();
  const opts = { signal: ac.signal };
  let active = null; // { anchor: Range, pointerId }
  // A press that lands on a span: let the browser place the caret exactly, then adopt it.
  const anchorAt = (e) => {
    const sel = document.getSelection();
    if (e.target.closest?.('.textLayer span') && sel.rangeCount && !sel.getRangeAt(0).collapsed) return null;
    if (e.target.closest?.('.textLayer span') && sel.rangeCount && sel.isCollapsed) return sel.getRangeAt(0).cloneRange();
    return nearestTextRange(container, e.clientX, e.clientY);
  };
  wrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = container.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    // Pressing with an existing selection inside this layer keeps it as the anchor
    // (shift-click / re-grab), otherwise start fresh.
    const a = anchorAt(e);
    if (!a) return;
    active = { anchor: a, pointerId: e.pointerId };
    const sel = document.getSelection();
    sel.removeAllRanges(); sel.addRange(a.cloneRange());
    // Stop the browser's OWN drag-selection dead: while `.owned` is set the layer's
    // text is user-select:none to the native machinery, so nothing else writes the
    // selection and our explicit range survives every pointermove.
    container.classList.add('owned');
    e.preventDefault();
  }, opts);
  document.addEventListener('pointermove', (e) => {
    if (!active || e.pointerId !== active.pointerId) return;
    const f = nearestTextRange(container, e.clientX, e.clientY);
    if (!f) return;
    const sel = document.getSelection();
    // Order the two positions so the range is always start <= end in document order.
    const a = active.anchor;
    const aFirst = a.compareBoundaryPoints(Range.START_TO_START, f) <= 0;
    const range = document.createRange();
    if (aFirst) { range.setStart(a.startContainer, a.startOffset); range.setEnd(f.startContainer, f.startOffset); }
    else { range.setStart(f.startContainer, f.startOffset); range.setEnd(a.startContainer, a.startOffset); }
    sel.removeAllRanges(); sel.addRange(range);
    // Keep the PRESS end as the anchor so shift/extend behaves as the user expects.
    if (!aFirst) sel.extend(a.startContainer, a.startOffset);
    else if (sel.focusNode !== f.startContainer || sel.focusOffset !== f.startOffset) sel.extend(f.startContainer, f.startOffset);
  }, opts);
  const end = (e) => { if (active && e.pointerId === active.pointerId) { active = null; container.classList.remove('owned'); } };
  document.addEventListener('pointerup', end, opts);
  document.addEventListener('pointercancel', end, opts);
  window.addEventListener('blur', () => { active = null; container.classList.remove('owned'); }, opts);
  return ac;
}
