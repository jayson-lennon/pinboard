// The one place a test's environment is built. Specs never do this themselves.
//
// One server.py per RUN over a scratch project (a copy of build/), one fresh browser
// context per TEST. A test arranges its own state through seedBoard() before the page
// loads — nothing it does is visible to another test, and nothing is shared.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from '../scripts/net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';

if (!existsSync(join(root, 'build', 'index.html'))) {
  console.error('e2e: build/index.html is missing — run `npm run build` first (the e2e tier serves the built bundle).');
  process.exit(1);
}

// A project directory holding a copy of build/ (whole: pdfjs, theme folders with their
// palettes) and an empty media/. The caller owns its lifetime.
export function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'pinboard-e2e-'));
  cpSync(join(root, 'build'), join(dir, 'build'), { recursive: true });
  // The fixtures, served at /fixtures/<name> so a test can fetch one to build a File.
  cpSync(join(root, 'test/fixtures'), join(dir, 'fixtures'), { recursive: true });
  mkdirSync(join(dir, 'media'), { recursive: true });
  return dir;
}

export function removeProject(dir) {
  rmSync(dir, { recursive: true, force: true });
}

// Start server.py over `dir` on a free port. Resolves { baseUrl, stop }.
export async function startServer(dir) {
  const port = await freePort();
  const proc = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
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
export function seedBoard(dir, tabs, board = {}) {
  const full = {
    version: 3, railSide: 'right', currentTab: 0, theme: 'sonokai', mode: 'dark',
    ...board,
    tabs: tabs.map((t, i) => ({
      id: `t${i + 1}`, name: t.name || `Tab ${i + 1}`, camera: t.camera || { x: 0, y: 0, scale: 1 },
      // A seeded time limit is written only when given, exactly as the app writes it.
      ...(t.limitMinutes != null ? { limitMinutes: t.limitMinutes } : {}),
      items: t.items || [], strokes: t.strokes || [],
    })),
  };
  writeFileSync(join(dir, 'board.json'), JSON.stringify(full));
  return full;
}

// The board.json on disk right now (what the app last saved).
export function readBoard(dir) {
  const p = join(dir, 'board.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

// Write a theme straight into the LIVE project's build/themes/ (the end-user path: they have
// build/ and server.py, nothing else). A theme is a folder, so `palette` given means
// build/themes/<id>/theme.css + palette.json; without it the css lands as a loose file — the
// shape themes had before folders, still a theme. The server lists it on the next /themes
// with no rebuild and no restart. Returns the folder (or file) written.
export function dropInTheme(dir, id, css, palette = null) {
  const base = join(dir, 'build', 'themes');
  if (palette === null) {
    writeFileSync(join(base, id.endsWith('.css') ? id : `${id}.css`), css);
    return join(base, id);
  }
  mkdirSync(join(base, id), { recursive: true });
  writeFileSync(join(base, id, 'theme.css'), css);
  writeFileSync(join(base, id, 'palette.json'), typeof palette === 'string' ? palette : JSON.stringify(palette));
  return join(base, id);
}
