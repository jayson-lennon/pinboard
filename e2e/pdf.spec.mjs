// The pdf.js viewer inside an item, driven end to end: drop, interact, select text with the
// viewer's own tools, highlight, and the model following along. These exercise the real
// viewer (vendor/pdfjs), which no unit test can.
//
// Every test arranges its own PDF from scratch. Nothing is shared between tests.
import { test, expect } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const PDF = { name: 'three-pages-text.pdf', mimeType: 'application/pdf', buffer: readFileSync(new URL('../test/fixtures/three-pages-text.pdf', import.meta.url)) };

// Drop a PDF at (120, 60) and wait until the viewer has rendered page 1 fully: canvas,
// text layer, and annotation-editor layer. Resolves the item's id.
async function dropPdf(page, pinboard) {
  const { dropFiles } = await import('./fixture.mjs');
  await dropFiles(page, [PDF], { x: 120, y: 60 });
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 15000 });
  await page.waitForFunction(() => {
    const f = document.querySelector('iframe.item-pdf-frame');
    const a = f?.contentWindow?.PDFViewerApplication;
    const p0 = a?.pdfViewer?.getPageView(0);
    return a?.pdfViewer?.pagesCount > 0 && !!p0?.canvas && !!p0?.textLayer?.div && !!p0?.annotationEditorLayer?.div;
  }, null, { timeout: 20000 });
  await page.waitForTimeout(400);
  return page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf')?.id);
}

// The viewer frame of the nth PDF item on the board (default: the first).
const viewerFrame = (page, n = 0) => page.frames().filter((f) => f.url().includes('viewer.html'))[n];

// Enter INTERACT on the first PDF item by double-clicking its upper area.
async function interactFirst(page) {
  const b = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  await page.mouse.dblclick(b.x + b.width * 0.5, b.y + b.height * 0.3);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
}

// Leave INTERACT and clear the selection by clicking empty board.
async function backToBoard(page) {
  await page.keyboard.press('Escape');
  await page.mouse.click(40, 700);
  await page.waitForTimeout(150);
}

// Select the first sentence of page 1 by dragging across its first text span, then click
// the viewer's floating Highlight button. Waits for the editor to appear.
async function highlightFirstSentence(page) {
  const f = viewerFrame(page);
  const sb = await f.evaluate(() => { const s = document.querySelector('.page[data-page-number="1"] .textLayer span'); const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const fb = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  const x0 = fb.x + sb.x, y0 = fb.y + sb.y;
  await page.mouse.move(x0 + 2, y0 + sb.h / 2);
  await page.mouse.down();
  await page.mouse.move(x0 + sb.w - 2, y0 + sb.h / 2, { steps: 15 });
  await page.mouse.up();
  const btn = f.locator('.editToolbar button.highlightButton');
  await btn.waitFor({ state: 'visible', timeout: 4000 });
  await btn.click();
  await page.waitForTimeout(800);
}

// Every highlight editor in EVERY PDF frame: page, hex colour, rendered fill.
const allHighlights = (page) => page.evaluate(() => [...document.querySelectorAll('iframe.item-pdf-frame')].flatMap((f) => {
  const w = f.contentWindow; const a = w.PDFViewerApplication; const um = a.pdfViewer._layerProperties.annotationEditorUIManager;
  const out = [];
  for (let i = 0; i < a.pdfViewer.pagesCount; i++) for (const e of um.getEditors(i)) {
    const shape = e.div?.querySelector('path, rect, polygon');
    out.push({ page: i, color: String(e.color ?? ''), rendered: shape ? (shape.getAttribute('fill') || w.getComputedStyle(shape).fill) : null });
  }
  return out;
}));

// ---------- mounting ----------

test('a dropped PDF mounts the pdf.js viewer with all its pages rendered', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When a 3-page PDF is dropped
  await dropPdf(page, pinboard);
  // Then the viewer reports 3 pages and page 1 has a text layer
  const state = await viewerFrame(page).evaluate(() => ({ pages: window.PDFViewerApplication.pdfViewer.pagesCount, textSpans: document.querySelectorAll('.page[data-page-number="1"] .textLayer span').length }));
  expect(state.pages).toBe(3);
  expect(state.textSpans).toBeGreaterThan(0);
});

test('in BOARD mode the shield sits above the viewer so the board can pan over it', async ({ page, pinboard }) => {
  // Given a PDF item in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  // When the element at the viewer's centre is asked for
  const hit = await page.evaluate(() => { const r = document.querySelector('iframe.item-pdf-frame').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.className?.toString(); });
  // Then it is the shield, not the viewer
  expect(hit).toContain('shield');
});

test('double-clicking a PDF enters INTERACT and makes the viewer focusable', async ({ page, pinboard }) => {
  // Given a PDF item in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  // When it is double-clicked
  await interactFirst(page);
  // Then the document is in interact mode and the iframe is focusable
  expect(await page.evaluate(() => document.documentElement.dataset.interact)).toBe('1');
  expect(await page.evaluate(() => document.querySelector('iframe.item-pdf-frame').tabIndex)).toBe(0);
});

test('dragging across the first sentence in the viewer selects exactly that sentence', async ({ page, pinboard }) => {
  // Given a PDF item in INTERACT
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  // When the first text span is dragged across
  const f = viewerFrame(page);
  const sb = await f.evaluate(() => { const s = document.querySelector('.page[data-page-number="1"] .textLayer span'); const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, text: s.textContent }; });
  const fb = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  const x0 = fb.x + sb.x, y0 = fb.y + sb.y;
  await page.mouse.move(x0 + 2, y0 + sb.h / 2);
  await page.mouse.down();
  await page.mouse.move(x0 + sb.w - 2, y0 + sb.h / 2, { steps: 15 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  // Then the selection is that sentence (the drag stops 2px inside, so a final period may drop)
  const selected = await f.evaluate(() => window.getSelection().toString());
  expect(selected.replace(/[.!?]$/, '')).toBe(sb.text.replace(/[.!?]$/, ''));
});

test('clicking Highlight on a selection creates a highlight annotation in the viewer', async ({ page, pinboard }) => {
  // Given a PDF item with its first sentence selected
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  // When the viewer's Highlight button is clicked
  await highlightFirstSentence(page);
  // Then there is one highlight editor on page 1 with quad points
  const editors = await viewerFrame(page).evaluate(() => { const a = window.PDFViewerApplication; const um = a.pdfViewer._layerProperties.annotationEditorUIManager; const out = []; for (let i = 0; i < a.pdfViewer.pagesCount; i++) for (const e of um.getEditors(i)) out.push({ page: i, type: e.mode, quads: e.serialize()?.quadPoints?.length ?? 0 }); return out; });
  expect(editors.some((e) => e.type === 9 && e.quads > 0)).toBe(true);
});

test('a highlight made in the viewer is serialised into the model with page-space quadPoints', async ({ page, pinboard }) => {
  // Given a PDF item with one highlight
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  await page.waitForTimeout(600);
  // When the model is read
  const hl = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').highlights);
  // Then it holds one highlight whose quadPoints are a multiple of 8, with a numeric pageIndex
  expect(hl.length).toBeGreaterThan(0);
  expect(hl[0].quadPoints.length % 8).toBe(0);
  expect(typeof hl[0].pageIndex).toBe('number');
});

test('a highlight made in the viewer is saved to board.json', async ({ page, pinboard }) => {
  // Given a PDF item with one highlight
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  // When the debounced save fires
  await page.waitForTimeout(1500);
  // Then board.json on disk holds the highlight
  const saved = pinboard.savedBoard();
  const item = saved.tabs[0].items.find((i) => i.type === 'pdf');
  expect(item.highlights.length).toBeGreaterThan(0);
});

test('the stored highlight colour is 0..255 integers, as the viewer emits it', async ({ page, pinboard }) => {
  // Given a PDF item with one highlight
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  await page.waitForTimeout(600);
  // When the stored colour is read
  const color = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').highlights[0].color);
  // Then every component is an integer in 0..255
  expect(color.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)).toBe(true);
});

test('duplicating the item copies the highlight at the same colour, rendered and in the model', async ({ page, pinboard }) => {
  // Given a PDF item with one highlight, in BOARD mode with the item selected
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  await page.waitForTimeout(600);
  const before = await allHighlights(page);
  const hexBefore = before[0].color.toLowerCase();
  await backToBoard(page);
  const fb = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  await page.mouse.click(fb.x + 4, fb.y + 4);
  await page.waitForTimeout(150);
  // When the item is duplicated with Ctrl+D
  await page.keyboard.press('Control+d');
  await page.waitForTimeout(2500);
  await page.waitForFunction(() => document.querySelectorAll('iframe.item-pdf-frame').length === 2, null, { timeout: 10000 });
  // Then there are twice the editors and every one renders the original colour
  const after = await allHighlights(page);
  expect(after.length).toBe(before.length * 2);
  expect(after.every((h) => h.color.toLowerCase() === hexBefore)).toBe(true);
});

test('a duplicated highlight gets a fresh id so undoing the copy never touches the original', async ({ page, pinboard }) => {
  // Given a PDF item with one highlight
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  await page.waitForTimeout(600);
  const idBefore = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').highlights[0].id);
  await backToBoard(page);
  const fb = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  await page.mouse.click(fb.x + 4, fb.y + 4);
  await page.waitForTimeout(150);
  // When the item is duplicated
  await page.keyboard.press('Control+d');
  await page.waitForTimeout(600);
  // Then there are two highlights with two different ids: the original keeps its id, the copy has a new one
  const ids = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.flatMap((i) => (i.highlights ?? []).map((h) => h.id)));
  expect(ids.length).toBe(2);
  expect(new Set(ids).size).toBe(2);
  expect(ids).toContain(idBefore);
});

test('duplicating the tab copies the highlight at the same colour', async ({ page, pinboard }) => {
  // Given a tab with a highlighted PDF, in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  await page.waitForTimeout(600);
  const hexBefore = (await allHighlights(page))[0].color.toLowerCase();
  await backToBoard(page);
  // When the tab is duplicated with Ctrl+Shift+D
  await page.keyboard.press('Control+Shift+d');
  await page.waitForTimeout(2500);
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 });
  // Then there are two tabs and the copied tab's highlight renders the same colour
  const tabs = await page.evaluate(() => document.getElementById('app').__pinboard.store.board.tabs.length);
  expect(tabs).toBe(2);
  const after = await allHighlights(page);
  expect(after.length).toBeGreaterThanOrEqual(1);
  expect(after.every((h) => h.color.toLowerCase() === hexBefore)).toBe(true);
});

test('a highlight comes back in the viewer after a reload', async ({ page, pinboard }) => {
  // Given a saved board with a highlighted PDF
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  await page.waitForTimeout(1500);
  // When the page is reloaded
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 });
  await page.waitForFunction(() => { const f = document.querySelector('iframe.item-pdf-frame'); const a = f?.contentWindow?.PDFViewerApplication; const p0 = a?.pdfViewer?.getPageView(0); return a?.pdfViewer?.pagesCount > 0 && !!p0?.annotationEditorLayer?.div; }, null, { timeout: 20000 });
  await page.waitForTimeout(800);
  // Then the viewer has replayed the highlight
  const editors = await viewerFrame(page).evaluate(() => { const a = window.PDFViewerApplication; const um = a.pdfViewer._layerProperties.annotationEditorUIManager; const out = []; for (let i = 0; i < a.pdfViewer.pagesCount; i++) for (const e of um.getEditors(i)) out.push({ type: e.mode, quads: e.serialize()?.quadPoints?.length ?? 0 }); return out; });
  expect(editors.some((e) => e.type === 9 && e.quads > 0)).toBe(true);
});

test("the item's page follows the viewer when it scrolls to another page", async ({ page, pinboard }) => {
  // Given a PDF item in INTERACT
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  // When the viewer is scrolled well past page 1
  const b = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, 3000);
  await page.waitForTimeout(1200);
  // Then the viewer is past page 1 and the model's page matches it
  const viewerPage = await viewerFrame(page).evaluate(() => window.PDFViewerApplication.pdfViewer.currentPageNumber);
  const modelPage = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page);
  expect(viewerPage).toBeGreaterThan(1);
  expect(modelPage).toBe(viewerPage);
});

test('Ctrl+PageDown on a selected PDF advances the model page and the viewer together', async ({ page, pinboard }) => {
  // Given a selected PDF item on page 1, in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdf(page, pinboard);
  await backToBoard(page);
  const { selectItem } = await import('./fixture.mjs');
  await selectItem(page, id);
  // When Ctrl+PageDown is pressed
  await page.keyboard.press('Control+PageDown');
  await page.waitForTimeout(500);
  // Then the model is on page 2 and so is the viewer
  const modelPage = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page);
  const viewerPage = await viewerFrame(page).evaluate(() => window.PDFViewerApplication.pdfViewer.currentPageNumber);
  expect(modelPage).toBe(2);
  expect(viewerPage).toBe(2);
});
