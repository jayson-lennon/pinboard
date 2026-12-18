// Write themes/range-palette.json into every place the range palette is declared.
//
// Usage: node scripts/apply-range-palette.mjs [--check]
//   (no flag)  rewrite every copy from the JSON
//   --check    exit 1 naming every copy that disagrees with the JSON, writing nothing
//
// The palette has to be DECLARED in several places — each shipped theme.css (the build refuses
// a theme that omits --range-1..6), core/base.css's :root (the pre-theme and omitted-variable
// fallback, which the unit tests pin to sonokai value for value), and the audio view's fallback
// list — but it is EDITED in exactly one: the JSON, which holds a dark and a light table (a
// colour legible on a dark panel is too bright on a light one). Each theme takes its mode's
// table, read from the `mode=` in its own header. board.css's two literal fallbacks follow the
// dark table's first colour.
// Part of `just range-palette`; `--check` is what the unit test runs.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseThemeHeader } from '../src/core/theme-header.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const palette = JSON.parse(readFileSync(join(root, 'themes/range-palette.json'), 'utf8'));
const HEX = /^#[0-9a-f]{6}$/i;
for (const mode of ['dark', 'light']) {
  const table = palette[mode];
  if (!Array.isArray(table) || table.length !== 6 || !table.every((h) => HEX.test(h))) {
    console.error(`themes/range-palette.json: "${mode}" must be six #rrggbb hexes`);
    process.exit(1);
  }
}

const themesDir = join(root, 'themes');
const themeFiles = readdirSync(themesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(themesDir, d.name, 'theme.css')))
  .map((d) => join('themes', d.name, 'theme.css'));
const mismatches = [];

// Rewrite `rel` by handing each --range-N declaration's hex through `pick(i)`.
const rewriteVars = (rel, pick) => {
  const path = join(root, rel);
  const before = readFileSync(path, 'utf8');
  let after = before;
  for (let i = 0; i < 6; i++) {
    const re = new RegExp(`(--range-${i + 1}:\\s*)(#[0-9a-fA-F]{6})(\\s*;)`);
    if (!re.test(after)) throw new Error(`${rel}: --range-${i + 1} not found`);
    after = after.replace(re, (m, pre, _hex, post) => `${pre}${pick(i).toLowerCase()}${post}`);
  }
  if (after !== before) {
    if (check) mismatches.push(rel);
    else { writeFileSync(path, after); console.log(`range palette: wrote ${rel}`); }
  }
};

for (const rel of themeFiles) {
  const mode = parseThemeHeader(readFileSync(join(root, rel), 'utf8'))?.mode;
  if (mode !== 'dark' && mode !== 'light') throw new Error(`${rel}: no mode= in its header`);
  rewriteVars(rel, (i) => palette[mode][i]);
}
// The :root fallback is sonokai's values (a dark theme), value for value.
rewriteVars('src/core/base.css', (i) => palette.dark[i]);

// The audio fallback list: the dark table, in order.
{
  const rel = 'src/items/audio/index.js';
  const path = join(root, rel);
  const before = readFileSync(path, 'utf8');
  const re = /export const RANGE_FALLBACK = \[[^\]]*\];/;
  if (!re.test(before)) throw new Error(`${rel}: RANGE_FALLBACK not found`);
  const after = before.replace(re, `export const RANGE_FALLBACK = [${palette.dark.map((h) => `'${h.toLowerCase()}'`).join(', ')}];`);
  if (after !== before) {
    if (check) mismatches.push(rel);
    else { writeFileSync(path, after); console.log(`range palette: wrote ${rel}`); }
  }
}
// board.css's two literal fallbacks: the dark table's first colour.
{
  const rel = 'src/board/board.css';
  const path = join(root, rel);
  const before = readFileSync(path, 'utf8');
  const after = before.replace(/var\(--range(?:-solid)?,\s*#[0-9a-fA-F]{6}\)/g, (m) => m.replace(/#[0-9a-fA-F]{6}\)$/, `${palette.dark[0].toLowerCase()})`));
  if (after !== before) {
    if (check) mismatches.push(rel);
    else { writeFileSync(path, after); console.log(`range palette: wrote ${rel}`); }
  }
}

if (check && mismatches.length) {
  console.error(`range palette: out of date with themes/range-palette.json — run \`just range-palette\`: ${[...new Set(mismatches)].join(', ')}`);
  process.exit(1);
}
if (check) console.log('range palette: every copy agrees with themes/range-palette.json');
