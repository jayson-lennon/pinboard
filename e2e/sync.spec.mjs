// The leader and the followers: two pages on one server. What only a browser and a real
// socket can prove — who is the leader, that a follower's pointer and keys change nothing,
// that the leader's tab, camera and edits reach a follower without a reload, that leadership
// changes hands with no reload, and that each page's speaker notes are its own. The wire is
// proved over a real socket by the Rust tests (crates/pinboard-board/tests/sync.rs), and the
// session's state machine in src/sync/session.test.mjs.
//
// `page` is the first page to open, so it is the leader; `otherPage` opens second and is the
// follower. Both live in one browser context over one server.
import { test, expect } from './fixture.mjs';

// A label item record at board (x, y), in the shape seedBoard writes.
const label = (id, x, y, text = 'held') => ({ id, type: 'label', src: '', x, y, w: 220, h: 48, rotation: 0, text, color: '#ffffff', fontSize: 16, font: 'sans', bold: false, italic: false });
// A tab for seedBoard: its items, and a name when it has one.
const tab = (items = [], name) => ({ items, ...(name ? { name } : {}) });

// The role the page SHOWS: the control's word, and the flag the gate keys off.
const roleButton = (page) => page.locator('.role-btn');
const roleShown = (page) => page.evaluate(() => document.getElementById('app').dataset.role);
// An item's on-screen box, in CSS pixels of the viewport.
const itemBox = (page, id) => page.locator(`.item[data-id="${id}"]`).boundingBox();

// Wait until the page has its role from the socket (the hello has landed).
const settledRole = (page) => page.waitForFunction(() => document.getElementById('app').dataset.role != null, null, { timeout: 10000 });

// Open both pages over one seeded board and wait for each to know its role.
async function pair({ page, otherPage, pinboard }, tabs) {
  pinboard.seedBoard(tabs);
  await pinboard.openPage();
  await otherPage.goto(pinboard.baseUrl, { waitUntil: 'load' });
  await otherPage.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
  await settledRole(page);
  await settledRole(otherPage);
}

test('the first page to open is the leader and the second is a follower', async ({ page, otherPage, pinboard }) => {
  // Given a board with one empty tab, opened on two pages
  await pair({ page, otherPage, pinboard }, [tab()]);

  // When each page's role is read
  const roles = [await roleShown(page), await roleShown(otherPage)];

  // Then the first is the leader and the second a follower, each saying so on its control
  expect(roles).toEqual(['leader', 'follower']);
  await expect(roleButton(page)).toHaveText('Leader');
  await expect(roleButton(otherPage)).toHaveText('Follower');
});

test('a follower\'s pan, key and tab click change nothing on its board', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower on a board with two tabs and one label
  await pair({ page, otherPage, pinboard }, [tab([label('a', 100, 100)]), tab()]);
  const before = await itemBox(otherPage, 'a');
  const cameraBefore = await otherPage.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());

  // When the follower pans, presses t and clicks the second tab
  await otherPage.mouse.move(600, 500);
  await otherPage.mouse.down({ button: 'middle' });
  await otherPage.mouse.move(760, 580, { steps: 6 });
  await otherPage.mouse.up({ button: 'middle' });
  await otherPage.keyboard.press('t');
  await otherPage.locator('#rail .tab').nth(1).click();

  // Then the label is where it was, the camera has not moved, no label was added and the
  // first tab is still the active one
  await expect(otherPage.locator('.item[data-id="a"]')).toHaveCount(1);
  await expect(otherPage.locator('#rail .tab')).toHaveCount(2);
  await expect(otherPage.locator('.item')).toHaveCount(1);
  await expect(otherPage.locator('#rail .tab.active .tab-label')).toHaveText('Tab 1');
  const cameraAfter = await otherPage.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
  expect(cameraAfter).toEqual(cameraBefore);
  const after = await itemBox(otherPage, 'a');
  expect(after.x).toBeCloseTo(before.x, 0);
  expect(after.y).toBeCloseTo(before.y, 0);
});

test('a follower never writes the board file', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower, with the leader's board saved once
  await pair({ page, otherPage, pinboard }, [tab([label('a', 100, 100, 'leader')])]);
  // The leader changes the board once, so a save lands and the file is the leader's.
  await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.x).toBe(101);
  const saves = [];
  otherPage.on('request', (r) => { if (r.url().includes('/save')) saves.push(r.url()); });
  // The follower has now been told the board the leader saved — the event a bug would ride.
  await expect.poll(() => otherPage.evaluate(() => document.getElementById('app').__pinboard.store.board.tabs[0].items[0]?.x)).toBe(101);

  // When the follower tries to edit, hides, and is shown again
  await otherPage.keyboard.press('t');
  await otherPage.keyboard.press('n');
  await otherPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await otherPage.evaluate(() => window.dispatchEvent(new Event('pagehide')));

  // Then it sent no save request, and the file still holds the leader's label where it left it
  expect(saves).toEqual([]);
  const saved = pinboard.savedBoard();
  expect(saved.tabs[0].items.map((i) => [i.id, i.x])).toEqual([['a', 101]]);
});

test('a follower\'s click on the control takes leadership from a live leader', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower, both on one page-load each
  await pair({ page, otherPage, pinboard }, [tab()]);
  const leaderLoad = await page.evaluate(() => performance.timeOrigin);
  const followerLoad = await otherPage.evaluate(() => performance.timeOrigin);

  // When the follower clicks the control
  await roleButton(otherPage).click();
  await expect(roleButton(otherPage)).toHaveText('Leader');

  // Then the old leader is a follower now, and neither page reloaded
  await expect(roleButton(page)).toHaveText('Follower');
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(leaderLoad);
  expect(await otherPage.evaluate(() => performance.timeOrigin)).toBe(followerLoad);
});

test('a leader\'s click on the control changes nothing', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower
  await pair({ page, otherPage, pinboard }, [tab()]);

  // When the leader clicks the control
  await roleButton(page).click();

  // Then it is still the leader, and the follower is still a follower
  await expect(roleButton(page)).toHaveText('Leader');
  await expect(roleButton(otherPage)).toHaveText('Follower');
});

test('a tab switch on the leader is followed by the follower', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower on a board with two named tabs
  await pair({ page, otherPage, pinboard }, [tab(), tab([], 'Second')]);

  // When the leader clicks the second tab
  await page.locator('#rail .tab').nth(1).click();

  // Then the follower's rail marks the second tab active
  await expect(otherPage.locator('#rail .tab.active .tab-label')).toHaveText('Second');
});

test('a pan on the leader moves the follower\'s view with it', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower on a board with one label
  await pair({ page, otherPage, pinboard }, [tab([label('a', 400, 300)])]);
  const before = await itemBox(otherPage, 'a');

  // When the leader pans the board
  await page.mouse.move(700, 550);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(790, 600, { steps: 8 });
  await page.mouse.up({ button: 'middle' });

  // Then the label has moved the same distance on the follower, with nothing reloaded
  await expect.poll(async () => (await itemBox(otherPage, 'a')).x - before.x).toBeCloseTo(90, 0);
  await expect.poll(async () => (await itemBox(otherPage, 'a')).y - before.y).toBeCloseTo(50, 0);
  expect(await otherPage.locator('.item[data-id="a"]').count()).toBe(1);
});

test('a label added on the leader appears on the follower without a reload', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower on an empty tab
  await pair({ page, otherPage, pinboard }, [tab()]);
  const load = await otherPage.evaluate(() => performance.timeOrigin);

  // When the leader adds a label and types into it
  await page.keyboard.press('t');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 10000 });

  // Then the follower shows one label, and it did not reload
  await expect(otherPage.locator('.item')).toHaveCount(1);
  expect(await otherPage.evaluate(() => performance.timeOrigin)).toBe(load);
});

test('the speaker notes layer is each page\'s own', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower, both showing the canvas
  await pair({ page, otherPage, pinboard }, [tab()]);
  const overlay = (p) => p.locator('.notes-overlay');

  // When the follower presses n
  await otherPage.keyboard.press('n');

  // Then the follower's notes layer is on, and the leader's is not
  await expect(overlay(otherPage)).not.toBeHidden();
  await expect(overlay(page)).toBeHidden();
});

test('the leader pressing n does not show the notes layer on the follower', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower, both showing the canvas
  await pair({ page, otherPage, pinboard }, [tab()]);
  const overlay = (p) => p.locator('.notes-overlay');

  // When the leader presses n
  await page.keyboard.press('n');

  // Then the leader's layer is on and the follower's is still off
  await expect(overlay(page)).not.toBeHidden();
  await expect(overlay(otherPage)).toBeHidden();
});

test('the shortcuts popup names the role control as a mouse action', async ({ page, pinboard }) => {
  // Given a single page — the leader
  pinboard.seedBoard([tab()]);
  await pinboard.openPage();

  // When the shortcuts popup is opened
  await page.keyboard.press('Shift+Slash');

  // Then its footer says the role control is clicked
  await expect(page.locator('.help-foot')).toContainText('Leader');
});

test('a page opened alone is the leader and saves as before', async ({ page, pinboard }) => {
  // Given a board opened on one page only
  pinboard.seedBoard([tab([label('a', 100, 100)])]);
  await pinboard.openPage();
  await settledRole(page);

  // When the label is nudged
  await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
  await page.keyboard.press('ArrowRight');

  // Then the control says leader, and the nudge is in the file
  await expect(roleButton(page)).toHaveText('Leader');
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.x).toBe(101);
});

test('a leader taken over mid-edit is left with no selection, no open edit and nothing to undo', async ({ page, otherPage, pinboard }) => {
  // Given the leader has selected one label, nudged it, and is editing another
  await pair({ page, otherPage, pinboard }, [tab([label('a', 100, 100), label('b', 100, 300)])]);
  await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
  await page.keyboard.press('ArrowRight');
  await page.locator('.item[data-id="b"]').dblclick({ force: true });
  await expect(page.locator('.item[data-id="b"] textarea')).toBeFocused();

  // When the follower takes leadership
  await roleButton(otherPage).click();
  await expect(roleButton(page)).toHaveText('Follower');

  // Then no item is selected or interacted, no editor holds the keyboard, and undo does nothing
  await expect(page.locator('.item.selected')).toHaveCount(0);
  await expect(page.locator('.item.interact, .item.interact-sticky')).toHaveCount(0);
  await expect(page.locator('.item textarea')).toHaveCount(0);
  const nudged = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === 'a').x);
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === 'a').x)).toBe(nudged);
});

test('a theme change on the leader is shown on the follower', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower, both showing the dark theme
  await pair({ page, otherPage, pinboard }, [tab()]);
  await expect(otherPage.locator('html')).toHaveAttribute('data-theme', 'sonokai');

  // When the leader cycles the theme mode to light
  await page.locator('.mode-btn').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'one-light');

  // Then the follower's document is the light theme too
  await expect(otherPage.locator('html')).toHaveAttribute('data-theme', 'one-light');
});

test('a rail docked on the other side on the leader is docked there on the follower', async ({ page, otherPage, pinboard }) => {
  // Given a leader and a follower, both with the rail on the right
  await pair({ page, otherPage, pinboard }, [tab()]);
  await expect(otherPage.locator('#app')).toHaveAttribute('data-rail-side', 'right');

  // When the leader docks the rail on the left
  await page.locator('.tab-dock').click();
  await expect(page.locator('#app')).toHaveAttribute('data-rail-side', 'left');

  // Then the follower's rail is on the left
  await expect(otherPage.locator('#app')).toHaveAttribute('data-rail-side', 'left');
});

test('a follower opening on a changed board cannot overwrite it, however slow its load', async ({ page, otherPage, pinboard }) => {
  // Given a leader that has moved a label, so the file holds a board a new page has not seen
  await pair({ page, otherPage, pinboard }, [tab([label('a', 100, 100)])]);
  await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.x).toBe(102);
  await otherPage.close();

  // When a fresh page opens on that board, is named a follower, and the leader changes it again
  const late = await otherPage.context().newPage();
  await late.goto(pinboard.baseUrl, { waitUntil: 'load' });
  await expect(late.locator('.role-btn')).toHaveText('Follower');
  await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.x).toBe(103);
  // The follower has now applied the leader's board, so it is past its boot and connected.
  await expect.poll(() => late.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0]?.x)).toBe(103);

  // Then the file still holds the leader's board, untouched.
  expect(pinboard.savedBoard().tabs[0].items[0].x).toBe(103);
});

// The page is live the moment the rail is up, and the socket's first frame — the one that
// names its role — is still on its way. An edit made in that window must outlive the frame:
// the hello carries the board as it was on disk at join, which is from BEFORE the edit. The
// frame is held back here rather than raced, because a click and a keypress usually land
// after it; what must not depend on timing is tested without timing.
test('an edit made before the page has its role is kept, on a page opened alone', async ({ page, pinboard }) => {
  // Given a board opened on one page, with a label at x=100, whose socket is connected but
  // has not yet been told its role
  pinboard.seedBoard([tab([label('a', 100, 100)])]);
  // The socket is real: it connects, and everything the page sends leaves. Only the first
  // frame from the server is held — the page's own listener is held back and handed the real
  // event when the test lets it go.
  await page.addInitScript(() => {
    const Real = window.WebSocket;
    window.__heldHello = null;
    window.WebSocket = class extends Real {
      addEventListener(type, listener, options) {
        if (type !== 'message') { super.addEventListener(type, listener, options); return; }
        super.addEventListener(type, (e) => {
          if (this.__seen) { listener.call(this, e); return; }
          this.__seen = true;
          e.stopImmediatePropagation();
          window.__heldHello = () => listener.call(this, e);
        }, options);
      }
    };
  });
  await pinboard.openPage();
  await page.waitForFunction(() => typeof window.__heldHello === 'function', null, { timeout: 10000 });
  expect(await page.evaluate(() => document.getElementById('app').__pinboard.host.roleKnown)).toBe(false);

  // When the label is nudged, and only then is the page told it is the leader
  await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
  await page.keyboard.press('ArrowRight');
  await page.evaluate(() => window.__heldHello());
  await settledRole(page);

  // Then the nudge survives the hello: it is still on screen, and it is what the file holds
  await expect.poll(async () => (await itemBox(page, 'a'))?.x).toBeGreaterThan(100);
  await expect.poll(() => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.x).toBe(101);
});
