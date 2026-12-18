// The e2e fixture. Every spec imports `test` and `expect` from HERE, never from
// @playwright/test.
//
// Per test: a fresh browser context and page over a per-WORKER scratch project (one
// server binary per worker; a project holds only its own board.json and pins/). Each
// project sits under this worktree's scratch root, <tmpdir>/pinboard-e2e/<slug>/run-* — never
// loose in the temp dir — so a worker that is killed before its teardown (Ctrl-C, a crash)
// leaves residue that the next run's `just e2e-clean` removes; see scripts/e2e-scratch.mjs.
// A test arranges its own starting state with seedBoard() BEFORE openPage(), so nothing
// one test does is visible to another. Any page error or console.error fails the test.
import { test as base, expect } from '@playwright/test';
import { seedBoard, readBoard, dropInTheme } from './harness.mjs';

export { expect };

const VIEWPORT = { width: 1280, height: 800 };

export const test = base.extend({
  // One project + server per worker. Playwright starts a new worker on failure; with
  // retries: 0 there is exactly one per worker unless it crashes. Several workers never
  // see each other's project, so nothing a test writes is visible to another worker.
  //
  // The worker's port is chosen once and pinned, so a test that kills the server (the
  // offline overlay's trigger) can restart it on the SAME address and the open page's
  // heartbeat reaches it. `stop` is idempotent: teardown's stop after a test's own stop must
  // not wait on an exit that already happened.
  project: [async ({}, use) => {
    const h = await import('./harness.mjs');
    const dir = h.makeProject();
    const port = await h.freePort();
    let server = null;
    let running = false;
    // Projects a test swapped onto this worker's port. Owned here, removed at teardown, so a
    // swap leaves nothing behind even when the test fails.
    const others = [];
    const start = async () => { if (running) return server; server = await h.startServer(dir, port); running = true; return server; };
    const stop = async () => { if (!running) return; running = false; await server.stop(); };
    // Serve ANOTHER project folder on this worker's port: the folder-swap scenario, where a
    // page left open on one project finds a server for another the next time it probes.
    let displaced = false;
    const swap = async (other) => {
      others.push(other);
      await stop();
      server = await h.startServer(other, port);
      running = true;
      displaced = true;
      return server;
    };
    // Put the worker's own folder back after a swap, at the start of the NEXT test: the tests
    // that follow in this spec expect the server to serve `dir`, so a worker-scoped fixture
    // must not carry one test's swap into the next. Deferred rather than done at this test's
    // teardown because a test leaves its last assertion as soon as it passes, and restarting
    // then would race that assertion's own settle.
    // A test that started the worker's server under environment of its own (a config file's
    // XDG_CONFIG_HOME) must not hand that server to the next test: the binary reads its
    // environment once at start, so the next test would inherit the file. Put the worker's
    // own server back at the start of the NEXT test, for the same reason the swap is.
    let envSet = false;
    const restore = async () => {
      if (!displaced && !envSet) return;
      displaced = false;
      envSet = false;
      await stop();
      await start();
    };
    const first = await start();
    await use({
      dir, port, baseUrl: first.baseUrl, log: () => server.log(), stop, start, swap, restore,
      makeOther: () => h.makeProject(),
      restart: async () => { await stop(); return start(); },
      // Restart the worker's server on its port with these environment variables, which the
      // binary reads once at start (a config file's XDG_CONFIG_HOME, for one). The baseUrl is
      // unchanged, so openPage needs nothing. The worker's default server is restored before
      // the next test in this worker.
      restartWithEnv: async (e) => { await stop(); server = await h.startServer(dir, port, e); running = true; envSet = true; return server; },
    });
    await stop();
    for (const other of others) h.removeProject(other);
    h.removeProject(dir);
  }, { scope: 'worker' }],

  // The console errors ONE test declares it expects (a test that deliberately makes the server
  // answer 4xx/5xx to a browser fetch, which Chromium logs). Default: none — every other test
  // stays strict. `test.describe.configure` cannot carry it, so a spec sets it through the
  // `allowConsoleError` fixture: `test.use({ allowConsoleError: ['404'] })` in a describe block.
  allowConsoleError: [async ({}, use) => { await use([]); }, { option: true }],

  // A fresh context + page per test, with the console/pageerror gate attached.
  page: async ({ browser, allowConsoleError }, use) => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    const errors = [];
    const gate = (target, name) => {
      target.on('pageerror', (e) => errors.push(`${name} pageerror: ` + e.message));
      target.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} console.error: ` + m.text()); });
    };
    gate(page, 'page');
    await use(page);
    await context.close();
    // The gate: a printed error is not a test result. Any error fails THIS test — except the
    // ones this test named in advance and why.
    const unexpected = errors.filter((e) => !allowConsoleError.some((frag) => e.includes(frag)));
    expect(unexpected, 'page errors / console.error during the test').toEqual([]);
  },

  // A SECOND page in the test's own browser context: the same server, the same project, the
  // same cookies — the notes device beside the presentation device. Unused by every spec but
  // the sync one, which asks for it by name. Its errors feed the same gate as the first page's,
  // so a follower that throws fails the test as surely as a leader that does.
  otherPage: async ({ page }, use) => {
    const context = page.context();
    const other = await context.newPage();
    const errors = [];
    other.on('pageerror', (e) => errors.push('other pageerror: ' + e.message));
    other.on('console', (m) => { if (m.type() === 'error') errors.push('other console.error: ' + m.text()); });
    await use(other);
    await other.close();
    expect(errors, 'page errors / console.error on the second page').toEqual([]);
  },

  // What a spec drives the app through: the project, the URL, and the setup verbs.
  //
  // The fixture guarantees the worker's server is RUNNING when the test ends, whatever the
  // test did to it: tests in one spec share the worker's server and run in order, so a test
  // that killed it (and then failed before restarting) must not leave the next one with a
  // dead server. A test that restarts it itself costs nothing here: start is idempotent
  // through the project's `running` guard.
  pinboard: async ({ page, project }, use) => {
    // The previous test in this worker may have swapped the port onto another folder.
    await project.restore();
    try {
      await use({
      root: project.dir,
      baseUrl: project.baseUrl,
      // Write the starting board. Call BEFORE openPage(). Returns the board written. The
      // directory is recreated if a worker-scoped teardown landed between two of this
      // worker's tests (seen once in 351); the flag it returns makes openPage restart the
      // server, whose working directory the old one was. Stays synchronous: 206 callers do
      // not await it, and the restart belongs to the one verb that is always awaited.
      seedBoard: (tabs, board) => {
        const full = seedBoard(project.dir, tabs, board);
        if (full.revived) project.revived = true;
        return full;
      },
      // The board.json the app last saved.
      savedBoard: () => readBoard(project.dir),
      // The board.json of a folder the server was pointed at (a swap target).
      savedBoardIn: (dir) => readBoard(dir),
      // Seed a swap target's board before the server is pointed at it.
      seedBoardIn: (dir, tabs, board = {}) => seedBoard(dir, tabs, board),
      // Write a theme into the live project's themes/ (listed on the next load): a folder
      // when a palette is given, a loose file otherwise.
      dropInTheme: (id, css, palette = null) => dropInTheme(project.dir, id, css, palette),
      // Navigate and wait until the app has booted (the test hook exists and the rail is up).
      // `query` is an optional URL query string (e.g. '?debugHandles') for a boot-time flag.
      openPage: async ({ query = '' } = {}) => {
        // A recreated project directory means the running server's cwd is a dir that no
        // longer exists: restart it on the same port so /save lands in the new one.
        if (project.revived) { project.revived = false; await project.restart(); }
        await page.goto(project.baseUrl + query, { waitUntil: 'load' });
        await page.waitForFunction(() => document.getElementById('app')?.__pinboard && document.querySelectorAll('#rail .tab').length > 0, null, { timeout: 10000 });
      },
      // Read state from the app through its one sanctioned back-door.
      evaluate: (fn, arg) => page.evaluate(fn, arg),
      // Kill the worker's server mid-test (the offline overlay's trigger). Resolves once the
      // process has exited, so the port is free.
      stopServer: () => project.stop(),
      // Restart it on the SAME port, so the open page's heartbeat reaches it.
      restartServer: () => project.restart(),
      // Restart the worker's server on the same port with these environment variables, which
      // the binary reads once at start — XDG_CONFIG_HOME for the config file. Call BEFORE
      // openPage; the baseUrl is unchanged.
      restartServerWithEnv: (env) => project.restartWithEnv(env),
      // A second, empty project folder the test can have the worker's port serve instead —
      // the folder swap. Removed at teardown; `serveFolder` below points the server at it.
      makeOtherProject: () => project.makeOther(),
      // Stop this folder's server and serve `dir` on the same port. Every page left open on
      // the old folder now talks to a server for another project.
      serveFolder: (dir) => project.swap(dir),
      });
    } finally {
      await project.start();
    }
  },
});

// ---------- interaction verbs (shared setup; assertions stay in the spec) ----------

// Press a key on the document body (not inside any text field).
export async function press(page, key) {
  await page.keyboard.press(key);
}

// Select an item by clicking its shield. Asserts the selection landed.
export async function selectItem(page, id) {
  await page.locator('.item[data-id="' + id + '"] .item-shield').click({ force: true });
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/selected/);
}

// Interact an item persistently by double-clicking its shield. Asserts the amber outline
// landed: an interacted item is the one a type-scoped key (a video's Home) acts on.
export async function interactItem(page, id) {
  await page.locator('.item[data-id="' + id + '"]').dblclick({ force: true });
  await expect(page.locator('.item[data-id="' + id + '"]')).toHaveClass(/interact/);
}

// Hold Alt over an item (the interact modifier) without clicking.
export async function holdAltOver(page, id) {
  await page.keyboard.down('Alt');
  await page.locator('.item[data-id="' + id + '"]').hover({ force: true });
}
export async function releaseAlt(page) {
  await page.keyboard.up('Alt');
}

const TOOL_BY_KEY = { v: 'select', p: 'freehand', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', e: 'eraser' };

// Skip a test in the Firefox project ONLY, for a behaviour that is broken on that engine and
// is not being fixed: the test keeps guarding Chromium, and the Firefox tier stays green so
// no agent reads a known engine gap as a regression. The reason is printed with the skip.
// Every Firefox-only skip must name what is broken there; a skip with no reason is a cover-up.
export async function firefoxBroken(testInfo, reason) {
  testInfo.skip(testInfo.project.name === 'firefox', `broken on Firefox: ${reason}`);
}

// Choose a drawing tool by its key (v p l a r o e). Asserts the button is active.
export async function setTool(page, key) {
  await press(page, key);
  await expect(page.locator('.tool-btn.active')).toHaveAttribute('data-tool', TOOL_BY_KEY[key]);
}

// Drop files at a screen point. `files` is [{ name, mimeType, buffer }].
export async function dropFiles(page, files, at = { x: 640, y: 400 }) {
  const specs = files.map((f) => ({ name: f.name, mimeType: f.mimeType, b64: f.buffer.toString('base64') }));
  const data = await page.evaluateHandle(async (list) => {
    const dt = new DataTransfer();
    for (const s of list) {
      const bytes = Uint8Array.from(atob(s.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bytes], s.name, { type: s.mimeType }));
    }
    return dt;
  }, specs);
  await page.dispatchEvent('#app', 'drop', { dataTransfer: data, clientX: at.x, clientY: at.y });
}

// Paste a clipboard. `text` and `html` are strings; `files` is [{ name, mimeType, buffer }].
// Builds a DataTransfer carrying exactly those forms and dispatches a cancelable `paste` on
// `target` (a selector; the document body by default, so no text field has focus).
export async function pasteClipboard(page, { text, html, files = [], target } = {}) {
  const specs = files.map((f) => ({ name: f.name, mimeType: f.mimeType, b64: f.buffer.toString('base64') }));
  const where = target ? `document.querySelector(${JSON.stringify(target)})` : 'document.body';
  await page.evaluate(([t, h, list, w]) => {
    const dt = new DataTransfer();
    if (t) dt.setData('text/plain', t);
    if (h) dt.setData('text/html', h);
    for (const s of list) {
      const bytes = Uint8Array.from(atob(s.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bytes], s.name, { type: s.mimeType }));
    }
    const el = eval(w);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, [text || '', html || '', specs, where]);
}

// Wait for the debounced save (1 s) to have written a board.json that differs from
// `before` — the JSON string read before the action under test. Polls the file, so it
// waits on the condition and never on a clock, however loaded the machine is.
//
//   const before = JSON.stringify(pinboard.savedBoard());
//   …the action…
//   await waitForSavedBoard(pinboard, before);
//   const saved = pinboard.savedBoard();
//
// Use this only when ONE save follows the snapshot. If the test triggers several changes
// with a slow step between them (an async mount, a mode flip), an intermediate save can
// land first and the poll resolves on it. Then poll on the fact itself instead:
//   await expect.poll(() => pinboard.savedBoard()?.mode === 'light', { timeout: 8000 }).toBe(true);
export async function waitForSavedBoard(pinboard, before) {
  await expect.poll(() => JSON.stringify(pinboard.savedBoard()), { timeout: 8000 }).not.toBe(before);
}
