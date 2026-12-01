// `just test-failures`: print the failing tests from the LAST `just test` run, read from
// .test-output.log. Re-runs nothing. If the log is missing, say so and exit 2.
import { existsSync, readFileSync } from 'node:fs';

const LOG = new URL('../.test-output.log', import.meta.url).pathname;
if (!existsSync(LOG)) {
  console.error('test-failures: no .test-output.log — run `just test` first.');
  process.exit(2);
}
const text = readFileSync(LOG, 'utf8');
const section = (name) => {
  const start = text.indexOf(`========== test:${name} ==========`) + 1;
  if (start === 0) return '';
  const rest = text.slice(start);
  const next = rest.search(/\n========== test:/);
  return next === -1 ? rest : rest.slice(0, next);
};
const RULES = [
  ['unit', /^\s*✖ (.+?) \(\d+(?:\.\d+)?ms\)$/gm],
  ['e2e', /^\s*✘\s+\d+\s+\S+\s+›\s+(.+?) \(\d+(?:\.\d+)?m?s\)$/gm],
  ['python', /^FAIL: (.+?) \((.+)\)$/gm],
];
let any = false;
for (const [name, re] of RULES) {
  // node --test prints each failure twice (inline and in its recap): names are de-duplicated.
  for (const n of new Set([...section(name).matchAll(re)].map((m) => (name === 'python' ? `${m[1]} (${m[2]})` : m[1])))) {
    any = true;
    console.log(`${name}: ${n}`);
  }
}
if (!any) console.log('no failures recorded in .test-output.log');
