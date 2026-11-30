// Board visual driver: items, handles, drag, resize, interact, persistence.
// Usage: node scripts/visual-board.mjs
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
for (const f of ['index.html', 'bundle.js', 'styles.css']) {
  copyFileSync(join(root, 'build', f), join(proj, 'build', f));
}
mkdirSync(join(proj, 'media'), { recursive: true });

const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
await waitFor(`http://127.0.0.1:${port}/`, 8000);

const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/board\.json/.test(m.text())) consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

async function shot(name) {
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}
const facts = () => page.evaluate(() => {
  const items = [...document.querySelectorAll('#item-layer > .item')].map((w) => {
    const r = w.getBoundingClientRect();
    return {
      type: w.classList.contains('item-pdf') ? 'pdf' : w.classList.contains('item-image') ? 'image' : w.classList.contains('item-video') ? 'video' : w.classList.contains('item-html') ? 'html' : '?',
      x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      selected: w.classList.contains('selected'), interact: w.classList.contains('interact'),
      handles: w.querySelectorAll('.handle').length,
      placeholder: !!w.querySelector('.item-placeholder'),
      hasCanvas: !!w.querySelector('canvas'), hasImg: !!w.querySelector('img'), hasVideo: !!w.querySelector('video'), hasIframe: !!w.querySelector('iframe'),
    };
  });
  return {
    mode: document.querySelector('.status-mode')?.textContent,
    modeColor: getComputedStyle(document.querySelector('.status-mode')).backgroundColor,
    items,
    camera: document.getElementById('app').__pinboard?.board.camera.serialize(),
  };
});
async function checkpoint(name, question, expected, actions) {
  const ctx = { name, question, expected };
  try {
    await actions(ctx);
    await sleep(500);
    ctx.file = await shot(name);
    ctx.facts = await facts();
    ctx.pass = true;
  } catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}

// Drop files via DataTransfer on the #app element.
async function dropFiles(paths, x, y) {
  await page.evaluate(async ({ paths, x, y }) => {
    const dt = new DataTransfer();
    for (const p of paths) {
      const buf = await (await fetch(p)).arrayBuffer();
      const name = p.split('/').pop();
      dt.items.add(new File([buf], name));
    }
    const target = document.getElementById('app');
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  }, { paths, x, y });
}

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');
// Serve fixtures through the project so the page can fetch them (they get imported into media/).
mkdirSync(join(proj, 'fixtures'), { recursive: true });
for (const f of ['two-pages.pdf', 'checker.png', 'widget.html', 'six-seconds.mp4']) copyFileSync(join(root, 'test/fixtures', f), join(proj, 'fixtures', f));

await checkpoint('1-drop-four', 'How many distinct item boxes are on the board and what does each show (a PDF page with a big letter, a grey checkerboard, a video frame, or an HTML page with a green circle and "ticks N" text)? Is one item outlined in blue with white circular handles at its corners and one amber handle above it?', '4 items, last (html) selected with 5 handles', async () => {
  // Non-overlapping layout at 1280x800: PDF top-left (tall, clipped at the bottom),
  // video top-right (clear of the PDF's top-right page label), checker bottom-right, HTML bottom-right.
  await dropFiles(['/fixtures/two-pages.pdf'], 40, 80);      // 612x792 → x 40..652
  await sleep(600);
  await dropFiles(['/fixtures/six-seconds.mp4'], 700, 80);   // 640x360 → x 700..1340 (clipped by rail)
  await sleep(600);
  await dropFiles(['/fixtures/checker.png'], 700, 460);      // 320x200 → x 700..1020, y 460..660
  await sleep(600);
  await dropFiles(['/fixtures/widget.html'], 700, 470);       // 960x640, ON TOP of the checker (last dropped = highest)
  await sleep(900);
});

await checkpoint('2-pdf-page2', 'What large letter is shown on the PDF item? Is there a small page counter in its bottom-right corner, and what does it say?', 'letter B, counter "2 / 2"', async () => {
  await page.evaluate(() => {
    const { board, store } = document.getElementById('app').__pinboard;
    const pdf = store.tab.items.find((i) => i.type === 'pdf');
    board.views.get(pdf.id).setPage(2);
  });
});

await checkpoint('3-drag', 'Has the selected item moved to the right and down compared to the previous screenshot? Roughly where is it on screen?', 'html item moved +120,+60', async () => {
  const before = (await facts()).items.find((i) => i.type === 'html');
  await page.mouse.move(before.x + before.w / 2, before.y + before.h / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.w / 2 + 120, before.y + before.h / 2 + 60, { steps: 8 });
  await page.mouse.up();
});

await checkpoint('4-resize-shift', 'Is the selected HTML item (white page with the green circle) LARGER than before, with the same proportions (not distorted)? Is it still the selected item (blue outline + handles)?', 'html resized via NW grip, aspect 1.5 kept', async () => {
  // The HTML item is selected and on top. Its SE corner is off-screen, so drag the NW grip
  // up-left by (-90,-60) with Shift: w 960→1050, h 640→700 keeps the 1.5 aspect ratio.
  const cur = (await facts()).items.find((i) => i.type === 'html');
  await page.keyboard.down('Shift');
  await page.mouse.move(cur.x, cur.y);                 // NW grip centre
  await page.mouse.down();
  await page.mouse.move(cur.x - 90, cur.y - 60, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
});

await checkpoint('5-interact-dblclick', 'Does the status strip badge now read INTERACT, and is its background amber/orange instead of grey? Is the HTML item outlined with an amber border? Does the HTML content show a "ticks" counter with some number?', 'INTERACT amber, amber outline, ticks visible', async () => {
  const cur = (await facts()).items.find((i) => i.type === 'html');
  // The html item extends past the viewport; click a visible region (top-left quadrant).
  await page.mouse.dblclick(cur.x + 60, cur.y + 50); // HTML's visible top-left (clear of video above and rail on the right)
});

await checkpoint('6-pan-over-items', 'Have ALL items shifted together on screen (as a group) compared to before? Did the HTML item keep its amber outline and the badge stay INTERACT?', 'camera panned, interact retained', async () => {
  const cur = (await facts()).items.find((i) => i.type === 'video');
  await page.mouse.move(cur.x + 40, cur.y + 40);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cur.x + 40 - 100, cur.y + 40 - 60, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
});

await checkpoint('7-zoom', 'Are the items visibly larger (zoomed in) than in the previous screenshot?', 'camera scale > 1', async () => {
  await page.mouse.move(640, 400);
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -100); await sleep(40); }
});

await checkpoint('8-reload', 'Is the board identical to the previous screenshot — same 4 items, same zoom, same positions, same PDF letter, INTERACT badge grey again (BOARD)?', 'same as 7 minus selection', async () => {
  await sleep(1300);
  await page.reload();
  await page.waitForSelector('.status-mode');
  await sleep(900);
});

const finalBoard = readFileSync(join(proj, 'board.json'), 'utf8');
writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, serverLog, board: JSON.parse(finalBoard) }, null, 2));
await browser.close();
server.kill();
console.log(`\n${report.filter((r) => r.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
if (consoleErrors.length) console.log(consoleErrors.join('\n'));
process.exit(report.some((r) => !r.pass) ? 1 : 0);
