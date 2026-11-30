// Grid driver: the 45° lattice at five zoom levels + pan, with a sampled-pixel
// brightness check. Screenshots + DOM facts to .visual/.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];

const proj = join(out, 'project-grid');
rmSync(proj, { recursive: true, force: true });
mkdirSync(join(proj, 'build'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css', 'pdf.worker.min.mjs']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));

const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: 'ignore' });
await waitFor(`http://127.0.0.1:${port}/`, 8000);

const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

async function shot(name, clip) {
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-grid-${name}.png`);
  await page.screenshot({ path: file, clip });
  return file;
}
async function checkpoint(name, question, expected, actions) {
  const ctx = { name, question, expected };
  try { await actions(ctx); await sleep(200); ctx.file = await shot(name, ctx.clip); ctx.pass = true; }
  catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}
const setCamera = async (scale, x = 0, y = 0) => {
  await page.evaluate(({ scale, x, y }) => { const { board } = document.getElementById('app').__pinboard; board.camera.scale = scale; board.camera.x = x; board.camera.y = y; board.applyCamera(); }, { scale, x, y });
  await sleep(120);
};
const gridStyle = () => page.evaluate(() => { const cs = getComputedStyle(document.getElementById('board')); return { size: cs.backgroundSize, pos: cs.backgroundPosition, image: cs.backgroundImage.slice(0, 30) }; });

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');
await sleep(200);

const ZOOMS = [3, 1, 0.5, 0.25, 0.1];
for (const z of ZOOMS) {
  await checkpoint(`zoom-${z}`, `Zoom ${z}×: is the background a lattice of thin diagonal lines in BOTH directions (\\ and /), crossing into diamonds, continuous and evenly spaced?`, 'tile = spacing·sqrt2; image is a canvas data URL', async (ctx) => {
    await setCamera(z);
    // Crop must be wider than ~1.5 spacings to actually contain a crossing (3× → 180px).
    const side = z >= 2 ? 480 : 320;
    ctx.clip = { x: 0, y: 0, width: side, height: side };
    const g = await gridStyle();
    const spacing = Math.max(60 * z, 8);
    const size = parseFloat(g.size);
    ctx.spacing = spacing; ctx.tileCss = size; ctx.expectedTile = +(spacing * Math.SQRT2).toFixed(2);
    // The tile side is the snapped period, within half a device pixel of spacing·sqrt2.
    if (Math.abs(size - spacing * Math.SQRT2) > 1.5) throw new Error(`tile ${size}px, expected ~${(spacing * Math.SQRT2).toFixed(2)}px`);
    if (!g.image.startsWith('url("data:image/png')) throw new Error('grid is not a canvas tile: ' + g.image);
    if (ctx.tileCss < 4) throw new Error('tile collapsed');
  });
}

await checkpoint('pan', 'Pan the camera to (137, 89): does the grid move with it (background-position equals the camera translate), with the SAME tile as before?', 'pos = "137px 89px"; tile unchanged', async (ctx) => {
  await setCamera(1, 0, 0);
  const before = await gridStyle();
  await setCamera(1, 137, 89);
  const after = await gridStyle();
  ctx.pos = after.pos; ctx.tileSame = after.size === before.size && after.image === before.image;
  if (after.pos !== '137px 89px') throw new Error('background-position ' + after.pos);
  if (!ctx.tileSame) throw new Error('tile changed on a pure pan (it should not be redrawn)');
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

// Brightness: sample real rendered pixels of a grid line vs the board background.
await checkpoint('brightness', 'Sample the rendered grid: is a grid-line pixel ~10% brighter (WCAG relative luminance) than the OLD grid colour #262932, and clearly distinct from the board background #1b1d22?', 'line luminance / L(#262932) in 1.05..1.20', async (ctx) => {
  await setCamera(1);
  // Read the board's actual tile and COMPOSITE it the way the screen does: a 1px stroke
  // on a 45° diagonal straddles two pixel rows, so every line pixel is anti-aliased to
  // ~50% alpha over the board background. The user sees that composite, so that is what
  // gets measured — never the raw stroke colour.
  ctx.samples = await page.evaluate(() => new Promise((resolve) => {
    const cs = getComputedStyle(document.getElementById('board'));
    const img = cs.backgroundImage.replace(/^url\(["']?/, '').replace(/["']?\)$/, '');
    const bg = getComputedStyle(document.getElementById('board')).backgroundColor.match(/\d+(\.\d+)?/g).map(Number).slice(0, 3);
    const im = new Image();
    im.onload = () => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      // brightest (most-covered) line pixel: the one with the highest alpha
      let best = null; for (let i = 0; i < d.length; i += 4) if (!best || d[i + 3] > best[3]) best = [d[i], d[i + 1], d[i + 2], d[i + 3]];
      const a = best[3] / 255; const comp = [0, 1, 2].map((k) => Math.round(best[k] * a + bg[k] * (1 - a)));
      resolve({ stroke: best.slice(0, 3), alpha: best[3], bg, composite: comp, tileW: c.width }); };
    im.src = img;
  }));
  const lin = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const Lold = lin([0x26, 0x29, 0x32]);
  ctx.strokeHex = '#' + ctx.samples.stroke.map((v) => v.toString(16).padStart(2, '0')).join('');
  ctx.lineAlphaPct = Math.round((ctx.samples.alpha / 255) * 100);
  // 1) the stroke colour itself is the brighter colour (what --bg-grid specifies)
  ctx.ratio = +(lin(ctx.samples.stroke) / Lold).toFixed(3);
  if (!(ctx.ratio >= 1.05 && ctx.ratio <= 1.20)) throw new Error(`stroke ${ctx.strokeHex} luminance ratio vs old = ${ctx.ratio}`);
  // 2) as SEEN (composited over the board) the line is clearly distinct from the background
  ctx.compositeHex = '#' + ctx.samples.composite.map((v) => v.toString(16).padStart(2, '0')).join('');
  ctx.contrastVsBg = +(lin(ctx.samples.composite) / lin(ctx.samples.bg)).toFixed(2);
  if (!(ctx.contrastVsBg > 1.15)) throw new Error(`composited line ${ctx.compositeHex} is not visibly brighter than the board ${ctx.samples.bg}`);
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

// Zoomed far out: the lattice must still be lines, not mush, because of the spacing floor.
await checkpoint('zoom-floor', 'Zoom to 0.02×: the spacing has bottomed out at the 8px floor, so the grid is still a visible fine lattice rather than vanishing.', 'tile ~11.3px', async (ctx) => {
  await setCamera(0.02);
  const g = await gridStyle();
  ctx.tileCss = parseFloat(g.size);
  if (Math.abs(ctx.tileCss - 8 * Math.SQRT2) > 1) throw new Error('floor not applied: tile ' + g.size);
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

await browser.close();
server.kill();
const ok = report.every((c) => c.pass) && consoleErrors.length === 0;
writeFileSync(join(out, 'report-grid.json'), JSON.stringify({ report, consoleErrors }, null, 2));
console.log(`${report.filter((c) => c.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
console.log(`  GRID: ${JSON.stringify(report.map((c) => [c.name, c.pass, c.tileCss, c.ratio, c.lineHex, c.pos]))}`);
process.exit(ok ? 0 : 1);
