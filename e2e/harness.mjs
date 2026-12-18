// The one place a test's environment is built. Specs never do this themselves.
//
// One server binary per RUN over a scratch project, one fresh browser context per TEST.
// The binary embeds the whole front-end build, so a project is only board.json, pins/ and
// the fixtures — there is no build/ to copy. A test arranges its own state through
// seedBoard() before the page loads — nothing it does is visible to another test, and
// nothing is shared.
//
// A worker's project lives under this worktree's scratch root (<tmpdir>/pinboard-e2e/<slug>/
// run-*; scripts/e2e-scratch.mjs derives it), never loose in the temp dir. The worker removes
// it on a normal exit; a worker that is killed cannot, so `just e2e-clean` — run first by every
// recipe that starts Playwright — removes this worktree's leftover run-* dirs and kills their
// stray servers, which it recognises by the `-d <project>` the server is launched with below.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from '../scripts/net.mjs';
import { makeRunDir, scratchRoot } from '../scripts/e2e-scratch.mjs';

// The fixture reaches these through the harness and never through scripts/ itself, so the
// harness is the one import a spec's environment has.
export { freePort, waitFor } from '../scripts/net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
// The server binary, with the front-end build embedded. Built by `just build` (and so by
// `just e2e`); the e2e tier serves what the source says, never a stale bundle.
const BINARY = join(root, 'target', 'debug', 'pinboard');

if (!existsSync(BINARY)) {
  console.error('e2e: target/debug/pinboard is missing — run `just build` first (the e2e tier serves the embedded build).');
  process.exit(1);
}

// The Chromium the SingleFile CLI launches for a capture is a stock browser, and a stock
// browser talks to its vendor on startup — component updates, field-trial fetches, DNS-over-
// HTTPS — whatever page it was opened on. A capture of a loopback fixture therefore leaves
// loopback unless the browser is told not to. The host-resolver rule and the dead proxy form
// the wall (every non-loopback name fails to resolve and every non-loopback route dies at a
// closed port); the rest switch off the known startup beacons so they fail cheaply rather
// than retrying against the wall. Passed through the project's singlefile.json, the same
// knob a user has; the e2e tier simply sets it.
const CAPTURE_BROWSER_ARGS = [
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-features=OptimizationHints,MediaRouter,Translate,NetworkTimeServiceQuerying,DnsOverHttps',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=127.0.0.1;localhost',
];

// A project directory: an empty pins/ and the fixtures. The app itself is in the binary.
// The caller owns its lifetime. Under this worktree's scratch root, so a killed worker's
// leftovers are one `just e2e-clean` away.
export function makeProject() {
  const dir = makeRunDir(scratchRoot(root));
  // The fixtures, served at /fixtures/<name> so a test can fetch one to build a File.
  cpSync(join(root, 'test/fixtures'), join(dir, 'fixtures'), { recursive: true });
  mkdirSync(join(dir, 'pins'), { recursive: true });
  // Read by the server at each capture job start, so every capture browser is network-isolated.
  writeFileSync(join(dir, 'singlefile.json'), JSON.stringify({ browserArgs: CAPTURE_BROWSER_ARGS }));
  return dir;
}

export function removeProject(dir) {
  rmSync(dir, { recursive: true, force: true });
}

// Start the server binary over `dir` (its working directory is the project). With `port`,
// bind THAT port (a test restarting a killed server on the same address so the open page's
// heartbeat reaches it); otherwise a free one. The project is passed as `-d` as well as being
// the cwd: the two agree, and the flag is what `just e2e-clean` matches a stray server by.
// Resolves { baseUrl, stop }.
// The config directory every server here runs under: empty, under the project, so the
// binary writes its default pinboard.toml THERE and never in the developer's own config
// directory — which every later server would then read. A test that wants a file passes
// XDG_CONFIG_HOME in `env` to point somewhere else under the project.
const defaultEnv = (dir) => ({ XDG_CONFIG_HOME: join(dir, 'xdg-config-default') });

export async function startServer(dir, port = null, env = {}) {
  port = port ?? await freePort();
  const proc = spawn(BINARY, ['-d', dir, String(port)], { cwd: dir, env: { ...process.env, ...defaultEnv(dir), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const baseUrl = `http://127.0.0.1:${port}/`;
  await waitFor(baseUrl, 8000);
  return {
    baseUrl,
    log: () => log,
    stop: () => new Promise((resolve) => { proc.once('exit', resolve); proc.kill(); }),
  };
}

// The browser: system Chromium if present (no download), else Playwright's own.
export async function launchBrowser() {
  const { chromium } = await import('playwright');
  return chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
}

// Write board.json into the project before the page loads. `tabs` is an array of plain
// tab records ({ name, items?, strokes?, camera? }); board-level fields default to the
// app's defaults (version 3, rail right, sonokai, dark).
//
// The directory is recreated if it is gone. A worker-scoped project's teardown can land
// between two of the worker's tests under load (seen once in 351: the next test's seedBoard
// found its dir removed, the three after it found it present), and a seeded board is a
// complete project on its own — the server creates pins/ on demand — so the setup verb
// must not be the one thing that fails on a directory it does not own the lifetime of.
export function seedBoard(dir, tabs, board = {}) {
  // Returns whether the directory had to be brought back, so the caller can restart the
  // server whose working directory it was (see the pinboard fixture).
  const revived = !existsSync(dir);
  mkdirSync(dir, { recursive: true });
  const full = {
    version: 3, railSide: 'right', currentTab: 0, theme: 'sonokai', mode: 'dark',
    ...board,
    tabs: tabs.map((t, i) => ({
      id: `t${i + 1}`, name: t.name || `Tab ${i + 1}`, camera: t.camera || { x: 0, y: 0, scale: 1 },
      // A seeded time limit is written only when given, exactly as the app writes it.
      ...(t.limitMinutes != null ? { limitMinutes: t.limitMinutes } : {}),
      items: t.items || [], strokes: t.strokes || [],
      // Written only when seeded, exactly as the app writes it.
      ...(t.connections && t.connections.length ? { connections: t.connections } : {}),
    })),
  };
  writeFileSync(join(dir, 'board.json'), JSON.stringify(full));
  full.revived = revived;
  return full;
}

// The board.json on disk right now (what the app last saved).
export function readBoard(dir) {
  const p = join(dir, 'board.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

// Write a theme straight into the LIVE project's themes/ (the end-user path: they have the
// binary and a project folder, nothing else). A theme is a folder, so `palette` given means
// themes/<id>/theme.css + palette.json; without it the css lands as a loose file — the
// shape themes had before folders, still a theme. The server lists it on the next /themes
// with no rebuild and no restart, beside the themes embedded in the binary. Returns the
// folder (or file) written.
export function dropInTheme(dir, id, css, palette = null) {
  const base = join(dir, 'themes');
  if (palette === null) {
    writeFileSync(join(base, id.endsWith('.css') ? id : `${id}.css`), css);
    return join(base, id);
  }
  mkdirSync(join(base, id), { recursive: true });
  writeFileSync(join(base, id, 'theme.css'), css);
  writeFileSync(join(base, id, 'palette.json'), typeof palette === 'string' ? palette : JSON.stringify(palette));
  return join(base, id);
}
