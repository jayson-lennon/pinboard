// PDF driver: page controls (buttons, click-to-type input, wheel), text layer in INTERACT,
// and the shield invariant in BOARD mode. Screenshots + DOM facts to .visual/.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
let ctx_boardZoomBefore = null, ctx_interactCanvasBefore = null, ctx_selection = null, ctx_selection2 = null, ctx_selection3 = null, ctx_shieldTop = null, ctx_spanTexts = null;

const proj = join(out, 'project');
mkdirSync(join(proj, 'build'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css', 'pdf.worker.min.mjs']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));
mkdirSync(join(proj, 'media'), { recursive: true });
mkdirSync(join(proj, 'fixtures'), { recursive: true });
for (const f of ['three-pages-text.pdf']) copyFileSync(join(root, 'test/fixtures', f), join(proj, 'fixtures', f));

const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stderr.on('data', (d) => { serverLog += d; });
await waitFor(`http://127.0.0.1:${port}/`, 8000);

const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

async function shot(name) {
  const file = join(out, `${name.replace(/^(\d+)-/, (_, n) => n.padStart(2, '0') + '-')}.png`);
  await page.screenshot({ path: file });
  return file;
}
const facts = () => page.evaluate(() => {
  const { store, board } = document.getElementById('app').__pinboard;
  const it = store.tab.items.find((i) => i.type === 'pdf');
  const w = it && document.querySelector(`.item[data-id="${it.id}"]`);
  const view = it && board.views.get(it.id);
  const tl = w && w.querySelector('.textLayer');
  const spans = tl ? [...tl.querySelectorAll('span')] : [];
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const canvas = w && w.querySelector('canvas');
  return {
    mode: document.querySelector('.status-mode')?.textContent,
    interacted: board.interacted,
    page: it?.page,
    numPages: view?.numPages,
    label: w?.querySelector('.pdf-label')?.textContent,
    prevDisabled: w?.querySelector('.pdf-prev')?.disabled,
    nextDisabled: w?.querySelector('.pdf-next')?.disabled,
    editing: w?.querySelector('.item-pdf-controls')?.classList.contains('editing'),
    inputValue: w?.querySelector('.pdf-input')?.value,
    textLayer: tl ? { spans: spans.length, box: box(tl) } : null,
    canvasBox: box(canvas),
    firstSpan: spans[0] ? { text: spans[0].textContent, box: box(spans[0]) } : null,
    hint: w?.querySelector('.item-pdf-nohint')?.textContent || null,
    history: store.history.stack.map((c) => c.label),
    toast: document.querySelector('.toast')?.textContent || null,
    item: it ? { x: Math.round(it.x), y: Math.round(it.y), w: Math.round(it.w), h: Math.round(it.h) } : null,
  };
});
async function checkpoint(name, question, expected, actions) {
  const ctx = { name, question, expected };
  try { await actions(ctx); await sleep(350); ctx.file = await shot(name); ctx.facts = await facts(); ctx.pass = true; }
  catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}
async function dropFiles(paths, x, y) {
  await page.evaluate(async ({ paths, x, y }) => {
    const dt = new DataTransfer();
    for (const p of paths) { const buf = await (await fetch(p)).arrayBuffer(); dt.items.add(new File([buf], p.split('/').pop())); }
    const t = document.getElementById('app');
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  }, { paths, x, y });
}
// Screen rect of the rendered canvas — mouse input needs screen coords, and the item's
// x/y are BOARD coords which no longer match the screen once the camera has zoomed/panned.
const pageCentre = async () => (await facts()).canvasBox;

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');

await checkpoint('1-pdf-dropped', 'Is a white PDF page on the board with a small dark page indicator in its TOP-RIGHT reading "1 / 3" with ‹ and › arrows?', 'page 1, label "1 / 3", prev disabled', async () => {
  await dropFiles(['/fixtures/three-pages-text.pdf'], 200, 200);
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.trim().length > 0, null, { timeout: 10000 });
});

await checkpoint('2-next-button', 'Does the page indicator now read "2 / 3"? Is the page content different from before?', 'page 2, label "2 / 3"', async () => {
  // Controls sit top-right; click the › button.
  await page.evaluate(() => document.querySelector('.pdf-next').click());
});

await checkpoint('3-label-to-input', 'After clicking the "2 / 3" text: has it turned into a small text input showing "2"?', 'editing, inputValue 2', async () => {
  await page.evaluate(() => document.querySelector('.pdf-label').click());
  await sleep(100);
});

await checkpoint('4-input-jump', 'After typing 1 and pressing Enter: does the indicator read "1 / 3"?', 'page 1, not editing', async () => {
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
});

await checkpoint('5-input-clamp', 'After clicking the label, typing 99 and Enter: is the page clamped to 3 / 3 (not blank or broken)?', 'page 3 (clamped)', async () => {
  await page.evaluate(() => document.querySelector('.pdf-label').click());
  await sleep(100);
  await page.keyboard.type('99');
  await page.keyboard.press('Enter');
});

await checkpoint('6-input-escape-cancels', 'After clicking the label, typing 1 then Escape: does the indicator still read "3 / 3" and is the input gone?', 'page 3, not editing', async () => {
  await page.evaluate(() => document.querySelector('.pdf-label').click());
  await sleep(100);
  await page.keyboard.type('1');
  await page.keyboard.press('Escape');
});

await checkpoint('7-wheel-board-zooms', 'In BOARD mode, scrolling the wheel over the PDF: did the board zoom (the page got bigger) and the page number stay at 3?', 'page still 3, canvas bigger', async () => {
  ctx_boardZoomBefore = (await facts()).canvasBox;
  const it = await pageCentre();
  await page.mouse.move(it.x + it.w / 2, it.y + it.h / 2);
  await page.mouse.wheel(0, -200);
  await sleep(250);
});

await checkpoint('8-interact-textlayer', 'After double-clicking the PDF (currently the scanned/no-text page): does the badge read INTERACT, and is the hint "No selectable text on this page." shown at the bottom of the page?', 'INTERACT, hint shown, 0 spans', async () => {
  const c = await pageCentre();
  await page.mouse.dblclick(c.x + c.w / 2, c.y + c.h * 0.4);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelector('.item-pdf-nohint'), null, { timeout: 8000 });
});

await checkpoint('9-wheel-interact-flips', 'With the badge still INTERACT, scrolling the wheel UP over the PDF: does the page indicator change to 2 / 3 and does the board NOT zoom (canvas same size)?', 'page 2, canvas same size', async () => {
  ctx_interactCanvasBefore = (await facts()).canvasBox;
  const c = await pageCentre();
  await page.mouse.move(c.x + c.w / 2, c.y + c.h * 0.4);
  await page.mouse.wheel(0, -120); // wheel up = previous page
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('2'), null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 6000 });
});

await checkpoint('9b-wheel-interact-forward', 'Scrolling the wheel DOWN over the PDF: does the indicator change to 3 / 3, and is the "No selectable text on this page" hint shown?', 'page 3, hint shown', async () => {
  const c = await pageCentre();
  await page.mouse.move(c.x + c.w / 2, c.y + c.h * 0.4);
  await page.mouse.wheel(0, 120); // wheel down = next page
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('3'), null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelector('.item-pdf-nohint'), null, { timeout: 6000 });
});

// Back to page 2 (has text) for the selection test.
await page.evaluate(() => document.querySelector('.pdf-prev').click());
await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 6000 });

await checkpoint('10-text-select', 'Is a full sentence of text on the page visibly SELECTED (highlighted in blue)? What does the selected text say?', 'selection == first span text', async () => {
  // Drag across the FIRST span only: press INSIDE the span (a press on the canvas under
  // it anchors a selection that is not text), sweep to its end. Screen coordinates.
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, text: el.textContent }; }));
  if (!boxes.length) throw new Error('no text spans to select');
  const first = boxes[0];
  ctx_spanTexts = boxes.map((b) => b.text);
  const y = first.y + first.h / 2;
  await page.mouse.move(first.x + 4, y);
  await page.mouse.down();
  await page.mouse.move(first.x + first.w - 4, y, { steps: 10 });
  await page.mouse.up();
  ctx_selection = await page.evaluate(() => window.getSelection().toString());
});

await checkpoint('10b-select-two-lines', 'Drag from the first sentence to the second. NOTE: two separate lines may or may not both select — report which. (DOM records the exact selection.)', 'records selection (single- or multi-line)', async () => {
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, text: el.textContent }; }));
  const a = boxes[0], b = boxes[boxes.length - 1];
  await page.mouse.move(a.x + 4, a.y + a.h / 2);
  await page.mouse.down();
  // Sweep to the end of line 1, back to the start of the column, then along line 2 —
  // a path a real pointer takes; a straight diagonal leaves the text between lines.
  await page.mouse.move(a.x + a.w - 4, a.y + a.h / 2, { steps: 6 });
  await page.mouse.move(a.x + 4, a.y + a.h + 2, { steps: 4 });
  await page.mouse.move(b.x + b.w - 4, b.y + b.h / 2, { steps: 8 });
  await page.mouse.up();
  ctx_selection2 = await page.evaluate(() => window.getSelection().toString());
});

await checkpoint('10c-board-mode-not-selectable', 'After a click on empty board the badge reads BOARD. Drag across where the text was: is NOTHING selected and no text layer present?', 'textLayer gone, selection ""', async () => {
  await page.mouse.click(60, 740);
  await sleep(150);
  const c = await pageCentre();
  await page.mouse.move(c.x + 80, c.y + 120);
  await page.mouse.down();
  await page.mouse.move(c.x + c.w - 80, c.y + 180, { steps: 10 });
  await page.mouse.up();
  ctx_selection3 = await page.evaluate(() => ({ sel: window.getSelection().toString(), textLayer: !!document.querySelector('.item-pdf .textLayer'), interact: document.documentElement.dataset.interact }));
});

await checkpoint('11-exit-interact-removes-textlayer', 'Is the badge BOARD? (DOM: is the text layer gone and does elementFromPoint over the page return the shield?)', 'BOARD, textLayer null, shield on top', async () => {
  ctx_shieldTop = await page.evaluate(() => {
    const c = document.querySelector('.item-pdf-canvas').getBoundingClientRect();
    // Left third / upper third of the page: over the canvas, clear of the rail (right).
    const x = c.left + c.width * 0.25, y = c.top + c.height * 0.25;
    const el = document.elementFromPoint(x, y);
    return { textLayerGone: !document.querySelector('.item-pdf .textLayer'), top: el?.className, probed: [Math.round(x), Math.round(y)] };
  });
});

await checkpoint('12-ctrl-pagedown-key', 'Select the PDF (single click) and press Ctrl+PageDown: does the indicator read 3 / 3?', 'page 3', async () => {
  const it = await pageCentre();
  await page.mouse.click(it.x + it.w / 2, it.y + it.h * 0.4);
  await sleep(100);
  await page.keyboard.press('Control+PageDown');
});

writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, serverLog, ctx_boardZoomBefore, ctx_interactCanvasBefore, ctx_selection, ctx_selection2, ctx_selection3, ctx_shieldTop, ctx_spanTexts }, null, 2));
await browser.close();
server.kill();
console.log(`\n${report.filter((r) => !r.error).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
for (const r of report) {
  const f = r.facts; if (!f) continue;
  console.log(`  ${r.name}: page=${f.page} label="${f.label}" editing=${f.editing} spans=${f.textLayer?.spans ?? '-'} tl=${JSON.stringify(f.textLayer?.box)} canvas=${JSON.stringify(f.canvasBox)} hist=${f.history.slice(-2)}`);
}
console.log(`  boardZoom canvas before=${JSON.stringify(ctx_boardZoomBefore)} | interact canvas before=${JSON.stringify(ctx_interactCanvasBefore)}`);
console.log(`  selection1="${ctx_selection}"\n  selection2="${ctx_selection2}"\n  selection3(board)=${JSON.stringify(ctx_selection3)}\n  spanTexts=${JSON.stringify(ctx_spanTexts)}\n  shield=${JSON.stringify(ctx_shieldTop)}`);
if (consoleErrors.length) console.log(consoleErrors.join('\n'));
process.exit(report.some((r) => !r.pass) ? 1 : 0);
