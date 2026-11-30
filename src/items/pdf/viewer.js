// Bridge between a PDF item's iframe (the pdf.js viewer) and pinboard's model.
//
// The viewer does everything — including highlighting — but it does not SAVE highlights
// anywhere; that is pinboard's job. This module is the only glue:
//
//   load    → replay item.highlights into the viewer's annotation-editor layers
//   change  → serialise the viewer's editors back into item.highlights (board.json)
//   page    → keep item.page in step with the viewer's current page
//
// Every pdf.js API used here is read from the viewer's own source (v6.5.438):
//   - `webviewerloaded` is dispatched at the PARENT document before PDFViewerApplication.run(),
//     explicitly "to support cases where the viewer is embedded in a dynamically created
//     <iframe>" (web/viewer.js webViewerLoad). Options are set on that event.
//   - AnnotationEditorLayer.deserialize(data) + addOrRebuild(editor) is how the viewer itself
//     re-creates stored editors (src/display/editor/annotation_editor_layer.js).
//   - HighlightEditor.serialize() yields { annotationType, color ([r,g,b] 0..255 ints), opacity, thickness,
//     quadPoints, rect, outlines, id, deleted } in page space — a complete, restorable shape.
//   - "editorsrendered" (a page's layer is ready) and "editingstateschanged" (the editor
//     undo stack moved, i.e. something was added/removed/edited) on the viewer's eventBus.

const HIGHLIGHT_TYPE = 9; // AnnotationEditorType.HIGHLIGHT — editor.mode on a HighlightEditor instance
const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 10)}`;

export function connectViewer(frame, item, ctx) {
  const board = ctx.board;
  const listeners = [];
  let destroyed = false;
  let app = null; // the viewer's PDFViewerApplication, once running
  let replaying = false; // true while we are writing stored highlights INTO the viewer

  // Two kinds of listener: DOM events (addEventListener) and the viewer's EventBus, which
  // has on()/off() (src/shared/event_utils.js) — not addEventListener.
  const onDom = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); listeners.push(() => target.removeEventListener(type, fn, opts)); };
  const onBus = (bus, type, fn) => { bus.on(type, fn); listeners.push(() => bus.off(type, fn)); };

  // 1) Options, before the viewer initialises. The viewer dispatches this on the parent.
  const onLoaded = (e) => {
    if (e.detail?.source !== frame.contentWindow) return; // another viewer's iframe
    const win = frame.contentWindow;
    const opts = win.PDFViewerApplicationOptions;
    if (!opts) return;
    // The "select text → floating Highlight button" flow is a shipped-off preference
    // ("experiments before enabling in Firefox release", app_options.js). Turn it on.
    opts.set('enableHighlightFloatingButton', true);
    // No sidebar / secondary toolbar: the item is a page with page controls and zoom.
    opts.set('sidebarViewOnLoad', 0);
  };
  onDom(document, 'webviewerloaded', onLoaded);

  // The viewer's editor UI manager — the same handle app.js itself uses
  // (pdfViewer._layerProperties.annotationEditorUIManager). getEditors(pageIndex) is a
  // generator over that page's editors.
  const uiManager = () => app?.pdfViewer?._layerProperties?.annotationEditorUIManager ?? null;
  // An editor's kind is `editor.mode` (AnnotationEditor.mode → the class's _editorType,
  // src/display/editor/editor.js). There is no `annotationType` on the instance.
  const editorsOn = function* (pageIndex) {
    const um = uiManager();
    if (!um) return;
    for (const ed of um.getEditors(pageIndex)) {
      if (ed.mode === HIGHLIGHT_TYPE) yield ed;
    }
  };

  // JSON-safe copy of a serialised highlight. serialize() returns quadPoints as a
  // Float32Array and outlines as an array of flat point arrays; both become plain arrays.
  const toJson = (data, pageIndex, id) => ({
    id,
    annotationType: HIGHLIGHT_TYPE,
    pageIndex,
    rect: Array.from(data.rect ?? []),
    rotation: data.rotation ?? 0,
    // serialize() emits [r,g,b] as 0..255 integers and deserialize() takes exactly that
    // (Util.makeHexColor indexes a hex table by integer). Store it as-is — never rescale.
    color: Array.from(data.color ?? [255, 255, 0]).map((c) => Math.round(c)),
    opacity: data.opacity ?? 1,
    thickness: data.thickness ?? 0,
    quadPoints: Array.from(data.quadPoints ?? []),
    outlines: (data.outlines ?? []).map((o) => Array.from(o)),
    deleted: data.deleted === true,
  });

  const serialise = () => {
    if (!app) return null;
    const out = [];
    const pages = app.pdfViewer.pagesCount;
    for (let i = 0; i < pages; i++) {
      for (const editor of editorsOn(i)) {
        const data = editor.serialize();
        if (!data) continue;
        // Keep the pinboard id stable across saves so a replay can replace the right editor.
        editor.pinboardId ||= uid('hl');
        out.push(toJson(data, i, editor.pinboardId));
      }
    }
    return out;
  };

  // 2) Wait for the viewer, then replay stored highlights and start listening.
  // A page's annotation-editor layer is created lazily during that page's render
  // (pdf_page_view.js → AnnotationEditorLayerBuilder), so it may not exist yet when the
  // document is ready. Each page with stored highlights is retried until its layer is
  // there — robust to every ordering, and cheap (a handful of 50ms ticks).
  // pageView.annotationEditorLayer is the BUILDER (AnnotationEditorLayerBuilder); the
  // AnnotationEditorLayer with deserialize()/addOrRebuild()/remove() is its .annotationEditorLayer.
  const layerFor = (pageIndex) => app?.pdfViewer?.getPageView(pageIndex)?.annotationEditorLayer?.annotationEditorLayer ?? null;

  const replayPage = async (pageIndex) => {
    if (!app || replaying) return;
    const stored = (item.highlights ?? []).filter((h) => h.pageIndex === pageIndex && !h.deleted);
    if (!stored.length) return;
    const layer = layerFor(pageIndex);
    if (!layer?.div) { // layer not rendered yet: try again shortly
      if (!destroyed) setTimeout(() => replayPage(pageIndex), 100);
      return;
    }
    replaying = true;
    try {
      // Replace what we previously replayed so a replay is idempotent; the viewer's own
      // (new, unsaved) editors are left alone — they are the source of truth.
      for (const ed of editorsOn(pageIndex)) {
        if (ed.pinboardId) layer.remove(ed);
      }
      for (const h of stored) {
        // deserialize() reads exactly the serialised shape (HighlightEditor.deserialize):
        // annotationType, color ([r,g,b] 0..255 integers), opacity, thickness, quadPoints, rect, rotation, outlines, id.
        const ed = await layer.deserialize({
          annotationType: HIGHLIGHT_TYPE, color: h.color, opacity: h.opacity, thickness: h.thickness,
          quadPoints: Float32Array.from(h.quadPoints), rect: h.rect, rotation: h.rotation ?? 0,
          outlines: h.outlines, id: h.id, deleted: false,
        });
        if (!ed) continue;
        ed.pinboardId = h.id;
        layer.addOrRebuild(ed);
      }
    } catch (e) {
      console.error('pinboard: pdf highlight replay failed', e);
    } finally {
      replaying = false;
    }
  };

  const ready = setInterval(() => {
    if (destroyed) return clearInterval(ready);
    const win = frame.contentWindow;
    const a = win?.PDFViewerApplication;
    if (!a?.pdfViewer?.pagesCount || !a.eventBus) return;
    app = a;
    clearInterval(ready);
    onBus(a.eventBus, 'editingstateschanged', persist);
    onBus(a.eventBus, 'pagechanging', (ev) => { item.page = ev.pageNumber; });
    // Re-check every page that holds a stored highlight; each retries until its layer exists.
    const pages = new Set((item.highlights ?? []).filter((h) => !h.deleted).map((h) => h.pageIndex));
    for (const p of pages) replayPage(p);
  }, 50);

  // 3) Persist: serialise every editor into the item, then tell the store (which saves).
  // Debounced: a drag-thickness change fires many times.
  let timer = 0;
  const persist = () => {
    if (replaying || !app) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (destroyed) return;
      const next = serialise();
      if (!next) return;
      const prev = item.highlights ?? [];
      if (JSON.stringify(prev) === JSON.stringify(next)) return;
      item.highlights = next;
      board?.store?.emit('change', { label: 'highlight' });
    }, 150);
  };

  return {
    get numPages() { return app?.pdfViewer?.pagesCount ?? 0; },
    // Jump to a page (1-based). Before the viewer is running, only the model moves; the
    // iframe's #page= fragment carries it on first load.
    setPage(page) {
      if (!app) { item.page = page; return; }
      app.pdfViewer.currentPageNumber = page;
    },
    destroy() {
      destroyed = true;
      clearInterval(ready); clearTimeout(timer);
      for (const off of listeners) off();
      app = null;
    },
  };
}
