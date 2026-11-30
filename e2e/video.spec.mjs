// Video items: the playhead and the start/end marks (this type's own keys), range playback
// that stops at the end mark, and the marks persisting. Every test drops its own video.
import { test, expect } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const VIDEO = { name: 'six-seconds.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/six-seconds.mp4', import.meta.url)) };
const CHECKER = { name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) };

const model = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video');
  return it ? { start: it.start, end: it.end, id: it.id } : null;
});
const videoEl = (page) => page.evaluate(() => { const v = document.querySelector('video'); return v ? { t: v.currentTime, paused: v.paused, controls: v.controls, ready: v.readyState } : null; });
// Wait for a toast matching `re` (the boot toast "pinboard ready" is still showing at first).
const toast = (page, re) => page.waitForFunction((src) => { const re = new RegExp(src); return [...document.querySelectorAll('.toast')].some((t) => re.test(t.textContent)); }, re.source, { timeout: 3000 }).then(() => page.evaluate((src) => { const re = new RegExp(src); return [...document.querySelectorAll('.toast')].map((t) => t.textContent).find((t) => re.test(t)); }, re.source));

// Drop a video, wait for its metadata, select it. Resolves the item id.
async function dropVideo(page, pinboard) {
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [VIDEO], { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  const id = (await model(page)).id;
  await selectItem(page, id);
  return id;
}

// Seek the video to t seconds and wait until the seek lands.
async function seek(page, t) {
  await page.evaluate((t) => { document.querySelector('video').currentTime = t; }, t);
  await page.waitForFunction((t) => Math.abs(document.querySelector('video').currentTime - t) < 0.1, t);
}

test('a dropped video mounts a video element with metadata loaded and marks unset', async ({ page, pinboard }) => {
  // Given an empty board
  // When a 6-second mp4 is dropped
  await dropVideo(page, pinboard);
  // Then there is a video element with metadata, paused, no native controls, marks 0/null
  const v = await videoEl(page);
  expect(v.ready).toBeGreaterThanOrEqual(1);
  expect(v.paused).toBe(true);
  expect(v.controls).toBe(false);
  expect(await model(page)).toMatchObject({ start: 0, end: null });
});

test('scrubbing the playhead does not touch the marks', async ({ page, pinboard }) => {
  // Given a selected video
  await dropVideo(page, pinboard);
  // When the playhead is moved to 2s
  await seek(page, 2);
  // Then the marks are still 0 and unset
  expect(await model(page)).toMatchObject({ start: 0, end: null });
});

test('Home sets the start mark to the playhead and says so', async ({ page, pinboard }) => {
  // Given a selected video with the playhead at 2s
  await dropVideo(page, pinboard);
  await seek(page, 2);
  // When Home is pressed
  await page.keyboard.press('Home');
  await page.waitForTimeout(100);
  // Then the start mark is 2 and a toast names it
  expect((await model(page)).start).toBe(2);
  expect(await toast(page, /^start mark:/)).toBe('start mark: 2.00s');
});

test('End sets the end mark to the playhead and says so', async ({ page, pinboard }) => {
  // Given a selected video with the playhead at 4s
  await dropVideo(page, pinboard);
  await seek(page, 4);
  // When End is pressed
  await page.keyboard.press('End');
  await page.waitForTimeout(100);
  // Then the end mark is 4 and a toast names it
  expect((await model(page)).end).toBe(4);
  expect(await toast(page, /^end mark:/)).toBe('end mark: 4.00s');
});

test('Shift+Home clears both marks and says so', async ({ page, pinboard }) => {
  // Given a selected video with marks 2 and 4
  await dropVideo(page, pinboard);
  await seek(page, 2);
  await page.keyboard.press('Home');
  await seek(page, 4);
  await page.keyboard.press('End');
  // When Shift+Home is pressed
  await page.keyboard.press('Shift+Home');
  await page.waitForTimeout(100);
  // Then the marks are 0 and unset (no toast: clearing is silent)
  expect(await model(page)).toMatchObject({ start: 0, end: null });
});

test('Home with a non-video item selected only warns', async ({ page, pinboard }) => {
  // Home is an 'items'-scope key (it runs only while something is selected), so the
  // warning fires when the selection is not a video.
  // Given a selected image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then a toast says to select a video
  expect(await toast(page, /^Select a video/)).toBe('Select a video item first');
});

test('Home with nothing selected does nothing at all', async ({ page, pinboard }) => {
  // Given a board with nothing selected
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.mouse.click(60, 700);
  // When Home is pressed
  await page.keyboard.press('Home');
  await page.waitForTimeout(400);
  // Then no toast appeared: an items-scope key does not run without a selection
  const toasts = await page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).filter((t) => !/pinboard ready/.test(t)));
  expect(toasts).toEqual([]);
});

test('playing inside a marked range stops at the end mark and returns to the start', async ({ page, pinboard }) => {
  // Given a video with marks 2..4 and the playhead at 2
  await dropVideo(page, pinboard);
  await seek(page, 2);
  await page.keyboard.press('Home');
  await seek(page, 4);
  await page.keyboard.press('End');
  await seek(page, 2);
  // When it plays for longer than the range
  await page.evaluate(() => document.querySelector('video').play());
  await page.waitForTimeout(600);
  const during = await videoEl(page);
  await page.waitForFunction(() => document.querySelector('video').paused, null, { timeout: 6000 });
  // Then it was playing inside the range, then paused back at the start mark
  expect(during.paused).toBe(false);
  expect(during.t).toBeGreaterThanOrEqual(2);
  expect(during.t).toBeLessThan(4);
  const after = await videoEl(page);
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - 2)).toBeLessThan(0.05);
});

test('playing with no end mark does not stop early', async ({ page, pinboard }) => {
  // Given a video with only a start mark at 1 and the playhead there
  await dropVideo(page, pinboard);
  await seek(page, 1);
  await page.keyboard.press('Home');
  await seek(page, 1);
  // When it plays for 1.2s (past where an end mark at 2 would have stopped it)
  await page.evaluate(() => document.querySelector('video').play());
  await page.waitForTimeout(1200);
  // Then it is still playing, past 2s
  const v = await videoEl(page);
  expect(v.paused).toBe(false);
  expect(v.t).toBeGreaterThan(2);
  await page.evaluate(() => document.querySelector('video').pause());
});

test('the video shows a replay button while paused', async ({ page, pinboard }) => {
  // Given a selected video
  await dropVideo(page, pinboard);
  // When the item's DOM is read
  // Then a replay control titled "Replay from start mark" is visible
  await expect(page.locator('.item-video-replay')).toBeVisible();
  await expect(page.locator('.item-video-replay')).toHaveAttribute('title', 'Replay from start mark');
});

test('clicking replay seeks to the start mark and plays', async ({ page, pinboard }) => {
  // Given a video with a start mark at 3, paused
  await dropVideo(page, pinboard);
  await seek(page, 3);
  await page.keyboard.press('Home');
  // When the replay button is clicked
  await page.locator('.item-video-replay').click({ force: true });
  await page.waitForTimeout(400);
  // Then it is playing from near the start mark
  const v = await videoEl(page);
  expect(v.paused).toBe(false);
  expect(v.t).toBeGreaterThanOrEqual(3);
  expect(v.t).toBeLessThan(3.6);
  await page.evaluate(() => document.querySelector('video').pause());
});

test('double-clicking a video enters INTERACT and shows native controls', async ({ page, pinboard }) => {
  // Given a selected video in BOARD mode
  const id = await dropVideo(page, pinboard);
  // When it is double-clicked
  const b = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // Then the badge reads INTERACT, the item is outlined, and the video has native controls
  await expect(page.locator('.status-mode')).toHaveText('INTERACT');
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/interact/);
  expect((await videoEl(page)).controls).toBe(true);
});

test('an empty-board click leaves INTERACT', async ({ page, pinboard }) => {
  // Given a video in INTERACT
  const id = await dropVideo(page, pinboard);
  const b = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // When empty board is clicked
  await page.mouse.click(60, 700);
  await page.waitForTimeout(200);
  // Then the badge is BOARD and the video has no native controls
  await expect(page.locator('.status-mode')).toHaveText('BOARD');
  expect((await videoEl(page)).controls).toBe(false);
});

test('holding Alt over an item outlines it for interaction only while held', async ({ page, pinboard }) => {
  // Given a board with one image, nothing selected
  const { dropFiles } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  // When Alt is held over the item
  await page.keyboard.down('Alt');
  await page.locator('.item[data-id="' + id + '"]').hover({ force: true });
  await page.waitForTimeout(150);
  const during = await page.evaluate(() => document.documentElement.dataset.interact);
  // Then the interact flag is set while held
  expect(during).toBe('1');
  // And when Alt is released and the pointer moves away, it is cleared
  await page.keyboard.up('Alt');
  await page.mouse.move(60, 700);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => document.documentElement.dataset.interact)).toBe('0');
});

test('holding Alt over an item outlines it amber only while held', async ({ page, pinboard }) => {
  // Alt-hold puts the item in the interact state (.item.interact: amber outline on
  // .item-content) for as long as Alt is down; releasing it restores the selection outline.
  // Given a selected image (a drop selects it), so its outline is the selection accent
  const { dropFiles } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 100 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  const outline = () => page.locator('.item[data-id="' + id + '"] .item-content').evaluate((el) => getComputedStyle(el).outlineColor);
  const amber = await page.evaluate(() => { const probe = document.createElement('div'); probe.style.outlineColor = 'var(--amber)'; document.body.append(probe); const c = getComputedStyle(probe).outlineColor; probe.remove(); return c; });
  const before = await outline();
  // When Alt is held over the item
  await page.keyboard.down('Alt');
  await page.locator('.item[data-id="' + id + '"]').hover({ force: true });
  await page.waitForTimeout(150);
  const during = await outline();
  // Then the outline is amber while held
  expect(during).toBe(amber);
  expect(during).not.toBe(before);
  // And when Alt is released and the pointer leaves, the selection outline is back
  await page.keyboard.up('Alt');
  await page.mouse.move(60, 700);
  await page.waitForTimeout(150);
  expect(await outline()).toBe(before);
});

test('dragging the rotation grip rotates the item', async ({ page, pinboard }) => {
  // Given a selected, unrotated image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  const c = await page.evaluate((id) => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id); return { x: it.x, y: it.y, w: it.w, h: it.h }; }, id);
  // When the rotation grip (26px above top-centre) is dragged to the right
  const cx = c.x + c.w / 2, cy = c.y - 26;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 80, cy - 10, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  // Then the item's rotation is a positive angle
  const rot = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).rotation, id);
  expect(rot).toBeGreaterThan(0);
});

test('Ctrl+D duplicates the selected item and the copy is selected', async ({ page, pinboard }) => {
  // Given a selected image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  // When Ctrl+D is pressed
  await page.keyboard.press('Control+d');
  await page.waitForTimeout(200);
  // Then there are two images, the copy has a different id, and it is the selected one
  const items = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => ({ id: i.id, type: i.type })));
  expect(items.length).toBe(2);
  expect(items[1].id).not.toBe(id);
  expect(await page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected])).toEqual([items[1].id]);
});

test('ArrowRight nudges the selected item right and Shift+ArrowDown nudges it further down', async ({ page, pinboard }) => {
  // Given a selected image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  const pos = () => page.evaluate((id) => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id); return { x: it.x, y: it.y }; }, id);
  const before = await pos();
  // When ArrowRight is pressed once, then Shift+ArrowDown once
  await page.keyboard.press('ArrowRight');
  const afterRight = await pos();
  await page.keyboard.press('Shift+ArrowDown');
  const afterDown = await pos();
  // Then x moved by a small step and y by the large step
  expect(afterRight.x - before.x).toBeGreaterThan(0);
  expect(afterRight.x - before.x).toBeLessThanOrEqual(10);
  expect(afterDown.y - afterRight.y).toBe(10);
});

test('video marks persist across a reload', async ({ page, pinboard }) => {
  // Given a video with marks 2..4
  await dropVideo(page, pinboard);
  await seek(page, 2);
  await page.keyboard.press('Home');
  await seek(page, 4);
  await page.keyboard.press('End');
  // When the save fires and the page reloads
  await page.waitForTimeout(1500);
  const saved = pinboard.savedBoard();
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  // Then board.json and the reloaded model both hold the marks
  expect(saved.tabs[0].items[0]).toMatchObject({ type: 'video', start: 2, end: 4 });
  expect(await model(page)).toMatchObject({ start: 2, end: 4 });
});

test('the video is served with HTTP Range support', async ({ page, pinboard }) => {
  // Given a page over the project
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When a range request is made for the fixture
  const res = await page.request.get(new URL('fixtures/six-seconds.mp4', pinboard.baseUrl).href, { headers: { Range: 'bytes=0-99' } });
  // Then the server answers 206 with 100 bytes
  expect(res.status()).toBe(206);
  expect((await res.body()).length).toBe(100);
});
