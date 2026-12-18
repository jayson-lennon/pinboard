// Audio items: a dropped clip renders a waveform; the toolbar is chrome that appears only on
// interact and sits BELOW the item; every range is a region and every path into one is an
// undo entry; Back and Forward walk the range starts; play starts from the playhead, and the
// first end mark it reaches stops it without rewinding. Every test drops its own clip.
import { test, expect, dropFiles, interactItem, selectItem, holdAltOver, releaseAlt, firefoxBroken, waitForSavedBoard } from './fixture.mjs';
import { readFileSync } from 'node:fs';

// The fixture: a 2 s, 16-bit mono 8 kHz PCM WAV — a 440 Hz sine at ~70% for the first second,
// ~25% for the second, so the waveform has a visible shape. Regenerate with:
//   node -e 'const sr=8000,secs=2,n=sr*secs,d=Buffer.alloc(n*2);for(let i=0;i<n;i++){const a=i<n/2?0.7:0.25;d.writeInt16LE(Math.round(Math.sin(2*Math.PI*440*i/sr)*a*32767),i*2)}const h=Buffer.alloc(44);h.write("RIFF",0);h.writeUInt32LE(36+d.length,4);h.write("WAVE",8);h.write("fmt ",12);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(sr,24);h.writeUInt32LE(sr*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(d.length,40);require("fs").writeFileSync("test/fixtures/beep.wav",Buffer.concat([h,d]))'
const CLIP = { name: 'beep.wav', mimeType: 'audio/wav', buffer: readFileSync(new URL('../test/fixtures/beep.wav', import.meta.url)) };

const model = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'audio');
  return it ? { ranges: it.ranges, id: it.id, w: it.w, h: it.h } : null;
});
const audioEl = (page) => page.evaluate(() => { const a = document.querySelector('audio.item-audio-media'); return a ? { t: a.currentTime, paused: a.paused, ready: a.readyState, duration: a.duration } : null; });
const toolbar = (page) => page.locator('#floating .audio-toolbar');

// Drop the clip, wait for its metadata, return the item id.
async function dropClip(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CLIP], { x: 200, y: 150 });
  await page.waitForSelector('.item-audio-wrap', { timeout: 10000 });
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); return a && a.readyState >= 1; }, null, { timeout: 8000 });
  return (await model(page)).id;
}
// Drop the clip and INTERACT it: every interactive surface of an audio item is live only then.
async function dropInteractedClip(page, pinboard) {
  const id = await dropClip(page, pinboard);
  await interactItem(page, id);
  await expect(toolbar(page)).toBeVisible();
  return id;
}
// Seek by clicking the waveform at a fraction of its width (a real click, so autoplay is
// allowed afterwards), and wait for the element to land there.
// The click only seeks once wavesurfer is ready: it is created with `interact: false` and the
// view turns that on in its `ready` handler, where it also tags the shadow host
// `part="wave"`. Ready comes after the peaks decode — a later event than the element's
// metadata `dropClip` waits on, and under load (a capture spawning Chromium on the next
// worker) later than the toolbar's visibility too — so a click issued before it lands on a
// waveform that is not listening and the seek never happens. The attribute is the fact the
// click depends on, so wait on it, never on a clock.
async function scrubTo(page, frac) {
  await page.waitForFunction(() => !!document.querySelector('.item-audio-wrap [part="wave"]'), null, { timeout: 8000 });
  const b = await page.locator('.item-audio-wrap').boundingBox();
  await page.mouse.click(b.x + b.width * frac, b.y + b.height / 2);
  await page.waitForFunction((f) => { const a = document.querySelector('audio.item-audio-media'); return a && Math.abs(a.currentTime / a.duration - f) < 0.08; }, frac, { timeout: 5000 });
}
// Wait until the element reports paused (a stop or an end), whatever it was doing before.
const waitPaused = (page) => page.waitForFunction(() => document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
// Seek the element to a fraction of the clip without a click, and wait for it to land. Pressing
// Home puts a range's start handle exactly under the cursor, and a click there grabs the handle
// instead of scrubbing — so the END of a range is reached by a seek, never by a click.
async function seekTo(page, frac) {
  await page.evaluate((f) => { const a = document.querySelector('audio.item-audio-media'); a.currentTime = f * a.duration; }, frac);
  await page.waitForFunction((f) => { const a = document.querySelector('audio.item-audio-media'); return Math.abs(a.currentTime / a.duration - f) < 0.05; }, frac, { timeout: 4000 });
}
// Open a range by a click at one fraction and Home, then close it by a seek to another and End.
async function setRange(page, fromFrac, toFrac) {
  await scrubTo(page, fromFrac);
  await page.keyboard.press('Home');
  await seekTo(page, toFrac);
  await page.keyboard.press('End');
}
// The regions as they are drawn, in order: each one's body colour (inline, from the plugin)
// and its left grip's PAINTED colour (the computed background board.css gives it from
// --range-solid), read through wavesurfer's shadow root (Playwright's CSS pierces it).
const regionsDrawn = (page) => page.evaluate(() => {
  const host = document.querySelector('.item-audio-wrap [part="wave"]');
  return [...host.shadowRoot.querySelectorAll('[part~="region"]')].map((el) => {
    const h = el.querySelector('[part~="region-handle-left"]');
    return { body: el.style.backgroundColor, handle: h ? getComputedStyle(h).backgroundColor : null };
  });
});
// Wait until exactly n regions are drawn.
const waitRegions = (page, n) => page.waitForFunction((n) => document.querySelector('.item-audio-wrap [part="wave"]')?.shadowRoot.querySelectorAll('[part~="region"]').length === n, n, { timeout: 8000 });

test('a dropped audio file becomes an audio item with a waveform and metadata loaded', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an empty board
  // When a wav is dropped
  await dropClip(page, pinboard);
  // Then there is a hidden audio element with metadata, paused, marks 0/null, a 500x80 box, and wavesurfer drew a waveform
  const a = await audioEl(page);
  expect(a.ready).toBeGreaterThanOrEqual(1);
  expect(a.paused).toBe(true);
  expect(a.duration).toBeCloseTo(2, 1);
  expect(await model(page)).toMatchObject({ ranges: [], w: 500, h: 80 });
  // And wavesurfer painted its waveform (two stacked canvases in its shadow root: the wave and
  // the progress layer). The paint lands after the peaks decode — a later event than the
  // element's metadata under load — so wait on the canvases, never on a clock.
  await expect(page.locator('.item-audio-wrap canvas')).toHaveCount(2, { timeout: 8000 });
  expect(await page.locator('.item-audio-bar.on').count()).toBe(0);
});

test('the audio item persists to board.json as type audio with its src under pins/', async ({ page, pinboard }) => {
  // Given an empty board
  // When a wav is dropped and the save carrying it lands
  await dropClip(page, pinboard);
  // (Several saves follow a drop — the seeded tab, the item, the mount — so poll on the fact.)
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.some((i) => i.type === 'audio'), { timeout: 8000 }).toBe(true);
  // Then board.json holds an audio item referencing pins/
  const it = pinboard.savedBoard().tabs[0].items.find((i) => i.type === 'audio');
  expect(it.src).toMatch(/^pins\/.*\.wav$/);
  expect(it.ranges).toBeUndefined();
});

// The audio item's import size is the 500x80 strip, and the corner-grip double-click is the
// one-gesture way back to it after a resize — for an audio item as for any other.
test('double-clicking a corner grip after a resize restores the audio item to 500x80', async ({ page, pinboard }) => {
  // Given a dropped audio item, selected and resized larger by a grip drag
  const id = await dropClip(page, pinboard);
  await selectItem(page, id);
  const geom = () => page.evaluate((id) => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id); return { w: it.w, h: it.h }; }, id);
  const grip = () => page.locator(`.item[data-id="${id}"] [data-handle="se"]`).boundingBox();
  const g = await grip();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 150, g.y + g.height / 2 + 150, { steps: 6 });
  await page.mouse.up();
  const resized = await geom();
  expect(resized.w).toBeGreaterThan(500);
  // When the SE grip is double-clicked
  const g2 = await grip();
  await page.mouse.dblclick(g2.x + g2.width / 2, g2.y + g2.height / 2);
  // Then the box is the import strip again
  const reset = await geom();
  expect(reset.w).toBeCloseTo(500, 0);
  expect(reset.h).toBeCloseTo(80, 0);
});

test('a non-interacted audio item shows no toolbar', async ({ page, pinboard }) => {
  // Given an empty board
  // When a wav is dropped and nothing is interacted
  await dropClip(page, pinboard);
  // Then there is no audio toolbar anywhere on screen
  await expect(toolbar(page)).toHaveCount(0);
});

test('double-clicking an audio item shows the toolbar below the item', async ({ page, pinboard }) => {
  // Given a dropped audio item
  const id = await dropClip(page, pinboard);
  // When it is interacted by double-click
  await interactItem(page, id);
  // Then the toolbar is on screen and its top edge is at or below the item's bottom edge
  await expect(toolbar(page)).toBeVisible();
  const tb = await toolbar(page).boundingBox();
  const item = await page.locator(`.item[data-id="${id}"]`).boundingBox();
  expect(tb.y).toBeGreaterThanOrEqual(item.y + item.height - 1);
  expect(tb.x).toBeGreaterThanOrEqual(item.x - 1);
});

test('leaving interact removes the toolbar', async ({ page, pinboard }) => {
  // Given an interacted audio item with its toolbar
  await dropInteractedClip(page, pinboard);
  // When the empty board is clicked
  await page.mouse.click(20, 700);
  // Then the toolbar is gone
  await expect(toolbar(page)).toHaveCount(0);
});

test('a merely selected audio item shows no toolbar', async ({ page, pinboard }) => {
  // Given a dropped audio item
  const id = await dropClip(page, pinboard);
  // When it is selected by a single click on its shield
  await selectItem(page, id);
  // Then it is selected, not interacted, and there is no toolbar
  await expect(page.locator(`.item[data-id="${id}"]`)).toHaveClass(/selected/);
  await expect(toolbar(page)).toHaveCount(0);
});

test('the range is a translucent tint distinct from the playhead', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range 0.5..1.0
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.25);
  await page.keyboard.press('Home');
  await scrubTo(page, 0.5);
  await page.keyboard.press('End');
  // The range is painted by wavesurfer once its waveform is ready, which can land after the
  // keys under load — wait on the range itself, never on a clock.
  const regionInShadow = () => page.locator('.item-audio-wrap [part="wave"]').locator('[part~="region"]').first();
  await expect(regionInShadow()).toHaveCount(1);
  // When the painted colours are read off the screen
  const c = await page.evaluate(() => {
    // wavesurfer renders inside a shadow root; the view tags its host part="wave".
    const sr = document.querySelector('.item-audio-wrap [part="wave"]').shadowRoot;
    const body = sr.querySelector('[part~="region"]');
    const l = sr.querySelector('[part~="region-handle-left"]');
    const root = getComputedStyle(document.documentElement);
    return {
      region: getComputedStyle(body).backgroundColor,
      handle: getComputedStyle(l).backgroundColor,
      accent: root.getPropertyValue('--accent').trim(),
      range1: root.getPropertyValue('--range-1').trim(),
    };
  });
  // Then the range body is translucent (the waveform shows through) and neither it nor its
  // grip is the playhead's colour: the playhead is the one line the eye must find, and a
  // range sharing its colour vanished against it. The grip is painted in its range's own colour.
  const m = /rgba?\(([^)]+)\)/.exec(c.region);
  expect(m, 'region background is a colour').not.toBeNull();
  const parts = m[1].split(',').map((x) => parseFloat(x));
  expect(parts.length === 4 ? parts[3] : 1).toBeLessThan(0.5);
  expect(c.region).not.toBe(c.accent);
  expect(c.handle).toBe(rgbOf(c.range1));
  expect(c.handle).not.toBe(rgbOf(c.accent));
});

test('a region handle is a 4px line the waveform\'s full height, under the resize cursor', async ({ page, pinboard }) => {
  // Given an interacted audio item with one closed range
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.75);
  await waitRegions(page, 1);
  // When the left handle's painted style, its box and its cursor are read
  const grip = await page.evaluate(() => {
    const sr = document.querySelector('.item-audio-wrap [part="wave"]').shadowRoot;
    const l = sr.querySelector('[part~="region-handle-left"]');
    const cs = getComputedStyle(l);
    const region = sr.querySelector('[part~="region"]').getBoundingClientRect();
    const b = l.getBoundingClientRect();
    return { bg: cs.backgroundColor, bw: cs.borderLeftWidth, cursor: cs.cursor, w: b.width, h: b.height, regionH: region.height };
  });
  // Then it is a 4px painted line (no border) the full height of its region, under the resize cursor
  expect(grip.bg).not.toBe('rgba(0, 0, 0, 0)');
  expect(grip.bw).toBe('0px');
  expect(grip.w).toBe(4);
  expect(grip.h).toBe(grip.regionH);
  expect(grip.cursor).toBe('ew-resize');
});

test('a region handle brightens under the pointer', async ({ page, pinboard }) => {
  // Given an interacted audio item with one closed range, the pointer parked well away from it
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.75);
  await waitRegions(page, 1);
  const filter = () => page.evaluate(() => getComputedStyle(document.querySelector('.item-audio-wrap [part="wave"]').shadowRoot.querySelector('[part~="region-handle-left"]')).filter);
  await page.mouse.move(5, 5);
  await expect.poll(filter).toBe('none');
  // When the pointer is moved onto the left handle
  const h = await page.locator('.item-audio-wrap [part~="region-handle-left"]').first().boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  // Then the handle's filter becomes a brightening — it brightens on hover
  await expect.poll(filter).toMatch(/^brightness\((1\.\d+)\)$/);
});

function rgbOf(css) {
  const m = /#([0-9a-f]{6})/i.exec(css.trim());
  if (!m) return css.trim();
  const n = parseInt(m[1], 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

test('a merely selected audio item shows no mini toolbar', async ({ page, pinboard }) => {
  // Given a board holding one audio item
  const id = await dropClip(page, pinboard);
  // When it is single-clicked (selected, shield still up)
  await selectItem(page, id);
  // Then there is no toolbar — selection is for positioning and deletion, never for chrome
  await expect(toolbar(page)).toHaveCount(0);
});

test('holding Alt over an audio item shows its mini toolbar', async ({ page, pinboard }) => {
  // Given a board holding one audio item
  const id = await dropClip(page, pinboard);
  // When Alt is held and the pointer moves over it
  await holdAltOver(page, id);
  // Then the toolbar is up — INTERACT is INTERACT, however it was entered
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/\binteract\b/);
  await expect(toolbar(page)).toHaveCount(1);
  await releaseAlt(page);
});

test('with Alt held, moving from the audio item down onto its mini toolbar keeps it in INTERACT', async ({ page, pinboard }) => {
  // Given an audio item under a held Alt, its toolbar up below it, nothing selected (a drop
  // selects what it dropped, and "selected + Alt → interacted" would keep it interacted anywhere)
  const id = await dropClip(page, pinboard);
  await page.mouse.click(60, 60);
  await expect(page.locator('.item.selected')).toHaveCount(0);
  const box = await page.locator('.item[data-id="' + id + '"]').boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(toolbar(page)).toHaveCount(1);
  // When the pointer moves down onto the toolbar — below the item, in the chrome layer
  const bar = await toolbar(page).boundingBox();
  expect(bar.y).toBeGreaterThanOrEqual(box.y + box.height - 1);
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  // Then the item is still in INTERACT and the toolbar is still up — the bar is in its hit area
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/\binteract\b/);
  await expect(toolbar(page)).toHaveCount(1);
  // And moving off both drops it
  await page.mouse.move(60, 60);
  await expect(page.locator('.item[data-id="' + id + '"]')).not.toHaveClass(/\binteract\b/);
  await expect(toolbar(page)).toHaveCount(0);
  await page.keyboard.up('Alt');
});

test('with Alt held over an audio item, a press reaches the waveform: the board neither selects nor drags it', async ({ page, pinboard }) => {
  // Given an audio item, nothing selected, Alt held with the pointer over it (so it is interacted)
  const id = await dropClip(page, pinboard);
  await page.mouse.click(60, 60);
  await expect(page.locator('.item.selected')).toHaveCount(0);
  const w = page.locator('.item[data-id="' + id + '"]');
  const before = await w.boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await expect(w).toHaveClass(/\binteract\b/);
  // When the waveform is pressed and dragged — a scrub, a content gesture on an interacted item
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 80, before.y + before.height / 2, { steps: 4 });
  await page.mouse.up();
  // Then the item has not moved and was not selected
  const after = await w.boundingBox();
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);
  await expect(w).not.toHaveClass(/\bselected\b/);
  await page.keyboard.up('Alt');
});

test('releasing Alt over an audio item hides its mini toolbar', async ({ page, pinboard }) => {
  // Given an audio item in INTERACT under a held Alt, its toolbar up
  const id = await dropClip(page, pinboard);
  await holdAltOver(page, id);
  await expect(toolbar(page)).toHaveCount(1);
  // When Alt is released
  await releaseAlt(page);
  // Then the toolbar is gone with the hover — the item was INTERACT, not sticky
  await expect(toolbar(page)).toHaveCount(0);
  await expect(page.locator('.item[data-id="' + id + '"]')).not.toHaveClass(/\binteract\b/);
});

test('Home on a merely selected audio item does nothing', async ({ page, pinboard }) => {
  // Given a selected (not interacted) audio item with the playhead at 1s
  const id = await dropClip(page, pinboard);
  await page.evaluate(() => { const a = document.querySelector('audio.item-audio-media'); a.currentTime = 1; });
  await page.waitForFunction(() => Math.abs(document.querySelector('audio.item-audio-media').currentTime - 1) < 0.05);
  await selectItem(page, id);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then no range was opened
  expect((await model(page)).ranges).toEqual([]);
});

test('Home on an interacted audio item opens a range at the playhead', async ({ page, pinboard }) => {
  // Given an interacted audio item scrubbed to 1s
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.5);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then one range is open, starting at the playhead
  const m = await model(page);
  expect(m.ranges.length).toBe(1);
  expect(m.ranges[0].start).toBeGreaterThan(0.85);
  expect(m.ranges[0].start).toBeLessThan(1.15);
  expect(m.ranges[0].end).toBeNull();
});

test('End on an interacted audio item closes the newest open range at the playhead', async ({ page, pinboard }) => {
  // Given an interacted audio item with an open range at 0.5s, the playhead seeked to 1.5s
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.25);
  await page.keyboard.press('Home');
  await seekTo(page, 0.75);
  // When End is pressed
  await page.keyboard.press('End');
  // Then the range is closed at the playhead
  const m = await model(page);
  expect(m.ranges[0].end).toBeGreaterThan(1.35);
  expect(m.ranges[0].end).toBeLessThan(1.65);
});

test('End with no open range changes nothing', async ({ page, pinboard }) => {
  // Given an interacted audio item with no ranges, scrubbed to 1.5s
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.75);
  // When End is pressed
  await page.keyboard.press('End');
  // Then there is still no range
  expect((await model(page)).ranges).toEqual([]);
});

test('Shift+Home on an interacted audio item removes every range', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range 0.5..1.5
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.75);
  await waitRegions(page, 1);
  // When Shift+Home is pressed
  await page.keyboard.press('Shift+Home');
  // Then there are none, on the model and on the waveform
  expect((await model(page)).ranges).toEqual([]);
  await waitRegions(page, 0);
});

test('the open button opens a range and one undo removes it', async ({ page, pinboard }) => {
  // Given an interacted audio item scrubbed to 1s
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.5);
  // When the open button is clicked
  await toolbar(page).locator('.audio-tb-open').click();
  // Then one range is open at the playhead
  expect((await model(page)).ranges.length).toBe(1);
  expect((await model(page)).ranges[0].start).toBeGreaterThan(0.85);
  // And one undo removes it. Board undo is unreachable while an item is interacted
  // (the item owns the keyboard), so leave interact first — Escape, which also clears the
  // selection; undo is an always binding and needs no selection.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  expect((await model(page)).ranges).toEqual([]);
});

test('play starts from a scrubbed position even with a range set', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range 0.5s..1.0s and the playhead scrubbed to 0.2s —
  // BEFORE the range, so play is not already at or past the end mark
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.5);
  await scrubTo(page, 0.1);
  // When play is pressed
  await toolbar(page).locator('.audio-tb-btn[title="Play"]').click();
  // Then it is playing from the scrubbed position, not from the start mark
  await page.waitForFunction(() => !document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
  const a = await audioEl(page);
  expect(a.t).toBeGreaterThanOrEqual(0.15);
  expect(a.t).toBeLessThan(0.45);
  await page.evaluate(() => document.querySelector('audio.item-audio-media').pause());
});

test('the play button toggles: a second press pauses', async ({ page, pinboard }) => {
  // Given an interacted audio item, playing, with the button reading Pause
  await dropInteractedClip(page, pinboard);
  await toolbar(page).locator('.audio-tb-btn[title="Play"]').click();
  await page.waitForFunction(() => !document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
  await expect(toolbar(page).locator('.audio-tb-play')).toHaveAttribute('title', 'Pause');
  // When the same button is pressed again
  await toolbar(page).locator('.audio-tb-play').click();
  // Then it is paused and the button reads Play again
  await expect.poll(async () => (await audioEl(page)).paused).toBe(true);
  await expect(toolbar(page).locator('.audio-tb-play')).toHaveAttribute('title', 'Play');
});

test('Back while paused moves the playhead to the previous range start and stays paused', async ({ page, pinboard }) => {
  // Given an interacted, paused audio item with a range starting at 1s and the playhead at 1.8
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.5);
  await page.keyboard.press('Home');
  await scrubTo(page, 0.9);
  // When the Back button is pressed
  await toolbar(page).locator('.audio-tb-back').click();
  // Then the playhead is on the range start and nothing is playing — Back is a seek only
  await expect.poll(async () => (await audioEl(page)).t, { timeout: 4000 }).toBeCloseTo(1.0, 1);
  const a = await audioEl(page);
  expect(a.paused).toBe(true);
});

// The end mark stops EVERY play, not only one that followed a Back: pressing play from
// inside the range runs to the end mark and stops there.
test('play from inside a range stops at the end mark', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range 0.5s..1.0s (25%..50% of the 2s clip), playhead
  // scrubbed to 0.6s — inside the range
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.5);
  await scrubTo(page, 0.3);
  // When play is pressed — a plain play, no Back
  await toolbar(page).locator('.audio-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
  // Then it plays from where the playhead was, and stops AT the end mark — not before it,
  // not past it, and not rewound to the start
  await waitPaused(page);
  const a = await audioEl(page);
  expect(a.paused).toBe(true);
  expect(a.t).toBeGreaterThanOrEqual(0.95);
  expect(a.t).toBeLessThan(1.1);
});

test('Back while playing keeps playing and still stops at the end mark', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range 0.5s..1.0s, playing from inside the range
  // (0.6s: the end mark stops every play, so a play from past it would stop at once)
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.5);
  await scrubTo(page, 0.3);
  await toolbar(page).locator('.audio-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
  // When the Back button is pressed
  await toolbar(page).locator('.audio-tb-back').click();
  // Then it is still playing, from the range start — Back did not change the play state
  await expect.poll(async () => (await audioEl(page)).t, { timeout: 4000 }).toBeGreaterThanOrEqual(0.45);
  const mid = await audioEl(page);
  expect(mid.paused).toBe(false);
  expect(mid.t).toBeLessThan(0.7);
  // And the end-stop is still armed: run the playhead to just before the end mark and it
  // stops there — not rewound. (0.95, not 0.99: the stop window is the mark's last 20ms, and
  // a seek that lands INSIDE it is a play from the mark, which plays on.)
  await page.evaluate(() => { document.querySelector('audio.item-audio-media').currentTime = 0.95; });
  await waitPaused(page);
  // And it stopped AT the end mark — not rewound — Back kept the end-stop armed
  const a = await audioEl(page);
  expect(a.paused).toBe(true);
  expect(a.t).toBeGreaterThanOrEqual(0.9);
  expect(a.t).toBeLessThan(1.1);
});

// ---------- the end mark is where playback stops, never a cage ----------

test('a play from past the end mark plays on to the clip end', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item with a range 0.5s..1.0s, the playhead parked at 1.5, past the mark
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.5);
  await scrubTo(page, 0.75);
  // When the play button is pressed
  await toolbar(page).locator('.audio-tb-play').click();
  // Then it plays, and the end mark never stops it: the clip runs to its end
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); return !a.paused && a.currentTime >= 1.5; }, null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelector('audio.item-audio-media').ended, null, { timeout: 8000 });
  expect((await audioEl(page)).paused).toBe(true);
});

test('a clip with a range opens at the first range\'s start', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a board holding an audio item with one range 0.5..1
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'a1', type: 'audio', src: `pins/${CLIP.name}`, x: 200, y: 150, w: 500, h: 80, rotation: 0, ranges: [{ start: 0.5, end: 1 }] }] }]);
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', CLIP.name), CLIP.buffer);
  // When the page loads
  await pinboard.openPage();
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); return a && a.readyState >= 1; }, null, { timeout: 8000 });
  // Then the playhead is at the range start, paused, and the range is drawn as one region
  await page.waitForFunction(() => Math.abs(document.querySelector('audio.item-audio-media').currentTime - 0.5) < 0.05, null, { timeout: 4000 });
  await waitRegions(page, 1);
  const a = await audioEl(page);
  expect(a.paused).toBe(true);
});

test('a region-handle drag rewrites the range and one undo restores it', async ({ page, pinboard }) => {
  // Given an interacted audio item with an open range at 0.5
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.25);
  await page.keyboard.press('Home');
  await waitRegions(page, 1);
  const before = await model(page);
  const t0 = (await audioEl(page)).t;
  // When the region's start handle is dragged right by a quarter of the waveform
  const wrap = await page.locator('.item-audio-wrap').boundingBox();
  // (wavesurfer renders in an open shadow root, which Playwright's CSS pierces; the `part`
  // attribute carries two tokens, so match the token, not the whole string)
  const handle = await page.locator('.item-audio-wrap [part~="region-handle-left"]').first().boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(wrap.x + wrap.width * 0.6, handle.y + handle.height / 2, { steps: 6 });
  await page.mouse.up();
  // Then the range start moved to near 60% of the clip, and the playhead stayed where it was:
  // a handle is the one place a drag resizes rather than scrubs
  const after = await model(page);
  expect(after.ranges[0].start).toBeGreaterThan(before.ranges[0].start + 0.5);
  expect(after.ranges[0].end).toBeNull();
  expect((await audioEl(page)).t).toBeCloseTo(t0, 2);
  // And one undo puts it back (after leaving interact — the item owns the keyboard while interacted)
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  expect((await model(page)).ranges[0].start).toBeCloseTo(before.ranges[0].start, 2);
});

// The range's body is transparent to the pointer: only its handles are grabbable. A drag that
// starts INSIDE the range is a scrub like any other — it was swallowed by the region element
// before, which sat above the waveform with pointer-events:all.
test('a drag starting inside the range moves the playhead and leaves the marks alone', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range from 25% to 75% of the clip
  await dropInteractedClip(page, pinboard);
  await setRange(page, 0.25, 0.75);
  await waitRegions(page, 1);
  const before = await model(page);
  // When the pointer presses inside the range at 40% and drags to 60%
  const wrap = await page.locator('.item-audio-wrap').boundingBox();
  const y = wrap.y + wrap.height / 2;
  await page.mouse.move(wrap.x + wrap.width * 0.4, y);
  await page.mouse.down();
  await page.mouse.move(wrap.x + wrap.width * 0.6, y, { steps: 6 });
  await page.mouse.up();
  // Then the playhead followed the drag to about 60% — wavesurfer applies a paused drag's
  // seek after a 200ms debounce, so wait on the position, never on a clock
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); const f = a.currentTime / a.duration; return f > 0.5 && f < 0.7; }, null, { timeout: 5000 });
  // And the range did not move: the drag was a scrub, not a resize
  expect((await model(page)).ranges).toEqual(before.ranges);
});

// ---------- the range's length label ----------
// The range shows end minus start as a dark translucent pill at its bottom-right, in the
// toolbar's own time format. The label lives in wavesurfer's shadow root; Playwright's CSS
// pierces it, and `part` carries two tokens, so match the token.
const rangeLabel = (page) => page.locator('.item-audio-wrap [part="wave"] [part~="region-content"]').first();
// The shared setRange opens and closes the range; this also waits for it to be painted,
// which lands after the waveform decodes, under load.
async function setRangeAndWait(page, fromFrac, toFrac) {
  await setRange(page, fromFrac, toFrac);
  await waitRegions(page, 1);
}
const fmt = (t) => { const s = Math.max(0, t); const m = Math.floor(s / 60); const sec = s % 60; return `${m}:${sec.toFixed(1).padStart(4, '0')}`; };

test('the range shows its length as a dark label at its bottom-right', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range from 25% to 75% of the clip
  await dropInteractedClip(page, pinboard);
  await setRangeAndWait(page, 0.25, 0.75);
  const { start, end } = (await model(page)).ranges[0];
  // When the label and its range are measured on screen
  await expect(rangeLabel(page)).toHaveCount(1);
  const lbl = await rangeLabel(page).evaluate((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { text: el.textContent, x: r.x, y: r.y, w: r.width, h: r.height, bg: cs.backgroundColor, display: cs.display }; });
  const reg = await page.locator('.item-audio-wrap [part~="region"]').first().evaluate((el) => el.getBoundingClientRect().toJSON());
  // Then it reads end minus start in the toolbar's format
  expect(lbl.text).toBe(fmt(end - start));
  // And it sits inside the range at its bottom-right corner, within a few pixels
  expect(lbl.x).toBeGreaterThanOrEqual(reg.x);
  expect(lbl.x + lbl.w).toBeLessThanOrEqual(reg.x + reg.width);
  expect(lbl.y + lbl.h).toBeLessThanOrEqual(reg.y + reg.height);
  expect(reg.x + reg.width - (lbl.x + lbl.w)).toBeLessThan(8);
  expect(reg.y + reg.height - (lbl.y + lbl.h)).toBeLessThan(8);
  // And it is dark and translucent
  expect(lbl.bg).toMatch(/^rgba\(0, 0, 0, 0\.\d+\)$/);
});

test('a handle drag updates the range label live, before the drag ends', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range from 25% to 75%, and its label's text
  await dropInteractedClip(page, pinboard);
  await setRangeAndWait(page, 0.25, 0.75);
  const before = await rangeLabel(page).textContent();
  // When the end handle is dragged left to the middle of the waveform — and NOT yet released
  const wrap = await page.locator('.item-audio-wrap').boundingBox();
  const handle = await page.locator('.item-audio-wrap [part~="region-handle-right"]').first().boundingBox();
  const y = handle.y + handle.height / 2;
  await page.mouse.move(handle.x + handle.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(wrap.x + wrap.width * 0.5, y, { steps: 6 });
  // Then the label already changed mid-drag: the number follows the handle, not the release
  await expect(rangeLabel(page)).not.toHaveText(before);
  await page.mouse.up();
  // And after release the label reads exactly the model's end minus start
  const { start, end } = (await model(page)).ranges[0];
  await expect(rangeLabel(page)).toHaveText(fmt(end - start));
});

test('a range too narrow for its label hides the label', async ({ page, pinboard }) => {
  // Given an interacted audio item with a range 120ms wide: 30px of the 500px waveform, narrower than the pill
  const id = await dropInteractedClip(page, pinboard);
  await page.evaluate((i) => document.getElementById('app').__pinboard.board.views.get(i).setRanges([{ start: 1, end: 1.12 }], 'test range'), id);
  await expect(page.locator('.item-audio-wrap [part~="region"]').first()).toHaveCount(1);
  // When the label's display is read after layout (poll: the view fits the label a frame or two
  // after the range is attached)
  await expect(rangeLabel(page)).toHaveCount(1);
  await expect.poll(async () => rangeLabel(page).evaluate((el) => getComputedStyle(el).display), { timeout: 4000 }).toBe('none');
  const display = await rangeLabel(page).evaluate((el) => getComputedStyle(el).display);
  // Then it is not shown: a pill wider than its range would cover waveform it does not describe
  expect(display).toBe('none');
});

test('an open range shows no length label', async ({ page, pinboard }) => {
  // Given an interacted audio item with one open range
  await dropInteractedClip(page, pinboard);
  await scrubTo(page, 0.5);
  await page.keyboard.press('Home');
  await waitRegions(page, 1);
  // When the shadow root is searched for a label element
  const n = await rangeLabel(page).count();
  // Then there is none: an open-ended range has no length to show
  expect(n).toBe(0);
});

test('a file the browser cannot decode falls back to a flat bar, and the same element still plays', async ({ page, pinboard }) => {
  // Given an interacted audio item, tagged so the same element can be recognised
  const id = await dropInteractedClip(page, pinboard);
  await page.evaluate(() => { document.querySelector('audio.item-audio-media').dataset.probe = 'same'; });
  // When the view enters its fallback (the door a decode error opens)
  await page.evaluate((i) => document.getElementById('app').__pinboard.board.views.get(i).fail(), id);
  // Then the waveform is gone, the flat bar is on, and it is the same element — still loaded, still playable
  await expect(page.locator('.item-audio-bar.on')).toHaveCount(1);
  expect(await page.locator('.item-audio-wrap canvas').count()).toBe(0);
  const a = await page.evaluate(() => { const x = document.querySelector('audio.item-audio-media'); return { probe: x.dataset.probe, ready: x.readyState }; });
  expect(a.probe).toBe('same');
  expect(a.ready).toBeGreaterThanOrEqual(1);
  await toolbar(page).locator('.audio-tb-btn[title="Play"]').click();
  await page.waitForFunction(() => !document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
});

test('a press-drag on the flat bar seeks the playhead', async ({ page, pinboard }) => {
  // Given an interacted audio item in the flat-bar fallback
  const id = await dropInteractedClip(page, pinboard);
  await page.evaluate((i) => document.getElementById('app').__pinboard.board.views.get(i).fail(), id);
  // When the bar is pressed at three quarters of its width
  const bar = await page.locator('.item-audio-bar').boundingBox();
  await page.mouse.click(bar.x + bar.width * 0.75, bar.y + bar.height / 2);
  // Then the playhead is at three quarters of the clip
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); return Math.abs(a.currentTime / a.duration - 0.75) < 0.08; }, null, { timeout: 5000 });
  expect((await audioEl(page)).t).toBeGreaterThan(1.35);
});

test('the waveform takes its colours from the theme and follows a theme change', async ({ page, pinboard }) => {
  // Given a dark board with an interacted audio item and a start mark (so the region is drawn)
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await dropFiles(page, [CLIP], { x: 200, y: 150 });
  await page.waitForSelector('.item-audio-wrap', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('audio.item-audio-media')?.readyState >= 1, null, { timeout: 8000 });
  const id = (await model(page)).id;
  await interactItem(page, id);
  await scrubTo(page, 0.25);
  await page.keyboard.press('Home');
  await scrubTo(page, 0.75);
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sonokai', null, { timeout: 4000 });
  const regionBg = () => page.evaluate(() => { const w = document.querySelector('.item-audio-wrap'); const host = [...w.children].find((c) => c.shadowRoot); return getComputedStyle(host.shadowRoot.querySelector('[part~="region"]')).backgroundColor; });
  const handleColor = () => page.evaluate(() => { const w = document.querySelector('.item-audio-wrap'); const host = [...w.children].find((c) => c.shadowRoot); return getComputedStyle(host.shadowRoot.querySelector('[part~="region-handle-left"]')).borderLeftColor; });
  // The region is drawn once the waveform has decoded — under load that is after the mark is
  // in the model — so wait on the element, never on a clock.
  await page.waitForFunction(() => { const w = document.querySelector('.item-audio-wrap'); const host = [...w.children].find((c) => c.shadowRoot); return !!host?.shadowRoot?.querySelector('[part~="region"]'); }, null, { timeout: 8000 });
  const before = await regionBg();
  const handleBefore = await handleColor();
  // When the mode is flipped to light
  await page.click('.mode-btn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  // Then the region's colour changed with it, and so did the handles' — both are theme colours
  // read live through the wrap's variables, never re-applied by the view
  await expect.poll(regionBg, { timeout: 4000 }).not.toBe(before);
  await expect.poll(handleColor, { timeout: 4000 }).not.toBe(handleBefore);
});

// ---------- several ranges: Back and Forward walk the starts, each range its own colour ----------

// An interacted clip with three CLOSED ranges starting at 0.4, 1.0 and 1.6 (each 0.2s long),
// seeded through the view so the playhead is free to be parked anywhere. The regions are
// redrawn on the write; wait for them so a test never reads the waveform mid-redraw.
async function dropInteractedWithThree(page, pinboard) {
  const id = await dropInteractedClip(page, pinboard);
  await page.evaluate((id) => {
    document.getElementById('app').__pinboard.board.views.get(id).setRanges([{ start: 0.4, end: 0.6 }, { start: 1.0, end: 1.2 }, { start: 1.6, end: 1.8 }], 'test ranges');
  }, id);
  await waitRegions(page, 3);
  return id;
}
// Wait until the playhead is within 50ms of t.
const waitAt = (page, t) => page.waitForFunction((t) => Math.abs(document.querySelector('audio.item-audio-media').currentTime - t) < 0.05, t, { timeout: 4000 });
// Park the playhead at t by a seek, without a click (a handle may sit under the cursor).
async function parkAt(page, t) {
  await page.evaluate((t) => { document.querySelector('audio.item-audio-media').currentTime = t; }, t);
  await waitAt(page, t);
}
const rangesOf = async (page) => (await model(page)).ranges;

test('Back walks to the nearest start strictly before the playhead, then to 0', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges starting at 0.4, 1.0 and 1.6, the playhead parked at 1.4
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 1.4);
  // When Back is pressed three times
  await toolbar(page).locator('.audio-tb-back').click();
  await waitAt(page, 1.0);
  await toolbar(page).locator('.audio-tb-back').click();
  await waitAt(page, 0.4);
  await toolbar(page).locator('.audio-tb-back').click();
  // Then it walked 1.0, 0.4, and then to 0 — the start of the item, past the first range
  await waitAt(page, 0);
  expect((await audioEl(page)).paused).toBe(true);
});

test('Forward walks to the nearest start strictly after the playhead, then to the file end', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges starting at 0.4, 1.0 and 1.6, the playhead parked at 0.7
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 0.7);
  // When Forward is pressed three times
  await toolbar(page).locator('.audio-tb-forward').click();
  await waitAt(page, 1.0);
  await toolbar(page).locator('.audio-tb-forward').click();
  await waitAt(page, 1.6);
  await toolbar(page).locator('.audio-tb-forward').click();
  // Then it walked 1.0, 1.6, and then to the FILE's end — no range start lies past 1.6
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); return a.currentTime > a.duration - 0.1; }, null, { timeout: 4000 });
  expect((await audioEl(page)).paused).toBe(true);
});

test('Back from ON a start goes to the previous start, never the same one', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges starting at 0.4, 1.0 and 1.6, the playhead ON 1.0
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 1.0);
  // When Back is pressed
  await toolbar(page).locator('.audio-tb-back').click();
  // Then it lands on 0.4, not on 1.0 again
  await waitAt(page, 0.4);
  expect((await audioEl(page)).t).toBeCloseTo(0.4, 1);
});

test('Forward from ON a start goes to the next start, never the same one', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges starting at 0.4, 1.0 and 1.6, the playhead ON 1.0
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 1.0);
  // When Forward is pressed
  await toolbar(page).locator('.audio-tb-forward').click();
  // Then it lands on 1.6, not on 1.0 again
  await waitAt(page, 1.6);
  expect((await audioEl(page)).t).toBeCloseTo(1.6, 1);
});

test('each range is drawn as its own region, coloured in turn from the theme palette', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges
  await dropInteractedWithThree(page, pinboard);
  // When the regions' colours are read through the shadow root, and the theme's first three
  // range colours beside them (resolved to rgba as the view does, at the body's 30% alpha)
  const drawn = await regionsDrawn(page);
  const want = await page.evaluate(() => {
    const hex = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
    const rgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    return [1, 2, 3].map((i) => rgb(hex(`--range-${i}`)));
  });
  // Then there are three regions, each handle solid in its own colour and each body the same
  // colour at 30% — in palette order, and all distinct
  expect(drawn.length).toBe(3);
  // The view writes the body "rgba(r, g, b, a)" with spaces and the browser hands the grip
  // back as "rgb(r, g, b)". Compare without the spaces, in the browser's own form.
  const compact = (c) => c.replace(/\s+/g, '').replace(/,1\)$/, ')');
  for (const [i, d] of drawn.entries()) {
    const [r, g, b] = want[i];
    expect(compact(d.handle)).toBe(`rgb(${r},${g},${b})`);
    expect(compact(d.body)).toBe(`rgba(${r},${g},${b},0.3)`);
  }
  expect(new Set(drawn.map((d) => d.handle)).size).toBe(3);
});

test('the seventh range takes the first colour again', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given seven ranges
  const id = await dropInteractedClip(page, pinboard);
  await page.evaluate((id) => {
    document.getElementById('app').__pinboard.board.views.get(id).setRanges([0.1, 0.3, 0.5, 0.7, 0.9, 1.1, 1.3].map((t) => ({ start: t, end: t + 0.1 })), 'test ranges');
  }, id);
  await waitRegions(page, 7);
  // When the first and seventh regions' colours are read
  const drawn = await regionsDrawn(page);
  // Then they are the same colour — the palette rotates by index mod 6 — and the sixth differs
  expect(drawn[6].handle).toBe(drawn[0].handle);
  expect(drawn[5].handle).not.toBe(drawn[0].handle);
});

test('the regions\' colours follow a theme change', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a dark board with three ranges
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await dropFiles(page, [CLIP], { x: 200, y: 150 });
  await page.waitForSelector('.item-audio-wrap', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('audio.item-audio-media')?.readyState >= 1, null, { timeout: 8000 });
  const id = (await model(page)).id;
  await interactItem(page, id);
  await page.evaluate((id) => { document.getElementById('app').__pinboard.board.views.get(id).setRanges([{ start: 0.4, end: 0.6 }, { start: 1.0, end: 1.2 }], 'test ranges'); }, id);
  await waitRegions(page, 2);
  const before = await regionsDrawn(page);
  // When the mode is flipped to light
  await page.click('.mode-btn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  // Then both regions' bodies and handles changed with the theme — the palette is the theme's
  await expect.poll(async () => JSON.stringify(regionsDrawn(page)), { timeout: 4000 }).not.toBe(JSON.stringify(before));
});

test('Home beside existing ranges adds one and changes none of them', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges, the playhead at 1.4
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 1.4);
  // When Home is pressed
  await page.keyboard.press('Home');
  // Then a fourth range is open at 1.4, and the three are exactly as they were
  expect(await rangesOf(page)).toEqual([{ start: 0.4, end: 0.6 }, { start: 1.0, end: 1.2 }, { start: 1.6, end: 1.8 }, { start: 1.4, end: null }]);
  await waitRegions(page, 4);
});

test('End closes the newest open range and leaves the others alone', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three closed ranges and a fourth, open at 1.4, the playhead moved on to 1.7
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 1.4);
  await page.keyboard.press('Home');
  await parkAt(page, 1.7);
  // When End is pressed
  await page.keyboard.press('End');
  // Then the open one is closed at 1.7 — overlapping the range that starts at 1.6 — and the rest are untouched
  expect(await rangesOf(page)).toEqual([{ start: 0.4, end: 0.6 }, { start: 1.0, end: 1.2 }, { start: 1.6, end: 1.8 }, { start: 1.4, end: 1.7 }]);
});

test('Shift+End removes only the range at the playhead', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges, the playhead inside the middle one at 1.1
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 1.1);
  // When Shift+End is pressed
  await page.keyboard.press('Shift+End');
  // Then only the middle range is gone, on the model and on the waveform
  expect(await rangesOf(page)).toEqual([{ start: 0.4, end: 0.6 }, { start: 1.6, end: 1.8 }]);
  await waitRegions(page, 2);
});

test('dragging the SECOND range\'s end handle moves that range only, and one undo restores it', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges, and the saved board as it is now
  await dropInteractedWithThree(page, pinboard);
  // When the second region's end handle is dragged right, to about 1.5 seconds (75% of the clip)
  const wrap = await page.locator('.item-audio-wrap').boundingBox();
  const handle = await page.locator('.item-audio-wrap [part~="region"] [part~="region-handle-right"]').nth(1).boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(wrap.x + wrap.width * 0.75, handle.y + handle.height / 2, { steps: 6 });
  await page.mouse.up();
  // Then the second range's end is near 1.5, and the other two are exactly as they were
  await expect.poll(async () => (await rangesOf(page))[1].end, { timeout: 4000 }).toBeGreaterThan(1.35);
  const ranges = await rangesOf(page);
  expect(ranges[0]).toEqual({ start: 0.4, end: 0.6 });
  expect(ranges[2]).toEqual({ start: 1.6, end: 1.8 });
  // And one undo restores the whole drag
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await rangesOf(page))[1].end, { timeout: 4000 }).toBeCloseTo(1.2, 1);
});

test('play from before two ranges stops at the FIRST end mark it reaches', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges, playing from 0.2 — before all of them
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 0.2);
  await toolbar(page).locator('.audio-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
  // When the playhead runs up to the first range's end
  await waitPaused(page);
  // Then it stopped at 0.6, the first end mark — not at the later ones
  const a = await audioEl(page);
  expect(a.t).toBeGreaterThanOrEqual(0.55);
  expect(a.t).toBeLessThan(0.75);
});

test('a play from past the first end mark stops at the NEXT end mark', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges, playing from 0.8 — past the first end, before the second
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 0.8);
  await toolbar(page).locator('.audio-tb-play').click();
  await page.waitForFunction(() => !document.querySelector('audio.item-audio-media').paused, null, { timeout: 6000 });
  // When the playhead runs up to the second range's end
  await waitPaused(page);
  // Then it stopped at 1.2 — the second end mark, not the first one behind it
  const a = await audioEl(page);
  expect(a.t).toBeGreaterThanOrEqual(1.15);
  expect(a.t).toBeLessThan(1.35);
});

test('a play from past the LAST end mark runs to the clip end', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given three ranges whose last end is 1.8, the playhead parked at 1.85
  await dropInteractedWithThree(page, pinboard);
  await parkAt(page, 1.85);
  // When the play button is pressed
  await toolbar(page).locator('.audio-tb-play').click();
  // Then it plays, and no end mark stops it: the clip runs to its end
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); return !a.paused && a.currentTime >= 1.85; }, null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelector('audio.item-audio-media').ended, null, { timeout: 8000 });
  expect((await audioEl(page)).paused).toBe(true);
});

test('a board saved with the old start and end fields loses them on its first save', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a board whose audio item still carries the old single-mark fields, and the file in pins/
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'a1', type: 'audio', src: `pins/${CLIP.name}`, x: 200, y: 150, w: 500, h: 80, rotation: 0, start: 0.5, end: 1 }] }]);
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', CLIP.name), CLIP.buffer);
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  await pinboard.openPage();
  await page.waitForFunction(() => { const a = document.querySelector('audio.item-audio-media'); return a && a.readyState >= 1; }, null, { timeout: 8000 });
  // When the first save after load lands (any change will do: open a range and undo it)
  await interactItem(page, 'a1');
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

// ---------- volume: the speaker button that IS the mute button, the slider, M, and the wheel ----------

const volumeEl = (page) => page.evaluate(() => { const a = document.querySelector('audio.item-audio-media'); return { volume: a.volume, muted: a.muted }; });
const volIcon = (page) => page.locator('#floating .audio-tb-vol-icon');
const volTrack = (page) => page.locator('#floating .audio-tb-vol-track');
const historyLen = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.history.stack.length);
// The slider's level as the screen shows it: the --v custom property the group's sync writes.
const sliderLevel = (page) => volTrack(page).evaluate((el) => parseFloat(el.style.getPropertyValue('--v')) / 100);

test('an interacted audio item shows a speaker button and a slider in its toolbar', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item
  await dropInteractedClip(page, pinboard);
  // When its toolbar is read
  // Then it holds the speaker button, not pressed, and a slider at full
  await expect(volIcon(page)).toBeVisible();
  await expect(volIcon(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(volIcon(page)).toHaveAttribute('aria-label', 'Mute (M)');
  await expect(volTrack(page)).toBeVisible();
  expect(await sliderLevel(page)).toBeCloseTo(1, 5);
});

test('a merely selected audio item shows no volume controls', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a selected — not interacted — audio item
  const id = await dropClip(page, pinboard);
  await selectItem(page, id);
  // When the floating layer is read
  // Then there is no toolbar, so no volume group
  await expect(toolbar(page)).toHaveCount(0);
  await expect(page.locator('#floating .audio-tb-vol')).toHaveCount(0);
});

test('clicking the speaker button mutes the element and flips the button, and the slider stays where it was', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item at 60% volume, dragged there by the slider
  await dropInteractedClip(page, pinboard);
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

test('clicking the speaker button again unmutes and keeps the level', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a muted audio item at 60%
  await dropInteractedClip(page, pinboard);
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

test('dragging the slider to the far left sets the element to volume 0 without muting', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item
  await dropInteractedClip(page, pinboard);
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

test('the element follows the slider live while the pointer is still down', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a press on the slider's middle
  await dropInteractedClip(page, pinboard);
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

test('the volume persists across a reload', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item dragged to 30% by the slider
  await dropInteractedClip(page, pinboard);
  const before = JSON.stringify(pinboard.savedBoard());
  const tb = await volTrack(page).boundingBox();
  await page.mouse.click(tb.x + tb.width * 0.3, tb.y + tb.height / 2);
  // When the board is saved and reloaded
  await waitForSavedBoard(pinboard, before);
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.find((i) => i.type === 'audio')?.volume, { timeout: 8000 }).toBeCloseTo(0.3, 2);
  await page.reload();
  await page.waitForSelector('.item-audio-wrap', { timeout: 10000 });
  // Then the element comes back at that level
  await expect.poll(() => volumeEl(page).then((v) => v.volume), { timeout: 8000 }).toBeCloseTo(0.3, 2);
});

test('M on an interacted audio item toggles mute', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item, unmuted
  await dropInteractedClip(page, pinboard);
  // When M is pressed
  await page.keyboard.press('m');
  // Then the element is muted and the button reads pressed
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  await expect(volIcon(page)).toHaveAttribute('aria-pressed', 'true');
  // And a second M unmutes it
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(false);
});

test('M on a merely selected audio item does nothing', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a selected — not interacted — audio item
  await dropClip(page, pinboard);
  // When M is pressed
  await page.keyboard.press('m');
  // Then the element is not muted
  expect((await volumeEl(page)).muted).toBe(false);
});

test('the wheel over an interacted audio item lowers the volume and leaves the camera alone', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item with the pointer over its waveform
  const id = await dropInteractedClip(page, pinboard);
  const before = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  await page.locator('.item[data-id="' + id + '"] .item-audio-wrap').hover({ force: true });
  // When the wheel turns down one notch
  await page.mouse.wheel(0, 100);
  // Then the element dropped by a tenth, and the camera did not move
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.9, 3);
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize())).toEqual(before);
  // And the slider followed
  await expect.poll(() => sliderLevel(page)).toBeCloseTo(0.9, 3);
});

test('the wheel over the audio toolbar lowers the volume too', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item with the pointer over its toolbar's play button
  await dropInteractedClip(page, pinboard);
  await toolbar(page).locator('.audio-tb-play').hover();
  // When the wheel turns down one notch
  await page.mouse.wheel(0, 100);
  // Then the element dropped by a tenth
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.9, 3);
});

test('the wheel outside interact leaves the volume alone and zooms the board', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a selected — not interacted — audio item with the pointer over it
  const id = await dropClip(page, pinboard);
  await selectItem(page, id);
  const before = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  await page.locator('.item[data-id="' + id + '"]').hover({ force: true });
  // When the wheel turns one notch
  await page.mouse.wheel(0, -100);
  // Then the volume is untouched and the camera glides to a zoom — waited on, never a clock
  await expect.poll(() => page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize())).not.toEqual(before);
  expect((await volumeEl(page)).volume).toBe(1);
});

test('adjusting the volume pushes no undo entry', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item and its history length
  await dropInteractedClip(page, pinboard);
  const before = await historyLen(page);
  // When the wheel lowers the volume and M mutes
  const id = (await model(page)).id;
  await page.locator('.item[data-id="' + id + '"] .item-audio-wrap').hover({ force: true });
  await page.mouse.wheel(0, 100);
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(0.9, 3);
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  // Then the history is no longer
  expect(await historyLen(page)).toBe(before);
});

test('under Alt, the wheel over one of two interacted audio items changes only the one under the pointer', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given two audio items: the first selected, the second under the pointer, both interacted under Alt
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropFiles(page, [CLIP], { x: 100, y: 100 });
  await page.waitForSelector('.item-audio-wrap', { timeout: 10000 });
  const first = (await model(page)).id;
  await page.mouse.click(20, 700);
  await dropFiles(page, [CLIP], { x: 100, y: 300 });
  await page.waitForFunction((n) => document.querySelectorAll('.item-audio-wrap').length === n, 2, { timeout: 10000 });
  await selectItem(page, first);
  const ids = await page.evaluate(() => [...document.querySelectorAll('.item-audio')].map((w) => w.dataset.id));
  const second = ids.find((i) => i !== first);
  await holdAltOver(page, second);
  await expect(page.locator('.item[data-id="' + first + '"]')).toHaveClass(/interact/);
  await expect(page.locator('.item[data-id="' + second + '"]')).toHaveClass(/interact/);
  // When the wheel turns over the second one
  await page.mouse.wheel(0, 100);
  // Then only the second item's volume changed
  const vols = await page.evaluate(([a, b]) => { const s = document.getElementById('app').__pinboard.store.tab.items; const f = (id) => s.find((i) => i.id === id).volume; return [f(a), f(b)]; }, [first, second]);
  expect(vols[0]).toBeCloseTo(1, 5);
  expect(vols[1]).toBeCloseTo(0.9, 3);
  await releaseAlt(page);
});

test('while muted the slider is disabled: greyed out, and a drag on it changes nothing', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given an interacted audio item at 60%, muted
  await dropInteractedClip(page, pinboard);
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

test('unmuting re-enables the slider', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a muted interacted audio item
  await dropInteractedClip(page, pinboard);
  await page.keyboard.press('m');
  await expect(volTrack(page)).toHaveClass(/disabled/);
  // When it is unmuted with M
  await page.keyboard.press('m');
  // Then the slider is enabled again
  await expect(volTrack(page)).not.toHaveClass(/disabled/);
  await expect(volTrack(page)).toHaveAttribute('aria-disabled', 'false');
});

test('turning the wheel up over a muted audio item unmutes it', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a muted interacted audio item with the pointer over its waveform
  const id = await dropInteractedClip(page, pinboard);
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  await page.locator('.item[data-id="' + id + '"] .item-audio-wrap').hover({ force: true });
  // When the wheel turns up one notch
  await page.mouse.wheel(0, -100);
  // Then it is unmuted, the slider is enabled, and the level rose by a tenth
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(false);
  await expect(volTrack(page)).not.toHaveClass(/disabled/);
  await expect.poll(() => volumeEl(page).then((v) => v.volume)).toBeCloseTo(1, 3);
});

test('turning the wheel down over a muted audio item lowers the level and leaves it muted', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'wavesurfer does not reliably decode peaks on Firefox under load (the waveform paints late or not at all)');
  // Given a muted interacted audio item with the pointer over its waveform
  const id = await dropInteractedClip(page, pinboard);
  await page.keyboard.press('m');
  await expect.poll(() => volumeEl(page).then((v) => v.muted)).toBe(true);
  await page.locator('.item[data-id="' + id + '"] .item-audio-wrap').hover({ force: true });
  // When the wheel turns down one notch
  await page.mouse.wheel(0, 100);
  // Then it is still muted, and the level dropped to 0.9 — the slider shows what unmute will return to
  expect((await volumeEl(page)).muted).toBe(true);
  await expect(volTrack(page)).toHaveClass(/disabled/);
  await expect.poll(() => sliderLevel(page)).toBeCloseTo(0.9, 3);
});
