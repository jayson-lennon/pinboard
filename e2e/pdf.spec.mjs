// The pdf.js viewer inside an item, driven end to end: drop, interact, select text with the
// viewer's own tools, highlight, and the model following along. These exercise the real
// viewer (vendor/pdfjs), which no unit test can.
//
// Every test arranges its own PDF from scratch. Nothing is shared between tests.
import { test, expect, holdAltOver, releaseAlt } from './fixture.mjs';
import { readFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';

const PDF = { name: 'three-pages-text.pdf', mimeType: 'application/pdf', buffer: readFileSync(new URL('../test/fixtures/three-pages-text.pdf', import.meta.url)) };

// True once EVERY viewer frame on the board has rendered page 1 fully — canvas, text
// layer, and annotation-editor layer. A duplicated item or tab mounts a fresh viewer that
// takes a moment to boot; `PDFViewerApplication` is undefined inside it until it has.
const viewersReady = () => {
  const frames = [...document.querySelectorAll('iframe.item-pdf-frame')];
  return frames.length > 0 && frames.every((f) => {
    const a = f.contentWindow?.PDFViewerApplication;
    const p0 = a?.pdfViewer?.getPageView(0);
    return a?.pdfViewer?.pagesCount > 0 && !!p0?.canvas && !!p0?.textLayer?.div && !!p0?.annotationEditorLayer?.div;
  });
};

// Drop a PDF at (120, 60) by default and wait until its viewer has rendered page 1. Resolves
// the item's id. The toggle specs drop LOWER (see dropPdfForBar): the control bar hangs above
// the item's top edge, and an item at the default spot puts its bar under the toolbar.
async function dropPdf(page, pinboard, at = { x: 120, y: 60 }) {
  const { dropFiles } = await import('./fixture.mjs');
  await dropFiles(page, [PDF], at);
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 15000 });
  await page.waitForFunction(viewersReady, null, { timeout: 20000 });
  return page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf')?.id);
}
// A drop whose item's control bar clears the toolbar at the top of the viewport.
const dropPdfForBar = (page, pinboard) => dropPdf(page, pinboard, { x: 300, y: 240 });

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

// True once EVERY PDF frame holds at least `n` highlight editors in total across the board.
// A copied item or tab mounts a fresh viewer and THEN replays its annotations, so a viewer
// that is merely ready can still hold none; wait on the highlights themselves. NOTE:
// pdf.js `getEditors(page)` is a *generator* — iterate it with for..of; it has no .length.
const highlightsReplayed = (n) => {
  let count = 0;
  for (const f of document.querySelectorAll('iframe.item-pdf-frame')) {
    const a = f.contentWindow?.PDFViewerApplication;
    const um = a?.pdfViewer?._layerProperties?.annotationEditorUIManager;
    if (!um || !(a.pdfViewer.pagesCount > 0)) return false;
    for (let i = 0; i < a.pdfViewer.pagesCount; i++) for (const e of um.getEditors(i)) if (e) count += 1;
  }
  return count >= n;
};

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

// Under Alt (not sticky) the frame takes focus the moment the item becomes interacted, and on
// Firefox that focus move fires the parent window's blur. The blur must not be read as the
// user leaving: the Alt flag and the interact both survive it, so the drag reaches the page.
test('with Alt held over a PDF, a drag selects its text, and so does a second drag with Alt still held', async ({ page, pinboard }) => {
  // Given a PDF item on empty board, nothing interacted, its first page rendered
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await page.mouse.click(40, 700);
  await page.waitForFunction(viewersReady, null, { timeout: 20000 });
  const wrapper = page.locator('.item-pdf').first();
  // The first span's screen position, re-read before each drag (the page can settle)
  const firstSpan = async () => {
    const f = viewerFrame(page);
    const sb = await f.evaluate(() => { const s = document.querySelector('.page[data-page-number="1"] .textLayer span'); const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, text: s.textContent }; });
    const fb = await page.locator('iframe.item-pdf-frame').first().boundingBox();
    return { x0: fb.x + sb.x, y: fb.y + sb.y + sb.h / 2, x1: fb.x + sb.x + sb.w, text: sb.text };
  };
  const selection = () => viewerFrame(page).evaluate(() => window.getSelection().toString());
  // Real Firefox reports document.hasFocus() === false for a moment after an interacted frame
  // takes focus (headless Firefox does not), and the window blur that accompanies it is what
  // once read as the user leaving. Reproduce that instant exactly: every hasFocus() read
  // during the blur says false.
  await page.evaluate(() => {
    const real = document.hasFocus.bind(document);
    document.hasFocus = () => (window.__blurUnfocused ? false : real());
    window.addEventListener('blur', () => { window.__blurUnfocused = true; setTimeout(() => { window.__blurUnfocused = false; }, 50); }, true);
  });
  // When Alt is held and the first span is dragged across — the pointer arriving with the press
  await page.keyboard.down('Alt');
  let sb = await firstSpan();
  await page.mouse.move(sb.x0 + 2, sb.y);
  await page.mouse.down();
  await page.mouse.move(sb.x1 - 2, sb.y, { steps: 15 });
  await page.mouse.up();
  // Then the press reached the viewer — text is selected — and the item is still in INTERACT:
  // the frame taking focus did not read as the user leaving the window
  expect((await selection()).replace(/[.!?]$/, '')).toBe(sb.text.replace(/[.!?]$/, ''));
  await expect(wrapper).toHaveClass(/interact/);
  // And a second drag with Alt still held selects again: the first release left the item in
  // INTERACT, so no shield came back over the page between the two
  await viewerFrame(page).evaluate(() => window.getSelection().removeAllRanges());
  sb = await firstSpan();
  await page.mouse.move(sb.x0 + 2, sb.y);
  await page.mouse.down();
  await page.mouse.move(sb.x1 - 2, sb.y, { steps: 15 });
  await page.mouse.up();
  expect((await selection()).replace(/[.!?]$/, '')).toBe(sb.text.replace(/[.!?]$/, ''));
  await expect(wrapper).toHaveClass(/interact/);
  await page.keyboard.up('Alt');
  await expect(wrapper).not.toHaveClass(/interact/);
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
  // When the debounced save carrying the highlight has landed (the drop's own save lands
  // first and has no highlights, so poll on the highlight itself, not on "anything changed")
  await expect.poll(() => pinboard.savedBoard()?.tabs[0].items.find((i) => i.type === 'pdf')?.highlights?.length ?? 0, { timeout: 8000 }).toBeGreaterThan(0);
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

// Item duplicate and the fresh-id rule are unit-tested in src/board/items.test.mjs ("a type
// with a copy hook gets to regenerate inner ids"). This is the one e2e proof of the longest
// chain — shell → items → a fresh viewer replaying the copied highlight.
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
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 });
  await page.waitForFunction(highlightsReplayed, 1, { timeout: 15000 });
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
  // When the save carrying the highlight has landed and the page is reloaded
  await expect.poll(() => pinboard.savedBoard()?.tabs[0].items.find((i) => i.type === 'pdf')?.highlights?.length ?? 0, { timeout: 8000 }).toBeGreaterThan(0);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 });
  // Wait on the replayed highlight itself: the viewer mounts, then replays the saved annotation.
  await page.waitForFunction(() => { const f = document.querySelector('iframe.item-pdf-frame'); const a = f?.contentWindow?.PDFViewerApplication; const um = a?.pdfViewer?._layerProperties?.annotationEditorUIManager; if (!um || !(a.pdfViewer.pagesCount > 0)) return false; for (let i = 0; i < a.pdfViewer.pagesCount; i++) for (const e of um.getEditors(i)) if (e.mode === 9 && (e.serialize()?.quadPoints?.length ?? 0) > 0) return true; return false; }, null, { timeout: 20000 });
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
  await page.waitForFunction(() => { const f = document.querySelector('iframe.item-pdf-frame'); return f?.contentWindow?.PDFViewerApplication?.pdfViewer?.currentPageNumber > 1; }, null, { timeout: 5000 });
  // Then the viewer is past page 1 and the model's page matches it
  const viewerPage = await viewerFrame(page).evaluate(() => window.PDFViewerApplication.pdfViewer.currentPageNumber);
  const modelPage = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page);
  expect(viewerPage).toBeGreaterThan(1);
  expect(modelPage).toBe(viewerPage);
});

test('Ctrl+PageDown on an interacted PDF advances the model page and the viewer together', async ({ page, pinboard }) => {
  // Given an interacted PDF item on page 1
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  // When Ctrl+PageDown is pressed (the page keys are scoped to pdf: they fire only while a PDF is interacted)
  await page.keyboard.press('Control+PageDown');
  // Then the model is on page 2 and so is the viewer
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page === 2, null, { timeout: 5000 });
  const modelPage = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page);
  const viewerPage = await viewerFrame(page).evaluate(() => window.PDFViewerApplication.pdfViewer.currentPageNumber);
  expect(modelPage).toBe(2);
  expect(viewerPage).toBe(2);
});

test('Ctrl+PageDown on a merely selected PDF does nothing', async ({ page, pinboard }) => {
  // Given a selected (not interacted) PDF item on page 1, in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdf(page, pinboard);
  await backToBoard(page);
  const { selectItem } = await import('./fixture.mjs');
  await selectItem(page, id);
  // When Ctrl+PageDown is pressed
  await page.keyboard.press('Control+PageDown');
  // Then the model is still on page 1
  const modelPage = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page);
  expect(modelPage).toBe(1);
});

// ---------- dark mode: the page follows the board's theme mode ----------

// Zotero's reader "Dark" paper colour, as rgb. The fork's Blender paints the page with it.
const ZOTERO_PAPER = [46, 52, 64];

// Mean [r, g, b] of page 1's canvas in the first viewer frame. The canvas is the page: a
// dark board paints it near ZOTERO_PAPER, a light board near white. Read as a fact, never
// asserted against a duration.
const pageMean = (page) => viewerFrame(page).evaluate(() => {
  const c = window.PDFViewerApplication.pdfViewer.getPageView(0).canvas;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const n = d.length / 4; const sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; }
  return sum.map((s) => Math.round(s / n));
});
const isDark = (m) => m[0] < 100;
const isLight = (m) => m.every((v) => v > 240);

// The toolbar's theme-mode button. One click cycles dark → system → light; headless Chromium's
// OS scheme is light, so from dark it takes two clicks to reach light and one to get back.
const modeButton = (page) => page.locator('#toolbar button', { hasText: /dark|light|system/ }).first();
const waitForDarkPage = (page) => page.waitForFunction(() => {
  const f = document.querySelector('iframe.item-pdf-frame');
  const c = f?.contentWindow?.PDFViewerApplication?.pdfViewer?.getPageView(0)?.canvas;
  if (!c) return false;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i];
  return s / (d.length / 4) < 100;
}, null, { timeout: 10000 });
const waitForLightPage = (page) => page.waitForFunction(() => {
  const f = document.querySelector('iframe.item-pdf-frame');
  const c = f?.contentWindow?.PDFViewerApplication?.pdfViewer?.getPageView(0)?.canvas;
  if (!c) return false;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i];
  return s / (d.length / 4) > 240;
}, null, { timeout: 10000 });

test('on a dark board the PDF page is painted with Zotero\'s dark paper', async ({ page, pinboard }) => {
  // Given a PDF item on a dark board (the seeded default)
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  // When page 1 has rendered
  const mean = await pageMean(page);
  // Then the page is dark: near Zotero's paper colour, nowhere near white
  expect(isDark(mean)).toBe(true);
  for (let i = 0; i < 3; i++) expect(Math.abs(mean[i] - ZOTERO_PAPER[i])).toBeLessThan(12);
});

test('on a light board the PDF page is the stock white page', async ({ page, pinboard }) => {
  // Given a PDF item on a light board
  pinboard.seedBoard([{ name: 'T' }], { theme: 'one-light', mode: 'light' });
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  // When page 1 has rendered
  const mean = await pageMean(page);
  // Then the page is white: the fork with no theme paints exactly as pdf.js does
  expect(isLight(mean)).toBe(true);
});

test('switching a dark board to light repaints an open PDF in place without reloading it', async ({ page, pinboard }) => {
  // Given a PDF item on page 1 of a dark board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  const frame = viewerFrame(page);
  const before = await frame.evaluate(() => ({ pages: window.PDFViewerApplication.pdfViewer.pagesCount, page: window.PDFViewerApplication.pdfViewer.currentPageNumber }));
  let navigations = 0;
  frame.on('framenavigated', () => { navigations += 1; });
  // When the board's mode is switched to light through the toolbar
  await modeButton(page).click();
  await modeButton(page).click();
  await waitForLightPage(page);
  // Then the page is white, and the same frame is still on the same page of the same document
  const mean = await pageMean(page);
  const after = await frame.evaluate(() => ({ pages: window.PDFViewerApplication.pdfViewer.pagesCount, page: window.PDFViewerApplication.pdfViewer.currentPageNumber }));
  expect(isLight(mean)).toBe(true);
  expect(navigations).toBe(0);
  expect(after).toEqual(before);
});

test('a highlight made on a dark board survives switching the board to light and back', async ({ page, pinboard }) => {
  // Given a PDF item on a dark board with one highlight on page 1
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  await interactFirst(page);
  await highlightFirstSentence(page);
  await page.waitForFunction(highlightsReplayed, 1, { timeout: 5000 });
  await backToBoard(page);
  // When the board is switched to light and back to dark
  await modeButton(page).click();
  await modeButton(page).click();
  await waitForLightPage(page);
  await modeButton(page).click();
  await waitForDarkPage(page);
  // Then the highlight is still in the viewer and still in the model
  await page.waitForFunction(highlightsReplayed, 1, { timeout: 5000 });
  const stored = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').highlights.length);
  expect(stored).toBe(1);
});

test('on a dark board the viewer\'s chrome is dark', async ({ page, pinboard }) => {
  // Given a PDF item on a dark board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  // When the frame's colour scheme is read
  const scheme = await viewerFrame(page).evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  // Then it is dark
  expect(scheme).toBe('dark');
});

test('switching the board to light turns the viewer\'s chrome light without reloading it', async ({ page, pinboard }) => {
  // Given a PDF item on a dark board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdf(page, pinboard);
  const frame = viewerFrame(page);
  let navigations = 0;
  frame.on('framenavigated', () => { navigations += 1; });
  // When the board's mode is switched to light through the toolbar
  await modeButton(page).click();
  await modeButton(page).click();
  await waitForLightPage(page);
  // Then the frame's colour scheme is light, and the frame never navigated
  const scheme = await frame.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  expect(scheme).toBe('light');
  expect(navigations).toBe(0);
});

test('the very first paint of a PDF on a dark board is already dark, with no repaint', async ({ page, pinboard }) => {
  // Given a dark board, with a probe armed INSIDE the app that samples page 1's canvas at the
  // first frame it exists — before any later repaint could mask a light first render
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.evaluate(() => {
    window.__firstPaint = null;
    const tick = () => {
      const f = document.querySelector('iframe.item-pdf-frame');
      const w = f?.contentWindow;
      const c = w?.PDFViewerApplication?.pdfViewer?.getPageView(0)?.canvas;
      if (c && c.width > 0) {
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i];
        window.__firstPaint = { meanR: Math.round(s / (d.length / 4)), theme: w.theme?.background ?? null };
        return;
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
  // When the PDF is dropped and its first paint lands
  await dropPdf(page, pinboard);
  await page.waitForFunction(() => window.__firstPaint !== null, null, { timeout: 10000 });
  const first = await page.evaluate(() => window.__firstPaint);
  // Then that first paint is Zotero's dark paper, painted with the theme already in place
  expect(first.theme).toBe('#2E3440');
  expect(first.meanR).toBeLessThan(100);
  // And it is not the "light page later fixed by a reset" case: the page is not re-rendered
  // after settling (a reset would drop and recreate the canvas element).
  const before = await viewerFrame(page).evaluate(() => { const c = window.PDFViewerApplication.pdfViewer.getPageView(0).canvas; c.dataset.probe = '1'; return true; });
  expect(before).toBe(true);
  // (The poll runs in the PARENT document, so reach the viewer through its frame.)
  await page.waitForFunction(() => {
    const a = document.querySelector('iframe.item-pdf-frame')?.contentWindow?.PDFViewerApplication;
    const p0 = a?.pdfViewer?.getPageView(0);
    return p0?.renderingState === 3 && !!p0?.annotationEditorLayer?.div;
  }, null, { timeout: 10000 });
  const same = await viewerFrame(page).evaluate(() => window.PDFViewerApplication.pdfViewer.getPageView(0).canvas.dataset.probe === '1');
  expect(same).toBe(true);
});

// ---------- the colour button: a PDF's own light/dark choice ----------

// The PDF's colour button in its item control bar (shown while the item is interacted).
const colorButton = (page, id) => page.locator(`.item[data-id="${id}"] .item-ctl-color`);
// The saved colour of the first PDF on the board, as board.json holds it (undefined = no key).
const savedColor = (pinboard) => pinboard.savedBoard()?.tabs[0].items.find((i) => i.type === 'pdf')?.color;
const viewerScheme = (page) => viewerFrame(page).evaluate(() => getComputedStyle(document.documentElement).colorScheme);

// Hold the modifier over the PDF and click its colour button once, then release. Resolves
// once the page has repainted to the mode asked for ('light' | 'dark').
async function clickColor(page, id, to) {
  await holdAltOver(page, id);
  await colorButton(page, id).click();
  await releaseAlt(page);
  await (to === 'light' ? waitForLightPage(page) : waitForDarkPage(page));
}

test('a PDF in BOARD mode shows no colour button', async ({ page, pinboard }) => {
  // Given a PDF on a dark board, not interacted
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  // When nothing is done to it
  // Then the bar is not on screen — chrome stays out of a recorded frame
  await expect(colorButton(page, id)).toBeHidden();
  await expect(page.locator(`.item[data-id="${id}"] .item-control-bar`)).toBeHidden();
});

test('the colour button appears while the modifier is held over a PDF, reading "follows the board"', async ({ page, pinboard }) => {
  // Given a PDF on a dark board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  // When the interact modifier is held over it
  await holdAltOver(page, id);
  // Then the bar shows, its first control is the colour button, and it reads as inherit
  await expect(colorButton(page, id)).toBeVisible();
  await expect(colorButton(page, id)).toHaveAttribute('aria-label', 'PDF colour: follows the board');
  await expect(colorButton(page, id)).toHaveAttribute('title', 'PDF colour: follows the board (click for light)');
  const order = await page.locator(`.item[data-id="${id}"] .item-control-bar-box`).evaluate((el) => [...el.children].map((c) => c.dataset.ctl));
  expect(order[0]).toBe('color');
  // And it goes away again with the modifier
  await releaseAlt(page);
  await expect(colorButton(page, id)).toBeHidden();
});

test('the colour button is shown in INTERACT, at the item\'s top-right beside the chip', async ({ page, pinboard }) => {
  // Given a PDF
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  // When it is put in INTERACT
  await interactFirst(page);
  // Then the button is visible and sits above the item, on the right
  await expect(colorButton(page, id)).toBeVisible();
  const item = await page.locator(`.item[data-id="${id}"]`).boundingBox();
  const bar = await page.locator(`.item[data-id="${id}"] .item-control-bar`).boundingBox();
  expect(bar.y + bar.height).toBeLessThanOrEqual(item.y + 1);
  expect(Math.abs(bar.x + bar.width - (item.x + item.width))).toBeLessThanOrEqual(1);
});

test('one click on the colour button turns a dark-board PDF light, in place, without reloading it', async ({ page, pinboard }) => {
  // Given a PDF on a dark board, its page painted with Zotero's dark paper
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  expect(isDark(await pageMean(page))).toBe(true);
  const frame = viewerFrame(page);
  let navigations = 0;
  frame.on('framenavigated', () => { navigations += 1; });
  // When the colour button is clicked once, from inherit
  await clickColor(page, id, 'light');
  // Then the page is the stock white page, the viewer's chrome is light, and the same frame
  // is still showing — nothing was reloaded
  expect(isLight(await pageMean(page))).toBe(true);
  expect(await viewerScheme(page)).toBe('light');
  expect(navigations).toBe(0);
  await expect(colorButton(page, id)).toHaveAttribute('aria-label', 'PDF colour: light');
});

test('the colour button cycles inherit → light → dark → inherit', async ({ page, pinboard }) => {
  // Given a PDF on a dark board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  // When the button is clicked three times
  await clickColor(page, id, 'light');
  await clickColor(page, id, 'dark');
  // Then after two clicks it reads dark, and the page is dark again (now by its own choice)
  expect(isDark(await pageMean(page))).toBe(true);
  await expect(colorButton(page, id)).toHaveAttribute('aria-label', 'PDF colour: dark');
  await holdAltOver(page, id);
  await colorButton(page, id).click();
  await releaseAlt(page);
  // And after the third it reads inherit again — the board's mode, which is dark, so the
  // page does not change; only the button does
  await expect(colorButton(page, id)).toHaveAttribute('aria-label', 'PDF colour: follows the board');
});

test('a PDF forced light stays light when the board\'s theme is switched, without repainting', async ({ page, pinboard }) => {
  // Given a PDF on a dark board, forced light by its button
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  await clickColor(page, id, 'light');
  const frame = viewerFrame(page);
  let navigations = 0;
  frame.on('framenavigated', () => { navigations += 1; });
  // Tag the canvas so a repaint (which drops and recreates it) would be visible
  await frame.evaluate(() => { window.PDFViewerApplication.pdfViewer.getPageView(0).canvas.dataset.probe = '1'; });
  // When the board is switched to light (which the PDF already is) — dark → system → light
  await modeButton(page).click();
  await modeButton(page).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme !== 'sonokai', null, { timeout: 10000 });
  // Then the page is still light, the frame never navigated, and the canvas was never
  // recreated — a mode the view already shows is not pushed into it again
  expect(isLight(await pageMean(page))).toBe(true);
  expect(navigations).toBe(0);
  const same = await frame.evaluate(() => window.PDFViewerApplication.pdfViewer.getPageView(0).canvas.dataset.probe === '1');
  expect(same).toBe(true);
});

test('a PDF forced dark stays dark when the board is switched to light', async ({ page, pinboard }) => {
  // Given a PDF on a dark board, forced dark by its button (two clicks)
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  await clickColor(page, id, 'light');
  await clickColor(page, id, 'dark');
  // When the board is switched to light
  await modeButton(page).click();
  await modeButton(page).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme !== 'sonokai', null, { timeout: 10000 });
  // Then the page stays Zotero's dark paper — the item's choice wins over the board's
  const mean = await pageMean(page);
  expect(isDark(mean)).toBe(true);
});

test('an inherit PDF saves no colour key', async ({ page, pinboard }) => {
  // Given a PDF on a dark board whose drop has been saved
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropPdfForBar(page, pinboard);
  await expect.poll(() => pinboard.savedBoard()?.tabs[0].items.find((i) => i.type === 'pdf')?.type, { timeout: 8000 }).toBe('pdf');
  // When the saved board is read
  // Then the PDF has no colour key on disk — inherit is the absent default
  expect(savedColor(pinboard)).toBeUndefined();
});

test('a colour choice is saved to board.json', async ({ page, pinboard }) => {
  // Given a PDF on a dark board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  // When the button is clicked once, to light
  await clickColor(page, id, 'light');
  // Then the choice lands on disk
  await expect.poll(() => savedColor(pinboard), { timeout: 8000 }).toBe('light');
});

test('a colour choice comes back after a reload, painted from the first frame', async ({ page, pinboard }) => {
  // Given a PDF on a dark board, forced light and saved
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  await clickColor(page, id, 'light');
  await expect.poll(() => savedColor(pinboard), { timeout: 8000 }).toBe('light');
  // When the page is reloaded and the viewer has painted page 1
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 });
  await waitForLightPage(page);
  // Then the page is light on a dark board, with no click
  expect(isLight(await pageMean(page))).toBe(true);
  expect(await viewerScheme(page)).toBe('light');
});

test('the colour button is not an undo step', async ({ page, pinboard }) => {
  // Given a PDF on a dark board, dropped (the drop itself is the one history entry)
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const id = await dropPdfForBar(page, pinboard);
  const before = await page.evaluate(() => document.getElementById('app').__pinboard.store.history.stack.map((e) => e.label));
  // When the button is clicked once, to light
  await clickColor(page, id, 'light');
  // Then no entry was pushed: the stack is exactly what the drop left, and the PDF is light
  const after = await page.evaluate(() => document.getElementById('app').__pinboard.store.history.stack.map((e) => e.label));
  expect(after).toEqual(before);
  expect(isLight(await pageMean(page))).toBe(true);
});

test('a PDF with a web address shows its colour button then its re-download button in one bar', async ({ page, pinboard }) => {
  // Given a seeded PDF that remembers an address, its file in the project's media/
  cpSync(new URL('../test/fixtures/three-pages-text.pdf', import.meta.url), join(pinboard.root, 'media', 'three-pages-text.pdf'));
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'it_pdf1', type: 'pdf', src: 'media/three-pages-text.pdf', x: 200, y: 200, w: 612, h: 792, rotation: 0, page: 1, url: 'https://example.com/x.pdf' }] }]);
  await pinboard.openPage();
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 });
  // When the modifier is held over it
  await holdAltOver(page, 'it_pdf1');
  // Then the bar holds, left to right: the colour button, the re-download, the scripts box, the spinner slot
  const order = await page.locator('.item[data-id="it_pdf1"] .item-control-bar-box').evaluate((el) => [...el.children].map((c) => c.dataset.ctl));
  expect(order).toEqual(['color', 'redo', 'scripts', 'capture']);
  await expect(colorButton(page, 'it_pdf1')).toBeVisible();
  await expect(page.locator('.item[data-id="it_pdf1"] .item-ctl-redo')).toBeVisible();
  await releaseAlt(page);
});
