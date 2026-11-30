// Drawing layer visual driver: strokes above items, tools, eraser, unified undo/redo.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];

const proj = join(out, 'project');
mkdirSync(join(proj, 'build'), { recursive: true });
cpSync(join(root, 'build/pdfjs'), join(proj, 'build', 'pdfjs'), { recursive: true });
cpSync(join(root, 'build/themes'), join(proj, 'build', 'themes'), { recursive: true });
// TextMate palettes are lazy esbuild chunks (src/tm-registry.generated.js): the bundle imports
// them from build/chunks/ on demand, so a project without this folder 404s on the first code item.
cpSync(join(root, 'build/chunks'), join(proj, 'build', 'chunks'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));
mkdirSync(join(proj, 'media'), { recursive: true });
mkdirSync(join(proj, 'fixtures'), { recursive: true });
for (const f of ['checker.png', 'widget.html']) copyFileSync(join(root, 'test/fixtures', f), join(proj, 'fixtures', f));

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
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}
const facts = () => page.evaluate(() => {
  const { store, draw } = document.getElementById('app').__pinboard;
  return {
    mode: document.querySelector('.status-mode')?.textContent,
    modeColor: getComputedStyle(document.querySelector('.status-mode')).backgroundColor,
    strokes: store.tab.strokes.map((s) => ({ tool: s.tool, color: s.color, width: s.width, n: s.points.length / 2, pts: s.points.map((v) => Math.round(v)) })),
    konvaNodes: draw.layer.getChildren().length,
    items: store.tab.items.map((i) => ({ type: i.type, x: Math.round(i.x), y: Math.round(i.y), w: i.w, h: i.h })),
    history: store.history.stack.map((c) => c.label),
    canUndo: store.history.canUndo, canRedo: store.history.canRedo,
    stageListening: draw.stage.listening(),
    stagePE: draw.stage.container().style.pointerEvents,
    activeTool: document.querySelector('.tool-btn.active')?.dataset.tool,
    strokeVar: getComputedStyle(document.documentElement).getPropertyValue('--stroke').trim(),
  };
});
async function checkpoint(name, question, expected, actions) {
  const ctx = { name, question, expected };
  try { await actions(ctx); await sleep(400); ctx.file = await shot(name); ctx.facts = await facts(); ctx.pass = true; }
  catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}
async function dropFiles(paths, x, y) {
  await page.evaluate(async ({ paths, x, y }) => {
    const dt = new DataTransfer();
    for (const p of paths) {
      const buf = await (await fetch(p)).arrayBuffer();
      dt.items.add(new File([buf], p.split('/').pop()));
    }
    const t = document.getElementById('app');
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  }, { paths, x, y });
}
async function dragLine(x0, y0, x1, y1, steps = 10) {
  await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps }); await page.mouse.up();
}

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');

await checkpoint('1-two-items', 'Are two items visible: a grey checkerboard on the left and a white HTML page with a green circle on the right? Is the status badge BOARD (grey)?', '2 items, BOARD', async () => {
  await dropFiles(['/fixtures/checker.png'], 160, 200);
  await sleep(500);
  await dropFiles(['/fixtures/widget.html'], 620, 200);
  await sleep(800);
  await page.keyboard.press('Escape');
  await page.mouse.click(60, 700); // deselect
});

await checkpoint('2-arrow-tool', 'What does the status badge read, and what colour is its background? Is the Arrow tool button highlighted in the top toolbar? Is the cursor/selection gone from the items?', 'DRAW · arrow, red badge', async () => {
  await page.keyboard.press('a');
});

await checkpoint('3-arrow-drawn', 'Is there a red arrow drawn ON TOP of both items, going from the left item to the right item, with an arrowhead at its right end? Are the items still visible underneath it (not hidden)?', '1 arrow stroke, above items', async () => {
  await dragLine(220, 260, 1000, 560);
});

await checkpoint('4-freehand', 'In addition to the arrow, is there a second red stroke — a hand-drawn wavy/scribble line — drawn on top of the items? What does the badge read?', '2 strokes, DRAW · freehand', async () => {
  await page.keyboard.press('p');
  await page.mouse.move(300, 420); await page.mouse.down();
  for (let i = 0; i < 24; i++) await page.mouse.move(300 + i * 22, 420 + Math.sin(i / 2) * 35);
  await page.mouse.up();
});

await checkpoint('5-rect-shift', 'Is there a third stroke: a red SQUARE outline (equal width and height, not a stretched rectangle)? What does the badge read?', 'square, DRAW · rect', async () => {
  await page.keyboard.press('r');
  await page.keyboard.down('Shift');
  await dragLine(180, 460, 480, 620);  // 300x160 drag → Shift constrains to a fully visible 300x300 square
  await page.keyboard.up('Shift');
});

await checkpoint('6-ellipse', 'Is there a fourth stroke: a red ELLIPSE (oval) outline? How many strokes total are visible?', 'ellipse, 4 strokes', async () => {
  await page.keyboard.press('o');
  await dragLine(760, 560, 1060, 700);
});

await checkpoint('7-select-tool', 'What does the badge read now (BOARD/DRAW)? Are the strokes still visible? If you click an item now, would it select it?', 'BOARD, strokes intact, stage not listening', async () => {
  await page.keyboard.press('v');
  await page.mouse.click(170, 210);
});

await checkpoint('8-select-over-strokes', 'Is the checkerboard item selected (blue outline + handles)? Are the strokes STILL drawn over it?', 'item selectable with strokes above', async () => {
});

await checkpoint('9-eraser', 'The arrow that previously went from the left item to the right item — is it GONE? Are the other strokes (scribble, square, ellipse) still there?', 'arrow erased, 3 strokes remain', async () => {
  await page.keyboard.press('e');
  await page.mouse.click(600, 410); // mid-point of the arrow (220,260)→(1000,560)
});

await checkpoint('10-undo-stroke-then-item', 'After Ctrl+Z twice: is the arrow BACK, and has the checkerboard item MOVED compared to before (back to where it was before the drag)?', 'history interleaves strokes and items', async () => {
  await page.keyboard.press('v');
  await page.mouse.click(170, 210);
  await page.mouse.move(200, 250); await page.mouse.down(); await page.mouse.move(260, 300, { steps: 5 }); await page.mouse.up(); // move item
  await page.keyboard.press('p');
  await dragLine(700, 150, 900, 180); // a new short line
  await page.keyboard.press('Control+z'); // undo the new line
  await page.keyboard.press('Control+z'); // undo the item move
});

await checkpoint('11-redo', 'After Ctrl+Shift+Z: is the checkerboard item moved again (down-right)?', 'redo re-applies item move', async () => {
  await page.keyboard.press('Control+Shift+z');
});

await checkpoint('12-reload-strokes', 'Are the strokes still visible after reload (arrow back, scribble, square, ellipse)? Does the badge read BOARD?', 'strokes persisted', async () => {
  await page.keyboard.press('v');
  await sleep(1300);
  await page.reload();
  await page.waitForSelector('.status-mode');
  await sleep(900);
});

const finalBoard = JSON.parse(readFileSync(join(proj, 'board.json'), 'utf8'));
writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, serverLog, board: finalBoard }, null, 2));
await browser.close();
server.kill();
console.log(`\n${report.filter((r) => r.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
if (consoleErrors.length) console.log(consoleErrors.join('\n'));
process.exit(report.some((r) => !r.pass) ? 1 : 0);
