// The tab rail's geometry: drag-to-resize along its inner edge, the dock pill under the +
// button, and both facts coming back from board.json on boot. Each test seeds its own board
// and gets its own context; nothing is carried from another test. Every wait is on a
// condition (the saved file changing, an attribute landing), never on a clock.
import { test, expect, waitForSavedBoard } from './fixture.mjs';

const railBox = (page) => page.evaluate(() => {
  const r = document.getElementById('rail').getBoundingClientRect();
  return { left: r.left, right: r.right, width: r.width };
});
const handleBox = (page) => page.evaluate(() => {
  const r = document.getElementById('rail-resize').getBoundingClientRect();
  return { left: r.left, right: r.right, width: r.width };
});
// The point to grab: the handle's centre, vertically midway down the rail.
const grabPoint = (page) => page.evaluate(() => {
  const b = document.getElementById('rail-resize').getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
});
// Press on the handle, move the pointer to x, release.
async function dragHandle(page, x) {
  const p = await grabPoint(page);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(x, p.y, { steps: 6 });
  await page.mouse.up();
}

test('dragging the rail\'s inner edge widens the rail and saves the width', async ({ page, pinboard }) => {
  // Given a board at the default rail width, with its saved form snapshotted
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  const before = JSON.stringify(pinboard.savedBoard());
  expect((await railBox(page)).width).toBe(200);
  // When the resize handle is dragged 120px toward the centre and released
  await dragHandle(page, (await grabPoint(page)).x - 120);
  await waitForSavedBoard(pinboard, before);
  // Then the rail is 120px wider and the saved board carries the new width
  const after = await railBox(page);
  expect(after.width).toBe(320);
  expect(Math.abs((await pinboard.savedBoard()).railWidth - after.width)).toBeLessThanOrEqual(2);
});

test('the rail width is clamped to 60px at the narrow end', async ({ page, pinboard }) => {
  // Given a board at the default rail width
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the handle is dragged far past the screen edge and released
  await dragHandle(page, 1300);
  // Then the rail is exactly the minimum width
  expect((await railBox(page)).width).toBe(60);
});

test('the rail width is clamped to half the window at the wide end', async ({ page, pinboard }) => {
  // Given a board at the default rail width
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the handle is dragged far past the midpoint and released
  await dragHandle(page, 0);
  // Then the rail is exactly half the window
  expect((await railBox(page)).width).toBe(640);
});

test('clicking the dock pill moves the rail and its handle to the left edge and saves the side', async ({ page, pinboard }) => {
  // Given a board docked right, with its saved form snapshotted
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  const before = JSON.stringify(pinboard.savedBoard());
  expect(await page.evaluate(() => document.getElementById('app').dataset.railSide)).toBe('right');
  // When the dock pill is clicked
  await page.click('#rail .tab-dock');
  await expect(page.locator('#rail .tab-dock')).toHaveAttribute('title', 'Dock rail right');
  await waitForSavedBoard(pinboard, before);
  // Then the rail and its handle are on the left half and the saved board says left
  expect(await page.evaluate(() => document.getElementById('app').dataset.railSide)).toBe('left');
  expect((await railBox(page)).left).toBeLessThan(640);
  expect((await handleBox(page)).left).toBeLessThan(640);
  expect((await pinboard.savedBoard()).railSide).toBe('left');
});

test('a saved rail width and side are restored on boot', async ({ page, pinboard }) => {
  // Given a board saved at 300px on the left
  pinboard.seedBoard([{ name: 'A' }], { railWidth: 300, railSide: 'left' });
  await pinboard.openPage();
  // When the page has booted
  const r = await railBox(page);
  // Then the rail is 300px wide on the left
  expect(r.width).toBe(300);
  expect(r.left).toBeLessThan(640);
});

test('a board saved before rail widths existed opens at the 200px default', async ({ page, pinboard }) => {
  // Given a board.json with no rail width
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the rail is measured
  const r = await railBox(page);
  // Then it is the default width
  expect(r.width).toBe(200);
});

test('the resize handle is centred on the rail\'s inner edge while docked right', async ({ page, pinboard }) => {
  // Given a board docked right
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the rail and the handle are measured
  const rail = await railBox(page);
  const handle = await handleBox(page);
  // Then the handle's centre sits on the rail's inner (left) edge, within a pixel
  const centre = handle.left + handle.width / 2;
  expect(Math.abs(centre - rail.left)).toBeLessThanOrEqual(1);
  // And the handle is 12px wide, half over the rail and half over the board
  expect(handle.width).toBe(12);
  expect(Math.abs((rail.left - handle.left) - 6)).toBeLessThanOrEqual(1);
});

test('the resize handle is centred on the rail\'s inner edge while docked left', async ({ page, pinboard }) => {
  // Given a board docked left
  pinboard.seedBoard([{ name: 'A' }], { railSide: 'left' });
  await pinboard.openPage();
  // When the rail and the handle are measured
  const rail = await railBox(page);
  const handle = await handleBox(page);
  // Then the handle's centre sits on the rail's inner (right) edge, within a pixel
  const centre = handle.left + handle.width / 2;
  expect(Math.abs(centre - rail.right)).toBeLessThanOrEqual(1);
  expect(Math.abs((handle.right - rail.right) - 6)).toBeLessThanOrEqual(1);
});

// ---------- the accent bar ----------
// The active tab's accent bar is a ::before pseudo-element on .tab, in the tab bar's padding;
// the timer colour is the .tab-body's background inside it. The geometry is read from the
// computed style and both boxes, so the gap between bar and colour is asserted as a distance.
const accentBar = (page) => page.evaluate(() => {
  const el = document.querySelector('#rail .tab.active');
  const r = el.getBoundingClientRect();
  const body = el.querySelector('.tab-body').getBoundingClientRect();
  const cs = getComputedStyle(el, '::before');
  const w = parseFloat(cs.width);
  const top = parseFloat(cs.top);
  const side = document.getElementById('app').dataset.railSide;
  // The bar's x-span relative to the tab bar, on whichever edge it sits.
  const x0 = side === 'right' ? parseFloat(cs.left) : r.width - parseFloat(cs.right) - w;
  const x1 = x0 + w;
  // The body's x-span relative to the tab bar.
  const bx0 = body.left - r.left;
  const bx1 = body.right - r.left;
  return { w, top, x0, x1, bx0, bx1, side, width: r.width, height: r.height };
});

test('the accent bar is a 6px bar with a gap from the edge and from the colour, docked right', async ({ page, pinboard }) => {
  // Given a board docked right, so the canvas is to the rail's left
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the active tab's accent bar and tinted body are measured
  const bar = await accentBar(page);
  // Then the bar is 6px wide, 3px in from the canvas-facing edge and the top, and sits between
  // that edge and the body with a gap on its inner side too
  expect(bar.w).toBe(6);
  expect(bar.top).toBe(3);
  expect(bar.x0).toBe(3);
  expect(bar.x1).toBeLessThan(bar.bx0);
  expect(bar.bx0 - bar.x1).toBeGreaterThanOrEqual(3);
});

test('the accent bar moves to the other edge, with the same gaps, when the rail is docked left', async ({ page, pinboard }) => {
  // Given a board docked right
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the dock pill flips the rail to the left, so the canvas is to its right
  await page.click('#rail .tab-dock');
  await expect(page.locator('#rail .tab-dock')).toHaveAttribute('title', 'Dock rail right');
  const bar = await accentBar(page);
  // Then the bar is 3px in from the right edge, the body is to its left, with a gap between
  expect(bar.w).toBe(6);
  expect(bar.x1).toBe(bar.width - 3);
  expect(bar.bx1).toBeLessThan(bar.x0);
  expect(bar.x0 - bar.bx1).toBeGreaterThanOrEqual(3);
});

test('the accent bar is in the theme accent, not the timer colour', async ({ page, pinboard }) => {
  // Given a board under the default dark theme
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the accent bar's colour and the theme accent are read
  const colours = await page.evaluate(() => ({
    bar: getComputedStyle(document.querySelector('#rail .tab.active'), '::before').backgroundColor,
    accent: getComputedStyle(document.getElementById('app')).getPropertyValue('--accent').trim(),
  }));
  // Then the bar is the accent colour
  expect(colours.bar).toBe(hexToRgb(colours.accent));
});

// A #rrggbb string as the rgb() form getComputedStyle returns.
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}
