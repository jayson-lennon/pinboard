// Capture: a web address pasted as text is captured by the server (SingleFile CLI over
// headless Chromium) and the same item becomes an html item showing the page. The worker's
// own server is both pinboard and "the web": it serves test/fixtures at /fixtures/, so the
// capture target is local and nothing touches the network.
//
// The chip specs at the end (a captured page's chip: two rows, truncation, the tooltip) are
// about what the chip SAYS, which is a pure function of the item — so they arrange a seeded
// pinned html item that remembers an address, with a real file in media/, and never run a
// capture. Only the last of them walks the real paste-and-capture path.
//
// Skipped whole, as a skip and never a failure, when the CLI or a browser is not installed.
import { test, expect, pasteClipboard, holdAltOver, releaseAlt } from './fixture.mjs';
import { existsSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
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

test('a page captured from a paste shows the address it was captured from above its file name', async ({ page, pinboard }) => {
  // Given a page captured from a pasted address, in INTERACT so its chip shows
  const id = await capturedPage(page, pinboard);
  await enterInteract(page, id);
  // When the chip's rows are read
  const w = wrapper(page, id);
  const [url, name] = await Promise.all([w.locator('.item-filename-url').textContent(), w.locator('.item-filename-name').textContent()]);
  // Then the address row is the pasted address, verbatim, and the name row is the file the
  // capture wrote — its title, not its address
  expect(url).toBe(pinboard.baseUrl + 'fixtures/page/index.html');
  expect(name).toBe('Capture Fixture.html');
  // And the two rows are stacked, the address above the name, both inside the chip's box
  const [urlBox, nameBox, chipBox] = await Promise.all([w.locator('.item-filename-url').boundingBox(), w.locator('.item-filename-name').boundingBox(), w.locator('.item-filename-box').boundingBox()]);
  expect(urlBox.y + urlBox.height).toBeLessThanOrEqual(nameBox.y + 1);
  expect(nameBox.y + nameBox.height).toBeLessThanOrEqual(chipBox.y + chipBox.height);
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

test('the capture bar sits at the item\'s top-right, above its box, on the chip\'s first row', async ({ page, pinboard }) => {
  // Given a captured page in INTERACT (so the chip and the bar both show)
  const id = await capturedPage(page, pinboard);
  await enterInteract(page, id);
  const w = wrapper(page, id);
  // When the boxes are measured
  const item = await w.boundingBox();
  const bar = await w.locator('.item-control-bar').boundingBox();
  const chip = await w.locator('.item-filename').boundingBox();
  const barBox = await w.locator('.item-control-bar-box').boundingBox();
  const chipBox = await w.locator('.item-filename-box').boundingBox();
  const urlRow = await w.locator('.item-filename-url').boundingBox();
  const nameRow = await w.locator('.item-filename-name').boundingBox();
  // Then the bar is flush with the item's right edge — or, when the item runs past the
  // usable area (this 960-wide item at the centre does), with that edge, clear of the rail;
  // and entirely above the item's top edge
  const rail = await page.locator('#rail').boundingBox();
  const usableRight = rail ? rail.x : page.viewportSize().width;
  expect(Math.abs(bar.x + bar.width - Math.min(item.x + item.width, usableRight))).toBeLessThanOrEqual(1);
  expect(bar.x + bar.width).toBeLessThanOrEqual(usableRight + 1);
  expect(bar.y + bar.height).toBeLessThanOrEqual(item.y + 1);
  // And the bar keeps its own one-row box, 22px, beside a chip that holds two rows: its top
  // is the chip's top, its box ends inside the chip's height, and it is centred on the
  // chip's FIRST row (the address), not on the chip
  expect(Math.abs(barBox.height - 22)).toBeLessThanOrEqual(1);
  expect(Math.abs(barBox.y - chipBox.y)).toBeLessThanOrEqual(1);
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(chipBox.y + chipBox.height);
  expect(Math.abs((barBox.y + barBox.height / 2) - (urlRow.y + urlRow.height / 2))).toBeLessThanOrEqual(1);
  // And it is to the chip's right, not overlapping it — the chip's reach (the outer box,
  // which runs down to the item's edge) and the bar's reach share a top and never cross
  expect(bar.x).toBeGreaterThanOrEqual(chip.x + chip.width);
  expect(Math.abs(bar.y - chip.y)).toBeLessThanOrEqual(1);
  // And the bar's box never covers the chip's second row, however tall the chip
  expect(barBox.x).toBeGreaterThanOrEqual(chipBox.x + chipBox.width);
  // And the chip holds only the pin and the text — the refresh control is in the bar
  await expect(w.locator('.item-filename .item-ctl-redo')).toHaveCount(0);
  await expect(w.locator('.item-control-bar .item-ctl-redo')).toBeVisible();
  // And the bar holds, left to right: the refresh button, the scripts checkbox, the spinner slot
  const order = await w.locator('.item-control-bar-box').evaluate((el) => [...el.children].map((c) => c.dataset.ctl));
  expect(order).toEqual(['redo', 'scripts', 'capture']);
  // And the bar's button is the pin's twin in size
  const pin = await w.locator('.item-pin').boundingBox();
  const redo = await w.locator('.item-ctl-redo').boundingBox();
  expect(redo.height).toBe(pin.height);
  expect(redo.width).toBe(pin.width);
  // And the name row sits below the address row, both inside the chip's box
  expect(nameRow.y).toBeGreaterThanOrEqual(urlRow.y + urlRow.height - 1);
  expect(nameRow.y + nameRow.height).toBeLessThanOrEqual(chipBox.y + chipBox.height);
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

// ---------- escaping ----------

// SingleFile writes every `</` in a classic inline script body as `<\/`. A regex literal
// that ends in `<` — `'a < b'.replace(/</g, …)` — then becomes `/<\/g`, never closes, and
// the whole body fails to parse. The fixture's button proves the repair: it only answers a
// click when the script parsed, and what it writes is the regex's own output.
const ESCAPING = 'fixtures/page/escaping.html';

test('a captured page whose script closes a regex on < still runs that script when shown', async ({ page, pinboard }) => {
  // Given an empty board showing the scripts-kept capture of the escaping fixture
  await openPage(pinboard);
  await pasteClipboard(page, { text: pinboard.baseUrl + ESCAPING });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 5000 });
  const { id } = await firstItem(page);
  await becameType(page, id, 'html');
  await enterInteract(page, id);
  const w = wrapper(page, id);
  await w.locator('.item-ctl-box').check();
  await w.locator('.item-ctl-redo').click();
  await expect(w).toHaveClass(/capturing/, { timeout: 5000 });
  await expect(w).not.toHaveClass(/capturing/, { timeout: 60000 });
  // When the button is clicked in the shown page
  const frame = page.frameLocator(joinSelector(id) + ' iframe.item-html');
  await frame.locator('#escape').click();
  // Then the script ran and escaped a literal through its regex — impossible while the
  // body's `</` was written as `<\/` and the regex never closed
  await expect(frame.locator('#escaped')).toHaveText('a &lt; b');
});

test('a capture repairs a classic script body and leaves module and data blocks byte-identical', async ({ page, pinboard }) => {
  // Given a captured page, scripts kept, from the fixture carrying a module and a JSON-LD
  // block as well as the classic body that breaks
  await openPage(pinboard);
  await pasteClipboard(page, { text: pinboard.baseUrl + ESCAPING });
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 1, null, { timeout: 5000 });
  const { id } = await firstItem(page);
  await becameType(page, id, 'html');
  const { src } = await firstItem(page);
  await enterInteract(page, id);
  const w = wrapper(page, id);
  await w.locator('.item-ctl-box').check();
  await w.locator('.item-ctl-redo').click();
  await expect(w).toHaveClass(/capturing/, { timeout: 5000 });
  await expect(w).not.toHaveClass(/capturing/, { timeout: 60000 });
  // When the file on disk is read
  const saved = readFileSync(join(pinboard.root, src), 'utf8');
  // Then the classic body holds the regex as written — `</` and not `<\/`
  expect(saved).toContain(".replace(/</g, '&lt;')");
  // And the module body and the JSON-LD block are exactly what the CLI printed: their
  // bodies were never escaped, so they keep their own literal characters
  expect(saved).toContain("const moduleLiteral = '</div>';");
  expect(saved).toContain('{"note":"a</b"}');
});

// ---------- a captured page's chip ----------

// A captured page's chip says where the page came from: the address over the file's name,
// two rows at the pushpin's right. The arrangement is a seeded pinned html item that
// remembers an address, with a real file in media/ — the chip's text is a pure function of
// the item (chip.js), so no capture is run here.
// A captured page's chip says where the page came from: the address over the file's name,
// two rows at the pushpin's right. The arrangement is a seeded pinned html item that
// remembers an address, with a real file in media/ — the chip's text is a pure function of
// the item (chip.js), so no capture is run here.
const CHIP_PAGE = { id: 'page1', type: 'html', src: 'media/Capture Fixture.html', url: 'https://example.com/docs/setup?x=1', x: 200, y: 300, w: 480, h: 320, rotation: 0, pinned: true };
// Seed a pinned html item that remembers an address, its page written into media/, and open
// the board on it. Waits until the chip's address row has been written: every spec here
// reads the chip, so the board is up once its text is.
async function seedCapturedPage(page, pinboard, over = {}) {
  writeFileSync(join(pinboard.root, 'media', 'Capture Fixture.html'), readFileSync(new URL('../test/fixtures/widget.html', import.meta.url)));
  pinboard.seedBoard([{ name: 'T', items: [{ ...CHIP_PAGE, ...over }] }]);
  await pinboard.openPage();
  await expect(page.locator('.item[data-id="page1"] .item-filename-url')).toHaveText(over.url ?? CHIP_PAGE.url);
}
// The chip's boxes and texts, measured in one pass: every row plus the chip, its visible
// box, the pin and the item, with each text row's scroll and client widths (for ellipsis).
const chipRows = (page) => page.locator('.item[data-id="page1"]').evaluate((el) => {
  const box = (n) => { const b = el.querySelector(n).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  const row = (n) => { const e = el.querySelector(n); const b = box(n); return { ...b, text: e.textContent, hidden: e.hidden, sw: e.scrollWidth, cw: e.clientWidth }; };
  const item = el.getBoundingClientRect();
  return { url: row('.item-filename-url'), name: row('.item-filename-name'), chip: box('.item-filename'), box: box('.item-filename-box'), pin: box('.item-pin'), item: { x: item.x, y: item.y, w: item.width, h: item.height }, title: el.querySelector('.item-filename-box').title };
});

test('a captured page\'s chip shows the address above the file name, with the pin at its left', async ({ page, pinboard }) => {
  // Given a pinned captured page whose file name is not its address
  await seedCapturedPage(page, pinboard);
  // When the chip's two rows are read
  const rows = await chipRows(page);
  // Then the address is the stored one, verbatim with its scheme, above the file's name; the
  // name row is the bare file, never its folder
  expect(rows.url.text).toBe('https://example.com/docs/setup?x=1');
  expect(rows.name.text).toBe('Capture Fixture.html');
  expect(rows.url.hidden).toBe(false);
  expect(rows.name.hidden).toBe(false);
  // And the address row is above the name row, both inside the chip's box, and the pin is
  // at their left, vertically centred on the two-row box
  expect(rows.url.y + rows.url.h).toBeLessThanOrEqual(rows.name.y + 1);
  expect(rows.pin.x + rows.pin.w).toBeLessThanOrEqual(rows.url.x + 1);
  expect(Math.abs((rows.pin.y + rows.pin.h / 2) - (rows.box.y + rows.box.h / 2))).toBeLessThanOrEqual(1);
  // And the chip's tooltip carries both, on two lines
  expect(rows.title).toBe('https://example.com/docs/setup?x=1\nCapture Fixture.html');
});

test('a chip truncates a long address on one line and never widens past its item', async ({ page, pinboard }) => {
  // Given a pinned captured page whose address is far longer than the item is wide
  await seedCapturedPage(page, pinboard, { url: 'https://example.com/' + 'a-very-long-path-segment/'.repeat(12) + 'index.html?query=' + 'v'.repeat(40) });
  // When the chip is measured
  const rows = await chipRows(page);
  // Then the address row is ONE line high and clipped with an ellipsis, and the name row too
  expect(rows.url.h).toBeLessThanOrEqual(17);
  expect(rows.name.h).toBeLessThanOrEqual(17);
  expect(rows.url.sw).toBeGreaterThan(rows.url.cw);
  // And the chip's box is no wider than the item
  expect(rows.box.w).toBeLessThanOrEqual(rows.item.w + 1);
});

test('on a narrow item the chip and the control bar keep their own rows and never overlap', async ({ page, pinboard }) => {
  // Given a pinned captured page only 150px wide, interacted, so its chip and its control
  // bar are both showing above it
  await seedCapturedPage(page, pinboard, { w: 150, url: 'https://example.com/' + 'long/'.repeat(30) });
  const bb = await page.locator('.item[data-id="page1"]').boundingBox();
  await page.mouse.dblclick(bb.x + 40, bb.y + 40);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // When the chip's box and the bar's box are measured
  const [box, barBox, item] = await Promise.all([page.locator('.item[data-id="page1"] .item-filename-box').boundingBox(), page.locator('.item[data-id="page1"] .item-control-bar-box').boundingBox(), page.locator('.item[data-id="page1"]').boundingBox()]);
  // Then each keeps its own height, the bar's top is the chip's top, and their boxes do not
  // cross: the bar starts at or after the chip's right edge, inside the item's width
  expect(Math.abs(barBox.y - box.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(barBox.height - 22)).toBeLessThanOrEqual(1);
  expect(barBox.x).toBeGreaterThanOrEqual(box.x + box.width);
  expect(barBox.x + barBox.width).toBeLessThanOrEqual(Math.min(item.x + item.width, (await page.locator('#rail').boundingBox())?.x ?? page.viewportSize().width) + 1);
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
