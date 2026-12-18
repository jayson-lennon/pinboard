// The user's configuration file: what the browser sees of pinboard.toml. The file's parsing,
// its warnings and its fallbacks are Rust tests (crates/pinboard-host, crates/pinboard); this
// file is the end-to-end fact that a value in the file reaches the wheel. The binary reads
// the file once at start, so a test restarts its worker's server under an XDG_CONFIG_HOME of
// its own before the page opens.
import { test, expect } from './fixture.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const settledCamera = async (page) => {
  await page.waitForFunction(() => { const b = document.getElementById('app').__pinboard.board; return b.zoom === null && b.zoomRaf === 0; }, null, { timeout: 5000 });
  return page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
};

// A config directory holding a pinboard.toml with `text`, under the worker's scratch project
// so the worker's teardown removes it. Returns the directory to point XDG_CONFIG_HOME at.
const configDir = (pinboard, text) => {
  const dir = join(pinboard.root, 'xdg-config');
  mkdirSync(join(dir, 'pinboard'), { recursive: true });
  writeFileSync(join(dir, 'pinboard', 'pinboard.toml'), text);
  return dir;
};

test('a zoomStep in pinboard.toml changes where one wheel notch lands', async ({ page, pinboard }) => {
  // Given a config file whose zoomStep is 100 percent — a doubling — and the server restarted under it
  const dir = configDir(pinboard, 'zoomStep = 100\n');
  await pinboard.restartServerWithEnv({ XDG_CONFIG_HOME: dir });
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  await settledCamera(page);
  // When the wheel is turned one notch up at the centre
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  // Then the settled scale is exactly 2, the file's step, not the default's
  const after = await settledCamera(page);
  expect(after.scale).toBeCloseTo(2, 10);
});

test('a small zoomStep zooms less than the default', async ({ page, pinboard }) => {
  // Given a config file whose zoomStep is 2 percent, and the server restarted under it
  const dir = configDir(pinboard, 'zoomStep = 2\n');
  await pinboard.restartServerWithEnv({ XDG_CONFIG_HOME: dir });
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  await settledCamera(page);
  // When the wheel is turned one notch up at the centre
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  // Then the settled scale is 1.02, a far smaller step than the default's 1.16
  const after = await settledCamera(page);
  expect(after.scale).toBeCloseTo(1.02, 10);
  expect(after.scale).toBeLessThan(Math.exp(0.15));
});

test('without a config file one wheel notch lands at the default step', async ({ page, pinboard }) => {
  // Given no config file of the user's — the worker's server on its own empty config directory,
  // where the binary has written its default file
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  // When the wheel is turned one notch up at the centre
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  // Then the settled scale is exp(0.15), the amount the board has always zoomed per notch
  const after = await settledCamera(page);
  expect(after.scale).toBeCloseTo(Math.exp(0.15), 10);
});

test('a zoomDuration of 0 in pinboard.toml lands a notch at once', async ({ page, pinboard }) => {
  // Given a config file whose zoomDuration is 0, and the server restarted under it
  const dir = configDir(pinboard, 'zoomDuration = 0\n');
  await pinboard.restartServerWithEnv({ XDG_CONFIG_HOME: dir });
  pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 } }]);
  await pinboard.openPage();
  // When the wheel is turned one notch up at the centre
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  // Then no glide is running by the time the wheel call returns: the notch landed at once
  const zoom = await page.evaluate(() => document.getElementById('app').__pinboard.board.zoom);
  expect(zoom).toBeNull();
  expect((await settledCamera(page)).scale).toBeCloseTo(Math.exp(0.15), 10);
});

test('the shortcuts popup names the interact modifier from pinboard.toml', async ({ page, pinboard }) => {
  // Given a config file whose interactModifier is ctrl, and the server restarted under it
  const dir = configDir(pinboard, 'interactModifier = "ctrl"\n');
  await pinboard.restartServerWithEnv({ XDG_CONFIG_HOME: dir });
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  // When the shortcuts popup is opened
  await page.keyboard.press('Shift+Slash');
  await expect(page.locator('.help-panel')).toBeVisible();
  // Then the mouse line names the Ctrl hold, and no longer names an Alt one
  const foot = await page.locator('.help-foot').textContent();
  expect(foot).toContain('hold Ctrl =');
  expect(foot).not.toContain('hold Alt =');
});
