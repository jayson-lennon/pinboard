// The shortcuts popup: what only a browser can prove — that ? reaches the verb, that the
// panel is on screen and modal, and that it lists what the assembled rows hold. The grouping
// logic is unit-tested in src/shell/help.test.mjs. Each test seeds its own board.
import { test, expect } from './fixture.mjs';

const panel = (page) => page.locator('.help-panel');
const tabCount = (page) => page.locator('#rail .tab').count();
// Open the popup through the real key, and wait until it is on screen.
const openHelp = async (page) => {
  await page.keyboard.press('Shift+Slash');
  await expect(panel(page)).toBeVisible();
};

test('? opens the shortcuts popup', async ({ page, pinboard }) => {
  // Given a board with one tab and the popup closed
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  // When ? is pressed
  await page.keyboard.press('Shift+Slash');
  // Then the panel is on screen and titled
  await expect(panel(page)).toBeVisible();
  // And its title reads "Keyboard shortcuts"
  expect(await page.locator('.help-title').textContent()).toBe('Keyboard shortcuts');
});

test('Escape closes the popup', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When Escape is pressed
  await page.keyboard.press('Escape');
  // Then the panel is gone
  await expect(panel(page)).toHaveCount(0);
});

test('? pressed again closes the popup', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When ? is pressed a second time
  await page.keyboard.press('Shift+Slash');
  // Then the panel is gone
  await expect(panel(page)).toHaveCount(0);
});

test('clicking outside the panel closes the popup', async ({ page, pinboard }) => {
  // Given the popup open, the pointer away from the panel
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the backdrop is clicked at a point outside the panel
  await page.mouse.click(5, 5);
  // Then the panel is gone
  await expect(panel(page)).toHaveCount(0);
});

test('a click inside the panel leaves it open', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the panel itself is clicked
  await panel(page).click();
  // Then the panel is still on screen
  await expect(panel(page)).toBeVisible();
});

test('while the popup is open, Delete does nothing', async ({ page, pinboard }) => {
  // Given two tabs and the popup open
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When Delete is pressed
  await page.keyboard.press('Delete');
  // Then both tabs are still there and the popup is still open
  expect(await tabCount(page)).toBe(2);
  await expect(panel(page)).toBeVisible();
});

test('while the popup is open, Shift+Delete does not remove a tab', async ({ page, pinboard }) => {
  // Given two tabs and the popup open
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When Shift+Delete is pressed
  await page.keyboard.press('Shift+Delete');
  // Then both tabs are still there
  expect(await tabCount(page)).toBe(2);
});

test('the popup lists every bound key, spelled the way the keymap spells it', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the keycaps on screen are collected and compared with the assembled rows
  const shown = await page.evaluate(() => [...document.querySelectorAll('.help-key')].map((k) => k.textContent).sort());
  // The expected list is the arrangement (read through the test hook on #app), spelled with
  // the same rules the popup's prettyKey uses; the keycaps on screen are the assertion.
  const expected = await page.evaluate(() => {
    const rows = document.getElementById('app').__pinboard.host.rows();
    const pretty = (k) => k.split('+').map((p) => ({ arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', pageup: 'Page Up', pagedown: 'Page Down' }[p] || (p.length === 1 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1)))).join('+');
    return rows.flatMap((r) => r.keys.map(pretty)).sort();
  });
  // Then the two lists are the same, key for key
  expect(shown).toEqual(expected);
  // And there is one row on screen per assembled row
  expect(await page.locator('.help-row').count()).toBe(await page.evaluate(() => document.getElementById('app').__pinboard.host.rows().length));
});

test('the popup groups its rows into sections', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the section headings are read
  const titles = await page.evaluate(() => [...document.querySelectorAll('.help-section')].map((h) => h.textContent));
  // Then General comes first and Draw tools and PDF are among them
  expect(titles[0]).toBe('General');
  expect(titles).toContain('Draw tools');
  expect(titles).toContain('PDF');
});

test('the popup follows the theme', async ({ page, pinboard }) => {
  // Given a board saved in light mode
  pinboard.seedBoard([{ name: 'Tab 1' }], { mode: 'light' });
  await pinboard.openPage();
  // When the popup is opened and its text colour read
  await openHelp(page);
  const color = await panel(page).evaluate((el) => getComputedStyle(el).color);
  // Then it is not the dark theme's foreground
  expect(color).not.toBe('rgb(230, 232, 238)');
});

test('the popup gives Video and Audio a section of their own', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the section headings are read
  const headings = await panel(page).locator('.help-section').allTextContents();
  // Then each type that binds keys has a heading of its own
  expect(headings).toContain('Video');
  expect(headings).toContain('Audio');
});

// The rows under one heading: the .help-row siblings between it and the next .help-section.
const rowsUnder = (page, title) => page.evaluate((t) => {
  const h = [...document.querySelectorAll('.help-section')].find((e) => e.textContent.trim() === t);
  const out = [];
  for (let n = h?.nextElementSibling; n && !n.classList.contains('help-section'); n = n.nextElementSibling) if (n.classList.contains('help-row')) out.push(n.textContent);
  return out;
}, title);

test('Video and Audio each list Home, End and Shift+Home under their own heading', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the rows under each type's heading are read
  const video = await rowsUnder(page, 'Video');
  const audio = await rowsUnder(page, 'Audio');
  // Then both list exactly the three mark keys — the same key bound once per type
  expect(video.length).toBe(3);
  expect(audio.length).toBe(3);
  for (const rows of [video, audio]) {
    expect(rows.filter((r) => /Home|End/.test(r)).length).toBe(3);
  }
});
