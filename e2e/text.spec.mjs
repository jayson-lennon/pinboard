// Document items (markdown, code, plain text), the placeholder for an unreadable file, the
// sandbox, and the theme system: the mode toggle, persistence, system-follows-OS, the picker,
// and a theme dropped into the live project.
import { test, expect, firefoxBroken, dropFiles, holdAltOver, releaseAlt, selectItem, waitForSavedBoard, pasteClipboard } from './fixture.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const fx = (name, mime) => ({ name, mimeType: mime, buffer: readFileSync(new URL('../test/fixtures/' + name, import.meta.url)) });
const NOTES = fx('notes.md', 'text/markdown');
const HELLO = fx('hello.py', 'text/x-python');
const CONFIG = fx('config.json', 'application/json');
const PLAIN = fx('plain.txt', 'text/plain');
const LATIN1 = fx('latin1.txt', 'text/plain');
const SCRIPT = fx('script.md', 'text/markdown');

// A complete drop-in dark theme: the header names its TextMate palette, and the body defines
// the full variable set. A theme missing any variable is skipped by discovery (themes.js),
// so the set here must be whole.
const SEPIA = '/* theme name=Sepia mode=dark */\n[data-theme="sepia"]{\n  --bg:#2b2416;--bg-grid:#3a3122;--bg-panel:#1f1a10;--bg-panel-2:#3a3122;--fg:#e8dcc0;--fg-dim:#9c8f74;--accent:#d9a05b;--amber:#e0b45a;--border:#4a3f2a;--shadow:rgba(0,0,0,.5);--on-accent:#1b1408;--on-amber:#1b1408;--item-bg:#241e13;\n}\n';
const BROKEN = '/* this file has no theme header so it must be ignored */\n[data-theme="broken"]{ --bg:#f0f; }\n';
// Sepia's own code palette — NOT one the app ships, so a frame that paints it proves the palette
// came from the dropped-in folder and not from a fallback. Its background is the theme's own
// --bg so the document matches the board around it; its keyword colour is a warm accent that
// no shipped dark palette uses.
const SEPIA_BG = 'rgb(43, 36, 22)';
const SEPIA_KW = 'rgb(217, 160, 91)';
const SEPIA_PALETTE = { name: 'Sepia', type: 'dark', colors: { 'editor.background': '#2b2416', 'editor.foreground': '#e8dcc0' }, tokenColors: [{ scope: ['keyword', 'storage.type', 'entity.name.function'], settings: { foreground: '#d9a05b' } }] };

const theme = (page) => page.evaluate(() => document.documentElement.dataset.theme);
const modeBtn = (page) => page.evaluate(() => document.querySelector('.mode-btn')?.textContent ?? '');
const itemFrames = (page) => page.locator('.item iframe');
const count = (page) => page.evaluate(() => document.querySelectorAll('.item').length);

// Read the inner DOM of the n-th item's frame (same-origin srcdoc, so contentDocument works).
const inFrame = (page, n, fn) => page.evaluate(({ n, src }) => { const d = document.querySelectorAll('.item iframe')[n]?.contentDocument; if (!d) return null; return (new Function('d', 'return (' + src + ')(d)'))(d); }, { n, src: fn.toString() });

// Drop, then wait until `want` document frames exist AND each has rendered its body. The
// frame element appears at once but its srcdoc is set only after the fetch and the syntax
// highlight finish, so "an iframe exists" is not "the document is in it" — wait on the content.
async function dropAndWait(page, files, want) {
  await dropFiles(page, files, { x: 200, y: 200 });
  await page.waitForFunction((want) => {
    const frames = [...document.querySelectorAll('.item iframe')];
    return frames.length >= want && frames.every((f) => (f.contentDocument?.body?.childElementCount ?? 0) > 0);
  }, want, { timeout: 10000 });
}

// ---------- document items ----------

test('a dropped markdown file becomes a document item with its heading, list, table, link and code', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When notes.md is dropped
  await dropAndWait(page, [NOTES], 1);
  // Then the frame holds an h1, a list, a 2-column table, a link, and highlighted code
  const h1 = await inFrame(page, 0, (d) => d.querySelector('h1')?.textContent);
  expect(h1).toBe('Release notes');
  expect(await inFrame(page, 0, (d) => d.querySelectorAll('ul li').length)).toBeGreaterThan(0);
  expect(await inFrame(page, 0, (d) => d.querySelectorAll('table th').length)).toBe(2);
  expect(await inFrame(page, 0, (d) => d.querySelector('a')?.getAttribute('href'))).toBeTruthy();
  expect(await inFrame(page, 0, (d) => d.querySelectorAll('pre code .shiki, pre code [class*="shiki"], pre code span[style]').length)).toBeGreaterThan(0);
});

test('a Python file becomes a code item with syntax colours', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When hello.py is dropped
  await dropAndWait(page, [HELLO], 1);
  // Then its frame has more than one coloured span (keywords and strings differ)
  const colours = await inFrame(page, 0, (d) => new Set([...d.querySelectorAll('pre code span, pre code [style]')].map((s) => s.style.color || getComputedStyle(s).color)).size);
  expect(colours).toBeGreaterThan(1);
});

test('a JSON file becomes a code item with coloured tokens', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When config.json is dropped
  await dropAndWait(page, [CONFIG], 1);
  // Then its frame has coloured tokens
  expect(await inFrame(page, 0, (d) => d.querySelectorAll('pre code span[style], pre code [class]').length)).toBeGreaterThan(0);
});

test('a plain text file becomes a monospace text item', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When plain.txt is dropped
  await dropAndWait(page, [PLAIN], 1);
  // Then the frame's code block is in a monospace font (the body itself is prose)
  const font = await inFrame(page, 0, (d) => getComputedStyle(d.querySelector('pre') || d.body).fontFamily);
  expect(font).toMatch(/mono|menlo|consolas/i);
  expect(await inFrame(page, 0, (d) => d.body.textContent)).toMatch(/plain/i);
});

test('a file that is not valid UTF-8 renders a "Not a text file" placeholder instead of garbage', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When latin1.txt is dropped
  await dropFiles(page, [LATIN1], { x: 200, y: 200 });
  await page.waitForSelector('.item-placeholder', { timeout: 10000 });
  // Then the placeholder names the problem and the file
  const text = await page.locator('.item-placeholder').textContent();
  expect(text).toMatch(/Not a text file/);
  expect(text).toMatch(/latin1\.txt/);
  await expect(page.locator('.item-placeholder')).toHaveCSS('border-style', 'dashed');
});

test('a markdown file with a script tag shows the script as literal text and never runs it', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When script.md is dropped
  await dropAndWait(page, [SCRIPT], 1);
  // Then no script element exists in the frame and the angle brackets are visible text
  expect(await inFrame(page, 0, (d) => d.querySelectorAll('script, img').length)).toBe(0);
  expect(await inFrame(page, 0, (d) => d.body.textContent)).toMatch(/<script>/);
  // And the sandboxed frame allows same-origin only, never scripts
  const sandbox = await page.evaluate(() => document.querySelector('.item iframe')?.getAttribute('sandbox'));
  expect(sandbox).toBe('allow-same-origin');
  expect(sandbox).not.toMatch(/allow-scripts/);
});

test('document frames are sandboxed with allow-same-origin only', async ({ page, pinboard }) => {
  // Given a board with a markdown item
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropAndWait(page, [NOTES], 1);
  // When the frame's sandbox attribute is read
  const sandbox = await itemFrames(page).first().getAttribute('sandbox');
  // Then it is exactly allow-same-origin
  expect(sandbox).toBe('allow-same-origin');
});

// ---------- interact ----------

test('double-clicking a document item enters INTERACT and lets the frame scroll', async ({ page, pinboard }) => {
  // Given a markdown item (taller than its box, so it scrolls)
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropAndWait(page, [NOTES], 1);
  const b = await itemFrames(page).first().boundingBox();
  // When it is double-clicked
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  // Then the page mode is interact, the item is outlined, and the frame scrolls on wheel
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  await expect(page.locator('.item.interact .item-content').first()).toHaveCSS('outline-style', 'solid');
  const before = await inFrame(page, 0, (d) => d.documentElement.scrollTop);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, 200);
  await page.waitForFunction((before) => (document.querySelectorAll('.item iframe')[0]?.contentDocument?.documentElement.scrollTop ?? 0) > before, before, { timeout: 3000 });
  expect(await inFrame(page, 0, (d) => d.documentElement.scrollTop)).toBeGreaterThan(before);
});

// ---------- theme mode ----------

// The toggle cycles light → dark → system → light (themes/toggle.js MODE_ORDER), so from
// dark it takes two clicks to reach light (dark → system → light). Click until the MODE is
// `want` — judged by the persisted field, never by the applied theme, because in system mode
// the applied theme is whatever the OS says (and headless Chrome defaults to light).
async function clickModeTo(page, want) {
  for (let i = 0; i < 3; i++) {
    const mode = await page.evaluate(() => document.getElementById('app').__pinboard.store.board.mode);
    if (mode === want) break;
    await page.click('.mode-btn');
    await page.waitForTimeout(120);
  }
  await page.waitForFunction((want) => document.getElementById('app').__pinboard.store.board.mode === want, want, { timeout: 4000 });
}

test('the mode toggle cycles dark → system → light → dark and each step applies', async ({ page, pinboard }) => {
  // Given a board in explicit dark mode
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sonokai', null, { timeout: 4000 });
  // When the toggle is clicked three times
  const seen = [await modeBtn(page)];
  await page.click('.mode-btn');
  await page.waitForFunction(() => /system/.test(document.querySelector('.mode-btn')?.textContent || ''), null, { timeout: 4000 });
  seen.push(await modeBtn(page));
  await page.click('.mode-btn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  seen.push(await modeBtn(page));
  await page.click('.mode-btn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sonokai', null, { timeout: 4000 });
  seen.push(await modeBtn(page));
  // Then it went dark → system → light → dark, one step per click
  expect(seen[0]).toMatch(/dark/);
  expect(seen[0]).not.toMatch(/system/);
  expect(seen[1]).toMatch(/system/);
  expect(seen[2]).toMatch(/light/);
  expect(seen[2]).not.toMatch(/system/);
  expect(seen[3]).toMatch(/dark/);
  expect(seen[3]).not.toMatch(/system/);
});

test('a fresh board starts in system mode and one click on the toggle turns it light', async ({ page, pinboard }) => {
  // Given a fresh board (the default mode is system, following the OS)
  pinboard.seedBoard([{ name: 'T' }], { mode: 'system' });
  await pinboard.openPage();
  await page.waitForFunction(() => document.documentElement.dataset.theme, null, { timeout: 4000 });
  // When the mode button is clicked once (system → light)
  await page.click('.mode-btn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  // Then the board is light and the button says light, not system
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const [r, g, b] = bg.match(/\d+/g).map(Number);
  expect(r + g + b).toBeGreaterThan(600);
  expect(await modeBtn(page)).toMatch(/light/);
  expect(await modeBtn(page)).not.toMatch(/system/);
});

test('document items follow the mode: a code item is light under a light app', async ({ page, pinboard }) => {
  // Given a code item on a dark board
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await dropAndWait(page, [HELLO], 1);
  // For a code item the panel colour is the <pre>'s (the body is transparent: the mode
  // remap sits on <html>, above the inline palette variables on <body>). Read the <pre>.
  const docBg = () => inFrame(page, 0, (d) => getComputedStyle(d.querySelector('pre')).backgroundColor);
  // The document palette is lazy-loaded; wait until the panel colour resolves.
  await page.waitForFunction(() => { const d = document.querySelector('.item iframe')?.contentDocument; const p = d?.querySelector('pre'); return p && getComputedStyle(p).backgroundColor !== 'rgba(0, 0, 0, 0)'; }, null, { timeout: 8000 });
  const darkBg = await docBg();
  // When the toggle is cycled to light mode (dark → system → light)
  await clickModeTo(page, 'light');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  await page.waitForFunction((was) => { const d = document.querySelector('.item iframe')?.contentDocument; const p = d?.querySelector('pre'); return p && getComputedStyle(p).backgroundColor !== was; }, darkBg, { timeout: 8000 });
  // Then the panel's background changed and is now light
  const lightBg = await docBg();
  expect(lightBg).not.toBe(darkBg);
  const [r, g, b] = lightBg.match(/\d+/g).map(Number);
  expect(r + g + b).toBeGreaterThan(600);
});

// The prose colours of a markdown frame come from --doc-* variables the stylesheet remaps by
// [data-mode]. A remap that resolves to nothing leaves every prose element black — invisible
// on a dark board — so these read the computed ink against the computed paper, in both modes.
const rgb = (s) => (s.match(/\d+/g) || []).map(Number);
const sum = (s) => rgb(s).reduce((a, v) => a + v, 0);
const proseInk = (page) => inFrame(page, 0, (d) => getComputedStyle(d.querySelector('.doc-prose p')).color);
const prosePaper = (page) => inFrame(page, 0, (d) => getComputedStyle(d.body).backgroundColor);
// The palette is lazy-loaded: the body is transparent until its --doc-* variables resolve.
const waitProsePainted = (page) => page.waitForFunction(() => { const d = document.querySelector('.item iframe')?.contentDocument; return d && getComputedStyle(d.body).backgroundColor !== 'rgba(0, 0, 0, 0)'; }, null, { timeout: 8000 });

test('a markdown item on a dark board shows light prose on dark paper, never black', async ({ page, pinboard }) => {
  // Given a markdown item on a dark board
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await dropAndWait(page, [NOTES], 1);
  await waitProsePainted(page);
  // When the computed prose ink and paper are read
  const ink = await proseInk(page);
  const paper = await prosePaper(page);
  // Then the ink is lighter than the paper, and is not the black a failed remap falls back to
  expect(ink).not.toBe('rgb(0, 0, 0)');
  expect(sum(ink)).toBeGreaterThan(sum(paper));
  // And the heading follows the same foreground as the paragraph
  const h1 = await inFrame(page, 0, (d) => getComputedStyle(d.querySelector('h1')).color);
  expect(h1).toBe(ink);
});

test('switching a dark board to light flips a markdown item\'s prose to dark ink on light paper, in place', async ({ page, pinboard }) => {
  // Given a markdown item on a dark board, its prose ink read
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await dropAndWait(page, [NOTES], 1);
  await waitProsePainted(page);
  const darkInk = await proseInk(page);
  // When the toggle is cycled to light mode (dark → system → light)
  await clickModeTo(page, 'light');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  await page.waitForFunction((was) => { const d = document.querySelector('.item iframe')?.contentDocument; const p = d?.querySelector('.doc-prose p'); return p && getComputedStyle(p).color !== was; }, darkInk, { timeout: 8000 });
  // Then the prose is dark ink on light paper
  const lightInk = await proseInk(page);
  const lightPaper = await prosePaper(page);
  expect(sum(lightInk)).toBeLessThan(sum(lightPaper));
  // And it is the same frame, never reloaded: still one item, still the same document
  await expect(itemFrames(page)).toHaveCount(1);
  expect(await inFrame(page, 0, (d) => d.querySelector('h1')?.textContent)).toBe('Release notes');
});

test('the light mode and the items survive a reload', async ({ page, pinboard }) => {
  // Given a light board with two document items
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await dropAndWait(page, [NOTES, HELLO], 2);
  await clickModeTo(page, 'light');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  // When the save carrying the light mode AND both items has landed and the page reloads
  await expect.poll(() => { const b = pinboard.savedBoard(); return b?.mode === 'light' && b.tabs[0].items.length === 2; }, { timeout: 8000 }).toBe(true);
  const saved = pinboard.savedBoard();
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#rail .tab');
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 2, null, { timeout: 10000 });
  // Then board.json records the light mode and the app came back light with both items
  expect(saved.mode).toBe('light');
  expect(await theme(page)).toBe('one-light');
  expect(await count(page)).toBe(2);
  expect(await modeBtn(page)).toMatch(/light/);
});

test('system mode follows the OS colour scheme', async ({ page, pinboard }) => {
  // Given a board in system mode (seeded: mode is a persisted field)
  pinboard.seedBoard([{ name: 'T' }], { mode: 'system' });
  await pinboard.openPage();
  await page.waitForFunction(() => document.documentElement.dataset.theme, null, { timeout: 4000 });
  // When the emulated OS preference is light, then dark
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  const underLight = await theme(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sonokai', null, { timeout: 4000 });
  // Then the app followed both switches, and the button reads system
  expect(underLight).toBe('one-light');
  expect(await theme(page)).toBe('sonokai');
  expect(await modeBtn(page)).toMatch(/system/);
});

test('the theme picker lists the themes of the active mode and sits next to the mode button', async ({ page, pinboard }) => {
  // Given a board with two dark themes known (sonokai + a shipped one) in dark mode
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await page.waitForFunction(() => document.querySelector('.theme-select')?.options.length > 0, null, { timeout: 4000 });
  // When the picker's options are read
  const options = await page.evaluate(() => [...document.querySelectorAll('.theme-select option')].map((o) => o.textContent));
  // Then every listed theme is a dark one and the picker is next to the mode button
  expect(options.length).toBeGreaterThanOrEqual(2);
  expect(options.some((o) => /dark/i.test(o))).toBe(true);
  expect(options.some((o) => /light/i.test(o))).toBe(false);
  const gap = await page.evaluate(() => { const a = document.querySelector('.mode-btn').getBoundingClientRect(); const b = document.querySelector('.theme-select').getBoundingClientRect(); return Math.abs(a.top - b.top) < 40 && (b.left - a.right) < 80; });
  expect(gap).toBe(true);
});

test('a theme folder dropped into the live project appears in the picker without a rebuild', async ({ page, pinboard }) => {
  // Given the running project, with a new dark theme FOLDER (theme.css + its own palette) and a broken loose file written into themes/
  pinboard.dropInTheme('sepia', SEPIA, SEPIA_PALETTE);
  pinboard.dropInTheme('broken.css', BROKEN);
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  // When the page loads
  await pinboard.openPage();
  await page.waitForFunction(() => document.querySelector('.theme-select')?.options.length > 0, null, { timeout: 4000 });
  // Then the picker offers Sepia and not the broken one
  const options = await page.evaluate(() => [...document.querySelectorAll('.theme-select option')].map((o) => o.textContent));
  expect(options.some((o) => /sepia/i.test(o))).toBe(true);
  expect(options.some((o) => /broken/i.test(o))).toBe(false);
});

test('a loose theme file dropped into the live project is still a theme, with no palette of its own', async ({ page, pinboard }) => {
  // Given the running project, with Sepia written as a single loose .css file — the shape themes
  // had before folders — on a dark board
  pinboard.dropInTheme('sepia', SEPIA);
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  // When the page loads and Sepia is chosen
  await pinboard.openPage();
  await page.waitForFunction(() => [...document.querySelectorAll('.theme-select option')].some((o) => /sepia/i.test(o.textContent)), null, { timeout: 4000 });
  await page.selectOption('.theme-select', 'sepia');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sepia', null, { timeout: 4000 });
  // Then it applies — a theme from before this change does not vanish
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe(SEPIA_BG);
});

test('selecting the dropped-in theme applies it and it is saved', async ({ page, pinboard }) => {
  // Given the dropped-in Sepia theme folder on a dark board
  pinboard.dropInTheme('sepia', SEPIA, SEPIA_PALETTE);
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await page.waitForFunction(() => [...document.querySelectorAll('.theme-select option')].some((o) => /sepia/i.test(o.textContent)), null, { timeout: 4000 });
  // When Sepia is chosen in the picker
  await page.selectOption('.theme-select', 'sepia');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sepia', null, { timeout: 4000 });
  // Then the app is on sepia and board.json records it after the save
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe(SEPIA_BG);
  await expect.poll(() => pinboard.savedBoard()?.theme, { timeout: 8000 }).toBe('sepia');
});

test('a code item under a dropped-in theme is coloured by the palette in its folder', async ({ page, pinboard }) => {
  // Given the dropped-in Sepia theme folder (with its own palette) selected on a dark board
  pinboard.dropInTheme('sepia', SEPIA, SEPIA_PALETTE);
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark', theme: 'sepia' });
  await pinboard.openPage();
  // The theme is fully applied only when the board holds Sepia's pair — <html data-theme> is
  // written a step earlier, so arrange on the pair, not the attribute (the test hook is for
  // arranging; the assertions below are all screen facts).
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard?.board?.palette?.dark === 'themes/sepia/palette.json', null, { timeout: 4000 });
  // When a Rust file is dropped and its frame has rendered
  await dropCode(page);
  // Then the code is painted with Sepia's OWN palette — its background and its keyword colour —
  // and the markup names the palette under its folder's id, not a shipped one
  const painted = await inFrame(page, 0, (d) => {
    const pre = d.querySelector('pre.shiki');
    const fn = [...d.querySelectorAll('pre.shiki span')].find((s) => s.textContent === 'fn');
    return pre && fn ? { preClass: pre.className, preBg: getComputedStyle(pre).backgroundColor, fnColor: getComputedStyle(fn).color } : null;
  });
  expect(painted).not.toBeNull();
  expect(painted.preBg).toBe(SEPIA_BG);
  expect(painted.fnColor).toBe(SEPIA_KW);
  expect(painted.preClass).toMatch(/\bsepia\b/);
});

test('each of the four extra shipped themes can be selected and applies', async ({ page, pinboard }) => {
  // Given a dark board
  pinboard.seedBoard([{ name: 'T' }], { mode: 'dark' });
  await pinboard.openPage();
  await page.waitForFunction(() => document.querySelector('.theme-select')?.options.length > 1, null, { timeout: 4000 });
  // When each extra theme is chosen in turn (the two dark ones here; light ones need light mode)
  const darks = await page.evaluate(() => [...document.querySelectorAll('.theme-select option')].map((o) => ({ v: o.value, t: o.textContent })));
  for (const { v } of darks) {
    await page.selectOption('.theme-select', v);
    await page.waitForFunction((v) => document.documentElement.dataset.theme === v, v, { timeout: 4000 });
    // Then the app is on that theme
    expect(await theme(page)).toBe(v);
  }
});

// ---------- the filename chip ----------

const CHIP = '.item-filename';
const chipVisible = (page) => page.locator(CHIP).first().isVisible();
// Drop a code file and wait for its frame to render (so the item is fully mounted).
async function dropCode(page, name = 'two-lines.rs', mime = 'text/x-rust') {
  await dropAndWait(page, [fx(name, mime)], 1);
}
// Double-click the item's shield to enter persistent INTERACT; asserts the page mode.
async function enterInteract(page) {
  const b = await page.locator('.item-shield').first().boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
}
// Leave INTERACT by clicking the empty board, which is how a user leaves it. A second
// double-click on the item would not do: in INTERACT the shield is click-through, so the
// frame inside the item swallows the click and the item never sees it.
async function leaveInteract(page) {
  await page.mouse.click(700, 120);
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
}

test('a dropped code file shows no filename chip by default', async ({ page, pinboard }) => {
  // Given an empty board
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When two-lines.rs is dropped and rendered
  await dropCode(page);
  // Then no chip is visible on the item
  await expect(page.locator(CHIP)).toHaveCount(1);
  expect(await chipVisible(page)).toBe(false);
});

test('double-clicking a code item shows the chip and it names the file', async ({ page, pinboard }) => {
  // Given a dropped code file
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  // When the item is put in INTERACT
  await enterInteract(page);
  // Then the chip is visible, reads the bare file name, and the pushpin sits to its left
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(page.locator('.item-filename-name')).toHaveText('two-lines.rs');
  const pin = await page.locator('.item-pin').boundingBox();
  const name = await page.locator('.item-filename-name').boundingBox();
  expect(pin.x + pin.width).toBeLessThanOrEqual(name.x + 1);
});

test('holding the interact modifier over a code item shows the chip, and releasing hides it', async ({ page, pinboard }) => {
  // Given a dropped code file
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  // When Alt is held over the item
  await holdAltOver(page, await page.evaluate(() => document.querySelector('.item').dataset.id));
  // Then the chip is visible while held
  await expect(page.locator(CHIP)).toBeVisible();
  // And it hides again once Alt is released and the pointer has left
  await releaseAlt(page);
  await page.mouse.move(5, 5);
  await expect(page.locator(CHIP)).toBeHidden();
});

test('a pasted link item shows no filename chip, even in INTERACT, because its src is an address not a file', async ({ page, pinboard }, testInfo) => {
  await firefoxBroken(testInfo, 'a pasted link never becomes an item on Firefox (the paste path differs)');
  // Given a link item pasted from a URL whose last path segment looks like a file name (a
  // closed local port: the capture the paste starts is refused at once, offline)
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await pasteClipboard(page, { text: 'http://127.0.0.1:1/docs/setup.rs' });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });
  // When the link item is put in INTERACT
  await enterInteract(page);
  // Then no chip is visible: the board names files, and a link is not one
  await expect(page.locator('.item')).toHaveClass(/item-link/);
  await expect(page.locator('.item-filename')).toBeHidden();
  await expect(page.locator('.item-filename-name')).toHaveText('');
});

test('a dropped html file shows the file name alone: with no address, the chip is one row', async ({ page, pinboard }) => {
  // Given a dropped .html file, which remembers no address, in INTERACT
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropAndWait(page, [fx('widget.html', 'text/html')], 1);
  await enterInteract(page);
  // When the chip's rows are read
  const url = page.locator('.item-filename-url');
  const name = page.locator('.item-filename-name');
  // Then there is no address row on screen, the name row is the file's name, and the chip's
  // tooltip is that name alone — never a doubled or empty line
  await expect(url).toBeHidden();
  await expect(name).toHaveText('widget.html');
  await expect(page.locator('.item-filename-box')).toHaveAttribute('title', 'widget.html');
  // And the chip is one row high: its box is the pin's 16px line plus its padding and border,
  // with no second row beneath it
  const [chipBox, nameBox] = await Promise.all([page.locator('.item-filename-box').boundingBox(), name.boundingBox()]);
  expect(chipBox.height).toBeLessThanOrEqual(22);
  expect(nameBox.y + nameBox.height).toBeLessThanOrEqual(chipBox.y + chipBox.height);
});

test('the chip sits outside the item, wholly above its top edge and flush to its left', async ({ page, pinboard }) => {
  // Given a code item in INTERACT
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  await enterInteract(page);
  // When the visible chip's box and the item's box are measured
  const [chip, item] = await Promise.all([page.locator('.item-filename-box').boundingBox(), page.locator('.item').first().boundingBox()]);
  // Then the visible chip ends above the item's top, and starts at the item's left
  expect(chip.y + chip.height).toBeLessThanOrEqual(item.y);
  expect(Math.abs(chip.x - item.x)).toBeLessThanOrEqual(1);
});

test('with the modifier held, the pointer can travel from the item into the chip without it vanishing, and pin it', async ({ page, pinboard }) => {
  // Given a dropped code file, with Alt held over the item so its chip is showing
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  const item = await page.locator('.item').first().boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(item.x + 30, item.y + 40);
  await expect(page.locator(CHIP)).toBeVisible();
  // When the pointer walks straight up from inside the item toward the chip, one pixel at a time
  const chip = await page.locator('.item-filename-box').boundingBox();
  let hiddenAt = null;
  for (let y = item.y + 20; y >= chip.y + chip.height / 2; y -= 1) {
    await page.mouse.move(item.x + 30, y);
    if (!(await chipVisible(page))) { hiddenAt = y; break; }
  }
  // Then it never left: the chip was still showing at every pixel on the way in
  expect(hiddenAt).toBeNull();
  // And the pushpin can be clicked while Alt is still held, and the pin takes
  await page.locator('.item-pin').click();
  await expect(page.locator('.item-pin')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.up('Alt');
});

test('the pushpin shows a glyph, and pinning changes its colour', async ({ page, pinboard }) => {
  // Given a code item in INTERACT with its chip showing
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  await enterInteract(page);
  // When the pushpin's content and colour are read, then after pinning
  const before = await page.locator('.item-pin').evaluate((el) => ({ text: el.textContent, color: getComputedStyle(el).color }));
  await page.locator('.item-pin').click();
  const after = await page.locator('.item-pin').evaluate((el) => ({ text: el.textContent, color: getComputedStyle(el).color }));
  // Then the button is never an empty square, and the pin's colour changes to mark it as in
  expect(before.text.length).toBeGreaterThan(0);
  expect(after.text).toBe(before.text);
  expect(before.color).not.toBe(after.color);
});

test('clicking the pushpin keeps the chip shown after leaving INTERACT', async ({ page, pinboard }) => {
  // Given a code item in INTERACT with its chip showing
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  await enterInteract(page);
  // When the pushpin is clicked and INTERACT is left
  await page.locator('.item-pin').click();
  await leaveInteract(page);
  // Then the chip is still visible and the pin reads as in
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(page.locator('.item-pin')).toHaveAttribute('aria-pressed', 'true');
});

test('clicking the pushpin again unpins the item, and the chip hides once no longer interacted', async ({ page, pinboard }) => {
  // Given a pinned code item
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  await enterInteract(page);
  await page.locator('.item-pin').click();
  await leaveInteract(page);
  // When the pin is clicked again
  await page.locator('.item-pin').click();
  // Then the chip hides, since the item is neither pinned nor interacted
  await expect(page.locator(CHIP)).toBeHidden();
  await expect(page.locator('.item-pin')).toHaveAttribute('aria-pressed', 'false');
});

test('a pinned item shows its chip as soon as the board loads', async ({ page, pinboard }) => {
  // Given a board whose one item is pinned on disk, with its file in media/
  const RS = readFileSync(new URL('../test/fixtures/two-lines.rs', import.meta.url));
  writeFileSync(join(pinboard.root, 'media', 'two-lines.rs'), RS);
  pinboard.seedBoard([{ name: 'T', items: [{ id: 'p1', type: 'text', src: 'media/two-lines.rs', x: 200, y: 200, w: 720, h: 540, rotation: 0, pinned: true }] }]);
  // When the board is opened
  await pinboard.openPage();
  // Then the chip is already visible, before any interaction, and its pin reads as in
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(page.locator('.item-pin')).toHaveAttribute('aria-pressed', 'true');
});

test('pinning through the pushpin writes pinned: true to board.json', async ({ page, pinboard }) => {
  // Given a code item in INTERACT
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  await enterInteract(page);
  const before = JSON.stringify(pinboard.savedBoard());
  // When the pushpin is clicked
  await page.locator('.item-pin').click();
  // Then the saved board records the pin on that item
  await waitForSavedBoard(pinboard, before);
  const saved = pinboard.savedBoard();
  expect(saved.tabs[0].items[0].pinned).toBe(true);
});

test('undo restores an unpinned item to pinned', async ({ page, pinboard }) => {
  // Given a pinned code item
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  await enterInteract(page);
  await page.locator('.item-pin').click();
  await leaveInteract(page);
  // When it is unpinned and then undone
  await page.locator('.item-pin').click();
  await expect(page.locator(CHIP)).toBeHidden();
  await page.keyboard.press('Control+z');
  // Then the chip is visible again
  await expect(page.locator(CHIP)).toBeVisible();
});

test('a deleted item comes back from undo with its pin', async ({ page, pinboard }) => {
  // Given a pinned code item
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  await enterInteract(page);
  await page.locator('.item-pin').click();
  await leaveInteract(page);
  // When it is deleted and then undone
  await selectItem(page, await page.evaluate(() => document.querySelector('.item').dataset.id));
  await page.keyboard.press('Delete');
  await expect(page.locator('.item')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  // Then the item is back and its chip is still pinned
  await expect(page.locator('.item')).toHaveCount(1);
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(page.locator('.item-filename-name')).toHaveText('two-lines.rs');
});

// ---------- the line gap ----------

// The top/bottom and text of the n-th highlighted line inside the first item's frame.
// A direct page.evaluate, not inFrame: inFrame rebuilds a function from source text inside
// the page and hands it only the document, so it cannot carry an argument such as an index.
const lineBox = (page, n) => page.evaluate((n) => {
  const el = document.querySelectorAll('.item iframe')[0]?.contentDocument?.querySelectorAll('.shiki .line')[n];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, text: el.textContent };
}, n);

test('a code file renders one source line per screen line, with no gap between them', async ({ page, pinboard }) => {
  // Given a dropped three-line Rust file
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropCode(page);
  // When the first two highlighted lines are measured
  const [a, b] = [await lineBox(page, 0), await lineBox(page, 1)];
  // Then the second line starts where the first ends: no empty line between them
  expect(a.text).toBe('fn main() {');
  expect(b.text).toBe('    println!("two lines");');
  expect(Math.abs(b.top - a.bottom)).toBeLessThanOrEqual(1);
});

test('a fenced code block in a markdown item renders with no gap between its lines', async ({ page, pinboard }) => {
  // Given a dropped markdown file with a fenced code block
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await dropAndWait(page, [NOTES], 1);
  // When the first two lines of its first fence are measured
  const [a, b] = [await lineBox(page, 0), await lineBox(page, 1)];
  // Then they are adjacent
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  expect(Math.abs(b.top - a.bottom)).toBeLessThanOrEqual(1);
});
