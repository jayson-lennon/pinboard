// The e2e runner's config. One worker (one server per run), no retries (a flaky test is a
// bug in the test or the app — never papered over), no screenshots/traces/video (nothing
// reads them: the DOM facts ARE the gate). Shuffled by default: `npm run test:e2e`.
import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

// The system Chromium when present (no download needed); else Playwright's own.
const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  // One worker: the server is per worker and tests must not depend on sharing one.
  workers: 1,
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
});
