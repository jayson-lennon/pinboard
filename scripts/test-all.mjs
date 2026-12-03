// `npm test` / `just test`: every tier runs, and the overall result is the union of failures.
// No `&&` short-circuit between tiers — a failing unit tier must not hide a failing e2e tier.
//
// The run is captured ONCE to .test-output.log and summarised from that capture: the counts
// and the failing test names are read out of the log, never gathered by re-running anything.
// `just test-failures` re-reads the same log.
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const LOG = new URL('../.test-output.log', import.meta.url).pathname;

if (!existsSync(new URL('../build/index.html', import.meta.url))) {
  console.error('test: target/debug/pinboard is missing — run `just build` first (the e2e tier serves the binary).');
  process.exit(1);
}

// The e2e tier runs inside scripts/e2e-hermetic.sh (a loopback-only network namespace) for
// the same reason `just e2e` does: the capture browser phones home otherwise. It is preceded
// by the scratch sweep (`just e2e-clean`'s command) OUTSIDE the namespace — it reads /tmp and
// signals processes on the host, which the namespace has no business hiding. The Rust tier
// runs `cargo test` on the tree `just build` already built; cargo's fingerprinting makes the
// second build a no-op, so no bundle is rebuilt here.
const TIERS = [
  ['unit', 'node --test --test-randomize "src/**/*.test.mjs" "scripts/**/*.test.mjs"'],
  ['e2e', 'node scripts/e2e-scratch.mjs --clean && scripts/e2e-hermetic.sh node_modules/.bin/playwright test --config e2e/playwright.config.mjs --project=chromium --shuffle --reporter=list'],
  ['rust', 'cargo test --workspace --no-fail-fast'],
];

// Run one command with its stdout+stderr teed into `log`, echoed live. Resolves its exit code.
function run(cmd, log) {
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    const tee = (chunk) => { process.stdout.write(chunk); log.write(chunk); };
    child.stdout.on('data', tee);
    child.stderr.on('data', tee);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

const log = createWriteStream(LOG, { flags: 'w' });
const results = [];
for (const [name, cmd] of TIERS) {
  const header = `\n========== test:${name} ==========\n\n`;
  process.stdout.write(header); log.write(header);
  results.push([name, await run(cmd, log)]);
}
await new Promise((resolve) => log.end(resolve));

// ---- summary, read from the capture ----
const text = readFileSync(LOG, 'utf8');
const section = (name) => {
  const start = text.indexOf(`========== test:${name} ==========`) + 1;
  const rest = text.slice(start);
  const next = rest.search(/\n========== test:/);
  return next === -1 ? rest : rest.slice(0, next);
};
const failingNames = {
  unit: (s) => [...s.matchAll(/^\s*✖ (.+?) \(\d+(?:\.\d+)?ms\)$/gm)].map((m) => m[1]),
  e2e: (s) => [...s.matchAll(/^\s*✘\s+\d+\s+\S+\s+›\s+(.+?) \(\d+(?:\.\d+)?m?s\)$/gm)].map((m) => m[1]),
  rust: (s) => [...s.matchAll(/^\s{4}(\S+::\S+)$/gm)].map((m) => m[1]),
};
const counts = {
  unit: (s) => { const p = s.match(/^ℹ pass (\d+)$/m), f = s.match(/^ℹ fail (\d+)$/m); return p && f ? `${p[1]} passed, ${f[1]} failed` : null; },
  e2e: (s) => { const p = s.match(/^\s*(\d+) passed/m), f = s.match(/^\s*(\d+) failed/m); return p || f ? `${p ? p[1] : 0} passed, ${f ? f[1] : 0} failed` : null; },
  rust: (s) => { let ok = 0, fail = 0; for (const m of s.matchAll(/^test result: \w+\. (\d+) passed; (\d+) failed/gm)) { ok += Number(m[1]); fail += Number(m[2]); } return ok || fail ? `${ok} passed, ${fail} failed` : null; },
};

console.log('\n========== summary ==========');
let failedTiers = 0;
const failures = [];
for (const [name, status] of results) {
  const s = section(name);
  const count = counts[name]?.(s);
  console.log(`  ${status === 0 ? 'PASS' : 'FAIL'}  test:${name}${count ? `  (${count})` : ''}`);
  if (status !== 0) {
    failedTiers += 1;
    for (const n of new Set(failingNames[name]?.(s) ?? [])) failures.push(`${name}: ${n}`);
  }
}
console.log(`\n${TIERS.length - failedTiers}/${TIERS.length} tiers passed`);
if (failures.length) {
  console.log('\nfailing tests:');
  for (const f of failures) console.log(`  ${f}`);
}
console.log(`\n(full output: .test-output.log — \`just test-failures\` lists the failures without re-running)`);
process.exit(failedTiers ? 1 : 0);
