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
// unit-tested in src/shell/tab-rules.test.mjs. New tab has no key — `n` is the speaker notes
// layer now — so this is the one e2e proof that the rail's + button reaches the verb.
test('the + button in the rail adds a second tab and makes it active', async ({ page, pinboard }) => {
  // Given one tab
  pinboard.seedBoard([{ name: 'Tab 1' }]);
  await pinboard.openPage();
  // When the + button is clicked
  await page.locator('#rail .tab-add').click();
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

// PageDown at the end of the rail: the presenter's advance key must land on a fresh beat.
// The three-way choice is unit-tested in src/shell/tab-rules.test.mjs; here is what only the
// browser and the disk can show — the rail grows and the saved board agrees.
const NOTE = { id: 'beat', type: 'label', src: '', x: 80, y: 120, w: 320, h: 48, rotation: 0, text: 'the last beat', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false };

test('PageDown on a last tab holding a label inserts a new tab and selects it', async ({ page, pinboard }) => {
  // Given a board whose only tab holds a label, and its saved form
  pinboard.seedBoard([{ name: 'A', items: [NOTE] }]);
  await pinboard.openPage();
  const before = JSON.stringify(pinboard.savedBoard());
  // When PageDown is pressed
  await page.keyboard.press('PageDown');
  // Then the rail holds a new second tab and it is active
  expect(await tabNames(page)).toEqual(['A', 'Tab 2']);
  expect(await activeTab(page)).toBe('Tab 2');
  // And the saved board agrees once the debounced save lands
  await waitForSavedBoard(pinboard, before);
  expect((await pinboard.savedBoard()).tabs.map((t) => t.name)).toEqual(['A', 'Tab 2']);
});

test('PageDown on an empty last tab changes nothing', async ({ page, pinboard }) => {
  // Given a single empty tab, its camera panned away from the origin
  pinboard.seedBoard([{ name: 'Only', camera: { x: -120, y: 60, scale: 1.5 } }]);
  await pinboard.openPage();
  // When PageDown is pressed
  await page.keyboard.press('PageDown');
  // Then there is still one tab, still current, and the camera did not move
  expect(await tabNames(page)).toEqual(['Only']);
  expect(await activeTab(page)).toBe('Only');
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.board.camera)).toEqual({ x: -120, y: 60, scale: 1.5 });
});

test('PageDown enters an existing empty next tab rather than inserting', async ({ page, pinboard }) => {
  // Given two tabs, the first holding a label and the second empty
  pinboard.seedBoard([{ name: 'A', items: [NOTE] }, { name: 'B' }]);
  await pinboard.openPage();
  // When PageDown is pressed
  await page.keyboard.press('PageDown');
  // Then the existing second tab is entered and no third tab appears
  expect(await tabNames(page)).toEqual(['A', 'B']);
  expect(await activeTab(page)).toBe('B');
});

test('PageDown on a last tab holding only a stroke inserts a tab', async ({ page, pinboard }) => {
  // Given a board whose only tab holds one stroke and nothing else
  pinboard.seedBoard([{ name: 'A', strokes: [{ id: 's1', tool: 'freehand', color: '#ff3b30', width: 4, points: [100, 100, 200, 160] }] }]);
  await pinboard.openPage();
  // When PageDown is pressed
  await page.keyboard.press('PageDown');
  // Then a new second tab is inserted and active
  expect(await tabNames(page)).toEqual(['A', 'Tab 2']);
  expect(await activeTab(page)).toBe('Tab 2');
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

// ---------- the tab timer ----------
// Elapsed time is view state, so a spec ARRANGES it through the test hook (the live Tabs
// instance) and asserts only what is on screen or on disk. No wait is on a clock: every
// assertion waits on the text or attribute it expects.

// Set tab `i`'s elapsed time to `ms` and repaint its bar, without waiting for a tick. The
// test hook lives on #app (app/main.js), not on window, and the shell's handles are nested
// under it: __pinboard.shell.tabs is the live Tabs instance.
const setElapsed = (page, i, ms) => page.evaluate(([i, ms]) => {
  const tabs = document.getElementById('app').__pinboard.shell.tabs;
  tabs.elapsed.set(tabs.host.store().board.tabs[i].id, ms);
  tabs.paint(i);
}, [i, ms]);

const timerText = (page, i) => page.locator(`#rail .tab[data-index="${i}"] .tab-time`);
// A matcher for the ELAPSED half of a timer whose text is "elapsed / limit", so a spec can
// pin the elapsed time exactly without restating the limit: toHaveText(elapsed('00:00:40')).
const elapsed = (t) => new RegExp(`^${t} / `);

test('the active tab\'s timer advances from zero', async ({ page, pinboard }) => {
  // Given a board with one tab
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the page has been open for a moment
  // Then the active tab's timer reads one second — a wait on the text, not a sleep
  await expect(timerText(page, 0)).toHaveText(elapsed('00:00:01'), { timeout: 5000 });
  // And the timer sits under the title in a smaller font than it
  const sizes = await page.evaluate(() => ({
    title: parseFloat(getComputedStyle(document.querySelector('#rail .tab .tab-label')).fontSize),
    time: parseFloat(getComputedStyle(document.querySelector('#rail .tab .tab-time')).fontSize),
  }));
  expect(sizes.time).toBeLessThan(sizes.title);
});

test('switching tabs pauses the tab left and resumes the one entered', async ({ page, pinboard }) => {
  // Given two tabs, the first active with forty seconds arranged on its timer
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await setElapsed(page, 0, 40_000);
  // When the second tab is selected
  await page.keyboard.press('PageDown');
  // Then the second tab's timer runs from zero and the first stays at exactly forty seconds
  await expect(timerText(page, 1)).toHaveText(elapsed('00:00:01'), { timeout: 5000 });
  await expect(timerText(page, 0)).toHaveText(elapsed('00:00:40'));
  // And switching back resumes the first from forty rather than from zero. The exact reading
  // is the clock's (a loaded worker can paint :42 before this look), so the fact asserted is
  // the one in the title: at or past forty, never back at zero.
  await page.keyboard.press('PageUp');
  await expect(timerText(page, 0)).toHaveText(/^00:00:4\d \/ |^00:00:[5-9]\d \/ /, { timeout: 5000 });
});

test('the reset button zeroes its own tab without selecting it', async ({ page, pinboard }) => {
  // Given two tabs, the first active, with time arranged on the second
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await setElapsed(page, 1, 65_000);
  await expect(timerText(page, 1)).toHaveText(elapsed('00:01:05'));
  // When the second tab's reset button is clicked
  await page.click('#rail .tab[data-index="1"] .tab-reset');
  // Then the second tab reads zero and the first tab is still the active one
  await expect(timerText(page, 1)).toHaveText(elapsed('00:00:00'));
  await expect(page.locator('#rail .tab[data-index="0"]')).toHaveClass(/active/);
});

test('shift-clicking any reset button zeroes every tab\'s timer', async ({ page, pinboard }) => {
  // Given two tabs, the first active, with time arranged on both
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await setElapsed(page, 0, 30_000);
  await setElapsed(page, 1, 65_000);
  await expect(timerText(page, 1)).toHaveText(elapsed('00:01:05'));
  // When the active tab's reset button is shift-clicked
  await page.click('#rail .tab[data-index="0"] .tab-reset', { modifiers: ['Shift'] });
  // Then both timers read zero
  await expect(timerText(page, 1)).toHaveText(elapsed('00:00:00'));
  await expect(timerText(page, 0)).toHaveText(elapsed('00:00:00'));
});

// Each stage against a one-minute limit, at the elapsed time that puts it there.
const STAGES = [
  ['under 70% of the limit is green', 20_000, 'green'],
  ['at 70% of the limit is yellow', 42_000, 'yellow'],
  ['just under the limit is still yellow', 59_000, 'yellow'],
  ['at the limit is red', 60_000, 'red'],
];

for (const [what, ms, stage] of STAGES) {
  test(`the active tab bar's timer colour ${what}`, async ({ page, pinboard }) => {
    // Given a board with one tab under a one-minute limit
    pinboard.seedBoard([{ name: 'A', limitMinutes: 1 }]);
    await pinboard.openPage();
    // When that much time is arranged on the tab
    await setElapsed(page, 0, ms);
    // Then the active bar carries that timer colour
    await expect(page.locator('#rail .tab.active')).toHaveAttribute('data-timer', stage);
  });
}

test('the timer colour belongs to the active tab bar alone', async ({ page, pinboard }) => {
  // Given two tabs with time arranged on the inactive one
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await setElapsed(page, 1, 65_000);
  // When the inactive bar is inspected
  const attr = await page.locator('#rail .tab[data-index="1"]').getAttribute('data-timer');
  // Then it carries no timer colour
  expect(attr).toBeNull();
});

test('double-clicking the timer text sets the tab\'s time limit and saves it', async ({ page, pinboard }) => {
  // Given a board with one tab at the default limit
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  const before = JSON.stringify(pinboard.savedBoard());
  // When the timer is double-clicked, three is typed, and Enter is pressed
  await page.dblclick('#rail .tab[data-index="0"] .tab-time');
  await page.locator('#rail .tab-limit').fill('3');
  await page.keyboard.press('Enter');
  await waitForSavedBoard(pinboard, before);
  // Then the saved board carries a three-minute limit on the tab
  expect((await pinboard.savedBoard()).tabs[0].limitMinutes).toBe(3);
  // And the timer text is back in place
  await expect(timerText(page, 0)).toBeVisible();
});

test('a junk limit entry is cancelled and nothing is saved', async ({ page, pinboard }) => {
  // Given a board with one tab, with its saved form snapshotted after the boot save
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  await expect.poll(() => pinboard.savedBoard()?.railWidth, { timeout: 8000 }).toBe(200);
  const before = JSON.stringify(pinboard.savedBoard());
  // When the timer is double-clicked, junk is typed, and Enter is pressed
  await page.dblclick('#rail .tab[data-index="0"] .tab-time');
  await page.locator('#rail .tab-limit').fill('abc');
  await page.keyboard.press('Enter');
  // Then the timer text is back and the saved board is unchanged — no save was scheduled
  await expect(timerText(page, 0)).toBeVisible();
  expect(JSON.stringify(pinboard.savedBoard())).toBe(before);
});

test('a reload starts every tab\'s timer at zero', async ({ page, pinboard }) => {
  // Given two tabs with thirty seconds arranged on both, the first active
  pinboard.seedBoard([{ name: 'A' }, { name: 'B' }]);
  await pinboard.openPage();
  await setElapsed(page, 0, 30_000);
  await setElapsed(page, 1, 30_000);
  // When the page is reloaded
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#rail .tab[data-index="1"] .tab-time');
  // Then the inactive tab reads zero — elapsed time is not saved
  await expect(timerText(page, 1)).toHaveText(elapsed('00:00:00'));
});

test('a timer tick never schedules a save', async ({ page, pinboard }) => {
  // Given a board with one tab, with its saved form snapshotted AFTER the boot save has landed
  // (the app's first save writes the normalised board; it is not the tick's doing)
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  await expect.poll(() => pinboard.savedBoard()?.railWidth, { timeout: 8000 }).toBe(200);
  const before = JSON.stringify(pinboard.savedBoard());
  // When two ticks have passed — past the one-second save debounce
  await expect(timerText(page, 0)).toHaveText(elapsed('00:00:02'), { timeout: 5000 });
  // Then the saved board is byte-for-byte what it was
  expect(JSON.stringify(pinboard.savedBoard())).toBe(before);
});

test('the timer shows the elapsed time over the limit', async ({ page, pinboard }) => {
  // Given a board with one tab at the default five-minute limit
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the timer text is read
  // Then it is elapsed, a slash, the limit
  await expect(timerText(page, 0)).toHaveText(/^00:00:0\d \/ 00:05:00$/);
});

test('a half-minute limit typed as 0.5 reads as thirty seconds on screen', async ({ page, pinboard }) => {
  // Given a board with one tab at the default limit
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  await expect.poll(() => pinboard.savedBoard()?.railWidth, { timeout: 8000 }).toBe(200);
  const before = JSON.stringify(pinboard.savedBoard());
  // When the timer is double-clicked, 0.5 is typed, and Enter is pressed
  await page.dblclick('#rail .tab[data-index="0"] .tab-time');
  await page.locator('#rail .tab-limit').fill('0.5');
  await page.keyboard.press('Enter');
  await waitForSavedBoard(pinboard, before);
  // Then the limit is half a minute on disk and reads as thirty seconds on screen
  expect((await pinboard.savedBoard()).tabs[0].limitMinutes).toBe(0.5);
  await expect(timerText(page, 0)).toHaveText(/^00:00:0\d \/ 00:00:30$/);
});

test('Numpad Enter confirms the time limit like Enter does', async ({ page, pinboard }) => {
  // Given a board with one tab at the default limit, with the limit editor open
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  await expect.poll(() => pinboard.savedBoard()?.railWidth, { timeout: 8000 }).toBe(200);
  const before = JSON.stringify(pinboard.savedBoard());
  await page.dblclick('#rail .tab[data-index="0"] .tab-time');
  await page.locator('#rail .tab-limit').fill('4');
  // When Numpad Enter is pressed
  await page.keyboard.press('NumpadEnter');
  await waitForSavedBoard(pinboard, before);
  // Then the limit was committed and the editor closed
  expect((await pinboard.savedBoard()).tabs[0].limitMinutes).toBe(4);
  await expect(page.locator('#rail .tab-limit')).toHaveCount(0);
});

test('Numpad Enter confirms a rename like Enter does', async ({ page, pinboard }) => {
  // Given a board with one tab, with the rename editor open on it
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  await expect.poll(() => pinboard.savedBoard()?.railWidth, { timeout: 8000 }).toBe(200);
  const before = JSON.stringify(pinboard.savedBoard());
  await page.keyboard.press('F2');
  await page.locator('#rail .tab-rename').fill('Renamed');
  // When Numpad Enter is pressed
  await page.keyboard.press('NumpadEnter');
  await waitForSavedBoard(pinboard, before);
  // Then the tab is renamed on disk and the editor closed
  expect((await pinboard.savedBoard()).tabs[0].name).toBe('Renamed');
  await expect(page.locator('#rail .tab-rename')).toHaveCount(0);
});

test('the close button is vertically centred on the whole tab bar', async ({ page, pinboard }) => {
  // Given a board with one two-row tab
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  // When the close button's centre and the tab bar's centre are measured
  const centres = await page.evaluate(() => {
    const r = document.querySelector('#rail .tab').getBoundingClientRect();
    const c = document.querySelector('#rail .tab .tab-close').getBoundingClientRect();
    return { tab: r.top + r.height / 2, close: c.top + c.height / 2 };
  });
  // Then they are within a pixel of each other
  expect(Math.abs(centres.close - centres.tab)).toBeLessThanOrEqual(1);
});

test('the close button sits on the timer colour, which reaches the accent bar gap', async ({ page, pinboard }) => {
  // Given a board with one tab, its timer arranged into the red stage
  pinboard.seedBoard([{ name: 'A', limitMinutes: 1 }]);
  await pinboard.openPage();
  await setElapsed(page, 0, 60_000);
  // When the coloured body, the close button, and the accent bar are measured
  const boxes = await page.evaluate(() => {
    const el = document.querySelector('#rail .tab.active');
    const body = el.querySelector('.tab-body').getBoundingClientRect();
    const close = el.querySelector('.tab-close').getBoundingClientRect();
    const cs = getComputedStyle(el, '::before');
    const bar0 = el.getBoundingClientRect().left + parseFloat(cs.left);
    const bar1 = bar0 + parseFloat(cs.width);
    // the bar sits on the canvas-facing edge: the left of the body when docked right, else the right
    const gap = document.getElementById('app').dataset.railSide === 'right' ? body.left - bar1 : bar0 - body.right;
    return { closeOnColour: close.left >= body.left && close.right <= body.right, gap };
  });
  // Then the close button is within the colour on both edges
  expect(boxes.closeOnColour).toBe(true);
  // And the colour reaches the bar with a small gap of rail background between them
  expect(boxes.gap).toBeGreaterThanOrEqual(2);
  expect(boxes.gap).toBeLessThanOrEqual(4);
});

test('a limit typed as .5 with no leading zero is half a minute', async ({ page, pinboard }) => {
  // Given a board with one tab at the default limit, with its saved form snapshotted
  pinboard.seedBoard([{ name: 'A' }]);
  await pinboard.openPage();
  await expect.poll(() => pinboard.savedBoard()?.railWidth, { timeout: 8000 }).toBe(200);
  const before = JSON.stringify(pinboard.savedBoard());
  // When the timer is double-clicked, ".5" is typed, and Enter is pressed
  await page.dblclick('#rail .tab[data-index="0"] .tab-time');
  await page.locator('#rail .tab-limit').fill('.5');
  await page.keyboard.press('Enter');
  await waitForSavedBoard(pinboard, before);
  // Then the limit is half a minute on disk and reads as thirty seconds on screen
  expect((await pinboard.savedBoard()).tabs[0].limitMinutes).toBe(0.5);
  await expect(timerText(page, 0)).toHaveText(/^00:00:0\d \/ 00:00:30$/);
});
