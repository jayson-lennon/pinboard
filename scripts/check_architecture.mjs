// Architecture check: the slice rules, enforced statically.
//
// Usage: node scripts/check_architecture.mjs
// Part of `lint`. Static — never runs code, never needs a browser or a build.
//
// The slices (contract §2.4): app, core, shell, board, draw, connections, laser, notes, import, themes, items, sync.
//   - core  : shared vocabulary. Imports NOTHING from a slice. No activate.
//   - app   : composition. The ONLY slice allowed to import every other slice's activate.
//   - laser : the trailing pointer. A view-only overlay; reads the store only to rescan frames.
//   - items : contracts. A type directory (items/<type>/) may import the files at items/ root
//             that are shared vocabulary (SHARED_ITEMS below — common, docframe, lang,
//             playrange, ranges, volume, the text-format toolbar, its constants), and its own files —
//             nothing else under items/. core may import items/index.js (and through
//             it the pure type contracts) for the type list: that is the ONE sanctioned
//             core→items edge, because the contracts are data, not a slice implementation.
//   - every other slice: imports core/, its own files, and npm packages only.
//   - a slice never imports another slice's implementation (rule 5).
//   - every slice except core has index.js exporting activate (rule 2).
//   - activate is called only from app/bootstrap.js (rule 3).
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const SLICES = ['app', 'core', 'shell', 'board', 'draw', 'connections', 'laser', 'notes', 'import', 'themes', 'items', 'sync'];
const SHARED_ITEMS = ['common.js', 'docframe.js', 'lang.js', 'index.js', 'playrange.js', 'ranges.js', 'text-fonts.js', 'text-format.js', 'volume.js'];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

// Which slice does a path under src/ belong to?
function sliceOf(abs) {
  const rel = relative(src, abs).split(sep);
  return rel[0];
}
// For a file under items/<type>/..., the type directory name (or null when not in one).
function itemTypeOf(abs) {
  const rel = relative(src, abs).split(sep);
  if (rel[0] !== 'items') return null;
  return rel.length > 2 ? rel[1] : null;
}

const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s[^;]*?\sfrom\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]|await\s+import\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function importsOf(src) {
  const out = [];
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[1] || m[2] || m[3] || m[4];
    if (spec) out.push(spec);
  }
  return out;
}

export function checkArchitecture() {
  const errs = [];
  const files = walk(src);
  const isTest = (f) => /\.test\.mjs$/.test(f);

  // ---- rule 1: no directory under src/ that is not a slice ----
  for (const name of readdirSync(src)) {
    if (statSync(join(src, name)).isDirectory() && !SLICES.includes(name)) errs.push(`src/${name}/: not a slice (${SLICES.join(', ')})`);
    if (statSync(join(src, name)).isFile() && name !== 'index.html') errs.push(`src/${name}: a file at the src/ root — every module belongs to a slice`);
  }

  for (const file of files) {
    const rel = relative(root, file);
    const from = sliceOf(file);
    if (!SLICES.includes(from)) continue; // already reported above
    const fromType = itemTypeOf(file);
    const code = readFileSync(file, 'utf8');

    for (const spec of importsOf(code)) {
      if (!spec.startsWith('.')) continue; // npm packages are legal everywhere
      const target = resolve(dirname(file), spec);
      // An import that leaves src/ (a repo asset such as themes/sonokai-default.json) is
      // not a slice edge.
      if (!target.startsWith(src + sep)) continue;
      const to = sliceOf(target);
      const toType = itemTypeOf(target);
      const toBase = relative(src, target).split(sep).slice(1).join('/');

      // ---- core imports nothing from a slice (except the items contracts) ----
      if (from === 'core' && to !== 'core') {
        const ok = to === 'items' && (toBase === 'index.js' || /^[\w-]+\/index\.js$/.test(toBase));
        if (!ok) errs.push(`${rel}: core imports a slice (${to}) — core is below every slice`);
        continue;
      }
      // ---- app is composition: may import any slice ----
      if (from === 'app') continue;
      // ---- same slice: fine, with the items/ sub-rule ----
      if (from === to) {
        if (from === 'items' && fromType && fromType !== toType) {
          // a type directory reaching into another type's directory, or into a non-shared items/ file
          if (toType === null && !SHARED_ITEMS.includes(toBase)) errs.push(`${rel}: reaches into items/${toBase}, which is not shared vocabulary (${SHARED_ITEMS.join(', ')})`);
          if (toType && toType !== fromType) errs.push(`${rel}: item type "${fromType}" imports item type "${toType}" — a type never imports another type`);
        }
        continue;
      }
      // ---- any other slice → core: fine ----
      if (to === 'core') continue;
      // ---- slice → items: only the registry (index.js) is public ----
      if (to === 'items' && from !== 'items') {
        if (toBase !== 'index.js') errs.push(`${rel}: imports items/${toBase} — only items/index.js (the registry) is public to other slices`);
        continue;
      }
      // ---- everything else is a cross-slice edge ----
      errs.push(`${rel}: slice "${from}" imports slice "${to}" (${spec}) — the only cross-slice edge is host`);
    }
  }

  // ---- rule 2: every slice except core has index.js exporting activate ----
  for (const s of SLICES) {
    if (s === 'core') {
      const idx = join(src, 'core', 'index.js');
      if (existsSync(idx) && /export\s+(async\s+)?function\s+activate\b|export\s*\{[^}]*\bactivate\b/.test(readFileSync(idx, 'utf8'))) errs.push('src/core/index.js: core must not export activate');
      continue;
    }
    if (s === 'items') continue; // items is a registry of contracts, not an activatable slice
    if (s === 'app') continue;   // app is the composition root: main.js + bootstrap.js CALL activate; it has none
    const idx = join(src, s, 'index.js');
    if (!existsSync(idx)) { errs.push(`src/${s}/index.js: missing — every slice has an index.js`); continue; }
    if (!/export\s+(async\s+)?function\s+activate\b|export\s+const\s+activate\b|export\s*\{[^}]*\bactivate\b/.test(readFileSync(idx, 'utf8'))) errs.push(`src/${s}/index.js: does not export activate(host)`);
  }

  // ---- rule 3: activate is called only from app/bootstrap.js ----
  const bootstrap = join(src, 'app', 'bootstrap.js');
  for (const file of files) {
    if (isTest(file)) continue;
    const rel = relative(root, file);
    if (resolve(file) === resolve(bootstrap)) continue;
    const code = readFileSync(file, 'utf8');
    // A CALL is a line that contains `activate(` and is neither the definition nor a comment.
    // (A definition reads `export function activate(`; a comment line starts with //.)
    for (const [i, line] of code.split('\n').entries()) {
      if (!/\bactivate\s*\(/.test(line)) continue;
      if (/function\s+activate\b|const\s+activate\b/.test(line)) continue;
      if (/^\s*\/\//.test(line)) continue;
      errs.push(`${rel}:${i + 1}: calls activate() — only src/app/bootstrap.js may`);
      break;
    }
  }

  return errs;
}

if (process.argv[1] && join(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errs = checkArchitecture();
  if (errs.length) { console.error(`check_architecture: ${errs.length} problem(s):`); for (const e of errs) console.error('  ' + e); process.exit(1); }
  console.log('check_architecture: every slice stands alone; the only cross-slice edge is host');
}
