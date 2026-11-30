// Visual test driver: launches server.py in a temp project, drives headless Chromium
// through scripted checkpoints, writes screenshots to .visual/ and facts to report.json.
//
// Usage: node scripts/visual.mjs [checkpoint-filter]
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const filter = process.argv[2] ? new RegExp(process.argv[2]) : null;
const report = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- temp project with a copy of build/ ----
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

// ---- server ----
const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
await waitFor(`http://127.0.0.1:${port}/`, 8000);

// Use the system Chromium if present (no download needed); fall back to Playwright's.
const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));
const requests = [];
page.on('request', (r) => requests.push(r.url()));

async function shot(name) {
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

async function checkpoint(name, question, expected, actions) {
  if (filter && !filter.test(name)) return;
  const ctx = { name, question, expected };
  try {
    await actions(ctx);
    await sleep(350);
    ctx.file = await shot(name);
    ctx.facts = await page.evaluate(() => ({
      hidden: document.getElementById('app').dataset.hidden || '0',
      reveal: document.getElementById('app').dataset.reveal || '0',
      railSide: document.getElementById('app').dataset.railSide,
      mode: document.querySelector('.status-mode')?.textContent,
      modeColor: getComputedStyle(document.querySelector('.status-mode')).backgroundColor,
      tabCount: document.querySelectorAll('.tab').length,
      activeTab: document.querySelector('.tab.active .tab-label')?.textContent,
      pos: document.querySelector('.status-pos')?.textContent,
      tabNames: [...document.querySelectorAll('.tab-label')].map((n) => n.textContent),
      items: document.querySelectorAll('.item').length,
      railVisible: (() => { const r = document.getElementById('rail').getBoundingClientRect(); return r.right > 0 && r.left < innerWidth; })(),
      toolbarVisible: (() => { const t = document.getElementById('toolbar').getBoundingClientRect(); return t.bottom > 0; })(),
    }));
    ctx.pass = true; // provisional; the image model's answer decides (see scripts/verify.mjs)
  } catch (e) {
    ctx.pass = false; ctx.error = String(e);
  }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}

// ---------- checkpoints ----------
await checkpoint('1-empty', 'Is there a vertical tab rail on the right edge with one tab? Is the status strip directly above it, and does the mode indicator read BOARD in a neutral grey (not amber/red)? Is a toolbar centered at the top?', 'rail right, 1 tab, status above rail, BOARD neutral, toolbar top', async () => {
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForSelector('.status-mode');
});

await checkpoint('2-tabs', 'How many tabs are in the rail, top to bottom, and what is the active (blue) tab name? What does the position counter show?', '3 tabs, active "Second", pos "2 / 3"', async () => {
  await page.keyboard.press('n');           // new tab "Tab 2" after current
  await page.keyboard.press('n');           // new tab "Tab 3"
  await page.keyboard.press('PageUp');      // back to Tab 2
  await page.keyboard.press('F2');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
});

await checkpoint('3-hide', 'Is the tab rail visible? Is the status strip visible? Is the toolbar visible? Answer for each: yes or no.', 'all absent', async () => {
  await page.mouse.move(640, 400);
  await page.keyboard.press('h');
  await sleep(400);
});

await checkpoint('4-reveal', 'Is the tab rail visible on the right edge now? Is the status strip visible above it?', 'rail + status present', async () => {
  await page.mouse.move(1275, 400, { steps: 6 });
  await sleep(400);
});

await checkpoint('5-unhide', 'Is the tab rail visible, and is the toolbar visible at the top center?', 'all present', async () => {
  await page.mouse.move(640, 400);
  await page.keyboard.press('h');
  await sleep(400);
});

await checkpoint('6-left', 'Which edge is the tab rail docked to — left or right? Is the status strip above it on that same edge?', 'left', async () => {
  await page.evaluate(() => document.getElementById('app').__pinboard.shell.setRailSide('left'));
  await sleep(400);
});

await checkpoint('7-persist', 'Is the tab rail visible with three tabs and an active tab named "Second"? Is the position counter "2 / 3"?', 'same as before reload', async () => {
  await sleep(1200); // let the debounced save fire
  await page.reload();
  await page.waitForSelector('.status-mode');
});

writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, requests: requests.map((u) => new URL(u).pathname), serverLog }, null, 2));
await browser.close();
server.kill();
const failed = report.filter((r) => !r.pass).length;
console.log(`\n${report.length - failed}/${report.length} checkpoints captured; console errors: ${consoleErrors.length}`);
if (consoleErrors.length) console.log(consoleErrors.join('\n'));
process.exit(failed ? 1 : 0);
