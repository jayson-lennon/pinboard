// The speaker notes layer: what only a browser can prove — that n shows and hides the layer
// and its overlay, that the hidden layer is neither painted nor reachable, that a gesture on
// one layer never touches the other, that both layers share the camera, where the layer sits
// in the stack, and what lands in board.json. The model facts (the flag, its serialization,
// what loads) are unit-tested in src/core/notes-layer.test.mjs. Each test seeds its own board.
import { test, expect, setTool, press, dropFiles, pasteClipboard } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const fx = (name, mimeType) => ({ name, mimeType, buffer: readFileSync(new URL('../test/fixtures/' + name, import.meta.url)) });
const CHECKER = fx('checker.png', 'image/png');
// A URL nothing answers on: the server's probe is refused at once, offline, and the paste
// stays a link item (the same arrangement paste.spec.mjs uses).
const DEAD = 'http://127.0.0.1:1/notes-layer';

// ---------- readers (screen facts unless a comment says otherwise) ----------

// The overlay is on screen: not hidden, and painted with a background.
const overlayUp = (page) => page.evaluate(() => {
  const o = document.querySelector('.notes-overlay');
  return !!o && !o.hidden && getComputedStyle(o).display !== 'none';
});
const overlayColor = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.notes-overlay')).backgroundColor);
// A wrapper is on screen when the browser would paint AND hit-test it.
const itemState = (page, id) => page.evaluate((id) => {
  const el = document.querySelector(`.item[data-id="${id}"]`);
  if (!el) return 'MISSING';
  const cs = getComputedStyle(el);
  return cs.visibility === 'visible' && cs.pointerEvents !== 'none' ? 'live' : cs.visibility === 'hidden' ? 'hidden' : 'no-pointer';
}, id);
// The element the browser would hand a press to at a screen point, as "what <which item>".
const topAt = (page, x, y) => page.evaluate(([x, y]) => {
  const el = document.elementFromPoint(x, y);
  if (!el) return 'null';
  const item = el.closest('.item');
  return `${el.id || el.className.split(' ')[0] || el.tagName}<${item?.dataset.id ?? '-'}>`;
}, [x, y]);
// The notes-layer flag, through the test hook: the ONE thing it is read for here is "was it
// saved", which is an on-disk fact the spec asserts below.
const flagOn = (page) => page.evaluate(() => document.getElementById('app').__pinboard.notes.showing);

// A label item record at board (x, y).
const label = (id, x, y, extra = {}) => ({ id, type: 'label', src: '', x, y, w: 220, h: 48, rotation: 0, text: id, color: '#ffffff', fontSize: 16, font: 'sans', bold: false, italic: false, ...extra });

// Drag from one screen point to another.
async function drag(page, x0, y0, x1, y1, steps = 8) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps });
  await page.mouse.up();
}

// ---------- the toggle ----------

test('n shows the overlay and the speaker notes layer, and n again hides both', async ({ page, pinboard }) => {
  // Given a board with one canvas item and one speaker notes item, the layer off at boot
  pinboard.seedBoard([{ name: 'T', items: [label('c', 100, 100), label('n1', 100, 300, { notes: true })] }]);
  await pinboard.openPage();
  expect(await overlayUp(page)).toBe(false);
  expect(await itemState(page, 'c')).toBe('live');
  expect(await itemState(page, 'n1')).toBe('hidden');

  // When n is pressed
  await press(page, 'n');

  // Then the overlay is on screen with a tint, and the notes item is live while the canvas item is not
  expect(await overlayUp(page)).toBe(true);
  expect(await overlayColor(page)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await itemState(page, 'n1')).toBe('live');
  expect(await itemState(page, 'c')).toBe('hidden');

  // And when n is pressed again, the overlay is gone and the canvas is back
  await press(page, 'n');
  expect(await overlayUp(page)).toBe(false);
  expect(await itemState(page, 'c')).toBe('live');
  expect(await itemState(page, 'n1')).toBe('hidden');
});

test('nothing on the speaker notes layer is clickable while the layer is off', async ({ page, pinboard }) => {
  // Given a speaker notes item sitting exactly where a canvas item is, the layer off
  pinboard.seedBoard([{ name: 'T', items: [label('n1', 100, 100, { notes: true }), label('c', 100, 100)] }]);
  await pinboard.openPage();
  // When the spot both items occupy is clicked
  await page.mouse.click(200, 120);
  // Then the press reached the canvas item, which is selected, and never the notes item
  await expect(page.locator('.item[data-id="c"]')).toHaveClass(/selected/);
  await expect(page.locator('.item[data-id="n1"]')).not.toHaveClass(/selected/);
});

// ---------- input: one layer at a time ----------

test('with the speaker notes layer on, a canvas item is not selected or dragged', async ({ page, pinboard }) => {
  // Given a canvas item and the speaker notes layer on
  pinboard.seedBoard([{ name: 'T', items: [label('c', 100, 100)] }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When the item is clicked, then dragged by 80px
  await page.mouse.click(200, 120);
  const x0 = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].x);
  await drag(page, 200, 120, 280, 120);
  // Then it was never selected and never moved
  await expect(page.locator('.item[data-id="c"]')).not.toHaveClass(/selected/);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].x)).toBe(x0);
});

test('with the speaker notes layer on, the eraser removes no canvas stroke', async ({ page, pinboard }) => {
  // Given a canvas stroke from (300,300) to (700,300), and the speaker notes layer on
  const stroke = { id: 's1', tool: 'line', color: '#ff3b30', width: 8, points: [300, 300, 700, 300] };
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, strokes: [stroke] }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When the eraser is dragged along the stroke's whole length
  await setTool(page, 'e');
  await drag(page, 280, 300, 720, 300);
  // Then the stroke is still in the model, and nothing was recorded to undo
  const strokes = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes.length);
  expect(strokes).toBe(1);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.history.canUndo)).toBe(false);
});

test('with the layer off, a press on a canvas item reaches it and the notes item is not selected', async ({ page, pinboard }) => {
  // Given both layers holding an item at the same place, the layer off
  pinboard.seedBoard([{ name: 'T', items: [label('n1', 100, 100, { notes: true }), label('c', 100, 100)] }]);
  await pinboard.openPage();
  // When the notes item is double-clicked where it would be
  await page.mouse.dblclick(200, 120);
  // Then the canvas item was interacted and the notes item was not
  await expect(page.locator('.item[data-id="c"]')).toHaveClass(/interact/);
  await expect(page.locator('.item[data-id="n1"]')).not.toHaveClass(/interact/);
});

test('with the speaker notes layer on, a notes item is draggable and empty board still pans', async ({ page, pinboard }) => {
  // Given a notes item at (100,100), the layer on
  pinboard.seedBoard([{ name: 'T', items: [label('n1', 100, 100, { notes: true })] }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When the notes item is dragged 80px right
  await drag(page, 200, 120, 280, 120);
  // Then it moved, and is selected
  await expect(page.locator('.item[data-id="n1"]')).toHaveClass(/selected/);
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items[0].x !== 100, null, { timeout: 3000 });
  // And when empty board is dragged, the camera pans — the overlay did not swallow the press
  const cam0 = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  await drag(page, 900, 650, 820, 590);
  const cam1 = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  expect(cam1).not.toEqual(cam0);
});

test('an item drag cut short by the toggle is rolled back, with nothing to undo', async ({ page, pinboard }) => {
  // Given a canvas item, with the pointer down on it and already dragged 60px (not released)
  pinboard.seedBoard([{ name: 'T', items: [label('c', 100, 100)] }]);
  await pinboard.openPage();
  await page.mouse.move(200, 120);
  await page.mouse.down();
  await page.mouse.move(260, 120, { steps: 4 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items[0].x !== 100, null, { timeout: 3000 });
  // When the layer is toggled mid-drag, and the button is then released over empty board
  await press(page, 'n');
  await page.mouse.up();
  // Then the item is back where the drag began — the toggle changed no item —
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items[0].x === 100, null, { timeout: 3000 });
  // And the abandoned move left no history entry
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.history.canUndo)).toBe(false);
});

// ---------- what is created while the layer is on ----------

// One item of each registered type, created while the speaker notes layer is on. Every type
// has a creation route a user can take, and the table below names one for each of the ten the
// registry lists (that list is pinned by src/items/index.test.mjs — a new type fails THAT
// test by name, and this table is extended in the same change).
const waitOne = (page) => page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 15000 });
const ROUTE = {
  markdown: async (page) => { await dropFiles(page, [fx('notes.md', 'text/markdown')], { x: 500, y: 400 }); await waitOne(page); },
  text: async (page) => { await dropFiles(page, [fx('plain.txt', 'text/plain')], { x: 500, y: 400 }); await waitOne(page); },
  pdf: async (page) => { await dropFiles(page, [fx('two-pages.pdf', 'application/pdf')], { x: 500, y: 400 }); await waitOne(page); },
  image: async (page) => { await dropFiles(page, [CHECKER], { x: 500, y: 400 }); await waitOne(page); },
  video: async (page) => { await dropFiles(page, [fx('six-seconds.mp4', 'video/mp4')], { x: 500, y: 400 }); await waitOne(page); },
  audio: async (page) => { await dropFiles(page, [fx('beep.wav', 'audio/wav')], { x: 500, y: 400 }); await waitOne(page); },
  html: async (page) => { await dropFiles(page, [fx('widget.html', 'text/html')], { x: 500, y: 400 }); await waitOne(page); },
  link: async (page) => { await pasteClipboard(page, { text: DEAD }); await waitOne(page); },
  label: async (page) => { await press(page, 't'); await waitOne(page); await page.keyboard.press('Escape'); },
  card: async (page) => { await page.locator('[data-action="card"]').click(); await waitOne(page); await page.keyboard.press('Escape'); },
};
const TYPES = Object.keys(ROUTE);

for (const type of TYPES) {
  test(`a ${type} created while the speaker notes layer is on is on it`, async ({ page, pinboard }) => {
    // Given an empty board with the speaker notes layer on
    pinboard.seedBoard([{ name: 'T' }]);
    await pinboard.openPage();
    await press(page, 'n');
    // When one item of this type is made, the way a user makes it
    await ROUTE[type](page);
    // Then it is on the speaker notes layer: flagged in the model, and live on screen
    const item = await page.evaluate(() => { const it = document.getElementById('app').__pinboard.store.tab.items[0]; return { type: it.type, notes: it.notes, id: it.id }; });
    expect(item.type).toBe(type);
    expect(item.notes).toBe(true);
    expect(await itemState(page, item.id)).toBe('live');
    // And it is gone when the layer is turned off
    await press(page, 'n');
    expect(await itemState(page, item.id)).toBe('hidden');
  });
}

test('a label and a stroke made on the canvas carry no layer flag', async ({ page, pinboard }) => {
  // Given an empty board on the canvas
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  // When a label is made with t and a line is drawn
  await press(page, 't');
  await page.keyboard.press('Escape');
  await waitOne(page);
  await setTool(page, 'l');
  await drag(page, 300, 300, 600, 500);
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.strokes.length === 1, null, { timeout: 3000 });
  // Then neither carries the key at all — the canvas is stored as the flag's absence, so a
  // board with nothing on the notes layer is saved exactly as it was before the layer existed
  const flags = await page.evaluate(() => {
    const t = document.getElementById('app').__pinboard.store.tab;
    return [t.items[0].notes, t.strokes[0].notes, 'notes' in t.items[0], 'notes' in t.strokes[0]];
  });
  expect(flags).toEqual([undefined, undefined, false, false]);
});

test('a stroke drawn while the speaker notes layer is on is on it', async ({ page, pinboard }) => {
  // Given the speaker notes layer on
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When a line is drawn
  await setTool(page, 'l');
  await drag(page, 300, 300, 600, 500);
  // Then the stroke carries the layer flag
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.strokes.length === 1, null, { timeout: 3000 });
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes[0].notes)).toBe(true);
  // And it is painted: the pixel at the line's midpoint is opaque. Waited on, not slept on —
  // Konva repaints on its own frame, so the model's "one stroke" lands before the pixel does.
  const alphaAt = (page) => page.evaluate(() => document.querySelector('#draw-layer canvas').getContext('2d').getImageData(450, 400, 1, 1).data[3]);
  await page.waitForFunction(() => document.querySelector('#draw-layer canvas').getContext('2d').getImageData(450, 400, 1, 1).data[3] > 200, null, { timeout: 3000 });
  // And when the layer is turned off, that pixel is empty again
  await press(page, 'n');
  await page.waitForFunction(() => document.querySelector('#draw-layer canvas').getContext('2d').getImageData(450, 400, 1, 1).data[3] === 0, null, { timeout: 3000 });
  expect(await alphaAt(page)).toBe(0);
});

// ---------- the model and the file ----------

test('toggling the layer changes no item and leaves board.json byte-identical', async ({ page, pinboard }) => {
  // Given a board on both layers whose boot save has landed
  pinboard.seedBoard([{ name: 'T', items: [label('c', 100, 100), label('n1', 100, 300, { notes: true })], strokes: [{ id: 's', tool: 'line', color: '#ff3b30', width: 4, points: [10, 10, 90, 90] }] }]);
  await pinboard.openPage();
  await expect.poll(() => pinboard.savedBoard()?.tabs?.length, { timeout: 8000 }).toBe(1);
  const before = readFileSync(pinboard.root + '/board.json', 'utf8');
  const itemsBefore = await page.evaluate(() => JSON.stringify(document.getElementById('app').__pinboard.store.tab.items));
  const saves = [];
  page.on('request', (r) => { if (r.url().includes('/save')) saves.push(r.url()); });
  // When the layer is toggled on and off again
  await press(page, 'n');
  await press(page, 'n');
  // Then every item is unchanged and no history entry was pushed
  expect(await page.evaluate(() => JSON.stringify(document.getElementById('app').__pinboard.store.tab.items))).toBe(itemsBefore);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.history.canUndo)).toBe(false);
  // And no save was even asked for — counted, not timed — so board.json is byte-identical
  expect(saves).toEqual([]);
  expect(readFileSync(pinboard.root + '/board.json', 'utf8')).toBe(before);
});

test('the layer flag is never saved: it starts off after a reload and is absent from board.json', async ({ page, pinboard }) => {
  // Given the speaker notes layer on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await press(page, 'n');
  expect(await flagOn(page)).toBe(true);
  // When the page is reloaded
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.getElementById('app').__pinboard.notes, null, { timeout: 10000 });
  // Then the layer is off again, and board.json never named it
  expect(await flagOn(page)).toBe(false);
  expect(await overlayUp(page)).toBe(false);
  expect(JSON.stringify(pinboard.savedBoard())).not.toMatch(/notesShowing|"notes":(true|false)/);
});

// ---------- camera, tabs, stack ----------

test('a pan and a zoom move and scale the speaker notes layer exactly as they do the canvas', async ({ page, pinboard }) => {
  // Given one item on each layer at the same board position, the layer off
  pinboard.seedBoard([{ name: 'T', items: [label('c', 400, 300), label('n1', 400, 300, { notes: true })] }]);
  await pinboard.openPage();
  // When the board is panned and then zoomed with the wheel
  await drag(page, 640, 600, 540, 540);
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -300);
  // Then the two item layers carry the SAME transform, whatever the camera is
  await page.waitForFunction(() => {
    const c = document.getElementById('app').__pinboard.board.camera;
    return c.scale > 1.01 && document.getElementById('app').__pinboard.board.zoom === null;
  }, null, { timeout: 5000 });
  const t = await page.evaluate(() => [document.getElementById('item-layer').style.transform, document.getElementById('notes-item-layer').style.transform]);
  expect(t[0]).toBe(t[1]);
  // And both items are live in turn on that shared camera, each where the other was
  expect(await itemState(page, 'c')).toBe('live');
  await press(page, 'n');
  expect(await itemState(page, 'n1')).toBe('live');
  const box = (id) => page.locator(`.item[data-id="${id}"]`).boundingBox();
  const cb = await box('c'), nb = await box('n1');
  expect(Math.round(cb.x)).toBe(Math.round(nb.x));
  expect(Math.round(cb.y)).toBe(Math.round(nb.y));
});

test('the layer flag survives a tab switch', async ({ page, pinboard }) => {
  // Given two tabs and the speaker notes layer on over the first
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When the other tab is made active
  await press(page, 'PageDown');
  // Then the layer is still on, and the notes content shown is the new tab's
  expect(await flagOn(page)).toBe(true);
  expect(await overlayUp(page)).toBe(true);
  // And each tab holds its own notes content
  await press(page, 't');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 5000 });
  await press(page, 'PageUp');
  const perTab = await page.evaluate(() => document.getElementById('app').__pinboard.store.board.tabs.map((t) => t.items.length));
  expect(perTab).toEqual([0, 1]);
});

test('the speaker notes layer paints above everything except the toolbars and the tab bar', async ({ page, pinboard }) => {
  // Given a canvas stroke and a notes item whose paths cross, the layer on
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [label('n1', 300, 300, { notes: true, w: 400, h: 80, fontSize: 40 })], strokes: [{ id: 's', tool: 'line', color: '#ff3b30', width: 30, points: [200, 340, 900, 340] }] }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When the pixel is read where the notes item's text sits over the stroke's path
  const under = await page.evaluate(() => {
    // The stroke is a Konva canvas at z 5; the notes item is DOM. If DOM is on top, the
    // browser hit-tests the notes item at that point even though a stroke is painted there.
    const el = document.elementFromPoint(500, 340);
    return el.closest('.item')?.dataset.id ?? 'none';
  });
  // Then the notes item is what the browser finds there — it is above the strokes
  expect(under).toBe('n1');
  // And the rail and the toolbar are above the notes layer: each is still the top element
  // over its own area
  const overRail = await topAt(page, 1240, 300);
  const overToolbar = await topAt(page, 640, 30);
  expect(overRail).toMatch(/^rail</);
  expect(overToolbar).toMatch(/^(tool-btn|toolbar)</);
});

test('a saved speaker notes item is still on the layer after a reload', async ({ page, pinboard }) => {
  // Given a notes item created live, saved, and the layer off
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await press(page, 'n');
  await press(page, 't');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 5000 });
  await press(page, 'n');
  // When the save has landed and the page is reloaded
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.length, { timeout: 8000 }).toBe(1);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
  // Then the item is on the speaker notes layer: hidden at boot, live once the layer is on
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].id);
  expect(await itemState(page, id)).toBe('hidden');
  await press(page, 'n');
  expect(await itemState(page, id)).toBe('live');
});
