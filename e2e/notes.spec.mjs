// The speaker notes layer: what only a browser can prove — that n shows and hides the layer
// and its overlay, that the hidden layer is painted but unreachable, that a gesture on one
// layer never touches the other, that both layers share the camera, where the layer sits in
// the stack, and what lands in board.json. The model facts (the flag, its serialization, what
// loads) are unit-tested in src/core/notes-layer.test.mjs. Each test seeds its own board.
import { test, expect, setTool, press, dropFiles, pasteClipboard } from './fixture.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { join } from 'node:path';

const fx = (name, mimeType) => ({ name, mimeType, buffer: readFileSync(new URL('../test/fixtures/' + name, import.meta.url)) });
const CHECKER = fx('checker.png', 'image/png');
// A 4×4 opaque pure-green PNG, inline: the one colour a pixel is asserted against exactly, so
// "is the canvas still painted under the overlay" is a fact about a known value and not about
// how a theme's two near-blacks differ. It is written into the project's pins/ as green.png.
const GREEN_PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 2, 0, 0, 0, 38, 147, 9, 41, 0, 0, 0, 15, 73, 68, 65, 84, 120, 218, 99, 96, 248, 207, 128, 64, 196, 113, 0, 158, 163, 15, 241, 220, 204, 216, 79, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
// A URL nothing answers on: the server's probe is refused at once, offline, and the paste
// stays a link item (the same arrangement paste.spec.mjs uses).
const DEAD = 'http://127.0.0.1:1/notes-layer';

// ---------- readers (screen facts unless a comment says otherwise) ----------

// The speaker notes layer is on screen: its sheet — the one element that holds everything
// on the layer, the wash included — is neither hidden nor display:none.
const overlayUp = (page) => page.evaluate(() => {
  const sheet = document.querySelector('.board-layer[data-layer="notes"]');
  return !!sheet && !sheet.hidden && getComputedStyle(sheet).display !== 'none';
});
const overlayColor = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.notes-overlay')).backgroundColor);
// A wrapper's state on screen, as the browser itself decides it.
//   live     painted, and a press on it lands on it
//   ghost    painted, and a press on it falls through to what is beneath (the board)
//   hidden   not painted at all
// "Painted" is NOT read from computed styles: a wrapper under the notes overlay reports
// visibility "visible" while the overlay is display:none, so that would call an unpainted
// notes item painted. It is whether the wrapper's own box has area on screen — a
// display:none ancestor gives it a 0×0 rect — and reachability is asked the only way that is
// honest for `inert`, which no computed style reports: at a point INSIDE the wrapper that is
// on screen, what would the browser hand a press to? The wrapper's centre is not that point
// for every item: a dropped document is created at its natural size under the drop, and one
// 640×800 dropped at y=400 has its centre exactly off the bottom of the viewport, where
// elementFromPoint answers null. So the point is the centre clamped into the viewport.
const itemState = (page, id) => page.evaluate((id) => {
  const el = document.querySelector(`.item[data-id="${id}"]`);
  if (!el) return 'MISSING';
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return 'hidden';
  const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return 'off-screen';
  const hit = document.elementFromPoint(x, y);
  return hit && el.contains(hit) ? 'live' : 'ghost';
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

// The colour of one screen pixel. The one reader for the fact only pixels can prove: that
// the canvas is still painted under the notes layer's tint.
const pixelAt = async (page, x, y) => {
  const buf = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = 1; c.height = 1;
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
  }, buf.toString('base64'));
};

// Wait until the pixel at (x, y) no longer reads as `was`, an RGB triple read before a
// screen change. The change is applied on a later frame (a toggle un-hides a stage; Konva
// repaints on its own frame), so an after-read taken at once can land on a frame from before
// it. Polled from outside the page — a page cannot screenshot itself — and the condition is
// "it moved", never the value the test is about to assert.
async function pixelChangedFrom(page, x, y, was) {
  await expect.poll(async () => (await pixelAt(page, x, y)).join(','), { timeout: 3000 }).not.toBe(was.join(','));
}

// WHICH STAGE PAINTS A PIXEL. There is one Konva stage per layer: '#draw-layer' holds the
// canvas's strokes and '#draw-layer-notes' the speaker notes layer's. A stage's own canvas is
// transparent wherever its own strokes are not, whatever the other stage paints, so reading
// one stage's canvas (getImageData on its 2d context, inside a waitForFunction because Konva
// repaints on its own frame) says which stage paints there. The SCREEN's colour — pixelAt
// below — does not: both stages are composited together, under the overlay.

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

  // Then the overlay is on screen with a tint, the notes item is live, and the canvas item
  // is still painted but a press on it no longer lands on it
  expect(await overlayUp(page)).toBe(true);
  expect(await overlayColor(page)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await itemState(page, 'n1')).toBe('live');
  expect(await itemState(page, 'c')).toBe('ghost');

  // And when n is pressed again, the overlay is gone, the canvas item is live again, and the
  // notes item is not painted at all — the notes layer lives inside the overlay, which is gone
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

// ---------- a toggle renders nothing on the canvas ----------

// A layer is its own element holding its own stack, and a toggle shows or hides whole layers.
// So nothing the canvas painted can be taken down and put back — the proof is that the very
// NODES are the same objects afterwards, still attached and still painting. A rebuild (an
// emptied Konva layer, a re-rendered SVG, a re-created wrapper) makes new nodes, and a handle
// taken before the toggle would then point at a node nobody paints.
test('a toggle rebuilds nothing on the canvas: its stroke, its connection and its item are the same nodes', async ({ page, pinboard }) => {
  // Given a canvas stroke, a canvas connection between two canvas items, and a speaker notes
  // item; each canvas node is held BEFORE the toggle
  const stroke = { id: 's', tool: 'line', color: '#ff3b30', width: 8, points: [100, 480, 700, 480] };
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [label('a', 100, 100), label('b', 400, 300), label('n1', 800, 100, { notes: true })], strokes: [stroke], connections: [{ id: 'k', from: 'a', to: 'b' }] }]);
  await pinboard.openPage();
  await page.waitForFunction(() => document.querySelector('#draw-layer canvas').getContext('2d').getImageData(400, 480, 1, 1).data[3] > 200, null, { timeout: 5000 });
  const held = await page.evaluateHandle(() => {
    const draw = document.getElementById('app').__pinboard.draw;
    const konvaLayer = draw.layer;                       // the canvas's Konva layer: its children are the stroke nodes
    return {
      strokeNode: konvaLayer.children.find((n) => n.id() === 's'),
      konvaLayer,
      canvas: document.querySelector('#draw-layer canvas'),
      line: document.querySelector('.connection-layer[data-layer="canvas"] .connection[data-id="k"]'),
      svg: document.querySelector('.connection-layer[data-layer="canvas"]'),
      wrapper: document.querySelector('.item[data-id="a"]'),
      itemsBand: document.getElementById('item-layer'),
    };
  });
  // When the speaker notes layer is turned on, then off again
  await press(page, 'n');
  expect(await overlayUp(page)).toBe(true);
  await press(page, 'n');
  expect(await overlayUp(page)).toBe(false);
  // Then every canvas node is the very object it was: the stroke is still a child of the same
  // Konva layer and paints on the same <canvas>, the line is still in the same SVG, and the
  // wrapper is still in the same items band
  const after = await page.evaluate((h) => ({
    strokeStillChild: h.konvaLayer.children.includes(h.strokeNode),
    strokeIsSame: h.konvaLayer.children.find((n) => n.id() === 's') === h.strokeNode,
    sameCanvas: document.querySelector('#draw-layer canvas') === h.canvas,
    lineStillInSvg: h.line.isConnected && h.svg.contains(h.line) && document.querySelector('.connection-layer[data-layer="canvas"] .connection[data-id="k"]') === h.line,
    sameSvg: document.querySelector('.connection-layer[data-layer="canvas"]') === h.svg,
    wrapperStillInBand: h.wrapper.isConnected && h.itemsBand.contains(h.wrapper) && document.querySelector('.item[data-id="a"]') === h.wrapper,
    sameBand: document.getElementById('item-layer') === h.itemsBand,
  }), held);
  expect(after).toEqual({ strokeStillChild: true, strokeIsSame: true, sameCanvas: true, lineStillInSvg: true, sameSvg: true, wrapperStillInBand: true, sameBand: true });
  // And the stroke is still painted on the screen
  await page.waitForFunction(() => document.querySelector('#draw-layer canvas').getContext('2d').getImageData(400, 480, 1, 1).data[3] > 200, null, { timeout: 5000 });
  await held.dispose();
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

test('with the speaker notes layer on, a canvas item is still painted beneath the overlay', async ({ page, pinboard }) => {
  // Given a canvas image of one flat green, and a speaker notes item placed well away from it
  // so nothing of the notes layer stands over the pixel that is read
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [{ id: 'g', type: 'image', src: 'pins/green.png', x: 100, y: 100, w: 200, h: 200, rotation: 0 }, label('n1', 800, 600, { notes: true })] }]);
  writeFileSync(join(pinboard.root, 'pins', 'green.png'), GREEN_PNG);
  await pinboard.openPage();
  // When the pixel at the image's centre is read with the layer off, and then on. The first
  // read is waited on, not taken at once: a seeded image is still loading when the app has
  // booted, and its box is the item background until it has painted.
  await page.waitForFunction(() => { const img = document.querySelector('.item[data-id="g"] img'); return !!img && img.complete && img.naturalWidth > 0; }, null, { timeout: 5000 });
  const off = await pixelAt(page, 200, 200);
  await press(page, 'n');
  const on = await pixelAt(page, 200, 200);
  // Then the image is painted in both: with the layer off it is its own colour exactly, and
  // with the layer on it is still green under the warm tint — nothing like the board behind
  expect(off).toEqual([0, 255, 0]);
  expect(on[1]).toBeGreaterThan(on[0]);
  expect(on[1]).toBeGreaterThan(on[2]);
  expect(on[1]).toBeGreaterThan(120);
  // And it is a ghost: painted, but a press on it does not land on it
  expect(await itemState(page, 'g')).toBe('ghost');
});

test('a canvas item\'s pinned file name and command bar are not painted over the speaker notes layer', async ({ page, pinboard }) => {
  // Given a canvas image whose file name is pinned, so its chip is shown whatever the mode
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'img', type: 'image', src: 'pins/checker.png', x: 100, y: 200, w: 200, h: 200, rotation: 0, pinned: true }] }]);
  writeFileSync(join(pinboard.root, 'pins', 'checker.png'), CHECKER.buffer);
  await pinboard.openPage();
  const chrome = (sel) => page.locator(`.item[data-id="img"] ${sel}`);
  await expect(chrome('.item-filename')).toBeVisible();
  // When the speaker notes layer is turned on
  await press(page, 'n');
  // Then the chip is gone from the paint, and so is the command bar — neither shows through
  // the overlay over a note
  await expect(chrome('.item-filename')).toBeHidden();
  await expect(chrome('.item-control-bar')).toBeHidden();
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

test('one eraser sweep on the speaker notes layer removes its stroke and leaves a canvas stroke on the same line', async ({ page, pinboard }) => {
  // Given a canvas stroke and a speaker notes stroke along the same line, the layer on
  const line = (id, extra = {}) => ({ id, tool: 'line', color: '#ff3b30', width: 8, points: [300, 300, 700, 300], ...extra });
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, strokes: [line('c'), line('n', { notes: true })] }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When the eraser is dragged along the line's whole length
  await setTool(page, 'e');
  await drag(page, 280, 300, 720, 300);
  // Then the sweep ran — it removed the notes stroke and left one undo entry for it —
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.strokes.length === 1, null, { timeout: 3000 });
  const left = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes.map((s) => [s.id, s.notes === true]));
  expect(left).toEqual([['c', false]]);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.history.canUndo)).toBe(true);
  // And undo puts the notes stroke back, on the speaker notes layer
  await press(page, 'Control+z');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.strokes.length === 2, null, { timeout: 3000 });
  const back = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes.map((s) => [s.id, s.notes === true]));
  expect(back).toEqual([['c', false], ['n', true]]);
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

test('a stroke cut short by the toggle is dropped, with nothing to undo on either layer', async ({ page, pinboard }) => {
  // Given the pen tool, the speaker notes layer on, and a stroke begun and half drawn (not released)
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  await press(page, 'n');
  await setTool(page, 'p');
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(500, 400, { steps: 6 });
  // When the layer is toggled mid-stroke, and the button is then released
  await press(page, 'n');
  await page.mouse.up();
  // Then the stroke was never committed: no stroke is in the model on either layer, and
  // the abandoned gesture left no history entry
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes.length)).toBe(0);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.history.canUndo)).toBe(false);
  // And nothing of it is left painted on the stage it was being drawn on. Waited on, not read
  // once: the cancel rebuilds the stage and Konva paints a rebuild on its own frame.
  await page.waitForFunction(() => document.querySelector('#draw-layer-notes canvas').getContext('2d').getImageData(400, 350, 1, 1).data[3] === 0, null, { timeout: 3000 });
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
    // Then it is on the speaker notes layer: flagged in the model, and live on screen —
    // waited on rather than read once, because the view is still mounting when the model
    // first holds the item (waitOne), and a wrapper is created before its content is
    const item = await page.evaluate(() => { const it = document.getElementById('app').__pinboard.store.tab.items[0]; return { type: it.type, notes: it.notes, id: it.id }; });
    expect(item.type).toBe(type);
    expect(item.notes).toBe(true);
    await page.waitForFunction((id) => document.querySelector(`.item[data-id="${id}"]`)?.getBoundingClientRect().width > 0, item.id, { timeout: 5000 });
    expect(await itemState(page, item.id)).toBe('live');
    // And it is not painted when the layer is turned off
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

// ---------- the tool survives a layer switch ----------
// A layer change moves WHICH stage a press lands on; it is not a tool change. The tool the
// user chose keeps working, on the layer switched to, with no second click on the toolbar.

// The alpha of one pixel on each layer's own stage: a stage's canvas is transparent wherever
// its own strokes are not, so it says which layer painted there. Waited on, never slept on —
// Konva repaints on its own frame.
const paintedOn = (page, notes) => page.waitForFunction((notes) => {
  const id = notes ? 'draw-layer-notes' : 'draw-layer';
  return document.querySelector(`#${id} canvas`).getContext('2d').getImageData(450, 400, 1, 1).data[3] > 200;
}, notes, { timeout: 3000 });
const bareOn = (page, notes) => page.waitForFunction((notes) => {
  const id = notes ? 'draw-layer-notes' : 'draw-layer';
  return document.querySelector(`#${id} canvas`).getContext('2d').getImageData(450, 400, 1, 1).data[3] === 0;
}, notes, { timeout: 3000 });

// A line across the middle of the board: its midpoint (450,400) is the pixel each test reads.
const LINE = (page) => drag(page, 300, 300, 600, 500);

test('a drawing tool chosen on the canvas keeps drawing, on the speaker notes layer, after n', async ({ page, pinboard }) => {
  // Given the line tool chosen while the canvas is showing
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  await setTool(page, 'l');
  // When the layer is switched with n, and a line is drawn with no further click on a tool
  await press(page, 'n');
  await LINE(page);
  // Then the tool is still the line tool, on the page and on the toolbar
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.draw.tool)).toBe('line');
  await expect(page.locator('.tool-btn[data-tool="line"]')).toHaveClass(/active/);
  // And the line was made, on the speaker notes layer
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.strokes.length === 1, null, { timeout: 3000 });
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes[0].notes)).toBe(true);
  // And it is painted on that layer's stage and on no other
  await paintedOn(page, true);
  await bareOn(page, false);
});

test('a drawing tool chosen on the speaker notes layer keeps drawing, on the canvas, after n', async ({ page, pinboard }) => {
  // Given the speaker notes layer on, and the line tool chosen on it
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  await press(page, 'n');
  await setTool(page, 'l');
  // When the layer is switched back with n, and a line is drawn with no further click
  await press(page, 'n');
  await LINE(page);
  // Then the line was made, on the canvas
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.strokes.length === 1, null, { timeout: 3000 });
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes[0].notes)).toBe(undefined);
  // And it is painted on the canvas's stage and on no other
  await paintedOn(page, false);
  await bareOn(page, true);
});

test('the crosshair follows the layer switched to, with the drawing tool unchanged', async ({ page, pinboard }) => {
  // Given the pen tool chosen while the canvas is showing: its stage wears the crosshair
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  await setTool(page, 'p');
  const cursors = () => page.evaluate(() => [document.getElementById('draw-layer'), document.getElementById('draw-layer-notes')].map((el) => el.style.cursor));
  expect(await cursors()).toEqual(['crosshair', 'default']);
  // When the layer is switched with n
  await press(page, 'n');
  // Then the crosshair is on the speaker notes layer's stage and off the canvas's — the one
  // place a press now draws says so
  expect(await cursors()).toEqual(['default', 'crosshair']);
  // And when it is switched back, so is the crosshair
  await press(page, 'n');
  expect(await cursors()).toEqual(['crosshair', 'default']);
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
  // And it is painted on the speaker notes layer's own stage, not the canvas's: the pixel at
  // the line's midpoint is opaque there and empty on the canvas's stage. Waited on, not slept
  // on — Konva repaints on its own frame, so the model's "one stroke" lands before the pixel.
  await page.waitForFunction(() => document.querySelector('#draw-layer-notes canvas').getContext('2d').getImageData(450, 400, 1, 1).data[3] > 200, null, { timeout: 3000 });
  // And the canvas's stage holds none of it
  await page.waitForFunction(() => document.querySelector('#draw-layer canvas').getContext('2d').getImageData(450, 400, 1, 1).data[3] === 0, null, { timeout: 3000 });
  // And when the layer is turned off, the stroke is still in the model but no longer painted
  await press(page, 'n');
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes[0].notes)).toBe(true);
  expect(await overlayUp(page)).toBe(false);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.board-layer[data-layer="notes"]')).display)).toBe('none');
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

test('a pan and a zoom carry the two drawing stages together', async ({ page, pinboard }) => {
  // Given one stroke on each layer at the same board position
  const line = (id, extra = {}) => ({ id, tool: 'line', color: '#ff3b30', width: 8, points: [300, 300, 700, 300], ...extra });
  pinboard.seedBoard([{ name: 'T', items: [label('c', 100, 600)], strokes: [line('c'), line('n', { notes: true })] }]);
  await pinboard.openPage();
  // When the board is panned, then zoomed with the wheel, and the glide has landed
  await drag(page, 640, 650, 540, 590);
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -300);
  await page.waitForFunction(() => {
    const c = document.getElementById('app').__pinboard.board.camera;
    return c.scale > 1.01 && document.getElementById('app').__pinboard.board.zoom === null;
  }, null, { timeout: 5000 });
  const tf = await page.evaluate(() => {
    const d = document.getElementById('app').__pinboard.draw;
    const one = (l) => ({ x: l.position().x, y: l.position().y, sx: l.scale().x, sy: l.scale().y });
    return { canvas: one(d.layer), notes: one(d.notesLayer), camera: d.camera().serialize() };
  });
  // Then the two Konva layers carry the SAME transform, and it is the camera's
  expect(tf.notes).toEqual(tf.canvas);
  expect([tf.canvas.x, tf.canvas.y]).toEqual([tf.camera.x, tf.camera.y]);
  expect(tf.canvas.sx).toBeCloseTo(tf.camera.scale, 9);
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
  // Given a notes item with a canvas stroke crossing it, the layer on. A canvas stroke is
  // still painted under the overlay, so it is the one thing that could cover a notes item.
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [label('n1', 300, 300, { notes: true, w: 400, h: 80, fontSize: 40 })], strokes: [{ id: 's', tool: 'line', color: '#ff3b30', width: 30, points: [200, 340, 900, 340] }] }]);
  await pinboard.openPage();
  await press(page, 'n');
  // When the pixel is read where the notes item's text sits over the stroke's path
  const under = await page.evaluate(() => {
    // The stroke is a Konva canvas at z 5; the notes item is DOM, in the overlay's band. If
    // DOM is on top, the browser hit-tests the notes item at that point even though a stroke
    // is painted there.
    const el = document.elementFromPoint(500, 340);
    return el.closest('.item')?.dataset.id ?? 'none';
  });
  // Then the notes item is what the browser finds there — it is above the canvas's strokes
  expect(under).toBe('n1');
  // And the rail and the toolbar are above the notes layer: each is still the top element
  // over its own area
  const overRail = await topAt(page, 1240, 300);
  const overToolbar = await topAt(page, 640, 30);
  expect(overRail).toMatch(/^rail</);
  expect(overToolbar).toMatch(/^(tool-btn|toolbar)</);
});

test('the speaker notes layer\'s strokes paint above its overlay and below the chrome', async ({ page, pinboard }) => {
  // Given a stroke on the speaker notes layer, the layer on
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, strokes: [{ id: 's', tool: 'line', color: '#00ff00', width: 30, points: [200, 340, 900, 340], notes: true }] }]);
  await pinboard.openPage();
  const before = await pixelAt(page, 500, 340);
  await press(page, 'n');
  // When the z-index of each band is read, and the screen colour where the stroke is
  await pixelChangedFrom(page, 500, 340, before);
  // The z-index that competes with the rail is the SHEET's: a layer's bands are ordered inside
  // the sheet, which is one stacking context, so the whole sheet — ink included — is what
  // sits above or below the chrome.
  const z = await page.evaluate(() => ({ sheet: Number(getComputedStyle(document.querySelector('.board-layer[data-layer="notes"]')).zIndex), rail: Number(getComputedStyle(document.getElementById('rail')).zIndex) }));
  // Then the speaker notes layer's sheet is strictly below the rail. That its ink is above
  // its wash needs no number: inside the sheet the wash is the FIRST child and the ink is
  // painted over it, and the pixel read below is what proves that on screen.
  expect(z.sheet).toBeLessThan(z.rail);
  // And the stroke reads as its own colour on screen: the overlay does not tint it. Pure
  // green, the one colour the warm overlay cannot produce (it adds red and blue), so a
  // green that reads 0 red and 0 blue is above the wash and not under it.
  const [r, g, b] = await pixelAt(page, 500, 340);
  expect([r, b]).toEqual([0, 0]);
  expect(g).toBeGreaterThan(200);
});

// ---------- what each stage paints ----------

// The colour a screen pixel reads for an opaque colour under the overlay's wash. The wash is
// read from the stylesheet at run time, never copied into this file: what a tinted stroke
// must look like follows the overlay, so the test cannot drift from it.
async function underWash(page, rgb) {
  const wash = await page.evaluate(() => {
    const c = getComputedStyle(document.querySelector('.notes-overlay')).backgroundColor.match(/[\d.]+/g).map(Number);
    return { rgb: c.slice(0, 3), a: c[3] };
  });
  return rgb.map((v, i) => Math.round(v * (1 - wash.a) + wash.rgb[i] * wash.a));
}

test('with the speaker notes layer on, a canvas stroke stays painted beneath the overlay', async ({ page, pinboard }) => {
  // Given a canvas stroke of pure blue — the wash adds no green to it, and blue is the colour
  // the orange wash has least of — with the layer off
  const BLUE = [0, 0, 255];
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, strokes: [{ id: 's', tool: 'line', color: '#0000ff', width: 30, points: [200, 340, 900, 340] }] }]);
  await pinboard.openPage();
  // When the pixel at the stroke's midpoint is read, the layer is turned on, and it is read
  // again. The first read is waited on, not taken at once: Konva paints on its own frame, so
  // the model's stroke lands before the pixel does.
  await page.waitForFunction(() => document.querySelector('#draw-layer canvas').getContext('2d').getImageData(500, 340, 1, 1).data[3] > 200, null, { timeout: 3000 });
  const off = await pixelAt(page, 500, 340);
  await press(page, 'n');
  await pixelChangedFrom(page, 500, 340, off);
  const on = await pixelAt(page, 500, 340);
  // Then with the layer off it is the stroke's colour exactly
  expect(off).toEqual(BLUE);
  // And with the layer on it is still the stroke — under the wash, not the board behind it
  // and not the wash alone
  expect(on).toEqual(await underWash(page, BLUE));
});

test('with the speaker notes layer off, a stroke on it is not on screen', async ({ page, pinboard }) => {
  // Given a stroke on the speaker notes layer, where nothing else is painted, the layer off
  // at boot as it always is
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, strokes: [{ id: 's', tool: 'line', color: '#00ff00', width: 30, points: [200, 340, 900, 340], notes: true }] }]);
  await pinboard.openPage();
  // When the screen is read where the stroke would be, and the speaker notes layer's display
  const pixel = await pixelAt(page, 500, 340);
  const display = await page.evaluate(() => getComputedStyle(document.querySelector('.board-layer[data-layer="notes"]')).display);
  // Then the stroke is nowhere on screen — the pixel is the board behind it, with no green
  // in it — because the whole layer that holds it is not displayed
  expect(pixel[1]).toBeLessThan(60);
  expect(display).toBe('none');
});

test('with the speaker notes layer off, the notes strokes\' stage takes no pointer', async ({ page, pinboard }) => {
  // Given the pen tool chosen while the speaker notes layer is off
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await setTool(page, 'p');
  // When the two stages' pointer-events are read
  const pe = await page.evaluate(() => [document.getElementById('draw-layer').style.pointerEvents, document.getElementById('draw-layer-notes').style.pointerEvents]);
  // Then the canvas's stage takes the pointer and the notes stage does not
  expect(pe).toEqual(['auto', 'none']);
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
