// PDF item: the official pdf.js viewer (vendor/pdfjs → build/pdfjs) embedded as-is in a
// same-origin iframe. Everything is pdf.js's own: rendering, text selection, the n / N
// controls, wheel paging, find (Ctrl+F), zoom, and — crucially — highlighting, which the
// viewer does natively. pinboard adds only two things: it tells the viewer which file to
// open, and it persists the viewer's highlights into board.json (see pdfview.js).
//
// Why wholesale rather than hand-built on the pdf.js core: the viewer's selection,
// paging and highlight tools are battle-tested; re-implementing them on the core library
// cost several rounds and never matched (DIVERGENCES D-19). The HTML item already frames
// a document this way; a PDF is the same shape with a different `src`.
import { mediaUrl, placeholder } from './common.js';
import { connectViewer } from './pdfview.js';

// The host's only direct pdf.js use is page sizing on import. It loads the viewer's OWN
// library (build/pdfjs/build/pdf.mjs) so library and worker are the same build — bundling
// the npm pdfjs-dist as well produced a 5.x host talking to a 6.x worker ("Unknown action
// from worker: test"). Dynamic import from build/: pdf.js is not part of bundle.js.
const VIEWER_LIB = new URL('./pdfjs/build/pdf.mjs', document.baseURI).href;
const WORKER_SRC = new URL('./pdfjs/build/pdf.worker.mjs', document.baseURI).href;
let libPromise = null;
function lib() {
  if (!libPromise) {
    libPromise = import(VIEWER_LIB).then((m) => { m.GlobalWorkerOptions.workerSrc = WORKER_SRC; return m; });
  }
  return libPromise;
}

const docCache = new Map(); // src -> { promise }
async function loadDoc(src) {
  let entry = docCache.get(src);
  if (!entry) {
    const promise = lib().then((m) => m.getDocument({ url: mediaUrl(src) }).promise);
    entry = { promise };
    docCache.set(src, entry);
    promise.catch(() => docCache.delete(src));
  }
  return entry;
}

// Page size in PDF points, for sizing a newly imported item. The viewer fits the page to
// its container, so the item's aspect should be the page's.
export async function pageSize(src) {
  const doc = await (await loadDoc(src)).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  return { w: vp.width, h: vp.height, pages: doc.numPages };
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
  // highlights. Scripts are required for the viewer itself. pinboard only opens files the
  // user placed in media/ (see DIVERGENCES.md, the HTML item's accepted trade-off).
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('tabindex', '-1');
  frame.setAttribute('title', 'PDF');

  const bridge = connectViewer(frame, item, ctx);

  return {
    el: frame,
    kind: 'pdf',
    setInteract(on) { frame.tabIndex = on ? 0 : -1; },
    get numPages() { return bridge.numPages; },
    // Jump to a page (1-based, clamped by the viewer). Called by board.pdfGoTo.
    setPage(page) { bridge.setPage(page); },
    destroy() { bridge.destroy(); frame.removeAttribute('src'); frame.src = 'about:blank'; },
  };
}
