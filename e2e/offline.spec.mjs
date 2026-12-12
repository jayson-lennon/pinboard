// The server-offline overlay: what only a browser talking to a real server can prove — that
// a dead server raises the overlay, that it blocks every input, that it lifts by itself when
// the server returns, and that the board lands on disk at that moment. The heartbeat's
// state machine and the overlay's DOM contract are unit-tested beside their modules.
//
// Each test kills the worker's server through the fixture and restarts it on the SAME port
// through the fixture; a spec never spells a port. Every wait is on a condition.
//
// A refused fetch is logged by Chromium as a console.error; this file names it so the
// fixture's error gate does not count it against the test that deliberately caused it.
import { test, expect } from './fixture.mjs';

test.describe('server offline', () => {
  test.use({ allowConsoleError: ['ERR_CONNECTION_REFUSED'] });

  const overlay = (page) => page.locator('.offline-backdrop');
  // The heartbeat notices a dead server within one healthy interval (5 s) and a recovered
  // one within one offline interval (2 s); the budgets below are those plus slack.
  const APPEAR = { timeout: 8000 };
  const LIFT = { timeout: 4000 };

  // Kill the server and wait until the overlay is on screen.
  const killAndWait = async (page, pinboard) => {
    await pinboard.stopServer();
    await expect(overlay(page)).toBeVisible(APPEAR);
  };

  test('a dead server raises the overlay with the exact text', async ({ page, pinboard }) => {
    // Given a board with the server alive and the overlay down
    pinboard.seedBoard([{ name: 'Tab 1' }]);
    await pinboard.openPage();
    await expect(overlay(page)).toHaveCount(0);

    // When the server is killed
    await pinboard.stopServer();

    // Then the overlay appears carrying the exact text
    await expect(overlay(page)).toBeVisible(APPEAR);
    expect(await page.locator('.offline-panel').textContent()).toBe('Server offline. Restart pinboard server');
  });

  test('while the overlay is up no key reaches the board', async ({ page, pinboard }) => {
    // Given the overlay up over a board with one tab and no items
    pinboard.seedBoard([{ name: 'Tab 1' }]);
    await pinboard.openPage();
    await killAndWait(page, pinboard);

    // When every kind of key is pressed in turn — the notes layer, help, delete, a label,
    // hide chrome
    for (const k of ['n', 'Shift+Slash', 'Delete', 't', 'h']) await page.keyboard.press(k);

    // Then nothing changed: still one tab, no help panel, no label, chrome not hidden, and
    // the notes layer (a screen flag, read through the test hook) is still off
    await expect(page.locator('#rail .tab')).toHaveCount(1);
    await expect(page.locator('.help-panel')).toHaveCount(0);
    expect(await page.evaluate(() => document.getElementById('app').__pinboard.notes.showing)).toBe(false);
    await expect(page.locator('.item-label')).toHaveCount(0);
    expect(await page.evaluate(() => document.getElementById('app').dataset.hidden)).toBeUndefined();
  });

  test('while the overlay is up a click and drag do not move the camera', async ({ page, pinboard }) => {
    // Given the overlay up and the camera where the board opened
    pinboard.seedBoard([{ name: 'Tab 1' }]);
    await pinboard.openPage();
    await killAndWait(page, pinboard);
    const before = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());

    // When the pointer clicks and drags across the middle of the screen
    await page.mouse.move(640, 400);
    await page.mouse.down();
    await page.mouse.move(340, 200, { steps: 8 });
    await page.mouse.up();

    // Then the camera has not moved
    const after = await page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
    expect(after).toEqual(before);
  });

  test('the overlay lifts by itself when the server comes back', async ({ page, pinboard }) => {
    // Given the overlay up
    pinboard.seedBoard([{ name: 'Tab 1' }]);
    await pinboard.openPage();
    await killAndWait(page, pinboard);

    // When the server is restarted on the same port, with nothing else done
    await pinboard.restartServer();

    // Then the overlay is gone within one offline interval, and the board is usable again
    await expect(overlay(page)).toHaveCount(0, LIFT);
    await page.locator('#rail .tab-add').click();
    await expect(page.locator('#rail .tab')).toHaveCount(2);
  });

  test('when the overlay lifts the save that was refused during the outage lands on disk', async ({ page, pinboard }) => {
    // Given an edit whose debounced save was refused — the tab was made, then the server died
    // before the save could be sent — and the overlay up over a board on disk that still
    // holds one tab
    pinboard.seedBoard([{ name: 'Tab 1' }]);
    await pinboard.openPage();
    await page.locator('#rail .tab-add').click();
    await expect(page.locator('#rail .tab')).toHaveCount(2);
    await pinboard.stopServer();
    await expect(overlay(page)).toBeVisible(APPEAR);
    expect(pinboard.savedBoard()?.tabs.length).toBe(1);

    // When the server comes back, with nothing else done
    await pinboard.restartServer();

    // Then the overlay lifts and the board on disk carries the edit
    await expect(overlay(page)).toHaveCount(0, LIFT);
    await expect.poll(() => pinboard.savedBoard()?.tabs.length, { timeout: 8000 }).toBe(2);
  });
});
