// Video items: the seek strip and its range handles (the marks), this type's own keys, range
// playback that stops AT the end mark without rewinding, the toolbar below the item, and the
// marks persisting. Every test drops its own video.
import { test, expect, waitForSavedBoard } from './fixture.mjs';
import { readFileSync } from 'node:fs';

const VIDEO = { name: 'six-seconds.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/six-seconds.mp4', import.meta.url)) };
// A portrait file (720×1280, 25 fps, 2 s): a new video must import at its real aspect.
const PORTRAIT = { name: 'portrait.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/portrait.mp4', import.meta.url)) };
const CHECKER = { name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) };

const model = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video');
  return it ? { start: it.start, end: it.end, id: it.id, w: it.w, h: it.h } : null;
});
const videoEl = (page) => page.evaluate(() => { const v = document.querySelector('video'); return v ? { t: v.currentTime, d: v.duration, paused: v.paused, controls: v.controls, ready: v.readyState, vw: v.videoWidth, vh: v.videoHeight } : null; });
// Wait for a toast matching `re` (the boot toast "pinboard ready" is still showing at first).
const toast = (page, re) => page.waitForFunction((src) => { const re = new RegExp(src); return [...document.querySelectorAll('.toast')].some((t) => re.test(t.textContent)); }, re.source, { timeout: 3000 }).then(() => page.evaluate((src) => { const re = new RegExp(src); return [...document.querySelectorAll('.toast')].map((t) => t.textContent).find((t) => re.test(t)); }, re.source));

// Drop a video, wait for its metadata, select it. Resolves the item id.
async function dropVideo(page, pinboard, file = VIDEO) {
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [file], { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  const id = (await model(page)).id;
  await selectItem(page, id);
  return id;
}

// Drop a video and INTERACT it (double-click): the mark keys are scoped to the video type
// and fire only while a video is interacted, so every mark test starts here.
async function dropInteractedVideo(page, pinboard) {
  const { dropFiles, interactItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [VIDEO], { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  const id = (await model(page)).id;
  await interactItem(page, id);
  return id;
}

// Start playback and wait until the element is actually playing. The play() promise is NOT
// awaited: it settles only when the media thread has buffered enough to start, which under a
// loaded machine can stall for a long time — and the fact under test is "it plays", not "the
// promise resolved". Waiting on `!paused` bounds a stall to a short, named failure.
async function play(page) {
  // The promise is caught in the page, as the app's own play() is: a range that stops the
  // video on the next frame rejects it ("interrupted by a call to pause()"), and an unhandled
  // rejection there is a pageerror, which fails the test for a reason that is not the app's.
  await page.evaluate(() => { document.querySelector('video').play().catch(() => {}); });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && !v.paused; }, null, { timeout: 6000 });
}

const toolbar = (page) => page.locator('#floating .video-toolbar');
const strip = (page) => page.locator('.item-video-strip');
// Wait until the element reports paused (a stop or the file's end).
const waitPaused = (page) => page.waitForFunction(() => document.querySelector('video').paused, null, { timeout: 6000 });
// Press the strip at a fraction of its width — a real pointer event on the real timeline —
// and wait until the playhead lands there.
async function scrubTo(page, frac) {
  const b = await strip(page).boundingBox();
  await page.mouse.click(b.x + b.width * frac, b.y + b.height / 2);
  await page.waitForFunction((f) => { const v = document.querySelector('video'); return v && Math.abs(v.currentTime / v.duration - f) < 0.08; }, frac, { timeout: 5000 });
}
// Set a closed range by scrubbing to two fractions and pressing the mark keys.
async function setRange(page, fromFrac, toFrac) {
  await scrubTo(page, fromFrac);
  await page.keyboard.press('Home');
  await scrubTo(page, toFrac);
  await page.keyboard.press('End');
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

// The mark keys' model effect (start/end set, cleared, the scope gate with nothing selected)
// is unit-tested in src/items/video/video.test.mjs and src/core/keymap.test.mjs. This is the one
// e2e proof that the key reaches the verb: the screen says so.
test('Home on an interacted video shows a toast naming the new start mark', async ({ page, pinboard }) => {
  // Given an interacted video with the playhead at 2s
  await dropInteractedVideo(page, pinboard);
  await seek(page, 2);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then a toast names the mark at the playhead
  expect(await toast(page, /^start mark:/)).toBe('start mark: 2.00s');
});

test('Home on a merely selected video does nothing — no mark, no toast', async ({ page, pinboard }) => {
  // Given a selected (not interacted) video with the playhead at 2s
  await dropVideo(page, pinboard);
  await seek(page, 2);
  const { selectItem } = await import('./fixture.mjs');
  await selectItem(page, (await model(page)).id);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then the start mark is untouched and nothing was said
  const m = await model(page);
  expect(m.start).toBe(0);
  const said = await page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).filter((t) => /mark/.test(t)));
  expect(said).toEqual([]);
});

test('playing inside a marked range stops at the end mark and stays there', async ({ page, pinboard }) => {
  // Given an interacted video with marks 2..4, playing from the start mark
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  await seek(page, 2);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('video').paused, null, { timeout: 6000 });
  // When the playhead reaches the end mark while playing. The playhead is moved there by a
  // seek rather than by waiting for the media clock to run two seconds: the stop is
  // driven by requestAnimationFrame on the ELEMENT (video/index.js), so a seek to just before
  // the mark is the same event to the app as playing up to it — and it costs no wall time,
  // which a headless media thread under contention does not reliably provide.
  const during = await videoEl(page);
  await page.evaluate(() => { document.querySelector('video').currentTime = 3.99; });
  await waitPaused(page);
  // Then it was playing inside the range, then paused AT the end mark — not rewound
  expect(during.paused).toBe(false);
  expect(during.t).toBeGreaterThanOrEqual(2);
  expect(during.t).toBeLessThan(4);
  const after = await videoEl(page);
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - 4)).toBeLessThan(0.1);
});

test('a playhead that reaches the end mark from BEFORE the range also stops there', async ({ page, pinboard }) => {
  // Given an interacted video with marks 2..4, playing from 0
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  await seek(page, 0);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('video').paused, null, { timeout: 6000 });
  // When the playhead reaches the end mark
  await page.evaluate(() => { document.querySelector('video').currentTime = 3.99; });
  await waitPaused(page);
  // Then it paused AT the end mark — the end mark stops every playhead, from anywhere
  const after = await videoEl(page);
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - 4)).toBeLessThan(0.1);
});

test('playing with no end mark does not stop early', async ({ page, pinboard }) => {
  // Given a video with only a start mark at 1 and the playhead there
  await dropVideo(page, pinboard);
  await seek(page, 1);
  await page.keyboard.press('Home');
  await seek(page, 1);
  // When it plays for 1.2s (past where an end mark at 2 would have stopped it)
  await play(page);
  await page.waitForTimeout(1200);
  // Then it is still playing, past 2s
  const v = await videoEl(page);
  expect(v.paused).toBe(false);
  expect(v.t).toBeGreaterThan(2);
  await page.evaluate(() => document.querySelector('video').pause());
});

test('double-clicking a video enters INTERACT and shows the seek strip', async ({ page, pinboard }) => {
  // Given a selected video in BOARD mode
  const id = await dropVideo(page, pinboard);
  // When it is double-clicked
  const b = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // Then the page mode is interact, the item is outlined, the video has no native controls,
  // and the seek strip is shown — spanning the frame's bottom edge edge to edge
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/interact/);
  expect((await videoEl(page)).controls).toBe(false);
  await expect(strip(page)).toBeVisible();
  const item = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  const bar = await strip(page).boundingBox();
  expect(Math.abs(bar.x - item.x)).toBeLessThan(1);
  expect(Math.abs(bar.x + bar.width - (item.x + item.width))).toBeLessThan(1);
  expect(Math.abs(bar.y + bar.height - (item.y + item.height))).toBeLessThan(1);
});

test('an empty-board click leaves INTERACT', async ({ page, pinboard }) => {
  // Given a video in INTERACT
  const id = await dropVideo(page, pinboard);
  const b = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // When empty board is clicked
  await page.mouse.click(60, 700);
  // Then the page mode is board and the seek strip is hidden
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
  await expect(strip(page)).toBeHidden();
});

test('with Alt held over a video, a press reaches the video: the board neither selects nor drags it', async ({ page, pinboard }) => {
  // Given a video, nothing selected, Alt held with the pointer over it (so it is interacted)
  const id = await dropVideo(page, pinboard);
  await page.mouse.click(60, 700);
  await expect(page.locator('.item.selected')).toHaveCount(0);
  const w = page.locator('.item[data-id="' + id + '"]');
  const before = await w.boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await expect(w).toHaveClass(/\binteract\b/);
  // When the video is pressed and dragged by 80px — a content gesture on an interacted item
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 80, before.y + before.height / 2 + 60, { steps: 4 });
  await page.mouse.up();
  // Then the item has not moved and was not selected
  const after = await w.boundingBox();
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);
  await expect(w).not.toHaveClass(/\bselected\b/);
  await page.keyboard.up('Alt');
});

test('with Alt held over an image, a press does nothing to the board: no selection, no drag — the negative control', async ({ page, pinboard }) => {
  // Given an image, nothing selected, Alt held with the pointer over it (so it is interacted)
  const { dropFiles } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await page.mouse.click(60, 700);
  await expect(page.locator('.item.selected')).toHaveCount(0);
  const w = page.locator('.item[data-id="' + id + '"]');
  const before = await w.boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await expect(w).toHaveClass(/\binteract\b/);
  // When the image is pressed and dragged — it has no content gesture, so nothing claims it
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 80, before.y + before.height / 2 + 60, { steps: 4 });
  await page.mouse.up();
  // Then the board did not act either: not moved, not selected
  const after = await w.boundingBox();
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);
  await expect(w).not.toHaveClass(/\bselected\b/);
  await page.keyboard.up('Alt');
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
  await page.waitForFunction(() => document.documentElement.dataset.interact === '0', null, { timeout: 3000 });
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
  await expect.poll(outline, { timeout: 3000 }).toBe(before);
  expect(await outline()).toBe(before);
});

test('dragging just outside a corner rotates the item', async ({ page, pinboard }) => {
  // Given a selected, unrotated image
  const { dropFiles, selectItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CHECKER], { x: 700, y: 500 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
  await selectItem(page, id);
  // When the rotation zone just outside the SE corner is dragged DOWN: the zone's box centre
  // is the corner on screen, the live ring is past the grip on the diagonal, and pulling the
  // SE corner straight down swings it a long way around the centre.
  const zone = await page.locator(`.item[data-id="${id}"] .handle[data-handle="rotate-se"]`).boundingBox();
  const cx = zone.x + zone.width / 2 + 12, cy = zone.y + zone.height / 2 + 12;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 10, cy + 80, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  // Then the item's rotation is a positive angle
  const rot = await page.evaluate((id) => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).rotation, id);
  expect(rot).toBeGreaterThan(0);
});

test('video marks persist across a reload', async ({ page, pinboard }) => {
  // Given an interacted video with marks 2..4
  await dropInteractedVideo(page, pinboard);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  await seek(page, 2);
  await page.keyboard.press('Home');
  await seek(page, 4);
  await page.keyboard.press('End');
  // When the save has landed and the page reloads
  await waitForSavedBoard(pinboard, beforeSave);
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

test('Backspace on an interacted video does not delete it', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  // When Backspace is pressed
  await page.keyboard.press('Backspace');
  // Then the video is still on the board — the item owns the keyboard while it is interacted,
  // and Delete is a board key the app never consults for it
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.filter((i) => i.type === 'video').length)).toBe(1);
  await expect(page.locator('video.item-video')).toHaveCount(1);
});

test('Delete with nothing interacted deletes the selected video', async ({ page, pinboard }) => {
  // Given a selected (not interacted) video
  await dropVideo(page, pinboard);
  // When Delete is pressed
  await page.keyboard.press('Delete');
  // Then the video is gone
  await expect(page.locator('video.item-video')).toHaveCount(0);
});

test('Escape on an interacted video leaves INTERACT and clears the selection', async ({ page, pinboard }) => {
  // Given an interacted video
  const id = await dropInteractedVideo(page, pinboard);
  // When Escape is pressed
  await page.keyboard.press('Escape');
  // Then the item is neither interacted nor selected, and its handles are gone
  const w = page.locator(`.item[data-id="${id}"]`);
  await expect(w).not.toHaveClass(/\binteract\b/);
  await expect(w).not.toHaveClass(/\bselected\b/);
  await expect(page.locator('.item-handles')).toHaveCount(0);
  // And the video is still on the board — Escape does not delete
  await expect(page.locator('video.item-video')).toHaveCount(1);
});

test('Escape with nothing interacted changes nothing', async ({ page, pinboard }) => {
  // Given a selected (not interacted) video
  await dropVideo(page, pinboard);
  const before = await page.evaluate(() => ({ items: document.getElementById('app').__pinboard.store.tab.items.length, mode: document.getElementById('app').dataset.mode }));
  // When Escape is pressed
  await page.keyboard.press('Escape');
  // Then the board is exactly as it was
  const after = await page.evaluate(() => ({ items: document.getElementById('app').__pinboard.store.tab.items.length, mode: document.getElementById('app').dataset.mode }));
  expect(after).toEqual(before);
  await expect(page.locator('video.item-video')).toHaveCount(1);
});

// ---------- the seek strip: interact-only, and inert outside INTERACT ----------

test('a merely selected video shows no seek strip', async ({ page, pinboard }) => {
  // Given a video that is selected but not interacted
  await dropVideo(page, pinboard);
  // When the item's DOM is read
  // Then the strip is hidden — the timeline is a player surface, and players live in INTERACT
  await expect(strip(page)).toBeHidden();
  await expect(page.locator('.item-video-wrap.live')).toHaveCount(0);
});

test('outside INTERACT a press on the strip area does not move the playhead', async ({ page, pinboard }) => {
  // Given a selected, not interacted video
  const id = await dropVideo(page, pinboard);
  const b = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  // When the bottom edge is pressed where the strip would be
  await page.mouse.click(b.x + b.width * 0.5, b.y + b.height - 4);
  // Then the playhead did not move and nothing played
  const v = await videoEl(page);
  expect(v.t).toBeLessThan(0.05);
  expect(v.paused).toBe(true);
});

test('a press on the strip seeks the playhead across the whole file', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  // When the strip is pressed at its midpoint
  await scrubTo(page, 0.5);
  // Then the playhead is at half the file, paused — a scrub never plays
  const v = await videoEl(page);
  expect(Math.abs(v.t / 6 - 0.5)).toBeLessThan(0.08);
  expect(v.paused).toBe(true);
});

test('a range never cages the playhead: a press outside it seeks there', async ({ page, pinboard }) => {
  // Given an interacted video with a range at a third..two thirds
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  // When the strip is pressed before the range
  await scrubTo(page, 0.1);
  // Then the playhead is there, outside the range
  const v = await videoEl(page);
  expect(Math.abs(v.t / 6 - 0.1)).toBeLessThan(0.08);
});

test('a drag that starts inside the range moves the playhead and leaves the marks alone', async ({ page, pinboard }) => {
  // Given an interacted video with a range at a third..two thirds
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  const before = await model(page);
  // When a drag starts inside the range and ends near its end
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.45, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height / 2, { steps: 4 });
  await page.mouse.up();
  // Then the playhead moved and the marks are exactly what they were
  const v = await videoEl(page);
  expect(v.t / 6).toBeGreaterThan(0.55);
  const after = await model(page);
  expect(after.start).toBe(before.start);
  expect(after.end).toBe(before.end);
});

// ---------- the range handles: the marks ARE the handles ----------

test('a video with no end mark shows a start handle and no end handle — an open range', async ({ page, pinboard }) => {
  // Given an interacted video with no marks
  await dropInteractedVideo(page, pinboard);
  // When the strip's DOM is read
  // Then the start handle is on the strip and there is no end handle
  await expect(page.locator('.item-video-handle-start')).toBeVisible();
  await expect(page.locator('.item-video-handle-end')).toBeHidden();
});

test('setting an end mark shows the end handle', async ({ page, pinboard }) => {
  // Given an interacted video with no marks
  await dropInteractedVideo(page, pinboard);
  // When an end mark is set from the playhead at half the file
  await scrubTo(page, 0.5);
  await page.keyboard.press('End');
  // Then the end handle appears on the strip
  await expect(page.locator('.item-video-handle-end')).toBeVisible();
});

test('dragging the end handle sets the end mark, and one undo restores it', async ({ page, pinboard }) => {
  // Given an interacted video with a range at a quarter..half
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.25, 0.5);
  const before = await model(page);
  // When the end handle is dragged right, to about three quarters
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-end').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.75, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  // Then the end mark moved to about three quarters
  await expect.poll(async () => (await model(page)).end, { timeout: 4000 }).toBeGreaterThan(4.2);
  const after = await model(page);
  expect(after.start).toBe(before.start);
  expect(after.end).toBeLessThan(4.8);
  // And one undo restores the mark the drag replaced — the drag is ONE history entry.
  // (Leave INTERACT first: an interacted item owns the keyboard, so the app's undo binding
  // never sees a key until the item releases it — the same arrangement audio's drag test uses.)
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await model(page)).end, { timeout: 4000 }).toBeCloseTo(before.end, 1);
});

test('dragging the start handle sets the start mark and it persists across a reload', async ({ page, pinboard }) => {
  // Given an interacted video with no marks, and the saved board as it is now
  const id = await dropInteractedVideo(page, pinboard);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  // When the start handle is dragged to a third of the file
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-start').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.33, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await model(page)).start, { timeout: 4000 }).toBeGreaterThan(1.8);
  // Then it is on disk, and back after a reload
  await waitForSavedBoard(pinboard, beforeSave);
  expect(pinboard.savedBoard().tabs[0].items.find((i) => i.id === id).start).toBeGreaterThan(1.8);
  await page.reload();
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  expect((await model(page)).start).toBeGreaterThan(1.8);
});

test('the end handle cannot be dragged before the start mark', async ({ page, pinboard }) => {
  // Given an interacted video with a range at half..three quarters
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.5, 0.75);
  const before = await model(page);
  // When the end handle is dragged far left, before the start mark
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-end').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.1, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  // Then the end mark sits at the start mark — collapsed, which is "no end" ��� never before it
  await expect.poll(async () => (await model(page)).end, { timeout: 4000 }).toBeNull();
  expect((await model(page)).start).toBe(before.start);
});

test('a handle drag is one undo step: one undo skips the whole drag', async ({ page, pinboard }) => {
  // Given an interacted video with a range at a quarter..half
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.25, 0.5);
  const before = await model(page);
  // When the end handle is dragged to three quarters, then undone ONCE
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-end').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.75, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await model(page)).end, { timeout: 4000 }).toBeGreaterThan(4.2);
  // Leave INTERACT so the app's undo binding receives the key (the item owns it while interacted).
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  // Then the marks are exactly what they were before the drag — no partial steps in between
  await expect.poll(async () => JSON.stringify(await model(page)), { timeout: 4000 }).toBe(JSON.stringify(before));
});

// ---------- the toolbar below the item ----------

test("an interacted video floats a toolbar below the item with audio's controls", async ({ page, pinboard }) => {
  // Given an interacted video
  const id = await dropInteractedVideo(page, pinboard);
  // When the toolbar's DOM is read
  // Then it is below the item's bottom edge, with the five buttons and their titles
  const item = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  const bar = await toolbar(page).boundingBox();
  expect(bar.y).toBeGreaterThanOrEqual(item.y + item.height - 1);
  await expect(toolbar(page).locator('button')).toHaveText(['▶', '⟨[', ']⟩', '✕', '⟳']);
  await expect(toolbar(page).locator('[title="Play"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Mark start at the playhead"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Mark end at the playhead"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Clear the range"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Jump to the start mark"]')).toHaveCount(1);
  // And there is no frame-step control — `,` and `.` are keys only
  await expect(toolbar(page).locator('button')).toHaveCount(5);
});

test('the video toolbar is hidden outside INTERACT', async ({ page, pinboard }) => {
  // Given a selected, not interacted video
  await dropVideo(page, pinboard);
  // When the toolbar's DOM is read
  // Then it is not shown
  await expect(toolbar(page)).toBeHidden();
});

test('the play button plays from wherever the playhead is', async ({ page, pinboard }) => {
  // Given an interacted video with the playhead at 3 seconds, paused
  await dropInteractedVideo(page, pinboard);
  await seek(page, 3);
  // When the play button is pressed
  await toolbar(page).locator('.video-tb-play').click();
  // Then it plays from 3 — not from the start mark
  await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.paused && v.currentTime >= 3; }, null, { timeout: 6000 });
  expect((await videoEl(page)).t).toBeLessThan(3.6);
  await page.evaluate(() => document.querySelector('video').pause());
});

test('the jump button moves the playhead to the start mark and never changes play state', async ({ page, pinboard }) => {
  // Given an interacted video with a start mark at 3, paused, the playhead elsewhere
  await dropInteractedVideo(page, pinboard);
  await seek(page, 3);
  await page.keyboard.press('Home');
  await seek(page, 5);
  // When the jump button is pressed
  await toolbar(page).locator('.video-tb-jump').click();
  // Then the playhead is at the start mark and the video is still paused
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 3) < 0.1, null, { timeout: 4000 });
  expect((await videoEl(page)).paused).toBe(true);
});

test('the jump button while playing keeps playing from the start mark', async ({ page, pinboard }) => {
  // Given an interacted video with a start mark at 3, playing
  await dropInteractedVideo(page, pinboard);
  await seek(page, 3);
  await page.keyboard.press('Home');
  await seek(page, 4);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('video').paused, null, { timeout: 6000 });
  // When the jump button is pressed
  await toolbar(page).locator('.video-tb-jump').click();
  // Then it is still playing, from the start mark
  await expect.poll(async () => (await videoEl(page)).t, { timeout: 4000 }).toBeGreaterThanOrEqual(2.9);
  expect((await videoEl(page)).paused).toBe(false);
  await page.evaluate(() => document.querySelector('video').pause());
});

// ---------- frame stepping ----------

test('pressing . steps one frame forward without playing', async ({ page, pinboard }) => {
  // Given an interacted, paused video whose file is 25 fps
  await dropInteractedVideo(page, pinboard);
  await seek(page, 1);
  const before = await videoEl(page);
  // When `.` is pressed
  await page.keyboard.press('.');
  // Then the playhead advanced by one frame — a 25th of a second — and it is still paused
  await expect.poll(async () => (await videoEl(page)).t, { timeout: 4000 }).toBeCloseTo(before.t + 1 / 25, 2);
  expect((await videoEl(page)).paused).toBe(true);
});

test('pressing , steps one frame back without playing', async ({ page, pinboard }) => {
  // Given an interacted, paused video
  await dropInteractedVideo(page, pinboard);
  await seek(page, 1);
  const before = await videoEl(page);
  // When `,` is pressed
  await page.keyboard.press(',');
  // Then the playhead went back by one frame and it is still paused
  await expect.poll(async () => (await videoEl(page)).t, { timeout: 4000 }).toBeCloseTo(before.t - 1 / 25, 2);
  expect((await videoEl(page)).paused).toBe(true);
});

test('a video with no frame rate steps a thirtieth of a second', async ({ page, pinboard }) => {
  // Given an interacted, paused video whose item has no stored rate
  await dropInteractedVideo(page, pinboard);
  await page.evaluate(() => { const app = document.getElementById('app').__pinboard; const it = app.store.tab.items.find((i) => i.type === 'video'); it.fps = null; });
  await seek(page, 1);
  const before = await videoEl(page);
  // When `.` is pressed
  await page.keyboard.press('.');
  // Then the playhead advanced by a 30th
  await expect.poll(async () => (await videoEl(page)).t, { timeout: 4000 }).toBeCloseTo(before.t + 1 / 30, 2);
});

// ---------- the retired chrome ----------

test('an interacted video has no replay button and no native controls', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  // When its DOM is read
  // Then there is no floating replay button, and native controls are off
  await expect(page.locator('.item-video-replay')).toHaveCount(0);
  expect((await videoEl(page)).controls).toBe(false);
});

// ---------- the toolbar follows the item, and leaves with INTERACT ----------

test('the toolbar follows the video when the item moves', async ({ page, pinboard }) => {
  // Given an interacted video
  const id = await dropInteractedVideo(page, pinboard);
  await expect(toolbar(page)).toBeVisible();
  // When the item is moved down and right on the board
  await page.evaluate((itemId) => {
    const app = document.getElementById('app').__pinboard;
    const it = app.store.tab.items.find((i) => i.id === itemId);
    it.x += 120; it.y += 90;
    app.host.emit('change');
  }, id);
  // Then the toolbar sits at the board's 6px gap below the item's NEW bottom edge — it moved
  // with the item, rather than staying where the item used to be
  await expect.poll(async () => {
    const item = await page.locator('.item[data-id="' + id + '"]').boundingBox();
    const bar = await toolbar(page).boundingBox();
    return Math.abs(bar.y - (item.y + item.height) - 6);
  }, { timeout: 4000 }).toBeLessThan(2);
});

test('the toolbar is removed when the video leaves INTERACT', async ({ page, pinboard }) => {
  // Given an interacted video with its toolbar shown
  await dropInteractedVideo(page, pinboard);
  await expect(toolbar(page)).toBeVisible();
  // When empty board is clicked
  await page.mouse.click(60, 700);
  // Then no video toolbar remains in the floating layer
  await expect(toolbar(page)).toHaveCount(0);
});

// ---------- the strip: a tall band with the plain pointer ----------

test('the seek strip is a 56-pixel band', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  // When the strip is measured
  const bar = await strip(page).boundingBox();
  // Then it is 56 pixels tall
  expect(bar.height).toBe(56);
});

test('the strip, its track and both handles show the plain pointer cursor', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  // When the computed cursor is read on each surface
  const cursors = await page.evaluate(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel)).cursor;
    return [cs('.item-video-strip'), cs('.item-video-track'), cs('.item-video-handle-start'), cs('.item-video-handle-end')];
  });
  // Then none is a resize cursor
  expect(cursors.every((c) => c !== 'ew-resize' && c !== 'col-resize'), JSON.stringify(cursors)).toBe(true);
});

// ---------- the scrub: the thumb tracks the pointer, the picture lands on release ----------

test('a drag across the strip lands the picture where the pointer is released', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  const b = await strip(page).boundingBox();
  // When the pointer presses at a tenth of the strip and drags to nine tenths in three steps
  await page.mouse.move(b.x + b.width * 0.1, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.9, b.y + b.height / 2, { steps: 3 });
  await page.mouse.up();
  // Then the picture is at nine tenths of the file
  await expect.poll(async () => { const v = await videoEl(page); return v.t / v.d; }, { timeout: 4000 }).toBeCloseTo(0.9, 2);
});

test('while the pointer is held down the thumb tracks the cursor, not the lagging picture', async ({ page, pinboard }) => {
  // Given an interacted video, the pointer pressed at the strip's start
  await dropInteractedVideo(page, pinboard);
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.02, b.y + b.height / 2);
  await page.mouse.down();
  // When the pointer moves to three quarters of the strip and is read before release
  await page.mouse.move(b.x + b.width * 0.75, b.y + b.height / 2);
  const p = await page.evaluate(() => parseFloat(document.querySelector('.item-video-strip').style.getPropertyValue('--p')));
  await page.mouse.up();
  // Then the thumb is at the cursor's fraction, within a percent — regardless of the decoder
  expect(Math.abs(p - 75)).toBeLessThan(1);
});

// ---------- import size: the file's own aspect, the longer side at most 1280 ----------

test('a portrait video imports taller than wide at its file aspect with no upscaling', async ({ page, pinboard }) => {
  // Given a portrait 720×1280 file
  // When it is dropped
  await dropVideo(page, pinboard, PORTRAIT);
  // Then the item is taller than wide, at the file's aspect, and within the cap
  const m = await model(page);
  const v = await videoEl(page);
  expect(m.h).toBeGreaterThan(m.w);
  expect(Math.max(m.w, m.h)).toBeLessThanOrEqual(1280);
  expect(Math.abs(m.w / m.h - v.vw / v.vh)).toBeLessThan(0.01);
  expect(Math.max(m.w, m.h)).toBe(Math.max(v.vw, v.vh));
});

test('a portrait video records its fitted size as the import size', async ({ page, pinboard }) => {
  // Given a portrait video dropped, and the size the model gave it
  await dropVideo(page, pinboard, PORTRAIT);
  const m = await model(page);
  // When the save that carries the fitted size lands — polled on importSize itself, because
  // the drop writes the item first and its fitted size a moment later, and an earlier save
  // can carry the item without one
  const savedVideo = () => pinboard.savedBoard().tabs[0].items.find((i) => i.type === 'video');
  await expect.poll(async () => savedVideo()?.importSize, { timeout: 8000 }).toBeDefined();
  // Then the item's importSize is the fitted size, so the corner grip restores it
  expect(savedVideo().importSize).toEqual({ w: m.w, h: m.h });
});

test('a landscape video under the cap imports at its own pixels, never upscaled', async ({ page, pinboard }) => {
  // Given the 640×360 fixture
  // When it is dropped
  await dropVideo(page, pinboard);
  // Then the item is exactly the file's pixels
  const m = await model(page);
  const v = await videoEl(page);
  expect(m.w).toBe(v.vw);
  expect(m.h).toBe(v.vh);
});
