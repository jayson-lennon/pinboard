// The importing indicator, as a user sees it: up while a drop is in flight, a live count
// across concurrent drops, gone when the last one lands — and the offline overlay never
// raised by an import. The unit tier proves the counter's arithmetic and the toast text;
// the Rust tier proves /ping is answered while a lookup is still scanning. This spec is the
// screen: the element is visible when it should be and not when it should not.
//
// An import of a 32 KB file can finish before the first paint, so the held-import tests
// intercept the de-dupe lookup (GET /import?hash=…) and answer it only when the test says
// so. That is arranging the timing; what is asserted is on screen.
import { test, expect, dropFiles, waitForSavedBoard } from './fixture.mjs';
import { Buffer } from 'node:buffer';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CLIP = { name: 'beep.wav', mimeType: 'audio/wav', buffer: readFileSync(new URL('../test/fixtures/beep.wav', import.meta.url)) };
const PNG = { name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) };

const indicator = (page) => page.locator('#importing');
const overlay = (page) => page.locator('.offline-backdrop');
const itemCount = (page, n) => page.waitForFunction((k) => document.getElementById('app').__pinboard.store.tab.items.length === k, n, { timeout: 10000 });

// Hold every de-dupe lookup until release(). `arrived` resolves once the first request is
// in flight; `release()` answers every request held so far with a miss — what a fresh
// file's lookup returns in production — so the imports proceed to their upload.
async function holdLookups(page) {
  const held = [];
  let signalArrival;
  const arrived = new Promise((r) => { signalArrival = r; });
  await page.route('**/import?hash=*', async (route) => {
    const wait = new Promise((r) => { held.push({ route, go: r }); });
    signalArrival();
    await wait;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"path":null}' });
  });
  // `release()` answers everything held; `releaseOne()` answers just the oldest, so a test
  // can leave one import held — a state that stays — instead of reading a count in the
  // window between two imports that were released together and may land in the same instant.
  return {
    arrived,
    releaseOne: () => { held.shift()?.go(); },
    release: () => held.splice(0).forEach((h) => h.go()),
  };
}

test('a drop shows the importing indicator while the import is in flight', async ({ page, pinboard }) => {
  // Given a board with one tab and every de-dupe lookup held.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const hold = await holdLookups(page);

  // When a file is dropped and its de-dupe lookup has arrived.
  await dropFiles(page, [CLIP]);
  await hold.arrived;

  // Then the indicator is on screen and names one import.
  await expect(indicator(page)).toHaveClass(/on/, { timeout: 5000 });
  await expect(indicator(page)).toHaveText('Importing 1 item…');
  hold.release();
});

test('the indicator hides once the dropped item is on the board', async ({ page, pinboard }) => {
  // Given a drop held in flight, its indicator showing.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const hold = await holdLookups(page);
  await dropFiles(page, [CLIP]);
  await hold.arrived;
  await expect(indicator(page)).toHaveClass(/on/, { timeout: 5000 });

  // When the lookup is released and the item has landed.
  hold.release();
  await itemCount(page, 1);

  // Then the indicator is gone.
  await expect(indicator(page)).not.toHaveClass(/on/);
});

test('two drops in flight read the plural count', async ({ page, pinboard }) => {
  // Given a board and held lookups.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const hold = await holdLookups(page);

  // When two files are dropped in succession.
  await dropFiles(page, [CLIP]);
  await hold.arrived;
  await dropFiles(page, [PNG], { x: 300, y: 300 });

  // Then the count is two.
  await expect(indicator(page)).toHaveText('Importing 2 items…', { timeout: 5000 });
  hold.release();
});

test('the count ticks down as one of two held drops lands', async ({ page, pinboard }) => {
  // Given two drops in flight — two lookups held — the count reading two.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const hold = await holdLookups(page);
  await dropFiles(page, [CLIP]);
  await hold.arrived;
  await dropFiles(page, [PNG], { x: 300, y: 300 });
  await expect(indicator(page)).toHaveText('Importing 2 items…', { timeout: 5000 });

  // When ONE lookup is released and its item has landed. The other is still held, so "one
  // in flight" is a state that stays rather than a window between two landings.
  hold.releaseOne();
  await itemCount(page, 1);

  // Then the count is one — the second import is still in flight.
  await expect(indicator(page)).toHaveText('Importing 1 item…');
  hold.release();
});

test('an import over a large media folder never raises the offline overlay', async ({ page, pinboard }) => {
  // Given a project whose media/ already holds a show's worth of files, so the de-dupe
  // lookup has real work, and a board over it.
  const media = join(pinboard.root, 'media');
  mkdirSync(media, { recursive: true });
  for (let i = 0; i < 40; i++) writeFileSync(join(media, `old-${i}.bin`), Buffer.alloc(512 * 1024, i));
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  const before = JSON.stringify(pinboard.savedBoard());

  // When a file is dropped, its item has landed, and the board has saved it.
  await dropFiles(page, [CLIP]);
  await itemCount(page, 1);
  await waitForSavedBoard(pinboard, before);

  // Then the offline overlay was never raised and is not up now: the de-dupe scan over the
  // show's files ran while the heartbeat's probes were still answered.
  await expect(overlay(page)).toHaveCount(0);
});
