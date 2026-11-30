// The grid, measured from its pixels: the lattice must be continuous at every angle and
// zoom, its phase snapped to whole device pixels (no shimmer), and a redraw cheap. These
// read the canvas bytes, which no unit test of the pure math can.
import { test, expect } from './fixture.mjs';

// Drive the camera and the angle through the test hook.
const setCamera = (page, scale, x = 0, y = 0) => page.evaluate(({ scale, x, y }) => { const { board } = document.getElementById('app').__pinboard; board.camera.scale = scale; board.camera.x = x; board.camera.y = y; board.applyCamera(); }, { scale, x, y }).then(() => page.waitForTimeout(80));
const setAngle = (page, deg) => page.evaluate((d) => document.getElementById('app').__pinboard.board.grid.setAngle(d), deg).then(() => page.waitForTimeout(80));
const canvasUrl = (page) => page.evaluate(() => document.querySelector('.grid-canvas').toDataURL());

// Reach an explicit DARK mode (the measurements are the dark theme's). The cycle is
// system → light → dark → system and applies async after each click, so read the settled
// state after every click rather than clicking blind.
async function ensureDark(page) {
  const isDark = () => page.evaluate(() => document.documentElement.dataset.theme === 'sonokai' && !/system/.test(document.querySelector('.mode-btn')?.textContent || ''));
  for (let i = 0; i < 3 && !(await isDark()); i++) { await page.click('.mode-btn'); await page.waitForTimeout(300); }
  expect(await isDark()).toBe(true);
  await page.waitForTimeout(200);
}

// Pixel analysis of the grid canvas. Per line family: the % of sampled points along its
// lines that have ink within 1px (continuity). Also the line colour and the line count.
const analyse = (page, angleDeg, spacingCss) => page.evaluate(({ angleDeg, spacingCss }) => {
  const c = document.querySelector('.grid-canvas'); const g = c.getContext('2d');
  const { width: w, height: h } = c; const d = g.getImageData(0, 0, w, h).data; const dpr = window.devicePixelRatio || 1;
  const cam = document.getElementById('app').__pinboard.board.camera; const phaseX = Math.round(cam.x * dpr), phaseY = Math.round(cam.y * dpr);
  const ink = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) return null; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (d[((y + dy) * w + (x + dx)) * 4 + 3] > 0) return true; return false; };
  const th = angleDeg * Math.PI / 180, D = spacingCss * dpr;
  const fam = [th, th + Math.PI / 2].map((dir) => {
    const ux = Math.cos(dir), uy = Math.sin(dir), nx = -uy, ny = ux;
    let miss = 0, tot = 0;
    const corners = [[0, 0], [w, 0], [0, h], [w, h]];
    const proj = corners.map(([x, y]) => x * nx + y * ny);
    const shift = phaseX * nx + phaseY * ny;
    for (let k = Math.floor(Math.min(...proj) / D) - 1; k <= Math.ceil(Math.max(...proj) / D) + 1; k++) {
      const off = k * D + shift; const px = off * nx, py = off * ny;
      for (let t = -Math.hypot(w, h); t <= Math.hypot(w, h); t += 2) { const r = ink(px + t * ux, py + t * uy); if (r === null) continue; tot++; if (!r) miss++; }
    }
    return { missingPct: +(100 * miss / tot).toFixed(2), lines: Math.ceil(Math.max(...proj) / D) - Math.floor(Math.min(...proj) / D) };
  });
  let lineRGB = null;
  for (let y = 0; y < h && !lineRGB; y += 2) for (let x = 0; x < w; x += 2) { const i = (y * w + x) * 4; if (d[i + 3] > 0) { lineRGB = [d[i], d[i + 1], d[i + 2]]; break; } }
  return { w, h, dpr, fam, lineRGB };
}, { angleDeg, spacingCss });

// WCAG relative luminance of an [r,g,b] 0..255 triple.
const luminance = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

test('the grid canvas sits behind the item layer and takes no pointer events', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When the board's first child and its stacking are read
  const facts = await page.evaluate(() => { const b = document.getElementById('board'); const c = b.querySelector('.grid-canvas'); return { first: b.firstElementChild === c, pe: getComputedStyle(c).pointerEvents, itemLayerAfter: (c.compareDocumentPosition(document.getElementById('item-layer')) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, w: c.width, h: c.height }; });
  // Then it is first, transparent to the mouse, before the items, and viewport-sized
  expect(facts.first).toBe(true);
  expect(facts.pe).toBe('none');
  expect(facts.itemLayerAfter).toBe(true);
  expect(facts.w).toBe(1280);
  expect(facts.h).toBe(800);
});

// Every angle/zoom pair the lattice must be continuous at: both line families under 1% missing.
const CASES = [
  [45, 1], [45, 0.5], [45, 0.25], [45, 3], [45, 0.1],
  [35, 1], [55, 1], [35, 0.5], [55, 2], [35, 0.25],
  [20, 1], [70, 1],
];
for (const [angle, zoom] of CASES) {
  test(`the lattice is continuous at ${angle}° and ${zoom}× zoom`, async ({ page, pinboard }) => {
    // Given the grid at the angle and the camera at the zoom
    pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
    await pinboard.openPage();
    await ensureDark(page);
    await setAngle(page, angle);
    await setCamera(page, zoom);
    // When the canvas pixels are analysed along every line
    const a = await analyse(page, angle, Math.max(60 * zoom, 8));
    // Then each family has under 1% of its sampled points missing ink
    for (const f of a.fam) expect(f.missingPct, `family with ${f.lines} lines`).toBeLessThan(1);
  });
}

test('a fractional camera offset draws the same pixels as the rounded one (no shimmer)', async ({ page, pinboard }) => {
  // Given the grid at 45°
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await ensureDark(page);
  await setAngle(page, 45);
  // When the canvas is captured at (137.42, 89.6) and at (137, 90)
  await setCamera(page, 1, 137.42, 89.6);
  const frac = await canvasUrl(page);
  await setCamera(page, 1, 137, 90);
  const whole = await canvasUrl(page);
  // Then the two are byte-identical: the phase is snapped
  expect(frac).toBe(whole);
});

test('panning moves the grid with the camera and it stays continuous', async ({ page, pinboard }) => {
  // Given the grid at the origin
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await ensureDark(page);
  await setAngle(page, 45);
  const before = await canvasUrl(page);
  // When the camera pans to (137, 89)
  await setCamera(page, 1, 137, 89);
  const after = await canvasUrl(page);
  // Then the picture differs and both families are still continuous
  expect(after).not.toBe(before);
  const a = await analyse(page, 45, 60);
  for (const f of a.fam) expect(f.missingPct).toBeLessThan(1);
});

test('the line colour is the dark theme grid colour, a little brighter than the old baseline', async ({ page, pinboard }) => {
  // Given the grid at 45° in dark mode
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await ensureDark(page);
  await setAngle(page, 45);
  await setCamera(page, 1);
  // When the inked line colour is compared by WCAG luminance to the old #262932
  const a = await analyse(page, 45, 60);
  const ratio = luminance(a.lineRGB) / luminance([0x26, 0x29, 0x32]);
  // Then it is between 5% and 20% brighter
  expect(ratio).toBeGreaterThanOrEqual(1.05);
  expect(ratio).toBeLessThanOrEqual(1.20);
});

test('at extreme zoom-out the spacing floors at 8px and the lattice is still a fine mesh', async ({ page, pinboard }) => {
  // Given the grid at 45° and the camera at 0.02×
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await ensureDark(page);
  await setAngle(page, 45);
  await setCamera(page, 0.02);
  // When the canvas is analysed at the 8px floor
  const a = await analyse(page, 45, 8);
  // Then both families are continuous
  for (const f of a.fam) expect(f.missingPct).toBeLessThan(1);
});

test('a full grid redraw is well inside one frame', async ({ page, pinboard }) => {
  // Given an empty board at the default zoom
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When 60 full redraws are timed
  const cost = await page.evaluate(() => new Promise((resolve) => {
    const grid = document.getElementById('app').__pinboard.board.grid; const times = []; let i = 0;
    const tick = () => { grid._lastKey = ''; const t0 = performance.now(); grid.draw(); times.push(performance.now() - t0); if (++i < 60) requestAnimationFrame(tick); else { times.sort((a, b) => a - b); resolve({ p50: times[30], p95: times[57], max: times[59] }); } };
    requestAnimationFrame(tick);
  }));
  // Then the 95th percentile is under 4ms
  expect(cost.p95).toBeLessThan(4);
});
