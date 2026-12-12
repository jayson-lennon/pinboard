// A page that loses its connection and comes back. The rule these exist for: a page may
// write board.json only while the server holds it as the connected leader, and a page
// becomes leader only by opening the board first or by a hand on the role control. A
// reconnect is neither, so it must never change who writes or what is written.
//
// Two kinds of disconnection, in two blocks, because they are different events:
//
//   THE FOLLOWER'S OWN NETWORK, with the server alive. No overlay goes up (the leader proves
//   the server is there), so the follower can press every key — and those keys, and the
//   moment its network returns, are what must produce no save.
//
//   THE SERVER ITSELF, gone and back. Every page loses its socket; the heartbeat raises the
//   modal overlay and, when the server returns, saves the board unconditionally. That save
//   is the one nobody pressed anything for.
//
// The follower lives in its own browser context so its network can be cut alone. The server's
// half of every rule here is proved over a real socket by crates/pinboard-board/tests/sync.rs,
// and the session's state machine in src/sync/session.test.mjs.
import { test, expect } from './fixture.mjs';

const label = (id, x, y, text = 'held') => ({ id, type: 'label', src: '', x, y, w: 220, h: 48, rotation: 0, text, color: '#ffffff', fontSize: 16, font: 'sans', bold: false, italic: false });
const tab = (items = [], name) => ({ items, ...(name ? { name } : {}) });

const roleButton = (p) => p.locator('.role-btn');
const roleShown = (p) => p.evaluate(() => document.getElementById('app').dataset.role);
const settledRole = (p) => p.waitForFunction(() => document.getElementById('app').dataset.role != null, null, { timeout: 10000 });
const xOf = (p, id) => p.evaluate((i) => document.getElementById('app').__pinboard.store.tab.items.find((it) => it.id === i)?.x, id);
const savedX = (pinboard) => pinboard.savedBoard()?.tabs?.[0]?.items?.[0]?.x;
const appReady = (p) => p.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
const socketUp = (p) => p.waitForFunction(() => document.getElementById('app').__pinboard.sync.session.socket?.readyState === 1, null, { timeout: 15000 });

// A leader on `page`, and a follower in a context of its own. Returns the follower's context.
async function leaderAndFollower({ page, browser, pinboard }, tabs) {
  pinboard.seedBoard(tabs);
  await pinboard.openPage();
  await settledRole(page);
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const follower = await context.newPage();
  const errors = [];
  follower.on('pageerror', (e) => errors.push('follower pageerror: ' + e.message));
  follower.on('console', (m) => { if (m.type() === 'error') errors.push('follower console.error: ' + m.text()); });
  await follower.goto(pinboard.baseUrl, { waitUntil: 'load' });
  await appReady(follower);
  await expect(roleButton(follower)).toHaveText('Follower');
  return { context, follower, errors };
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

  test('a follower cut off while the leader edits comes back current, still a follower, and writes nothing', async ({ page, browser, pinboard }) => {
    // Given a leader and a follower, and the follower's network gone
    const { context, follower, errors } = await leaderAndFollower({ page, browser, pinboard }, [tab([label('a', 100, 100)])]);
    const saves = [];
    follower.on('request', (r) => { if (r.url().includes('/save')) saves.push(r.url()); });
    await context.setOffline(true);
    await expect.poll(() => follower.evaluate(() => document.getElementById('app').__pinboard.sync.session.socket)).toBeNull();

    // When the leader moves the label twice while the follower is away, and the follower returns
    await leaderNudges(page, pinboard, 101);
    await leaderNudges(page, pinboard, 102);
    expect(await xOf(follower, 'a')).toBe(100);
    await context.setOffline(false);
    await socketUp(follower);

    // Then the follower shows the leader's label, is still a follower, and sent no save
    await expect.poll(() => xOf(follower, 'a')).toBe(102);
    expect(await roleShown(follower)).toBe('follower');
    expect(saves).toEqual([]);
    expect(savedX(pinboard)).toBe(102);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('keys pressed on a cut-off follower change nothing and are not saved when it returns', async ({ page, browser, pinboard }) => {
    // Given a follower that is cut off, with nothing selected on the leader
    const { context, follower, errors } = await leaderAndFollower({ page, browser, pinboard }, [tab([label('a', 100, 100)])]);
    const saves = [];
    follower.on('request', (r) => { if (r.url().includes('/save')) saves.push(r.url()); });
    await context.setOffline(true);
    await expect.poll(() => follower.evaluate(() => document.getElementById('app').__pinboard.sync.session.socket)).toBeNull();

    // When the follower, with no leader on the line, presses the board's keys and clicks
    for (const k of ['t', 'Delete', 'Control+z', 'Control+Shift+z']) await follower.keyboard.press(k);
    await follower.locator('#rail .tab').first().click({ force: true }).catch(() => {});
    await context.setOffline(false);
    await socketUp(follower);
    await follower.keyboard.press('t');

    // Then no label was added, the file is untouched, and nothing was sent
    await expect(follower.locator('.item')).toHaveCount(1);
    await expect(roleButton(follower)).toHaveText('Follower');
    expect(saves).toEqual([]);
    expect(savedX(pinboard)).toBeUndefined();
    expect(errors).toEqual([]);
    await context.close();
  });

  test('a cut-off follower whose leader closes comes back a follower and cannot write', async ({ page, browser, pinboard }) => {
    // Given the leader has saved a moved label; the follower is cut off, then the leader closes
    const { context, follower, errors } = await leaderAndFollower({ page, browser, pinboard }, [tab([label('a', 100, 100)])]);
    const saves = [];
    follower.on('request', (r) => { if (r.url().includes('/save')) saves.push(r.url()); });
    await context.setOffline(true);
    await expect.poll(() => follower.evaluate(() => document.getElementById('app').__pinboard.sync.session.socket)).toBeNull();
    await leaderNudges(page, pinboard, 105);
    expect(await xOf(follower, 'a')).toBe(100);
    await page.close();

    // When the follower's network returns — it is now the only page there is
    await context.setOffline(false);
    await socketUp(follower);

    // Then it is a follower still, showing the leader's last save, and nothing was written
    expect(await roleShown(follower)).toBe('follower');
    await expect.poll(() => xOf(follower, 'a')).toBe(105);
    expect(saves).toEqual([]);
    expect(savedX(pinboard)).toBe(105);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('a cut-off follower whose leader closes leads only when the control is clicked, from the file', async ({ page, browser, pinboard }) => {
    // Given a follower that came back after its leader closed, holding the leader's last save
    const { context, follower, errors } = await leaderAndFollower({ page, browser, pinboard }, [tab([label('a', 100, 100)])]);
    await context.setOffline(true);
    await expect.poll(() => follower.evaluate(() => document.getElementById('app').__pinboard.sync.session.socket)).toBeNull();
    await leaderNudges(page, pinboard, 105);
    await page.close();
    await context.setOffline(false);
    await socketUp(follower);
    await expect.poll(() => xOf(follower, 'a')).toBe(105);

    // When the control is clicked and the new leader nudges the label
    await roleButton(follower).click();
    await expect(roleButton(follower)).toHaveText('Leader');
    await follower.locator('.item[data-id="a"] .item-shield').click({ force: true });
    await follower.keyboard.press('ArrowRight');

    // Then the file moves on from the leader's last save, not from the stale board
    await expect.poll(() => savedX(pinboard)).toBe(106);
    expect(errors).toEqual([]);
    await context.close();
  });
});

test.describe('the server going away and coming back', () => {
  test.use({ allowConsoleError: ['ERR_CONNECTION_REFUSED'] });

  test('a follower that reconnects to a restarted server is not made leader and writes nothing', async ({ page, browser, pinboard }) => {
    // Given a leader and a follower, with the leader's board on disk
    const { context, follower, errors } = await leaderAndFollower({ page, browser, pinboard }, [tab([label('a', 100, 100)])]);
    await leaderNudges(page, pinboard, 101);
    const saves = [];
    for (const p of [page, follower]) p.on('request', (r) => { if (r.url().includes('/save')) saves.push(r.url()); });

    // When the server restarts and both pages find it again
    await pinboard.restartServer();
    await socketUp(page);
    await socketUp(follower);

    // Then the leader is the leader again, the follower a follower, and the file is the leader's
    await expect(roleButton(page)).toHaveText('Leader');
    await expect(roleButton(follower)).toHaveText('Follower');
    await expect.poll(() => savedX(pinboard)).toBe(101);
    // Every save names the page that sent it, so the follower's are told from the leader's.
    const followerToken = await follower.evaluate(() => document.getElementById('app').__pinboard.sync.pageToken);
    expect(saves.filter((u) => u.includes(`page=${followerToken}`))).toEqual([]);
    expect(saves.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('a leader that reconnects to a restarted server keeps the edits it had not saved', async ({ page, browser, pinboard }) => {
    // Given a leader with the file at 100, and a follower beside it
    const { context, follower, errors } = await leaderAndFollower({ page, browser, pinboard }, [tab([label('a', 100, 100)])]);
    expect(savedX(pinboard)).toBeUndefined();

    // When the leader edits and its server goes away before the save's debounce can land
    await page.locator('.item[data-id="a"] .item-shield').click({ force: true });
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => xOf(page, 'a')).toBe(102);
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
    expect(errors).toEqual([]);
    await context.close();
  });

  test('a leader that reconnects after a long outage is not demoted, and a follower there is not promoted', async ({ page, browser, pinboard }) => {
    // Given a leader, a follower, and both of their sockets gone with the server
    const { context, follower, errors } = await leaderAndFollower({ page, browser, pinboard }, [tab([label('a', 100, 100)])]);
    await pinboard.stopServer();
    await expect(page.locator('.offline-backdrop')).toBeVisible({ timeout: 8000 });
    // The follower has no heartbeat of its own to wait on; wait until its socket is gone.
    await expect.poll(() => follower.evaluate(() => document.getElementById('app').__pinboard.sync.session.socket)).toBeNull();

    // When the server comes back and the FOLLOWER finds it first — backoff is per page, so
    // this is the order a demotion bug would ride
    await pinboard.restartServer();
    await socketUp(follower);
    expect(await roleShown(follower)).toBe('follower');
    await socketUp(page);

    // Then the leader leads and the follower follows, with no click on either
    await expect(roleButton(page)).toHaveText('Leader');
    await expect(roleButton(follower)).toHaveText('Follower');
    expect(errors).toEqual([]);
    await context.close();
  });
});
