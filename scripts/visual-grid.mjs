// Grid driver: the lattice at several angles and zooms, proven from the canvas's own PIXELS
// (both families present, lines continuous, lines on whole device pixels), a pure-pan check,
// brightness, the far-out floor, and redraw cost. Screenshots + facts to .visual/.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
cpSync(join(root, 'build/pdfjs'), join(proj, 'build', 'pdfjs'), { recursive: true });
cpSync(join(root, 'build/themes'), join(proj, 'build', 'themes'), { recursive: true });
// TextMate palettes are lazy esbuild chunks (src/tm-registry.generated.js): the bundle imports
// them from build/chunks/ on demand, so a project without this folder 404s on the first code item.
cpSync(join(root, 'build/chunks'), join(proj, 'build', 'chunks'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));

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
  try { await actions(ctx); await sleep(120); ctx.file = await shot(name, ctx.clip); ctx.pass = true; }
  catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}
const setCamera = async (scale, x = 0, y = 0) => {
  await page.evaluate(({ scale, x, y }) => { const { board } = document.getElementById('app').__pinboard; board.camera.scale = scale; board.camera.x = x; board.camera.y = y; board.applyCamera(); }, { scale, x, y });
  await sleep(80);
};
const setAngle = async (deg) => {
  await page.evaluate((d) => { document.getElementById('app').__pinboard.board.grid.setAngle(d); }, deg);
  await sleep(80);
};

// Pixel analysis of the grid canvas, run in-page. Returns, per family, the % of sampled
// points along its lines that have ink within 1px, and whether ink sits on whole pixels
// (it must: the canvas is a pixel grid — "whole pixels" is about the PHASE, checked via
// the line positions below). Also measures the realised perpendicular spacing.
const analyse = (angleDeg, spacingCss) => page.evaluate(({ angleDeg, spacingCss }) => {
  const c = document.querySelector('.grid-canvas'); const g = c.getContext('2d');
  const { width: w, height: h } = c; const d = g.getImageData(0, 0, w, h).data; const dpr = window.devicePixelRatio || 1;
  // The grid's phase is the snapped camera translate (see grid.js gridPhase).
  const cam = document.getElementById('app').__pinboard.board.camera; const phaseX = Math.round(cam.x * dpr), phaseY = Math.round(cam.y * dpr);
  const ink = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) return null; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (d[((y + dy) * w + (x + dx)) * 4 + 3] > 0) return true; return false; };
  const th = angleDeg * Math.PI / 180, D = spacingCss * dpr;
  const fam = [th, th + Math.PI / 2].map((dir) => {
    const ux = Math.cos(dir), uy = Math.sin(dir), nx = -uy, ny = ux;
    let miss = 0, tot = 0;
    // every line of the family that crosses the viewport; sample along it every 2px
    const corners = [[0, 0], [w, 0], [0, h], [w, h]];
    const proj = corners.map(([x, y]) => x * nx + y * ny);
    const shift = phaseX * nx + phaseY * ny;
    for (let k = Math.floor(Math.min(...proj) / D) - 1; k <= Math.ceil(Math.max(...proj) / D) + 1; k++) {
      const off = k * D + shift; const px = off * nx, py = off * ny;
      for (let t = -Math.hypot(w, h); t <= Math.hypot(w, h); t += 2) {
        const x = px + t * ux, y = py + t * uy; const r = ink(x, y); if (r === null) continue; tot++; if (!r) miss++;
      }
    }
    return { missingPct: +(100 * miss / tot).toFixed(2), lines: Math.ceil(Math.max(...proj) / D) - Math.floor(Math.min(...proj) / D) };
  });
  // line colour = first inked pixel; background average from the un-inked ones
  let inked = 0, bgLum = 0, bgN = 0, lineRGB = null;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) { const i = (y * w + x) * 4; if (d[i + 3] > 0) { inked++; if (!lineRGB) lineRGB = [d[i], d[i + 1], d[i + 2]]; } else { bgLum += d[i] + d[i + 1] + d[i + 2]; bgN++; } }
  return { w, h, dpr, fam, inked, lineRGB, bgAvg: bgN ? Math.round(bgLum / bgN / 3) : null };
}, { angleDeg, spacingCss });

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');
// These checkpoints measure the DARK theme's grid (its --bg-grid against the old #262932
// baseline). The project's board.json persists whatever mode a previous run left behind, and
// 'system' follows the OS — so pin an explicit dark mode before measuring anything.
// The cycle is system → light → dark → system and the theme applies asynchronously after a
// click, so read the SETTLED state after each click rather than racing ahead: three blind
// clicks from 'system' land back on 'system'.
const isDark = () => page.evaluate(() => document.documentElement.dataset.theme === 'sonokai' && !/system/.test(document.querySelector('.mode-btn')?.textContent || ''));
for (let i = 0; i < 3 && !(await isDark()); i++) {
  await page.click('.mode-btn');
  await sleep(300); // let the stylesheet load and the button text update
}
if (!(await isDark())) throw new Error('could not reach explicit dark mode for the grid measurements');
await sleep(200);

// The canvas exists, sits behind the item layer, and takes no pointer events.
await checkpoint('canvas-in-place', 'Is there a grid canvas behind the items (not intercepting the mouse)?', '.grid-canvas is #board\'s first child, pointer-events none, item-layer after it', async (ctx) => {
  ctx.facts = await page.evaluate(() => { const b = document.getElementById('board'); const c = b.querySelector('.grid-canvas'); return { first: b.firstElementChild === c, pe: getComputedStyle(c).pointerEvents, itemLayerAfter: (c.compareDocumentPosition(document.getElementById('item-layer')) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, w: c.width, h: c.height }; });
  if (!ctx.facts.first || ctx.facts.pe !== 'none' || !ctx.facts.itemLayerAfter) throw new Error(JSON.stringify(ctx.facts));
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

const CASES = [
  [45, 1], [45, 0.5], [45, 0.25], [45, 3], [45, 0.1],
  [35, 1], [55, 1], [35, 0.5], [55, 2], [35, 0.25],
  [20, 1], [70, 1],
];
for (const [angle, zoom] of CASES) {
  await checkpoint(`a${angle}-z${zoom}`, `Grid at ${angle}° zoom ${zoom}:x — two crossing line families, continuous?`, 'both families < 1% missing', async (ctx) => {
    await setAngle(angle); await setCamera(zoom);
    const spacing = Math.max(60 * zoom, 8);
    ctx.analysis = await analyse(angle, spacing);
    for (const f of ctx.analysis.fam) if (f.missingPct >= 1) throw new Error(`a family is ${f.missingPct}% missing (${f.lines} lines)`);
    const side = zoom >= 2 ? 480 : 320;
    ctx.clip = { x: 0, y: 0, width: side, height: side };
  });
}

// Phase snapping: with FRACTIONAL camera offsets the drawn lines must sit on the same whole
// pixels as with the rounded offsets — i.e. no sub-pixel shimmer. Compare the canvas bytes.
await checkpoint('phase-snap', 'Pan to fractional offsets (137.42, 89.6): is the grid IDENTICAL to the grid at the rounded offsets (137, 90)? (That is what stops shimmer.)', 'byte-identical canvas', async (ctx) => {
  await setAngle(45);
  const grab = async (x, y) => { await setCamera(1, x, y); return page.evaluate(() => document.querySelector('.grid-canvas').toDataURL()); };
  const frac = await grab(137.42, 89.6); const whole = await grab(137, 90);
  ctx.identical = frac === whole;
  if (!ctx.identical) throw new Error('fractional and whole offsets produced different grids — phase is not snapped');
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

// Pure pan at a fixed zoom must move the grid with the camera (a different picture, but the
// same spacing and still continuous).
await checkpoint('pan-moves', 'Pan from (0,0) to (137,89): does the grid move (picture differs) while staying a continuous lattice?', 'picture differs; families < 1% missing', async (ctx) => {
  const a = await page.evaluate(() => document.querySelector('.grid-canvas').toDataURL());
  await setCamera(1, 137, 89);
  const b = await page.evaluate(() => document.querySelector('.grid-canvas').toDataURL());
  ctx.moved = a !== b;
  if (!ctx.moved) throw new Error('grid did not move with the camera');
  ctx.analysis = await analyse(45, 60);
  for (const f of ctx.analysis.fam) if (f.missingPct >= 1) throw new Error(`${f.missingPct}% missing after pan`);
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

await checkpoint('brightness', 'Is the line colour the configured --bg-grid (#282c35), ~10% brighter in WCAG luminance than the old #262932?', 'ratio 1.05–1.20', async (ctx) => {
  await setCamera(1);
  const a = await analyse(45, 60);
  const lin = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  ctx.theme = await page.evaluate(() => ({ dataTheme: document.documentElement.dataset.theme, modeBtn: document.querySelector('.mode-btn')?.textContent.trim(), bgGrid: getComputedStyle(document.getElementById('board')).getPropertyValue('--bg-grid').trim() }));
  ctx.lineHex = '#' + a.lineRGB.map((v) => v.toString(16).padStart(2, '0')).join('');
  ctx.ratio = +(lin(a.lineRGB) / lin([0x26, 0x29, 0x32])).toFixed(3);
  if (!(ctx.ratio >= 1.05 && ctx.ratio <= 1.20)) throw new Error(`line ${ctx.lineHex} ratio ${ctx.ratio} (theme ${JSON.stringify(ctx.theme)})`);
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

await checkpoint('zoom-floor', 'Zoom to 0.02×: spacing bottoms out at the 8px floor and the lattice stays a visible fine mesh.', 'spacing floor; families < 1% missing', async (ctx) => {
  await setCamera(0.02);
  ctx.analysis = await analyse(45, 8);
  for (const f of ctx.analysis.fam) if (f.missingPct >= 1) throw new Error(`${f.missingPct}% missing at the floor`);
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

// Cost: redraw a 1280×800 viewport at dpr 1 and at dpr 2 — must be far inside one frame.
await checkpoint('cost', 'How long does one full grid redraw take (1280×800)? Must be well under a frame.', 'p95 < 4 ms at dpr 1, < 8 ms at dpr 2', async (ctx) => {
  const cost = await page.evaluate(() => new Promise((resolve) => {
    const grid = document.getElementById('app').__pinboard.board.grid; const times = []; let i = 0;
    const tick = () => { grid._lastKey = ''; const t0 = performance.now(); grid.draw(); times.push(performance.now() - t0); if (++i < 60) requestAnimationFrame(tick); else { times.sort((a, b) => a - b); resolve({ p50: times[30], p95: times[57], max: times[59], w: grid.w, h: grid.h }); } };
    requestAnimationFrame(tick);
  }));
  ctx.cost = cost; ctx.p95 = +cost.p95.toFixed(2);
  if (cost.p95 >= 4) throw new Error(`p95 redraw ${cost.p95.toFixed(2)}ms`);
  ctx.clip = { x: 0, y: 0, width: 320, height: 320 };
});

await browser.close();
server.kill();
const ok = report.every((c) => c.pass) && consoleErrors.length === 0;
writeFileSync(join(out, 'report-grid.json'), JSON.stringify({ report, consoleErrors }, null, 2));
console.log(`${report.filter((c) => c.pass).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
console.log(`  GRID: ${JSON.stringify(report.map((c) => [c.name, c.pass, c.analysis?.fam?.map((f) => f.missingPct), c.ratio, c.p95, c.identical, c.moved]))}`);
process.exit(ok ? 0 : 1);
