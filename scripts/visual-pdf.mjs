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
const proj = join(out, 'project-pdf');
rmSync(proj, { recursive: true, force: true });
mkdirSync(join(proj, 'build'), { recursive: true }); mkdirSync(join(proj, 'media'), { recursive: true });
copyFileSync(join(root, 'build/index.html'), join(proj, 'build/index.html'));
copyFileSync(join(root, 'build/bundle.js'), join(proj, 'build/bundle.js'));
copyFileSync(join(root, 'build/styles.css'), join(proj, 'build/styles.css'));
cpSync(join(root, 'build/pdfjs'), join(proj, 'build/pdfjs'), { recursive: true }); // the pdf.js viewer PDF items embed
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

await checkpoint('reload', 'Save, reload the page: does the highlight come back in the viewer, and is the item still a viewer?', '1 highlight editor after reload, on the same page', async (ctx) => {
  await page.evaluate(() => document.getElementById('app').__pinboard.store.save?.());
  await page.reload(); await page.waitForSelector('iframe.item-pdf-frame', { timeout: 10000 }); await waitForViewer(); await sleep(800);
  ctx.state = await viewerState();
  if (!ctx.state.editors.some((e) => e.type === 9 && e.quads > 0)) throw new Error('highlight did not come back: ' + JSON.stringify(ctx.state.editors));
});

await checkpoint('wheel-page', 'In INTERACT, mouse wheel over the viewer scrolls/pages (viewer own behaviour), and item.page follows the viewer.', 'page changes from 1', async (ctx) => {
  const r = await page.locator('iframe.item-pdf-frame').boundingBox();
  await page.mouse.dblclick(r.x + r.width * 0.5, r.y + r.height * 0.3); await sleep(200);
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.mouse.wheel(0, 3000); await sleep(1200);
  ctx.state = await viewerState();
  ctx.modelPage = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf').page);
  if (ctx.state.page === 1) throw new Error('still page 1');
});

await browser.close();
server.kill();
const ok = report.every((c) => c.pass) && consoleErrors.length === 0;
writeFileSync(join(out, 'report-pdf.json'), JSON.stringify({ report, consoleErrors }, null, 2));
console.log(`${report.filter((c) => c.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}${consoleErrors.length ? '\n  ' + [...new Set(consoleErrors)].slice(0, 5).join('\n  ') : ''}`);
process.exit(ok ? 0 : 1);
