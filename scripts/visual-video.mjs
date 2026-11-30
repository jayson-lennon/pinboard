// Video marks + remaining item behaviors: rotation, Alt-hold shield, z-order, nudge, duplicate.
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
for (const f of ['six-seconds.mp4', 'checker.png']) copyFileSync(join(root, 'test/fixtures', f), join(proj, 'fixtures', f));

const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stderr.on('data', (d) => { serverLog += d; });
await waitFor(`http://127.0.0.1:${port}/`, 8000);
const rangeRequests = [];
let ctx_video, ctx_during;

const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));
page.on('response', async (r) => { if (/six-seconds\.mp4/.test(r.url())) rangeRequests.push(`${r.status()} ${r.request().headers()['range'] || '-'}`); });

async function shot(name) {
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}
const facts = () => page.evaluate(() => {
  const { store, board } = document.getElementById('app').__pinboard;
  const vids = store.tab.items.filter((i) => i.type === 'video');
  const v = vids[0];
  const el = v && board.views.get(v.id)?.video;
  return {
    mode: document.querySelector('.status-mode')?.textContent,
    items: store.tab.items.map((i) => ({ type: i.type, id: i.id, x: Math.round(i.x), y: Math.round(i.y), w: Math.round(i.w), h: Math.round(i.h), rot: Math.round(i.rotation), start: i.start, end: i.end, page: i.page })),
    selected: [...board.selected],
    interacted: board.interacted,
    hoverInteract: board.hoverInteract,
    video: el ? { currentTime: el.currentTime, paused: el.paused, controls: el.controls, readyState: el.readyState, duration: el.duration } : null,
    history: store.history.stack.map((c) => c.label),
    toast: document.querySelector('.toast')?.textContent || null,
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
const vidState = async () => (await facts()).video;

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');

await checkpoint('1-video-dropped', 'Is there a video item (colour-bar test pattern with a timecode "T= 00:00:0x.xxx" in its top-left) on the board? What does the badge read?', 'video present, BOARD', async () => {
  await dropFiles(['/fixtures/six-seconds.mp4'], 200, 150);
  await sleep(1500);
  await page.mouse.click(200, 150); // select it
  // Wait for metadata so seeking works.
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
});

await checkpoint('2-scrub-no-mark', 'Has the timecode in the video advanced to roughly 2 seconds? Is the item still selected? (The start/end marks must NOT have changed just from scrubbing.)', 'currentTime≈2, marks 0/null', async () => {
  await page.evaluate(() => { document.querySelector('video').currentTime = 2; });
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 2) < 0.1);
});

await checkpoint('3-home-sets-start', 'Has a toast appeared at the bottom saying "start mark: 2.00s" (or similar)? Has the timecode advanced to roughly 4 seconds?', 'start=2, end=null, scrubbed to 4', async () => {
  await page.keyboard.press('Home');
  await sleep(100);
  await page.evaluate(() => { document.querySelector('video').currentTime = 4; });
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 4) < 0.1);
});

await checkpoint('4-end-sets-end', 'Has a toast appeared saying "end mark: 4.00s" (or similar)?', 'start=2, end=4', async () => {
  await page.keyboard.press('End');
});

await checkpoint('5-play', 'Is the video PLAYING (timecode advancing, roughly between 2.0s and 4.0s)? Is the video item still selected?', 'playing, currentTime in [2,4)', async () => {
  await page.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 2; return v.play(); });
  await sleep(600);
  ctx_video = await vidState();
});

await checkpoint('6-stopped-at-end', 'Has the video STOPPED (paused) and is its timecode back near the START mark (≈2.0s), NOT past 4.0s?', 'paused, currentTime≈2 (returned to start)', async () => {
  await sleep(2600); // 2s of range + margin
  ctx_video = await vidState();
});

await checkpoint('7-clear-marks', 'Has the toast said something about clearing, and are the marks back to 0 / none?', 'start=0, end=null', async () => {
  await page.keyboard.press('Shift+Home');
});

await checkpoint('8-interact-dblclick-video', 'Does the badge read INTERACT (amber)? Does the video item have an amber outline and show native video controls (a play button / scrubber bar at its bottom)?', 'INTERACT, controls=true', async () => {
  const f = await facts(); const v = f.items.find((i) => i.type === 'video');
  await page.mouse.dblclick(v.x + v.w / 2, v.y + v.h / 2);
});

await checkpoint('9-alt-hold-other-item', 'After holding Alt over the checkerboard: is the checkerboard outlined amber while held, and does the badge read INTERACT? Then after releasing Alt and moving away, is the amber outline gone?', 'hoverInteract set then cleared', async () => {
  await dropFiles(['/fixtures/checker.png'], 700, 500);
  await sleep(600);
  const f = await facts(); const c = f.items.find((i) => i.type === 'image');
  await page.mouse.move(c.x + 40, c.y + 40);
  await page.keyboard.down('Alt');
  await page.mouse.move(c.x + 41, c.y + 41);
  await sleep(150);
  ctx_during = await facts();
  await page.keyboard.up('Alt');
  await page.mouse.move(60, 700);
  await sleep(100);
});

await checkpoint('10-rotate', 'Is the checkerboard item rotated (tilted) compared to before? Roughly how many degrees?', 'rotation ≈ 45', async () => {
  const f = await facts(); const c = f.items.find((i) => i.type === 'image');
  await page.mouse.click(c.x + 40, c.y + 40); // select
  await sleep(100);
  // rotation grip sits 26px above the top-centre of the item (unrotated)
  const cx = c.x + c.w / 2, cy = c.y - 26;
  await page.mouse.move(cx, cy); await page.mouse.down();
  await page.mouse.move(cx + 80, cy - 10, { steps: 8 }); await page.mouse.up();
});

await checkpoint('11-nudge-duplicate-zorder', 'Are there now TWO checkerboard items (one rotated, one copy offset down-right)? Is the copy selected?', '2 images, copy selected', async () => {
  await page.keyboard.press('Control+d');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
});

await checkpoint('12-persist', 'After reload: are the video (with marks 0/none) and both checkerboards (one rotated) still present, same positions? Badge BOARD?', 'persisted', async () => {
  await sleep(1300);
  await page.reload();
  await page.waitForSelector('.status-mode');
  await sleep(1200);
});

const finalBoard = JSON.parse(readFileSync(join(proj, 'board.json'), 'utf8'));
writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, serverLog, board: finalBoard, rangeRequests, ctx_video, ctx_during }, null, 2));
await browser.close();
server.kill();
console.log(`\n${report.filter((r) => r.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}; range requests: ${rangeRequests.length}`);
if (consoleErrors.length) console.log(consoleErrors.join('\n'));
process.exit(report.some((r) => !r.pass) ? 1 : 0);
