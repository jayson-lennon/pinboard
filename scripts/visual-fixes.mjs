// Phase 1 bug-fix driver: tab-switch ghost, INTERACT handoff + click-inside, rotation pivot.
// Each checkpoint records DOM facts; screenshots go to .visual/ for the image model.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
let ctx_dedupe = null;
let mediaBefore = 0;

const proj = join(out, 'project');
mkdirSync(join(proj, 'build'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css', 'pdf.worker.min.mjs']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));
mkdirSync(join(proj, 'media'), { recursive: true });
mkdirSync(join(proj, 'fixtures'), { recursive: true });
for (const f of ['six-seconds.mp4', 'checker.png']) copyFileSync(join(root, 'test/fixtures', f), join(proj, 'fixtures', f));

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
  // Checkpoint names already start with their number ("3-ghost-check…"); don't double it.
  const file = join(out, `${name.replace(/^(\d+)-/, (_, n) => n.padStart(2, '0') + '-')}.png`);
  await page.screenshot({ path: file });
  return file;
}
const facts = () => page.evaluate(() => {
  const { store, board } = document.getElementById('app').__pinboard;
  const layer = document.getElementById('item-layer');
  const wrappers = [...layer.querySelectorAll(':scope > .item')];
  const centre = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const v = store.tab.items.find((i) => i.type === 'video');
  const vel = v && board.views.get(v.id)?.video;
  return {
    mode: document.querySelector('.status-mode')?.textContent,
    tabIndex: store.board.currentTab,
    tabName: store.tab.name,
    modelItems: store.tab.items.length,
    domItems: wrappers.length,
    domIds: wrappers.map((w) => w.dataset.id),
    modelIds: store.tab.items.map((i) => i.id),
    selected: [...board.selected],
    interacted: board.interacted,
    video: vel ? { controls: vel.controls, paused: vel.paused, currentTime: vel.currentTime, readyState: vel.readyState } : null,
    centres: Object.fromEntries(store.tab.items.map((i) => {
      const w = layer.querySelector(`:scope > .item[data-id="${i.id}"]`);
      return [i.id, w ? centre(w) : null];
    })),
    items: store.tab.items.map((i) => ({ id: i.id, type: i.type, x: Math.round(i.x), y: Math.round(i.y), w: Math.round(i.w), h: Math.round(i.h), rot: Math.round(i.rotation) })),
    history: store.history.stack.map((c) => c.label),
    tabs: store.board.tabs.map((t) => ({ name: t.name, items: t.items.length, strokes: t.strokes.length, cam: { ...t.camera } })),
    boardBg: (() => { const s = getComputedStyle(document.getElementById('board')); return { size: s.backgroundSize, pos: s.backgroundPosition, image: s.backgroundImage.slice(0, 40) }; })(),
    replay: (() => { const b = document.querySelector('.item-video-replay'); return b ? { display: getComputedStyle(b).display, playing: b.classList.contains('playing') } : null; })(),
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

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');

await checkpoint('1-two-tabs-populated', 'Are there a checkerboard image on the left and a video (colour bars) on the right?', 'tab 0 has image, tab 1 has video', async () => {
  await dropFiles(['/fixtures/checker.png'], 200, 200);
  await sleep(600);
  await page.keyboard.press('n');
  await sleep(200);
  await dropFiles(['/fixtures/six-seconds.mp4'], 700, 200);
  await sleep(1500);
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
});

await checkpoint('2-ghost-check-switch-back', 'Is ONLY the checkerboard visible (no video / colour bars anywhere on screen)?', 'domItems == modelItems == 1', async () => {
  await page.keyboard.press('PageUp');
});

await checkpoint('3-ghost-check-switch-forward', 'Is ONLY the video (colour bars) visible (no checkerboard anywhere)?', 'domItems == modelItems == 1', async () => {
  await page.keyboard.press('PageDown');
});

// Ghost check that bites: video is async-mounted. Switch AWAY and BACK quickly so the
// view is mid-mount when the switch lands.
await checkpoint('4-ghost-check-rapid', 'After switching tabs twice quickly: is ONLY the checkerboard visible?', 'domItems == modelItems == 1', async () => {
  await page.keyboard.press('PageUp'); await page.keyboard.press('PageDown'); await page.keyboard.press('PageUp');
  await sleep(900);
});

await checkpoint('5-interact-dblclick', 'Does the badge read INTERACT (amber) and does the video show its native play button / scrubber bar?', 'INTERACT, controls=true', async () => {
  await page.keyboard.press('PageDown');
  await sleep(900);
  const f = await facts();
  const v = f.items.find((i) => i.type === 'video');
  await page.mouse.dblclick(v.x + v.w / 2, v.y + v.h / 2);
  await page.waitForFunction(() => document.querySelector('video')?.controls === true, null, { timeout: 4000 });
});

await checkpoint('6-interact-single-click-inside-keeps-mode', 'After a single click INSIDE the video (not a double-click): does the badge STILL read INTERACT with the amber outline?', 'mode INTERACT, interacted set', async () => {
  const f = await facts();
  const v = f.items.find((i) => i.type === 'video');
  await page.mouse.click(v.x + v.w * 0.25, v.y + v.h * 0.25);
});

await checkpoint('7-click-empty-board-exits', 'After a click on empty board (far from items): does the badge read BOARD and is the amber outline gone?', 'mode BOARD, interacted null', async () => {
  await page.mouse.click(60, 700);
});

await checkpoint('8-rotate-centre-fixed', 'Is the checkerboard now rotated (tilted)? Does it look like it spun in place rather than sliding away?', 'centre delta < 1px', async () => {
  await page.keyboard.press('PageUp');
  await sleep(600);
  const f = await facts();
  const c = f.items.find((i) => i.type === 'image');
  await page.mouse.click(c.x + 40, c.y + 40);
  await sleep(100);
  const cx = c.x + c.w / 2, cy = c.y - 26;
  await page.mouse.move(cx, cy); await page.mouse.down();
  await page.mouse.move(cx + 80, cy - 46, { steps: 10 }); await page.mouse.up();
  await sleep(100);
});

await checkpoint('9-rotate-centre-verify', '(DOM fact) Did the item centre stay within 1px while rotating? rot and centre delta are in facts.', 'centre delta < 1px', async () => {
  // nothing; facts captured
});

await checkpoint('10-dedupe-second-drop', 'Is there now a SECOND checkerboard item (offset slightly)? Are both checkerboards visible?', '2 images, same src, media/ count unchanged', async () => {
  mediaBefore = readdirSync(join(proj, 'media')).length;
  // Drop the identical file a second time at a different spot.
  await dropFiles(['/fixtures/checker.png'], 600, 400);
  await sleep(700);
  ctx_dedupe = await page.evaluate(() => {
    const { store } = document.getElementById('app').__pinboard;
    const imgs = store.tab.items.filter((i) => i.type === 'image');
    return { imgs: imgs.map((i) => i.src), n: imgs.length };
  });
});

await checkpoint('11-replay-visible-when-paused', 'Does the video item show a small round ⟳ replay button in its TOP-LEFT corner? (The video is paused.)', 'replay display=block, paused', async () => {
  await page.keyboard.press('PageDown');
  await sleep(900);
});

await checkpoint('12-replay-hidden-when-playing', 'After clicking the ⟳ button: is the video PLAYING (timecode advancing) and is the ⟳ button GONE?', 'replay display=none, playing', async () => {
  const f = await facts();
  const v = f.items.find((i) => i.type === 'video');
  await page.mouse.click(v.x + 19, v.y + 19); // button centre: left 6 + 13
  await sleep(400);
});

await checkpoint('13-duplicate-tab', 'Does the rail now show THREE tabs, the active one named "... (copy)"? Is the video still on screen (the copy)?', '3 tabs, active name ends with (copy), same item count', async () => {
  await page.keyboard.press('Control+Shift+d');
});

await checkpoint('14-undo-duplicate-tab', 'After Ctrl+Z: does the rail show TWO tabs again with no "(copy)" tab?', '2 tabs', async () => {
  await page.keyboard.press('Control+z');
});

await checkpoint('15-grid-scales-with-camera', 'Are the grid lines on the board background DIAGONAL (running at 45 degrees, bottom-left to top-right) rather than a square lattice?', 'bg size == 60*scale', async () => {
  await page.mouse.move(640, 400);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await sleep(200);
});

writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, serverLog, ctx_dedupe }, null, 2));
await browser.close();
server.kill();
// Dedupe fact: the media/ folder of the temp project must hold exactly the same number
// of files as before the second drop of an identical file.
const mediaAfter = readdirSync(join(proj, 'media')).length;
const sameSrc = ctx_dedupe?.imgs.length === 2 && ctx_dedupe.imgs[0] === ctx_dedupe.imgs[1];
console.log(`  dedupe: media/ before=${mediaBefore} after=${mediaAfter} items=${ctx_dedupe?.n} sameSrc=${sameSrc}`);
report.find((r) => r.name === '10-dedupe-second-drop').dedupe = { before: mediaBefore, after: mediaAfter, sameSrc, pass: mediaBefore === mediaAfter && sameSrc };
console.log(`\n${report.filter((r) => !r.error).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
// Rotation check: centre before (checkpoint 7 facts) vs after (checkpoint 8 facts).
{
  const before = report.find((r) => r.name === '7-click-empty-board-exits')?.facts;
  const after = report.find((r) => r.name === '8-rotate-centre-fixed')?.facts;
  const imgBefore = before?.items.find((i) => i.type === 'image');
  if (imgBefore) {
    const c0 = before.centres[imgBefore.id], c1 = after?.centres[imgBefore.id];
    const rot = after?.items.find((i) => i.id === imgBefore.id)?.rot;
    if (c0 && c1) {
      const d = Math.hypot(c1.x - c0.x, c1.y - c0.y);
      console.log(`  rotation: rot=${rot}deg centre before=(${c0.x.toFixed(1)},${c0.y.toFixed(1)}) after=(${c1.x.toFixed(1)},${c1.y.toFixed(1)}) delta=${d.toFixed(2)}px`);
      report.find((r) => r.name === '9-rotate-centre-verify').centreDelta = d;
    }
  }
}
for (const r of report) {
  const f = r.facts;
  if (!f) continue;
  console.log(`  ${r.name}: dom=${f.domItems} model=${f.modelItems} mode=${f.mode} interacted=${f.interacted} controls=${f.video?.controls}`);
}
process.exit(report.some((r) => !r.pass) ? 1 : 0);
