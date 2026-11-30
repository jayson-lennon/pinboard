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
  };

  function clampPage(p) { return Math.min(numPages, Math.max(1, Math.floor(Number(p) || 1))); }

  let textLayer = null;
  let textLayerPage = 0;
  let textLayerScale = '';
  let renderSeq = 0;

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
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
    syncControls();
    renderTask = page.render({ canvasContext: canvas.getContext('2d'), canvas, viewport });
    try { await renderTask.promise; } catch { /* cancelled */ }
    if (destroyed || seq !== renderSeq) return;
    if (api.interact) await buildTextLayer(page, viewport, dpr, seq);
    else removeTextLayer();
  }

  function removeTextLayer() {
    textLayer?.cancel();
    textLayer = null;
    textLayerPage = 0;
    textLayerScale = '';
    wrap.querySelector('.textLayer')?.remove();
    wrap.querySelector('.item-pdf-nohint')?.remove();
  }

  async function buildTextLayer(page, viewport, dpr, seq) {
    // Reuse the current layer when it is already for this page and this size.
    if (textLayer && textLayerPage === api.page && textLayerScale === scaleKey(viewport)) return;
    removeTextLayer();
    const container = document.createElement('div');
    container.className = 'textLayer';
    // pdf.js positions spans in device pixels (viewport.scale * dpr) and sizes the
    // container from --total-scale-factor; set it to the SAME scale the canvas used.
    container.style.setProperty('--total-scale-factor', String(viewport.scale));
    container.style.transform = `scale(${1 / dpr})`;
    try {
      textLayer = new pdfjsLib.TextLayer({
        textContentSource: page.streamTextContent(),
        container,
        viewport,
      });
      textLayerPage = api.page;
      textLayerScale = scaleKey(viewport);
      wrap.appendChild(container);
      await textLayer.render();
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
      wrap.appendChild(hint);
    }
  }
  function scaleKey(vp) { return `${vp.width}x${vp.height}`; }
}

// Initial size from a PDF's first page, before the item is created.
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
