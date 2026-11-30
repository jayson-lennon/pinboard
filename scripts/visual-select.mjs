// Text-selection driver: real-world drags on a WRAPPED paragraph (6 lines, 11px spans on
// a 14px pitch — gaps between lines), in INTERACT. Each checkpoint asserts the exact text
// the drag should select. Screenshots + DOM facts to .visual/.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
// Share .visual with the other drivers but never wipe it: this one is run alongside them.
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];

const proj = join(out, 'project-select'); // own project dir so other drivers' state is untouched
rmSync(proj, { recursive: true, force: true });
mkdirSync(join(proj, 'build'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css', 'pdf.worker.min.mjs']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));
mkdirSync(join(proj, 'fixtures'), { recursive: true });
copyFileSync(join(root, 'test/fixtures/wrapped-paragraph.pdf'), join(proj, 'fixtures/wrapped-paragraph.pdf'));

const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: 'ignore' });
await waitFor(`http://127.0.0.1:${port}/`, 8000);

const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
// No 404 filter on purpose: a 404 IS a failure (see DIVERGENCES D-16).
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

async function shot(name) {
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-sel-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}
async function checkpoint(name, question, expected, actions) {
  const ctx = { name, question, expected };
  try { await actions(ctx); await sleep(120); ctx.file = await shot(name); ctx.pass = true; }
  catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');
await page.evaluate(async () => {
  const dt = new DataTransfer();
  const buf = await (await fetch('/fixtures/wrapped-paragraph.pdf')).arrayBuffer();
  dt.items.add(new File([buf], 'wrapped-paragraph.pdf'));
  document.getElementById('app').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 150, clientY: 80 }));
});
await page.waitForFunction(() => document.querySelector('.item-pdf-canvas')?.style.width, null, { timeout: 10000 });
await sleep(400);
// Zoom out so the whole page (and every drag end) is inside the viewport and clear of the rail.
await page.evaluate(() => { const { board } = document.getElementById('app').__pinboard; board.camera.scale = 0.85; board.camera.x = 10; board.camera.y = 10; board.applyCamera(); });
await sleep(150);
{
  const c = await page.evaluate(() => { const r = document.querySelector('.item-pdf-canvas').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await page.mouse.dblclick(c.x + c.w * 0.5, c.y + c.h * 0.5);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length >= 6, null, { timeout: 8000 });
  await sleep(200);
}

// The six wrapped lines, as pdf.js lays them out.
const L = await page.evaluate(() => [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { text: el.textContent, x: r.left, y: r.top, w: r.width, h: r.height }; }));
if (L.length !== 6) throw new Error('fixture should have 6 wrapped lines, got ' + L.length);
const mid = (i) => L[i].y + L[i].h / 2;

// A drag, then the selected text (cleared afterwards so the next drag starts clean).
async function drag(x0, y0, x1, y1, steps = 14) {
  await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps }); await page.mouse.up();
  await sleep(60);
  const text = await page.evaluate(() => window.getSelection().toString());
  const phantom = await page.evaluate(() => {
    const s = window.getSelection(); if (!s.rangeCount) return 0;
    const bands = [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => el.getBoundingClientRect());
    // A real selection rect overlaps some text line's vertical band. The sentinel leaks
    // rects that are tall, zero-width and sit BETWEEN bands (e.g. [200,97,0,18]).
    // The browser emits one zero-width rect per LINE BREAK in a multi-line selection;
    // that many are legitimate. Anything beyond is a leak (the old sentinel bug).
    const breaks = s.toString().split('\n').length - 1;
    const phantom = [...s.getRangeAt(0).getClientRects()].filter((r) => r.width < 1 && !bands.some((b) => r.top < b.bottom && r.bottom > b.top)).length;
    return Math.max(0, phantom - breaks);
  });
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await sleep(30);
  return { text, phantom };
}
const expectText = (ctx, got, want) => {
  ctx.selected = got.text; ctx.phantom = got.phantom;
  if (got.text !== want) throw new Error(`selected ${JSON.stringify(got.text)} (phantom rects: ${got.phantom}), expected ${JSON.stringify(want)}`);
};

// Characters at an x-offset are not predictable from the string alone, so for partial
// lines we assert the START and END anchors (which line, which end) rather than guess
// the exact glyph — and that the selection is non-empty and single-line.
const singleLine = (ctx, got, lineIdx, startsNear, endsNear) => {
  ctx.selected = got.text; ctx.phantom = got.phantom;
  const lines = got.text.split('\n');
  if (lines.length !== 1) throw new Error(`expected a single line, got ${lines.length}: ${JSON.stringify(got.text)}`);
  if (!got.text.length) throw new Error('nothing selected');
  const want = L[lineIdx].text;
  if (!want.includes(got.text)) throw new Error(`selection ${JSON.stringify(got.text)} is not part of line ${lineIdx + 1}`);
  const i = want.indexOf(got.text);
  if (startsNear === 'start' && i > 3) throw new Error(`should start at the line start, starts at ${i}`);
  if (typeof startsNear === 'number' && i > startsNear) throw new Error(`should start within the first ${startsNear} chars, starts at ${i}`);
  if (endsNear === 'end' && i + got.text.length < want.length - 3) throw new Error('should reach the line end');
  if (got.phantom) throw new Error(`${got.phantom} zero-width rects in the selection`);
};

await checkpoint('1-whole-line', 'Drag from just inside the left of line 3 to just inside its right: is EXACTLY line 3 selected, whole?', 'line 3 verbatim', async (ctx) => {
  expectText(ctx, await drag(L[2].x + 1, mid(2), L[2].x + L[2].w - 1, mid(2)), L[2].text);
});
await checkpoint('2-slow-single-line', 'A SLOW drag across line 2 (60 steps): is line 2 selected (it used to collapse to nothing)?', 'line 2, start..end', async (ctx) => {
  singleLine(ctx, await drag(L[1].x + 2, mid(1), L[1].x + L[1].w - 2, mid(1), 60), 1, 'start', 'end');
});
await checkpoint('3-start-above-first-line', 'Press 2px ABOVE line 1 and drag to the end of line 1: does it select line 1 from its start?', 'line 1, start..end', async (ctx) => {
  singleLine(ctx, await drag(L[0].x + 20, L[0].y - 2, L[0].x + L[0].w - 2, mid(0)), 0, 8, 'end');
});
await checkpoint('4-start-in-gap', 'Press in the sliver of empty space between lines 1 and 2 (the DOM reports the textbox there, not a span — this used to select NOTHING) and drag to the end of line 2: does it select the rest of line 1 and all of line 2?', 'two lines: tail of line 1 + all of line 2', async (ctx) => {
  // Hit-testing between the lines: line 1's span owns down to its ink bottom; the
  // browser gives line 2's span everything from ~2px ABOVE its ink top (line box).
  // Between them is a ~0.5px sliver that is genuinely empty (elementFromPoint = the
  // textbox). That sliver is the real "started in a gap" case; it used to collapse.
  const gapY = await page.evaluate(([s0, s1]) => { for (let y = s0.y + s0.h; y < s1.y; y += 0.25) { const el = document.elementFromPoint(s0.x + 20, y); if (!el?.closest?.('.textLayer span')) return y; } return null; }, [L[0], L[1]]);
  ctx.gapY = gapY;
  if (gapY === null) throw new Error('no empty sliver found between lines 1 and 2');
  const got = await drag(L[0].x + 20, gapY, L[1].x + L[1].w - 2, mid(1));
  ctx.selected = got.text; ctx.phantom = got.phantom;
  if (!got.text.length) throw new Error('nothing selected (the old collapse)');
  // A press equidistant between two lines belongs to the line ABOVE (documented rule in
  // nearestTextRange), so this selects the rest of line 1 plus all of line 2.
  const lines = got.text.split('\n');
  if (lines.length !== 2) throw new Error(`expected 2 lines (tail of line 1 + line 2), got ${lines.length}: ${JSON.stringify(got.text)}`);
  if (!L[0].text.includes(lines[0])) throw new Error('first line of the selection is not part of line 1');
  if (lines[1] !== L[1].text.trim()) throw new Error(`second line should be all of line 2: ${JSON.stringify(lines[1])}`);
  if (got.phantom) throw new Error(`${got.phantom} phantom rects`);
});
await checkpoint('5-diagonal-three-lines', 'Drag diagonally from inside line 1 to the right end of line 3: are exactly lines 1-3 selected (partial first, full middle, partial last)?', '3 lines', async (ctx) => {
  const got = await drag(L[0].x + 20, mid(0), L[2].x + L[2].w - 20, mid(2));
  ctx.selected = got.text; ctx.phantom = got.phantom;
  const lines = got.text.split('\n');
  if (lines.length !== 3) throw new Error(`expected 3 lines, got ${lines.length}: ${JSON.stringify(got.text)}`);
  if (lines[1] !== L[1].text) throw new Error(`middle line should be complete: ${JSON.stringify(lines[1])}`);
  if (got.phantom) throw new Error(`${got.phantom} phantom rects`);
});
await checkpoint('6-end-below-last-line', 'Drag from inside line 1 to 1px BELOW line 6 (past the text): does it select through the END of line 6 (the anchor used to flip to 3 characters)?', 'lines 1-6 to the very end', async (ctx) => {
  const got = await drag(L[0].x + 20, mid(0), L[5].x + L[5].w - 1, L[5].y + L[5].h + 1);
  ctx.selected = got.text; ctx.phantom = got.phantom;
  if (!got.text.endsWith(L[5].text.trim().slice(-8))) throw new Error(`should end at the end of line 6, ends with ${JSON.stringify(got.text.slice(-20))}`);
  if (got.text.split('\n').length !== 6) throw new Error('should span 6 lines');
});
await checkpoint('7-whole-paragraph', 'Drag from above line 1 to below line 6: is the WHOLE paragraph selected?', 'all 6 lines, start to end', async (ctx) => {
  const got = await drag(L[0].x + 5, L[0].y - 3, L[5].x + L[5].w - 5, L[5].y + L[5].h + 3);
  ctx.selected = got.text;
  const want = L.map((l) => l.text).join('\n');
  if (got.text.trim() !== want.trim()) throw new Error(`whole paragraph mismatch:\n got ${JSON.stringify(got.text)}\nwant ${JSON.stringify(want)}`);
});
await checkpoint('8-reverse-drag', 'Drag BACKWARDS from the right end of line 3 to inside line 1: is the same range selected as dragging forward?', '3 lines', async (ctx) => {
  const got = await drag(L[2].x + L[2].w - 20, mid(2), L[0].x + 20, mid(0));
  ctx.selected = got.text; ctx.phantom = got.phantom;
  if (got.text.split('\n').length !== 3) throw new Error(`expected 3 lines, got ${got.text.split('\n').length}`);
  if (!got.text.includes(L[1].text)) throw new Error('middle line not complete');
});
await checkpoint('9-partial-line', 'Drag across the MIDDLE of line 4 only: is a single partial run of line 4 selected?', 'one partial line', async (ctx) => {
  singleLine(ctx, await drag(L[3].x + 80, mid(3), L[3].x + 200, mid(3)), 3, 'mid', 'mid');
});
await checkpoint('10-repeat-consistency', 'Repeat the exact same whole-line drag 10 times: does EVERY attempt select line 5 verbatim?', '10/10', async (ctx) => {
  const results = [];
  for (let i = 0; i < 10; i++) results.push((await drag(L[4].x + 1, mid(4), L[4].x + L[4].w - 1, mid(4))).text);
  ctx.results = results.map((t) => t === L[4].text);
  const bad = results.filter((t) => t !== L[4].text);
  if (bad.length) throw new Error(`${bad.length}/10 attempts wrong: ${JSON.stringify(bad[0])}`);
});

await browser.close();
server.kill();
const ok = report.every((c) => c.pass) && consoleErrors.length === 0;
writeFileSync(join(out, 'report-select.json'), JSON.stringify({ report, consoleErrors }, null, 2));
console.log(`${report.filter((c) => c.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
console.log(`  SEL: ${JSON.stringify(report.map((c) => [c.name, c.pass, (c.selected ?? '').slice(0, 50)]))}`);
process.exit(ok ? 0 : 1);
