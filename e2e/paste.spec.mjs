// Paste: the one chokepoint for external clipboard input. An image file, an image copied
// from a web page (HTML), a URL, and a file path each become exactly one item; anything else
// is left alone. Arrangement goes through pasteClipboard(); assertions are screen facts or
// on-disk facts, with the model read only to arrange.
import { test, expect, pasteClipboard, dropFiles, selectItem, waitForSavedBoard } from './fixture.mjs';
import { readFileSync, existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CHECKER = { name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) };
const STEP = 24; // CASCADE_STEP, the board's cascade offset

const items = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => ({ id: i.id, type: i.type, src: i.src, x: i.x, y: i.y })));
const waitCount = (page, n) => page.waitForFunction((k) => document.getElementById('app').__pinboard.store.tab.items.length === k, n, { timeout: 10000 });
const linkAnchor = (page, id) => page.locator(`.item[data-id="${id}"] a.item-link-url`);
const openPage = async (pinboard) => { pinboard.seedBoard([{ name: 'T' }]); await pinboard.openPage(); };

// ---------- an image file (the behaviour that already existed) ----------

test('pasting an image file creates one image item at the viewport centre', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When an image file is pasted
  await pasteClipboard(page, { files: [CHECKER] });
  await waitCount(page, 1);
  // Then there is one image item, copied into pins/, its top-left corner at the centre of
  // the viewport (a fresh board is at the origin at scale 1, so board units are screen pixels)
  const [it] = await items(page);
  expect(it.type).toBe('image');
  expect(it.src.startsWith('pins/')).toBe(true);
  expect(Math.round(it.x)).toBe(640);
  expect(Math.round(it.y)).toBe(400);
});

// ---------- an image copied from a web page arrives as HTML ----------

test('pasting HTML with an <img src> downloads the picture into pins/ and makes an image item', async ({ page, pinboard }) => {
  // Given an empty board, and a picture the worker's own server serves from pins/
  mkdirSync(join(pinboard.root, 'pins'), { recursive: true });
  copyFileSync(new URL('../test/fixtures/checker.png', import.meta.url), join(pinboard.root, 'pins', 'checker.png'));
  await openPage(pinboard);
  // When the HTML a browser puts on the clipboard for a copied web image is pasted
  const html = `<meta http-equiv="content-type" content="text/html; charset=utf-8"><img src="${pinboard.baseUrl}pins/checker.png?id=7" id="PreviewImageElement">`;
  await pasteClipboard(page, { html });
  await waitCount(page, 1);
  // Then there is one image item whose src is a copy under pins/ (never the web address), and the picture is on screen
  const [it] = await items(page);
  expect(it.type).toBe('image');
  expect(it.src.startsWith('pins/')).toBe(true);
  expect(it.src).not.toContain('http');
  expect(existsSync(join(pinboard.root, it.src))).toBe(true);
  await expect(page.locator(`.item[data-id="${it.id}"] img.item-image`)).toBeVisible();
  // And the board.json on disk references the pins/ copy
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.src, { timeout: 8000 }).toBe(it.src);
  const saved = await pinboard.savedBoard();
  expect(saved.tabs[0].items[0].src.startsWith('pins/')).toBe(true);
});

// ---------- a URL ----------
// A pasted URL is captured at once (server job → SingleFile CLI). These tests are about the
// link card itself, which is the state after a capture that failed; so each pastes an
// address on a closed local port — the server's probe is refused at once, offline, and the
// link stays. No switch exists for this (the capture is always on); the arrangement is the
// unreachable host. DEAD = a port nothing listens on.
const DEAD = 'http://127.0.0.1:1';
const deadLink = async (page, path) => { await pasteClipboard(page, { text: DEAD + path }); await waitCount(page, 1); };


test('pasting an https URL creates a link item that shows the URL and opens it in a new tab', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When a bare URL is pasted
  await deadLink(page, '/a/b?c=d');
  // Then there is one link item whose anchor shows the whole URL and targets a new tab
  const [it] = await items(page);
  expect(it.type).toBe('link');
  const a = linkAnchor(page, it.id);
  await expect(a).toHaveText(DEAD + '/a/b?c=d');
  await expect(a).toHaveAttribute('href', DEAD + '/a/b?c=d');
  await expect(a).toHaveAttribute('target', '_blank');
  await expect(a).toHaveAttribute('rel', 'noopener');
});

test('a link item is clickable only in INTERACT: the shield covers it until the item is double-clicked', async ({ page, pinboard }) => {
  // Given a link item on the board
  await openPage(pinboard);
  await deadLink(page, '/');
  const [it] = await items(page);
  // When the element at the middle of the link's box is read before and after a double-click
  const box = await page.locator(`.item[data-id="${it.id}"]`).boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const under = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className, [point.x, point.y]);
  const before = await under();
  await page.mouse.dblclick(point.x, point.y);
  await page.waitForFunction(() => document.querySelector('.item.interact a.item-link-url') !== null, null, { timeout: 5000 });
  const after = await under();
  // Then the shield is on top in BOARD mode, and in INTERACT it is gone and the card is
  // what the pointer reaches
  expect(before).toContain('item-shield');
  expect(after).not.toContain('item-shield');
  expect(after).toContain('item-link');
  // And the anchor inside the card is a real hit target now that the shield is down
  const hit = await page.evaluate(() => { const a = document.querySelector('.item.interact a.item-link-url'); const r = a.getBoundingClientRect(); return document.elementFromPoint(r.left + 4, r.top + r.height / 2) === a; });
  expect(hit).toBe(true);
});

// ---------- the card is the size of its address ----------

const cardBox = (page, id) => page.locator(`.item[data-id="${id}"]`).boundingBox();

test('a short address makes a narrow card, no wider than it needs to be', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When a short URL is pasted
  await deadLink(page, '/x');
  // Then the card is only one line tall and well under the maximum width — not a fixed
  // 480×160 card. (The exact minimum is fitWidth's, proved in the unit tier; a dead address
  // cannot be as short as https://x.dev, so the width here is that address's own.)
  const [it] = await items(page);
  const box = await cardBox(page, it.id);
  expect(box.width).toBeLessThan(300);
  expect(box.height).toBeLessThan(60);
});

test('a long address makes a card at the maximum width that wraps and grows taller', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When a URL far longer than one line is pasted (a closed local port, so the capture the
  // paste starts is refused at once and nothing leaves loopback)
  const long = DEAD + '/' + 'a-very-long-path-segment/'.repeat(12);
  await pasteClipboard(page, { text: long });
  await waitCount(page, 1);
  // Then the card is exactly the maximum width, and taller than one line because the text wraps
  const [it] = await items(page);
  const box = await cardBox(page, it.id);
  expect(Math.round(box.width)).toBe(480);
  expect(box.height).toBeGreaterThan(60);
  // And the whole address is on the card, wrapped, not clipped
  await expect(page.locator(`.item[data-id="${it.id}"] a.item-link-url`)).toHaveText(long);
});

test('the card shows a globe before the address', async ({ page, pinboard }) => {
  // Given a pasted link
  await openPage(pinboard);
  await deadLink(page, '/');
  // When the card's content is read
  const [it] = await items(page);
  const card = page.locator(`.item[data-id="${it.id}"] .item-link`);
  // Then a globe comes first, and the address follows it
  await expect(card.locator('.item-link-icon')).toHaveText('🌐');
  await expect(card.locator('a.item-link-url')).toHaveText(DEAD + '/');
  const [first, second] = await card.evaluate((el) => [el.firstChild.className, el.lastChild.className]);
  expect(first).toContain('item-link-icon');
  expect(second).toContain('item-link-url');
});

test('a wrapped address keeps every line beside the globe, not under it', async ({ page, pinboard }) => {
  // Given a long address pasted, so its card wraps to several lines
  await openPage(pinboard);
  await deadLink(page, '/' + 'a-very-long-path-segment/'.repeat(12));
  // When the left edge of every rendered line of the address is read against the card
  const [it] = await items(page);
  const geom = await page.evaluate((id) => {
    const card = document.querySelector(`.item[data-id="${id}"] .item-link`);
    const a = card.querySelector('a.item-link-url');
    const icon = card.querySelector('.item-link-icon').getBoundingClientRect();
    const cb = card.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(a);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1);
    return {
      lineLefts: [...new Set(rects.map((r) => Math.round(r.left - cb.left)))],
      iconRight: Math.round(icon.right - cb.left),
      firstLineTop: Math.round(Math.min(...rects.map((r) => r.top)) - cb.top),
      iconTop: Math.round(icon.top - cb.top),
      lines: new Set(rects.map((r) => Math.round(r.top))).size,
      lastLineBottom: Math.round(Math.max(...rects.map((r) => r.bottom)) - cb.top),
      cardH: Math.round(cb.height),
    };
  }, it.id);
  // Then every line starts at one x, clear of the globe, and the first line is beside it
  expect(geom.lines).toBeGreaterThan(1);
  expect(new Set(geom.lineLefts).size).toBe(1);
  expect(geom.lineLefts[0]).toBeGreaterThanOrEqual(geom.iconRight + 4);
  expect(geom.firstLineTop).toBe(geom.iconTop);
  // And the card is tall enough to hold the last line: nothing is clipped
  expect(geom.cardH).toBeGreaterThanOrEqual(geom.lastLineBottom);
});

test('a link card, once made, keeps its box across a reload', async ({ page, pinboard }) => {
  // Given a link whose card was sized to its address, saved. `before` is read AFTER the page
  // is open: the seed's own write must not be what the poll sees land, or the reload can
  // fire before the paste's save does.
  await openPage(pinboard);
  const before = JSON.stringify(pinboard.savedBoard());
  await deadLink(page, '/x');
  await waitForSavedBoard(pinboard, before);
  const [it] = await items(page);
  const boxBefore = await cardBox(page, it.id);
  // When the page is reloaded
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
  // Then the card is the same box — the size was fixed at creation and is not re-derived
  const boxAfter = await cardBox(page, it.id);
  expect(Math.round(boxAfter.width)).toBe(Math.round(boxBefore.width));
  expect(Math.round(boxAfter.height)).toBe(Math.round(boxBefore.height));
});

// ---------- a file path ----------

test('pasting the path of an existing file imports it like a drop', async ({ page, pinboard }) => {
  // Given an empty board, and a file outside pins/ at a known absolute path. The project is
  // shared per worker, so the name is unique to this test and the assertion never depends on
  // which other test wrote a "checker.png" first.
  const name = 'pasted-by-path.png';
  mkdirSync(join(pinboard.root, 'inbox'), { recursive: true });
  copyFileSync(new URL('../test/fixtures/checker.png', import.meta.url), join(pinboard.root, 'inbox', name));
  await openPage(pinboard);
  // When its path is pasted
  await pasteClipboard(page, { text: join(pinboard.root, 'inbox', name) });
  await waitCount(page, 1);
  // Then there is one image item whose file is a copy under pins/, with the original's bytes
  const [it] = await items(page);
  expect(it.type).toBe('image');
  expect(it.src.startsWith('pins/')).toBe(true);
  const copy = join(pinboard.root, it.src);
  expect(existsSync(copy)).toBe(true);
  expect(readFileSync(copy).equals(CHECKER.buffer)).toBe(true);
  // And the original is still where it was: copied, not moved
  expect(existsSync(join(pinboard.root, 'inbox', name))).toBe(true);
});

// The browser logs a console error for any 4xx reply to a fetch. This one test deliberately
// makes the server answer 404 (a path to nothing), so it names that error in advance; every
// other test stays strict.
test.describe('a missing path', () => {
  test.use({ allowConsoleError: ['404'] });

test('pasting the path of a file that does not exist adds nothing', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When a path to nothing is pasted
  const reply = page.waitForResponse((r) => r.url().includes('/import?path='));
  await pasteClipboard(page, { text: '/nonexistent/nowhere/file.png' });
  // Then the server says not found and the board is still empty
  expect((await reply).status()).toBe(404);
  await page.waitForTimeout(300);
  expect(await items(page)).toEqual([]);
});

});

test('pasting plain words adds nothing', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When a sentence is pasted
  await pasteClipboard(page, { text: 'see https://example.com here' });
  await page.waitForTimeout(300);
  // Then no item exists
  expect(await items(page)).toEqual([]);
});

// ---------- one paste, one item ----------

test('a clipboard with an image file AND a URL makes exactly one item: the image', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When a web image copy — the picture and its address — is pasted (the address is on a
  // closed local port: the image FILE wins, but the paste still asks the server to fetch
  // the address, and that must not leave loopback either)
  await pasteClipboard(page, { text: DEAD + '/pic.png', html: `<img src="${DEAD}/pic.png">`, files: [CHECKER] });
  await waitCount(page, 1);
  await page.waitForTimeout(300);
  // Then there is exactly one item and it is the picture, not a link
  const its = await items(page);
  expect(its).toHaveLength(1);
  expect(its[0].type).toBe('image');
});

// ---------- failure ----------

// This test makes the server answer 502 to a browser fetch on purpose, so it names the
// console error Chromium logs for that in advance.
test.describe('a picture that cannot be fetched', () => {
  test.use({ allowConsoleError: ['502'] });

test('a picture that cannot be fetched adds nothing and says so in a toast', async ({ page, pinboard }) => {
  // Given an empty board, and a server that cannot fetch the picture
  await openPage(pinboard);
  await page.route('**/import?url=*', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"fetch failed"}' }));
  // When HTML naming that picture is pasted
  await pasteClipboard(page, { html: '<img src="https://example.invalid/pic.png">' });
  // Then a toast explains it, and no item exists
  await expect(page.locator('#toasts .toast', { hasText: 'Could not fetch image' })).toHaveCount(1);
  expect(await items(page)).toEqual([]);
});

});

// ---------- a text field has focus ----------

test('pasting while the tab-rename field has focus adds nothing: the paste belongs to the field', async ({ page, pinboard }) => {
  // Given an empty board with the rename field open and focused
  await openPage(pinboard);
  await page.keyboard.press('F2');
  await expect(page.locator('input.tab-rename')).toBeFocused();
  // When a URL is pasted with the field as the target
  await pasteClipboard(page, { text: 'https://example.com', target: 'input.tab-rename' });
  await page.waitForTimeout(300);
  // Then no link item exists — the paste was the field's, not the board's
  expect(await items(page)).toEqual([]);
});

// ---------- placement ----------

test('successive pastes are offset from each other instead of stacking', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When two images are pasted one after the other
  await pasteClipboard(page, { files: [CHECKER] });
  await waitCount(page, 1);
  await pasteClipboard(page, { files: [CHECKER] });
  await waitCount(page, 2);
  // Then the second is one cascade step down-right of the first
  const [a, b] = await items(page);
  expect(b.x - a.x).toBe(STEP);
  expect(b.y - a.y).toBe(STEP);
});

test('a dropped file still lands at the pointer, with no cascade offset', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When a file is dropped at a known point
  await dropFiles(page, [CHECKER], { x: 300, y: 300 });
  await waitCount(page, 1);
  // Then the item's top-left is exactly that point
  const [it] = await items(page);
  expect(Math.round(it.x)).toBe(300);
  expect(Math.round(it.y)).toBe(300);
});

// ---------- persistence ----------

test('a link item survives a reload, duplicates with Ctrl+D and undoes with Ctrl+Z', async ({ page, pinboard }) => {
  // Given a link item, saved. `before` is read AFTER the page is open, for the same reason
  // as the card test above: a `before` taken from the previous test's board makes the poll
  // resolve on the seed's save, and the reload then races the paste's own.
  await openPage(pinboard);
  const before = JSON.stringify(pinboard.savedBoard());
  await deadLink(page, '/');
  await waitForSavedBoard(pinboard, before);
  // When the page is reloaded
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
  // Then the link is back on screen with its address
  await expect(page.locator('a.item-link-url')).toHaveText(DEAD + '/');
  // And duplicating it makes two, and undo makes one again
  const [it] = await items(page);
  await selectItem(page, it.id);
  await page.keyboard.press('Control+d');
  await waitCount(page, 2);
  await page.keyboard.press('Control+z');
  await waitCount(page, 1);
  expect((await items(page))[0].type).toBe('link');
});
