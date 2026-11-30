// Cross-reference README's keybind table against the assembled bindings (src/app/bindings.js).
// Fails if either has a key the other lacks, or a description mismatch.
//
// Usage: node scripts/check_keybinds.mjs [--print-table]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BINDINGS } from '../src/app/bindings.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readmePath = join(root, 'README.md');

// Pretty-print a key name for humans: ctrl+shift+z → Ctrl+Shift+Z, arrowleft → ←
export function prettyKey(k) {
  const arrows = { arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', pageup: 'Page Up', pagedown: 'Page Down' };
  return k.split('+').map((p) => {
    if (arrows[p]) return arrows[p];
    if (p.length === 1) return p.toUpperCase();
    return p.charAt(0).toUpperCase() + p.slice(1);
  }).join('+');
}

export function tableRows(bindings = BINDINGS) {
  const rows = [];
  for (const b of bindings) {
    const keys = b.keys.map(prettyKey).join(' / ');
    rows.push(`| \`${keys}\` | ${b.desc} |`);
  }
  return rows;
}

// Parse README: take every table row between the "## Keyboard shortcuts" heading and the next heading.
export function parseReadme(md) {
  const start = md.indexOf('## Keyboard shortcuts');
  if (start < 0) return { keys: new Map(), found: false };
  const rest = md.slice(start);
  const end = rest.indexOf('\n## ', 1);
  const section = end < 0 ? rest : rest.slice(0, end);
  const keys = new Map();
  for (const line of section.split('\n')) {
    const m = line.match(/^\|\s*`([^`]+)`\s*\|\s*(.+?)\s*\|\s*$/);
    if (!m) continue;
    for (const raw of m[1].split('/')) {
      keys.set(raw.trim(), m[2].trim());
    }
  }
  return { keys, found: true };
}

// Normalise a README key back to binding notation: Ctrl+Shift+Z → ctrl+shift+z, ← → arrowleft
export function normaliseKey(pretty) {
  const arrows = { '←': 'arrowleft', '→': 'arrowright', '↑': 'arrowup', '↓': 'arrowdown', 'Page Up': 'pageup', 'Page Down': 'pagedown' };
  return pretty.split('+').map((p) => {
    const t = p.trim();
    if (arrows[t]) return arrows[t];
    return t.toLowerCase();
  }).join('+');
}

export function crossCheck(bindings, readme) {
  const code = new Map();
  for (const b of bindings) for (const k of b.keys) code.set(k, b.desc);
  const doc = new Map();
  for (const [pretty, desc] of readme.keys) doc.set(normaliseKey(pretty), desc);
  const missingInReadme = [...code.keys()].filter((k) => !doc.has(k));
  const missingInCode = [...doc.keys()].filter((k) => !code.has(k));
  const descMismatch = [...code.keys()].filter((k) => doc.has(k) && doc.get(k) !== code.get(k));
  return { missingInReadme, missingInCode, descMismatch };
}

if (process.argv[1] && join(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--print-table')) {
    console.log('| Key | Action |');
    console.log('|---|---|');
    for (const r of tableRows()) console.log(r);
    process.exit(0);
  }
  const readme = parseReadme(readFileSync(readmePath, 'utf8'));
  if (!readme.found) { console.error('check_keybinds: README has no "## Keyboard shortcuts" section'); process.exit(1); }
  const code = new Map();
  for (const b of BINDINGS) for (const k of b.keys) code.set(k, b.desc);
  const doc = new Map();
  for (const [pretty, desc] of readme.keys) doc.set(normaliseKey(pretty), desc);
  const { missingInReadme, missingInCode, descMismatch } = crossCheck(BINDINGS, readme);
  let bad = false;
  if (missingInReadme.length) { bad = true; console.error(`check_keybinds: bound in code but not in README: ${missingInReadme.join(', ')}`); }
  if (missingInCode.length) { bad = true; console.error(`check_keybinds: in README but not bound in code: ${missingInCode.join(', ')}`); }
  if (descMismatch.length) { bad = true; for (const k of descMismatch) console.error(`check_keybinds: description differs for ${k}:\n  code:   ${code.get(k)}\n  README: ${doc.get(k)}`); }
  if (bad) process.exit(1);
  console.log(`check_keybinds: README and bindings.js agree on ${code.size} keys`);
}
