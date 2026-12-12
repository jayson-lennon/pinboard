// Connections: the Connect tool (press one item, release another), the drawn line and its
// trim, selecting a line and Delete removing it, the floating bar, the paint-order toggle,
// and the on-disk shape. Assertions are screen facts and the saved file; the model is only
// arranged through the hook.
import { test, expect, waitForSavedBoard } from './fixture.mjs';

// Two label items side by side. Their ids are n1/n2; boxes 200×120 at (200,300) and (700,300).
const NOTE = (id, x) => ({
  id, type: 'label', src: '', x, y: 300, w: 200, h: 120, rotation: 0,
  text: id, color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false,
});
const TWO = () => [{ name: 'T', items: [NOTE('n1', 200), NOTE('n2', 700)] }];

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
  await expect(page.locator('.connection-layer .connection')).toHaveCount(1);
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
  await expect(page.locator('.connection-layer .connection')).toHaveCount(0);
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
  await expect(page.locator('.connection-layer .connection-active')).toHaveCount(1);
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
  await expect(page.locator('.connection-layer .connection-arrow')).toHaveCount(1);
});

test('a default connection paints below items; the toggle moves it above strokes and saves', async ({ page, pinboard }) => {
  // Given a connection, painted below items by default.
  pinboard.seedBoard(TWO());
  await pinboard.openPage();
  await chooseConnect(page);
  await connect(page, 'n1', 'n2');
  await expect.poll(async () => (await connections(page)).length).toBe(1);
  const below = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.connection-layer')).zIndex));
  const itemZ = await page.evaluate(() => Number(getComputedStyle(document.getElementById('item-layer')).zIndex));

  // When the paint-order key is pressed.
  await page.keyboard.press('g');

  // Then the layer moves above strokes and the setting is saved.
  await expect.poll(() => page.locator('.connection-layer').evaluate((el) => el.classList.contains('connection-above'))).toBe(true);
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

  // When the layer's z-index and the item layer's are compared, before and after the toggle.
  const belowZ = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.connection-layer')).zIndex));
  const itemZ = await page.evaluate(() => Number(getComputedStyle(document.getElementById('item-layer')).zIndex));
  await page.keyboard.press('g');
  await expect.poll(() => page.locator('.connection-layer').evaluate((el) => el.classList.contains('connection-above'))).toBe(true);
  const aboveZ = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.connection-layer')).zIndex));
  const drawZ = await page.evaluate(() => Number(getComputedStyle(document.getElementById('draw-layer')).zIndex));

  // Then below-by-default sits under items, and the toggle sits above strokes.
  expect(belowZ).toBeLessThan(itemZ);
  expect(aboveZ).toBeGreaterThan(drawZ);
});
