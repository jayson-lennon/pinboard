// esbuild bundler for pinboard.
// Produces build/index.html, build/bundle.js, build/styles.css, build/pdfjs/ (the pdf.js viewer),
// and build/themes/ (one CSS file per theme + themes/index.json, the manifest the app reads).
import { build } from 'esbuild';
import { cpSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingThemeVars, parseThemeHeader, themeIdFromFile } from './theme-header.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
// Wipe first: a stale build/pdfjs would silently outlive a vendor update.
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, 'src/main.js')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  outfile: join(out, 'bundle.js'),
  sourcemap: false,
  minify: false,
  logLevel: 'info',
  loader: { '.css': 'css', '.json': 'json' },
  external: [],
});

// The pdf.js viewer (vendor/pdfjs, the official mozilla/pdf.js GENERIC release) is served
// from build/pdfjs/ so PDF items can embed it as-is: viewer.html + viewer.mjs + the worker
// and the cmaps / standard_fonts / wasm / iccs it resolves relative to itself. Copied as
// real files (a symlink would resolve outside the project and server.py refuses it).
cpSync(join(root, 'vendor/pdfjs'), join(out, 'pdfjs'), { recursive: true });
// A fresh build/ must not keep a stale viewer; the caller wipes build/ first (see below).

copyFileSync(join(root, 'src/index.html'), join(out, 'index.html'));
copyFileSync(join(root, 'src/styles.css'), join(out, 'styles.css'));

// ---------- themes ----------
// A theme is a CSS file in themes/ whose leading comment declares name/mode/tm. The manifest
// is the one generated artefact: the app reads themes/index.json at startup, so adding a
// theme is "drop a CSS file in themes/ and rebuild" — no code change.
const themesDir = join(root, 'themes');
const themeFiles = readdirSync(themesDir).filter((f) => f.endsWith('.css')).sort();
const themes = [];
for (const file of themeFiles) {
  const css = readFileSync(join(themesDir, file), 'utf8');
  const meta = parseThemeHeader(css);
  if (!meta) throw new Error(`themes/${file}: missing or malformed header — expected a leading "/* theme name=… mode=light|dark tm=… */"`);
  const missing = missingThemeVars(css);
  if (missing.length) throw new Error(`themes/${file}: does not define ${missing.join(', ')} (every theme must define the complete set)`);
  themes.push({ id: themeIdFromFile(file), file, ...meta });
}
writeFileSync(join(themesDir, 'index.json'), `${JSON.stringify({ themes }, null, 2)}\n`);
// Copied after the manifest is written so build/themes/index.json is the fresh one.
cpSync(themesDir, join(out, 'themes'), { recursive: true });

console.log(`pinboard: build/ written (${themes.length} theme${themes.length === 1 ? '' : 's'}: ${themes.map((t) => t.id).join(', ')})`);
