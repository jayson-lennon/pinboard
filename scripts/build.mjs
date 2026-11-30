// esbuild bundler for pinboard.
// Produces build/index.html, build/bundle.js, build/styles.css, build/pdfjs/ (the pdf.js viewer),
// and build/themes/ (one CSS file per theme). There is deliberately no theme manifest: the
// server lists build/themes/ and the app parses each file's header at startup.
import { build } from 'esbuild';
import { cpSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingThemeVars, parseThemeHeader, themeIdFromFile } from '../src/theme-header.js';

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
// A theme is a CSS file in themes/ whose leading comment declares name/mode/tm (parsed by
// src/theme-header.js — the SAME parser the app uses at runtime, so a theme that passes this
// check is guaranteed to load). The build only VALIDATES and COPIES: it writes no manifest,
// because the server lists build/themes/ live and the app reads the headers itself. Adding a
// theme is "drop a CSS file in themes/ and rebuild" for development, or just "drop it in
// build/themes/" for an end user — no code change either way.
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
cpSync(themesDir, join(out, 'themes'), { recursive: true });

console.log(`pinboard: build/ written (${themes.length} theme${themes.length === 1 ? '' : 's'}: ${themes.map((t) => t.id).join(', ')})`);
