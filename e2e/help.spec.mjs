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
    const bindings = document.getElementById('app').__pinboard.host.bindings();
    const pretty = (k) => k.split('+').map((p) => ({ arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', pageup: 'Page Up', pagedown: 'Page Down' }[p] || (p.length === 1 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1)))).join('+');
    return bindings.flatMap((r) => r.keys.map(pretty)).sort();
  });
  // Then the two lists are the same, key for key
  expect(shown).toEqual(expected);
  // And there is one entry on screen per assembled binding
  expect(await page.locator('.help-binding').count()).toBe(await page.evaluate(() => document.getElementById('app').__pinboard.host.bindings().length));
});

test('the popup groups its bindings into sections', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the section headings are read
  const titles = await page.evaluate(() => [...document.querySelectorAll('.help-section')].map((h) => h.textContent));
  // Then General comes first, Draw tools and Selected items are among them, and no item type has a heading
  expect(titles[0]).toBe('General');
  expect(titles).toContain('Draw tools');
  expect(titles).toContain('Selected items');
  for (const t of ['Video', 'Audio', 'PDF', 'Label', 'Html']) expect(titles).not.toContain(t);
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


test('the popup states that PageDown can add a tab', async ({ page, pinboard }) => {
  // Given the popup open
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await openHelp(page);
  // When the row bound to Page Down is read
  const row = page.locator('.help-binding').filter({ has: page.locator('.help-key', { hasText: 'Page Down' }) });
  // Then its description says the key can add a tab
  await expect(row.locator('.help-desc')).toHaveText(/adds one after the last tab/);
});
