// The folder guard: what only a browser talking to a real server can prove — that a page left
// open on one project reloads when another project takes its port, and that it never writes
// its board into the new project's folder. The guard's state machine, the heartbeat's folder
// report and persistence's folder-tagged URL are unit-tested beside their modules; the
// server's refusal is a Rust test. This file is the end-to-end swap.
//
// A swap is not an outage: the new server answers the very next probe, so the page never sees
// the offline overlay. That is the scenario the guard exists for.
import { test, expect } from './fixture.mjs';

// A refused save (409) is logged by Chromium as a failed resource load.
test.use({ allowConsoleError: ['409'] });

// The board a stale page ends up showing, once it has reloaded onto the other folder.
const activeTab = (page) => page.locator('#rail .tab.active .tab-label');

test('a stale page reloads onto the other folder without writing into it', async ({ page, pinboard }) => {
  // Given a page open on one project, and a second project holding its own board
  pinboard.seedBoard([{ name: 'Mine' }]);
  await pinboard.openPage();
  await expect(page.locator('#rail .tab')).toHaveCount(1);
  const other = pinboard.makeOtherProject();
  pinboard.seedBoardIn(other, [{ name: 'Theirs' }]);

  // When another project's server takes this page's port, and the stale page makes an edit
  // whose save would land in the new folder
  await pinboard.serveFolder(other);
  await page.locator('#rail .tab-add').click();
  await expect(page.locator('#rail .tab')).toHaveCount(2);

  // Then the page reloads onto the other folder's board, and that board is untouched
  await expect(activeTab(page)).toHaveText('Theirs', { timeout: 15000 });
  const saved = pinboard.savedBoardIn(other);
  expect(saved.tabs.map((t) => t.name)).toEqual(['Theirs']);
});

test('an idle stale page notices the swap on a probe and reloads with no save', async ({ page, pinboard }) => {
  // Given a page open on one project with its boot save already landed and nothing else
  // pending, so no save can be the thing that notices the swap
  pinboard.seedBoard([{ name: 'Mine' }]);
  const bootSave = page.waitForResponse((r) => r.url().includes('/save'));
  await pinboard.openPage();
  await bootSave;
  const saves = [];
  page.on('request', (r) => { if (r.url().includes('/save')) saves.push(r.url()); });
  const other = pinboard.makeOtherProject();
  pinboard.seedBoardIn(other, [{ name: 'Theirs' }]);

  // When another project's server takes the page's port, and the test does nothing else
  await pinboard.serveFolder(other);

  // Then within a probe interval the page has reloaded onto the other folder's board, and the
  // stale page never sent a save into it
  await expect(activeTab(page)).toHaveText('Theirs', { timeout: 15000 });
  expect(saves).toEqual([]);
  expect(pinboard.savedBoardIn(other).tabs.map((t) => t.name)).toEqual(['Theirs']);
});
