// Page size of a PDF, in PDF points — the one thing import/ needs from pdf.js itself.
// Loads the viewer's OWN library so library and worker are the same build. The URLs are
// handed in by the caller (pdf/index.js resolves them lazily) so this module never reads
// `document` and stays importable in Node.
let libPromise = null;
function lib(viewerUrl, workerUrl) {
  if (!libPromise) {
    libPromise = import(viewerUrl).then((m) => { m.GlobalWorkerOptions.workerSrc = workerUrl; return m; });
  }
  return libPromise;
}

const docCache = new Map(); // src -> { promise }
async function loadDoc(src, viewerUrl, workerUrl) {
  let entry = docCache.get(src);
  if (!entry) {
    const promise = lib(viewerUrl, workerUrl).then((m) => m.getDocument({ url: src }).promise);
    entry = { promise };
    docCache.set(src, entry);
    promise.catch(() => docCache.delete(src));
  }
  return entry;
}

// Resolves { w, h, pages } for page 1 of the PDF at `src` (a URL).
export async function pageSize(src, viewerUrl, workerUrl = viewerUrl.replace(/pdf\.mjs$/, 'pdf.worker.mjs')) {
  const doc = await (await loadDoc(src, viewerUrl, workerUrl)).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  return { w: vp.width, h: vp.height, pages: doc.numPages };
}
