// A subtitle file dropped with its video, or dropped on a video already imported. The
// file is never an item: it is written as the video's sidecar under the video's name, and
// the video reads it as captions. Whether the captions are ON is the user's setting and no
// drop changes it — every test here turns them on through the CC button, as a user does.
import { test, expect, dropFiles, interactItem } from './fixture.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { join } from 'node:path';

const MKV = { name: 'six-seconds.mkv', mimeType: 'video/x-matroska', buffer: readFileSync(new URL('../test/fixtures/six-seconds.mkv', import.meta.url)) };
const MP4 = { name: 'six-seconds.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/six-seconds.mp4', import.meta.url)) };
// The subbed clip carries an embedded text track; what its extraction writes is committed.
const SUBBED = { name: 'six-seconds-subbed.mp4', mimeType: 'video/mp4', buffer: readFileSync(new URL('../test/fixtures/six-seconds-subbed.mp4', import.meta.url)) };
const EXTRACTED = readFileSync(new URL('../test/fixtures/six-seconds-subbed.mp4.srt', import.meta.url));
// Two cues, 0.5–2.0 s and 3.0–4.5 s, each saying "Hello there." on the first.
const SRT = readFileSync(new URL('../test/fixtures/six-seconds.srt', import.meta.url));
const VTT = readFileSync(new URL('../test/fixtures/six-seconds.vtt', import.meta.url));

const cc = (page) => page.locator('#floating .video-tb-cc');
const sub = (page) => page.locator('.item-video-sub');
const model = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'video');
  return it ? { id: it.id, src: it.src, subs: it.subs } : null;
});
const toastSaying = (page, text) => page.locator('.toast', { hasText: text });

// Seed an empty board and open it. A test arranges its own starting state before the page opens.
async function open(page, pinboard) {
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
}

// Drop files, wait for the video's metadata, and resolve the item's id.
async function drop(page, pinboard, files) {
  await open(page, pinboard);
  await dropFiles(page, files, { x: 200, y: 150 });
  await page.waitForSelector('video', { timeout: 10000 });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 1; }, null, { timeout: 8000 });
  return (await model(page)).id;
}

async function seek(page, t) {
  await page.evaluate((t) => { document.querySelector('video').currentTime = t; }, t);
  await page.waitForFunction((t) => Math.abs(document.querySelector('video').currentTime - t) < 0.1, t);
}

// Interact the video and turn the captions on through the toolbar, the user's one way in.
async function captionsOn(page, id) {
  await interactItem(page, id);
  await expect(cc(page)).toBeVisible({ timeout: 8000 });
  await cc(page).click();
  await expect(page.locator('.item-video-subs')).toHaveClass(/\bon\b/, { timeout: 4000 });
}

test('a video dropped with a same-stem .srt shows that file as its captions', async ({ page, pinboard }) => {
  // Given a video and a subtitle file with the same stem, dropped together
  const id = await drop(page, pinboard, [SRT_FILE('six-seconds.srt'), MKV]);

  // When the video is interacted and the captions are switched on
  await captionsOn(page, id);

  // Then the file is on disk under the video's name with the dropped bytes, there is one item,
  // and the dropped cue shows
  const { readFileSync: read } = await import('node:fs');
  expect(read(join(pinboard.root, 'pins', 'six-seconds.mkv.srt')).equals(SRT)).toBe(true);
  expect(existsSync(join(pinboard.root, 'pins', 'six-seconds.srt'))).toBe(false);
  expect(await page.locator('.item').count()).toBe(1);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
});

function SRT_FILE(name) {
  return { name, mimeType: 'application/x-subrip', buffer: SRT };
}

test('a video dropped with a same-stem .vtt shows that file as its captions', async ({ page, pinboard }) => {
  // Given a video and a WebVTT file with the same stem, dropped together
  const id = await drop(page, pinboard, [{ name: 'six-seconds.vtt', mimeType: 'text/vtt', buffer: VTT }, MKV]);

  // When the captions are switched on
  await captionsOn(page, id);

  // Then the file is on disk under the video's .srt name — the one name the server reads — with the dropped bytes,
  // and the dropped cue shows
  const { readFileSync: read } = await import('node:fs');
  expect(read(join(pinboard.root, 'pins', 'six-seconds.mkv.srt')).equals(VTT)).toBe(true);
  expect(existsSync(join(pinboard.root, 'pins', 'six-seconds.vtt'))).toBe(false);
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
});

test('a dropped sidecar leaves the caption setting untouched: off, and saved with no subs key', async ({ page, pinboard }) => {
  // Given a video dropped with a sidecar
  const id = await drop(page, pinboard, [SRT_FILE('six-seconds.srt'), MKV]);

  // When the item is read and the board has saved
  await expect.poll(() => pinboard.savedBoard()?.tabs[0].items[0]?.type, { timeout: 8000 }).toBe('video');

  // Then the captions are off, the saved item carries no subs key, and the CC button is simply there
  expect((await model(page)).subs).toBeUndefined();
  expect('subs' in pinboard.savedBoard().tabs[0].items[0]).toBe(false);
  await interactItem(page, id);
  await expect(cc(page)).toBeVisible({ timeout: 8000 });
  await expect(cc(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.item-video-subs')).not.toHaveClass(/\bon\b/);
});

test('a dropped sidecar replaces one extracted earlier, and the dropped cue is what shows', async ({ page, pinboard }) => {
  // Given the subbed clip already in pins/ with its extracted sidecar beside it, from an earlier import
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  writeFileSync(join(pinboard.root, 'pins', 'six-seconds-subbed.mp4'), SUBBED.buffer);
  writeFileSync(join(pinboard.root, 'pins', 'six-seconds-subbed.mp4.srt'), EXTRACTED);
  // — and a subtitle file with the same stem and a different first cue, dropped with the video
  const mine = Buffer.from('1\n00:00:00,500 --> 00:00:02,000\nMine, not the extracted one.\n');
  const id = await drop(page, pinboard, [{ name: 'six-seconds-subbed.srt', mimeType: 'application/x-subrip', buffer: mine }, SUBBED]);

  // When the captions are switched on and the playhead is in the first cue
  await captionsOn(page, id);
  await seek(page, 1);

  // Then the file on disk is the dropped one, and the dropped cue is on screen — not the extracted one
  expect(readFileSync(join(pinboard.root, 'pins', 'six-seconds-subbed.mp4.srt')).equals(mine)).toBe(true);
  await expect(sub(page)).toHaveText('Mine, not the extracted one.');
});

// The worker's project is shared by every test it runs, so a lone drop here needs a video
// that is its own on both counts the server matches on. Its NAME: the stem lookup is over
// everything in pins/, and the paired-drop tests put both six-seconds.mkv and six-seconds.mp4
// there, so that stem is rightly "several". Its BYTES: the de-dupe lookup is by hash, so a
// file with the fixture's exact bytes is never uploaded and the item becomes the earlier
// test's pins/six-seconds.mp4 instead. One trailing byte — past the moov atom, which a
// demuxer never reads — makes the hash its own without touching the picture.
const LONE = { name: 'lone-clip.mp4', mimeType: 'video/mp4', buffer: Buffer.concat([MP4.buffer, Buffer.from([0])]) };

test('a subtitle file dropped alone attaches to the same-stem video already imported, with no reload', async ({ page, pinboard }) => {
  // Given a video imported with nothing beside it — interacted, and no CC button
  const id = await drop(page, pinboard, [LONE]);
  await interactItem(page, id);
  await expect(cc(page)).toBeHidden();

  // When a subtitle file with the video's stem is dropped alone, onto the open board
  await dropFiles(page, [{ name: 'lone-clip.srt', mimeType: 'application/x-subrip', buffer: SRT }], { x: 640, y: 400 });

  // Then the CC button appears on the already-mounted video with no reload, and pressing it shows the dropped cue
  await expect(cc(page)).toBeVisible({ timeout: 8000 });
  await cc(page).click();
  await expect(page.locator('.item-video-subs')).toHaveClass(/\bon\b/, { timeout: 4000 });
  await seek(page, 1);
  await expect(sub(page)).toHaveText('Hello there.');
  // And the subtitle file made no item of its own
  expect(await page.locator('.item').count()).toBe(1);
});

// The one test that makes the server answer 404 to a fetch on purpose: Chromium logs the
// status as a console error, so the test names it in advance and every other test stays strict.
test.describe('a refused lone drop', () => {
  test.use({ allowConsoleError: ['404'] });

  test('a subtitle file dropped alone with no video of its stem is a toast, and nothing is written', async ({ page, pinboard }) => {
    // Given an empty board
    await open(page, pinboard);

    // When a subtitle file is dropped with nothing to attach to
    await dropFiles(page, [SRT_FILE('nowhere.srt')], { x: 640, y: 400 });

    // Then a toast names the file and says why, no item appeared, and nothing was written
    await expect(toastSaying(page, "Couldn't add subtitles `nowhere.srt`: no video with that name")).toHaveCount(1, { timeout: 4000 });
    expect(await page.locator('.item').count()).toBe(0);
    expect(existsSync(join(pinboard.root, 'pins', 'nowhere.srt'))).toBe(false);
    expect(existsSync(join(pinboard.root, 'pins', 'nowhere.mkv.srt'))).toBe(false);
  });
});
