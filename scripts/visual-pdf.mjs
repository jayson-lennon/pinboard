// PDF driver: the official pdf.js viewer embedded in an item. Checks the viewer runs with
// 0 console errors, selection works, a highlight made with the viewer's own tool is
// persisted to board.json and comes back after reload, page state survives, and the
// item behaves under the board (shield in BOARD, reachable in INTERACT).
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { cpSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
// Facts that must hold across consecutive checkpoints (each checkpoint gets a fresh ctx).
const shared = {};
const proj = join(out, 'project-pdf');
rmSync(proj, { recursive: true, force: true });
mkdirSync(join(proj, 'build'), { recursive: true }); mkdirSync(join(proj, 'media'), { recursive: true });
copyFileSync(join(root, 'build/index.html'), join(proj, 'build/index.html'));
copyFileSync(join(root, 'build/bundle.js'), join(proj, 'build/bundle.js'));
copyFileSync(join(root, 'build/styles.css'), join(proj, 'build/styles.css'));
cpSync(join(root, 'build/pdfjs'), join(proj, 'build/pdfjs'), { recursive: true }); // the pdf.js viewer PDF items embed
cpSync(join(root, 'build/themes'), join(proj, 'build', 'themes'), { recursive: true });
// TextMate palettes are lazy esbuild chunks (src/tm-registry.generated.js): the bundle imports
// them from build/chunks/ on demand, so a project without this folder 404s on the first code item.
cpSync(join(root, 'build/chunks'), join(proj, 'build', 'chunks'), { recursive: true });
copyFileSync(join(root, 'test/fixtures/three-pages-text.pdf'), join(proj, 'media/three-pages-text.pdf'));
const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: 'ignore' });
await waitFor(`http://127.0.0.1:${port}/`, 8000);
const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => consoleErrors.push(String(e).slice(0, 200)));
async function shot(name) {
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-pdf-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}
async function checkpoint(name, question, expected, actions) {
  const ctx = { name, question, expected };
  try { await actions(ctx); await sleep(150); ctx.file = await shot(name); ctx.pass = true; }
  catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error.slice(0, 160) : ''}`);
}
const dropPdf = async (x = 120, y = 60) => {
  await page.evaluate(async ({ x, y }) => {
    const dt = new DataTransfer(); const buf = await (await fetch('/media/three-pages-text.pdf')).arrayBuffer();
    dt.items.add(new File([buf], 'three-pages-text.pdf')); document.getElementById('app').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  }, { x, y });
  await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 });
};
const viewerFrame = () => page.frames().find((f) => f.url().includes('viewer.html'));
const waitForViewer = async () => {
  await page.waitForFunction(() => { const f = document.querySelector('iframe.item-pdf-frame'); const a = f?.contentWindow?.PDFViewerApplication; const p0 = a?.pdfViewer?.getPageView(0); return a?.pdfViewer?.pagesCount > 0 && !!p0?.canvas && !!p0?.textLayer?.div && !!p0?.annotationEditorLayer?.div; }, null, { timeout: 20000 });
  await sleep(400);
};
const viewerState = () => viewerFrame().evaluate(() => {
  const a = window.PDFViewerApplication; const um = a.pdfViewer._layerProperties.annotationEditorUIManager;
  const eds = []; for (let i = 0; i < a.pdfViewer.pagesCount; i++) for (const e of um.getEditors(i)) eds.push({ page: i, type: e.mode, quads: e.serialize()?.quadPoints?.length ?? 0, color: e.color, pinboardId: e.pinboardId ?? null });
  return { pages: a.pdfViewer.pagesCount, page: a.pdfViewer.currentPageNumber, editors: eds, textSpans: document.querySelectorAll('.page[data-page-number="1"] .textLayer span').length, floatingBtn: !!document.querySelector('#highlightFloatingButton, .highlightToolbar, #editorHighlightFloatingButton') };
});

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');

await checkpoint('viewer-runs', 'Does a dropped PDF mount the pdf.js viewer inside the item with its toolbar and page 1 rendered?', 'iframe.item-pdf present, pages=3, 0 console errors so far', async (ctx) => {
  await dropPdf();
  await waitForViewer();
  ctx.state = await viewerState();
  if (ctx.state.pages !== 3) throw new Error('pages ' + ctx.state.pages);
  if (ctx.state.textSpans === 0) throw new Error('no text layer spans');
});

await checkpoint('shield', 'In BOARD mode the shield is above the viewer (elementFromPoint returns .item-shield), so the board pans over it.', 'elementFromPoint → .item-shield', async (ctx) => {
  ctx.facts = await page.evaluate(() => { const f = document.querySelector('iframe.item-pdf-frame'); const r = f.getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { hit: el?.className?.toString().slice(0, 40) }; });
  if (!ctx.facts.hit.includes('shield')) throw new Error('hit ' + ctx.facts.hit);
});

await checkpoint('interact', 'Double-click the item → INTERACT: shield drops, iframe focusable.', 'data-interact=1, tabIndex 0', async (ctx) => {
  const r = await page.locator('iframe.item-pdf-frame').boundingBox();
  await page.mouse.dblclick(r.x + r.width * 0.5, r.y + r.height * 0.5);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  ctx.facts = await page.evaluate(() => ({ ti: document.querySelector('iframe.item-pdf-frame').tabIndex }));
  if (ctx.facts.ti !== 0) throw new Error('tabIndex ' + ctx.facts.ti);
});

await checkpoint('select', 'Select the first sentence by dragging in the viewer — is exactly that sentence selected?', '"The quick brown fox jumps over the lazy dog."', async (ctx) => {
  const f = viewerFrame(); const sb = await f.evaluate(() => { const s = document.querySelector('.page[data-page-number="1"] .textLayer span'); const r = s.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, text: s.textContent }; });
  const fb = await page.locator('iframe.item-pdf-frame').boundingBox();
  const x0 = fb.x + sb.x, y0 = fb.y + sb.y;
  await page.mouse.move(x0 + 2, y0 + sb.h / 2); await page.mouse.down(); await page.mouse.move(x0 + sb.w - 2, y0 + sb.h / 2, { steps: 15 }); await page.mouse.up(); await sleep(300);
  ctx.selected = await f.evaluate(() => window.getSelection().toString());
  // The drag stops 2px inside the span, which may leave the final period unselected.
  const want = sb.text.replace(/[.!?]$/, '');
  if (ctx.selected.replace(/[.!?]$/, '') !== want) throw new Error('selected ' + JSON.stringify(ctx.selected) + ' want ' + JSON.stringify(sb.text));
});

await checkpoint('highlight', 'With text selected, the floating Highlight button appears; clicking it creates a highlight annotation.', '1 highlight editor on page 1', async (ctx) => {
  const f = viewerFrame();
  // The floating toolbar over a selection: .editToolbar > button.highlightButton (title "Highlight").
  const btn = f.locator('.editToolbar button.highlightButton');
  await btn.waitFor({ state: 'visible', timeout: 4000 });
  ctx.floatingTitle = await btn.getAttribute('title');
  await btn.click(); await sleep(800);
  ctx.clicked = true;
  ctx.state = await viewerState();
  if (!ctx.state.editors.some((e) => e.type === 9 && e.quads > 0)) throw new Error('no highlight editor; floating button title=' + ctx.floatingTitle + ' state=' + JSON.stringify(ctx.state.editors));
});

await checkpoint('persisted', 'Is the highlight serialised into board.json (page-space quadPoints, colour, page index)?', 'item.highlights[0].quadPoints.length % 8 === 0', async (ctx) => {
  await sleep(600);
  ctx.hl = await page.evaluate(() => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf'); return it.highlights; });
  if (!ctx.hl?.length) throw new Error('no highlights in model');
  if (!Array.isArray(ctx.hl[0].quadPoints) || ctx.hl[0].quadPoints.length % 8 !== 0) throw new Error('bad quadPoints ' + JSON.stringify(ctx.hl[0]).slice(0, 100));
  if (typeof ctx.hl[0].pageIndex !== 'number') throw new Error('no pageIndex');
});

// Every highlight editor in EVERY PDF frame on the board, with its rendered fill colour and the
// swatch the viewer's colour picker marks as selected for it. Read across all frames because a
// duplicated item/tab is a different iframe.
const allHighlights = () => page.evaluate(() => [...document.querySelectorAll('iframe.item-pdf-frame')].flatMap((f) => {
  const w = f.contentWindow; const a = w.PDFViewerApplication; const um = a.pdfViewer._layerProperties.annotationEditorUIManager;
  const out = []; for (let i = 0; i < a.pdfViewer.pagesCount; i++) for (const e of um.getEditors(i)) {
    const shape = e.div?.querySelector('path, rect, polygon');
    let selected = null; try { selected = e._uiManager.getNonHCMColorName(e.color); } catch { /* not an editor with a colour */ }
    // e.color is a hex STRING ("#RRGGBB") — HighlightEditor.color returns _drawingOptions.fill.
    out.push({ page: i, color: String(e.color ?? ''), rendered: shape ? (shape.getAttribute('fill') || w.getComputedStyle(shape).fill) : null, swatch: selected });
  }
  return out;
}));
const storedColors = () => page.evaluate(() => document.getElementById('app').__pinboard.store.board.tabs.flatMap((t) => t.items.filter((i) => i.type === 'pdf').flatMap((i) => (i.highlights ?? []).map((h) => h.color))));

await checkpoint('dup-item-color', 'Duplicate the item (Ctrl+D): is the copy\'s highlight the SAME colour as the original — in the model, as rendered, and as the picker\'s selected swatch?', 'stored 0..255 ints; rendered hex identical to the original; swatch name resolved', async (ctx) => {
  ctx.before = await allHighlights(); ctx.storedBefore = await storedColors();
  if (!ctx.before.length) throw new Error('no highlight to duplicate');
  ctx.storedBefore.forEach((c) => { if (!c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) throw new Error('stored colour is not 0..255 integers: ' + JSON.stringify(c)); });
  ctx.hexBefore = ctx.before[0].color.toLowerCase(); // the live editor upper-cases hex; a replayed one does not
  shared.hexBefore = ctx.hexBefore;
  // leave INTERACT, select the item, duplicate it
  await page.mouse.click(40, 700); await sleep(150);
  const fb = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  await page.mouse.click(fb.x + 4, fb.y + 4); await sleep(150);
  await page.keyboard.press('Control+d'); await sleep(2500); await waitForViewer();
  ctx.afterItem = await allHighlights();
  if (ctx.afterItem.length !== ctx.before.length * 2) throw new Error('expected ' + ctx.before.length * 2 + ' highlight editors after Ctrl+D, have ' + ctx.afterItem.length);
  ctx.itemOk = ctx.afterItem.every((h) => h.color.toLowerCase() === ctx.hexBefore);
  ctx.afterItem.forEach((h) => { if (h.color.toLowerCase() !== ctx.hexBefore) throw new Error('duplicate renders ' + h.color + ' instead of ' + ctx.hexBefore + ' (swatch ' + h.swatch + ')'); });
  ctx.swatches = ctx.afterItem.map((h) => h.swatch);
  if (!ctx.itemOk) throw new Error('duplicate item colour differs: ' + JSON.stringify({ before: ctx.before, after: ctx.afterItem }));
});

await checkpoint('dup-tab-color', 'Duplicate the tab (Ctrl+Shift+D): does the copied tab\'s highlight keep the same colour and swatch?', 'every editor on every tab matches the original', async (ctx) => {
  await page.keyboard.press('Escape'); await page.mouse.click(40, 700); await sleep(150);
  await page.keyboard.press('Control+Shift+d'); await sleep(2500); await waitForViewer();
  ctx.hexBefore = shared.hexBefore; ctx.afterTab = await allHighlights(); ctx.storedAfter = await storedColors();
  const tabs = await page.evaluate(() => document.getElementById('app').__pinboard.store.board.tabs.length);
  ctx.tabs = tabs;
  if (tabs !== 2) throw new Error('Ctrl+Shift+D did not create a second tab (have ' + tabs + '); editors on board: ' + ctx.afterTab.length);
  const ok = ctx.afterTab.length >= 1 && ctx.afterTab.every((h) => h.color.toLowerCase() === ctx.hexBefore);
  if (!ok) throw new Error('duplicate tab colour differs: expected ' + ctx.hexBefore + ', editors: ' + JSON.stringify(ctx.afterTab.map((h) => h.color)));
  // the copied tab's stored colour must still be 0..255 integers (not re-divided on save)
  ctx.storedAfter.forEach((c) => { if (!c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) throw new Error('stored colour after tab duplicate is not 0..255: ' + JSON.stringify(c)); });
});

await checkpoint('reload', 'Save, reload the page: does the highlight come back in the viewer, and is the item still a viewer?', '1 highlight editor after reload, on the same page', async (ctx) => {
  await page.evaluate(() => document.getElementById('app').__pinboard.store.save?.());
  await page.reload(); await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 }); await waitForViewer(); await sleep(800);
  ctx.state = await viewerState();
  if (!ctx.state.editors.some((e) => e.type === 9 && e.quads > 0)) throw new Error('highlight did not come back: ' + JSON.stringify(ctx.state.editors));
});

await checkpoint('wheel-page', 'In INTERACT, mouse wheel over the viewer scrolls/pages (viewer own behaviour), and item.page follows the viewer.', 'page changes from 1', async (ctx) => {
  // After the duplicates there are several PDF items/tabs. Act on ONE item throughout: the one
  // the double-click actually interacted (read back from the DOM, not assumed), then wheel over
  // ITS centre and read THAT frame.
  await page.mouse.click(40, 700); await sleep(150); // make sure nothing is interacted
  const anyPdf = await page.locator('iframe.item-pdf-frame').first().boundingBox();
  await page.mouse.dblclick(anyPdf.x + anyPdf.width * 0.5, anyPdf.y + anyPdf.height * 0.3); await sleep(300);
  const idx = await page.evaluate(() => [...document.querySelectorAll('iframe.item-pdf-frame')].findIndex((f) => f.closest('.item')?.classList.contains('interact')));
  ctx.interactedFrame = idx;
  if (idx < 0) throw new Error('no PDF item is interacted after dblclick');
  const b = await page.locator('iframe.item-pdf-frame').nth(idx).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.wheel(0, 3000); await sleep(1200);
  const vf = page.frames().filter((f) => f.url().includes('viewer.html'))[idx];
  ctx.state = await vf.evaluate(() => { const a = window.PDFViewerApplication; return { pages: a.pdfViewer.pagesCount, page: a.pdfViewer.currentPageNumber, scrollTop: document.getElementById('viewerContainer').scrollTop }; });
  ctx.modelPage = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page);
  if (ctx.state.page === 1) throw new Error('still page 1 (scrollTop ' + ctx.state.scrollTop + ', interacted frame ' + idx + ')');
});

await browser.close();
server.kill();
const ok = report.every((c) => c.pass) && consoleErrors.length === 0;
writeFileSync(join(out, 'report-pdf.json'), JSON.stringify({ report, consoleErrors }, null, 2));
console.log(`${report.filter((c) => c.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}${consoleErrors.length ? '\n  ' + [...new Set(consoleErrors)].slice(0, 5).join('\n  ') : ''}`);
process.exit(ok ? 0 : 1);
