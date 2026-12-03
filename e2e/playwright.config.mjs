// The e2e runner's config. No retries (a flaky test is a bug in the test or the app - never
// papered over), no screenshots/traces/video (nothing reads them: the DOM facts ARE the gate).
// Shuffled by default: `just e2e`.
import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

// The system Chromium when present (no download needed); else Playwright's own.
const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';

// The interact behaviour (Alt-hold, press, wheel) must hold in Firefox too: it is the one
// other engine with its own Alt semantics (Alt+wheel is a history gesture there; a press
// over an interacted iframe never reaches the parent document; a frame taking focus fires
// the window's blur before activeElement moves). The Firefox project runs only the specs
// that exercise it and is OPT-IN: `just e2e-firefox` or `just e2e-one <spec> <grep> FF=1`.
// It is not in `just test` (every default run passes `--project=chromium`) because three
// unrelated specs fail deterministically on Firefox (the audio waveform, a corner-grip
// double-click, a pasted link's chip) — see AGENTS.md.
// Alt+wheel scrolls content only with mousewheel.with_alt.action=1, set here for the
// throwaway profile the way a presenter sets it in about:config.
const INTERACT_SPECS = /.*(board|note|audio|pdf|text|video)\.spec\.mjs$/;

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  // Several workers are safe by construction: the fixture gives each worker its own scratch
  // project, server, board.json and media/, and every test seeds its own board before the
  // page opens. Nothing is shared, so nothing can be observed across workers. Tests within
  // one spec file still run in order (fullyParallel: false); files run in parallel.
  workers: 4,
  fullyParallel: false,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: 'list',
  use: {
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    headless: true,
    launchOptions: existsSync(CHROME) ? { executablePath: CHROME } : {},
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', testMatch: INTERACT_SPECS, use: { browserName: 'firefox', launchOptions: { firefoxUserPrefs: { 'mousewheel.with_alt.action': 1 } } } },
  ],
});
