import { test, expect } from './fixture.mjs';
test('probe: who is named what after a restart, and in what order do they return', async ({ page, browser, pinboard }) => {
  pinboard.seedBoard([{ items: [] }]);
  await pinboard.openPage();
  const ctx = await browser.newContext(); const f = await ctx.newPage();
  await f.goto(pinboard.baseUrl); await expect(f.locator('.role-btn')).toHaveText('Follower');
  console.log('PROBE before: leader=', await page.evaluate(() => document.getElementById('app').dataset.role), 'follower=', await f.evaluate(() => document.getElementById('app').dataset.role));
  await pinboard.restartServer();
  for (const [name, p] of [['leader', page], ['follower', f]]) {
    await p.waitForFunction(() => document.getElementById('app').__pinboard.sync.session.socket?.readyState === 1, null, { timeout: 15000 });
    console.log('PROBE after restart:', name, '=', await p.evaluate(() => document.getElementById('app').dataset.role), 'wasFollower=', await p.evaluate(() => document.getElementById('app').__pinboard.sync.session.wasFollower), 'leader(internal)=', await p.evaluate(() => document.getElementById('app').__pinboard.sync.session.leader));
  }
  await page.waitForTimeout(500);
  console.log('PROBE settled: leader-page=', await page.evaluate(() => document.getElementById('app').dataset.role), 'follower-page=', await f.evaluate(() => document.getElementById('app').dataset.role));
  await ctx.close();
});
