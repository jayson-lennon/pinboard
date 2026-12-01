// The shell: the tab rail, hide-for-recording, the page's mode flag, and persistence across a
// reload. Each test seeds the tabs it needs — nothing is carried from another test.
import { test, expect, waitForSavedBoard } from './fixture.mjs';

const tabNames = (page) => page.evaluate(() => [...document.querySelectorAll('#rail .tab .tab-label')].map((n) => n.textContent));
const activeTab = (page) => page.evaluate(() => document.querySelector('#rail .tab.active .tab-label')?.textContent);
const chrome = (page) => page.evaluate(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight; };
  return { rail: vis(document.getElementById('rail')), toolbar: vis(document.getElementById('toolbar')) };
});

test('a fresh board shows one tab, the rail on the right, and the page mode is board', async ({ page, pinboard }) => {
  // Given a board with one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  // When the page opens
  await pinboard.openPage();
  // Then the rail holds one tab, the page mode is board, and the rail is docked right
  await expect(page.locator('#rail .tab')).toHaveCount(1);
  expect(await activeTab(page)).toBe('Tab 1');
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
  expect(await page.evaluate(() => document.getElementById('app').dataset.railSide)).toBe('right');
});

test('the rail and the toolbar are on screen at boot, and there is no status strip', async ({ page, pinboard }) => {
  // Given a board with one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  // When the page opens
  await pinboard.openPage();
  // Then both are inside the viewport and the strip does not exist
  const c = await chrome(page);
  expect(c).toEqual({ rail: true, toolbar: true });
  await expect(page.locator('#status')).toHaveCount(0);
});

// The insert rule (after the CURRENT tab, named Tab <count+1>) and PageUp/PageDown are
// unit-tested in src/shell/tab-rules.test.mjs. This is the one e2e proof that the key reaches
// the verb, read from the rail.
test('n adds a second tab to the rail and makes it active', async ({ page, pinboard }) => {
  // Given one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  // When n is pressed
  await page.keyboard.press('n');
  // Then there are two tabs named Tab 1, Tab 2 and the second is active
  expect(await tabNames(page)).toEqual(['Tab 1', 'Tab 2']);
  expect(await activeTab(page)).toBe('Tab 2');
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
  expect(await activeTab(page)).toBe('Second');
});

test('h hides the rail and the toolbar', async ({ page, pinboard }) => {
  // Given a board with chrome showing and the pointer away from the edges
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  await page.mouse.move(640, 400);
  // When h is pressed
  await page.keyboard.press('h');
  await page.waitForTimeout(400);
  // Then neither is on screen
  const c = await chrome(page);
  expect(c.rail).toBe(false);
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
  expect(c.toolbar).toBe(true);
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
  // Then both are back and the hidden flag is off
  expect(await page.evaluate(() => document.getElementById('app').dataset.hidden)).toBe('0');
  const c = await chrome(page);
  expect(c).toEqual({ rail: true, toolbar: true });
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
  const beforeSave = JSON.stringify(pinboard.savedBoard());
  await pinboard.openPage();
  await page.keyboard.press('F2');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  // When the save has landed and the page is reloaded
  await waitForSavedBoard(pinboard, beforeSave);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#rail .tab');
  await page.waitForTimeout(300);
  // Then the three tabs and the name are as before
  expect(await tabNames(page)).toEqual(['A', 'Second', 'C']);
  expect(await activeTab(page)).toBe('Second');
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

// ---------- the page's mode flag ----------
// The status strip is gone; the mode still reaches the page as #app[data-mode] because the
// stylesheet keys off it. This is the one proof that the flag tracks the real mode.

test('the page mode flag follows INTERACT in and out', async ({ page, pinboard }) => {
  // Given a dropped image on the board, with the page mode reading board
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  const { dropFiles } = await import('./fixture.mjs');
  const { readFileSync } = await import('node:fs');
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 640, y: 420 });
  await page.waitForSelector('.item .item-shield');
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
  const b = await page.locator('.item').first().boundingBox();
  // When the item is double-clicked, then empty board is clicked
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 5000 });
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'interact');
  await page.mouse.click(60, 700);
  await page.waitForTimeout(200);
  // Then the flag is back to board
  await expect(page.locator('#app')).toHaveAttribute('data-mode', 'board');
});
