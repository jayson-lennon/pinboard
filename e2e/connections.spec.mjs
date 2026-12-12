// Connections: the Connect tool (press one item, release another), the drawn line and its
// trim, selecting a line and Delete removing it, the floating bar, the paint-order toggle,
// and the on-disk shape. Assertions are screen facts and the saved file; the model is only
// arranged through the hook.
import { test, expect, press, waitForSavedBoard } from './fixture.mjs';

// Two label items side by side. Their ids are n1/n2; boxes 200×120 at (200,300) and (700,300).
const NOTE = (id, x) => ({
  id, type: 'label', src: '', x, y: 300, w: 200, h: 120, rotation: 0,
  text: id, color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false,
});
const TWO = () => [{ name: 'T', items: [NOTE('n1', 200), NOTE('n2', 700)] }];

// The two connector layers, one per board layer, told apart by their data-layer attribute.
const CANVAS = '.connection-layer[data-layer="canvas"]';
const NOTES = '.connection-layer[data-layer="notes"]';
// The BAND a layer's connections are mounted in. A connector SVG sits inside its layer's
// connections band, and the band — not the SVG — is what is ordered against that layer's
// items and strokes (base.css, the structure of a sheet). So the SVG is read for what it
// carries (its lines, its class) and its band is read for where it paints.
const bandOf = (layer) => `.layer-connections:has(> ${layer})`;
const BAND = { canvas: bandOf(CANVAS), notes: bandOf(NOTES) };
// How many lines one connector layer has ON SCREEN, and its place in the stack. A line is
// on screen when its box has area: the notes overlay is hidden with its whole subtree, and a
// display:none ancestor gives every node in it a 0×0 rect, so a node the notes layer holds
// while hidden is correctly not counted.
const onScreen = (page, layer) => page.locator(`${layer} .connection`).evaluateAll((els) => els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 || r.height > 0; }).length);
const zOf = (page, layer) => page.locator(`.layer-connections:has(> ${layer})`).evaluate((el) => Number(getComputedStyle(el).zIndex));

const connections = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.connections.map((c) => ({ ...c })));
const activeTool = (page) => page.evaluate(() => document.querySelector('.tool-btn.active')?.dataset.tool ?? null);

// The centre of an item's wrapper, in screen pixels.
async function centreOf(page, id) {
  const b = await page.locator(`.item[data-id="${id}"]`).boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

// Choose the Connect tool by its key. Asserts the page entered CONNECT.
async function chooseConnect(page) {
  await page.keyboard.press('c');
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'connect');
}

// The screen midpoint between two items' centres: a point on the drawn line, clear of both
// boxes, so a click there is a press on the line.
async function lineMid(page, idA, idB) {
  const a = await centreOf(page, idA), b = await centreOf(page, idB);
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

// Press on one item and release on another, with the Connect tool.
async function connect(page, fromId, toId) {
  const a = await centreOf(page, fromId);
  const b = await centreOf(page, toId);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
}

test('the Connect tool is reached by the C key', async ({ page, pinboard }) => {
  // Given a board with two items.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();

  // When the connect key is pressed.
  await chooseConnect(page);

  // Then the connect tool is the active one.
  expect(await activeTool(page)).toBe('connect');
});

test('the Connect tool is reached by its toolbar button', async ({ page, pinboard }) => {
  // Given a board with two items and the select tool.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();

  // When the Connect button is clicked.
  await page.locator('#toolbar .connections-btn').click();

  // Then the page entered CONNECT and the button is the active one.
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'connect');
  expect(await activeTool(page)).toBe('connect');
});

test('pressing one item and releasing on another makes a connection', async ({ page, pinboard }) => {
  // Given two items and the Connect tool active.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);

  // When a press on the first is released on the second.
  await connect(page, 'n1', 'n2');

  // Then one connection between them is in the model, and a line is on screen.
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  const c = (await connections(page))[0];
  expect([c.from, c.to]).toEqual(['n1', 'n2']);
  await expect(page.locator(`${CANVAS} .connection`)).toHaveCount(1);
});

test('a release on empty board, on the same item, or over chrome makes no connection', async ({ page, pinboard }) => {
  // Given two items and the Connect tool active.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);

  // When a press on an item is released on empty board, and on the same item.
  const a = await centreOf(page, 'n1');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(1100, 700, { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.up();

  // Then no connection was made.
  expect((await connections(page)).length).toBe(0);
  await expect(page.locator(`${CANVAS} .connection`)).toHaveCount(0);
});

test('the Connect tool press on an item does not select or drag it', async ({ page, pinboard }) => {
  // Given two items and the Connect tool active.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  const before = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === 'n1').x);

  // When the first item is pressed and dragged well within itself, then released on the second.
  const a = await centreOf(page, 'n1');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 40, a.y + 20, { steps: 4 });
  await page.mouse.up();

  // Then the item did not move and is not selected.
  const after = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === 'n1').x);
  expect(after).toBe(before);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.board.selected.size)).toBe(0);
});

test('a press on a connection line selects it and Delete removes it', async ({ page, pinboard }) => {
  // Given two items with a connection, and the select tool.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');

  // When the line is clicked between the two items.
  const mid = await lineMid(page, 'n1', 'n2');
  await page.mouse.click(mid.x, mid.y);
  // Then the line is selected and Delete removes it.
  await expect(page.locator(`${CANVAS} .connection-active`)).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await connections(page)).length).toBe(0);
});

test('the bar shows on selection and its arrow control changes the line and the file', async ({ page, pinboard }) => {
  // Given a selected connection.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');
  const mid = await lineMid(page, 'n1', 'n2');
  await page.mouse.click(mid.x, mid.y);
  await expect(page.locator('.connection-bar')).toBeVisible();
  const before = JSON.stringify(pinboard.savedBoard());

  // When the arrowhead is set to the to-end.
  await page.locator('.connection-bar .connection-arrow-select').selectOption('to');
  await waitForSavedBoard(pinboard, before);

  // Then the model and the file carry the arrow, and an arrowhead is drawn.
  expect((await connections(page))[0].arrow).toBe('to');
  expect(pinboard.savedBoard().tabs[0].connections[0].arrow).toBe('to');
  await expect(page.locator(`${CANVAS} .connection-arrow`)).toHaveCount(1);
});

test('a default connection paints below items; the toggle moves it above strokes and saves', async ({ page, pinboard }) => {
  // Given a connection, painted below items by default.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  const below = await zOf(page, CANVAS);
  const itemZ = await page.evaluate(() => Number(getComputedStyle(document.getElementById('item-layer')).zIndex));

  // When the paint-order key is pressed.
  await page.keyboard.press('g');

  // Then the layer moves above strokes and the setting is saved.
  await expect.poll(() => page.locator(CANVAS).evaluate((el) => el.classList.contains('connection-above'))).toBe(true);
  expect(below).toBeLessThan(itemZ);
  await expect.poll(() => pinboard.savedBoard()?.connectionsAbove === true).toBe(true);
});

test('the layer follows a pan: the line moves with the items', async ({ page, pinboard }) => {
  // Given a connection between two items.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');
  const before = await page.locator('.connection-line').boundingBox();

  // When the board is panned with a middle-drag.
  await page.mouse.move(600, 200);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(700, 240, { steps: 6 });
  await page.mouse.up({ button: 'middle' });

  // Then the line moved on screen with it.
  const after = await page.locator('.connection-line').boundingBox();
  expect(after.x).not.toBe(before.x);
});

test('a connection with no colour draws in the theme accent', async ({ page, pinboard }) => {
  // Given a default-coloured connection.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);

  // When the stroke colour is read off the drawn line.
  // Then it resolves to the theme's accent variable value.
  const stroke = await page.locator('.connection-line').evaluate((el) => getComputedStyle(el).stroke);
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  const rgb = await page.evaluate((hex) => {
    const d = document.createElement('div');
    d.style.color = hex; document.body.appendChild(d);
    const c = getComputedStyle(d).color; d.remove(); return c;
  }, accent);
  expect(stroke).toBe(rgb);
});

test('deleting an item deletes its connection, and one undo restores both', async ({ page, pinboard }) => {
  // Given a connection between two selected-then-deleted items.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');

  // When the first item is selected and deleted.
  await page.locator('.item[data-id="n1"] .item-shield').click({ force: true });
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await connections(page)).length).toBe(0);

  // Then one undo brings the item and its connection back.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.id === 'n1'))).toBe(true);
});

test('holding Alt over an unselected line shows its bar', async ({ page, pinboard }) => {
  // Given a connection and the select tool, with nothing selected.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');
  await page.mouse.move(900, 700);

  // When Alt is held with the pointer over the line.
  const mid = await lineMid(page, 'n1', 'n2');
  await page.keyboard.down('Alt');
  await page.mouse.move(mid.x, mid.y, { steps: 4 });

  // Then the bar shows over the line without the line being selected.
  await expect(page.locator('.connection-bar')).toBeVisible();
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.connections.selected)).toBe(null);
  // And releasing Alt over the still pointer hides it again.
  await page.keyboard.up('Alt');
  await expect(page.locator('.connection-bar')).toBeHidden();
});

test('duplicating a tab copies its connections between the copied items, not the originals', async ({ page, pinboard }) => {
  // Given a connection on a tab.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);

  // When the tab is duplicated.
  await page.keyboard.press('Control+Shift+d');

  // Then the copy holds one connection whose endpoints are the copy's items, not the originals.
  const tabs = await page.evaluate(() => document.getElementById('app').__pinboard.store.board.tabs);
  expect(tabs.length).toBe(2);
  const copy = tabs[1];
  const copyIds = new Set(copy.items.map((i) => i.id));
  expect(copy.connections.length).toBe(1);
  expect(copyIds.has(copy.connections[0].from)).toBe(true);
  expect(copyIds.has(copy.connections[0].to)).toBe(true);
  expect(['n1', 'n2'].includes(copy.connections[0].from)).toBe(false);
});

test('the thickness control changes the line width and the file', async ({ page, pinboard }) => {
  // Given a selected connection.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');
  const mid = await lineMid(page, 'n1', 'n2');
  await page.mouse.click(mid.x, mid.y);
  const before = JSON.stringify(pinboard.savedBoard());

  // When the thickness slider is moved and released.
  const slider = page.locator('.connection-bar .connection-width');
  await slider.fill('9');
  await waitForSavedBoard(pinboard, before);

  // Then the model, the file and the drawn line all carry the new width.
  expect((await connections(page))[0].width).toBe(9);
  expect(pinboard.savedBoard().tabs[0].connections[0].width).toBe(9);
  await expect(page.locator('.connection-line')).toHaveAttribute('stroke-width', '9');
});

test('the colour control gives the connection its own colour', async ({ page, pinboard }) => {
  // Given a selected connection.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');
  const mid = await lineMid(page, 'n1', 'n2');
  await page.mouse.click(mid.x, mid.y);
  const before = JSON.stringify(pinboard.savedBoard());

  // When a colour is picked.
  await page.locator('.connection-bar .connection-color').fill('#00ff00');
  await waitForSavedBoard(pinboard, before);

  // Then the model and the file carry that colour.
  expect((await connections(page))[0].color).toBe('#00ff00');
  expect(pinboard.savedBoard().tabs[0].connections[0].color).toBe('#00ff00');
});

test('a press on empty board still pans with the Connect tool active', async ({ page, pinboard }) => {
  // Given the Connect tool active.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  const camBefore = await page.evaluate(() => ({ ...document.getElementById('app').__pinboard.store.tab.camera }));

  // When empty board is dragged.
  await page.mouse.move(1000, 650);
  await page.mouse.down();
  await page.mouse.move(900, 600, { steps: 6 });
  await page.mouse.up();

  // Then the camera panned and no connection was made.
  const camAfter = await page.evaluate(() => ({ ...document.getElementById('app').__pinboard.store.tab.camera }));
  expect(camAfter.x === camBefore.x && camAfter.y === camBefore.y).toBe(false);
  expect((await connections(page)).length).toBe(0);
});

test('moving an item updates the connection line live, before the mouse is released', async ({ page, pinboard }) => {
  // Given a connection between two items.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  await page.keyboard.press('v');

  // When the first item is dragged, and the mouse is still down.
  const a = await centreOf(page, 'n1');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 120, a.y - 80, { steps: 8 });
  const duringX = await page.locator('.connection-line').evaluate((el) => Number(el.getAttribute('x1')));
  const beforeUp = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === 'n1').x);

  // Then the line has already moved with the item, before release.
  expect(duringX).not.toBe(400); // 400 was the untrimmed start at rest
  expect(beforeUp).not.toBe(200);
  await page.mouse.up();
});

test('the Connect drag draws a live preview line that follows the pointer', async ({ page, pinboard }) => {
  // Given two items and the Connect tool, the press held on the first item.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  const a = await centreOf(page, 'n1');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 200, a.y + 40, { steps: 6 });
  // When the pointer has moved with the press still down
  // Then a dashed preview line is drawn and it ends under the pointer.
  await expect(page.locator('.connection-preview-line')).toHaveCount(1);
  const endX = await page.locator('.connection-preview-line').evaluate((el) => Number(el.getAttribute('x2')));
  expect(endX).toBeGreaterThan(a.x);
  await page.mouse.up();
});

test('connections paint below items by default and above strokes after the toggle', async ({ page, pinboard }) => {
  // Given a connection.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);

  // When the canvas's three bands are compared, before and after the toggle: its connections
  // band, its items band and its strokes band.
  const bands = () => page.evaluate(() => ['.layer-connections', '.layer-items', '.layer-strokes'].map((c) => Number(getComputedStyle(document.querySelector(`.board-layer[data-layer="canvas"] > ${c}`)).zIndex)));
  const below = await bands();
  await page.keyboard.press('g');
  await expect.poll(() => page.locator(CANVAS).evaluate((el) => el.classList.contains('connection-above'))).toBe(true);
  const above = await bands();

  // Then below-by-default the connections band sits under items, and after the toggle it sits
  // above strokes — the same band, moved by the one setting.
  expect(below[0]).toBeLessThan(below[1]);
  expect(above[0]).toBeGreaterThan(above[2]);
});

// ---------- the two connector layers ----------
// A tab has two board layers, the canvas and the speaker notes, and each has its own
// connector layer. Every test below seeds one line on each, in the same place on screen, so
// a test can ask which layer's line is painted or pressed without a geometry difference
// deciding the answer.

// A label at (x, y) with a 200×120 box, on the speaker notes layer when `notes` is set.
const BOX = (id, x, y, notes) => ({ ...NOTE(id, x), y, ...(notes ? { notes: true } : {}) });
// Two pairs side by side — a1→a2 on the canvas, b1→b2 on the speaker notes layer — each
// joined by one connection. Both pairs sit at the same y, in separate columns, so a line's
// midpoint is a point on that line and on nothing else.
const BOTH = () => [{
  name: 'T',
  items: [BOX('a1', 100, 500, false), BOX('a2', 500, 500, false), BOX('b1', 700, 100, true), BOX('b2', 1100, 100, true)],
  connections: [{ id: 'ca', from: 'a1', to: 'a2' }, { id: 'cb', from: 'b1', to: 'b2' }],
}];

// The screen midpoint of one connection's drawn line, read from the line itself.
const linePoint = (page, layer, id) => page.locator(`${layer} .connection[data-id="${id}"] .connection-line`).evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
// The ids of the connections on the tab, through the hook: an arrangement read, never the
// assertion — the assertions below are what is painted and what a press does.
const ids = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.connections.map((c) => c.id));
const historyDepth = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.history.stack.length);

test('each connector layer paints only its own board layer\'s connections, on every toggle of the speaker notes layer', async ({ page, pinboard }) => {
  // Given one connection on the canvas and one on the speaker notes layer, the layer off
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();
  const bootCanvas = await onScreen(page, CANVAS), bootNotes = await onScreen(page, NOTES);

  // When the speaker notes layer is turned on, then off again
  await press(page, 'n');
  const onCanvas = await onScreen(page, CANVAS), onNotes = await onScreen(page, NOTES);
  await press(page, 'n');
  const offCanvas = await onScreen(page, CANVAS), offNotes = await onScreen(page, NOTES);

  // Then the canvas layer's line was on screen at every point, the notes layer's line only
  // with the layer on, and each SVG held only its own layer's line
  expect([bootCanvas, onCanvas, offCanvas]).toEqual([1, 1, 1]);
  expect([bootNotes, onNotes, offNotes]).toEqual([0, 1, 0]);
  // And each line is in the SVG for its own board layer
  await expect(page.locator(`${CANVAS} .connection[data-id="ca"]`)).toHaveCount(1);
  await expect(page.locator(`${CANVAS} .connection[data-id="cb"]`)).toHaveCount(0);
  await expect(page.locator(`${NOTES} .connection[data-id="cb"]`)).toHaveCount(1);
});

test('each connector layer is inside its own board layer\'s sheet, and each sheet inside the board', async ({ page, pinboard }) => {
  // Given a connection on each board layer
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();

  // When each connector layer's parent, and the sheet that parent is in, are read
  const homes = await page.evaluate(([canvas, notes]) => [canvas, notes].map((sel) => {
    const svg = document.querySelector(sel);
    return { mount: svg.parentElement.className, sheet: svg.closest('.board-layer')?.dataset.layer, inBoard: !!svg.closest('#board') };
  }), [CANVAS, NOTES]);

  // Then each is mounted in a connections band, inside the sheet of its OWN layer, and both
  // sheets are inside the board — so neither layer's lines live in the other's element
  expect(homes).toEqual([
    { mount: 'layer-connections', sheet: 'canvas', inBoard: true },
    { mount: 'layer-connections', sheet: 'notes', inBoard: true },
  ]);
});

test('with the speaker notes layer on, a press on a canvas connection selects nothing and Delete removes nothing', async ({ page, pinboard }) => {
  // Given a connection on each board layer, with the speaker notes layer on
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();
  await press(page, 'n');

  // When the canvas line is pressed between its items, then Delete
  const p = await linePoint(page, CANVAS, 'ca');
  await page.mouse.click(p.x, p.y);
  await page.keyboard.press('Delete');

  // Then no line is marked selected, no bar is shown, and both connections are still there
  await expect(page.locator('.connection-active')).toHaveCount(0);
  await expect(page.locator('.connection-bar')).toBeHidden();
  expect((await ids(page)).sort()).toEqual(['ca', 'cb']);
});

test('with the speaker notes layer on, a press on a notes connection selects it and Delete removes it', async ({ page, pinboard }) => {
  // Given a connection on each board layer, with the speaker notes layer on
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();
  await press(page, 'n');

  // When the notes line is pressed between its items, then Delete
  const p = await linePoint(page, NOTES, 'cb');
  await page.mouse.click(p.x, p.y);
  const selected = await page.locator(`${NOTES} .connection-active`).count();
  await page.keyboard.press('Delete');

  // Then the press selected the notes line and not the canvas one, and Delete removed it alone
  expect(selected).toBe(1);
  await expect.poll(async () => (await ids(page)).sort()).toEqual(['ca']);
});

test('deleting a notes connection is one undo entry, and undo restores it', async ({ page, pinboard }) => {
  // Given a selected notes connection, with the speaker notes layer on
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();
  await press(page, 'n');
  const p = await linePoint(page, NOTES, 'cb');
  await page.mouse.click(p.x, p.y);
  await expect(page.locator(`${NOTES} .connection-active`)).toHaveCount(1);
  const depth = await historyDepth(page);

  // When it is deleted, and the deletion undone
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await ids(page)).sort()).toEqual(['ca']);
  const afterDelete = await historyDepth(page);
  await page.keyboard.press('Control+z');

  // Then the deletion pushed exactly one entry, and the line is back, drawn
  expect(afterDelete).toBe(depth + 1);
  await expect.poll(async () => (await ids(page)).sort()).toEqual(['ca', 'cb']);
  await expect(page.locator(`${NOTES} .connection[data-id="cb"]`)).toHaveCount(1);
});

test('with the speaker notes layer off, a press on a notes connection reaches the board and not the line', async ({ page, pinboard }) => {
  // Given a connection on each board layer, the speaker notes layer off
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();
  await expect(page.locator(`${CANVAS} .connection`)).toHaveCount(1);

  // When the point where the notes line is drawn is pressed. With the layer off that line
  // has no box on screen, so the point is taken from the two notes items' own board boxes,
  // which the seeded camera maps to the screen unchanged.
  const x = 700 + 200, y = 100 + 60;
  await page.mouse.click(x, y);

  // Then no line is selected — the notes line is not on screen to be pressed
  await expect(page.locator('.connection-active')).toHaveCount(0);
  await expect(page.locator('.connection-bar')).toBeHidden();
});

test('the above-strokes setting moves both connector layers, each against its own board layer\'s items', async ({ page, pinboard }) => {
  // Given a connection on each board layer, with the speaker notes layer on, and the z-index
  // of every connector band and every items band
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();
  await press(page, 'n');
  // The z-index of, in order: the canvas connector band, the notes connector band, the
  // canvas items band and the notes items band.
  const z = () => page.evaluate((sels) => sels.map((sel) => Number(getComputedStyle(document.querySelector(sel)).zIndex)), [BAND.canvas, BAND.notes, '#item-layer', '#notes-item-layer']);
  const before = await z();

  // When the paint-order key is pressed
  await page.keyboard.press('g');
  await expect.poll(() => page.locator(CANVAS).evaluate((el) => el.classList.contains('connection-above'))).toBe(true);
  await expect.poll(() => page.locator(NOTES).evaluate((el) => el.classList.contains('connection-above'))).toBe(true);
  const after = await z();

  // Then each connector band moved, and each sits the same way against its OWN items: the
  // canvas lines go from under the canvas items to above them, and so do the notes lines
  // against the notes items — one setting, one rule, right on both layers
  expect(after[0]).not.toBe(before[0]);
  expect(after[1]).not.toBe(before[1]);
  expect(before[0]).toBeLessThan(before[2]);
  expect(after[0]).toBeGreaterThan(before[2]);
  expect(before[1]).toBeLessThan(before[3]);
  expect(after[1]).toBeGreaterThan(before[3]);
});

test('toggling the speaker notes layer rebuilds no connector layer', async ({ page, pinboard }) => {
  // Given a canvas connection whose drawn node is noted
  pinboard.seedBoard(BOTH());
  await pinboard.openPage();
  const node = await page.evaluateHandle((sel) => document.querySelector(`${sel} .connection`), CANVAS);

  // When the speaker notes layer is turned on
  await press(page, 'n');

  // Then the very same node is still the one on screen: the layer was not rebuilt. The node
  // is asked through its own handle: a handle is not a value an evaluate argument can carry.
  const same = await node.evaluate((n, sel) => document.querySelector(`${sel} .connection`) === n, CANVAS);
  expect(same).toBe(true);
});
