// `npm test`: every tier runs, and the overall result is the union of failures. No `&&`
// short-circuit between tiers — a failing unit tier must not hide a failing e2e tier.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;

if (!existsSync(new URL('../build/index.html', import.meta.url))) {
  console.error('npm test: build/index.html is missing — run `npm run build` first (the e2e tier serves the built bundle).');
  process.exit(1);
}

const TIERS = [
  ['unit', 'node --test --test-randomize "src/**/*.test.mjs"'],
  ['e2e', 'npx playwright test --config e2e/playwright.config.mjs --shuffle'],
  ['keybinds', 'node scripts/check_keybinds.mjs'],
  ['server', 'python3 -m unittest discover -s test -p "test_*.py"'],
];

const results = [];
for (const [name, cmd] of TIERS) {
  console.log(`\n========== test:${name} ==========\n`);
  const r = spawnSync(cmd, { shell: true, stdio: 'inherit', cwd: root });
  results.push([name, r.status ?? 1]);
}

console.log('\n========== summary ==========');
let failed = 0;
for (const [name, status] of results) {
  console.log(`  ${status === 0 ? 'PASS' : 'FAIL'}  test:${name}`);
  if (status !== 0) failed += 1;
}
console.log(`\n${TIERS.length - failed}/${TIERS.length} tiers passed`);
process.exit(failed ? 1 : 0);
