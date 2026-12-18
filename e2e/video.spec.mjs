// Video items: the seek strip and its range handles (the marks), this type's own keys, the
// Back and Forward buttons, range playback that stops AT the first end mark it reaches without
// rewinding, the toolbar below the item, and the ranges persisting. Every test drops its own
// video.
import { test, expect, waitForSavedBoard } from './fixture.mjs';
import { readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const VIDEO = { name: 'six-seconds.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/six-seconds.mp4', import.meta.url)) };
// A portrait file (720×1280, 25 fps, 2 s): a new video must import at its real aspect.
const PORTRAIT = { name: 'portrait.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/portrait.mp4', import.meta.url)) };
// The six-second H.264 fixture, losslessly remuxed into a Matroska container (`ffmpeg -c copy`): the
// same bytes of picture in the container the registry did not claim. Under 700 KB, because every
// e2e worker copies the whole fixture set.
const MKV = { name: 'six-seconds.mkv', mimeType: 'video/x-matroska', buffer: readFileSync(new URL('../test/fixtures/six-seconds.mkv', import.meta.url)) };
// A thumbnail sheet: 10 columns × 2 rows of 160×90 cells, each a distinct colour, exactly the
// shape the server renders (160 wide, 120 thumbs at most). Seeded beside a video, it lets the
// hover card be tested without a render.
const SHEET = { name: 'six-seconds.mp4-strip.jpg', buffer: readFileSync(new URL('../test/fixtures/sheet-10x2.jpg', import.meta.url)) };
// A portrait video's sheet: 10 × 2 cells of 160×284 — the 720×1280 fixture's own aspect at the
// sheet's width. The card must take THIS aspect, never a landscape cell's.
const SHEET_PORTRAIT = { name: 'portrait.mp4-strip.jpg', buffer: readFileSync(new URL('../test/fixtures/sheet-portrait-10x2.jpg', import.meta.url)) };
const SHEET_PORTRAIT_FIELDS = { strip: 'pins/portrait.mp4-strip.jpg', stripCols: 10, stripRows: 2, stripSecs: 0.5, stripCount: 4, stripW: 160, stripH: 284 };
// The sheet's geometry as the server writes it for a 6 s file at 0.5 s per thumb.
const SHEET_FIELDS = { strip: 'pins/six-seconds.mp4-strip.jpg', stripCols: 10, stripRows: 2, stripSecs: 0.5, stripCount: 12, stripW: 160, stripH: 90 };
const CHECKER = { name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) };

const model = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video');
  return it ? { ranges: it.ranges, id: it.id, w: it.w, h: it.h, strip: it.strip ?? null, stripCols: it.stripCols, stripRows: it.stripRows, stripSecs: it.stripSecs, stripCount: it.stripCount, stripW: it.stripW, stripH: it.stripH } : null;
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
  // The worker's project is shared by every test it runs, so a subtitle sidecar a sibling
  // spec wrote beside this file name (video-subs.spec drops and seeds them) is still on disk.
  // This suite is about a video with no captions, so clear them first, or the toolbar's CC
  // button would appear depending on which spec ran before it on this worker.
  clearSidecars(pinboard, VIDEO.name);
  await pinboard.openPage();
  await dropFiles(page, [VIDEO], { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  const id = (await model(page)).id;
  await interactItem(page, id);
  return id;
}

// Remove any subtitle sidecar the shared project dir holds for a video name, so a suite
// that expects "no captions" is not at the mercy of what an earlier spec on this worker wrote.
function clearSidecars(pinboard, videoName) {
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  for (const ext of ['srt', 'vtt']) rmSync(join(pinboard.root, 'pins', `${videoName}.${ext}`), { force: true });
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
const card = (page) => page.locator('.item-video-card');
// Drop a video, then adopt a seeded sheet onto it exactly as the view does at mount when the
// server answers done — the model written, a change emitted, no history entry. The sheet file
// is placed in pins/ first so the card's background can load it.
async function dropVideoWithSheet(page, pinboard) {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, SHEET_FIELDS.strip), SHEET.buffer);
  await dropInteractedVideo(page, pinboard);
  await page.evaluate((fields) => {
    const app = document.getElementById('app').__pinboard;
    const it = app.store.tab.items.find((i) => i.type === 'video');
    Object.assign(it, fields);
    app.host.emit('change');
  }, SHEET_FIELDS);
  await page.waitForFunction(() => document.querySelector('.item-video-card')?.style.backgroundImage.includes('-strip.jpg'));
}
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
// Open a range at one fraction and close it at another, by scrubbing and pressing the keys:
// Home opens a start-only range at the playhead, End closes the newest open one there. The
// move to the END fraction is a seek rather than a click: pressing Home at the start fraction
// puts the range's start handle exactly under the cursor, and a click there would grab the
// handle instead of scrubbing the playhead.
async function setRange(page, fromFrac, toFrac) {
  await scrubTo(page, fromFrac);
  await page.keyboard.press('Home');
  const d = (await videoEl(page)).d;
  await seek(page, toFrac * d);
  await page.keyboard.press('End');
}

// A video ALREADY on the board with one closed range 2..4, so a test can read where it opened
// without touching it: a seeded board puts the file in pins/ itself (a drop would have copied
// it there). `item` is the item's own fields, spread last so a test can replace `ranges`; the
// id is 'v1'. Resolves once the metadata is in.
async function seedMarked(page, pinboard, item = {}) {
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0, ranges: [{ start: 2, end: 4 }], ...item }] }]);
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', VIDEO.name), VIDEO.buffer);
  await pinboard.openPage();
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
}
// Wait until the element reports ended (the file's end reached while playing on).
const waitEnded = (page) => page.waitForFunction(() => document.querySelector('video').ended, null, { timeout: 8000 });

// Seek the video to t seconds and wait until the seek lands.
async function seek(page, t) {
  await page.evaluate((t) => { document.querySelector('video').currentTime = t; }, t);
  await page.waitForFunction((t) => Math.abs(document.querySelector('video').currentTime - t) < 0.1, t);
}

test('a dropped video mounts a video element with metadata loaded and marks unset', async ({ page, pinboard }) => {
  // Given an empty board
  // When a 6-second mp4 is dropped
  await dropVideo(page, pinboard);
  // Then there is a video element with metadata, paused, no native controls, no ranges
  const v = await videoEl(page);
  expect(v.ready).toBeGreaterThanOrEqual(1);
  expect(v.paused).toBe(true);
  expect(v.controls).toBe(false);
  expect((await model(page)).ranges).toEqual([]);
});

test('scrubbing the playhead does not touch the marks', async ({ page, pinboard }) => {
  // Given a selected video
  await dropVideo(page, pinboard);
  // When the playhead is moved to 2s
  await seek(page, 2);
  // Then there are still no ranges
  expect((await model(page)).ranges).toEqual([]);
});

// The mark keys' model effect (start/end set, cleared, the scope gate with nothing selected)
// is unit-tested in src/items/video/video.test.mjs and src/core/keymap.test.mjs. This is the one
// e2e proof that the key reaches the verb: the screen says so.
test('Home on an interacted video opens a range at the playhead and says so', async ({ page, pinboard }) => {
  // Given an interacted video with the playhead at 2s
  await dropInteractedVideo(page, pinboard);
  await seek(page, 2);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then a toast names the range opened at the playhead, and the model holds it, open
  expect(await toast(page, /^range opened:/)).toBe('range opened: 2.00s');
  expect((await model(page)).ranges).toEqual([{ start: 2, end: null }]);
});

test('Home on a merely selected video does nothing — no mark, no toast', async ({ page, pinboard }) => {
  // Given a selected (not interacted) video with the playhead at 2s
  await dropVideo(page, pinboard);
  await seek(page, 2);
  const { selectItem } = await import('./fixture.mjs');
  await selectItem(page, (await model(page)).id);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then no range was opened and nothing was said
  expect((await model(page)).ranges).toEqual([]);
  const said = await page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).filter((t) => /range/.test(t)));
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
  // which a headless media thread under contention does not reliably provide. The clock is
  // let run a moment first, so the app has seen a play from 2; and the seek lands OUTSIDE the
  // mark's 20ms stop window (3.9, not 3.99), because a play that lands inside the window is
  // a play FROM the mark, which plays on.
  const during = await videoEl(page);
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.currentTime > 2.15; }, null, { timeout: 6000 });
  await page.evaluate(() => { document.querySelector('video').currentTime = 3.9; });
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
  // When the playhead reaches the end mark — a seek to just before the window, as above
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.currentTime > 0.15; }, null, { timeout: 6000 });
  await page.evaluate(() => { document.querySelector('video').currentTime = 3.9; });
  await waitPaused(page);
  // Then it paused AT the end mark — the end mark stops every playhead that reaches it from before
  const after = await videoEl(page);
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - 4)).toBeLessThan(0.1);
});

test('playing with no end mark does not stop early', async ({ page, pinboard }) => {
  // Given a selected video with one OPEN range at 1 and the playhead there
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

// ---------- the end mark is where playback stops, never a cage ----------

test('a play from the end mark — where a stop left it — plays on past the mark to the file end', async ({ page, pinboard }) => {
  // Given an interacted video with marks 2..4, stopped AT the end mark
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  await seek(page, 2);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('video').paused, null, { timeout: 6000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.currentTime > 2.15; }, null, { timeout: 6000 });
  await page.evaluate(() => { document.querySelector('video').currentTime = 3.9; });
  await waitPaused(page);
  const stopped = (await videoEl(page)).t;
  expect(Math.abs(stopped - 4)).toBeLessThan(0.1);
  // When play is pressed again from where it stopped
  await toolbar(page).locator('.video-tb-play').click();
  // Then it plays past the end mark and on to the file's end, which it reports
  await page.waitForFunction((t) => { const v = document.querySelector('video'); return v.currentTime > t + 0.3 && !v.paused; }, stopped, { timeout: 6000 });
  await waitEnded(page);
  expect((await videoEl(page)).paused).toBe(true);
});

test('a play from past the end mark plays on to the file end', async ({ page, pinboard }) => {
  // Given an interacted video with marks 2..4, the playhead parked at 5, past the mark
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  await seek(page, 5);
  // When the play button is pressed
  await toolbar(page).locator('.video-tb-play').click();
  // Then it plays, and the end mark never stops it: the file runs to its end
  await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.paused && v.currentTime >= 5; }, null, { timeout: 6000 });
  await waitEnded(page);
  expect((await videoEl(page)).paused).toBe(true);
});

test('a Back while playing from past the end mark stops at the end mark again', async ({ page, pinboard }) => {
  // Given an interacted video with marks 2..4, PLAYING from 5, past the mark
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  await seek(page, 5);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.paused && v.currentTime >= 5; }, null, { timeout: 6000 });
  // When the Back button sends it back to the start mark
  await toolbar(page).locator('.video-tb-back').click();
  // Then it keeps playing from the start mark, and stops at the end mark as any play from before it
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.paused && Math.abs(v.currentTime - 4) < 0.1; }, null, { timeout: 8000 });
  const after = await videoEl(page);
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - 4)).toBeLessThan(0.1);
});

// ---------- the playhead a player opens at ----------

test('a video with a range opens at the first range\'s start', async ({ page, pinboard }) => {
  // Given a board holding a video with one range 2..4
  // When the page loads
  await seedMarked(page, pinboard);
  // Then the playhead is at the start mark, paused
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 2) < 0.05, null, { timeout: 4000 });
  const v = await videoEl(page);
  expect(v.paused).toBe(true);
});

test('a video with several ranges opens at the FIRST range\'s start', async ({ page, pinboard }) => {
  // Given a board holding a video whose ranges are stored 4..5 then 1..2
  // When the page loads
  await seedMarked(page, pinboard, { ranges: [{ start: 4, end: 5 }, { start: 1, end: 2 }] });
  // Then the playhead is at 4 — the first range's start, not the earliest one
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 4) < 0.05, null, { timeout: 4000 });
  const v = await videoEl(page);
  expect(v.paused).toBe(true);
});

test('a video with no ranges opens at the top of the file', async ({ page, pinboard }) => {
  // Given a board holding a video with no ranges
  // When the page loads
  await seedMarked(page, pinboard, { ranges: [] });
  // Then the playhead is at the top, not anywhere else
  const v = await videoEl(page);
  expect(v.t).toBeLessThan(0.05);
});

test('opening at the range start pushes no history entry and changes no range', async ({ page, pinboard }) => {
  // Given a board holding a video with one range 2..4, loaded
  await seedMarked(page, pinboard);
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 2) < 0.05, null, { timeout: 4000 });
  // When the history and the marks are read
  // Then there is nothing to undo, and the ranges are as seeded
  expect(await historyLen(page)).toBe(0);
  expect((await model(page)).ranges).toEqual([{ start: 2, end: 4 }]);
});

test('a tab switch and back leaves the playhead where it was, not at the range start', async ({ page, pinboard }) => {
  // Given a board holding a video with one range 2..4 on the first tab and a second tab, the
  // playhead scrubbed to 5 while the first tab is shown
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0, ranges: [{ start: 2, end: 4 }] }] }, { name: 'T2' }]);
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', VIDEO.name), VIDEO.buffer);
  await pinboard.openPage();
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  await seek(page, 5);
  // When the second tab is chosen and the first returned to
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.querySelectorAll('#rail .tab').length === 2 && !document.querySelector('video'));
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  // Then the playhead is still at 5 — where it was left, not re-seeked to the range start
  const v = await videoEl(page);
  expect(Math.abs(v.t - 5)).toBeLessThan(0.1);
});

// ---------- the playhead a tab switch retains ----------
// A board holding one video with NO ranges on the first tab and a second, empty tab: the
// clip's position is then the presenter's alone, with no mark it could fall back to. The
// video file is written into pins/ by hand (a seeded board does not import it). Resolves once
// the metadata is in.
async function seedPlain(page, pinboard, items) {
  pinboard.seedBoard([{ name: 'T', items }, { name: 'T2' }]);
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', VIDEO.name), VIDEO.buffer);
  await pinboard.openPage();
  await page.waitForFunction((n) => document.querySelectorAll('video').length === n && [...document.querySelectorAll('video')].every((v) => v.readyState >= 1), items.length, { timeout: 8000 });
}
// The video element inside the item with this id, as its position and play state.
const videoIn = (page, id) => page.evaluate((id) => { const v = document.querySelector(`.item[data-id="${id}"] video`); return v ? { t: v.currentTime, paused: v.paused, ready: v.readyState, seeking: v.seeking } : null; }, id);
// Wait until every video on the tab has its metadata, is no longer seeking, and its picture
// is decoded there (readyState 4): the position is where it will stay, not a seek in flight.
const allSettled = (page) => page.waitForFunction(() => { const vs = [...document.querySelectorAll('video')]; return vs.length > 0 && vs.every((v) => v.readyState >= 1 && !v.seeking); }, null, { timeout: 8000 });
// Leave the first tab for the second and come straight back: the round trip every test here
// makes, with nothing between the two switches but the rail's rebuild.
async function flipAwayAndBack(page) {
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.querySelectorAll('video').length === 0);
  await page.keyboard.press('PageUp');
  await allSettled(page);
}
// Seek one video to t seconds through the element and wait until the seek has landed.
async function parkVideo(page, id, t) {
  await page.evaluate(([id, t]) => { document.querySelector(`.item[data-id="${id}"] video`).currentTime = t; }, [id, t]);
  await page.waitForFunction(([id, t]) => { const v = document.querySelector(`.item[data-id="${id}"] video`); return v && !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - t) < 0.05; }, [id, t], { timeout: 8000 });
}

test('a video that was PLAYING when the tab was left reopens where it got to, paused', async ({ page, pinboard }) => {
  // Given a board holding one video on the first tab and a second tab, the video playing
  await seedPlain(page, pinboard, [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0 }]);
  await parkVideo(page, 'v1', 2);
  await page.evaluate(() => document.querySelector('video').play());
  await page.waitForFunction(() => document.querySelector('video').currentTime >= 2.5, null, { timeout: 6000 });
  const before = await videoIn(page, 'v1');
  // When the second tab is chosen and the first returned to
  await flipAwayAndBack(page);
  // Then the video is where it had got to when the tab was left, and paused
  const after = await videoIn(page, 'v1');
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - before.t)).toBeLessThan(0.1);
});

test('a video that was PAUSED when the tab was left reopens exactly there', async ({ page, pinboard }) => {
  // Given a board holding one video on the first tab and a second tab, the video paused at 4s
  await seedPlain(page, pinboard, [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0 }]);
  await parkVideo(page, 'v1', 4);
  // When the second tab is chosen and the first returned to
  await flipAwayAndBack(page);
  // Then the video is still at 4, paused
  const after = await videoIn(page, 'v1');
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - 4)).toBeLessThan(0.05);
});

test('two videos on one tab each reopen at their own position', async ({ page, pinboard }) => {
  // Given two videos showing the same file on the first tab, one parked at 1s and one at 5s
  await seedPlain(page, pinboard, [
    { id: 'va', type: 'video', src: `pins/${VIDEO.name}`, x: 100, y: 100, w: 640, h: 360, rotation: 0 },
    { id: 'vb', type: 'video', src: `pins/${VIDEO.name}`, x: 100, y: 500, w: 640, h: 360, rotation: 0 },
  ]);
  await parkVideo(page, 'va', 1);
  await parkVideo(page, 'vb', 5);
  // When the second tab is chosen and the first returned to
  await flipAwayAndBack(page);
  // Then each video is at its own position, neither at the other's
  const a = await videoIn(page, 'va'), b = await videoIn(page, 'vb');
  expect(Math.abs(a.t - 1)).toBeLessThan(0.05);
  expect(Math.abs(b.t - 5)).toBeLessThan(0.05);
});

test('a round trip taken twice in quick succession still reopens where the video was left', async ({ page, pinboard }) => {
  // Given a board holding one video on the first tab and a second tab, the video paused at 3s
  await seedPlain(page, pinboard, [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0 }]);
  await parkVideo(page, 'v1', 3);
  // When the tab is left and returned to, then left and returned to again at once
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.querySelectorAll('video').length === 0);
  await page.keyboard.press('PageUp');
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.querySelectorAll('video').length === 0);
  await page.keyboard.press('PageUp');
  await allSettled(page);
  // Then the video is still at 3
  const after = await videoIn(page, 'v1');
  expect(Math.abs(after.t - 3)).toBeLessThan(0.05);
});

test('a video that loses its resource after the open seek is put back where it was left', async ({ page, pinboard }) => {
  // Given a board holding one video on the first tab and a second tab, and a script standing
  // in for a load step nobody controls: once the video has reopened, it re-sets the element's
  // source a tick after the element first becomes playable, which reloads it at 0
  await seedPlain(page, pinboard, [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0 }]);
  await parkVideo(page, 'v1', 4);
  await page.evaluate(() => {
    const first = document.querySelector('video');
    window.__reloaded = false;
    document.addEventListener('canplay', (e) => {
      if (e.target.tagName !== 'VIDEO' || e.target === first || e.target.dataset.fired) return; // once, on the reopened video
      e.target.dataset.fired = '1';
      setTimeout(() => { e.target.src = e.target.currentSrc; window.__reloaded = true; }, 0);
    }, true);
  });
  // When the second tab is chosen and the first returned to
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => document.querySelectorAll('video').length === 0);
  await page.keyboard.press('PageUp');
  await allSettled(page);
  await page.waitForFunction(() => window.__reloaded === true, null, { timeout: 8000 });
  // Then the video is back at 4 — the view opened it again where the presenter left it
  await page.waitForFunction(() => { const v = document.querySelector('.item[data-id="v1"] video'); return v && !v.seeking && v.readyState >= 1 && Math.abs(v.currentTime - 4) < 0.05; }, null, { timeout: 8000 });
  const after = await videoIn(page, 'v1');
  expect(after.paused).toBe(true);
  expect(Math.abs(after.t - 4)).toBeLessThan(0.05);
});

test('opening a range never moves the playhead', async ({ page, pinboard }) => {
  // Given an interacted video with the playhead at 3
  await dropInteractedVideo(page, pinboard);
  await seek(page, 3);
  // When a range is opened at 4 by a seek-and-key, leaving the playhead before it
  await seek(page, 4);
  await page.keyboard.press('Home');
  await seek(page, 3);
  // Then the playhead is where it was put and the range starts where the key set it
  expect(Math.abs((await videoEl(page)).t - 3)).toBeLessThan(0.1);
  expect((await model(page)).ranges).toEqual([{ start: 4, end: null }]);
});

test('dragging a mark never moves the playhead', async ({ page, pinboard }) => {
  // Given an interacted video with marks 2..4, the playhead parked at 5
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.33, 0.66);
  await seek(page, 5);
  // When the start handle is dragged to 1 second
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-start').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * (1 / 6), b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await model(page)).ranges[0]?.start, { timeout: 4000 }).toBeLessThan(1.2);
  // Then the playhead is still at 5
  expect(Math.abs((await videoEl(page)).t - 5)).toBeLessThan(0.1);
});

test('an undo of a range change never moves the playhead', async ({ page, pinboard }) => {
  // Given an interacted video, the playhead at 3, a range just opened at 3 and the playhead
  // then moved to 5
  await dropInteractedVideo(page, pinboard);
  await seek(page, 3);
  await page.keyboard.press('Home');
  await seek(page, 5);
  // When the range is undone (leave INTERACT first: an interacted item owns the keyboard)
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await model(page)).ranges, { timeout: 4000 }).toEqual([]);
  // Then the playhead is still at 5
  expect(Math.abs((await videoEl(page)).t - 5)).toBeLessThan(0.1);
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

test('video ranges persist across a reload', async ({ page, pinboard }) => {
  // Given an interacted video with one range 2..4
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
  // Then board.json and the reloaded model both hold the range
  expect(saved.tabs[0].items[0]).toMatchObject({ type: 'video', ranges: [{ start: 2, end: 4 }] });
  expect((await model(page)).ranges).toEqual([{ start: 2, end: 4 }]);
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
  // Then the playhead moved and the ranges are exactly what they were
  const v = await videoEl(page);
  expect(v.t / 6).toBeGreaterThan(0.55);
  expect((await model(page)).ranges).toEqual(before.ranges);
});

// ---------- the range handles: the marks ARE the handles ----------

test('a video with no ranges shows no handle at all', async ({ page, pinboard }) => {
  // Given an interacted video with no ranges
  await dropInteractedVideo(page, pinboard);
  // When the strip's DOM is read
  // Then there is neither a start handle nor an end one
  await expect(page.locator('.item-video-handle-start')).toHaveCount(0);
  await expect(page.locator('.item-video-handle-end')).toHaveCount(0);
});

test('an open range shows a start handle and no end handle', async ({ page, pinboard }) => {
  // Given an interacted video with one open range at a third of the file
  await dropInteractedVideo(page, pinboard);
  await scrubTo(page, 0.33);
  await page.keyboard.press('Home');
  // When the strip's DOM is read
  // Then the start handle is on the strip and there is no end handle
  await expect(page.locator('.item-video-handle-start')).toHaveCount(1);
  await expect(page.locator('.item-video-handle-end')).toHaveCount(0);
});

test('closing the range shows the end handle', async ({ page, pinboard }) => {
  // Given an interacted video with one open range at a third of the file
  await dropInteractedVideo(page, pinboard);
  await scrubTo(page, 0.33);
  await page.keyboard.press('Home');
  // When the range is closed from the playhead at half the file
  await scrubTo(page, 0.5);
  await page.keyboard.press('End');
  // Then the end handle appears on the strip
  await expect(page.locator('.item-video-handle-end')).toHaveCount(1);
});

test('a range grip is a full-height line under the resize cursor', async ({ page, pinboard }) => {
  // Given an interacted video with a range at a quarter..half
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.25, 0.5);
  // When the start grip's hit box and its cursor are read
  const grip = await page.evaluate(() => {
    const h = document.querySelector('.item-video-handle-start');
    const cs = getComputedStyle(h);
    const line = getComputedStyle(h, '::before');
    const hb = h.getBoundingClientRect();
    return {
      cursor: cs.cursor, lineW: parseFloat(line.width), lineTop: line.top, lineBottom: line.bottom,
      hitH: hb.height, hitW: hb.width,
    };
  });
  // Then it is a 4px line the full height of the 56px band, in a 12px-wide hit box under the resize cursor
  expect(grip.cursor).toBe('ew-resize');
  expect(grip.lineW).toBe(4);
  expect(grip.lineTop).toBe('0px');
  expect(grip.lineBottom).toBe('0px');
  expect(grip.hitH).toBe(56);
  expect(grip.hitW).toBe(12);
});

test('a range grip brightens under the pointer', async ({ page, pinboard }) => {
  // Given an interacted video with a range at a quarter..half, the pointer parked away from its grips
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.25, 0.5);
  const read = () => page.evaluate(() => getComputedStyle(document.querySelector('.item-video-handle-start')).filter);
  await page.mouse.move(5, 5);
  await expect.poll(read).toBe('none');
  // When the pointer is moved onto the start grip
  const h = await page.locator('.item-video-handle-start').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  // Then the grip's filter becomes a brightening — it brightens on hover
  await expect.poll(read).toMatch(/^brightness\((1\.\d+)\)$/);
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
  await expect.poll(async () => (await model(page)).ranges[0].end, { timeout: 4000 }).toBeGreaterThan(4.2);
  const after = await model(page);
  expect(after.ranges[0].start).toBe(before.ranges[0].start);
  expect(after.ranges[0].end).toBeLessThan(4.8);
  // And one undo restores the mark the drag replaced — the drag is ONE history entry.
  // (Leave INTERACT first: an interacted item owns the keyboard, so the app's undo binding
  // never sees a key until the item releases it — the same arrangement audio's drag test uses.)
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await model(page)).ranges[0].end, { timeout: 4000 }).toBeCloseTo(before.ranges[0].end, 1);
});

test('dragging the start handle moves the range start and it persists across a reload', async ({ page, pinboard }) => {
  // Given an interacted video with one open range at the top of the file, and the saved board as it is now
  const id = await dropInteractedVideo(page, pinboard);
  await page.keyboard.press('Home');
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  // When the start handle is dragged to a third of the file
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-start').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.33, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await model(page)).ranges[0]?.start, { timeout: 4000 }).toBeGreaterThan(1.8);
  // Then it is on disk, and back after a reload
  await waitForSavedBoard(pinboard, beforeSave);
  expect(pinboard.savedBoard().tabs[0].items.find((i) => i.id === id).ranges[0].start).toBeGreaterThan(1.8);
  await page.reload();
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  expect((await model(page)).ranges[0].start).toBeGreaterThan(1.8);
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
  // Then the range is OPEN again — the end collapsed onto the start, which is "no end" — never before it
  await expect.poll(async () => (await model(page)).ranges[0].end, { timeout: 4000 }).toBeNull();
  expect((await model(page)).ranges[0].start).toBe(before.ranges[0].start);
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
  await expect.poll(async () => (await model(page)).ranges[0].end, { timeout: 4000 }).toBeGreaterThan(4.2);
  // Leave INTERACT so the app's undo binding receives the key (the item owns it while interacted).
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  // Then the ranges are exactly what they were before the drag — no partial steps in between
  await expect.poll(async () => JSON.stringify((await model(page)).ranges), { timeout: 4000 }).toBe(JSON.stringify(before.ranges));
});

// ---------- the toolbar below the item ----------

test("an interacted video floats a toolbar below the item with audio's controls", async ({ page, pinboard }) => {
  // Given an interacted video
  const id = await dropInteractedVideo(page, pinboard);
  // When the toolbar's DOM is read
  // Then it is below the item's bottom edge, with the seven buttons and their titles. (The
  // captions button is in the DOM and hidden when the video has no sidecar, so the count is
  // of the controls a user can press, not of every button element. The close and remove
  // buttons are in the DOM and DISABLED on a video with no ranges, so they are not counted
  // among the enabled ones.)
  const item = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  const bar = await toolbar(page).boundingBox();
  expect(bar.y).toBeGreaterThanOrEqual(item.y + item.height - 1);
  // The speaker is spelled with its text-presentation selector (\u{FE0E}), exactly as the
  // toolbar writes it, so the glyph never drifts between the spec and the code on an
  // invisible codepoint.
  await expect(toolbar(page).locator('button:visible:not(.disabled)')).toHaveText(['▶', '⏮', '⏭', '⟨[', '\u{1F50A}\u{FE0E}']);
  await expect(toolbar(page).locator('[title="Play"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Back to the previous range start"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Forward to the next range start"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Open a range at the playhead (Home)"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Close the newest open range at the playhead (End)"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Remove the range at the playhead (Shift+End)"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Mute (M)"]')).toHaveCount(1);
  await expect(toolbar(page).locator('[title="Jump to the start mark"]')).toHaveCount(0);
  // And there is no frame-step control — `,` and `.` are keys only
  await expect(toolbar(page).locator('button:visible')).toHaveCount(7);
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

test('the Back button moves the playhead to the previous range start and never changes play state', async ({ page, pinboard }) => {
  // Given an interacted video with a range starting at 3, paused, the playhead at 5
  await dropInteractedVideo(page, pinboard);
  await seek(page, 3);
  await page.keyboard.press('Home');
  await seek(page, 5);
  // When the Back button is pressed
  await toolbar(page).locator('.video-tb-back').click();
  // Then the playhead is at the range start and the video is still paused
  await page.waitForFunction(() => Math.abs(document.querySelector('video').currentTime - 3) < 0.1, null, { timeout: 4000 });
  expect((await videoEl(page)).paused).toBe(true);
});

test('the Back button while playing keeps playing from the range start', async ({ page, pinboard }) => {
  // Given an interacted video with an open range at 3, playing from 4
  await dropInteractedVideo(page, pinboard);
  await seek(page, 3);
  await page.keyboard.press('Home');
  await seek(page, 4);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('video').paused, null, { timeout: 6000 });
  // When the Back button is pressed
  await toolbar(page).locator('.video-tb-back').click();
  // Then it is still playing, from the range start
  await expect.poll(async () => (await videoEl(page)).t, { timeout: 4000 }).toBeGreaterThanOrEqual(2.9);
  expect((await videoEl(page)).paused).toBe(false);
  await page.evaluate(() => document.querySelector('video').pause());
});

// ---------- several ranges: Back and Forward walk the starts ----------

// An interacted video with three CLOSED ranges starting at 1, 3 and 5 (each half a second
// long), seeded rather than keyed so the playhead is free to be parked anywhere.
async function dropInteractedWithThree(page, pinboard) {
  const id = await dropInteractedVideo(page, pinboard);
  await page.evaluate((id) => {
    const view = document.getElementById('app').__pinboard.board.views.get(id);
    view.setRanges([{ start: 1, end: 1.5 }, { start: 3, end: 3.5 }, { start: 5, end: 5.5 }], 'test ranges');
  }, id);
  await expect.poll(async () => (await model(page)).ranges.length, { timeout: 4000 }).toBe(3);
  return id;
}
// Wait until the playhead is within 50ms of t.
const waitAt = (page, t) => page.waitForFunction((t) => Math.abs(document.querySelector('video').currentTime - t) < 0.05, t, { timeout: 4000 });

test('Back walks to the nearest start strictly before the playhead, then to 0', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, the playhead parked at 4.2
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 4.2);
  // When Back is pressed three times
  await toolbar(page).locator('.video-tb-back').click();
  await waitAt(page, 3);
  await toolbar(page).locator('.video-tb-back').click();
  await waitAt(page, 1);
  await toolbar(page).locator('.video-tb-back').click();
  // Then it walked 3, 1, and then to 0 — the start of the item, past the first range
  await waitAt(page, 0);
  expect((await videoEl(page)).paused).toBe(true);
});

test('Forward walks to the nearest start strictly after the playhead, then to the file end', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, the playhead parked at 1.8
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 1.8);
  // When Forward is pressed three times
  await toolbar(page).locator('.video-tb-forward').click();
  await waitAt(page, 3);
  await toolbar(page).locator('.video-tb-forward').click();
  await waitAt(page, 5);
  await toolbar(page).locator('.video-tb-forward').click();
  // Then it walked 3, 5, and then to the FILE's end — no range start lies past 5
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.currentTime > v.duration - 0.1; }, null, { timeout: 4000 });
  expect((await videoEl(page)).paused).toBe(true);
});

test('Back from ON a start goes to the previous start, never the same one', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, the playhead ON 3
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 3);
  // When Back is pressed
  await toolbar(page).locator('.video-tb-back').click();
  // Then it lands on 1, not on 3 again
  await waitAt(page, 1);
  expect(Math.abs((await videoEl(page)).t - 1)).toBeLessThan(0.05);
});

test('Forward from ON a start goes to the next start, never the same one', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, the playhead ON 3
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 3);
  // When Forward is pressed
  await toolbar(page).locator('.video-tb-forward').click();
  // Then it lands on 5, not on 3 again
  await waitAt(page, 5);
  expect(Math.abs((await videoEl(page)).t - 5)).toBeLessThan(0.05);
});

test('Forward and Back are seeks only: they never start playback', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, paused, the playhead at 4
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 4);
  // When Forward, then Back, then Forward again are pressed
  await toolbar(page).locator('.video-tb-forward').click();
  await toolbar(page).locator('.video-tb-back').click();
  await toolbar(page).locator('.video-tb-forward').click();
  // Then the video is still paused throughout
  expect((await videoEl(page)).paused).toBe(true);
});

test('Home beside existing ranges adds one and changes none of them', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, the playhead at 4
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 4);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then a fourth range is open at 4, and the three are exactly as they were
  expect((await model(page)).ranges).toEqual([{ start: 1, end: 1.5 }, { start: 3, end: 3.5 }, { start: 5, end: 5.5 }, { start: 4, end: null }]);
});

test('End closes the newest open range and leaves the others alone', async ({ page, pinboard }) => {
  // Given three closed ranges and a fourth, open at 4, the playhead moved on to 4.6
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 4);
  await page.keyboard.press('Home');
  await seek(page, 4.6);
  // When End is pressed
  await page.keyboard.press('End');
  // Then the open one is closed at 4.6 — overlapping the range that starts at 5 — and the rest are untouched
  expect((await model(page)).ranges).toEqual([{ start: 1, end: 1.5 }, { start: 3, end: 3.5 }, { start: 5, end: 5.5 }, { start: 4, end: 4.6 }]);
});

test('End with no open range changes nothing and says nothing', async ({ page, pinboard }) => {
  // Given three closed ranges, the playhead at 2
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 2);
  // When End is pressed
  await page.keyboard.press('End');
  // Then the ranges are as they were and nothing was said
  expect((await model(page)).ranges).toEqual([{ start: 1, end: 1.5 }, { start: 3, end: 3.5 }, { start: 5, end: 5.5 }]);
  const said = await page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).filter((t) => /end mark/.test(t)));
  expect(said).toEqual([]);
});

test('Shift+End removes only the range at the playhead', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, the playhead inside the middle one at 3.2
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 3.2);
  // When Shift+End is pressed
  await page.keyboard.press('Shift+End');
  // Then only the middle range is gone
  expect((await model(page)).ranges).toEqual([{ start: 1, end: 1.5 }, { start: 5, end: 5.5 }]);
});

test('the remove button removes only the range at the playhead', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, the playhead inside the last one at 5.2
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 5.2);
  // When the remove button is clicked
  await toolbar(page).locator('.video-tb-clear').click();
  // Then only the last range is gone
  expect((await model(page)).ranges).toEqual([{ start: 1, end: 1.5 }, { start: 3, end: 3.5 }]);
});

test('Shift+Home removes every range', async ({ page, pinboard }) => {
  // Given three ranges
  await dropInteractedWithThree(page, pinboard);
  // When Shift+Home is pressed
  await page.keyboard.press('Shift+Home');
  // Then there are none
  expect((await model(page)).ranges).toEqual([]);
  await expect(page.locator('.item-video-range')).toHaveCount(0);
});

test('every grip sits exactly on its mark, as a percentage of the TRACK', async ({ page, pinboard }) => {
  // Given three ranges 1..1.5, 3..3.5 and 5..5.5 on a six-second file
  await dropInteractedWithThree(page, pinboard);
  // When each grip's centre is read beside the x its mark should be at
  const g = await page.evaluate(() => {
    const t = document.querySelector('.item-video-track').getBoundingClientRect();
    const cx = (el) => { const b = el.getBoundingClientRect(); return b.x + b.width / 2; };
    const pairs = [];
    for (const h of document.querySelectorAll('.item-video-handle-start, .item-video-handle-end')) {
      const which = h.classList.contains('item-video-handle-start') ? 'start' : 'end';
      const sec = [1, 3, 5][Number(h.dataset.index)] + (which === 'end' ? 0.5 : 0);
      pairs.push({ label: `range ${h.dataset.index} ${which}`, grip: cx(h), mark: t.x + t.width * (sec / 6) });
    }
    return pairs;
  });
  // Then every grip is within a pixel of its mark — a grip positioned by a percentage of its
  // own range block sat at so-many-percent OF THE RANGE, far from the mark it named
  for (const p of g) expect(Math.abs(p.grip - p.mark), p.label).toBeLessThan(1);
});

test('grabbing a grip off-centre and moving it drags the mark by the pointer\'s travel', async ({ page, pinboard }) => {
  // Given three ranges, and the pointer pressing the first range's end grip 4px right of its centre
  await dropInteractedWithThree(page, pinboard);
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-end[data-index="0"]').boundingBox();
  const y = h.y + h.height / 2;
  await page.mouse.move(h.x + h.width / 2 + 4, y);
  await page.mouse.down();
  // When the pointer moves 20px right — a fifth of a second on a 640px strip, well short of the next range
  await page.mouse.move(h.x + h.width / 2 + 4 + 20, y, { steps: 3 });
  await page.mouse.up();
  // Then the end mark moved by the pointer's travel (20px in seconds) and no more: had the mark
  // snapped to the pointer's absolute position it would have jumped by the press's offset too
  const travel = 20 / b.width * 6;
  const end = (await model(page)).ranges[0].end;
  expect(end).toBeCloseTo(1.5 + travel, 1);
});

test('dragging the SECOND range\'s end handle moves that range only', async ({ page, pinboard }) => {
  // Given three ranges
  await dropInteractedWithThree(page, pinboard);
  // When the second range's end handle is dragged right, to about 4 seconds
  const b = await strip(page).boundingBox();
  const h = await page.locator('.item-video-handle-end[data-index="1"]').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * (4 / 6), b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  // Then the second range's end is near 4, and the other two are exactly as they were
  await expect.poll(async () => (await model(page)).ranges[1].end, { timeout: 4000 }).toBeGreaterThan(3.7);
  const ranges = (await model(page)).ranges;
  expect(ranges[0]).toEqual({ start: 1, end: 1.5 });
  expect(ranges[2]).toEqual({ start: 5, end: 5.5 });
  // And one undo restores the whole drag
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await model(page)).ranges[1].end, { timeout: 4000 }).toBeCloseTo(3.5, 1);
});

test('play from before two ranges stops at the FIRST end mark it reaches', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, playing from 0.5 — before all of them
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 0.5);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('video').paused, null, { timeout: 6000 });
  // When the playhead is moved to just before the first range's end — the same event to the
  // app as playing up to it, and no wall time spent
  await page.evaluate(() => { document.querySelector('video').currentTime = 1.4; });
  await waitPaused(page);
  // Then it stopped at 1.5, the first end mark — not at the later ones
  const after = await videoEl(page);
  expect(Math.abs(after.t - 1.5)).toBeLessThan(0.1);
});

test('a play from past the first end mark stops at the NEXT end mark', async ({ page, pinboard }) => {
  // Given three ranges starting at 1, 3 and 5, playing from 2 — past the first end, before the second
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 2);
  await toolbar(page).locator('.video-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('video').paused, null, { timeout: 6000 });
  // When the playhead is moved to just before the second range's end
  await page.evaluate(() => { document.querySelector('video').currentTime = 3.4; });
  await waitPaused(page);
  // Then it stopped at 3.5 — the second end mark, not the first one behind it
  const after = await videoEl(page);
  expect(Math.abs(after.t - 3.5)).toBeLessThan(0.1);
});

test('a play from past the LAST end mark runs to the file end', async ({ page, pinboard }) => {
  // Given three ranges whose last end is 5.5, the playhead parked at 5.7
  await dropInteractedWithThree(page, pinboard);
  await seek(page, 5.7);
  // When the play button is pressed
  await toolbar(page).locator('.video-tb-play').click();
  // Then it plays, and no end mark stops it: the file runs to its end
  await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.paused && v.currentTime >= 5.7; }, null, { timeout: 6000 });
  await waitEnded(page);
  expect((await videoEl(page)).paused).toBe(true);
});

test('a board saved with the old start and end fields loses them on its first save', async ({ page, pinboard }) => {
  // Given a board whose video still carries the old single-mark fields, and the file in pins/
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0, start: 2, end: 4 }] }]);
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', VIDEO.name), VIDEO.buffer);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  await pinboard.openPage();
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  // When the first save after load lands (any change will do: open a range and undo it)
  await page.keyboard.press('Home');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await waitForSavedBoard(pinboard, beforeSave);
  // Then the saved item carries no ranges, no start, and no end — the old marks are dropped, not migrated
  const it = pinboard.savedBoard().tabs[0].items[0];
  expect('start' in it).toBe(false);
  expect('end' in it).toBe(false);
  expect('ranges' in it).toBe(false);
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

// ---------- the strip: a tall band, the plain pointer on its track, the resize cursor on its grips ----------

test('the seek strip is a 56-pixel band', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  // When the strip is measured
  const bar = await strip(page).boundingBox();
  // Then it is 56 pixels tall
  expect(bar.height).toBe(56);
});

test('the strip and its track show the plain pointer cursor, and only the grips resize', async ({ page, pinboard }) => {
  // Given an interacted video with one closed range, so both grips exist
  await dropInteractedVideo(page, pinboard);
  await setRange(page, 0.25, 0.5);
  // When the computed cursor is read on each surface
  const cursors = await page.evaluate(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel)).cursor;
    return [cs('.item-video-strip'), cs('.item-video-track'), cs('.item-video-handle-start'), cs('.item-video-handle-end')];
  });
  // Then the band and its track — the scrub surface — show the plain pointer, and the two grips the resize cursor
  expect(cursors[0]).toBe('default');
  expect(cursors[1]).toBe('default');
  expect(cursors[2]).toBe('ew-resize');
  expect(cursors[3]).toBe('ew-resize');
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

// ---------- the hover card: one cell of the thumbnail sheet, nothing before it ----------

test('the hover card shows nothing while the video has no sheet', async ({ page, pinboard }) => {
  // Given a video the server cannot render a sheet for — bytes named .mp4 that ffprobe reads no
  // duration from, so it answers none at once and nothing ever lands — dropped and interacted
  // The harness's dropFiles base64-encodes a Node Buffer (readFileSync), never a Uint8Array.
  const NOT_A_VIDEO = { name: 'blank.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/blank.mp4', import.meta.url)) };
  const { dropFiles, interactItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [NOT_A_VIDEO], { x: 200, y: 150 });
  await page.waitForSelector('.item-video-strip', { state: 'attached' });
  await interactItem(page, (await model(page)).id);
  // When the pointer sweeps across the band
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.1, b.y + b.height / 2);
  await page.mouse.move(b.x + b.width * 0.9, b.y + b.height / 2);
  // Then no card is visible, and nothing stands in its place
  await expect(card(page)).toBeHidden();
  await expect(card(page)).toHaveText('');
});

test('sweeping the band shows the hover card once the sheet has landed', async ({ page, pinboard }) => {
  // Given an interacted video that has adopted a sheet
  await dropVideoWithSheet(page, pinboard);
  // When the pointer moves over the band
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  // Then the card is visible, 160 wide, sitting just above the band inside the item
  await expect(card(page)).toBeVisible();
  const cb = await card(page).boundingBox();
  expect(cb.width).toBe(160);
  // The card sits exactly on top of the band: its bottom edge is the band's top edge, and it
  // never rises past the item — the picture is 360 tall, the band 56, the card 90.
  expect(Math.abs(cb.y + cb.height - b.y)).toBeLessThan(1);
  expect(cb.y).toBeGreaterThanOrEqual(b.y - 56 - 90);
});

test('the card snaps between thumbnails as the pointer crosses their boundaries', async ({ page, pinboard }) => {
  // Given an interacted video with a 12-thumb sheet, half a second per thumb
  await dropVideoWithSheet(page, pinboard);
  const b = await strip(page).boundingBox();
  const posAt = async (frac) => {
    await page.mouse.move(b.x + b.width * frac, b.y + b.height / 2);
    return page.evaluate(() => document.querySelector('.item-video-card').style.backgroundPosition);
  };
  // When the pointer is at the start, then at the end of the file
  const first = await posAt(0.02);
  const last = await posAt(0.98);
  // Then two different cells of the sheet are shown, stepping by whole cells in pixels: the
  // first, and the twelfth — index 11 of a 10-column grid, the second cell of the second row
  expect(first).toBe('0px 0px');
  expect(last).toBe('-160px -90px');
});

test('two positions inside one thumbnail show the same cell', async ({ page, pinboard }) => {
  // Given an interacted video with a 12-thumb sheet over 6 s
  await dropVideoWithSheet(page, pinboard);
  const b = await strip(page).boundingBox();
  const posAt = async (frac) => {
    await page.mouse.move(b.x + b.width * frac, b.y + b.height / 2);
    return page.evaluate(() => document.querySelector('.item-video-card').style.backgroundPosition);
  };
  // When the pointer moves within the first thumb's half second
  const a = await posAt(0.02);
  const c = await posAt(0.06);
  // Then the card shows the same cell both times: it snaps per thumb, not per pixel
  expect(a).toBe(c);
});

test('leaving the band hides the card', async ({ page, pinboard }) => {
  // Given the card showing over the band
  await dropVideoWithSheet(page, pinboard);
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  await expect(card(page)).toBeVisible();
  // When the pointer leaves the band for the picture above it
  await page.mouse.move(b.x + b.width * 0.5, b.y - 40);
  // Then the card is hidden
  await expect(card(page)).toBeHidden();
});

test('the card never shows outside interact, even with a sheet', async ({ page, pinboard }) => {
  // Given a video with a sheet that leaves interact
  await dropVideoWithSheet(page, pinboard);
  const b = await strip(page).boundingBox();
  await page.mouse.click(10, 300);
  // When the pointer sweeps where the band was
  await page.mouse.move(b.x + b.width * 0.3, b.y - 2);
  await page.mouse.move(b.x + b.width * 0.7, b.y - 2);
  // Then no card shows: every surface of the player is live only while interacted
  await expect(card(page)).toBeHidden();
});

test('adopting a sheet is not an undo step', async ({ page, pinboard }) => {
  // Given an interacted video with one real history entry: a start mark set with Home
  await dropInteractedVideo(page, pinboard);
  await page.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 2; });
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video').ranges[0]?.start === 2);
  const before = await page.evaluate(() => document.getElementById('app').__pinboard.store.history.length);
  // When the view adopts a sheet: the model written, a change emitted, as the view does at mount
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, SHEET_FIELDS.strip), SHEET.buffer);
  await page.evaluate((fields) => {
    const app = document.getElementById('app').__pinboard;
    Object.assign(app.store.tab.items.find((i) => i.type === 'video'), fields);
    app.host.emit('change');
  }, SHEET_FIELDS);
  // Then the history is exactly as long as before, and undo reverts the RANGE — the one entry
  // the user made — while the sheet stays on the item
  const after = await page.evaluate(() => document.getElementById('app').__pinboard.store.history.length);
  expect(after).toBe(before);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  const m = await model(page);
  expect(m.ranges).toEqual([]);
  expect(m.strip).toBe(SHEET_FIELDS.strip);
});

test('a board with a seeded sheet loads with the card ready and no poll', async ({ page, pinboard }) => {
  // Given a board whose video already carries its six sheet fields and the sheet in pins/
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins/six-seconds.mp4'), VIDEO.buffer);
  writeFileSync(join(pinboard.root, SHEET_FIELDS.strip), SHEET.buffer);
  const { interactItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'v1', type: 'video', src: 'pins/six-seconds.mp4', x: 200, y: 150, w: 640, h: 360, rotation: 0, ...SHEET_FIELDS }] }]);
  await pinboard.openPage();
  await page.waitForSelector('video');
  await interactItem(page, 'v1');
  // When the pointer moves over the band
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  // Then the card shows, straight from the stored sheet
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveCSS('background-image', /-strip\.jpg/);
});

// ---------- the sheet lands end to end, on a machine that has ffmpeg ----------

// Whether the real tool is on PATH, asked once. Without it the server answers none and no
// sheet can ever render, so the one test that needs a real render is skipped, by name.
const FFMPEG = (() => { try { return execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim(); } catch { return null; } })();

test('a dropped portrait video gets a portrait sheet: the cell is the file\'s own aspect', async ({ page, pinboard }) => {
  test.skip(!FFMPEG, `ffmpeg (${FFMPEG || 'missing'}) is needed to render a real sheet`);
  // Given a real PORTRAIT video dropped — the case a 16:9 cell gets wrong
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const { dropFiles, interactItem } = await import('./fixture.mjs');
  await dropFiles(page, [PORTRAIT], { x: 200, y: 150 });
  await page.waitForSelector('video');
  const id = (await model(page)).id;
  // When the background render has landed and the view has adopted it
  await page.waitForFunction(() => !!document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video')?.strip, null, { timeout: 15000 });
  // Then the item carries the SHEET's cell height — 284 for a 720×1280 file at 160 wide,
  // read from the rendered JPEG, never the probe's 16:9 fallback of 90
  const m = await model(page);
  expect(m.stripCols).toBe(10);
  expect(m.stripH).toBe(284);
  // And the sheet on disk is whole rows of that cell
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const bytes = readFileSync(join(pinboard.root, m.strip));
  let sof = -1;
  for (let i = 2; i < bytes.length && sof < 0;) {
    if (bytes[i] !== 0xFF) break;
    const code = bytes[i + 1], len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (code >= 0xC0 && code <= 0xCF && code !== 0xC4 && code !== 0xC8) sof = i; else i += 2 + len;
  }
  const sheetH = (bytes[sof + 5] << 8) | bytes[sof + 6];
  expect(sheetH).toBe(m.stripRows * 284);
  // And the card shows a portrait cell: the video's own aspect, never a landscape one.
  // The item is arranged to fit the 800px viewport (a 720×1280 import's band would be off
  // screen) — arrangement, not the assertion; the card's shape comes from the sheet.
  await page.evaluate((id) => {
    const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id);
    it.w = 450; it.h = 800; it.y = 0; it.x = 200;
    document.getElementById('app').__pinboard.host.emit('change');
  }, id);
  await interactItem(page, id);
  const box = await strip(page).boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(card(page)).toBeVisible();
  const box2 = await card(page).boundingBox();
  expect(Math.abs(box2.height / box2.width - 1280 / 720)).toBeLessThan(0.02);
});

test('a stale sidecar that contradicts its sheet is re-rendered, not trusted', async ({ page, pinboard }) => {
  test.skip(!FFMPEG, `ffmpeg (${FFMPEG || 'missing'}) is needed to render a real sheet`);
  // Given a portrait video already in pins/ with a REAL portrait sheet beside a sidecar
  // from an earlier render that claims 16:9 cells — the stale cache a board can carry
  const { writeFileSync, mkdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins/portrait.mp4'), PORTRAIT.buffer);
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const { dropFiles } = await import('./fixture.mjs');
  // A first drop renders the real sheet; then the sidecar is replaced with a stale one
  await dropFiles(page, [PORTRAIT], { x: 200, y: 150 });
  await page.waitForFunction(() => !!document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video')?.strip, null, { timeout: 15000 });
  const m = await model(page);
  const sheetBytes = readFileSync(join(pinboard.root, m.strip));
  writeFileSync(join(pinboard.root, 'pins/portrait.mp4-strip.json'), JSON.stringify({ ...m, strip: undefined, cols: 10, rows: m.stripRows, interval: 500, count: m.stripCount, w: 160, h: 90 }));
  // When the same file is dropped again — the de-dupe path, which trusts a sidecar
  await dropFiles(page, [PORTRAIT], { x: 200, y: 600 });
  // Then the stale sidecar is not what the board carries: the server found it contradicted
  // the sheet, answered none, rendered again, and the item's cell height is the sheet's
  await page.waitForFunction(() => {
    const items = document.getElementById('app').__pinboard.store.tab.items.filter((i) => i.type === 'video');
    return items.length === 2 && items[1].strip === items[0].strip && items[1].stripH === 284;
  }, null, { timeout: 15000 });
  // And the sheet itself was not touched — only the sidecar was wrong
  expect(readFileSync(join(pinboard.root, m.strip)).equals(sheetBytes)).toBe(true);
});

test('a dropped video adopts the sheet the server renders in the background', async ({ page, pinboard }) => {
  test.skip(!FFMPEG, `ffmpeg (${FFMPEG || 'missing'}) is needed to render a real sheet`);
  // Given a real video dropped — the item is on the board at once, with the render off the
  // request's path (the server tests pin that the reply precedes the render)
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const { dropFiles, interactItem } = await import('./fixture.mjs');
  await dropFiles(page, [VIDEO], { x: 200, y: 150 });
  await page.waitForSelector('video');
  const id = (await model(page)).id;
  // When the background render has landed and the view has adopted it, with nothing done
  // but wait — a six-second file renders in well under a second, so it may already be here
  await page.waitForFunction(() => !!document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video')?.strip, null, { timeout: 15000 });
  // Then the item carries the sheet and its geometry, the sheet is in pins/, and the card shows
  const m = await model(page);
  expect(m.strip).toBe('pins/six-seconds.mp4-strip.jpg');
  expect(m.stripCols).toBe(10);
  expect(m.stripCount).toBe(12);
  expect(m.stripH).toBe(90);
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  expect(existsSync(join(pinboard.root, m.strip))).toBe(true);
  await interactItem(page, id);
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveCSS('background-image', /six-seconds\.mp4-strip\.jpg/);
});

// Drop a file and wait until Chromium has DECODED a frame from it — readyState 2 and a real
// videoWidth — so a registered-but-black item can never pass as a video.
async function dropDecodedVideo(page, pinboard, file) {
  const { dropFiles } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [file], { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0; }, null, { timeout: 8000 });
  return (await model(page)).id;
}

test('a dropped .mkv the browser has no MIME type for is a video by extension, and Chromium decodes a real frame', async ({ page, pinboard }) => {
  // Given an .mkv the browser reports an EMPTY MIME type for, so the registry's video/*
  // fallback cannot claim it and only the extension can
  const untyped = { ...MKV, mimeType: '' };
  // When it is dropped on an empty board, and Chromium has decoded a frame from it
  await dropDecodedVideo(page, pinboard, untyped);
  // Then exactly one item is on the board and it is a video whose element has decoded the
  // fixture's real 640×360 frame from the Matroska container
  const items = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => i.type));
  expect(items).toEqual(['video']);
  const v = await videoEl(page);
  expect(`${v.vw}x${v.vh}`).toBe('640x360');
});

test('a dropped .mkv adopts the sheet the server renders in the background, and the hover card shows it', async ({ page, pinboard }) => {
  test.skip(!FFMPEG, `ffmpeg (${FFMPEG || 'missing'}) is needed to render a real sheet`);
  // Given an .mkv the browser has no MIME type for, dropped and decoded — the reported
  // defect: an .mkv whose hover card never appears
  const id = await dropDecodedVideo(page, pinboard, { ...MKV, mimeType: '' });
  // When the background render has landed and the view has adopted it
  await page.waitForFunction(() => !!document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video')?.strip, null, { timeout: 15000 });
  // Then the item carries the sheet — the .mkv's own, with the six-second 16:9 file's geometry —
  // the file is in pins/, and the hover card shows it once the strip is hovered
  const m = await model(page);
  expect(m.strip).toBe('pins/six-seconds.mkv-strip.jpg');
  expect(m.stripCols).toBe(10);
  expect(m.stripCount).toBe(12);
  expect(m.stripH).toBe(90);
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  expect(existsSync(join(pinboard.root, m.strip))).toBe(true);
  const { interactItem } = await import('./fixture.mjs');
  await interactItem(page, id);
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveCSS('background-image', /six-seconds\.mkv-strip\.jpg/);
});

test('an .mkv in pins/ is served as video/x-matroska', async ({ page, pinboard }) => {
  // Given a Matroska file already in pins/, and a page over the project
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins/six-seconds.mkv'), MKV.buffer);
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When the file is fetched as the video element fetches it
  const res = await page.request.get(new URL('pins/six-seconds.mkv', pinboard.baseUrl).href);
  // Then it is served as video/x-matroska, the one answer a .mkv gets.
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('video/x-matroska');
});

// ---------- the card shows real pixels, and sits under the cursor at any zoom ----------

test('the card draws the sheet at its natural size, so a cell fills it', async ({ page, pinboard }) => {
  // Given an interacted video with a sheet whose cells are exactly the card's size
  await dropVideoWithSheet(page, pinboard);
  const b = await strip(page).boundingBox();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height / 2);
  await expect(card(page)).toBeVisible();
  // When the card's background is read
  const facts = await card(page).evaluate((el) => new Promise((resolve) => {
    const i = new Image();
    i.onload = () => resolve({ size: getComputedStyle(el).backgroundSize, w: el.offsetWidth, h: el.offsetHeight, nat: i.naturalWidth + 'x' + i.naturalHeight });
    i.onerror = () => resolve({ error: true });
    i.src = el.style.backgroundImage.slice(5, -2);
  }));
  // Then the sheet image actually loads (1600×180 — this was the blank box: no test looked),
  // it is drawn at its natural size (`auto`, never stretched to cols× the card), and the card
  // is exactly one cell (160×90) so a cell fills it
  expect(facts.error).toBeUndefined();
  expect(facts.nat).toBe('1600x180');
  expect(facts.size).toBe('auto');
  expect(facts.w).toBe(160);
  expect(facts.h).toBe(90);
});

test('a portrait video shows a portrait card: the cell carries the video\'s own aspect', async ({ page, pinboard }) => {
  // Given a portrait (720×1280) video whose sheet has 160×284 cells, with the band hovered
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins/portrait.mp4'), PORTRAIT.buffer);
  writeFileSync(join(pinboard.root, SHEET_PORTRAIT_FIELDS.strip), SHEET_PORTRAIT.buffer);
  const { interactItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'v1', type: 'video', src: 'pins/portrait.mp4', x: 200, y: 150, w: 450, h: 800, rotation: 0, ...SHEET_PORTRAIT_FIELDS }] }]);
  await pinboard.openPage();
  await page.waitForSelector('video');
  await interactItem(page, 'v1');
  const box = await strip(page).boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(card(page)).toBeVisible();
  // When the card's box is read
  const facts = await card(page).evaluate((el) => ({ w: el.offsetWidth, h: el.offsetHeight, video: document.querySelector('video').videoWidth + 'x' + document.querySelector('video').videoHeight }));
  // Then the card is the cell's shape — 160 wide, 284 tall, the video's own 9:16 — never a
  // landscape 16:9 cell stretched over a portrait frame
  expect(facts.video).toBe('720x1280');
  expect(facts.w).toBe(160);
  expect(facts.h).toBe(284);
  expect(Math.abs(facts.h / facts.w - 1280 / 720)).toBeLessThan(0.02);
});

test('at a zoomed-out camera the card stays centred on the cursor across the whole band', async ({ page, pinboard }) => {
  // Given a sheet-bearing video on a board zoomed to half — where a screen-pixel mix-up
  // drifts the furthest — interacted
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins/six-seconds.mp4'), VIDEO.buffer);
  writeFileSync(join(pinboard.root, SHEET_FIELDS.strip), SHEET.buffer);
  const { interactItem } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 0.5 }, items: [{ id: 'v1', type: 'video', src: 'pins/six-seconds.mp4', x: 200, y: 150, w: 640, h: 360, rotation: 0, ...SHEET_FIELDS }] }]);
  await pinboard.openPage();
  await page.waitForSelector('video');
  await interactItem(page, 'v1');
  // When the pointer visits three positions along the band
  const b = await strip(page).boundingBox();
  for (const frac of [0.1, 0.5, 0.9]) {
    const cx = b.x + b.width * frac, cy = b.y + b.height / 2;
    await page.mouse.move(cx, cy);
    // Then the card is centred on the cursor, within the clamp at the ends, in SCREEN pixels
    const cb = await card(page).boundingBox();
    const clamped = Math.min(Math.max(cx, b.x + cb.width / 2), b.x + b.width - cb.width / 2);
    expect(Math.abs(cb.x + cb.width / 2 - clamped)).toBeLessThan(2);
  }
});

// ---------- volume: the speaker button that IS the mute button, the slider, M, and the wheel ----------

const volumeEl = (page) => page.evaluate(() => { const v = document.querySelector('video'); return { volume: v.volume, muted: v.muted }; });
const volIcon = (page) => page.locator('#floating .video-tb-vol-icon');
const volTrack = (page) => page.locator('#floating .video-tb-vol-track');
const historyLen = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.history.stack.length);
const cameraOf = (page) => page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
// The slider's level as the screen shows it: the --v custom property the group's sync writes.
const sliderLevel = (page) => volTrack(page).evaluate((el) => parseFloat(el.style.getPropertyValue('--v')) / 100);

test('an interacted video shows a speaker button and a slider in its toolbar', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  await expect(toolbar(page)).toBeVisible();
  // When its toolbar is read
  // Then it holds the speaker button, not pressed, and a slider at full
  await expect(volIcon(page)).toBeVisible();
  await expect(volIcon(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(volIcon(page)).toHaveAttribute('aria-label', 'Mute (M)');
  await expect(volTrack(page)).toBeVisible();
  expect(await sliderLevel(page)).toBeCloseTo(1, 5);
});

test('a merely selected video shows no volume controls', async ({ page, pinboard }) => {
  // Given a selected — not interacted — video
  await dropVideo(page, pinboard);
  // When the floating layer is read
  // Then there is no toolbar, so no volume group
  await expect(toolbar(page)).toHaveCount(0);
  await expect(page.locator('#floating .video-tb-vol')).toHaveCount(0);
});

test('clicking the speaker button mutes the element and flips the button, and the slider stays where it was', async ({ page, pinboard }) => {
  // Given an interacted video at 60% volume, dragged there by the slider
  await dropInteractedVideo(page, pinboard);
  const tb = await volTrack(page).boundingBox();
  await page.mouse.move(tb.x + tb.width * 0.6, tb.y + tb.height / 2);
  await page.mouse.down(); await page.mouse.up();
  await expect.poll(() => sliderLevel(page)).toBeCloseTo(0.6, 2);
  // When the speaker button is clicked
  await volIcon(page).click();
  // Then the element is muted, the button reads pressed, and the slider still shows 60%
  expect((await volumeEl(page)).muted).toBe(true);
  await expect(volIcon(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(volIcon(page)).toHaveAttribute('aria-label', 'Unmute (M)');
  await expect(volIcon(page)).toHaveClass(/muted/);
  expect(await sliderLevel(page)).toBeCloseTo(0.6, 2);
});

test('clicking the speaker button again unmutes and keeps the level', async ({ page, pinboard }) => {
  // Given a muted video at 60%
  await dropInteractedVideo(page, pinboard);
  const tb = await volTrack(page).boundingBox();
  await page.mouse.click(tb.x + tb.width * 0.6, tb.y + tb.height / 2);
  await volIcon(page).click();
  await expect(volIcon(page)).toHaveAttribute('aria-pressed', 'true');
  // When the button is clicked again
  await volIcon(page).click();
  // Then the element is unmuted at the same level
  const v = await volumeEl(page);
  expect(v.muted).toBe(false);
  expect(v.volume).toBeCloseTo(0.6, 2);
});

test('dragging the slider to the far left sets the element to volume 0 without muting', async ({ page, pinboard }) => {
  // Given an interacted video
  await dropInteractedVideo(page, pinboard);
  const tb = await volTrack(page).boundingBox();
  // When the slider is dragged to its left end, well past it
  await page.mouse.move(tb.x + tb.width * 0.5, tb.y + tb.height / 2);
  await page.mouse.down();
  await page.mouse.move(tb.x - 30, tb.y + tb.height / 2, { steps: 4 });
  // Then the element follows live, at 0 and not muted
  const live = await volumeEl(page);
  expect(live.volume).toBe(0);
  expect(live.muted).toBe(false);
  await page.mouse.up();
  await expect(volIcon(page)).toHaveAttribute('aria-pressed', 'false');
});

test('the element follows the slider live while the pointer is still down', async ({ page, pinboard }) => {
  // Given a press on the slider's middle
  await dropInteractedVideo(page, pinboard);
  const tb = await volTrack(page).boundingBox();
  await page.mouse.move(tb.x + tb.width * 0.5, tb.y + tb.height / 2);
  await page.mouse.down();
  // When the pointer moves to a quarter, without release
  await page.mouse.move(tb.x + tb.width * 0.25, tb.y + tb.height / 2);
  // Then the element is already at a quarter, and so is the slider the eye follows
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.25, 2);
  await expect.poll(() => sliderLevel(page)).toBeCloseTo(0.25, 2);
  await page.mouse.up();
});

test('the volume persists across a reload', async ({ page, pinboard }) => {
  // Given an interacted video dragged to 30% by the slider
  const id = await dropInteractedVideo(page, pinboard);
  const before = JSON.stringify(pinboard.savedBoard());
  const tb = await volTrack(page).boundingBox();
  await page.mouse.click(tb.x + tb.width * 0.3, tb.y + tb.height / 2);
  // When the board is saved and reloaded
  await waitForSavedBoard(pinboard, before);
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.find((i) => i.id === id)?.volume, { timeout: 8000 }).toBeCloseTo(0.3, 2);
  await page.reload();
  await page.waitForSelector('video', { timeout: 10000 });
  // Then the element comes back at that level
  await expect.poll(() => volumeEl(page).then((v) => v.volume), { timeout: 8000 }).toBeCloseTo(0.3, 2);
});

test('a duplicate carries the volume', async ({ page, pinboard }) => {
  // Given an interacted video at 30%, then left and selected
  const id = await dropInteractedVideo(page, pinboard);
  const tb = await volTrack(page).boundingBox();
  await page.mouse.click(tb.x + tb.width * 0.3, tb.y + tb.height / 2);
  await expect.poll(() => sliderLevel(page)).toBeCloseTo(0.3, 2);
  await page.keyboard.press('Escape');
  const { selectItem } = await import('./fixture.mjs');
  await selectItem(page, id);
  // When it is duplicated
  await page.keyboard.press('Control+d');
  await expect.poll(() => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.length), { timeout: 5000 }).toBe(2);
  // Then the copy carries the level, and its element is at it too
  const copied = await page.evaluate((i) => document.getElementById('app').__pinboard.store.tab.items.filter((x) => x.type === 'video' && x.id !== i).map((x) => x.volume), id);
  expect(copied.length).toBe(1);
  expect(copied[0]).toBeCloseTo(0.3, 2);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('video')].map((v) => v.volume).filter((x) => Math.abs(x - 0.3) < 0.01).length), { timeout: 5000 }).toBe(2);
});

test('M on an interacted video toggles mute', async ({ page, pinboard }) => {
  // Given an interacted video, unmuted
  await dropInteractedVideo(page, pinboard);
  // When M is pressed
  await page.keyboard.press('m');
  // Then the element is muted and the button reads pressed
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  await expect(volIcon(page)).toHaveAttribute('aria-pressed', 'true');
  // And a second M unmutes it
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(false);
});

test('M on a merely selected video does nothing', async ({ page, pinboard }) => {
  // Given a selected — not interacted — video
  await dropVideo(page, pinboard);
  // When M is pressed
  await page.keyboard.press('m');
  // Then the element is not muted
  expect((await volumeEl(page)).muted).toBe(false);
});

test('the wheel over an interacted video lowers the volume and leaves the camera alone', async ({ page, pinboard }) => {
  // Given an interacted video with the pointer over its picture
  const id = await dropInteractedVideo(page, pinboard);
  const before = await cameraOf(page);
  await page.locator('.item[data-id="' + id + '"] video').hover({ force: true });
  // When the wheel turns down one notch
  await page.mouse.wheel(0, 100);
  // Then the element dropped by a tenth, the camera did not move, and the slider followed
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.9, 3);
  expect(await cameraOf(page)).toEqual(before);
  await expect.poll(() => sliderLevel(page)).toBeCloseTo(0.9, 3);
});

test('the wheel over the seek strip lowers the volume too', async ({ page, pinboard }) => {
  // Given an interacted video with the pointer over its seek strip, not dragging
  await dropInteractedVideo(page, pinboard);
  await strip(page).hover({ force: true });
  // When the wheel turns down one notch
  await page.mouse.wheel(0, 100);
  // Then the element dropped by a tenth
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.9, 3);
});

test('the wheel over the video toolbar lowers the volume too', async ({ page, pinboard }) => {
  // Given an interacted video with the pointer over its toolbar's play button
  await dropInteractedVideo(page, pinboard);
  await toolbar(page).locator('.video-tb-play').hover();
  // When the wheel turns down one notch
  await page.mouse.wheel(0, 100);
  // Then the element dropped by a tenth
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.9, 3);
});

test('the wheel outside interact leaves the volume alone and zooms the board', async ({ page, pinboard }) => {
  // Given a selected — not interacted — video with the pointer over it
  const id = await dropVideo(page, pinboard);
  const before = await cameraOf(page);
  await page.locator('.item[data-id="' + id + '"]').hover({ force: true });
  // When the wheel turns one notch
  await page.mouse.wheel(0, -100);
  // Then the camera glides to a zoom — waited on, never a clock — and the volume is untouched
  await expect.poll(() => cameraOf(page)).not.toEqual(before);
  expect((await volumeEl(page)).volume).toBe(1);
});

test('adjusting the volume pushes no undo entry', async ({ page, pinboard }) => {
  // Given an interacted video and its history length
  const id = await dropInteractedVideo(page, pinboard);
  const before = await historyLen(page);
  // When the wheel lowers the volume and M mutes
  await page.locator('.item[data-id="' + id + '"] video').hover({ force: true });
  await page.mouse.wheel(0, 100);
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.9, 3);
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  // Then the history is no longer
  expect(await historyLen(page)).toBe(before);
});

test('while muted the slider is disabled: greyed out, and a drag on it changes nothing', async ({ page, pinboard }) => {
  // Given an interacted video at 60%, muted
  await dropInteractedVideo(page, pinboard);
  const tb = await volTrack(page).boundingBox();
  await page.mouse.click(tb.x + tb.width * 0.6, tb.y + tb.height / 2);
  await page.keyboard.press('m');
  await expect(volTrack(page)).toHaveClass(/disabled/);
  await expect(volTrack(page)).toHaveAttribute('aria-disabled', 'true');
  // When the slider is dragged while muted, toward the far right
  await page.mouse.move(tb.x + tb.width * 0.6, tb.y + tb.height / 2);
  await page.mouse.down();
  await page.mouse.move(tb.x + tb.width * 0.95, tb.y + tb.height / 2, { steps: 3 });
  await page.mouse.up();
  // Then neither the element's level nor the slider moved, and it is still muted at 60%
  const v = await volumeEl(page);
  expect(v.volume).toBeCloseTo(0.6, 2);
  expect(v.muted).toBe(true);
  expect(await sliderLevel(page)).toBeCloseTo(0.6, 2);
});

test('unmuting re-enables the slider', async ({ page, pinboard }) => {
  // Given a muted interacted video
  await dropInteractedVideo(page, pinboard);
  await page.keyboard.press('m');
  await expect(volTrack(page)).toHaveClass(/disabled/);
  // When it is unmuted with M
  await page.keyboard.press('m');
  // Then the slider is enabled again
  await expect(volTrack(page)).not.toHaveClass(/disabled/);
  await expect(volTrack(page)).toHaveAttribute('aria-disabled', 'false');
});

test('turning the wheel up over a muted video unmutes it', async ({ page, pinboard }) => {
  // Given a muted interacted video with the pointer over its picture
  const id = await dropInteractedVideo(page, pinboard);
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  await page.locator('.item[data-id="' + id + '"] video').hover({ force: true });
  // When the wheel turns up one notch
  await page.mouse.wheel(0, -100);
  // Then it is unmuted, the slider is enabled, and the level is at the top
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(false);
  await expect(volTrack(page)).not.toHaveClass(/disabled/);
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(1, 3);
});

test('turning the wheel down over a muted video lowers the level and leaves it muted', async ({ page, pinboard }) => {
  // Given a muted interacted video with the pointer over its picture
  const id = await dropInteractedVideo(page, pinboard);
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  await page.locator('.item[data-id="' + id + '"] video').hover({ force: true });
  // When the wheel turns down one notch
  await page.mouse.wheel(0, 100);
  // Then it is still muted, and the level dropped to 0.9 — the slider shows what unmute will return to
  expect((await volumeEl(page)).muted).toBe(true);
  await expect(volTrack(page)).toHaveClass(/disabled/);
  await expect.poll(() => sliderLevel(page)).toBeCloseTo(0.9, 3);
});
