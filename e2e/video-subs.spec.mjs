// Video captions: the CC toggle, captions laid on the picture, the box the user moves and
// resizes as one undo step each, the box persisting and following the item, and the server
// extracting an embedded track with no button. Every test drops its own video; most write a
// sidecar into pins/ beside it before the page opens.
import { test, expect, waitForSavedBoard } from './fixture.mjs';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';

const VIDEO = { name: 'six-seconds.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/six-seconds.mp4', import.meta.url)) };
// The six-second clip with a two-cue text track muxed in — what a user's downloaded file
// carries. 666 KB.
const SUBBED = { name: 'six-seconds-subbed.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/six-seconds-subbed.mp4', import.meta.url)) };
// The same clip under a name and a hash of its own, for the extraction test. The server's
// subtitle table is keyed by pins path and, once a path has settled, never probes it again —
// so a file the sidecar-drop tests have already asked about is answered from the table and
// never extracted a second time, whatever is beside it. One trailing byte — past the moov
// atom, which a demuxer never reads — makes the hash its own; ffmpeg's output for it is
// byte-identical to EXTRACTED.
const FRESH_SUBBED = { name: 'fresh-subbed.mp4', mimeType: 'video/mp4', buffer: Buffer.concat([SUBBED.buffer, Buffer.from([0])]) };
// Two cues, 0.5–2.0 s and 3.0–4.5 s, in each format a user is likely to copy in by hand.
const SRT = readFileSync(new URL('../test/fixtures/six-seconds.srt', import.meta.url));
const VTT = readFileSync(new URL('../test/fixtures/six-seconds.vtt', import.meta.url));
// The cues the extraction writes for the subbed fixture.
const EXTRACTED = readFileSync(new URL('../test/fixtures/six-seconds-subbed.mp4.srt', import.meta.url));

// ---------- helpers ----------

const model = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video');
  return it ? { id: it.id, x: it.x, y: it.y, w: it.w, h: it.h, subs: it.subs, subBox: it.subBox } : null;
});
// The caption's on-screen box, the video's picture box, and the layer's: all in screen px.
const boxes = (page) => page.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2, bottom: b.y + b.height }; };
  const layer = document.querySelector('.item-video-subs');
  return { sub: r(document.querySelector('.item-video-sub')), box: r(document.querySelector('.item-video-sub-box')), layer: r(layer), wrap: r(document.querySelector('.item-video-wrap')), font: layer ? parseFloat(getComputedStyle(document.querySelector('.item-video-sub-box')).fontSize) : null };
});
const cc = (page) => page.locator('#floating .video-tb-cc');
const sub = (page) => page.locator('.item-video-sub');

// Drop a video, wait for its metadata, and resolve its id. The board is the caller's to
// seed: the sidecar is written beside the file BEFORE the page opens.
// `bare` removes any sidecar beside the file before the page opens. The worker's project
// is shared by every test it runs, so a sidecar an earlier test wrote for the same file
// name is still on disk; a test about a video WITHOUT one has to clear it first.
async function drop(page, pinboard, file = VIDEO, { bare = false } = {}) {
  const { dropFiles } = await import('./fixture.mjs');
  pinboard.seedBoard([{ name: 'T' }]);
  if (bare) await clearSidecar(pinboard, file.name); // after seedBoard: it owns the directory's revival
  await pinboard.openPage();
  await dropFiles(page, [file], { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  return (await model(page)).id;
}

// Write a sidecar into pins/ beside a video that is already there. The sidecar's name is
// the video's with `.srt` (or `.vtt`) appended — the one name the server looks for.
async function clearSidecar(pinboard, videoName) {
  const { rmSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  for (const ext of ['srt', 'vtt']) rmSync(join(pinboard.root, 'pins', `${videoName}.${ext}`), { force: true });
}

async function seedSidecar(pinboard, videoName, bytes, ext = 'srt') {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', `${videoName}.${ext}`), bytes);
}

// Drop a video that already has a sidecar: the file is put in pins/ first, the video is
// dropped (the de-dupe path finds it), and the page's lookup finds the sidecar beside it.
// The item is NOT interacted on return: the caller decides. Resolves the item id once the
// video's metadata is in.
async function dropWithSidecar(page, pinboard, { video = VIDEO, sidecar = SRT, ext = 'srt' } = {}) {
  pinboard.seedBoard([{ name: 'T' }]);
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', video.name), video.buffer);
  writeFileSync(join(pinboard.root, 'pins', `${video.name}.${ext}`), sidecar);
  await pinboard.openPage();
  const { dropFiles } = await import('./fixture.mjs');
  await dropFiles(page, [video], { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  return (await model(page)).id;
}

// Drop a video with a sidecar and INTERACT it, so the toolbar and the box's frame are live.
// The CC button appears once the sidecar is read — wait on that screen fact, never on a clock.
async function dropInteractedWithSidecar(page, pinboard, opts) {
  const { interactItem } = await import('./fixture.mjs');
  const id = await dropWithSidecar(page, pinboard, opts);
  await interactItem(page, id);
  await expect(cc(page)).toBeVisible({ timeout: 8000 });
  return id;
}

// Seed a video ALREADY on the board with its captions on, beside its sidecar, and interact
// it — the arrangement for a test that needs the item to start turned or the camera zoomed,
// which a drop cannot give. `item` and `camera` are the board's own fields; the id is 'v1'.
async function seedCaptioned(page, pinboard, { item = {}, camera } = {}) {
  pinboard.seedBoard([{
    name: 'T',
    ...(camera ? { camera } : {}),
    items: [{ id: 'v1', type: 'video', src: `pins/${VIDEO.name}`, x: 200, y: 150, w: 640, h: 360, rotation: 0, subs: true, ...item }],
  }]);
  // A seeded board has to put the video in pins/ itself: a drop would have copied it there.
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', VIDEO.name), VIDEO.buffer);
  await seedSidecar(pinboard, VIDEO.name, SRT);
  await pinboard.openPage();
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  const { interactItem } = await import('./fixture.mjs');
  await interactItem(page, 'v1');
  await expect(cc(page)).toBeVisible({ timeout: 8000 });
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
}

// Drag from (x0, y0) by (dx, dy) screen pixels in a few steps, as a pointer drag does.
async function dragBy(page, x0, y0, dx, dy) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x0 + dx, y0 + dy, { steps: 8 });
  await page.mouse.up();
}

// Turn the captions on through the toolbar — the user's one way in. Waits on the layer's
// `on` class rather than on a caption being visible: between cues the caption is rightly
// empty, and an empty box is not "visible" to Playwright. A test that wants a cue on screen
// seeks into one and asserts the text itself.
async function captionsOn(page) {
  await cc(page).click();
  await expect(page.locator('.item-video-subs')).toHaveClass(/\bon\b/, { timeout: 4000 });
  await expect(cc(page)).toHaveAttribute('aria-pressed', 'true');
}

// Seek to t seconds and wait until the seek lands.
async function seek(page, t) {
  await page.evaluate((t) => { document.querySelector('video').currentTime = t; }, t);
  await page.waitForFunction((t) => Math.abs(document.querySelector('video').currentTime - t) < 0.1, t);
}

const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

// ---------- the CC button exists only when there is a sidecar ----------

test('a video with no sidecar shows no CC button and logs nothing', async ({ page, pinboard }) => {
  // Given a video dropped with nothing beside it
  const { interactItem } = await import('./fixture.mjs');
  const id = await drop(page, pinboard, VIDEO, { bare: true });

  // When it is interacted, which is when the toolbar shows
  await interactItem(page, id);

  // Then the toolbar has no captions button: there is nothing it could do. (The page's
  // error collection is asserted at teardown — a none answer is a 200, never a console error.)
  await expect(page.locator('#floating .video-toolbar')).toBeVisible();
  await expect(cc(page)).toBeHidden();
});

test('a video with a sidecar shows a CC button, and the captions are off until it is pressed', async ({ page, pinboard }) => {
  // Given a video with a sidecar beside it
  const { interactItem } = await import('./fixture.mjs');
  const id = await dropWithSidecar(page, pinboard);

  // When it is interacted, which is when the toolbar shows
  await interactItem(page, id);

  // Then the button is there, not pressed, and no caption is on screen
  await expect(cc(page)).toBeVisible({ timeout: 8000 });
  await expect(cc(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(sub(page)).toHaveText('');
  const m = await model(page);
  expect(m.subs).toBeUndefined();
});

// ---------- turning captions on ----------

test('pressing CC shows the cue at the bottom centre of the picture', async ({ page, pinboard }) => {
  // Given an interacted video with a sidecar, its playhead inside the first cue
  await dropInteractedWithSidecar(page, pinboard);
  await seek(page, 1);

  // When the captions are switched on
  await captionsOn(page);

  // Then the cue's text is on screen, horizontally centred on the picture; the box it sits
  // in is anchored with its bottom a tenth of the picture's height above the picture's
  // bottom (the text rides above the box's own padding, so the box is what is measured).
  await expect(sub(page)).toHaveText('Hello there.');
  const b = await boxes(page);
  expect(near(b.box.cx, b.layer.x + b.layer.w / 2, 3)).toBe(true);
  expect(near(b.box.bottom, b.layer.y + b.layer.h * 0.9, 3)).toBe(true);
});

test('pressing CC saves the choice, and one undo does not switch the captions off', async ({ page, pinboard }) => {
  // Given an interacted video with a sidecar, captions off
  await dropInteractedWithSidecar(page, pinboard);
  const beforeSave = JSON.stringify(pinboard.savedBoard());

  // When the captions are switched on and the save has landed
  await captionsOn(page);
  await waitForSavedBoard(pinboard, beforeSave);

  // Then board.json holds subs true
  expect(pinboard.savedBoard().tabs[0].items[0]).toMatchObject({ type: 'video', subs: true });
  // And one undo leaves the captions on: the toggle is a setting, not a history entry
  await page.keyboard.press('Control+z');
  await expect(page.locator('.item-video-subs')).toHaveClass(/\bon\b/);
  expect((await model(page)).subs).toBe(true);
});

test('pressing CC again hides the captions and saves that too', async ({ page, pinboard }) => {
  // Given captions on
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  await waitForSavedBoard(pinboard, beforeSave);

  // When the button is pressed again
  await cc(page).click();

  // Then the caption layer is off, and the save carries no subs key
  await expect(page.locator('.item-video-subs')).not.toHaveClass(/\bon\b/);
  await expect.poll(() => pinboard.savedBoard()?.tabs[0].items[0].subs, { timeout: 8000 }).toBeUndefined();
});

test('captions follow the cue under the playhead as the video plays', async ({ page, pinboard }) => {
  // Given captions on, the playhead before the first cue
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  await seek(page, 0.2);
  await expect(sub(page)).toHaveText('');

  // When the playhead is moved into each cue and the gap between them. Each read is a
  // retrying assertion: the cue is written on the `seeked` event, which lands a moment
  // after `currentTime` itself does, so a plain read would race it.
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
  await seek(page, 2.5);
  await expect(sub(page)).toHaveText('');
  await seek(page, 3.5);

  // Then the second cue is on screen: the first cue, nothing, and the second came in turn
  await expect(sub(page)).toHaveText('Second line.');
});

test('captions show on a merely selected video too: they are content, not interact chrome', async ({ page, pinboard }) => {
  // Given a video with a sidecar, interacted, captions switched on, the playhead in a cue
  const id = await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');

  // When interact is left, which takes the toolbar and the chrome with it
  await page.keyboard.press('Escape');
  await expect(page.locator(`.item[data-id="${id}"]`)).not.toHaveClass(/interact/);

  // Then the caption is still on screen: the text is part of the recorded frame
  await expect(sub(page)).toHaveText('Hello there.');
  // And the dashed frame and its grips are gone: only the chrome needs interact
  await expect(page.locator('.item-video-sub-box')).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.item-video-sub-grip-se')).toBeHidden();
});

// ---------- the sidecar a user copies in, and the WebVTT form ----------

test('a sidecar copied into pins/ after the import is picked up on reload', async ({ page, pinboard }) => {
  // Given a video imported with no sidecar — interacted, and no CC button — and then, while
  // the page is still open, the user copies a subtitle file into pins/ beside it
  const { interactItem } = await import('./fixture.mjs');
  const id = await drop(page, pinboard, VIDEO, { bare: true });
  await interactItem(page, id);
  await expect(cc(page)).toBeHidden();
  await seedSidecar(pinboard, VIDEO.name, SRT);
  // The save is debounced: a reload that beats it would load a board without the video.
  await expect.poll(() => pinboard.savedBoard()?.tabs[0].items.some((i) => i.type === 'video'), { timeout: 8000 }).toBe(true);

  // When the page is reloaded
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('video', { timeout: 10000 });
  const { interactItem: interact } = await import('./fixture.mjs');
  await interact(page, id);

  // Then the CC button is there and the captions show its cue
  await expect(cc(page)).toBeVisible({ timeout: 8000 });
  await captionsOn(page);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
});

test('a WebVTT sidecar is read under its own name', async ({ page, pinboard }) => {
  // Given a video with a `.vtt` beside it and no `.srt`
  await dropInteractedWithSidecar(page, pinboard, { sidecar: VTT, ext: 'vtt' });

  // When the captions are switched on inside the second cue
  await seek(page, 3.5);
  await captionsOn(page);

  // Then the WebVTT cue is on screen, parsed the same as a SubRip one
  await expect(sub(page)).toHaveText('Second line.');
});

test('a sidecar that is not a subtitle file shows the button and nothing else, with no page error', async ({ page, pinboard }) => {
  // Given a sidecar that is binary junk where cues should be
  await dropInteractedWithSidecar(page, pinboard, { sidecar: Buffer.from([0xff, 0xfe, 0x00, 0x13, 0x37, 0x00, 0x99]) });

  // When the captions are switched on
  await cc(page).click();

  // Then nothing is on screen and nothing threw: a view renders what it can of a bad file.
  // (The fixture fails this test on any pageerror or console.error at teardown.)
  await expect(cc(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(sub(page)).toHaveText('');
});

// ---------- the box: moving it is one undo step, and it persists ----------

test('dragging the caption frame moves the caption, and one undo puts it back', async ({ page, pinboard }) => {
  // Given captions on, at the default position
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  const before = await boxes(page);

  // When the frame is dragged up and to the left — within the room an 80%-wide box has to
  // travel at the default position: up has the whole picture, left has its own margin.
  const b = before.box;
  const dx = -(b.x - before.layer.x) + 10;
  await page.mouse.move(b.x + b.w / 2, b.y + b.h - 4);
  await page.mouse.down();
  await page.mouse.move(b.x + b.w / 2 + dx, b.y + b.h - 4 - 150, { steps: 8 });
  await page.mouse.up();

  // Then the caption moved with the pointer
  const moved = await boxes(page);
  expect(near(moved.sub.cx, before.sub.cx + dx, 4)).toBe(true);
  expect(near(moved.sub.bottom, before.sub.bottom - 150, 4)).toBe(true);
  // And one undo returns it to where it was — the drag is ONE history entry. (Leave
  // INTERACT first: an interacted item owns the keyboard, so the app's undo binding never
  // sees the key until the item releases it.)
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => near((await boxes(page)).sub.cx, before.sub.cx, 3), { timeout: 4000 }).toBe(true);
  expect(near((await boxes(page)).sub.bottom, before.sub.bottom, 3)).toBe(true);
});

test('a moved caption box persists across a reload', async ({ page, pinboard }) => {
  // Given captions on
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  const beforeSave = JSON.stringify(pinboard.savedBoard());

  // When the frame is dragged and the save has landed
  const b = (await boxes(page)).box;
  await page.mouse.move(b.x + b.w / 2, b.y + b.h - 4);
  await page.mouse.down();
  await page.mouse.move(b.x + b.w / 2 - 100, b.y + b.h - 4 - 120, { steps: 8 });
  await page.mouse.up();
  await waitForSavedBoard(pinboard, beforeSave);
  const saved = pinboard.savedBoard().tabs[0].items[0];
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });

  // Then board.json holds the box, and the reloaded model carries it — with the captions
  // still on, because the toggle was saved too
  expect(saved.subBox.x).toBeLessThan(0.5);
  expect(saved.subBox.y).toBeLessThan(0.9);
  expect(saved.subs).toBe(true);
  expect((await model(page)).subBox).toEqual(saved.subBox);
  await expect(page.locator('.item-video-subs')).toHaveClass(/\bon\b/);
});

test('a click on the frame that does not move it is not an undo step', async ({ page, pinboard }) => {
  // Given captions on
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);

  // When the frame is pressed and released without moving
  const b = (await boxes(page)).box;
  await page.mouse.click(b.x + b.w / 2, b.y + b.h - 4);

  // Then an undo has nothing of the box's to undo: the caption is exactly where it was
  // after one Ctrl+Z, and the model has no box key (the default is never written)
  await page.keyboard.press('Control+z');
  expect((await model(page)).subBox).toBeUndefined();
});

// ---------- the box: a corner drag resizes width and text together ----------

test('dragging a corner grip enlarges the caption text and widens the box, and the anchor stays', async ({ page, pinboard }) => {
  // Given captions on at the default box
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  const before = await boxes(page);

  // When the bottom-right grip is dragged outward. The grip sits over the seek strip at
  // this position — the drag itself proves the grip is above the strip.
  const g = page.locator('.item-video-sub-grip-se');
  await expect(g).toBeVisible();
  const gb = await g.boundingBox();
  await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
  await page.mouse.down();
  await page.mouse.move(gb.x + gb.width / 2 + 60, gb.y + gb.height / 2, { steps: 8 });
  await page.mouse.up();

  // Then the box is wider, the text is larger, and the anchor (centre x, bottom) has not moved
  const after = await boxes(page);
  expect(after.box.w).toBeGreaterThan(before.box.w + 20);
  expect(after.font).toBeGreaterThan(before.font + 1);
  expect(near(after.box.cx, before.box.cx, 1)).toBe(true);
  expect(near(after.box.bottom, before.box.bottom, 1)).toBe(true);
});

test('a corner drag is one undo step: one undo restores the width and the text size', async ({ page, pinboard }) => {
  // Given captions on
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  const before = await boxes(page);

  // When the bottom-right grip is dragged outward, then undone once. (Leave INTERACT before
  // the undo: an interacted item owns the keyboard, so the app's undo binding never sees
  // the key until the item releases it.)
  const gb = await page.locator('.item-video-sub-grip-se').boundingBox();
  await page.mouse.move(gb.x + 3, gb.y + 3);
  await page.mouse.down();
  await page.mouse.move(gb.x + 3 + 50, gb.y + 3, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');

  // Then the box is the width and the text the size they were
  await expect.poll(async () => near((await boxes(page)).box.w, before.box.w, 2), { timeout: 4000 }).toBe(true);
  expect(near((await boxes(page)).font, before.font, 0.01)).toBe(true);
});

// ---------- the box follows the item ----------

// The width of an element's axis-aligned rect once the board has turned it by `deg`: a
// turned rectangle spans `w·cos θ + h·sin θ` across the screen.
const turnedWidth = (w, h, deg) => { const t = deg * Math.PI / 180; return w * Math.cos(t) + h * Math.sin(t); };

test('resizing the video keeps the caption in the same relative place and scales its text', async ({ page, pinboard }) => {
  // Given captions on
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  const before = await boxes(page);
  // The caption's place as a fraction of the picture, which is what must survive a resize
  const fx = (before.sub.cx - before.layer.x) / before.layer.w;
  const fy = (before.sub.bottom - before.layer.y) / before.layer.h;

  // When the item is made twice as wide and tall through the model, exactly as a corner
  // drag leaves it (arrangement: the view follows the model through its ResizeObserver)
  await page.evaluate(() => {
    const app = document.getElementById('app').__pinboard;
    const it = app.store.tab.items.find((i) => i.type === 'video');
    it.w = Math.round(it.w * 1.5); it.h = Math.round(it.h * 1.5);
    app.host.emit('change');
  });
  await page.waitForFunction((w) => document.querySelector('.item-video-wrap').clientWidth > w * 1.4, before.layer.w);

  // Then the caption is at the same fraction of the picture, and its text grew with it.
  // The place is CSS and is right at once; the font is a pixel value the view's
  // ResizeObserver writes a frame after the box has its new size, so the font is polled
  // rather than read once — the condition, never a clock.
  await expect.poll(async () => (await boxes(page)).font, { timeout: 4000 }).toBeGreaterThan(before.font * 1.3);
  const after = await boxes(page);
  expect(Math.abs((after.sub.cx - after.layer.x) / after.layer.w - fx)).toBeLessThan(0.02);
  expect(Math.abs((after.sub.bottom - after.layer.y) / after.layer.h - fy)).toBeLessThan(0.02);
});

test('a rotated video carries its caption with it: the caption turns by the picture\'s own angle', async ({ page, pinboard }) => {
  // Given captions on, showing a cue, on a video turned 30 degrees through the model, as a
  // rotation-zone drag leaves it
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
  await page.evaluate(() => {
    const app = document.getElementById('app').__pinboard;
    app.store.tab.items.find((i) => i.type === 'video').rotation = 30;
    app.host.emit('change');
  });

  // When the picture and the caption box are measured on screen, once the turn has reached
  // it — a turned picture is wider across the screen than its own layout box
  const measure = () => page.evaluate(() => {
    const m = (el) => ({ w: el.getBoundingClientRect().width, ow: el.offsetWidth, oh: el.offsetHeight });
    return { layer: m(document.querySelector('.item-video-subs')), box: m(document.querySelector('.item-video-sub-box')) };
  });
  await expect.poll(async () => (await measure()).layer.w, { timeout: 4000 }).toBeGreaterThan((await measure()).layer.ow);

  // Then the picture and the caption box are each turned by that same angle: the caption is
  // laid out in the picture's own coordinates, so it turns with the picture instead of
  // staying upright over it
  const { layer, box } = await measure();
  expect(Math.abs(layer.w - turnedWidth(layer.ow, layer.oh, 30))).toBeLessThan(1.5);
  expect(Math.abs(box.w - turnedWidth(box.ow, box.oh, 30))).toBeLessThan(1.5);
});

test('dragging the caption frame on a turned video moves it the way the pointer goes', async ({ page, pinboard }) => {
  // Given captions on, on a video turned 30 degrees, the frame's centre under the pointer
  await seedCaptioned(page, pinboard, { item: { rotation: 30 } });
  const before = await boxes(page);

  // When the frame is dragged 80px straight up the screen
  await dragBy(page, before.box.cx, before.box.cy, 0, -80);

  // Then the caption moved 80px straight up and not sideways: the drag is read in the
  // picture's own axes, so a turned video's captions follow the pointer instead of sliding
  // off at an angle. (Measured by the frame's centre, which the pointer was on.)
  const after = await boxes(page);
  expect(near(after.box.cx, before.box.cx, 3)).toBe(true);
  expect(near(after.box.cy, before.box.cy - 80, 3)).toBe(true);
});

test('dragging a corner grip on a video turned 90 degrees grows the box along its own width', async ({ page, pinboard }) => {
  // Given captions on, on a video turned 90 degrees clockwise, so its width runs DOWN the
  // screen; the south-east grip is the one at the end of the box's width.
  await seedCaptioned(page, pinboard, { item: { rotation: 90 } });
  const before = await boxes(page);
  const grip = await page.locator('.item-video-sub-grip-se').boundingBox();

  // When that grip is dragged 60px straight down — away from the anchor, along the width
  await dragBy(page, grip.x + grip.width / 2, grip.y + grip.height / 2, 0, 60);

  // Then the box grew along its width, about its anchor: the grip's end followed the pointer
  // 60px and the far end grew to match, so the box's length along the screen's vertical (the
  // turned width) is 120px longer, and the anchor kept its place. (The old maths measured the
  // pointer's SCREEN x, which on a 90-degree item is the box's height: the grip barely moved
  // whatever the drag.)
  const after = await boxes(page);
  expect(near(after.box.h, before.box.h + 120, 4)).toBe(true);
  expect(near(after.box.cy, before.box.cy, 2)).toBe(true);
  const saved = await model(page);
  expect(saved.subBox.w).toBeGreaterThan(0.85);
});

test('dragging the caption frame at 2x zoom moves it as far as the pointer', async ({ page, pinboard }) => {
  // Given captions on, the camera zoomed to twice, the item placed so it fills the view
  await seedCaptioned(page, pinboard, { item: { x: 70, y: 0 }, camera: { x: 0, y: 80, scale: 2 } });
  const before = await boxes(page);

  // When the frame is dragged 40px right and 40px up
  await dragBy(page, before.box.cx, before.box.cy, 40, -40);

  // Then the caption moved exactly that far on screen: the zoom is undone before the travel is
  // measured in picture fractions, so the caption keeps pace with the pointer at any zoom.
  const after = await boxes(page);
  expect(near(after.box.cx, before.box.cx + 40, 3)).toBe(true);
  expect(near(after.box.cy, before.box.cy - 40, 3)).toBe(true);
});

test('a caption dragged far above the picture stays on it, frame and all', async ({ page, pinboard }) => {
  // Given captions on, on an upright video 360px tall
  await seedCaptioned(page, pinboard);
  const before = await boxes(page);

  // When the frame is dragged 400px straight up — more than the picture's whole height
  await dragBy(page, before.box.cx, before.box.cy, 0, -400);

  // Then the caption is still on the picture: its top is not above the picture's top, the frame
  // is still there to be dragged back, and what was saved is a box whose top is on the edge —
  // not one hanging off the picture, clipped away with its frame and its grips.
  const after = await boxes(page);
  expect(after.sub.y).toBeGreaterThanOrEqual(after.layer.y - 1);
  await expect(page.locator('.item-video-sub-box')).toBeVisible();
  const saved = await model(page);
  expect(saved.subBox.y).toBeGreaterThan(0.18);
  expect(saved.subBox.y).toBeLessThan(0.2);
});

test('Ctrl+D duplicates a video with its captions, in the same relative place and still on', async ({ page, pinboard }) => {
  // Given a selected video with captions on, its playhead inside the first cue. (Leave
  // INTERACT first — an interacted item's content takes the press, so a shield click would
  // select nothing — then select it: Ctrl+D is a 'selected' binding.)
  const id = await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
  await page.keyboard.press('Escape');
  const { selectItem } = await import('./fixture.mjs');
  await selectItem(page, id);

  // When it is duplicated
  await page.keyboard.press('Control+d');

  // Then there are two captions on screen, the second at the same place in its own picture.
  // A copy is laid out a frame after it is placed, so the measurement waits on both layers
  // having a width rather than reading one that is still zero.
  await expect(page.locator('.item-video-sub-box')).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.item-video-subs')].every((l) => l.getBoundingClientRect().width > 0)), { timeout: 4000 }).toBe(true);
  const all = await page.evaluate(() => [...document.querySelectorAll('.item-video-subs')].map((layer) => {
    const r = layer.getBoundingClientRect();
    const s = layer.querySelector('.item-video-sub').getBoundingClientRect();
    return { on: layer.classList.contains('on'), fx: (s.x + s.width / 2 - r.x) / r.width, fy: (s.y + s.height - r.y) / r.height, text: layer.querySelector('.item-video-sub').textContent };
  }));
  expect(all.every((c) => c.on)).toBe(true);
  expect(all[0].fx).toBeCloseTo(all[1].fx, 2);
  expect(all[0].fy).toBeCloseTo(all[1].fy, 2);
  // And the copy's captions show a cue once its own playhead — a copy starts at 0 — is in one
  await seekNth(page, 1, 1);
  await expect(page.locator('.item-video-sub').nth(1)).toHaveText('Hello there.');
});

// Seek the n-th video on the page to `t` seconds. The copy of a player mounts its own fresh
// <video>, still loading: a seek set before its metadata arrives is only remembered, and the
// element keeps reading 0 until `loadedmetadata` applies it — so the wait is on the metadata
// FIRST, a condition rather than a clock, and then on the landed position.
async function seekNth(page, n, t) {
  await page.waitForFunction((n) => { const v = document.querySelectorAll('video')[n]; return v && v.readyState >= 1; }, n, { timeout: 8000 });
  await page.evaluate(([n, t]) => { document.querySelectorAll('video')[n].currentTime = t; }, [n, t]);
  await page.waitForFunction(([n, t]) => Math.abs(document.querySelectorAll('video')[n].currentTime - t) < 0.1, [n, t]);
}

// ---------- the server extracts an embedded track, with no button ----------

// Whether the real tools are on PATH, asked once. Without them the server answers none, so
// the one test that needs a real extraction is skipped, by name.
const FFMPEG = (() => {
  try {
    execFileSync('which', ['ffmpeg'], { encoding: 'utf8' });
    return execFileSync('which', ['ffprobe'], { encoding: 'utf8' }).trim();
  } catch { return null; }
})();

test('a dropped video with an embedded text track gets its sidecar extracted, with no button', async ({ page, pinboard }) => {
  test.skip(!FFMPEG, 'ffmpeg and ffprobe are needed to extract a real track');
  // Given a real video with a two-cue track, dropped with nothing beside it. Its own name, so
  // the server's table has never settled this path; and bare, so a sidecar an earlier run of
  // this worker left under that name is gone before the page opens.
  await drop(page, pinboard, FRESH_SUBBED, { bare: true });

  // When the background extraction has landed: wait on the FILE, never on a clock. ffmpeg
  // writes the sidecar at its final name, so "exists" is not "finished" — the poll is on the
  // bytes, which is the condition the Then below depends on.
  const { join } = await import('node:path');
  const { readFileSync: read } = await import('node:fs');
  const sidecar = join(pinboard.root, 'pins', `${FRESH_SUBBED.name}.srt`);
  const landed = () => { try { return read(sidecar).equals(EXTRACTED); } catch { return false; } };
  await expect.poll(landed, { timeout: 20000 }).toBe(true);

  // Then the sidecar is exactly what the tool writes for this file, and the item found it:
  // the CC button is there, and pressing it shows the extracted cue
  expect(read(sidecar).equals(EXTRACTED)).toBe(true);
  const { interactItem } = await import('./fixture.mjs');
  const id = (await model(page)).id;
  await interactItem(page, id);
  await expect(cc(page)).toBeVisible({ timeout: 10000 });
  await captionsOn(page);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
});

// ---------- a rolling file: two lines, one scrolling out as one scrolls in ----------

// Google's "rolling" format, as the fixture writes it: a long cue, a 10 ms cue repeating the
// carried line, the next long cue sharing it. Four lines in all; the windows run
// [Hello there. / Second line.] → [Second line. / Third line here.] → [Third line here. /
// Rolling to the end.].
const ROLLING = readFileSync(new URL('../test/fixtures/six-seconds.rolling.srt', import.meta.url));
const rows = (page) => page.locator('.item-video-sub-row');

// Drop the six-second clip beside the rolling sidecar, captions on, interacted. Resolves the
// item id once a cue is on screen.
async function dropRolling(page, pinboard) {
  const id = await dropInteractedWithSidecar(page, pinboard, { sidecar: ROLLING });
  await captionsOn(page);
  await seek(page, 1);
  await expect(rows(page)).toHaveText(['Hello there.', 'Second line.']);
  return id;
}

// Every row's place, as a fraction of the row height from the clip's top: row 0 at rest is 0,
// row 1 is 1, and a row in transit is strictly between two resting places. The reference is
// the clip's inner top — the span's, less its own motion, since the span is what the scroll
// transforms — read as the span's un-transformed box through its offsetParent's padding edge.
// The rows read are the ones the DOM holds, which during a scroll is three: the one leaving
// on top, the two staying or arriving beneath it.
const rowPlaces = (page) => page.evaluate(() => {
  const span = document.querySelector('.item-video-sub');
  // The clip's resting top: the span's box as transformed, less the transform's own y shift,
  // read out of the computed `matrix(a, b, c, d, x, y)`.
  const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(span).transform);
  const dy = m ? Number(m[1].split(',')[5]) : 0;
  const clipTop = span.getBoundingClientRect().top - dy;
  return [...document.querySelectorAll('.item-video-sub-row')].map((r) => {
    const b = r.getBoundingClientRect();
    return { text: r.textContent, place: (b.top - clipTop) / b.height };
  });
});

// Pause the one animation in flight at a fraction of its run, so a read during the scroll is
// a read of a fixed frame rather than a race with a 240 ms clock. Resolves once paused.
async function freezeScroll(page, fraction) {
  await page.waitForFunction(() => document.querySelector('.item-video-sub')?.getAnimations().length > 0);
  await page.evaluate(async (fraction) => {
    for (const a of document.querySelector('.item-video-sub').getAnimations()) {
      // The time is set BEFORE the pause: a pause seeks to the moment it takes effect, which
      // would wipe a time set first, so the order is what makes the frame a fixed one.
      a.currentTime = a.effect.getTiming().duration * fraction;
      a.pause();
    }
    // One frame, so the paused time is painted before the caller reads geometry.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, fraction);
}

test('a rolling file shows two lines, each once, with the carried line kept in place', async ({ page, pinboard }) => {
  // Given a video with a rolling sidecar, captions on, the playhead in the first cue
  await dropRolling(page, pinboard);

  // When the playhead is moved into the second long cue, past the 10 ms repeat
  await seek(page, 3);

  // Then the window is the cue's two lines, the carried one now on top and shown once
  await expect(rows(page)).toHaveText(['Second line.', 'Third line here.']);
  // And the box is exactly two rows tall
  const places = await rowPlaces(page);
  expect(places.map((p) => p.place)).toEqual([0, 1]);
});

test('a rolling file scrolls: the carried line moves up one row while the new line rises from below', async ({ page, pinboard }) => {
  // Given the first window at rest
  await dropRolling(page, pinboard);

  // When the playhead crosses into the second window and the scroll is frozen at its midpoint
  await seek(page, 3);
  await freezeScroll(page, 0.5);

  // Then three rows are on screen: the one leaving above the box's top edge, the carried one
  // between its two resting places, and the new one still below the second
  const mid = await rowPlaces(page);
  expect(mid.map((p) => p.text)).toEqual(['Hello there.', 'Second line.', 'Third line here.']);
  expect(mid[0].place).toBeLessThan(0);
  expect(mid[1].place).toBeGreaterThan(0.2);
  expect(mid[1].place).toBeLessThan(0.8);
  expect(mid[2].place).toBeGreaterThan(1);
});

test('a rolling file\'s scroll ends on two rows at rest, nothing in transit', async ({ page, pinboard }) => {
  // Given the first window at rest
  await dropRolling(page, pinboard);

  // When the playhead crosses into the second window and the scroll is left to finish
  await seek(page, 3);
  await expect(rows(page)).toHaveText(['Second line.', 'Third line here.']);
  await expect.poll(async () => page.evaluate(() => document.querySelector('.item-video-sub').getAnimations().length), { timeout: 4000 }).toBe(0);

  // Then the two rows sit at their resting places, and the box is two rows tall
  const atRest = await rowPlaces(page);
  expect(atRest.map((p) => p.place)).toEqual([0, 1]);
});

test('a rolling file never shows one line or blanks at a repeat cue', async ({ page, pinboard }) => {
  // Given the first window at rest
  await dropRolling(page, pinboard);

  // When the playhead lands inside the 10 ms repeat cue, which repeats only the carried line
  await seek(page, 2.005);

  // Then the window is still the first cue's two lines: the repeat is not shown, and the
  // caption is neither one line nor empty
  await expect(rows(page)).toHaveText(['Hello there.', 'Second line.']);
});

test('a rolling file is empty in a real pause', async ({ page, pinboard }) => {
  // Given a window on screen
  await dropRolling(page, pinboard);

  // When the playhead is moved past the last cue
  await seek(page, 5.8);

  // Then nothing is on screen
  await expect(rows(page)).toHaveCount(0);
});

test('a rolling file changes as a swap, with no motion, under reduced motion', async ({ page, pinboard }) => {
  // Given a page asking for reduced motion, and the first window at rest
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await dropRolling(page, pinboard);

  // When the playhead crosses into the second window
  await seek(page, 3);

  // Then the new window is written at once, with no animation ever in flight
  await expect(rows(page)).toHaveText(['Second line.', 'Third line here.']);
  expect(await page.evaluate(() => document.querySelector('.item-video-sub').getAnimations().length)).toBe(0);
  const places = await rowPlaces(page);
  expect(places.map((p) => p.place)).toEqual([0, 1]);
});

test('an ordinary file is not a rolling one: one cue at a time, in one span, as before', async ({ page, pinboard }) => {
  // Given a video with the plain two-cue sidecar, captions on, the playhead in the first cue
  await dropInteractedWithSidecar(page, pinboard);
  await captionsOn(page);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');

  // When the window is read
  const shape = await page.evaluate(() => ({
    rolling: document.querySelector('.item-video-sub-box').classList.contains('rolling'),
    rows: document.querySelectorAll('.item-video-sub-row').length,
    text: document.querySelector('.item-video-sub').textContent,
  }));

  // Then the box is not rolling, there are no rows, and the one span holds the cue as before
  expect(shape).toEqual({ rolling: false, rows: 0, text: 'Hello there.' });
});
