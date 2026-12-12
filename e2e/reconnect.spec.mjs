// A page that loses its connection and comes back. The rule these exist for: a page may
// write board.json only while the server holds it as the connected leader, and a page
// becomes leader only by opening the board first or by a hand on the role control. A
// reconnect is neither, so it must never change who writes or what is written.
//
// Two kinds of disconnection, in two blocks, because they are different events:
//
//   THE FOLLOWER'S OWN NETWORK, with the server alive. No overlay goes up (the leader proves
//   the server is there), so the follower can press every key — and those keys, and the
//   moment its network returns, are what must produce no save. A socket cut this way dies
//   SILENTLY — no close event, the browser still believes it is open — so these also prove
//   the beat finds it: the page is not "offline" until its socket is given up.
//
//   THE SERVER ITSELF, gone and back. Every page loses its socket; the heartbeat raises the
//   modal overlay and, when the server returns, asks for a save at once — before the socket
//   has reconnected. That save is the one nobody pressed anything for.
//
// The follower lives in its own browser context so its network can be cut alone. The server's
// half of every rule here is proved over a real socket by crates/pinboard-board/tests/sync.rs,
// and the session's state machine in src/sync/session.test.mjs.
import { test as base, expect } from './fixture.mjs';

const label = (id, x, y, text = 'held') => ({ id, type: 'label', src: '', x, y, w: 220, h: 48, rotation: 0, text, color: '#ffffff', fontSize: 16, font: 'sans', bold: false, italic: false });
const tab = (items = [], name) => ({ items, ...(name ? { name } : {}) });

const roleButton = (p) => p.locator('.role-btn');
// The role the SERVER named, as the sync slice publishes it — null until the socket's hello
// lands. The button is NOT this: a page boots believing it leads, so its button reads
// "Leader" from the first paint, and a test that waits on the button can open a second page
// before the first has connected — making the second the first to arrive, and the leader.
const roleShown = (p) => p.evaluate(() => document.getElementById('app').dataset.role);
const roleSettled = (p) => p.waitForFunction(() => document.getElementById('app').dataset.role != null, null, { timeout: 10000 });
const xOf = (p, id) => p.evaluate((i) => document.getElementById('app').__pinboard.store.tab.items.find((it) => it.id === i)?.x, id);
const savedX = (pinboard) => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.x;
const socketUp = (p) => p.waitForFunction(() => document.getElementById('app').__pinboard.sync.session.socket?.readyState === 1, null, { timeout: 15000 });
// A page whose network is cut hears NOTHING from the leader. Its socket dies silently — no
// close event; it still reads open — and the beat that would find it rides the heartbeat,
// which cannot answer while the network is down. So the cut is not waited on as a state; it
// is shown by its effect in each test below: the leader's save is on disk and the follower has
// not learned it.

// Every /save request a page makes, as URLs.
const savesFrom = (p) => { const out = []; p.on('request', (r) => { if (r.url().includes('/save')) out.push(r.url()); }); return out; };
const pageToken = (p) => p.evaluate(() => document.getElementById('app').__pinboard.sync.pageToken);

// A follower in a browser context of its own, so its network can be cut without the leader's.
// It is a fixture and not a helper because its teardown must run when a test FAILS midway: a
// context a failing test never closed keeps a page alive, that page keeps reconnecting to the
// worker's port, and it meets the NEXT test's server — which knows no page, names it to the
// empty seat, and it saves a board belonging to a test that already ended.
const test = base.extend({
  followerPage: async ({ browser, pinboard }, use) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    const errors = [];
    const expected = [];
    page.on('pageerror', (e) => errors.push('follower pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('follower console.error: ' + m.text()); });
    await use({
      page,
      context,
      // The console errors this test causes on purpose, named by fragment.
      allow: (...fragments) => expected.push(...fragments),
      unexpectedErrors: () => errors.filter((e) => !expected.some((frag) => e.includes(frag))),
    });
    await context.close();
  },
});

// A leader on `page`, a follower beside it, over `tabs`. The seed is written and the leader
// opens FIRST: the first page to open the board is the leader, so the order is the Given.
async function pair({ page, followerPage, pinboard }, tabs) {
  // A server that knows no page. A leader's seat is held for 30 s after its socket drops, and
  // the previous test's pages are closed only at its teardown — so a page opening inside that
  // window is named a follower of a test that has already ended. A fresh server is the one
  // arrangement that makes each test independent of the last, whatever it left behind.
  await pinboard.restartServer();
  pinboard.seedBoard(tabs);
  await pinboard.openPage();
  await roleSettled(page);
  expect(await roleShown(page)).toBe('leader');
  await followerPage.page.goto(pinboard.baseUrl, { waitUntil: 'load' });
  await followerPage.page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
  await expect(roleButton(followerPage.page)).toHaveText('Follower');
  return followerPage.page;
}

// The leader nudges a label once and the file is waited on, so a later read is of a save
// that landed and not of one still in flight.
async function leaderNudges(page, pinboard, to) {
  await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => savedX(pinboard)).toBe(to);
}

test.describe('a follower whose own network drops', () => {
  test.use({ allowConsoleError: ['ERR_INTERNET_DISCONNECTED', 'ERR_NETWORK_CHANGED', 'ERR_CONNECTION_REFUSED', 'WebSocket network error'] });

  test('a follower cut off while the leader edits comes back current, still a follower, and writes nothing', async ({ page, followerPage, pinboard }) => {
    // Given a leader and a follower, and the follower's network gone
    const follower = await pair({ page, followerPage, pinboard }, [tab([label('a', 100, 100)])]);
    const saves = savesFrom(follower);
    await followerPage.context.setOffline(true);

    // When the leader moves the label twice while the follower is away, and it returns
    await leaderNudges(page, pinboard, 101);
    await leaderNudges(page, pinboard, 102);
    expect(await xOf(follower, 'a')).toBe(100);
    await followerPage.context.setOffline(false);
    await socketUp(follower);

    // Then the follower shows the leader's label, is still a follower, and sent no save
    await expect.poll(() => xOf(follower, 'a')).toBe(102);
    expect(await roleShown(follower)).toBe('follower');
    expect(saves).toEqual([]);
    expect(savedX(pinboard)).toBe(102);
    expect(followerPage.unexpectedErrors()).toEqual([]);
  });

  test('keys pressed on a cut-off follower change nothing and are not saved when it returns', async ({ page, followerPage, pinboard }) => {
    // Given a follower that is cut off, alone on its side of the network
    const follower = await pair({ page, followerPage, pinboard }, [tab([label('a', 100, 100)])]);
    const saves = savesFrom(follower);
    await followerPage.context.setOffline(true);

    // When the follower, with no leader on the line, presses the board's keys
    for (const k of ['t', 'Delete', 'Control+z', 'Control+Shift+z']) await follower.keyboard.press(k);
    await followerPage.context.setOffline(false);
    await socketUp(follower);
    await follower.keyboard.press('t');

    // Then no label was added, it is still a follower, the file is untouched, and nothing was sent
    await expect(follower.locator('.item')).toHaveCount(1);
    await expect(roleButton(follower)).toHaveText('Follower');
    expect(saves).toEqual([]);
    expect(savedX(pinboard)).toBe(100);
    expect(followerPage.unexpectedErrors()).toEqual([]);
  });

  test('a cut-off follower whose leader closes comes back a follower and cannot write', async ({ page, followerPage, pinboard }) => {
    // Given the leader has saved a moved label; the follower is cut off, then the leader closes
    const follower = await pair({ page, followerPage, pinboard }, [tab([label('a', 100, 100)])]);
    const saves = savesFrom(follower);
    await followerPage.context.setOffline(true);
    await leaderNudges(page, pinboard, 101);
    expect(await xOf(follower, 'a')).toBe(100);
    await page.close();

    // When the follower's network returns — it is now the only page there is
    await followerPage.context.setOffline(false);
    await socketUp(follower);

    // Then it is a follower still, showing the leader's last save, and nothing was written
    expect(await roleShown(follower)).toBe('follower');
    await expect.poll(() => xOf(follower, 'a')).toBe(101);
    expect(saves).toEqual([]);
    expect(savedX(pinboard)).toBe(101);
    expect(followerPage.unexpectedErrors()).toEqual([]);
  });

  test('a cut-off follower whose leader closed leads only when the control is clicked, from the file', async ({ page, followerPage, pinboard }) => {
    // Given a follower that came back after its leader closed, holding the leader's last save
    const follower = await pair({ page, followerPage, pinboard }, [tab([label('a', 100, 100)])]);
    await followerPage.context.setOffline(true);
    await leaderNudges(page, pinboard, 101);
    expect(await xOf(follower, 'a')).toBe(100);
    await page.close();
    await followerPage.context.setOffline(false);
    await socketUp(follower);
    await expect.poll(() => xOf(follower, 'a')).toBe(101);

    // When the control is clicked and the new leader nudges the label
    await roleButton(follower).click();
    await expect(roleButton(follower)).toHaveText('Leader');
    await follower.locator('.item[data-id="a"] .item-shield').click({ force: true });
    await follower.keyboard.press('ArrowRight');

    // Then the file moves on from the leader's last save, not from the stale board
    await expect.poll(() => savedX(pinboard)).toBe(102);
    expect(followerPage.unexpectedErrors()).toEqual([]);
  });
});

test.describe('the server going away and coming back', () => {
  // A server killed on purpose is refused on every page it left open, on both fixtures' gates.
  test.use({ allowConsoleError: ['ERR_CONNECTION_REFUSED'] });

  test('a follower that reconnects to a restarted server is not made leader and writes nothing', async ({ page, followerPage, pinboard }) => {
    // Given a leader and a follower, with the leader's board on disk
    const follower = await pair({ page, followerPage, pinboard }, [tab([label('a', 100, 100)])]);
    followerPage.allow('ERR_CONNECTION_REFUSED');
    await leaderNudges(page, pinboard, 101);
    const saves = [...savesFrom(page), ...savesFrom(follower)];

    // When the server restarts and both pages find it again
    await pinboard.restartServer();
    await socketUp(page);
    await socketUp(follower);

    // Then the leader is the leader again, the follower a follower, and the file is the leader's
    await expect(roleButton(page)).toHaveText('Leader');
    await expect(roleButton(follower)).toHaveText('Follower');
    await expect.poll(() => savedX(pinboard)).toBe(101);
    // And of the saves that left either page, none was the follower's.
    const followerToken = await pageToken(follower);
    expect(saves.filter((u) => u.includes(`page=${followerToken}`))).toEqual([]);
    expect(followerPage.unexpectedErrors()).toEqual([]);
  });

  test('a leader that reconnects to a restarted server keeps the edits it had not saved', async ({ page, followerPage, pinboard }) => {
    // Given a leader and a follower, with the file holding the label at 100
    const follower = await pair({ page, followerPage, pinboard }, [tab([label('a', 100, 100)])]);
    followerPage.allow('ERR_CONNECTION_REFUSED');
    expect(savedX(pinboard)).toBe(100);

    // When the leader edits and its server goes away before the save's debounce can land
    await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await pinboard.stopServer();
    await expect(page.locator('.offline-backdrop')).toBeVisible({ timeout: 8000 });
    await pinboard.restartServer();
    await expect(page.locator('.offline-backdrop')).toHaveCount(0, { timeout: 6000 });
    await socketUp(page);

    // Then the leader is the leader still, and its unsaved edit is on disk
    await expect(roleButton(page)).toHaveText('Leader');
    await expect.poll(() => savedX(pinboard)).toBe(102);
    expect(await xOf(page, 'a')).toBe(102);
    await expect(roleButton(follower)).toHaveText('Follower');
    expect(followerPage.unexpectedErrors()).toEqual([]);
  });
});
