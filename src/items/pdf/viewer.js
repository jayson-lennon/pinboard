// Bridge between a PDF item's iframe (the pdf.js viewer) and pinboard's model.
//
// The viewer does everything — including highlighting — but it neither SAVES highlights nor
// knows the board's theme. Those are pinboard's jobs. This module is the only glue:
//
//   load    → replay item.highlights into the viewer's annotation-editor layers
//   change  → serialise the viewer's editors back into item.highlights (board.json)
//   page    → keep item.page in step with the viewer's current page
//   theme   → hand the board's mode to the viewer so the fork paints the page dark or light
//
// Every pdf.js API used here is read from the vendored viewer's own source (the Zotero fork;
// see vendor/pdfjs/VERSION):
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
const FINISHED = 3; // RenderingStates.FINISHED (pdf_page_view.js → renderable_view.js: INITIAL 0, RUNNING 1, PAUSED 2, FINISHED 3). Not exported from the built library, so pinned here.
const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 10)}`;

// The one palette a PDF page is ever painted with in dark mode. These are Zotero's reader
// "Dark" theme colours, verbatim — the fork's Blender (src/display/blender/blender.js) tunes
// its contrast and colour-brightening constants against exactly this pair. Only ever take
// PDF dark-mode colours from Zotero (zotero/reader src/common/defines.js DEFAULT_THEMES, or
// the commented block in the fork's src/display/canvas.js); never re-tune them here.
export const ZOTERO_DARK = Object.freeze({ background: '#2E3440', foreground: '#D8DEE9' });

// Resolved board mode → what the viewer gets. `mode` is the board's themeMode ('light' |
// 'dark'; the board has already resolved 'system'). cssTheme is pdf.js's viewerCssTheme
// option (0 auto / 1 light / 2 dark), which themes the viewer's chrome. theme null means
// "no Blender" — stock pdf.js pixels, which is what a light board gets.
export function themeFor(mode) {
  return mode === 'dark'
    ? { cssTheme: 2, theme: ZOTERO_DARK }
    : { cssTheme: 1, theme: null };
}

// The page keys: Ctrl+PageDown is the next page, Ctrl+PageUp the previous. Returns the page
// delta, or 0 for any other keypress. Pure over the event's key and modifier fields, so the
// unit tier can drive it.
export function pageKeyDelta(e) {
  if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return 0;
  if (e.key === 'PageDown') return 1;
  if (e.key === 'PageUp') return -1;
  return 0;
}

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

  // ---------- theme ----------
  // The mode at mount, and the board keeps it current through setMode below. The mount
  // resolves it (modeAtMount) from the item's own colour choice over the board's mode, so a
  // PDF that forces a mode is painted that way from its very first frame — there is no
  // later "apply the item" step that would show as a flash of the board's colour first. The
  // fallback is the board's mode for a bare mount in a test; the board's own default is
  // 'dark', so an unmounted board renders dark too.
  let current = themeFor(ctx.modeAtMount?.() ?? ctx.board?.themeMode);

  // Push `current` into the running viewer. Three things, in the order the viewer needs them:
  //   1. window.theme — the fork's Blender reads it at the start of EVERY page paint, so the
  //      next paint of any page is already in the new mode.
  //   2. color-scheme on the frame's root — the viewer's chrome is light-dark() CSS keyed off
  //      this property. viewerCssTheme (set in onLoaded) only covers the first frame, because
  //      pdf.js reads that option once at initialise(); a live toggle needs this write.
  //   3. reset + update — a page already painted keeps its canvas until reset, so drop every
  //      cached page and let the viewer re-paint the visible ones (Zotero's own sequence).
  // Steps 1 and 2 are synchronous and safe at any moment. Step 3 must not race pdf.js: a
  // reset() that lands while a page is mid-render, or while its link-injection step is still
  // pending after a render, leaves an annotation layer pdf.js then trips over
  // ("`render` method must be called before `injectLinkAnnotations`"). pdf.js gives no
  // "this page is completely done" promise — `onePageRendered` resolves from inside draw(),
  // before the text layer, link injection and editor layer that follow it in the same chain.
  // So the repaint is COALESCED into one pass that, per page, waits (microtask yields, never
  // a clock) until the LAST link of that chain is attached — the annotation-editor layer,
  // the same "rendered" fact pinboard's own e2e harness waits on — and only then resets.
  // Every theme change in between collapses into the one pass. Pages still on their first
  // paint need no reset at all — they read window.theme when they get there.
  const pageSettled = (pv) => !!pv.canvas && !!pv.annotationEditorLayer?.div && pv.renderingState === FINISHED;
  // Bounded: a page whose render stalls (an error, or one the viewer chose not to paint) must
  // not spin the microtask queue forever. After this many yields it is left alone — it still
  // reads window.theme on its next natural paint.
  const SETTLE_YIELDS = 2000;
  const untilSettled = async (pv) => {
    for (let i = 0; i < SETTLE_YIELDS && !destroyed && !pageSettled(pv); i++) await null;
  };
  let repaintQueued = false;
  let repaintRunning = false;
  const queueRepaint = () => {
    if (repaintRunning) { repaintQueued = true; return; } // folded into the running pass's finally
    repaintQueued = true;
    queueMicrotask(async () => {
      repaintQueued = false;
      repaintRunning = true;
      try {
        if (app && !destroyed) {
          const pages = [...app.pdfViewer.getCachedPageViews?.() ?? []].filter((pv) => pv.canvas);
          // Wait for every cached page's render chain to finish before resetting any of them,
          // then reset only the ones that did.
          await Promise.all(pages.map(untilSettled));
          if (destroyed) return;
          for (const pv of pages) if (pageSettled(pv)) pv.reset();
          app.pdfViewer.update();
        }
      } catch (e) {
        console.error('pinboard: pdf theme repaint failed', e);
      } finally {
        repaintRunning = false;
        // A change that arrived mid-pass re-queues; `current` already holds the newest mode.
        if (repaintQueued && !destroyed) queueRepaint();
      }
    });
  };
  const applyTheme = () => {
    const win = frame.contentWindow;
    if (!win) return; // frame not loaded yet; onLoaded and the ready poll apply it later
    win.theme = current.theme;
    win.document.documentElement.style.setProperty('color-scheme', current.cssTheme === 2 ? 'dark' : 'light');
    if (!app) return;
    queueRepaint();
  };
  const setMode = (mode) => {
    current = themeFor(mode);
    applyTheme();
  };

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
    // The viewer's chrome in the board's mode from its very first frame. pdf.js reads this
    // once, here at initialise(); applyTheme covers later changes.
    opts.set('viewerCssTheme', current.cssTheme);
    // And the page's palette BEFORE any paint. This is the one moment guaranteed to precede
    // every page paint: `webviewerloaded` fires before PDFViewerApplication.run(), which is
    // what fetches the document and starts painting page 1. The Blender reads window.theme
    // at the start of each paint, so a theme set only after the document is ready (the ready
    // poll below) would find page 1 already painted light — the first-rendered page on a
    // dark board came out light until a later theme switch reset it. Setting it here means
    // the very first paint is already in the board's mode; the ready poll's applyTheme then
    // only has the chrome write and (for a page already done) nothing to redo.
    win.theme = current.theme;
    win.document.documentElement.style.setProperty('color-scheme', current.cssTheme === 2 ? 'dark' : 'light');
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
    // The theme was already written in onLoaded, before the first paint, on this same window
    // (webviewerloaded fires on the real, loaded frame — not the pre-navigation one). Nothing
    // to re-apply here; doing so would reset and re-paint an already-correct page 1 for
    // nothing. A mode change after this point goes through setMode → applyTheme.
    onBus(a.eventBus, 'editingstateschanged', persist);
    onBus(a.eventBus, 'pagechanging', (ev) => { item.page = ev.pageNumber; });
    // The page keys are the item's own, and they land INSIDE the frame: an interacted PDF
    // owns the keyboard and the board focuses the frame, so pdf.js's document is where the
    // keydown fires. pdf.js does not bind Ctrl+PageUp/Down itself; route them through the
    // board's goToPage so the model moves first, with one history entry, exactly as the
    // item control bar's page control does.
    onDom(win.document, 'keydown', (e) => {
      const delta = pageKeyDelta(e);
      if (!delta) return;
      e.preventDefault();
      board?.goToPage(item, (item.page ?? 1) + delta);
    });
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
    // The board calls this on every theme change with the resolved mode ('light' | 'dark').
    setMode,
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
