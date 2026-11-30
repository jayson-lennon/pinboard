// Drawing: the tools, every stroke shape, strokes above items, the eraser, and the ONE
// undo stack shared by strokes and item changes. The model (store.tab.strokes) is the
// source of truth for what was drawn; the DOM proves it is on screen.
import { test, expect, setTool, dropFiles, waitForSave } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const CHECKER = { name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) };

const strokes = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes.map((s) => ({ tool: s.tool, color: s.color, width: s.width, points: s.points })));
const mode = (page) => page.evaluate(() => document.querySelector('.status-mode')?.textContent);
const stageListens = (page) => page.evaluate(() => document.getElementById('draw-layer').style.pointerEvents);
const itemIds = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => i.id));

async function drag(page, x0, y0, x1, y1, { steps = 8, shift = false } = {}) {
  await page.mouse.move(x0, y0);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
  await page.waitForTimeout(80);
}

// A board with a checker image at the left and a white HTML page at the right, and the
// board in BOARD mode. Resolves the two item ids.
async function boardWithTwoItems(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 170, y: 210 });
  await dropFiles(page, [{ name: 'widget.html', mimeType: 'text/html', buffer: readFileSync(new URL('../test/fixtures/widget.html', import.meta.url)) }], { x: 820, y: 360 });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 2, null, { timeout: 10000 });
  await page.mouse.click(40, 700);
  return itemIds(page);
}

// ---------- tools ----------

test('pressing a tool key switches to DRAW and marks that tool active', async ({ page, pinboard }) => {
  // Given a board in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When the arrow tool key is pressed
  await page.keyboard.press('a');
  // Then the badge reads DRAW · arrow and the arrow button is the active one
  await expect(page.locator('.status-mode')).toHaveText('DRAW · arrow');
  await expect(page.locator('.tool-btn.active')).toHaveAttribute('data-tool', 'arrow');
});

test('every tool key selects its tool', async ({ page, pinboard }) => {
  // Given a board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When each tool key is pressed in turn
  for (const [key, name] of [['p', 'freehand'], ['l', 'line'], ['a', 'arrow'], ['r', 'rect'], ['o', 'ellipse'], ['e', 'eraser']]) {
    await setTool(page, key);
    // Then that tool is the active one and the badge names it
    await expect(page.locator('.status-mode')).toHaveText('DRAW · ' + name);
  }
});

test('the drawing stage takes the pointer only while a drawing tool is active', async ({ page, pinboard }) => {
  // Given a board in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  expect(await stageListens(page)).toBe('none');
  // When the pen tool is chosen, then the select tool again
  await setTool(page, 'p');
  const during = await stageListens(page);
  await setTool(page, 'v');
  // Then the stage listens during and not after
  expect(during).toBe('auto');
  expect(await stageListens(page)).toBe('none');
});

test('choosing a drawing tool clears the item selection', async ({ page, pinboard }) => {
  // Given a board with a selected item
  const [id] = await boardWithTwoItems(page, pinboard);
  await page.locator('.item[data-id="' + id + '"] .item-shield').click({ force: true });
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/selected/);
  // When the pen tool is chosen
  await setTool(page, 'p');
  // Then no item is selected
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.board.selected.size)).toBe(0);
});

// ---------- stroke shapes ----------

test('dragging with the arrow tool draws one arrow stroke in the stroke colour', async ({ page, pinboard }) => {
  // Given a board in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When an arrow is dragged from (220,260) to (1000,560)
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  // Then the model holds one arrow stroke with those two points
  const s = await strokes(page);
  expect(s.length).toBe(1);
  expect(s[0].tool).toBe('arrow');
  expect(s[0].points).toEqual([220, 260, 1000, 560]);
  expect(s[0].color).toMatch(/^#[0-9a-f]{6}$/i);
});

test('dragging with the pen tool draws a freehand stroke through every point moved', async ({ page, pinboard }) => {
  // Given a board with the pen tool active
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'p');
  // When a wavy line is drawn across the board
  await page.mouse.move(300, 420);
  await page.mouse.down();
  for (let i = 1; i < 24; i++) await page.mouse.move(300 + i * 22, 420 + Math.sin(i / 2) * 35);
  await page.mouse.up();
  await page.waitForTimeout(80);
  // Then one freehand stroke with many points exists
  const s = await strokes(page);
  expect(s.length).toBe(1);
  expect(s[0].tool).toBe('freehand');
  expect(s[0].points.length).toBeGreaterThan(8);
});

test('a line stroke is a straight two-point stroke', async ({ page, pinboard }) => {
  // Given a board with the line tool active
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'l');
  // When a line is dragged
  await drag(page, 100, 100, 400, 300);
  // Then one line stroke with exactly two points exists
  const s = await strokes(page);
  expect(s.length).toBe(1);
  expect(s[0].tool).toBe('line');
  expect(s[0].points).toEqual([100, 100, 400, 300]);
});

test('Shift turns a rectangle drag into a square', async ({ page, pinboard }) => {
  // Given a board with the rect tool active
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'r');
  // When a 300×160 rectangle is dragged with Shift held
  await drag(page, 180, 460, 480, 620, { shift: true });
  // Then the stroke is square: width equals height
  const [s] = await strokes(page);
  expect(s.tool).toBe('rect');
  const w = Math.abs(s.points[2] - s.points[0]), h = Math.abs(s.points[3] - s.points[1]);
  expect(w).toBe(h);
});

test('without Shift a rectangle drag keeps the dragged proportions', async ({ page, pinboard }) => {
  // Given a board with the rect tool active
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'r');
  // When a 300×160 rectangle is dragged
  await drag(page, 180, 460, 480, 620);
  // Then the stroke is 300 wide and 160 tall
  const [s] = await strokes(page);
  expect(Math.abs(s.points[2] - s.points[0])).toBe(300);
  expect(Math.abs(s.points[3] - s.points[1])).toBe(160);
});

test('the ellipse tool draws an ellipse stroke', async ({ page, pinboard }) => {
  // Given a board with the ellipse tool active
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'o');
  // When an ellipse is dragged
  await drag(page, 760, 560, 1060, 700);
  // Then one ellipse stroke exists
  const s = await strokes(page);
  expect(s.length).toBe(1);
  expect(s[0].tool).toBe('ellipse');
});

test('a tiny drag with a shape tool draws nothing', async ({ page, pinboard }) => {
  // Given a board with the rect tool active
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'r');
  // When a 1px drag is made
  await drag(page, 300, 300, 301, 301);
  // Then no stroke was recorded
  expect((await strokes(page)).length).toBe(0);
});

test('Shift snaps a line to a 45° step', async ({ page, pinboard }) => {
  // Given a board with the line tool active
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'l');
  // When a line is dragged at roughly 30° with Shift held
  await drag(page, 200, 200, 400, 310, { shift: true });
  // Then the angle is a multiple of 45°
  const [s] = await strokes(page);
  const ang = Math.atan2(s.points[3] - s.points[1], s.points[2] - s.points[0]) * 180 / Math.PI;
  expect(Math.abs(ang / 45 - Math.round(ang / 45))).toBeLessThan(1e-6);
});

test('strokes are drawn on top of items', async ({ page, pinboard }) => {
  // Given two items and an arrow drawn across both
  await boardWithTwoItems(page, pinboard);
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  // When the element at a point on the arrow's shaft (over the left item) is asked for
  const hit = await page.evaluate(() => { const el = document.elementFromPoint(300, 302); return { inDraw: !!el?.closest?.('#draw-layer'), cls: String(el?.className?.baseVal ?? el?.className ?? el?.tagName) }; });
  // Then the draw layer is above the item there (the canvas catches the hit)
  expect(hit.inDraw).toBe(true);
});

test('strokes stay visible when the select tool is chosen again', async ({ page, pinboard }) => {
  // Given two items with strokes over them
  await boardWithTwoItems(page, pinboard);
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'p');
  await drag(page, 300, 420, 600, 480);
  // When the select tool is chosen
  await setTool(page, 'v');
  // Then both strokes remain in the model and the badge is BOARD
  expect((await strokes(page)).length).toBe(2);
  expect(await mode(page)).toBe('BOARD');
});

test('with the select tool, an item under strokes can still be selected', async ({ page, pinboard }) => {
  // Given an item with an arrow drawn over it
  const [id] = await boardWithTwoItems(page, pinboard);
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'v');
  // When the item is clicked where the arrow passes over it
  await page.locator('.item[data-id="' + id + '"] .item-shield').click({ force: true });
  // Then it is selected and the stroke is still there
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/selected/);
  expect((await strokes(page)).length).toBe(1);
});

// ---------- eraser ----------

test('the eraser removes the stroke clicked and leaves the others', async ({ page, pinboard }) => {
  // Given an arrow and a freehand stroke
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'p');
  await drag(page, 300, 420, 600, 480);
  // When the eraser clicks the arrow's midpoint
  await setTool(page, 'e');
  await page.mouse.click(600, 410);
  await page.waitForTimeout(150);
  // Then only the freehand stroke remains
  const s = await strokes(page);
  expect(s.length).toBe(1);
  expect(s[0].tool).toBe('freehand');
});

test('clicking empty board with the eraser removes nothing', async ({ page, pinboard }) => {
  // Given one stroke
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'e');
  // When the eraser clicks far from any stroke
  await page.mouse.click(1100, 150);
  await page.waitForTimeout(150);
  // Then the stroke is still there
  expect((await strokes(page)).length).toBe(1);
});

test('the eraser is undoable', async ({ page, pinboard }) => {
  // Given a stroke that was erased
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'e');
  await page.mouse.click(600, 410);
  await page.waitForTimeout(150);
  expect((await strokes(page)).length).toBe(0);
  // When undo is pressed
  await page.keyboard.press('Control+z');
  // Then the stroke is back
  expect((await strokes(page)).length).toBe(1);
});

// ---------- one undo stack for strokes and items ----------

test('undo interleaves strokes and item moves in the order they happened', async ({ page, pinboard }) => {
  // Given an item, then an arrow drawn, then the item moved
  const [id] = await boardWithTwoItems(page, pinboard);
  const x0 = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).x, id);
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'v');
  await page.locator('.item[data-id="' + id + '"] .item-shield').click({ force: true });
  await drag(page, 200, 250, 260, 300, { steps: 5 });
  const x1 = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).x, id);
  expect(x1).not.toBe(x0);
  // When undo is pressed twice
  await page.keyboard.press('Control+z');
  const xAfterFirst = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).x, id);
  await page.keyboard.press('Control+z');
  // Then the first undo restored the item and the second removed the stroke
  expect(xAfterFirst).toBe(x0);
  expect((await strokes(page)).length).toBe(0);
});

test('redo re-applies the undone item move', async ({ page, pinboard }) => {
  // Given an item moved, then undone
  const [id] = await boardWithTwoItems(page, pinboard);
  const x0 = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).x, id);
  await page.locator('.item[data-id="' + id + '"] .item-shield').click({ force: true });
  await drag(page, 200, 250, 260, 300, { steps: 5 });
  await page.keyboard.press('Control+z');
  // When redo is pressed
  await page.keyboard.press('Control+Shift+z');
  // Then the item is moved again
  const x = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).x, id);
  expect(x).not.toBe(x0);
});

test('Ctrl+Y also redoes', async ({ page, pinboard }) => {
  // Given a stroke that was undone
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await page.keyboard.press('Control+z');
  expect((await strokes(page)).length).toBe(0);
  // When Ctrl+Y is pressed
  await page.keyboard.press('Control+y');
  // Then the stroke is back
  expect((await strokes(page)).length).toBe(1);
});

// ---------- persistence ----------

test('strokes are saved to board.json and come back after a reload', async ({ page, pinboard }) => {
  // Given four strokes of different shapes
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a'); await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'p'); await drag(page, 300, 420, 600, 480);
  await setTool(page, 'r'); await drag(page, 180, 460, 480, 620, { shift: true });
  await setTool(page, 'o'); await drag(page, 760, 560, 1060, 700);
  await setTool(page, 'v');
  // When the save fires and the page is reloaded
  await page.waitForTimeout(1500);
  const saved = pinboard.savedBoard();
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.status-mode');
  await page.waitForTimeout(300);
  // Then board.json holds all four and so does the reloaded app
  expect(saved.tabs[0].strokes.map((s) => s.tool).sort()).toEqual(['arrow', 'ellipse', 'freehand', 'rect']);
  expect((await strokes(page)).length).toBe(4);
  expect(await mode(page)).toBe('BOARD');
});

test('choosing a swatch changes the colour of the next stroke', async ({ page, pinboard }) => {
  // Given a board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const swatch = page.locator('.swatch[data-color]').nth(2);
  const color = await swatch.getAttribute('data-color');
  // When that swatch is clicked and a line drawn
  await swatch.click();
  await setTool(page, 'l');
  await drag(page, 100, 100, 300, 300);
  // Then the stroke carries the swatch's colour and the swatch is marked active
  expect((await strokes(page))[0].color.toLowerCase()).toBe(color.toLowerCase());
  await expect(swatch).toHaveClass(/active/);
});

test('choosing a width changes the width of the next stroke', async ({ page, pinboard }) => {
  // Given a board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const btn = page.locator('.width-btn[data-width="14"]');
  // When the 14px width is clicked and a line drawn
  await btn.click();
  await setTool(page, 'l');
  await drag(page, 100, 100, 300, 300);
  // Then the stroke is 14 wide and the button is marked active
  expect((await strokes(page))[0].width).toBe(14);
  await expect(btn).toHaveClass(/active/);
});

// ---------- camera ----------
// The draw layer learns the camera only through the store's 'camera' event, which the board
// now publishes on every pan move (not only on release). These read the Konva layer's
// position — the attribute DrawLayer.applyCamera() sets from that event — while the button
// is still held, which is the only moment the old defect was visible.

const camera = (page) => page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
const drawPos = (page) => page.evaluate(() => { const p = document.getElementById('app').__pinboard.draw.layer.position(); return { x: p.x, y: p.y }; });
const itemLayerTransform = (page) => page.evaluate(() => document.getElementById('item-layer').style.transform);
const arrowStartOnScreen = (page) => page.evaluate(() => { const c = document.getElementById('app').__pinboard.board.camera; return c.toScreen(220, 260); });

// Pan with the button held: moves the mouse in steps and RETURNS WITHOUT RELEASING, so a
// test can read mid-drag state. The caller releases with page.mouse.up().
async function panHeld(page, x0, y0, x1, y1, { steps = 6, button = 'left' } = {}) {
  await page.mouse.move(x0, y0);
  await page.mouse.down({ button });
  await page.mouse.move(x1, y1, { steps });
  await page.waitForTimeout(50);
}

// A board with one arrow stroke (start point board 220,260) and the select tool active.
// (40, 700) is empty board on this viewport: no item, no chrome.
async function boardWithArrow(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'v');
  await page.mouse.click(40, 700);
}

test('mid-pan, the stroke layer\'s position equals the camera\'s', async ({ page, pinboard }) => {
  // Given a board with one arrow stroke and the select tool
  await boardWithArrow(page, pinboard);
  const before = await camera(page);
  // When empty board is left-panned by (-100, -60) and the button is still held
  await panHeld(page, 40, 700, -60, 640);
  // Then the stroke layer sits exactly at the camera, mid-drag
  const mid = await camera(page);
  const pos = await drawPos(page);
  expect(mid.x - before.x).toBe(-100);
  expect(mid.y - before.y).toBe(-60);
  expect(pos.x).toBe(mid.x);
  expect(pos.y).toBe(mid.y);
  await page.mouse.up();
});

test('mid-pan, a stroke moves on screen by the pan delta, with the item layer', async ({ page, pinboard }) => {
  // Given a board with one arrow stroke and the select tool
  await boardWithArrow(page, pinboard);
  const startBefore = await arrowStartOnScreen(page);
  // When empty board is left-panned by (-100, -60) and the button is still held
  await panHeld(page, 40, 700, -60, 640);
  // Then the arrow's start moved by exactly the pan delta on screen
  const startMid = await arrowStartOnScreen(page);
  expect(startMid.x - startBefore.x).toBe(-100);
  expect(startMid.y - startBefore.y).toBe(-60);
  // And the stroke layer and the item layer are both at the camera
  const cam = await camera(page);
  const pos = await drawPos(page);
  expect(pos.x).toBe(cam.x);
  expect(pos.y).toBe(cam.y);
  expect(await itemLayerTransform(page)).toContain(`translate(${cam.x}px, ${cam.y}px)`);
  await page.mouse.up();
});

test('a middle-drag over an item pans the stroke layer live', async ({ page, pinboard }) => {
  // Given an image item with an arrow drawn across it, select tool
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 170, y: 210 });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 10000 });
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'v');
  const before = await camera(page);
  // When the board is middle-dragged from on top of the image by (80, 50), button held
  await panHeld(page, 210, 250, 290, 300, { button: 'middle' });
  // Then the camera moved by that delta and the stroke layer is already at it
  const mid = await camera(page);
  const pos = await drawPos(page);
  expect(mid.x - before.x).toBe(80);
  expect(mid.y - before.y).toBe(50);
  expect(pos.x).toBe(mid.x);
  expect(pos.y).toBe(mid.y);
  await page.mouse.up({ button: 'middle' });
});

test('after a pan is released the saved camera is the released camera', async ({ page, pinboard }) => {
  // Given a board with one arrow stroke and the select tool
  await boardWithArrow(page, pinboard);
  const before = await camera(page);
  // When empty board is left-panned by (-100, -60) and released, then the save fires
  await drag(page, 40, 700, -60, 640, { steps: 6 });
  await waitForSave(page);
  // Then board.json holds the released camera and the stroke is still there
  const released = await camera(page);
  const model = await page.evaluate(() => ({ ...document.getElementById('app').__pinboard.store.tab.camera }));
  const saved = pinboard.savedBoard();
  expect(released.x - before.x).toBe(-100);
  expect(released.y - before.y).toBe(-60);
  expect(model).toEqual(released);
  expect(saved.tabs[0].camera).toEqual(released);
  expect(saved.tabs[0].strokes.map((s) => s.tool)).toEqual(['arrow']);
});

test('wheel-panning moves the stroke layer with the canvas', async ({ page, pinboard }) => {
  // Given a board with one arrow stroke and the select tool
  await boardWithArrow(page, pinboard);
  const before = await camera(page);
  // When the wheel is turned over empty board twice
  await page.mouse.move(40, 700);
  for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, 120); await page.waitForTimeout(40); }
  // Then the camera zoomed and the stroke layer is at the camera
  const after = await camera(page);
  const pos = await drawPos(page);
  expect(after.scale).not.toBe(before.scale);
  expect(pos.x).toBe(after.x);
  expect(pos.y).toBe(after.y);
});
