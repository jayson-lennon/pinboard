// Capture: a web address pasted as text is captured by the server (SingleFile CLI over
// headless Chromium) and the same item becomes an html item showing the page. The worker's
// own server is both pinboard and "the web": it serves test/fixtures at /fixtures/, so the
// capture target is local and nothing touches the network.
//
// Skipped whole, as a skip and never a failure, when the CLI or a browser is not installed.
import { test, expect, pasteClipboard, holdAltOver, releaseAlt } from './fixture.mjs';
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const CLI = (() => { try { return execFileSync('which', ['single-file'], { encoding: 'utf8' }).trim(); } catch { return null; } })();
const BROWSER = process.env.CHROME_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : null);
test.skip(!CLI || !BROWSER, `single-file (${CLI || 'missing'}) and Chromium (${BROWSER || 'missing'}) are needed for a real capture`);

const openPage = async (pinboard) => { pinboard.seedBoard([{ name: 'T' }]); await pinboard.openPage(); };
const joinSelector = (id) => `.item[data-id="${id}"]`;
const wrapper = (page, id) => page.locator(joinSelector(id));
const firstItem = (page) => page.evaluate(() => { const [i] = document.getElementById('app').__pinboard.store.tab.items; return i ? { id: i.id, type: i.type, src: i.src, url: i.url, scripts: i.scripts } : null; });
const camera = (page) => page.evaluate(() => { const c = document.getElementById('app').__pinboard.host.cell('camera'); return { x: c.x, y: c.y, scale: c.scale }; });
const corner = (page, id) => page.evaluate((i) => { const el = document.querySelector(`.item[data-id="${i}"]`); return el.style.transform; }, id);
const mediaFiles = (pinboard) => { try { return readdirSync(join(pinboard.root, 'media')).filter((n) => !n.startsWith('.')); } catch { return []; } };

// Whether a saved page carries a script that does anything. With scripts blocked the core
// empties each <script> rather than removing the node, so the test is for a body, not a tag.
const hasScriptBody = (html) => /<script[^>]*>[^<]+<\/script>/.test(html) || /<script[^>]*\ssrc=/.test(html);

// Wait until the item has become the given type (its wrapper carries the type class).
const becameType = (page, id, type) => page.waitForFunction(([i, t]) => document.querySelector(`.item[data-id="${i}"]`)?.classList.contains(`item-${t}`), [id, type], { timeout: 60000 });

// ---------- a page ----------

test('pasting a page URL places a link at once with a spinner, then the same item becomes an html item showing the page', async ({ page, pinboard }) => {
  // Given an empty board, and the camera where it is
  await openPage(pinboard);
  const camBefore = await camera(page);
  // When a page address is pasted
  await pasteClipboard(page, { text: pinboard.baseUrl + 'fixtures/page/index.html' });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 5000 });
  const [id] = await page.evaluate(() => [...document.querySelectorAll('.item')].map((e) => e.dataset.id));
  // Then at once there is a link item marked as capturing, with the spinner showing in its
  // capture bar at the top-right
  const w = wrapper(page, id);
  await expect(w).toHaveClass(/item-link/);
  await expect(w).toHaveClass(/capturing/);
  await expect(w.locator('.item-control-bar .item-ctl-capture')).toBeVisible();
  const cornerBefore = await corner(page, id);
  // And the bar is ON TOP at that moment — a hit at the spinner's centre lands in the bar,
  // not on the board beneath. (A visibility check alone passes for a bar clipped by its
  // own wrapper: it has a box and is not hidden, it simply cannot be reached or seen.)
  const hitInBar = await w.locator('.item-ctl-capture').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.item-control-bar');
  });
  expect(hitInBar).toBe(true);
  // And when the capture lands, the same item is an html item showing the page as it stood
  // when captured. Its scripts ran in the headless browser while it loaded (that is how a
  // page is captured), so the DOM is the post-script one — but none of them is in the file,
  // so nothing re-runs on display
  await becameType(page, id, 'html');
  await expect(w).not.toHaveClass(/capturing/);
  const frame = w.locator('iframe.item-html');
  await expect(frame).toHaveAttribute('src', /\.html$/);
  const heading = page.frameLocator(joinSelector(id) + ' iframe.item-html').locator('#heading');
  await expect(heading).toHaveText('Capture fixture page (script ran)');
  // And the camera has not moved and the item grew from its top-left, not slid
  expect(await camera(page)).toEqual(camBefore);
  const cornerAfter = await corner(page, id);
  expect(cornerAfter.split(' rotate')[0]).toEqual(cornerBefore.split(' rotate')[0]);
  // And the file is in media/, and the board remembers where it came from
  const it = await firstItem(page);
  expect(it.type).toBe('html');
  expect(it.src.startsWith('media/')).toBe(true);
  expect(it.src.endsWith('.html')).toBe(true);
  expect(it.url).toBe(pinboard.baseUrl + 'fixtures/page/index.html');
  // And the saved file is a snapshot: the page's text, and no script in it
  const saved = readFileSync(join(pinboard.root, it.src), 'utf8');
  expect(saved).toContain('Capture fixture page');
  expect(hasScriptBody(saved)).toBe(false);
});

// A captured page, saved, and the page left open: the arrangement three tests share.
async function capturedPage(page, pinboard) {
  await openPage(pinboard);
  await pasteClipboard(page, { text: pinboard.baseUrl + 'fixtures/page/index.html' });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 5000 });
  const { id } = await firstItem(page);
  await becameType(page, id, 'html');
  return id;
}

test('a captured page is saved as an html item that remembers its address', async ({ page, pinboard }) => {
  // Given a captured page
  const id = await capturedPage(page, pinboard);
  // When the debounced save has written the board (poll the file, never a clock)
  await expect.poll(() => pinboard.savedBoard().tabs[0].items[0]?.type).toBe('html');
  // Then the saved item is the html item, with its url
  const [s] = pinboard.savedBoard().tabs[0].items;
  expect(s.id).toBe(id);
  expect(s.url).toBe(pinboard.baseUrl + 'fixtures/page/index.html');
  // And its file is in media/
  expect(s.src.startsWith('media/')).toBe(true);
  expect(readFileSync(join(pinboard.root, s.src), 'utf8')).toContain('Capture fixture page');
});

test('undo after a capture removes the item in one entry and redo brings back the page', async ({ page, pinboard }) => {
  // Given a captured page
  const id = await capturedPage(page, pinboard);
  // When the paste is undone
  await page.keyboard.press('Control+z');
  // Then the item is gone — one entry covered the paste and the capture
  await expect(wrapper(page, id)).toHaveCount(0);
  expect((await firstItem(page))).toBeNull();
  // And redo brings back the html item, from the same file
  await page.keyboard.press('Control+y');
  await expect(wrapper(page, id)).toHaveClass(/item-html/);
  expect((await firstItem(page)).type).toBe('html');
});

// ---------- the capture bar ----------

test('the capture bar sits at the item\'s top-right, above its box, on the chip\'s row', async ({ page, pinboard }) => {
  // Given a captured page in INTERACT (so the chip and the bar both show)
  const id = await capturedPage(page, pinboard);
  await enterInteract(page, id);
  const w = wrapper(page, id);
  // When the three boxes are measured
  const item = await w.boundingBox();
  const bar = await w.locator('.item-control-bar').boundingBox();
  const chip = await w.locator('.item-filename').boundingBox();
  // Then the bar is flush with the item's right edge — or, when the item runs past the
  // usable area (this 960-wide item at the centre does), with that edge, clear of the rail;
  // and entirely above the item's top edge
  const rail = await page.locator('#rail').boundingBox();
  const usableRight = rail ? rail.x : page.viewportSize().width;
  expect(Math.abs(bar.x + bar.width - Math.min(item.x + item.width, usableRight))).toBeLessThanOrEqual(1);
  expect(bar.x + bar.width).toBeLessThanOrEqual(usableRight + 1);
  expect(bar.y + bar.height).toBeLessThanOrEqual(item.y + 1);
  // And on the same row as the chip, to its right, not overlapping it
  expect(Math.abs((bar.y + bar.height / 2) - (chip.y + chip.height / 2))).toBeLessThanOrEqual(6);
  expect(bar.x).toBeGreaterThanOrEqual(chip.x + chip.width);
  // And the chip holds only the pin and the name — the refresh control is in the bar
  await expect(w.locator('.item-filename .item-ctl-redo')).toHaveCount(0);
  await expect(w.locator('.item-control-bar .item-ctl-redo')).toBeVisible();
  // And the bar holds, left to right: the refresh button, the scripts checkbox, the spinner slot
  const order = await w.locator('.item-control-bar-box').evaluate((el) => [...el.children].map((c) => c.dataset.ctl));
  expect(order).toEqual(['redo', 'scripts', 'capture']);
  // And the bar is the chip's twin: its panel box the chip's box in size, and its button the pin
  const barBox = await w.locator('.item-control-bar-box').boundingBox();
  const chipBox = await w.locator('.item-filename-box').boundingBox();
  const pin = await w.locator('.item-pin').boundingBox();
  const redo = await w.locator('.item-ctl-redo').boundingBox();
  expect(Math.abs(barBox.height - chipBox.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(barBox.y - chipBox.y)).toBeLessThanOrEqual(1);
  expect(redo.height).toBe(pin.height);
  expect(redo.width).toBe(pin.width);
});

test('the capture bar is hidden in BOARD mode and appears with the chip in INTERACT', async ({ page, pinboard }) => {
  // Given a captured page in BOARD mode
  const id = await capturedPage(page, pinboard);
  const w = wrapper(page, id);
  await expect(w.locator('.item-filename')).toBeHidden();
  await expect(w.locator('.item-control-bar')).toBeHidden();
  // When the item is put in INTERACT
  await enterInteract(page, id);
  // Then both show together
  await expect(w.locator('.item-filename')).toBeVisible();
  await expect(w.locator('.item-control-bar')).toBeVisible();
});

test('the capture bar hides with the chip when INTERACT is left', async ({ page, pinboard }) => {
  // Given a captured page in INTERACT
  const id = await capturedPage(page, pinboard);
  await enterInteract(page, id);
  const w = wrapper(page, id);
  await expect(w.locator('.item-control-bar')).toBeVisible();
  // When empty board is clicked
  await page.mouse.click(10, 400);
  await page.waitForFunction(() => document.documentElement.dataset.interact !== '1', null, { timeout: 5000 });
  // Then both are hidden again
  await expect(w.locator('.item-filename')).toBeHidden();
  await expect(w.locator('.item-control-bar')).toBeHidden();
});

test('a pinned captured page keeps its file name shown but not its controls', async ({ page, pinboard }) => {
  // Given a captured page in BOARD mode whose file name is pinned
  const id = await capturedPage(page, pinboard);
  const w = wrapper(page, id);
  await page.evaluate((id) => { document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).pinned = true; document.getElementById('app').__pinboard.board.render(); }, id);
  // When nothing else is done to it
  // Then the chip stays on screen and the bar does not: the pin keeps the name, never the controls
  await expect(w.locator('.item-filename')).toBeVisible();
  await expect(w.locator('.item-control-bar')).toBeHidden();
});

test('a pinned captured page shows its controls again while the modifier is held over it', async ({ page, pinboard }) => {
  // Given a pinned captured page in BOARD mode, the pointer off it (the paste left it there)
  const id = await capturedPage(page, pinboard);
  const w = wrapper(page, id);
  await page.evaluate((id) => { document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id).pinned = true; document.getElementById('app').__pinboard.board.render(); }, id);
  await expect(w.locator('.item-control-bar')).toBeHidden();
  // When the interact modifier is held and the pointer is brought onto the item
  await page.mouse.move(5, 400);
  await holdAltOver(page, id);
  // Then the bar appears, like any interacted item's
  await expect(w.locator('.item-control-bar')).toBeVisible();
  await releaseAlt(page);
  await expect(w.locator('.item-control-bar')).toBeHidden();
});

test('the scripts box is unticked by default, and ticking it then refreshing captures the page with its scripts', async ({ page, pinboard }) => {
  // Given a captured page in INTERACT, saved without scripts
  const id = await capturedPage(page, pinboard);
  await enterInteract(page, id);
  const w = wrapper(page, id);
  const box = w.locator('.item-ctl-box');
  await expect(box).not.toBeChecked();
  const { src } = await firstItem(page);
  expect(hasScriptBody(readFileSync(join(pinboard.root, src), 'utf8'))).toBe(false);
  // When the box is ticked and the refresh button pressed
  await box.check();
  await expect(box).toBeChecked();
  const file = join(pinboard.root, src);
  const mtimeBefore = statSync(file).mtimeMs;
  await w.locator('.item-ctl-redo').click();
  // Then the capture runs (spinner in the bar, rightmost) and the same file now holds the script
  await expect(w).toHaveClass(/capturing/, { timeout: 5000 });
  const spin = await w.locator('.item-ctl-capture').boundingBox();
  const scriptsBox = await w.locator('.item-ctl-scripts').boundingBox();
  const redoBox = await w.locator('.item-ctl-redo').boundingBox();
  expect(spin.x).toBeGreaterThanOrEqual(scriptsBox.x + scriptsBox.width);
  expect(scriptsBox.x).toBeGreaterThanOrEqual(redoBox.x + redoBox.width);
  await expect(w).not.toHaveClass(/capturing/, { timeout: 60000 });
  await expect.poll(() => statSync(file).mtimeMs > mtimeBefore).toBe(true);
  expect(hasScriptBody(readFileSync(file, 'utf8'))).toBe(true);
  // And the tick is the item's, saved with the board
  expect((await firstItem(page)).scripts).toBe(true);
  await expect.poll(() => pinboard.savedBoard().tabs[0].items[0].scripts).toBe(true);
});

test('the page on screen changes to the re-downloaded one with no browser reload', async ({ page, pinboard }) => {
  // Given a captured page showing the SNAPSHOT — its script is not in the file, so the
  // button cannot answer a click — in INTERACT
  const id = await capturedPage(page, pinboard);
  await enterInteract(page, id);
  const ping = page.frameLocator(joinSelector(id) + ' iframe.item-html').locator('#ping');
  await ping.click();
  await expect(ping).toHaveText('ping');
  // When the scripts box is ticked and the page is fetched again over the same file
  await wrapper(page, id).locator('.item-ctl-box').check();
  await wrapper(page, id).locator('.item-ctl-redo').click();
  await expect(wrapper(page, id)).toHaveClass(/capturing/, { timeout: 5000 });
  await expect(wrapper(page, id)).not.toHaveClass(/capturing/, { timeout: 60000 });
  // Then the frame on screen is the re-downloaded page, scripts and all — the button now
  // answers — and the browser was never reloaded
  await ping.click();
  await expect(ping).toHaveText('pong');
});

// Enter INTERACT for one item by double-clicking 60,50 into its box (the centre of a 960×640
// item can be below the viewport, where a click reaches nothing).
async function enterInteract(page, id) {
  const bb = await wrapper(page, id).boundingBox();
  await page.mouse.dblclick(bb.x + 60, bb.y + 50);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
}

// ---------- the re-download button ----------

test('the re-download button on a captured page fetches it again over the same file', async ({ page, pinboard }) => {
  // Given a captured page in INTERACT (so its chip shows), with the re-download button visible
  const id = await capturedPage(page, pinboard);
  const cap = await firstItem(page);   // its src is the media/ file now
  // 60,50 into its box: the item's centre can be below the viewport (960×640 at the centre of
  // a 720-high page), where a click reaches nothing.
  const bb = await wrapper(page, id).boundingBox();
  await page.mouse.dblclick(bb.x + 60, bb.y + 50);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  const btn = wrapper(page, id).locator('.item-ctl-redo');
  await expect(btn).toBeVisible();
  const file = join(pinboard.root, cap.src);
  const mtimeBefore = statSync(file).mtimeMs;
  const filesBefore = mediaFiles(pinboard);
  // When the button is clicked
  await btn.click();
  // Then the same file is rewritten (a newer mtime), and no second file appears
  await expect(wrapper(page, id)).toHaveClass(/capturing/, { timeout: 5000 });
  await expect(wrapper(page, id)).not.toHaveClass(/capturing/, { timeout: 60000 });
  expect(statSync(file).mtimeMs).toBeGreaterThan(mtimeBefore);
  expect(mediaFiles(pinboard)).toEqual(filesBefore);
  // And the item still shows the page from that file
  expect((await firstItem(page)).src).toBe(cap.src);
  await expect(wrapper(page, id).locator('iframe.item-html')).toBeVisible();
});

// ---------- a file link ----------

test('pasting an image URL places an image item directly, with no spinner phase', async ({ page, pinboard }) => {
  // Given an empty board
  await openPage(pinboard);
  // When an image address is pasted
  await pasteClipboard(page, { text: pinboard.baseUrl + 'fixtures/checker.png' });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 5000 });
  const { id } = await firstItem(page);
  // Then the item becomes an image, and was never marked capturing for long enough to see
  await becameType(page, id, 'image');
  await expect(wrapper(page, id)).not.toHaveClass(/capturing/);
  await expect(wrapper(page, id).locator('img.item-image')).toBeVisible();
  // And it remembers the address, so it can be re-downloaded
  const it = await firstItem(page);
  expect(it.type).toBe('image');
  expect(it.src.startsWith('media/checker')).toBe(true);
  expect(it.url).toBe(pinboard.baseUrl + 'fixtures/checker.png');
});

// ---------- failure ----------

test('a URL the server cannot fetch leaves the link item and shows one toast naming the host', async ({ page, pinboard }) => {
  // Given an empty board, and the files media/ already holds (a worker's project is shared)
  await openPage(pinboard);
  const filesBefore = mediaFiles(pinboard);
  // When an address nothing answers is pasted (a closed local port: refused at once, offline)
  await pasteClipboard(page, { text: 'http://127.0.0.1:1/nothing' });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 5000 });
  const { id } = await firstItem(page);
  // Then the capture ends, the item is still a link, and the toast names the host
  await expect(wrapper(page, id)).not.toHaveClass(/capturing/, { timeout: 10000 });
  expect((await firstItem(page)).type).toBe('link');
  await expect(page.getByText('Could not capture 127.0.0.1:1')).toBeVisible();
  // And no file was written for it
  expect(mediaFiles(pinboard)).toEqual(filesBefore);
});
