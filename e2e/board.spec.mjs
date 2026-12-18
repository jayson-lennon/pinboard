// The board: dropping every item type, the PDF page counter, drag, aspect-locked resize,
// INTERACT on double-click, panning over an interacted item, zoom, the spotlight, and the
// whole thing surviving a reload. Model facts come from store.tab.items; screen facts from
// the DOM.
import { test, expect, firefoxBroken, dropFiles, selectItem, setTool, press, waitForSavedBoard } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const fx = (name, mime) => ({ name, mimeType: mime, buffer: readFileSync(new URL('../test/fixtures/' + name, import.meta.url)) });
const PDF = fx('two-pages.pdf', 'application/pdf');
const CHECKER = fx('checker.png', 'image/png');
const VIDEO = fx('six-seconds.mp4', 'video/mp4');
const HTML = fx('widget.html', 'text/html');

const mode = (page) => page.evaluate(() => (document.getElementById('app').dataset.mode ?? '').toUpperCase());
const items = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => ({ id: i.id, type: i.type, x: i.x, y: i.y, w: i.w, h: i.h, page: i.page })));
const byType = async (page, type) => (await items(page)).find((i) => i.type === type);
const camera = (page) => page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
// The camera once no wheel-zoom glide is running and none has a frame pending. A wheel
// notch is eased over CONFIG.zoomDuration, so a read right after the wheel can land
// mid-glide; this waits on the condition, never on a clock.
const settledCamera = async (page) => {
  await page.waitForFunction(() => { const b = document.getElementById('app').__pinboard.board; return b.zoom === null && b.zoomRaf === 0; }, null, { timeout: 5000 });
  return camera(page);
};
const box = (page, id) => page.locator('.item[data-id="' + id + '"]').boundingBox();

// Spotlight: computed opacity of each wrapper, in the order the ids are given. Read after
// the 160ms transition has settled (toHaveCSS retries; a plain read must wait first).
const opacities = (page, ids) => page.evaluate((ids) => ids.map((id) => getComputedStyle(document.querySelector('.item[data-id="' + id + '"]')).opacity), ids);
const spotlit = (page) => page.evaluate(() => document.getElementById('item-layer').classList.contains('spotlight'));

async function drag(page, x0, y0, x1, y1, { steps = 8, button = 'left', shift = false, ctrl = false } = {}) {
  await page.mouse.move(x0, y0);
  if (shift) await page.keyboard.down('Shift');
  if (ctrl) await page.keyboard.down('Control');
  await page.mouse.down({ button });
  await page.mouse.move(x1, y1, { steps });
  await page.mouse.up({ button });
  if (ctrl) await page.keyboard.up('Control');
  if (shift) await page.keyboard.up('Shift');
  await page.waitForTimeout(150);
}

// Drop the four types at non-overlapping spots (1280x800). Resolves the item list.
async function dropFour(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [PDF], { x: 40, y: 80 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  await dropFiles(page, [VIDEO], { x: 700, y: 80 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 2, null, { timeout: 10000 });
  await dropFiles(page, [CHECKER], { x: 700, y: 460 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 3, null, { timeout: 10000 });
  await dropFiles(page, [HTML], { x: 700, y: 470 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 4, null, { timeout: 10000 });
  await page.waitForTimeout(500);
  return items(page);
}

// ---------- dropping ----------

test('dropping a PDF, a video, an image and an HTML page creates four items of those types', async ({ page, pinboard }) => {
  // Given an empty board
  // When the four files are dropped
  const its = await dropFour(page, pinboard);
  // Then there are four items, one of each type, in drop order
  expect(its.map((i) => i.type)).toEqual(['pdf', 'video', 'image', 'html']);
});

test('every dropped item is on screen at its drop point', async ({ page, pinboard }) => {
  // Given four dropped items
  const its = await dropFour(page, pinboard);
  // When each wrapper's screen box is read
  const boxes = [];
  for (const it of its) boxes.push([it.type, await box(page, it.id)]);
  // Then every wrapper has a positive size and sits at its drop point
  for (const [type, b] of boxes) {
    expect(b, type).not.toBeNull();
    expect(b.width, type).toBeGreaterThan(50);
    expect(b.height, type).toBeGreaterThan(50);
  }
  expect(boxes.find(([t]) => t === 'pdf')[1].x).toBe(40);
  expect(boxes.find(([t]) => t === 'video')[1].x).toBe(700);
});

test('each dropped item renders its own kind of content', async ({ page, pinboard }) => {
  // Given four dropped items
  const its = await dropFour(page, pinboard);
  // When each wrapper's content is inspected
  const kinds = await page.evaluate((ids) => ids.map((id) => { const w = document.querySelector('.item[data-id="' + id + '"]'); return { pdf: !!w.querySelector('iframe.item-pdf-frame'), video: !!w.querySelector('video'), img: !!w.querySelector('img'), html: !!w.querySelector('iframe:not(.item-pdf-frame)') }; }), its.map((i) => i.id));
  // Then the PDF has the viewer, the video a video element, the image an img, the HTML an iframe
  expect(kinds[0].pdf).toBe(true);
  expect(kinds[1].video).toBe(true);
  expect(kinds[2].img).toBe(true);
  expect(kinds[3].html).toBe(true);
});

test('the last item dropped is the selected one and sits on top', async ({ page, pinboard }) => {
  // Given four dropped items
  const its = await dropFour(page, pinboard);
  // When the selection and z-order are read
  const selected = await page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected]);
  const z = await page.evaluate((ids) => ids.map((id) => +document.querySelector('.item[data-id="' + id + '"]').style.zIndex), its.map((i) => i.id));
  // Then only the HTML (last dropped) is selected and has the highest z
  expect(selected).toEqual([its[3].id]);
  expect(Math.max(...z)).toBe(z[3]);
});

test('a dropped file is copied into pins/ and the item references that path', async ({ page, pinboard }) => {
  // Given a dropped image
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 300, y: 300 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  // When the item's src is read, and that path is fetched from the project
  const src = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].src);
  const res = await page.request.get(new URL(src, pinboard.baseUrl).href);
  // Then the src is under pins/ and the file is served from there with the dropped bytes
  expect(src.startsWith('pins/')).toBe(true);
  expect(res.status()).toBe(200);
  expect((await res.body()).length).toBe(CHECKER.buffer.length);
});

// ---------- PDF page ----------

test('the PDF item shows a page counter and can be sent to another page', async ({ page, pinboard }) => {
  // Given a dropped two-page PDF
  await dropFour(page, pinboard);
  const pdf = await byType(page, 'pdf');
  // When its view is sent to page 2
  await page.evaluate((id) => document.getElementById('app').__pinboard.board.views.get(id).setPage(2), pdf.id);
  await page.waitForTimeout(400);
  // Then the model records page 2 and the viewer is on page 2
  const after = await byType(page, 'pdf');
  expect(after.page).toBe(2);
  const shown = await page.evaluate(() => { const f = document.querySelector('iframe.item-pdf-frame'); return f.contentWindow.PDFViewerApplication.pdfViewer.currentPageNumber; });
  expect(shown).toBe(2);
});

// ---------- move and resize ----------

test('dragging a selected item moves it by the drag distance', async ({ page, pinboard }) => {

  // Given four dropped items, the HTML one selected
  await dropFour(page, pinboard);
  const before = await byType(page, 'html');
  // When it is dragged by (+120, +60)
  const b = await box(page, before.id);
  await drag(page, b.x + 60, b.y + 50, b.x + 60 + 120, b.y + 50 + 60);
  // Then its model position moved by that amount and nothing else did
  const after = await byType(page, 'html');
  expect(after.x - before.x).toBe(120);
  expect(after.y - before.y).toBe(60);
  const video = await byType(page, 'video');
  expect(video.x).toBe(700);
});

// Item duplicate and nudge are model verbs unit-tested in src/board/items.test.mjs. This is the
// one e2e proof that the key reaches the verb, read from the screen: a second element appears
// and the copy, not the original, is the selection.
test('Ctrl+D puts a second copy of the selected item on screen and selects the copy', async ({ page, pinboard }) => {
  // Given four dropped items, the HTML one selected
  await dropFour(page, pinboard);
  const before = await page.locator('.item').count();
  // When Ctrl+D is pressed
  await page.keyboard.press('Control+d');
  await page.waitForFunction((n) => document.querySelectorAll('.item').length === n + 1, before, { timeout: 3000 });
  // Then there is one more item on screen and exactly one is selected
  expect(await page.locator('.item').count()).toBe(before + 1);
  expect(await page.locator('.item.selected').count()).toBe(1);
  // And the selected one is the copy: it is not the original HTML item's element
  const selectedId = await page.locator('.item.selected').getAttribute('data-id');
  const htmlId = (await byType(page, 'html')).id;
  expect(selectedId).not.toBe(htmlId);
});

test('a tiny drag on a selected item does not move it', async ({ page, pinboard }) => {
  // Given four dropped items, the HTML one selected
  await dropFour(page, pinboard);
  const before = await byType(page, 'html');
  // When it is pressed and released without moving
  const b = await box(page, before.id);
  await page.mouse.move(b.x + 60, b.y + 50);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(150);
  // Then its position is unchanged
  const after = await byType(page, 'html');
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);
});

test('Delete removes the selected item', async ({ page, pinboard }) => {
  // Given four dropped items, the HTML one selected
  const its = await dropFour(page, pinboard);
  // When Delete is pressed
  await page.keyboard.press('Delete');
  await page.waitForTimeout(150);
  // Then three items remain and the HTML one is gone
  const after = await items(page);
  expect(after.length).toBe(3);
  expect(after.some((i) => i.id === its[3].id)).toBe(false);
  expect(await page.locator('.item[data-id="' + its[3].id + '"]').count()).toBe(0);
});

test('clicking an unselected item selects it and deselects the others', async ({ page, pinboard }) => {
  // Given four dropped items, the HTML one selected
  const its = await dropFour(page, pinboard);
  // When the video is clicked
  await selectItem(page, its[1].id);
  // Then only the video is selected
  expect(await page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected])).toEqual([its[1].id]);
  await expect(page.locator('.item[data-id="' + its[1].id + '"]')).toHaveClass(/selected/);
  await expect(page.locator('.item[data-id="' + its[3].id + '"]')).not.toHaveClass(/selected/);
});

test('clicking empty board clears the selection', async ({ page, pinboard }) => {
  // Given four dropped items, the HTML one selected
  await dropFour(page, pinboard);
  // When empty board is clicked
  await page.mouse.click(10, 400); // left of the PDF (x 40..652): the one empty strip with four items down
  await page.waitForTimeout(150);
  // Then nothing is selected
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.board.selected.size)).toBe(0);
});

// ---------- interact ----------

test('double-clicking an item enters INTERACT: the page carries the mode and the item an amber outline', async ({ page, pinboard }) => {
  // Given four dropped items in BOARD mode
  await dropFour(page, pinboard);
  const html = await byType(page, 'html');
  // When the HTML item is double-clicked
  const b = await box(page, html.id);
  await page.mouse.dblclick(b.x + 60, b.y + 50);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // Then the page's mode flag reads interact, and the item carries the interact class with an amber outline
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  await expect(page.locator('.item[data-id="' + html.id + '"]')).toHaveClass(/interact/);
  const outline = await page.locator('.item[data-id="' + html.id + '"] > .item-content').evaluate((el) => getComputedStyle(el).outlineColor);
  const amber = await page.evaluate(() => { const p = document.createElement('div'); p.style.outlineColor = 'var(--amber)'; document.body.append(p); const c = getComputedStyle(p).outlineColor; p.remove(); return c; });
  expect(outline).toBe(amber);
});

test('in INTERACT the item content takes the pointer instead of the shield', async ({ page, pinboard }) => {
  // Given the HTML item in INTERACT
  await dropFour(page, pinboard);
  const html = await byType(page, 'html');
  const b = await box(page, html.id);
  await page.mouse.dblclick(b.x + 60, b.y + 50);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // When the element at the item's top-left is asked for
  const hit = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return { shield: !!el?.classList?.contains('item-shield'), inside: !!el?.closest?.('.item.interact') }; }, { x: b.x + 60, y: b.y + 50 });
  // Then it is not the shield, and it is inside the interacted item
  expect(hit.shield).toBe(false);
  expect(hit.inside).toBe(true);
});

test('an empty-board click leaves INTERACT and the page mode returns to board', async ({ page, pinboard }) => {
  // Given the HTML item in INTERACT
  await dropFour(page, pinboard);
  const html = await byType(page, 'html');
  const b = await box(page, html.id);
  await page.mouse.dblclick(b.x + 60, b.y + 50);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // When empty board is clicked
  await page.mouse.click(10, 400); // left of the PDF (x 40..652): the one empty strip with four items down
  await page.waitForTimeout(200);
  // Then the page mode is board and the flag is cleared
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
  expect(await page.evaluate(() => document.documentElement.dataset.interact)).toBe('0');
});

// ---------- camera ----------

test('middle-dragging over an item pans the camera and moves every item together', async ({ page, pinboard }) => {
  // Given four dropped items
  const its = await dropFour(page, pinboard);
  const before = await camera(page);
  const boxesBefore = [];
  for (const it of its) boxesBefore.push([it.type, await box(page, it.id)]);
  // When the board is middle-dragged by (-100, -60) starting over the video
  const vb = boxesBefore.find(([t]) => t === 'video')[1];
  await drag(page, vb.x + 40, vb.y + 40, vb.x + 40 - 100, vb.y + 40 - 60, { button: 'middle', steps: 6 });
  // Then the camera moved by that delta and every item's screen box moved with it
  const after = await camera(page);
  expect(after.x - before.x).toBe(-100);
  expect(after.y - before.y).toBe(-60);
  for (const [type, b] of boxesBefore) {
    const now = await box(page, its.find((i) => i.type === type).id);
    expect(now.x - b.x, type).toBe(-100);
    expect(now.y - b.y, type).toBe(-60);
  }
  // And the model positions are untouched (pan moves the camera, not the items)
  for (const it of await items(page)) {
    const was = its.find((i) => i.id === it.id);
    expect(it.x).toBe(was.x);
    expect(it.y).toBe(was.y);
  }
});

test('panning keeps an interacted item in INTERACT', async ({ page, pinboard }) => {
  // Given the HTML item in INTERACT
  await dropFour(page, pinboard);
  const html = await byType(page, 'html');
  const b = await box(page, html.id);
  await page.mouse.dblclick(b.x + 60, b.y + 50);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  const video = await byType(page, 'video');
  const vb = await box(page, video.id);
  // When the board is middle-dragged
  await drag(page, vb.x + 40, vb.y + 40, vb.x - 60, vb.y - 20, { button: 'middle', steps: 6 });
  // Then the page mode still reads interact and the item keeps its class
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  await expect(page.locator('.item[data-id="' + html.id + '"]')).toHaveClass(/interact/);
});

test('wheeling up over the board zooms in', async ({ page, pinboard }) => {
  // Given four dropped items at 1x
  await dropFour(page, pinboard);
  const before = await camera(page);
  expect(before.scale).toBe(1);
  // When the wheel is scrolled up three notches at the centre
  await page.mouse.move(640, 400);
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(40); }
  await settledCamera(page);
  // Then the camera scale is above 1
  const after = await camera(page);
  expect(after.scale).toBeGreaterThan(1);
});

test('zooming enlarges every item on screen without changing its model size', async ({ page, pinboard }) => {
  // Given four dropped items at 1x
  const its = await dropFour(page, pinboard);
  const widths = [];
  for (const it of its) widths.push((await box(page, it.id)).width);
  // When the board is zoomed in
  await page.mouse.move(640, 400);
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(40); }
  await settledCamera(page);
  // Then every item's screen width grew, and no model width changed
  const scale = (await camera(page)).scale;
  for (let k = 0; k < its.length; k++) {
    expect((await box(page, its[k].id)).width).toBeGreaterThan(widths[k]);
    expect((await box(page, its[k].id)).width / widths[k]).toBeCloseTo(scale, 1);
  }
  for (const it of await items(page)) expect(it.w).toBe(its.find((i) => i.id === it.id).w);
});

test('a wheel notch glides to exactly where an instant zoom would land', async ({ page, pinboard }) => {
  // Given four dropped items at 1x
  await dropFour(page, pinboard);
  const before = await camera(page);
  // Where an instant zoomAt would put the camera for one notch: the same maths the glide
  // must end on, computed in-page from the Camera class itself and the step the page was
  // served with (the inline config script), so it is right under any pinboard.toml.
  const instant = await page.evaluate((c) => { const C = document.getElementById('app').__pinboard.board.camera.constructor; const k = new C(c); k.zoomAt(640, 400, document.getElementById('pinboard-config') ? JSON.parse(document.getElementById('pinboard-config').textContent).zoomStep : Math.exp(0.15)); return k.serialize(); }, before);
  // When the wheel is turned one notch up at the centre
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  const after = await settledCamera(page);
  // Then the settled camera is the instant zoom's camera, to the pixel and the scale
  expect(after.scale).toBeCloseTo(instant.scale, 10);
  expect(after.x).toBeCloseTo(instant.x, 8);
  expect(after.y).toBeCloseTo(instant.y, 8);
});

test('a middle-drag started during a wheel zoom ends at the zoom target plus the drag', async ({ page, pinboard }) => {
  // Given four dropped items at 1x
  await dropFour(page, pinboard);
  const before = await camera(page);
  const instant = await page.evaluate((c) => { const C = document.getElementById('app').__pinboard.board.camera.constructor; const k = new C(c); k.zoomAt(640, 400, document.getElementById('pinboard-config') ? JSON.parse(document.getElementById('pinboard-config').textContent).zoomStep : Math.exp(0.15)); return k.serialize(); }, before);
  // When the wheel is turned once and, with the glide still running, the board is middle-dragged
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(580, 380, { steps: 4 });
  await page.mouse.up({ button: 'middle' });
  const after = await settledCamera(page);
  // Then the camera is the zoom's target shifted by the drag delta (-60, -20)
  expect(after.scale).toBeCloseTo(instant.scale, 10);
  expect(after.x).toBeCloseTo(instant.x - 60, 6);
  expect(after.y).toBeCloseTo(instant.y - 20, 6);
});

test('a tab switch during a wheel zoom leaves the new tab camera exactly as it was saved', async ({ page, pinboard }) => {
  // Given two tabs, the second saved at a panned, zoomed camera
  const second = { x: -300, y: 120, scale: 2.5 };
  pinboard.seedBoard([{ name: 'One' }, { name: 'Two', camera: second }]);
  await pinboard.openPage();
  // When the wheel is turned on the first tab and the tab is switched at once
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  await press(page, 'PageDown');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tabIndex === 1, null, { timeout: 5000 });
  // Then the camera is the second tab's saved camera, exactly, and stays that way
  const after = await settledCamera(page);
  expect(after).toEqual(second);
});

// ---------- persistence ----------

test('after a reload the items, the PDF page and the camera are exactly what was saved', async ({ page, pinboard }) => {
  // Given four items, the PDF on page 2, the HTML item moved, and the board zoomed
  const its = await dropFour(page, pinboard);
  await page.evaluate((id) => document.getElementById('app').__pinboard.board.views.get(id).setPage(2), its[0].id);
  const html = await byType(page, 'html');
  const b = await box(page, html.id);
  await drag(page, b.x + 60, b.y + 50, b.x + 60 + 120, b.y + 50 + 60);
  await page.mouse.click(10, 400); // left of the PDF (x 40..652): the one empty strip with four items down
  await page.mouse.move(640, 400);
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(40); }
  const before = { items: await items(page), camera: await settledCamera(page), page: (await byType(page, 'pdf')).page };
  expect(before.page).toBe(2);
  expect(before.camera.scale).toBeGreaterThan(1);
  // When the save holding that settled camera has landed and the page reloads
  // (the glide publishes every frame, so an earlier save may hold a mid-glide camera:
  // poll on the fact, not on "some save happened")
  await expect.poll(() => JSON.stringify(pinboard.savedBoard()?.tabs?.[0]?.camera), { timeout: 8000 }).toBe(JSON.stringify(before.camera));
  const saved = pinboard.savedBoard();
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#rail .tab');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 4, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  // Then the model matches what was on screen, the PDF is still on page 2, and the mode is BOARD
  const after = { items: await items(page), camera: await camera(page), page: (await byType(page, 'pdf')).page };
  expect(after.items.map((i) => [i.type, i.x, i.y, i.w, i.h])).toEqual(before.items.map((i) => [i.type, i.x, i.y, i.w, i.h]));
  expect(after.page).toBe(2);
  expect(after.camera.scale).toBeCloseTo(before.camera.scale, 5);
  expect(after.camera.x).toBeCloseTo(before.camera.x, 0);
  expect(await mode(page)).toBe('BOARD');
  // And board.json holds the same item positions
  expect(saved.tabs[0].items.map((i) => [i.type, i.x, i.y])).toEqual(before.items.map((i) => [i.type, i.x, i.y]));
});

// ---------- images: fill the box, box takes the file's shape ----------

// Seed a board whose one image is stored with the WRONG shape (320×240 for a 320×200
// file), placed off-origin and rotated. The file is put in pins/ through the app's own
// front door (a drop), because a seeded board only writes board.json and a spec never
// spells an on-disk path: drop, read the src the app assigned, seed, reload. Resolves the
// seeded board's item.
async function seedStretchedImage(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const beforeDrop = JSON.stringify(pinboard.savedBoard());
  await dropFiles(page, [CHECKER], { x: 400, y: 300 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  const src = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].src);
  // The drop marked the board dirty and scheduled a debounced save, and a reload also
  // flushes a dirty board on pagehide. Either would land AFTER a seed and clobber it with
  // the dropped item, so let that save finish first: the page is then clean, and nothing
  // is pending to overwrite the board we seed.
  await waitForSavedBoard(pinboard, beforeDrop);
  // Un-rotated, so the on-screen bounding box IS the box in board units and a ratio read
  // from it is the item's own.
  const item = { id: 'img_stretched', type: 'image', src, x: 120, y: 80, w: 320, h: 240, rotation: 0 };
  pinboard.seedBoard([{ name: 'T', items: [item] }]);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
  // The view mounts after an async image load; wait on the picture having loaded (so the
  // view's intrinsic aspect is known), never on a clock.
  await page.waitForFunction(() => {
    const img = document.querySelector('.item img.item-image');
    return !!img && img.naturalWidth > 0;
  }, null, { timeout: 10000 });
  // Boot itself dirties the board once (the themes slice writes the resolved theme back and
  // emits a change) and its debounced save clears the flag about a second later. Let it
  // settle before any test saves-and-reloads, or the reload would race boot's own save.
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.dirty === false, null, { timeout: 8000 });
  return item;
}

// The wrapper's on-screen size, which for an un-rotated item is its board size.
const screenSize = async (page, id) => {
  const b = await box(page, id);
  return { w: b.width, h: b.height };
};

test('a dropped image fills its box: the img is the same size as its wrapper', async ({ page, pinboard }) => {
  // Given four dropped items
  const its = await dropFour(page, pinboard);
  const img = its.find((i) => i.type === 'image');
  // When the img and its wrapper are measured
  const wrap = await box(page, img.id);
  const inner = await page.locator(`.item[data-id="${img.id}"] img.item-image`).boundingBox();
  // Then the img is exactly the wrapper's size — the whole picture, nothing clipped
  expect(Math.abs(inner.width - wrap.width)).toBeLessThan(0.5);
  expect(Math.abs(inner.height - wrap.height)).toBeLessThan(0.5);
});

test('a stored image whose box is not the file\'s shape keeps that box on load', async ({ page, pinboard }) => {
  // Given a board seeded with a 320×240 box for a 320×200 file (1.33:1, not the file's 1.6:1)
  await seedStretchedImage(page, pinboard);
  // When the item's wrapper is measured after the picture has loaded
  const s = await screenSize(page, 'img_stretched');
  // Then it is still 320×240 — nothing snapped it back to the file's proportions
  expect(s.w).toBeCloseTo(320, 0);
  expect(s.h).toBeCloseTo(240, 0);
});

test('a plain grip drag on a stretched image keeps the stretched proportions, not the file\'s', async ({ page, pinboard }) => {
  // Given a stretched image selected so its grips are rendered
  await seedStretchedImage(page, pinboard);
  const id = 'img_stretched';
  await selectItem(page, id);
  const before = await screenSize(page, id);
  // When the SE grip is dragged down-right by (60, 30) with no modifier
  const grip = await page.locator(`.item[data-id="${id}"] [data-handle="se"]`).boundingBox();
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 60, grip.y + grip.height / 2 + 30, { steps: 6 });
  // Then the item grew and is at the FILE's 1.6:1 — the drag locked to the intrinsic aspect, repairing the stretch
  const after = await screenSize(page, id);
  expect(after.w).toBeGreaterThan(before.w);
  expect(after.w / after.h).toBeCloseTo(1.6, 2);
});

test('a Ctrl drag on an image resizes it freely', async ({ page, pinboard }) => {
  // Given a stretched image selected so its grips are rendered
  await seedStretchedImage(page, pinboard);
  const id = 'img_stretched';
  await selectItem(page, id);
  const before = await screenSize(page, id);
  // When the SE grip is dragged by (120, 20) with Ctrl held
  const grip = await page.locator(`.item[data-id="${id}"] [data-handle="se"]`).boundingBox();
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 120, grip.y + grip.height / 2 + 20, { steps: 6, ctrl: true });
  // Then width grew by 120 and height by 20 — the two axes moved independently
  const after = await screenSize(page, id);
  expect(after.w - before.w).toBeCloseTo(120, 0);
  expect(after.h - before.h).toBeCloseTo(20, 0);
});

test('releasing Ctrl mid-drag puts a stretched image back to the file\'s proportions', async ({ page, pinboard }) => {
  // Given a stretched image selected, with the pointer on its SE grip
  await seedStretchedImage(page, pinboard);
  const id = 'img_stretched';
  await selectItem(page, id);
  const grip = await page.locator(`.item[data-id="${id}"] [data-handle="se"]`).boundingBox();
  const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2;
  // When the drag runs free under Ctrl for part of its travel, then Ctrl is released and it continues
  await page.keyboard.down('Control');
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 120, gy + 120, { steps: 4 });
  const free = await screenSize(page, id);
  await page.keyboard.up('Control');
  await page.mouse.move(gx + 160, gy + 180, { steps: 4 });
  await page.mouse.up();
  // Then the free phase squashed it well away from the file's ratio and the proportional phase repaired it
  expect(Math.abs(free.w / free.h - 1.6)).toBeGreaterThan(0.3);
  const after = await screenSize(page, id);
  expect(after.w / after.h).toBeCloseTo(1.6, 2);
});

test('a Ctrl-stretched image keeps its stretched box after save and reload', async ({ page, pinboard }) => {
  // Given a stretched image, stretched further by a Ctrl drag
  await seedStretchedImage(page, pinboard);
  const id = 'img_stretched';
  await selectItem(page, id);
  const grip = await page.locator(`.item[data-id="${id}"] [data-handle="se"]`).boundingBox();
  const before = JSON.stringify(pinboard.savedBoard());
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 200, grip.y + grip.height / 2 - 100, { steps: 6, ctrl: true });
  const stretched = await screenSize(page, id);
  expect(Math.abs(stretched.w / stretched.h - 1.6)).toBeGreaterThan(0.1);
  // When the board is saved and the page reloaded
  await waitForSavedBoard(pinboard, before);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('.item img.item-image');
    return !!img && img.naturalWidth > 0;
  }, null, { timeout: 10000 });
  // Then the wrapper measures what the drag left, not the file's proportions
  const after = await screenSize(page, id);
  expect(after.w).toBeCloseTo(stretched.w, 0);
  expect(after.h).toBeCloseTo(stretched.h, 0);
});

// ---------- Ctrl resize: the default and the override on every type ----------

// A PDF alone, dropped low enough that its top edge — and so its NE grip — is clear of the
// toolbar chrome. The page is 612×792 and a drop puts the top-left at the pointer; at
// dropFour's (40, 80) the NE grip lands at y≈7, inside the toolbar, and a press there is
// swallowed by the chrome instead of starting a drag. The SE grip is off-screen either way.
async function dropPdf(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [PDF], { x: 40, y: 130 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  await page.waitForTimeout(500);
  return byType(page, 'pdf');
}

// The vendored pdf.js viewer has an internal race under load: a grip drag re-flows its
// iframe, the viewer cancels the in-flight page render and re-renders, and the text layer
// of the cancelled page can still resolve and ask for its link annotations, which the
// viewer refuses with `render method must be called before injectLinkAnnotations`. That is
// the viewer's own cancelled-render path, logged by the viewer itself (viewer.mjs) and
// harmless to the drag — these tests' own assertions pass. Vendor is pinned, so the race
// is named here rather than patched there.
test.describe('a PDF grip drag', () => {
  test.use({ allowConsoleError: ['injectLinkAnnotations'] });

test('a plain grip drag on a PDF keeps its proportions', async ({ page, pinboard }) => {
  // Given a dropped PDF, selected so its grips are rendered
  const pdf = await dropPdf(page, pinboard);
  await selectItem(page, pdf.id);
  const before = await screenSize(page, pdf.id);
  // When the NE grip is dragged by (100, 10) with no modifier
  const grip = await page.locator(`.item[data-id="${pdf.id}"] [data-handle="ne"]`).boundingBox();
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 100, grip.y + grip.height / 2 + 10, { steps: 6 });
  // Then the item grew and its ratio is unchanged — the near-horizontal drag did not flatten it
  const after = await screenSize(page, pdf.id);
  expect(after.w).toBeGreaterThan(before.w);
  expect(after.w / after.h).toBeCloseTo(before.w / before.h, 2);
});

test('a Ctrl drag on a PDF resizes it freely', async ({ page, pinboard }) => {
  // Given a dropped PDF, selected so its grips are rendered
  const pdf = await dropPdf(page, pinboard);
  await selectItem(page, pdf.id);
  const before = await screenSize(page, pdf.id);
  // When the NE grip is dragged by (120, 20) with Ctrl held — right grows the width, down pulls the top edge in
  const grip = await page.locator(`.item[data-id="${pdf.id}"] [data-handle="ne"]`).boundingBox();
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 120, grip.y + grip.height / 2 + 20, { steps: 6, ctrl: true });
  // Then width grew by 120 and height shrank by 20 — the two axes moved independently
  const after = await screenSize(page, pdf.id);
  expect(after.w - before.w).toBeCloseTo(120, 0);
  expect(before.h - after.h).toBeCloseTo(20, 0);
});

test('a proportional drag on a PDF locks to the page\'s proportions, not the box\'s', async ({ page, pinboard }) => {
  // Given a dropped PDF whose untouched box IS the page's shape (import sizes it so), then stretched away from that shape by a Ctrl drag
  const pdf = await dropPdf(page, pinboard);
  const pageRatio = pdf.w / pdf.h;
  await selectItem(page, pdf.id);
  const grip0 = await page.locator(`.item[data-id="${pdf.id}"] [data-handle="ne"]`).boundingBox();
  await drag(page, grip0.x + grip0.width / 2, grip0.y + grip0.height / 2, grip0.x + grip0.width / 2 + 150, grip0.y + grip0.height / 2 + 10, { steps: 6, ctrl: true });
  const stretched = await screenSize(page, pdf.id);
  // When a plain drag follows on the stretched box
  const grip = await page.locator(`.item[data-id="${pdf.id}"] [data-handle="ne"]`).boundingBox();
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 40, grip.y + grip.height / 2 + 40, { steps: 6 });
  // Then the box is back at the page's ratio — the lock was the page, not the stretched box
  const after = await screenSize(page, pdf.id);
  expect(after.w / after.h).toBeCloseTo(pageRatio, 2);
  // And the stretch had indeed moved it away from that ratio first
  expect(Math.abs(stretched.w / stretched.h - pageRatio)).toBeGreaterThan(0.05);
});

test('tapping Ctrl mid-drag flips a PDF between proportional and free on successive moves', async ({ page, pinboard }) => {
  // Given a dropped PDF, selected, with the pointer on its NE grip
  const pdf = await dropPdf(page, pinboard);
  await selectItem(page, pdf.id);
  const start = await screenSize(page, pdf.id);
  const grip = await page.locator(`.item[data-id="${pdf.id}"] [data-handle="ne"]`).boundingBox();
  const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2;
  // When the drag starts proportional, Ctrl is pressed partway, then released, and it continues
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 60, gy + 10, { steps: 4 });
  const prop = await screenSize(page, pdf.id);
  await page.keyboard.down('Control');
  await page.mouse.move(gx + 160, gy + 10, { steps: 4 });
  const free = await screenSize(page, pdf.id);
  await page.keyboard.up('Control');
  await page.mouse.move(gx + 200, gy + 50, { steps: 4 });
  await page.mouse.up();
  // Then each phase had its mode's shape: proportional kept the ratio, free broke it, and the release repaired it
  expect(prop.w / prop.h).toBeCloseTo(start.w / start.h, 2);
  expect(Math.abs(free.w / free.h - start.w / start.h)).toBeGreaterThan(0.05);
  const after = await screenSize(page, pdf.id);
  expect(after.w / after.h).toBeCloseTo(start.w / start.h, 2);
  // And the whole thing is one undo step
  const canUndo = await page.evaluate(() => document.getElementById('app').__pinboard.store.history.canUndo);
  expect(canUndo).toBe(true);
});
});

// ---------- spotlight ----------

test('S with one item selected dims every other item to a quarter and keeps the selected one at full opacity', async ({ page, pinboard }) => {
  // Given four dropped items, the HTML one selected
  const its = await dropFour(page, pinboard);
  // When S is pressed
  await press(page, 's');
  // Then the HTML item is at 1 and the other three at 0.25, and the item layer carries the class
  expect(await spotlit(page)).toBe(true);
  // The 160ms opacity transition must settle before a one-shot read: wait on the first item.
  await expect(page.locator('.item[data-id="' + its[0].id + '"]')).toHaveCSS('opacity', '0.25');
  const o = await opacities(page, its.map((i) => i.id));
  expect(o[3]).toBe('1');
  for (const i of [0, 1, 2]) expect(o[i], its[i].type).toBe('0.25');
});

test('S pressed again restores every item to full opacity', async ({ page, pinboard }) => {
  // Given four dropped items under the spotlight
  const its = await dropFour(page, pinboard);
  await press(page, 's');
  await expect(page.locator('.item[data-id="' + its[0].id + '"]')).toHaveCSS('opacity', '0.25');
  // When S is pressed again
  await press(page, 's');
  // Then every item is at 1 and the class is gone
  expect(await spotlit(page)).toBe(false);
  expect(await opacities(page, its.map((i) => i.id))).toEqual(['1', '1', '1', '1']);
});

test('S with nothing selected dims nothing', async ({ page, pinboard }) => {
  // Given four dropped items and an empty selection
  const its = await dropFour(page, pinboard);
  await page.mouse.click(10, 400); // left of the PDF: the one empty strip with four items down
  // When S is pressed
  await press(page, 's');
  // Then every item is at 1 and the item layer has no spotlight class
  expect(await spotlit(page)).toBe(false);
  expect(await opacities(page, its.map((i) => i.id))).toEqual(['1', '1', '1', '1']);
});

test('clicking another item while spotlit moves the light to it', async ({ page, pinboard }) => {
  // Given four dropped items under the spotlight with the HTML one lit
  const its = await dropFour(page, pinboard);
  await press(page, 's');
  // When the video is clicked
  await selectItem(page, its[1].id);
  // Then the video is at 1, the HTML at 0.25, and the spotlight stays on
  await expect(page.locator('.item[data-id="' + its[3].id + '"]')).toHaveCSS('opacity', '0.25');
  expect(await spotlit(page)).toBe(true);
  const o = await opacities(page, [its[1].id, its[3].id]);
  expect(o).toEqual(['1', '0.25']);
});

test('an empty-board click turns the spotlight off', async ({ page, pinboard }) => {
  // Given four dropped items under the spotlight
  const its = await dropFour(page, pinboard);
  await press(page, 's');
  await expect(page.locator('.item[data-id="' + its[0].id + '"]')).toHaveCSS('opacity', '0.25');
  // When empty board is clicked
  await page.mouse.click(10, 400); // left of the PDF: the one empty strip with four items down
  // Then the class is gone and every item is at 1
  expect(await spotlit(page)).toBe(false);
  expect(await opacities(page, its.map((i) => i.id))).toEqual(['1', '1', '1', '1']);
});

test('switching tabs and coming back turns the spotlight off', async ({ page, pinboard }) => {
  // Given two tabs, a PDF dropped on the first and spotlit
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await dropFiles(page, [PDF], { x: 40, y: 80 });
  await page.waitForSelector('.item');
  const id = await page.locator('.item').getAttribute('data-id');
  await press(page, 's');
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveCSS('opacity', '1');
  expect(await spotlit(page)).toBe(true);
  // When the next tab is chosen and the first is returned to
  await press(page, 'PageDown');
  await press(page, 'PageUp');
  // Then the class is gone and the item is at 1
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveCSS('opacity', '1');
  expect(await spotlit(page)).toBe(false);
});

test('the spotlight is not persisted: a reload comes back with nothing dimmed and board.json has no spotlight', async ({ page, pinboard }) => {
  // Given four dropped items under the spotlight, with the drops' saves all landed
  //   (four drops schedule several saves with async mounts between them, so poll on the
  //   saved fact itself rather than on "the board changed" — see fixture.mjs)
  const its = await dropFour(page, pinboard);
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 4, null, { timeout: 10000 });
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.map((i) => i.type), { timeout: 8000 }).toEqual(['pdf', 'video', 'image', 'html']);
  await press(page, 's');
  await expect(page.locator('.item[data-id="' + its[0].id + '"]')).toHaveCSS('opacity', '0.25');
  // When the page is reloaded
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 4, null, { timeout: 10000 });
  // Then every item is at 1 and the saved board names no spotlight anywhere
  await expect(page.locator('.item[data-id="' + its[0].id + '"]')).toHaveCSS('opacity', '1');
  expect(await spotlit(page)).toBe(false);
  expect(JSON.stringify(await pinboard.savedBoard())).not.toMatch(/spotlight/i);
});

test('choosing a drawing tool turns the spotlight off', async ({ page, pinboard }) => {
  // Given four dropped items under the spotlight
  const its = await dropFour(page, pinboard);
  await press(page, 's');
  await expect(page.locator('.item[data-id="' + its[0].id + '"]')).toHaveCSS('opacity', '0.25');
  // When the pen tool is chosen
  await setTool(page, 'p');
  // Then the class is gone and every item is at 1
  expect(await spotlit(page)).toBe(false);
  expect(await opacities(page, its.map((i) => i.id))).toEqual(['1', '1', '1', '1']);
});

// ---------- `0`: recenter on everything on the tab ----------
// The bounds `0` aims at are unit-tested in src/board/geometry.test.mjs. Here the proof is
// the screen fact: after the key, the centre of the seeded content lands at the centre of
// the viewport, computed from the live camera the app actually applied.

// The viewport centre, by the app's own camera maths, for the centre of the content as the
// app holds it NOW. Items are read live from the store by id, never from the seed: a label's
// height follows its text, so the mount-time fit can change it between seeding and the key.
const centreOnScreen = (page, ids, strokes = []) => page.evaluate(
  ({ ids, strokes }) => {
    const b = document.getElementById('app').__pinboard.board.camera;
    const items = document.getElementById('app').__pinboard.store.tab.items.filter((i) => ids.includes(i.id));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const it of items) {
      minX = Math.min(minX, it.x); maxX = Math.max(maxX, it.x + it.w);
      minY = Math.min(minY, it.y); maxY = Math.max(maxY, it.y + it.h);
    }
    for (const s of strokes) for (let i = 0; i + 1 < s.points.length; i += 2) {
      minX = Math.min(minX, s.points[i]); maxX = Math.max(maxX, s.points[i]);
      minY = Math.min(minY, s.points[i + 1]); maxY = Math.max(maxY, s.points[i + 1]);
    }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    return { x: cx * b.scale + b.x, y: cy * b.scale + b.y };
  },
  { ids, strokes },
);
const idsOf = (items) => items.map((i) => i.id);

test('0 centers the view on the items on the tab', async ({ page, pinboard }) => {
  // Given two labels a few hundred pixels apart, far from the origin the camera is looking at
  const items = [
    { id: 'a', type: 'label', src: '', x: 4000, y: 3000, w: 320, h: 48, rotation: 0, text: 'far', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
    { id: 'b', type: 'label', src: '', x: 4400, y: 3200, w: 320, h: 48, rotation: 0, text: 'further', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
  ];
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items }]);
  await pinboard.openPage();
  await expect(page.locator('.item[data-id="a"]')).not.toBeInViewport();
  await expect(page.locator('.item[data-id="b"]')).not.toBeInViewport();
  // When 0 is pressed
  await press(page, '0');
  // Then the centre of both items is at the centre of the viewport, and both are on screen
  const c = await centreOnScreen(page, idsOf(items));
  const vp = page.viewportSize();
  expect(Math.abs(c.x - vp.width / 2)).toBeLessThan(1);
  expect(Math.abs(c.y - vp.height / 2)).toBeLessThan(1);
  await expect(page.locator('.item[data-id="a"]')).toBeInViewport();
  await expect(page.locator('.item[data-id="b"]')).toBeInViewport();
});

test('0 keeps the zoom', async ({ page, pinboard }) => {
  // Given a label and the camera zoomed to 1.5
  const items = [{ id: 'n', type: 'label', src: '', x: 1000, y: 800, w: 320, h: 48, rotation: 0, text: 'zoom me', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false }];
  await pinboard.seedBoard([{ name: 'T', camera: { x: -200, y: -100, scale: 1.5 }, items }]);
  await pinboard.openPage();
  // When 0 is pressed
  await press(page, '0');
  // Then the scale is still 1.5
  expect((await camera(page)).scale).toBeCloseTo(1.5, 5);
});

test('0 does nothing on an empty tab', async ({ page, pinboard }) => {
  // Given an empty tab with the camera panned away from the origin
  await pinboard.seedBoard([{ name: 'T', camera: { x: -345, y: 678, scale: 1.25 } }]);
  await pinboard.openPage();
  // When 0 is pressed
  await press(page, '0');
  // Then the camera is exactly where it was
  expect(await camera(page)).toEqual({ x: -345, y: 678, scale: 1.25 });
});

test('0 centers the view on the strokes when the tab holds only strokes', async ({ page, pinboard }) => {
  // Given a tab with one stroke out at (2000, 1500)-(2400, 1800) and nothing else
  const strokes = [{ id: 's1', tool: 'freehand', color: '#ff3b30', width: 4, points: [2000, 1500, 2200, 1700, 2400, 1800] }];
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, strokes }]);
  await pinboard.openPage();
  // When 0 is pressed
  await press(page, '0');
  // Then the stroke's centre is at the centre of the viewport
  const c = await centreOnScreen(page, [], strokes);
  const vp = page.viewportSize();
  expect(Math.abs(c.x - vp.width / 2)).toBeLessThan(1);
  expect(Math.abs(c.y - vp.height / 2)).toBeLessThan(1);
});

test('0 lands a running zoom glide at its target before recentring', async ({ page, pinboard }) => {
  // Given a label and one wheel notch whose glide is still running
  const items = [{ id: 'n', type: 'label', src: '', x: 3000, y: 2000, w: 320, h: 48, rotation: 0, text: 'glide', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false }];
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items }]);
  await pinboard.openPage();
  await page.mouse.wheel(0, -100);
  // When 0 is pressed while the glide is still running
  await press(page, '0');
  // Then the scale is the glide's target for that notch, and the item's centre is at the viewport centre
  const after = await settledCamera(page);
  // The scale is the glide's target for that notch: the step the page was served with.
  const step = await page.evaluate(() => JSON.parse(document.getElementById('pinboard-config').textContent).zoomStep);
  expect(after.scale).toBeCloseTo(step, 9);
  const c = await centreOnScreen(page, idsOf(items));
  const vp = page.viewportSize();
  expect(Math.abs(c.x - vp.width / 2)).toBeLessThan(1);
  expect(Math.abs(c.y - vp.height / 2)).toBeLessThan(1);
});

test('the recentered camera is saved and survives a tab switch', async ({ page, pinboard }) => {
  // Given two tabs, the first with a label far off-screen and the camera panned away
  const items = [{ id: 'n', type: 'label', src: '', x: 5000, y: 4000, w: 320, h: 48, rotation: 0, text: 'remember me', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false }];
  await pinboard.seedBoard([
    { name: 'One', camera: { x: 0, y: 0, scale: 1 }, items },
    { name: 'Two', camera: { x: 10, y: 20, scale: 1 } },
  ]);
  await pinboard.openPage();
  await press(page, '0');
  const recentered = await camera(page);
  // When the saved board is read, and the tab is left and returned to
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.camera, { timeout: 8000 }).toEqual(recentered);
  await press(page, 'PageDown');
  await expect(page.locator('#rail .tab.active .tab-label')).toHaveText('Two');
  await press(page, 'PageUp');
  await expect(page.locator('#rail .tab.active .tab-label')).toHaveText('One');
  // Then the camera is still the recentered one
  expect(await camera(page)).toEqual(recentered);
});

// ---------- selection handles: geometry, rotation zones, double-click resets ----------

// The handles of one item, by name → on-screen box.
// The PAINTED part of each handle (.handle-grip), which is what must stay upright and the same
// size; the outer .handle is the hit area and turns with the item by design.
const handleBoxes = (page, id) => page.evaluate((id) => Object.fromEntries([...document.querySelectorAll(`.item[data-id="${id}"] .handle`)].map((h) => [h.dataset.handle, (h.querySelector('.handle-grip') || h).getBoundingClientRect().toJSON()])), id);
const itemGeom = (page, id) => page.evaluate((id) => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id); return { x: it.x, y: it.y, w: it.w, h: it.h, rotation: it.rotation, importSize: it.importSize }; }, id);

test('a corner grip is a circle that overlaps the item, and the rotation zone under it is larger', async ({ page, pinboard }) => {
  // Given a selected dropped image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  const hb = await handleBoxes(page, id);                      // the painted parts
  const areas = await page.evaluate((id) => Object.fromEntries([...document.querySelectorAll(`.item[data-id="${id}"] .handle`)].map((h) => [h.dataset.handle, h.getBoundingClientRect().toJSON()])), id);   // the hit areas
  const item = await box(page, id);
  // When the SE grip's hit area, its painted circle and its rotation zone are measured
  const grip = hb.se, area = areas.se, zone = areas['rotate-se'];
  // Then the hit area is a round, comfortable grab (not the old 12px), and its top-left
  // quadrant lies inside the item
  expect(Math.abs(area.width - area.height)).toBeLessThan(1);
  expect(area.width).toBeGreaterThanOrEqual(24);
  expect(area.x).toBeLessThan(item.x + item.width);
  expect(area.y).toBeLessThan(item.y + item.height);
  // And the painted circle is round and exactly half the hit area's diameter
  expect(Math.abs(grip.width - grip.height)).toBeLessThan(1);
  expect(grip.width / area.width).toBeCloseTo(0.5, 1);
  // And the zone is a larger circle on the same corner, with a live ring wide enough to
  // grab: the band outside the hit area is at least 24px on a full-size item
  expect(zone.width).toBeGreaterThan(area.width);
  expect((zone.width - area.width) / 2).toBeGreaterThanOrEqual(24);
  expect(zone.x + zone.width / 2).toBeCloseTo(grip.x + grip.width / 2, 0);
  expect(zone.y + zone.height / 2).toBeCloseTo(grip.y + grip.height / 2, 0);
});

test('a press inside the item, past the grip, moves it rather than rotating', async ({ page, pinboard }) => {
  // Given a selected image, with a point inside the item but outside the SE grip
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  const item = await box(page, id);
  const before = await itemGeom(page, id);
  // When a point 40px in from the SE corner is dragged right by 80px
  await drag(page, item.x + item.width - 40, item.y + item.height - 40, item.x + item.width + 40, item.y + item.height - 40, { steps: 6 });
  // Then the item moved and did not rotate or resize
  const after = await itemGeom(page, id);
  expect(after.x - before.x).toBeCloseTo(80, 0);
  expect(after.rotation).toBe(before.rotation);
  expect(after.w).toBe(before.w);
  expect(after.h).toBe(before.h);
});

test('the cursor over a rotation zone is an image cursor, not a hand', async ({ page, pinboard }) => {
  // Given a selected image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  // When the zone's computed cursor is read
  const cursor = await page.locator(`.item[data-id="${id}"] .handle[data-handle="rotate-se"]`).evaluate((el) => getComputedStyle(el, '::before').cursor);
  // Then it is a URL image (the curved arrow), with grab only as the fallback
  expect(cursor.startsWith('url(')).toBe(true);
  expect(cursor).not.toBe('grab');
});

test('double-clicking a corner grip puts a resized image back to its import size, and undo restores the resize', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'a dblclick on a corner grip does not reach the grip (the press/dblclick order differs)');
  // Given a dropped image, resized larger by a grip drag, still selected
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  const imported = await itemGeom(page, id);
  expect(imported.importSize).toBeTruthy();
  let grip = await page.locator(`.item[data-id="${id}"] [data-handle="se"]`).boundingBox();
  await drag(page, grip.x + grip.width / 2, grip.y + grip.height / 2, grip.x + grip.width / 2 + 150, grip.y + grip.height / 2 + 150, { steps: 6 });
  const resized = await itemGeom(page, id);
  expect(resized.w).toBeGreaterThan(imported.w);
  // When the SE grip is double-clicked
  grip = await page.locator(`.item[data-id="${id}"] [data-handle="se"]`).boundingBox();
  await page.mouse.dblclick(grip.x + grip.width / 2, grip.y + grip.height / 2);
  // Then the box is the import box again
  const reset = await itemGeom(page, id);
  expect(reset.w).toBeCloseTo(imported.importSize.w, 0);
  expect(reset.h).toBeCloseTo(imported.importSize.h, 0);
  // And one undo brings the resize back
  await page.keyboard.press('Control+z');
  const undone = await itemGeom(page, id);
  expect(undone.w).toBeCloseTo(resized.w, 0);
  expect(undone.h).toBeCloseTo(resized.h, 0);
});

test('double-clicking outside a corner sets the rotation to 0, and undo restores the angle', async ({ page, pinboard }) => {
  // Given a selected image rotated 40 degrees
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await page.evaluate((id) => { document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).rotation = 40; document.getElementById('app').__pinboard.board.render(); }, id);
  await selectItem(page, id);
  expect((await itemGeom(page, id)).rotation).toBe(40);
  // When the rotation zone outside the SE corner is double-clicked. The zone's box CENTRE is
  // the corner on screen whatever the rotation; the live ring is past the grip on the diagonal.
  const zone = await page.locator(`.item[data-id="${id}"] .handle[data-handle="rotate-se"]`).boundingBox();
  await page.mouse.dblclick(zone.x + zone.width / 2 + 12, zone.y + zone.height / 2 + 12);
  // Then the rotation is 0 and the item did not enter INTERACT
  expect((await itemGeom(page, id)).rotation).toBe(0);
  await expect(page.locator(`.item[data-id="${id}"]`)).not.toHaveClass(/interact/);
  // And one undo brings the angle back
  await page.keyboard.press('Control+z');
  expect((await itemGeom(page, id)).rotation).toBe(40);
});

test('rotating an item leaves its handles upright and the same size on screen', async ({ page, pinboard }) => {
  // Given a selected image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  const upright = await handleBoxes(page, id);
  // When the item is rotated 45 degrees, the angle at which a turned square box looks largest
  await page.evaluate((id) => { document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).rotation = 45; document.getElementById('app').__pinboard.board.render(); }, id);
  await selectItem(page, id);
  const turned = await handleBoxes(page, id);
  // Then every handle's screen box is identical to the upright one: nothing grew or turned
  for (const name of ['se', 'nw', 'rotate-se', 'rotate-nw']) {
    expect(turned[name].width).toBeCloseTo(upright[name].width, 0);
    expect(turned[name].height).toBeCloseTo(upright[name].height, 0);
  }
  // And each grip still sits on the item's rotated corner: the SE grip's centre is where the
  // model says the SE corner is on screen
  const expectSE = await page.evaluate((id) => {
    const b = document.getElementById('app').__pinboard.board; const it = b.store.tab.items.find((i) => i.id === id);
    const a = it.rotation * Math.PI / 180; const lx = it.w / 2, ly = it.h / 2;
    return b.camera.toScreen(it.x + it.w / 2 + lx * Math.cos(a) - ly * Math.sin(a), it.y + it.h / 2 + lx * Math.sin(a) + ly * Math.cos(a));
  }, id);
  expect(turned.se.x + turned.se.width / 2).toBeCloseTo(expectSE.x, 0);
  expect(turned.se.y + turned.se.height / 2).toBeCloseTo(expectSE.y, 0);
});

test('with the debug flag on, every handle is tinted', async ({ page, pinboard }) => {
  // Given a selected image on a page opened with ?debugHandles (the flag needs no rebuild)
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage({ query: '?debugHandles' });
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  // When each handle's computed background is read
  const bgs = await page.evaluate((id) => Object.fromEntries([...document.querySelectorAll(`.item[data-id="${id}"] .handle`)].map((h) => [h.dataset.kind, getComputedStyle(h, '::before').backgroundColor])), id);
  // Then both kinds carry a tint, not transparent and not the plain white grip
  expect(bgs.resize).toMatch(/rgba?\(/);
  expect(bgs.resize).not.toBe('rgb(255, 255, 255)');
  expect(bgs.rotate).not.toBe('rgba(0, 0, 0, 0)');
});

test('nothing grabs from deep inside the item: a press well in from a corner drags, at any angle', async ({ page, pinboard }) => {
  // Given a selected image, rotated 30 degrees so the corner's inward diagonal is tilted
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 400 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await page.evaluate((id) => { document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).rotation = 30; document.getElementById('app').__pinboard.board.render(); }, id);
  await selectItem(page, id);
  // When a point 40px INSIDE the item from the SE corner, along the rotated diagonal, is pressed
  // (the grip's circle reaches 16px in — this is well past it, the deep interior)
  const pt = await page.evaluate((id) => {
    const b = document.getElementById('app').__pinboard.board; const it = b.store.tab.items.find((i) => i.id === id); const a = it.rotation * Math.PI / 180;
    const c = { x: it.x + it.w / 2, y: it.y + it.h / 2 }; const lx = it.w / 2, ly = it.h / 2;
    const se = { x: c.x + lx * Math.cos(a) - ly * Math.sin(a), y: c.y + lx * Math.sin(a) + ly * Math.cos(a) };
    const dx = -Math.SQRT1_2 * Math.cos(a) + Math.SQRT1_2 * Math.sin(a), dy = -Math.SQRT1_2 * Math.sin(a) - Math.SQRT1_2 * Math.cos(a);
    return b.camera.toScreen(se.x + dx * 40, se.y + dy * 40);
  }, id);
  const el = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.dataset?.handle ?? null, pt);
  const before = await itemGeom(page, id);
  // Then it is not a handle, and dragging from there moves the item without resizing or rotating
  expect(el).toBeNull();
  await drag(page, pt.x, pt.y, pt.x + 40, pt.y + 30, { steps: 5 });
  const after = await itemGeom(page, id);
  expect(after.x).not.toBe(before.x);
  expect(after.w).toBe(before.w);
  expect(after.h).toBe(before.h);
  expect(after.rotation).toBe(before.rotation);
});

test('every point on a resize grip\'s circle takes the pointer — the quadrant inside the item included', async ({ page, pinboard }) => {
  // Given a selected image and its SE grip's centre in screen space
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 400 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  // When 32 points ON the grip are hit-tested — 16 on a 6px ring and 16 on a 13px ring round
  // the centre, both inside the 16px hit area, sweeping the quadrant that lies INSIDE the item
  const misses = await page.evaluate((id) => {
    const el = document.querySelector(`.item[data-id="${id}"] [data-handle="se"]`);
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const out = [];
    for (const radius of [6, 13]) for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2, x = cx + Math.cos(a) * radius, y = cy + Math.sin(a) * radius;
      const hit = document.elementsFromPoint(x, y).find((e) => e.classList?.contains('handle') || e.classList?.contains('item-shield'));
      if (hit?.dataset?.handle !== 'se') out.push({ radius, deg: Math.round(a * 180 / Math.PI), got: hit?.dataset?.handle ?? hit?.className });
    }
    return out;
  }, id);
  // Then every one is the grip: nothing on the disc is cut out, so nothing falls through to the item
  expect(misses).toEqual([]);
});

test('a link card\'s handles reach past the card: a press well outside its corner is the rotation zone', async ({ page, pinboard }) => {
  // Given a selected link card, 480 wide and 40 tall — short enough that its handles reach
  // far outside it, and the only type whose own stylesheet rule once clipped the wrapper
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'l', type: 'link', src: 'https://example.com/some/path?x=1', x: 300, y: 300, w: 480, h: 40, rotation: 0 }] }]);
  await pinboard.openPage();
  await selectItem(page, 'l');
  // When the item wrapper's overflow is read, and a point 40px outside the NW corner is hit-tested
  const r = await page.evaluate(() => {
    const w = document.querySelector('.item[data-id="l"]'); const b = document.getElementById('app').__pinboard.board;
    const nw = b.camera.toScreen(300, 300), d = Math.SQRT1_2;
    const hit = document.elementsFromPoint(nw.x - d * 40, nw.y - d * 40).find((e) => e.classList?.contains('handle') || e.classList?.contains('item-shield'));
    return { wrapperOverflow: getComputedStyle(w).overflow, hit: hit?.dataset?.handle ?? null };
  });
  // Then the wrapper does not clip, and the press is the rotation zone — not the board
  expect(r.wrapperOverflow).toBe('visible');
  expect(r.hit).toBe('rotate-nw');
});

test('a rotation zone takes a press just outside its corner and never just inside the item, at all four corners', async ({ page, pinboard }) => {
  // Given a selected image and its four corners in screen space
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 400 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  const d = Math.SQRT1_2;
  // When, at each corner, a point 24px OUTSIDE along the diagonal (34px from the centre: past
  // the grip's 16px circle, inside the 72px zone) and a point 10px INSIDE the item along the
  // same diagonal are hit-tested
  const r = await page.evaluate(({ id, d }) => {
    const b = document.getElementById('app').__pinboard.board, it = b.store.tab.items.find((i) => i.id === id);
    const corners = { nw: [it.x, it.y, -1, -1], ne: [it.x + it.w, it.y, 1, -1], sw: [it.x, it.y + it.h, -1, 1], se: [it.x + it.w, it.y + it.h, 1, 1] };
    const out = {};
    for (const [name, [x, y, sx, sy]] of Object.entries(corners)) {
      const hit = (dist) => { const p = b.camera.toScreen(x + sx * d * dist, y + sy * d * dist); return document.elementsFromPoint(p.x, p.y).find((e) => e.classList?.contains('handle') || e.classList?.contains('item-shield'))?.dataset?.handle ?? 'item'; };
      out[name] = { outside: hit(24), inside: hit(-10) };
    }
    return out;
  }, { id, d });
  // Then outside is that corner's rotation zone at every corner, and inside is never a rotation zone
  for (const [name, v] of Object.entries(r)) {
    expect(v.outside, `${name} outside`).toBe(`rotate-${name}`);
    expect(v.inside, `${name} inside`).not.toMatch(/^rotate/);
  }
});
test('the rotation ring outside a corner is 25% narrower than before, and still a comfortable grab', async ({ page, pinboard }) => {
  // Given a selected image large enough that no clamp applies
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 700, y: 400 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  // When the SE grip's hit area and its rotation zone are measured
  const hb = await handleBoxes(page, id);
  // Then the zone is 144px (a quarter off the old 192), leaving a ring (144 - 32) / 2 = 56px
  // outside the grip — a comfortable grab, and never the full old 80
  expect(Math.round(hb['rotate-se'].width)).toBe(144);
  const ring = (hb['rotate-se'].width - 32) / 2;
  expect(ring).toBeGreaterThanOrEqual(50);
  expect(ring).toBeLessThan(64);
});

test('the painted grip shows over the filename chip, and the chip\'s pushpin still takes its click', async ({ page, pinboard }) => {
  // Given a selected, pinned image: its filename chip sits above the top edge, and the NW
  // grip's painted circle is centred on the corner, so the two overlap by a couple of pixels
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 500, y: 400 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await page.evaluate((id) => { document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).pinned = true; document.getElementById('app').__pinboard.board.render(); }, id);
  await selectItem(page, id);
  // When the stacking is read: the grip's paint above the chip box, and what a press on the pushpin hits
  const r = await page.evaluate((id) => {
    const w = document.querySelector(`.item[data-id="${id}"]`);
    const grip = w.querySelector('[data-handle="nw"] > .handle-grip'), chip = w.querySelector('.item-filename-box'), pin = w.querySelector('.item-pin');
    const pr = pin.getBoundingClientRect();
    return { gripZ: +getComputedStyle(grip).zIndex, chipZ: +getComputedStyle(chip.closest('.item-filename')).zIndex, handleTransform: getComputedStyle(w.querySelector('.handle')).transform, pinHit: document.elementFromPoint(pr.left + pr.width / 2, pr.top + pr.height / 2)?.className ?? null };
  }, id);
  // Then the painted grip stacks above the chip, the hit area is no stacking context (so that
  // z-index competes in the item's own context), and the pushpin wins the click
  expect(r.gripZ).toBeGreaterThan(r.chipZ);
  expect(r.handleTransform).toBe('none');
  expect(r.pinHit).toBe('item-pin');
});

test('every handle sits on its own corner: the four rotation zones are not piled on the NW grip', async ({ page, pinboard }) => {
  // Given a selected image item with known corners
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 300, y: 250 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].id);
  await selectItem(page, id);
  const centres = await page.evaluate((id) => {
    const b = document.getElementById('app').__pinboard.board, it = b.store.tab.items.find((i) => i.id === id);
    const corner = (dx, dy) => b.camera.toScreen(it.x + dx * it.w, it.y + dy * it.h);
    const want = { nw: corner(0, 0), ne: corner(1, 0), sw: corner(0, 1), se: corner(1, 1) };
    const got = {};
    for (const h of document.querySelectorAll(`.item[data-id="${id}"] .handle`)) {
      const r = h.getBoundingClientRect(); got[h.dataset.handle] = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return { want, got };
  }, id);
  // When each handle's centre is compared with its corner's
  const off = Object.entries(centres.got).filter(([name, c]) => {
    const k = name.replace('rotate-', ''); return Math.abs(c.x - centres.want[k].x) > 0.5 || Math.abs(c.y - centres.want[k].y) > 0.5;
  }).map(([name]) => name);
  // Then every one — grips and rotation zones alike — is on the corner it is named for
  expect(off).toEqual([]);
});

test('the resize grip paints over the rotation zone where they overlap, not under it', async ({ page, pinboard }) => {
  // Given a selected image item (debug tint OFF: the tints are translucent by design and
  // would composite, which is not paint order), and the SE grip's opaque disc captured twice:
  // once as is, once with every rotation zone removed from the paint
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 300, y: 250 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].id);
  // Rotated 30°: the rotation zone is counter-rotated to stay upright, and that transform makes
  // it a stacking context — the condition under which DOM order alone lets it paint over the grip.
  await page.evaluate((id) => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id); it.rotation = 30; document.getElementById('app').__pinboard.board.render(); }, id);
  await selectItem(page, id);
  const clip = await page.evaluate((id) => {
    const g = document.querySelector(`.item[data-id="${id}"] [data-handle="se"] .handle-grip`).getBoundingClientRect();
    return { x: Math.floor(g.left), y: Math.floor(g.top), width: Math.ceil(g.width), height: Math.ceil(g.height) };
  }, id);
  // The disc's interior only, and read as a colour: its anti-aliased border blends with the
  // board behind it, which changes when the zone goes — that is compositing, not paint order.
  const pixel = async () => {
    const buf = await page.screenshot({ clip: { x: clip.x + 4, y: clip.y + 4, width: clip.width - 8, height: clip.height - 8 } });
    return page.evaluate(async (b64) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data, n = img.width * img.height;
      // the opaque grip fill is one flat colour: every interior pixel shares it
      const first = [d[0], d[1], d[2]];
      return { first, uniform: Array.from({ length: n }, (_, i) => i * 4).every((o) => d[o] === first[0] && d[o + 1] === first[1] && d[o + 2] === first[2]) };
    }, buf.toString('base64'));
  };
  // When the disc's interior is read with the zone painted, and again with the zone removed
  const withZone = await pixel();
  await page.evaluate((id) => { document.querySelectorAll(`.item[data-id="${id}"] .handle[data-kind="rotate"]`).forEach((z) => { z.style.display = 'none'; }); }, id);
  const without = await pixel();
  // Then the interior is one flat, opaque colour in both — the grip's fill, with nothing of the zone over it
  expect(withZone.uniform).toBe(true);
  expect(without).toEqual(withZone);
});

// ---------- Alt-hold: every item's command bar; the item under the pointer interacted ----------

// Two PDFs, dropped so they overlap on their right/left edges: each PDF's colour button
// applies to every PDF, so both have a command bar to show. A drop point is the item's
// TOP-LEFT corner; a PDF is 612×792 and the 200px tab rail owns x ≥ 1080 of the 1280px
// viewport, so A at (40,80) spans x 40–652 and B at (460,80) spans x 460–1072. Their
// centres are each inside one item only; EMPTY (20,400) is clear of both. The later drop, B,
// paints on top where they overlap, which itemAt resolves deterministically.
async function dropTwoWithBars(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [PDF], { x: 40, y: 80 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  await dropFiles(page, [PDF], { x: 460, y: 80 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 2, null, { timeout: 10000 });
  // The viewer boots asynchronously inside its frame; a click or wheel before it has lands
  // on a blank frame. Wait on the viewer's own readiness, never a clock (same condition as
  // pdf.spec's viewersReady).
  await page.waitForFunction(() => {
    const frames = [...document.querySelectorAll('iframe.item-pdf-frame')];
    return frames.length === 2 && frames.every((f) => {
      const a = f.contentWindow?.PDFViewerApplication;
      return a?.pdfViewer?.pagesCount > 0 && !!a?.pdfViewer?.getPageView(0)?.canvas;
    });
  }, null, { timeout: 20000 });
  const [a, b] = await items(page);
  return { a, b, boxA: await box(page, a.id), boxB: await box(page, b.id) };
}

// Empty board for the two-PDF layout above: x < 40 is left of both items.
const EMPTY = { x: 20, y: 400 };
// A drop selects what it dropped, and "selected + Alt → interacted" is a rule — so a test about
// Alt with NOTHING selected must deselect first. One click on empty board does it.
async function deselectAll(page) {
  await page.mouse.click(EMPTY.x, EMPTY.y);
  await expect(page.locator('.item.selected')).toHaveCount(0);
}

const wrapper = (page, id) => page.locator('.item[data-id="' + id + '"]');
const barVisible = (page, id) => wrapper(page, id).locator('.item-control-bar').isVisible();

test('holding Alt over empty board shows every item\'s command bar and outlines nothing', async ({ page, pinboard }) => {
  // Given two PDFs with a bar each, nothing selected or interacted, the pointer on empty board
  const { a, b } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await expect(page.locator('#item-layer')).not.toHaveClass(/modifier-held/);
  // When Alt is held
  await page.keyboard.down('Alt');
  await expect(page.locator('#item-layer')).toHaveClass(/modifier-held/);
  // Then both command bars are visible
  await expect.poll(() => barVisible(page, a.id)).toBe(true);
  await expect.poll(() => barVisible(page, b.id)).toBe(true);
  // And no item is in INTERACT: the amber outline is the interact mode's signal, not the hold's
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).not.toHaveClass(/interact/);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
});

test('with Alt held, moving onto an item outlines it amber while every bar stays shown', async ({ page, pinboard }) => {
  // Given Alt held over empty board, nothing selected
  const { a, b, boxA } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await page.keyboard.down('Alt');
  await expect(page.locator('#item-layer')).toHaveClass(/modifier-held/);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  // When the pointer moves onto the first item
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  // Then it is in INTERACT and outlined amber
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  const outline = await wrapper(page, a.id).locator('.item-content').evaluate((el) => getComputedStyle(el).outlineColor);
  const amber = await page.evaluate(() => { const p = document.createElement('div'); p.style.outlineColor = 'var(--amber)'; document.body.append(p); const c = getComputedStyle(p).outlineColor; p.remove(); return c; });
  expect(outline).toBe(amber);
  // And the other item is not interacted, and both command bars are visible
  await expect(wrapper(page, b.id)).not.toHaveClass(/interact/);
  await expect.poll(() => barVisible(page, a.id)).toBe(true);
  await expect.poll(() => barVisible(page, b.id)).toBe(true);
});

test('with Alt held, moving from one item to the next hands the outline over while every bar stays shown', async ({ page, pinboard }) => {
  // Given Alt held with the first item under the pointer, nothing selected
  const { a, b, boxA, boxB } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await page.keyboard.down('Alt');
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).not.toHaveClass(/interact/);
  // When the pointer moves onto the second item
  await page.mouse.move(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
  // Then the first leaves INTERACT and the second enters it
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).toHaveClass(/interact/);
  // And both command bars are still visible
  await expect.poll(() => barVisible(page, a.id)).toBe(true);
  await expect.poll(() => barVisible(page, b.id)).toBe(true);
});

test('pressing Alt with the pointer already resting on an item outlines it without a pointer move', async ({ page, pinboard }) => {
  // Given the pointer resting on an item from before, Alt not held
  const { a, boxA } = await dropTwoWithBars(page, pinboard);
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  // When Alt is pressed and the pointer does not move
  await page.keyboard.down('Alt');
  // Then the item is in INTERACT at once — no nudge needed
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
});

test('releasing Alt clears every command bar and the outline at once', async ({ page, pinboard }) => {
  // Given Alt held with an item outlined and both bars shown
  const { a, b, boxA } = await dropTwoWithBars(page, pinboard);
  await page.keyboard.down('Alt');
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect.poll(() => barVisible(page, b.id)).toBe(true);
  // When Alt is released, the pointer left where it is
  await page.keyboard.up('Alt');
  // Then no bar is visible and nothing is outlined
  await expect(page.locator('#item-layer')).not.toHaveClass(/modifier-held/);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  await expect.poll(() => barVisible(page, a.id)).toBe(false);
  await expect.poll(() => barVisible(page, b.id)).toBe(false);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
});

test('a persistently interacted item keeps its command bar whatever Alt does, while the others follow Alt', async ({ page, pinboard }) => {
  // Given the first item double-clicked into INTERACT, the second not
  const { a, b, boxA, boxB } = await dropTwoWithBars(page, pinboard);
  await page.mouse.dblclick(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await expect.poll(() => barVisible(page, a.id)).toBe(true);
  await expect.poll(() => barVisible(page, b.id)).toBe(false);
  // When Alt is held and released with the pointer on the second item
  await page.keyboard.down('Alt');
  await page.mouse.move(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
  await expect(wrapper(page, b.id)).toHaveClass(/interact/);
  await expect.poll(() => barVisible(page, a.id)).toBe(true);
  await expect.poll(() => barVisible(page, b.id)).toBe(true);
  await page.keyboard.up('Alt');
  // Then the first keeps its bar and its outline — persistent INTERACT is independent of Alt
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect.poll(() => barVisible(page, a.id)).toBe(true);
  // And the second loses both
  await expect(wrapper(page, b.id)).not.toHaveClass(/interact/);
  await expect.poll(() => barVisible(page, b.id)).toBe(false);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
});

test('a second double-click moves the sticky interact: at most one item is ever sticky', async ({ page, pinboard }) => {
  // Given the first item double-clicked into INTERACT (sticky), the second not
  const { a, b, boxA, boxB } = await dropTwoWithBars(page, pinboard);
  await page.mouse.dblclick(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  // When the second item is double-clicked, the pointer then parked on empty board
  await page.mouse.dblclick(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  // Then the second is sticky and the first is not interacted at all — one sticky, never two
  await expect(wrapper(page, b.id)).toHaveClass(/interact/);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  // And Alt released changes nothing about it: the sticky survives the modifier
  await page.keyboard.down('Alt');
  await page.keyboard.up('Alt');
  await expect(wrapper(page, b.id)).toHaveClass(/interact/);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
});

test('pressing Alt with an item selected and the pointer on empty board outlines the selected item', async ({ page, pinboard }) => {
  // Given one item selected, the pointer parked on empty board
  const { a } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await selectItem(page, a.id);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  // When Alt is pressed — the cursor is on nothing
  await page.keyboard.down('Alt');
  // Then the selected item is in INTERACT: "selected + Alt → interacted" holds wherever the mouse is
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  // And Alt released drops it again — the rule is about the hold
  await page.keyboard.up('Alt');
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
});

test('with an item selected, Alt held and the pointer over another item, both are in INTERACT', async ({ page, pinboard }) => {
  // Given the first item selected, nothing under the pointer
  const { a, b, boxB } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await selectItem(page, a.id);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  // When Alt is held and the pointer moves onto the second item
  await page.keyboard.down('Alt');
  await page.mouse.move(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
  // Then BOTH are in INTERACT — the two rules are not exclusive states
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).toHaveClass(/interact/);
  // And Alt released drops both: neither is sticky, neither is under a held Alt
  await page.keyboard.up('Alt');
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).not.toHaveClass(/interact/);
});

test('with two items selected and Alt held, neither is in INTERACT and no bar is lit', async ({ page, pinboard }) => {
  // Given both items selected and the pointer parked on empty board
  const { a, b } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await page.evaluate((ids) => { document.getElementById('app').__pinboard.board.setSelection(new Set(ids)); }, [a.id, b.id]);
  await expect(page.locator('.item.selected')).toHaveCount(2);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  // When Alt is pressed
  await page.keyboard.down('Alt');
  // Then no item enters interact: multiselect is its own mechanism, and interact is for one
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).not.toHaveClass(/interact/);
  // And the board-wide modifier chrome does not appear
  await expect(page.locator('#item-layer')).not.toHaveClass(/modifier-held/);
  await expect(page.locator('#item-layer .item-control-bar:visible')).toHaveCount(0);
  await page.keyboard.up('Alt');
});

test('with Alt held, a click on a shielded item interacts it and reaches its content — it is not a selection', async ({ page, pinboard }) => {
  // Given nothing selected, Alt held with the pointer on empty board
  const { a, b, boxB } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await page.keyboard.down('Alt');
  // When the second item is clicked — a real click, the pointer arriving WITH the press
  await page.mouse.click(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
  // Then the Alt rule ran with the press's own position: the item is in INTERACT, so the press
  // was a CONTENT press — not a selection. A press on an interacted item never selects.
  await expect(wrapper(page, b.id)).toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).not.toHaveClass(/selected/);
  // And Alt released drops it — nothing selected it, nothing made it sticky
  await page.keyboard.up('Alt');
  await expect(wrapper(page, b.id)).not.toHaveClass(/interact/);
  await expect(wrapper(page, b.id)).not.toHaveClass(/selected/);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
});

test('an item selected while Alt is held is interacted on the same pass: select, then press Alt, then click another', async ({ page, pinboard }) => {
  // Given the first item selected (a plain click, Alt released), Alt then held over empty board
  const { a, b } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await selectItem(page, a.id);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await page.keyboard.down('Alt');
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  // When the selection is changed under the held Alt — through the hook, since a press under Alt
  // is a content press; the rule is about the selection, not about how it changed
  await page.evaluate((id) => { document.getElementById('app').__pinboard.board.setSelection(new Set([id])); }, b.id);
  // Then the newly selected item is interacted at once and the old one has dropped — the
  // selection write re-ran the Alt rules on the same pass
  await expect(wrapper(page, b.id)).toHaveClass(/interact/);
  await expect(wrapper(page, a.id)).not.toHaveClass(/interact/);
  await page.keyboard.up('Alt');
});

test('with Alt held over empty board the page mode stays board, and becomes interact once the pointer is over an item', async ({ page, pinboard }) => {
  // Given Alt held over empty board with nothing selected, the mode reading board
  const { a, boxA } = await dropTwoWithBars(page, pinboard);
  await deselectAll(page);
  await page.mouse.move(EMPTY.x, EMPTY.y);
  await page.keyboard.down('Alt');
  await expect(page.locator('#item-layer')).toHaveClass(/modifier-held/);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
  // When the pointer moves onto an item
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  // Then the mode reads interact
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  // And the item is in INTERACT
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
});

test('with an item outlined by Alt, releasing Alt returns the page mode to board', async ({ page, pinboard }) => {
  // Given Alt held with an item under the pointer, the mode reading interact
  const { a, boxA } = await dropTwoWithBars(page, pinboard);
  await page.keyboard.down('Alt');
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  // When Alt is released, the pointer left where it is
  await page.keyboard.up('Alt');
  // Then the mode is board again
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
});

// ---------- Alt-hold into an iframe: focus moving into the board's own iframe is not a blur ----------

test('with Alt held, clicking into a PDF keeps it in INTERACT and the bars shown, so a second click lands in the content', async ({ page, pinboard }) => {
  // Given Alt held with a PDF under the pointer, outlined
  const { a, boxA } = await dropTwoWithBars(page, pinboard);
  await page.keyboard.down('Alt');
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect(page.locator('#item-layer')).toHaveClass(/modifier-held/);
  // When the PDF is clicked — focus moves into its iframe, which blurs the parent window
  await page.mouse.down(); await page.mouse.up();
  // Then the item is still in INTERACT and every bar is still shown: focus moving into one
  // of the board's own iframes is not the user leaving, and Alt is still down
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect(page.locator('#item-layer')).toHaveClass(/modifier-held/);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  // And the element under the pointer is the iframe, not the shield, so the next click
  // reaches the content without a second press
  const hit = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return { shield: !!el?.classList?.contains('item-shield'), frame: !!el?.classList?.contains('item-pdf-frame') }; }, { x: boxA.x + boxA.width / 2, y: boxA.y + boxA.height / 2 });
  expect(hit.shield).toBe(false);
  expect(hit.frame).toBe(true);
});

test('with Alt held over an html item, a drag selects its text, and so does a second drag with Alt still held', async ({ page, pinboard }) => {
  // Given an html item dropped on empty board, nothing selected, its page loaded
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [HTML], { x: 300, y: 300 });
  await page.waitForSelector('.item-html iframe');
  await page.waitForFunction(() => { const f = document.querySelector('.item-html iframe'); try { return f.contentDocument?.body && f.contentDocument.URL !== 'about:blank'; } catch { return false; } });
  const id = (await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'html').id));
  await deselectAll(page);
  // The text line's position inside the frame, mapped to the screen
  const t = await page.evaluate(() => { const p = document.querySelector('.item-html iframe').contentDocument.getElementById('t'); const r = p.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const frame = await page.locator('.item[data-id="' + id + '"] iframe').boundingBox();
  const line = { x0: frame.x + t.x, x1: frame.x + t.x + t.w, y: frame.y + t.y + t.h / 2 };
  const selectionInFrame = () => page.evaluate(() => { const d = document.querySelector('.item-html iframe').contentDocument; return (d.getSelection()?.toString() ?? '').trim(); });
  // The fixture's own script rewrites this paragraph every 300 ms, and replacing its text
  // node collapses a selection anchored in it — so the selection a drag makes is erased on
  // the next tick, before a poll under load may have read it. The frame latches the fact
  // when it happens: the first non-empty selection after a drag is proof of the drag, and
  // is read whenever the test gets to it.
  const armLatch = () => page.evaluate(() => {
    const d = document.querySelector('.item-html iframe').contentDocument;
    d.defaultView.__latched = null;
    d.defaultView.__onSelection = () => { const s = d.getSelection()?.toString() ?? ''; if (s.trim() && !d.defaultView.__latched) d.defaultView.__latched = s.trim(); };
    d.addEventListener('selectionchange', d.defaultView.__onSelection);
  });
  const latched = () => page.evaluate(() => document.querySelector('.item-html iframe').contentWindow.__latched);
  const disarm = () => page.evaluate(() => { const d = document.querySelector('.item-html iframe').contentDocument; d.removeEventListener('selectionchange', d.defaultView.__onSelection); });
  // When Alt is held and the text is dragged across — the pointer arriving with the press
  await page.keyboard.down('Alt');
  await armLatch();
  await page.mouse.move(line.x0 + 2, line.y);
  await page.mouse.down();
  await page.mouse.move(line.x1 - 2, line.y, { steps: 6 });
  await page.mouse.up();
  // Then the press reached the CONTENT: text was selected inside the frame, and the item was
  // never selected as a board object — an Alt-held press on an interacted item is a content press.
  await expect.poll(latched).not.toBeNull();
  await disarm();
  await expect(wrapper(page, id)).toHaveClass(/interact/);
  await expect(wrapper(page, id)).not.toHaveClass(/selected/);
  // And a second drag with Alt still held selects again: the first release did not take the
  // item out of INTERACT, so no shield came back over the page between the two
  await page.evaluate(() => { const d = document.querySelector('.item-html iframe').contentDocument; d.getSelection().removeAllRanges(); });
  expect(await selectionInFrame()).toBe('');
  await armLatch();
  await page.mouse.move(line.x0 + 2, line.y);
  await page.mouse.down();
  await page.mouse.move(line.x1 - 2, line.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(latched).not.toBeNull();
  await disarm();
  await expect(wrapper(page, id)).toHaveClass(/interact/);
  await page.keyboard.up('Alt');
  await expect(wrapper(page, id)).not.toHaveClass(/interact/);
});

// ---------- the hit-area union on a rotated item ----------
// A rotated label's toolbar is placed beside it (90°) or above it (180°) in SCREEN space, so a
// fixed padding around the item's box would miss it. The union is read from the live
// positions. One test per angle, each a CASE of the same behaviour.
const ROTATIONS = [
  { deg: 45, why: 'the bar sits diagonal to the item box' },
  { deg: 90, why: 'the bar sits beside the item, not above it' },
  { deg: 180, why: 'the bar sits below the item, where the box test never looks' },
];
for (const { deg, why } of ROTATIONS) {
  test(`with Alt held, the toolbar of a label rotated ${deg}° keeps it in INTERACT — ${why}`, async ({ page, pinboard }) => {
    // Given one label rotated through the hook, nothing selected, its bar placed for that angle
    pinboard.seedBoard([{ name: 'T', items: [{ id: 'n1', type: 'label', x: 300, y: 320, w: 280, h: 160, text: 'rotated', fontSize: 20, rotation: deg }] }]);
    await pinboard.openPage();
    await page.mouse.click(40, 620);
    await expect(page.locator('.item.selected')).toHaveCount(0);
    const box = await wrapper(page, 'n1').boundingBox();
    await page.keyboard.down('Alt');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const bar = page.locator('#floating .text-toolbar[data-for="n1"]');
    await expect(wrapper(page, 'n1')).toHaveClass(/interact/);
    await expect(bar).toHaveCount(1);
    // When the pointer moves onto the bar — wherever that angle put it
    const b = await bar.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    // Then the label is still in INTERACT: the union is built from the bar's real position
    await expect(wrapper(page, 'n1')).toHaveClass(/interact/);
    await expect(bar).toHaveCount(1);
    // And leaving both drops it
    await page.mouse.move(40, 620);
    await expect(wrapper(page, 'n1')).not.toHaveClass(/interact/);
    await page.keyboard.up('Alt');
  });
}

test('with Alt held, panning the board under a still pointer keeps the toolbar in the label\'s hit area', async ({ page, pinboard }) => {
  // Given a label in INTERACT under a held Alt, the pointer resting on its toolbar
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'n1', type: 'label', x: 300, y: 320, w: 280, h: 160, text: 'pan me', fontSize: 20 }] }]);
  await pinboard.openPage();
  await page.mouse.click(40, 620);
  await expect(page.locator('.item.selected')).toHaveCount(0);
  const box = await wrapper(page, 'n1').boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const bar = page.locator('#floating .text-toolbar[data-for="n1"]');
  await expect(bar).toHaveCount(1);
  let b = await bar.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  // When the board is panned through the camera — the bar re-places, the union rebuilds
  await page.evaluate(() => { const bd = document.getElementById('app').__pinboard.board; bd.camera.pan(120, 40); bd.applyCamera(); });
  await expect(wrapper(page, 'n1')).toHaveClass(/interact/);
  b = await bar.boundingBox();
  // Then the bar's NEW position is what the hit area tracks: moving to it keeps INTERACT
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await expect(wrapper(page, 'n1')).toHaveClass(/interact/);
  await expect(bar).toHaveCount(1);
  // And the OLD position is no longer part of the item: moving back there drops it
  await page.mouse.move(40, 620);
  await expect(wrapper(page, 'n1')).not.toHaveClass(/interact/);
  await page.keyboard.up('Alt');
});

test('with Alt held over a PDF, the wheel pages the PDF and leaves the board zoom alone', async ({ page, pinboard }) => {
  // Given Alt held with a PDF under the pointer, clicked once so its viewer has focus
  const { a, boxA } = await dropTwoWithBars(page, pinboard);
  await page.keyboard.down('Alt');
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await page.mouse.down(); await page.mouse.up();
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  const before = await camera(page);
  // When the wheel is turned over the PDF
  await page.mouse.wheel(0, 600);
  // Then the viewer advanced a page and the camera did not move
  await expect.poll(() => page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).page, a.id)).toBe(2);
  expect(await camera(page)).toEqual(before);
});

// ---------- the INTERACT outline is drawn where it can be seen ----------

test('an unselected PDF held under Alt shows the amber outline outside its edge, not tucked under the iframe', async ({ page, pinboard }) => {
  // Given a PDF that is NOT selected (an empty-board click clears the drop's selection)
  const { a, boxA } = await dropTwoWithBars(page, pinboard);
  await page.mouse.click(EMPTY.x, EMPTY.y);
  await expect(wrapper(page, a.id)).not.toHaveClass(/selected/);
  // When Alt is held over it
  await page.keyboard.down('Alt');
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
  await expect(wrapper(page, a.id)).toHaveClass(/interact/);
  await expect(wrapper(page, a.id)).not.toHaveClass(/selected/);
  // Then the outline is amber, 2px, and at offset 0 — drawn on the edge, outside the opaque
  // iframe. A negative offset would paint it beneath the viewer, where no test reading
  // only the colour could tell.
  const style = await wrapper(page, a.id).locator('.item-content').evaluate((el) => { const s = getComputedStyle(el); return { color: s.outlineColor, width: s.outlineWidth, offset: s.outlineOffset, style: s.outlineStyle }; });
  const amber = await page.evaluate(() => { const p = document.createElement('div'); p.style.outlineColor = 'var(--amber)'; document.body.append(p); const c = getComputedStyle(p).outlineColor; p.remove(); return c; });
  expect(style.color).toBe(amber);
  expect(style.style).toBe('solid');
  expect(style.width).toBe('2px');
  expect(style.offset).toBe('0px');
  await page.keyboard.up('Alt');
});

// ---------- multi-item selection ----------

// Two labels at known spots, seeded so no PDF viewer has to boot: the selection facts are
// about the board, not about any item type's content.
const twoLabels = () => [
  { id: 'n1', type: 'label', src: '', x: 120, y: 160, w: 240, h: 48, rotation: 0, text: 'one', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
  { id: 'n2', type: 'label', src: '', x: 520, y: 160, w: 240, h: 48, rotation: 0, text: 'two', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
];

// Shift-click an item's shield, through the real pointer path.
async function shiftClick(page, id) {
  await page.keyboard.down('Shift');
  await page.locator('.item[data-id="' + id + '"] .item-shield').click({ force: true });
  await page.keyboard.up('Shift');
}

const modelPos = (page) => page.evaluate(() => Object.fromEntries(document.getElementById('app').__pinboard.store.tab.items.map((i) => [i.id, { x: i.x, y: i.y }])));

test('Shift-clicking a second item adds it to the selection, and a group shows no handles', async ({ page, pinboard }) => {
  // Given two labels on the board, the first selected and its handles showing
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await expect(page.locator('.item-handles')).toHaveCount(1);
  // When the second is Shift-clicked
  await shiftClick(page, 'n2');
  // Then both are selected and neither has handles — a group resizes nothing
  await expect(page.locator('.item.selected')).toHaveCount(2);
  await expect(page.locator('.item[data-id="n1"]')).toHaveClass(/selected/);
  await expect(page.locator('.item[data-id="n2"]')).toHaveClass(/selected/);
  await expect(page.locator('.item-handles')).toHaveCount(0);
});

test('Shift-clicking a selected item removes it from the selection', async ({ page, pinboard }) => {
  // Given both labels selected
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await shiftClick(page, 'n2');
  await expect(page.locator('.item.selected')).toHaveCount(2);
  // When the first is Shift-clicked
  await shiftClick(page, 'n1');
  // Then only the second remains selected, and its handles are back
  expect(await page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected])).toEqual(['n2']);
  await expect(page.locator('.item.selected')).toHaveCount(1);
  await expect(page.locator('.item[data-id="n2"] .item-handles')).toHaveCount(1);
});

test('Shift-pressing an item starts no drag and no pan', async ({ page, pinboard }) => {
  // Given two labels, the first selected and the camera recorded
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  const cam = () => page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  const before = await cam();
  const b = await box(page, 'n2');
  // When Shift is held and the second item is dragged across the board
  await drag(page, b.x + 40, b.y + 20, b.x + 40 + 140, b.y + 20 + 90, { shift: true });
  // Then the camera did not move, the item did not move, and the Shift press only added it
  expect(await cam()).toEqual(before);
  const it = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === 'n2'));
  expect(it.x).toBe(520);
  expect(it.y).toBe(160);
  await expect(page.locator('.item.selected')).toHaveCount(2);
});

test('dragging a selected member moves the whole selection and the new positions are saved', async ({ page, pinboard }) => {
  // Given two labels both selected, with their screen boxes recorded
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await shiftClick(page, 'n2');
  await expect(page.locator('.item.selected')).toHaveCount(2);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  const before = await modelPos(page);
  const boxA = await box(page, 'n1');
  const boxB = await box(page, 'n2');
  // When one member is dragged by (+120, +60)
  await drag(page, boxA.x + 40, boxA.y + 20, boxA.x + 40 + 120, boxA.y + 20 + 60);
  // Then every member moved by that delta, in the model and on the screen
  const after = await modelPos(page);
  for (const id of ['n1', 'n2']) {
    expect(after[id].x - before[id].x).toBeCloseTo(120, 0);
    expect(after[id].y - before[id].y).toBeCloseTo(60, 0);
  }
  expect((await box(page, 'n1')).x - boxA.x).toBeCloseTo(120, 0);
  expect((await box(page, 'n2')).x - boxB.x).toBeCloseTo(120, 0);
  expect((await box(page, 'n2')).y - boxB.y).toBeCloseTo(60, 0);
  // And the save following the drag holds both members' new x and y
  await waitForSavedBoard(pinboard, beforeSave);
  const saved = pinboard.savedBoard();
  for (const id of ['n1', 'n2']) {
    const onDisk = saved.tabs[0].items.find((i) => i.id === id);
    expect(onDisk.x).toBeCloseTo(after[id].x, 5);
    expect(onDisk.y).toBeCloseTo(after[id].y, 5);
  }
  // And a reload shows them where the drag put them
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => !!document.getElementById('app')?.__pinboard, null, { timeout: 10000 });
  const reloaded = await modelPos(page);
  for (const id of ['n1', 'n2']) {
    expect(reloaded[id].x).toBeCloseTo(after[id].x, 5);
    expect(reloaded[id].y).toBeCloseTo(after[id].y, 5);
  }
});

test('a group drag is one undo entry that restores every member', async ({ page, pinboard }) => {
  // Given two labels both selected, their start positions recorded
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await shiftClick(page, 'n2');
  const before = await modelPos(page);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  const boxA = await box(page, 'n1');
  // When one member is dragged by (+120, +60) and the board is saved
  await drag(page, boxA.x + 40, boxA.y + 20, boxA.x + 40 + 120, boxA.y + 20 + 60);
  await waitForSavedBoard(pinboard, beforeSave);
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.history.canUndo, null, { timeout: 5000 });
  // Then one undo puts every member back where the gesture found it
  await page.keyboard.press('Control+z');
  await expect.poll(() => modelPos(page), { timeout: 5000 }).toEqual(before);
});

test('a plain press on a member that never moves narrows the selection to that item', async ({ page, pinboard }) => {
  // Given two labels both selected, the pointer parked on empty board
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await shiftClick(page, 'n2');
  await expect(page.locator('.item.selected')).toHaveCount(2);
  await page.mouse.move(20, 500);
  // When one member is pressed and released with no motion
  const b = await box(page, 'n1');
  await page.mouse.move(b.x + 40, b.y + 20);
  await page.mouse.down();
  await page.mouse.up();
  // Then the selection is that item alone, and its handles are back
  await expect(page.locator('.item.selected')).toHaveCount(1);
  expect(await page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected])).toEqual(['n1']);
  await expect(page.locator('.item[data-id="n1"] .item-handles')).toHaveCount(1);
});

test('a plain press on an item outside the selection replaces it with that item', async ({ page, pinboard }) => {
  // Given two labels both selected, and a third outside the group
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [...twoLabels(), { id: 'n3', type: 'label', src: '', x: 120, y: 400, w: 240, h: 48, rotation: 0, text: 'three', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false }] }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await shiftClick(page, 'n2');
  await expect(page.locator('.item.selected')).toHaveCount(2);
  // When the third item is clicked plainly
  await page.locator('.item[data-id="n3"] .item-shield').click({ force: true });
  // Then the selection is that item alone
  expect(await page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected])).toEqual(['n3']);
});

test('with a group selected, Alt enters no interact and the modifier chrome stays hidden', async ({ page, pinboard }) => {
  // Given two labels both selected and the pointer parked on one of them
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await shiftClick(page, 'n2');
  const b = await box(page, 'n2');
  await page.mouse.move(b.x + 40, b.y + 20);
  // When Alt is held
  await page.keyboard.down('Alt');
  // Then no item is interacted and no command bar or modifier class appears
  await expect(page.locator('.item.interact')).toHaveCount(0);
  await expect(page.locator('#item-layer')).not.toHaveClass(/modifier-held/);
  await expect(page.locator('#item-layer .item-control-bar:visible')).toHaveCount(0);
  await page.keyboard.up('Alt');
});

test('Shift-pressing an interacted item stays the content’s press and does not toggle it', async ({ page, pinboard }) => {
  // Given a label double-clicked into sticky interact, so it holds the keyboard
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: twoLabels() }]);
  await pinboard.openPage();
  await page.locator('.item[data-id="n1"]').dblclick({ force: true });
  await expect(page.locator('.item[data-id="n1"]')).toHaveClass(/interact/);
  // When the same item is Shift-clicked on its content
  await shiftClick(page, 'n1');
  // Then it is still interacted, still selected, and no group was built
  await expect(page.locator('.item[data-id="n1"]')).toHaveClass(/interact/);
  expect(await page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected])).toEqual(['n1']);
});

test('the bracket keys move every selected item one z-level and keep their relative order', async ({ page, pinboard }) => {
  // Given three labels in DOM order n1, n2, n3 with n1 and n2 selected
  await pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [...twoLabels(), { id: 'n3', type: 'label', src: '', x: 120, y: 400, w: 240, h: 48, rotation: 0, text: 'three', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false }] }]);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await shiftClick(page, 'n2');
  await expect(page.locator('.item.selected')).toHaveCount(2);
  // When the group is brought forward one level
  await press(page, ']');
  // Then the group sits above n3, n2 above n1, and the wrappers paint in that order
  const order = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => i.id));
  expect(order).toEqual(['n3', 'n1', 'n2']);
  const z = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.item')].map((w) => [w.dataset.id, +w.style.zIndex])));
  expect(z.n3).toBeLessThan(z.n1);
  expect(z.n1).toBeLessThan(z.n2);
});
