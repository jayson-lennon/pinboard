// Drawing: the tools, every stroke shape, strokes above items, the eraser, strokes dimming
// with the spotlight, and the ONE undo stack shared by strokes and item changes. The model
// (store.tab.strokes) is the source of truth for what was drawn; the DOM proves it is on
// screen.
import { test, expect, setTool, dropFiles, waitForSavedBoard, press, selectItem } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const CHECKER = { name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) };

const strokes = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes.map((s) => ({ tool: s.tool, color: s.color, width: s.width, points: s.points })));
// The undo/redo keys are handled asynchronously: a model read right after the keypress races
// the handler. Wait on the fact instead.
const strokesAre = (page, n) => page.waitForFunction((n) => document.getElementById('app').__pinboard.store.tab.strokes.length === n, n, { timeout: 3000 });
// Wait until the item's x equals (eq: true) or differs from (eq: false) `x`.
const itemXIs = (page, id, x, eq) => page.waitForFunction(({ id, x, eq }) => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id); return it && (eq ? it.x === x : it.x !== x); }, { id, x, eq }, { timeout: 3000 });
const mode = (page) => page.evaluate(() => (document.getElementById('app').dataset.mode ?? '').toUpperCase());
const stageListens = (page) => page.evaluate(() => document.getElementById('draw-layer').style.pointerEvents);
const itemIds = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => i.id));
// The Konva layer's opacity (1 = strokes at full strength, 0.25 = dimmed by the spotlight).
const layerOpacity = (page) => page.evaluate(() => document.getElementById('app').__pinboard.draw.layer.opacity());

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
  // Each drop is waited on for ITS OWN item before the next is dropped. A drop finishes
  // asynchronously (an image loads for its size; an HTML page does not), so waiting only for
  // the total to reach two lets the second drop's item land first in the model, and every
  // caller that takes `[id]` would get the wrong item.
  await dropFiles(page, [CHECKER], { x: 170, y: 210 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  await dropFiles(page, [{ name: 'widget.html', mimeType: 'text/html', buffer: readFileSync(new URL('../test/fixtures/widget.html', import.meta.url)) }], { x: 820, y: 360 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 2, null, { timeout: 10000 });
  await page.mouse.click(40, 700);
  return itemIds(page);
}

// ---------- the first paint ----------
// Every other test here draws live, which emits 'change' and rebuilds the layer; the one
// other seeded-stroke test (board.spec.mjs) presses a key before it looks. So a stroke that
// never reaches the canvas at boot passes all of them — this is the only test of the first paint.
test('a saved stroke is on screen when the board opens, before any edit or tab switch', async ({ page, pinboard }) => {
  // Given a tab seeded with one rect stroke across (400,300)-(700,500) in red, width 8
  const stroke = { id: 's1', tool: 'rect', color: '#ff3b30', width: 8, points: [400, 300, 700, 500] };
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, strokes: [stroke] }]);
  await pinboard.openPage();
  // When nothing is clicked or pressed — the load is the whole "when"
  // Then the pixel at the rect's top-edge midpoint (550, 300) is the stroke colour
  await page.waitForFunction(() => {
    const p = document.querySelector('#draw-layer canvas').getContext('2d').getImageData(550, 300, 1, 1).data;
    return p[0] === 255 && p[1] === 59 && p[2] === 48 && p[3] === 255;
  }, null, { timeout: 3000 });
  // And the Konva layer holds exactly one node for it
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.draw.layer.children.length)).toBe(1);
});

// ---------- tools ----------

test('pressing a tool key switches to DRAW and marks that tool active', async ({ page, pinboard }) => {
  // Given a board in BOARD mode
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When the arrow tool key is pressed
  await page.keyboard.press('a');
  // Then the page mode is draw and the arrow button is the active one
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'draw');
  await expect(page.locator('.tool-btn.active')).toHaveAttribute('data-tool', 'arrow');
});

test('every tool key selects its tool', async ({ page, pinboard }) => {
  // Given a board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When each tool key is pressed in turn
  for (const [key, name] of [['p', 'freehand'], ['l', 'line'], ['a', 'arrow'], ['r', 'rect'], ['o', 'ellipse'], ['e', 'eraser']]) {
    await setTool(page, key);
    // Then the page mode is draw and that tool's button is the active one
    await expect(page.locator('#app')).toHaveAttribute('data-mode', 'draw');
    await expect(page.locator('.tool-btn.active')).toHaveAttribute('data-tool', name);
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

// ---------- the tool is wired to a stroke ----------
// The one model read left in this spec: a stroke's points have no screen projection (they are
// Konva canvas pixels), so the sanctioned exception applies. The shapes themselves — Shift
// constraints, the too-small threshold — are unit-tested in src/draw/tools.test.mjs.

test('dragging with the arrow tool draws one arrow stroke carrying the tool colour and width', async ({ page, pinboard }) => {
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
  // And it carries the current colour and width from the toolbar (the one-line wiring)
  expect(s[0].color).toMatch(/^#[0-9a-f]{6}$/i);
  expect(typeof s[0].width).toBe('number');
  expect(s[0].width).toBeGreaterThan(0);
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
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.strokes.length === 0, null, { timeout: 3000 });
  expect((await strokes(page)).length).toBe(0);
  // When undo is pressed
  await page.keyboard.press('Control+z');
  // Then the stroke is back
  await strokesAre(page, 1);
  expect((await strokes(page)).length).toBe(1);
});

// ---------- eraser: press-and-drag sweep ----------

test('pressing the eraser on a stroke removes it before any movement', async ({ page, pinboard }) => {
  // Given an arrow
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'e');
  // When the eraser is pressed down on the arrow's midpoint and not moved or released
  await page.mouse.move(600, 410);
  await page.mouse.down();
  // Then the arrow is gone
  await strokesAre(page, 0);
  expect((await strokes(page)).length).toBe(0);
  await page.mouse.up();
});

test('one eraser drag removes every stroke it crosses and leaves a stroke away from its path', async ({ page, pinboard }) => {
  // Given a horizontal arrow, a freehand just below it, and a rect far away at the bottom
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'l');
  await drag(page, 300, 300, 900, 300);
  await setTool(page, 'p');
  await drag(page, 300, 400, 900, 400);
  await setTool(page, 'r');
  await drag(page, 300, 650, 500, 750);
  await strokesAre(page, 3);
  // When the eraser is dragged down the length of x=600 from above the line to below the freehand
  await setTool(page, 'e');
  await drag(page, 600, 250, 600, 450);
  // Then the line and the freehand are gone and the rect remains
  await strokesAre(page, 1);
  const s = await strokes(page);
  expect(s[0].tool).toBe('rect');
});

test('a fast eraser drag whose pointer samples jump over a thin stroke still removes it', async ({ page, pinboard }) => {
  // Given a 1px freehand running along y=400 from x=300 to x=900, drawn in two samples
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'p');
  await page.mouse.move(300, 400);
  await page.mouse.down();
  await page.mouse.move(900, 400, { steps: 2 });
  await page.mouse.up();
  await strokesAre(page, 1);
  await page.evaluate(() => { document.getElementById('app').__pinboard.store.tab.strokes[0].width = 1; });
  await setTool(page, 'e');
  // When the eraser is dragged from (250,400) to (950,400) in ONE jump — no sample lands on the stroke's interior
  await drag(page, 250, 400, 950, 400, { steps: 1 });
  // Then the freehand is gone
  await strokesAre(page, 0);
  expect((await strokes(page)).length).toBe(0);
});

test('an eraser drag that touches nothing adds no undo entry', async ({ page, pinboard }) => {
  // Given one arrow, whose draw is the only history entry
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await strokesAre(page, 1);
  // When the eraser sweeps empty board far from the arrow, then undo is pressed once
  await setTool(page, 'e');
  await drag(page, 100, 700, 200, 700);
  await strokesAre(page, 1);
  await page.keyboard.press('Control+z');
  // Then undo reversed the DRAW, not the sweep: the arrow is gone
  await strokesAre(page, 0);
  expect((await strokes(page)).length).toBe(0);
});

test('one eraser drag across three strokes is undone by a single Ctrl+Z', async ({ page, pinboard }) => {
  // Given three horizontal lines stacked at y=300, 400, 500
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'l');
  await drag(page, 300, 300, 900, 300);
  await drag(page, 300, 400, 900, 400);
  await drag(page, 300, 500, 900, 500);
  await strokesAre(page, 3);
  // When the eraser is dragged down through all three, then undo is pressed once
  await setTool(page, 'e');
  await drag(page, 600, 250, 600, 550);
  await strokesAre(page, 0);
  await page.keyboard.press('Control+z');
  // Then all three are back
  await strokesAre(page, 3);
  expect((await strokes(page)).map((s) => s.points[1])).toEqual([300, 400, 500]);
});

test('an eraser drag across an item leaves the item untouched', async ({ page, pinboard }) => {
  // Given a label at (500,350)-(700,430) and a line drawn across it
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'n1', type: 'label', x: 500, y: 350, w: 200, h: 80, rotation: 0, text: 'keep' }] }]);
  await pinboard.openPage();
  await setTool(page, 'l');
  await drag(page, 450, 390, 750, 390);
  await strokesAre(page, 1);
  // When the eraser is dragged along the line, across the label
  await setTool(page, 'e');
  await drag(page, 450, 390, 750, 390);
  // Then the line is gone and the label is still on the board and on screen
  await strokesAre(page, 0);
  const items = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => i.id));
  expect(items).toEqual(['n1']);
  await expect(page.locator('.item[data-id="n1"]')).toBeVisible();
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
  await itemXIs(page, id, x0, true);
  const xAfterFirst = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).x, id);
  await page.keyboard.press('Control+z');
  // Then the first undo restored the item and the second removed the stroke
  expect(xAfterFirst).toBe(x0);
  await strokesAre(page, 0);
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
  // Then the item is moved again (the key handler runs async: wait on the model fact)
  await itemXIs(page, id, x0, false);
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
  await strokesAre(page, 0);
  expect((await strokes(page)).length).toBe(0);
  // When Ctrl+Y is pressed
  await page.keyboard.press('Control+y');
  // Then the stroke is back
  await strokesAre(page, 1);
  expect((await strokes(page)).length).toBe(1);
});

// ---------- persistence ----------

test('strokes are saved to board.json and come back after a reload', async ({ page, pinboard }) => {
  // Given four strokes of different shapes
  pinboard.seedBoard([{ name: 'T' }]);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  await pinboard.openPage();
  await setTool(page, 'a'); await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'p'); await drag(page, 300, 420, 600, 480);
  await setTool(page, 'r'); await drag(page, 180, 460, 480, 620, { shift: true });
  await setTool(page, 'o'); await drag(page, 760, 560, 1060, 700);
  await setTool(page, 'v');
  // When the save has landed and the page is reloaded
  await waitForSavedBoard(pinboard, beforeSave);
  const saved = pinboard.savedBoard();
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#rail .tab');
  await page.waitForTimeout(300);
  // Then board.json holds all four and so does the reloaded app
  expect(saved.tabs[0].strokes.map((s) => s.tool).sort()).toEqual(['arrow', 'ellipse', 'freehand', 'rect']);
  expect((await strokes(page)).length).toBe(4);
  expect(await mode(page)).toBe('BOARD');
});

// The draw layer learns the camera only through the store's 'camera' event, which the board
// now publishes on every pan move (not only on release). These read the Konva layer's
// position — the attribute DrawLayer.applyCamera() sets from that event — while the button
// is still held, which is the only moment the old defect was visible.

const camera = (page) => page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
// The camera once no wheel-zoom glide is running and none has a frame pending (a wheel
// notch is eased over CONFIG.zoomDuration); waits on the condition, never on a clock.
const settledCamera = async (page) => {
  await page.waitForFunction(() => { const b = document.getElementById('app').__pinboard.board; return b.zoom === null && b.zoomRaf === 0; }, null, { timeout: 5000 });
  return camera(page);
};
const drawPos = (page) => page.evaluate(() => { const p = document.getElementById('app').__pinboard.draw.layer.position(); return { x: p.x, y: p.y }; });
const itemLayerTransform = (page) => page.evaluate(() => document.getElementById('item-layer').style.transform);
const arrowStartOnScreen = (page) => page.evaluate(() => { const c = document.getElementById('app').__pinboard.board.camera; return c.toScreen(220, 260); });

// Pan with the button held: moves the mouse in steps and RETURNS WITHOUT RELEASING, so a
// test can read mid-drag state. The caller releases with page.mouse.up(). Before returning it
// waits until the draw layer has applied the camera — the layer learns the camera through the
// store's 'camera' event, which is processed after the mouse move; a fixed sleep loses that
// race under several workers.
async function panHeld(page, x0, y0, x1, y1, { steps = 6, button = 'left' } = {}) {
  await page.mouse.move(x0, y0);
  await page.mouse.down({ button });
  await page.mouse.move(x1, y1, { steps });
  await page.waitForFunction(() => {
    const c = document.getElementById('app').__pinboard.board.camera.serialize();
    const p = document.getElementById('app').__pinboard.draw.layer.position();
    return Math.abs(p.x - c.x) < 1e-6 && Math.abs(p.y - c.y) < 1e-6;
  }, null, { timeout: 3000 });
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
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  await drag(page, 40, 700, -60, 640, { steps: 6 });
  await waitForSavedBoard(pinboard, beforeSave);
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
  const after = await settledCamera(page);
  const pos = await drawPos(page);
  expect(after.scale).not.toBe(before.scale);
  expect(pos.x).toBe(after.x);
  expect(pos.y).toBe(after.y);
});

// ---------- spotlight: every stroke dims with it ----------

test('S dims every stroke to a quarter along with the items', async ({ page, pinboard }) => {
  // Given an arrow stroke over an item, the select tool back, and the item selected
  const [id] = await boardWithTwoItems(page, pinboard);
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'v');
  await selectItem(page, id);
  expect(await layerOpacity(page)).toBe(1);
  // When S is pressed
  await press(page, 's');
  // Then the stroke layer drops to a quarter
  await expect.poll(() => layerOpacity(page)).toBe(0.25);
});

test('S pressed again restores every stroke to full opacity', async ({ page, pinboard }) => {
  // Given an arrow stroke and the spotlight on
  const [id] = await boardWithTwoItems(page, pinboard);
  await setTool(page, 'a');
  await drag(page, 220, 260, 1000, 560);
  await setTool(page, 'v');
  await selectItem(page, id);
  await press(page, 's');
  await expect.poll(() => layerOpacity(page)).toBe(0.25);
  // When S is pressed again
  await press(page, 's');
  // Then the stroke layer is back to 1
  await expect.poll(() => layerOpacity(page)).toBe(1);
});
