// PDF item: one page of a PDF rendered with pdf.js, pinned to item.page (1-based).
// The worker must be a separate file (build/pdf.worker.min.mjs) — bundling it fails.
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
  const pageLabel = document.createElement('span');
  pageLabel.className = 'item-pdf-page';
  wrap.appendChild(pageLabel);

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
    destroy() {
      destroyed = true;
      renderTask?.cancel();
      entry.refs -= 1;
      if (entry.refs <= 0) { docCache.delete(item.src); doc?.destroy(); }
    },
  };

  function clampPage(p) { return Math.min(numPages, Math.max(1, Math.floor(Number(p) || 1))); }

  async function render() {
    if (destroyed) return;
    renderTask?.cancel();
    const page = await doc.getPage(api.page);
    if (destroyed) return;
    const viewport0 = page.getViewport({ scale: 1 });
    // Fit the page into the item box (CSS pixels), times devicePixelRatio for crispness.
    const dpr = Math.min(2, ctx.devicePixelRatio || window.devicePixelRatio || 1);
    const boxW = item.w, boxH = item.h;
    const scale = Math.min(boxW / viewport0.width, boxH / viewport0.height);
    const viewport = page.getViewport({ scale: scale * dpr });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
    pageLabel.textContent = numPages > 1 ? `${api.page} / ${numPages}` : '';
    renderTask = page.render({ canvasContext: canvas.getContext('2d'), canvas, viewport });
    try { await renderTask.promise; } catch { /* cancelled */ }
  }

  api.resize = () => render();
  await render();
  return api;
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
