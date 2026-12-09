// The laser pointer end to end: toggle by key and by button, the cursor replaced everywhere,
// the trail painting without ever being the hit target, clicks passing through, tracking
// INSIDE iframe items, and the model untouched. Every test arranges its own board.
import { test, expect, dropFiles, waitForSavedBoard } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const laserState = (page) => page.evaluate(() => ({
  flag: document.documentElement.dataset.laser ?? null,
  layerHidden: document.getElementById('laser-layer').hidden,
  btnActive: document.querySelector('.laser-btn').classList.contains('active'),
  color: document.getElementById('app').__pinboard.laser.color(),
}));

const cursorOf = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).cursor : 'MISSING'; }, sel);

// Painted (non-transparent) pixels on the laser canvas.
const paintedPixels = (page) => page.evaluate(() => {
  const c = document.querySelector('#laser-layer canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
  return n;
});

const head = (page) => page.evaluate(() => document.getElementById('app').__pinboard.laser.head());

// Sweep the pointer through pts and wait until the trail's head IS the last point (the
// condition the tests assert on), rather than sleeping for the events to flush.
//
// The trail is pruned on a clock: the laser clears its points once the newest is older than
// LIFETIME_MS (400 ms). So a poll that starts late — under a loaded machine, many ms after
// the last move — can find the head already faded and never match. The move is therefore
// re-issued while polling: every attempt first plants the last point again, so the head being
// asserted is always fresh and the wait cannot outrun the fade.
async function moveThrough(page, pts) {
  for (const [x, y] of pts) await page.mouse.move(x, y);
  const [x, y] = pts[pts.length - 1];
  for (let i = 0; i < 100; i++) {
    // A 1px detour then back, so the point is re-emitted even if the browser coalesces a
    // move to an unchanged position.
    await page.mouse.move(x + 1, y);
    await page.mouse.move(x, y);
    const h = await page.evaluate(() => document.getElementById('app').__pinboard.laser.head());
    if (h && Math.abs(h.x - x) < 1 && Math.abs(h.y - y) < 1) return;
  }
  throw new Error('the trail head never reached the last pointer point');
}

const HTML = { name: 'clickme.html', mimeType: 'text/html', buffer: readFileSync(new URL('../test/fixtures/clickme.html', import.meta.url)) };
const TXT = { name: 'plain.txt', mimeType: 'text/plain', buffer: readFileSync(new URL('../test/fixtures/plain.txt', import.meta.url)) };
const PDF = { name: 'three-pages-text.pdf', mimeType: 'application/pdf', buffer: readFileSync(new URL('../test/fixtures/three-pages-text.pdf', import.meta.url)) };

// Drop one file, let its view mount, and return the item's screen box.
async function dropOne(page, pinboard, file, at) {
  await dropFiles(page, [file], at);
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 20000 });
  if (file.name.endsWith('.pdf')) {
    await page.waitForFunction(() => {
      const f = document.querySelector('iframe.item-pdf-frame');
      const a = f?.contentWindow?.PDFViewerApplication;
      const p0 = a?.pdfViewer?.getPageView(0);
      return a?.pdfViewer?.pagesCount > 0 && !!p0?.canvas && !!p0?.textLayer?.div && !!p0?.annotationEditorLayer?.div;
    }, null, { timeout: 30000 });
  }
  // The view is mounted once its frame (if any) holds a real, loaded document.
  await page.waitForFunction(() => [...document.querySelectorAll('.item iframe')].every((f) => { try { const d = f.contentDocument; return d && d.body && d.URL !== 'about:blank'; } catch { return false; } }));
  await page.mouse.click(40, 880); // deselect; leave any text field
  return page.locator('.item').first().boundingBox();
}

// Enter INTERACT on the item by double-clicking near its top (clear of any inner control).
async function interactAt(page, box) {
  await page.mouse.dblclick(box.x + box.width * 0.5, box.y + 20);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
}

// ---------- toggle ----------

test('pressing K turns the laser on and pressing K again turns it off', async ({ page, pinboard }) => {
  // Given a board with the laser off
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  expect((await laserState(page)).flag).toBeNull();
  // When K is pressed
  await page.keyboard.press('k');
  // Then the laser is on: the cursor flag is set, the layer is shown, the button is active
  const on = await laserState(page);
  expect(on.flag).toBe('1');
  // And K again turns it off
  await page.keyboard.press('k');
  const off = await laserState(page);
  expect(off.flag).toBeNull();
  expect(off.layerHidden).toBe(true);
  expect(off.btnActive).toBe(false);
});

test('the toolbar Laser button toggles the laser and shows its state', async ({ page, pinboard }) => {
  // Given the laser is off
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When the Laser button is clicked
  await page.locator('.laser-btn').click();
  // Then the laser is on and the button is marked active
  expect((await laserState(page)).flag).toBe('1');
  await expect(page.locator('.laser-btn')).toHaveClass(/active/);
  // And clicking it again turns the laser off and clears the active mark
  await page.locator('.laser-btn').click();
  expect((await laserState(page)).flag).toBeNull();
  await expect(page.locator('.laser-btn')).not.toHaveClass(/active/);
});

// ---------- cursor ----------

test('while the laser is on the cursor is none on every surface, and restored when off', async ({ page, pinboard }) => {
  // Given an image item on the board (so an item shield exists) and the laser off
  pinboard.seedBoard([{ name: 'T' }], {});
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 500, y: 400 });
  await page.waitForSelector('.item .item-shield');
  const SURFACES = ['#board', '.item-shield', '#rail', '#toolbar', '.tool-btn'];
  const before = await Promise.all(SURFACES.map((s) => cursorOf(page, s)));
  expect(before.every((c) => c !== 'none')).toBe(true);
  // When the laser is turned on
  await page.keyboard.press('k');
  // Then every surface computes cursor none
  for (const s of SURFACES) expect(await cursorOf(page, s), s).toBe('none');
  // And turning it off restores each surface's own cursor
  await page.keyboard.press('k');
  const after = await Promise.all(SURFACES.map((s) => cursorOf(page, s)));
  expect(after).toEqual(before);
});

// ---------- paint + hit target ----------

test('moving the mouse with the laser on paints a trail that fades once the mouse stops', async ({ page, pinboard }) => {
  // Given the laser is on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('k');
  // When the mouse sweeps across the board
  await moveThrough(page, [[300, 300], [500, 320], [700, 340]]);
  // Then the laser canvas has painted pixels
  expect(await paintedPixels(page)).toBeGreaterThan(0);
  // And once the trail has faded (its lifetime is a fraction of a second) the canvas is clear again
  await expect.poll(() => paintedPixels(page), { timeout: 3000 }).toBe(0);
});

test('the laser layer is never the hit target: the board and the toolbar receive the pointer', async ({ page, pinboard }) => {
  // Given the laser is on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('k');
  // When the pointer is over the board and over the toolbar
  const hits = await page.evaluate(() => [[640, 500], [640, 30]].map(([x, y]) => { const el = document.elementFromPoint(x, y); return !!el?.closest?.('#laser-layer'); }));
  // Then neither resolves inside the laser layer
  expect(hits).toEqual([false, false]);
});

// ---------- clicks pass through ----------

test('with the laser on a middle-drag still pans the camera', async ({ page, pinboard }) => {
  // Given the laser is on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('k');
  const before = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  // When the board is middle-dragged
  await page.mouse.move(600, 450);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(700, 500, { steps: 5 });
  await page.mouse.up({ button: 'middle' });
  // Then the camera moved
  const after = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  expect(after.x).not.toBe(before.x);
});

test('with the laser on the pen still draws a stroke', async ({ page, pinboard }) => {
  // Given the pen tool and the laser on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('p');
  await page.keyboard.press('k');
  // When a freehand stroke is drawn
  await page.mouse.move(400, 400);
  await page.mouse.down();
  await page.mouse.move(500, 450, { steps: 6 });
  await page.mouse.up();
  // Then the model holds one freehand stroke
  const strokes = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.strokes.map((s) => s.tool));
  expect(strokes).toEqual(['freehand']);
});

test('with the laser on a click inside an HTML item still reaches the item', async ({ page, pinboard }) => {
  // Given an HTML item with a button, in INTERACT, with the laser on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const box = await dropOne(page, pinboard, HTML, { x: 300, y: 150 });
  // The laser is turned on BEFORE interact: an interacted item owns the keyboard, so a
  // board key pressed after would never reach the board.
  await page.keyboard.press('k');
  await interactAt(page, box);
  // When the button inside the item is clicked
  const frame = page.frames().find((f) => f.url().includes('clickme.html'));
  await frame.locator('#b').click();
  // Then the item's own script saw the click
  expect(await frame.evaluate(() => window.clicks())).toBe(1);
});

test('with the laser on typing inside an HTML item still reaches the item', async ({ page, pinboard }) => {
  // Given an HTML item with an input, in INTERACT, with the laser on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const box = await dropOne(page, pinboard, HTML, { x: 300, y: 150 });
  // The laser is turned on BEFORE interact: an interacted item owns the keyboard, so a
  // board key pressed after would never reach the board.
  await page.keyboard.press('k');
  await interactAt(page, box);
  // When the input inside the item is typed into
  const frame = page.frames().find((f) => f.url().includes('clickme.html'));
  await frame.locator('#i').click();
  await page.keyboard.type('hi');
  // Then the item's input holds the text
  expect(await frame.locator('#i').inputValue()).toBe('hi');
});

// ---------- tracking inside frames ----------

test('inside an interacted HTML item the trail follows the pointer exactly', async ({ page, pinboard }) => {
  // Given an HTML item in INTERACT with the laser on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const box = await dropOne(page, pinboard, HTML, { x: 300, y: 150 });
  // The laser is turned on BEFORE interact: an interacted item owns the keyboard, so a
  // board key pressed after would never reach the board.
  await page.keyboard.press('k');
  await interactAt(page, box);
  // When the pointer sweeps inside the item
  const pts = [[box.x + 200, box.y + 220], [box.x + 300, box.y + 300], [box.x + 400, box.y + 350]];
  await moveThrough(page, pts);
  // Then the trail head is the pointer's last position
  const last = pts[pts.length - 1];
  const h = await head(page);
  expect(h).not.toBeNull();
  expect(Math.abs(h.x - last[0])).toBeLessThan(1);
  expect(Math.abs(h.y - last[1])).toBeLessThan(1);
});

test('inside an interacted text item the trail follows the pointer exactly', async ({ page, pinboard }) => {
  // Given a text item in INTERACT with the laser on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const box = await dropOne(page, pinboard, TXT, { x: 300, y: 150 });
  // The laser is turned on BEFORE interact: an interacted item owns the keyboard, so a
  // board key pressed after would never reach the board.
  await page.keyboard.press('k');
  await interactAt(page, box);
  // When the pointer sweeps inside the item
  const pts = [[box.x + 100, box.y + 150], [box.x + 250, box.y + 260], [box.x + 400, box.y + 330]];
  await moveThrough(page, pts);
  // Then the trail head is the pointer's last position
  const last = pts[pts.length - 1];
  const h = await head(page);
  expect(h).not.toBeNull();
  expect(Math.abs(h.x - last[0])).toBeLessThan(1);
  expect(Math.abs(h.y - last[1])).toBeLessThan(1);
});

test('inside an interacted PDF item the trail follows the pointer exactly and the cursor is hidden there', async ({ page, pinboard }) => {
  // Given a PDF item in INTERACT with the laser on
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const box = await dropOne(page, pinboard, PDF, { x: 300, y: 120 });
  // The laser is turned on BEFORE interact: an interacted item owns the keyboard, so a
  // board key pressed after would never reach the board.
  await page.keyboard.press('k');
  await interactAt(page, box);
  // When the pointer sweeps inside the viewer
  const pts = [[box.x + 80, box.y + 120], [box.x + 200, box.y + 250], [box.x + 350, box.y + 400]];
  await moveThrough(page, pts);
  // Then the trail head is the pointer's last position
  const last = pts[pts.length - 1];
  const h = await head(page);
  expect(h).not.toBeNull();
  expect(Math.abs(h.x - last[0])).toBeLessThan(1);
  expect(Math.abs(h.y - last[1])).toBeLessThan(1);
  // And the viewer's own document hides the cursor
  const frameCursor = await page.evaluate(() => { const f = document.querySelector('iframe.item-pdf-frame'); return getComputedStyle(f.contentDocument.body).cursor; });
  expect(frameCursor).toBe('none');
});

// ---------- the model is untouched ----------

test('toggling the laser leaves the model, the change log and board.json untouched', async ({ page, pinboard }) => {
  // Given a board with one stroke and a saved board.json, laser off
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('p');
  const savedBefore = JSON.stringify(pinboard.savedBoard());
  await page.mouse.move(400, 400); await page.mouse.down(); await page.mouse.move(500, 450, { steps: 6 }); await page.mouse.up();
  await waitForSavedBoard(pinboard, savedBefore); // the stroke is on disk
  const before = await page.evaluate(() => ({ strokes: JSON.stringify(document.getElementById('app').__pinboard.store.tab.strokes), items: JSON.stringify(document.getElementById('app').__pinboard.store.tab.items) }));
  const savedWithStroke = JSON.stringify(pinboard.savedBoard());
  // When the laser is toggled on and off and the save debounce has had time to fire
  await page.keyboard.press('k');
  await page.keyboard.press('k');
  // The interval is the behaviour: a save the toggle might trigger would land within it.
  await page.waitForTimeout(1500);
  // Then the model is identical
  const after = await page.evaluate(() => ({ strokes: JSON.stringify(document.getElementById('app').__pinboard.store.tab.strokes), items: JSON.stringify(document.getElementById('app').__pinboard.store.tab.items) }));
  expect(after).toEqual(before);
  // And board.json was not rewritten by the toggle
  expect(JSON.stringify(pinboard.savedBoard())).toBe(savedWithStroke);
});

test('a laser toggle emits no change event', async ({ page, pinboard }) => {
  // Given a listener counting the store's change events, laser off
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.evaluate(() => { window.__changes = 0; document.getElementById('app').__pinboard.store.on((k) => { if (k === 'change') window.__changes++; }); });
  // When the laser is toggled on and off
  await page.keyboard.press('k');
  await page.keyboard.press('k');
  // The interval is the behaviour here: nothing may fire over the next moments, so wait them out.
  await page.waitForTimeout(300);
  // Then no change event fired
  expect(await page.evaluate(() => window.__changes)).toBe(0);
});

// ---------- colour ----------

test('the colour chip changes the laser colour without toggling it', async ({ page, pinboard }) => {
  // Given the laser is off
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When the chip's input reports a new colour
  await page.evaluate(() => { const i = document.querySelector('.laser-chip input'); i.value = '#00ff00'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  // Then the laser's colour changed and the laser stayed off
  const s = await laserState(page);
  expect(s.color).toBe('#00ff00');
  expect(s.flag).toBeNull();
});

test('the laser colour resets to the default on reload', async ({ page, pinboard }) => {
  // Given a non-default laser colour
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.evaluate(() => { const i = document.querySelector('.laser-chip input'); i.value = '#00ff00'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  expect((await laserState(page)).color).toBe('#00ff00');
  // When the page is reloaded
  await pinboard.openPage();
  // Then the colour is the default again
  expect((await laserState(page)).color).toBe('#ff3b30');
});
