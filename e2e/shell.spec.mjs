// The shell: the tab rail, the status strip, hide-for-recording, and persistence across a
// reload. Each test seeds the tabs it needs — nothing is carried from another test.
import { test, expect } from './fixture.mjs';

const status = (page) => page.evaluate(() => ({
  mode: document.querySelector('.status-mode')?.textContent,
  pos: document.querySelector('.status-pos')?.textContent,
  tab: document.querySelector('.status-tab')?.textContent,
}));
const tabNames = (page) => page.evaluate(() => [...document.querySelectorAll('#rail .tab .tab-label')].map((n) => n.textContent));
const activeTab = (page) => page.evaluate(() => document.querySelector('#rail .tab.active .tab-label')?.textContent);
const chrome = (page) => page.evaluate(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight; };
  return { rail: vis(document.getElementById('rail')), status: vis(document.getElementById('status')), toolbar: vis(document.getElementById('toolbar')) };
});

test('a fresh board shows one tab, the rail on the right, and BOARD mode', async ({ page, pinboard }) => {
  // Given a board with one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  // When the page opens
  await pinboard.openPage();
  // Then the rail holds one tab, the status reads BOARD 1 / 1, and the rail is docked right
  await expect(page.locator('#rail .tab')).toHaveCount(1);
  expect(await status(page)).toEqual({ mode: 'BOARD', pos: '1 / 1', tab: 'Tab 1' });
  expect(await page.evaluate(() => document.getElementById('app').dataset.railSide)).toBe('right');
});

test('the rail, status strip, and toolbar are on screen at boot', async ({ page, pinboard }) => {
  // Given a board with one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  // When the page opens
  await pinboard.openPage();
  // Then all three are inside the viewport
  const c = await chrome(page);
  expect(c).toEqual({ rail: true, status: true, toolbar: true });
});

test('n inserts a new tab after the current one and switches to it', async ({ page, pinboard }) => {
  // Given one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  // When n is pressed
  await page.keyboard.press('n');
  // Then there are two tabs named Tab 1, Tab 2 and the second is active
  expect(await tabNames(page)).toEqual(['Tab 1', 'Tab 2']);
  expect(await activeTab(page)).toBe('Tab 2');
  expect((await status(page)).pos).toBe('2 / 2');
});

test('a new tab is inserted after the CURRENT tab, not at the end', async ({ page, pinboard }) => {
  // Given three tabs with the first active
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }, { name: 'C' }]);
  await pinboard.openPage();
  // When n is pressed
  await page.keyboard.press('n');
  // Then the new tab is second
  expect(await tabNames(page)).toEqual(['A', 'Tab 4', 'B', 'C']);
  expect(await activeTab(page)).toBe('Tab 4');
});

test('PageUp moves to the previous tab', async ({ page, pinboard }) => {
  // Given three tabs with the third active
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }, { name: 'C' }], { currentTab: 2 });
  await pinboard.openPage();
  // When PageUp is pressed
  await page.keyboard.press('PageUp');
  // Then B is active and the position reads 2 / 3
  expect(await activeTab(page)).toBe('B');
  expect((await status(page)).pos).toBe('2 / 3');
});

test('PageDown moves to the next tab', async ({ page, pinboard }) => {
  // Given three tabs with the first active
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }, { name: 'C' }]);
  await pinboard.openPage();
  // When PageDown is pressed
  await page.keyboard.press('PageDown');
  // Then B is active
  expect(await activeTab(page)).toBe('B');
});

test('PageUp on the first tab stays put', async ({ page, pinboard }) => {
  // Given the first tab active
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  // When PageUp is pressed
  await page.keyboard.press('PageUp');
  // Then A is still active
  expect(await activeTab(page)).toBe('A');
});

test('F2 renames the current tab', async ({ page, pinboard }) => {
  // Given one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  // When F2 is pressed, a name typed, and Enter hit
  await page.keyboard.press('F2');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  // Then the tab is named Second
  expect(await tabNames(page)).toEqual(['Second']);
  expect((await status(page)).tab).toBe('Second');
});

test('h hides the rail, status strip, and toolbar', async ({ page, pinboard }) => {
  // Given a board with chrome showing and the pointer away from the edges
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await page.mouse.move(640, 400);
  // When h is pressed
  await page.keyboard.press('h');
  await page.waitForTimeout(400);
  // Then none of the three is on screen
  const c = await chrome(page);
  expect(c.rail).toBe(false);
  expect(c.status).toBe(false);
  expect(c.toolbar).toBe(false);
  expect(await page.evaluate(() => document.getElementById('app').dataset.hidden)).toBe('1');
});

test('while hidden, moving the pointer to the rail edge reveals the chrome', async ({ page, pinboard }) => {
  // Given hidden chrome
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await page.mouse.move(640, 400);
  await page.keyboard.press('h');
  await page.waitForTimeout(400);
  // When the pointer approaches the right edge
  await page.mouse.move(1275, 400, { steps: 6 });
  await page.waitForTimeout(400);
  // Then the chrome is back on screen and the reveal flag is set
  expect(await page.evaluate(() => document.getElementById('app').dataset.reveal)).toBe('1');
  const c = await chrome(page);
  expect(c.rail).toBe(true);
  expect(c.status).toBe(true);
});

test('while hidden, moving the pointer to the top edge reveals the chrome', async ({ page, pinboard }) => {
  // Given hidden chrome
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await page.mouse.move(640, 400);
  await page.keyboard.press('h');
  await page.waitForTimeout(400);
  // When the pointer approaches the top edge
  await page.mouse.move(640, 5, { steps: 6 });
  await page.waitForTimeout(400);
  // Then the reveal flag is set
  expect(await page.evaluate(() => document.getElementById('app').dataset.reveal)).toBe('1');
});

test('pressing h again shows the chrome again', async ({ page, pinboard }) => {
  // Given hidden chrome
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await page.mouse.move(640, 400);
  await page.keyboard.press('h');
  await page.waitForTimeout(400);
  // When h is pressed again
  await page.mouse.move(640, 400);
  await page.keyboard.press('h');
  await page.waitForTimeout(400);
  // Then all three are back and the hidden flag is off
  expect(await page.evaluate(() => document.getElementById('app').dataset.hidden)).toBe('0');
  const c = await chrome(page);
  expect(c).toEqual({ rail: true, status: true, toolbar: true });
});

test('the rail can be docked on the left', async ({ page, pinboard }) => {
  // Given a board
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  // When the rail side is set to left
  await page.evaluate(() => document.getElementById('app').__pinboard.shell.tabs.setRailSide('left'));
  await page.waitForTimeout(400);
  // Then the app carries the left flag and the rail is on the left half of the screen
  expect(await page.evaluate(() => document.getElementById('app').dataset.railSide)).toBe('left');
  const railLeft = await page.evaluate(() => document.getElementById('rail').getBoundingClientRect().left);
  expect(railLeft).toBeLessThan(640);
});

test('tabs, the active tab, and its name survive a reload', async ({ page, pinboard }) => {
  // Given three tabs with the second renamed and active
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }, { name: 'C' }], { currentTab: 1 });
  await pinboard.openPage();
  await page.keyboard.press('F2');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  // When the save fires and the page is reloaded
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.status-mode');
  await page.waitForTimeout(300);
  // Then the three tabs, the name, and the position are all as before
  expect(await tabNames(page)).toEqual(['A', 'Second', 'C']);
  expect(await activeTab(page)).toBe('Second');
  expect((await status(page)).pos).toBe('2 / 3');
});

test('a tab dragged onto another is moved to that position', async ({ page, pinboard }) => {
  // Given three tabs
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }, { name: 'C' }]);
  await pinboard.openPage();
  // When tab C is dragged onto tab A
  const a = page.locator('#rail .tab[data-index="0"]');
  const c = page.locator('#rail .tab[data-index="2"]');
  await c.dragTo(a);
  await page.waitForTimeout(300);
  // Then the order is C, A, B
  expect(await tabNames(page)).toEqual(['C', 'A', 'B']);
});
