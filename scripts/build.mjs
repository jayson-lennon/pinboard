// esbuild bundler for pinboard.
// Produces build/index.html, build/bundle.js, build/styles.css, build/pdfjs/ (the pdf.js viewer),
// and build/themes/ (one folder per theme). There is deliberately no theme manifest: the
// server lists build/themes/ and the app parses each theme's header at startup.
import { build } from 'esbuild';
import { cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingThemeVars, parseThemeHeader } from '../src/core/theme-header.js';
import { concatStyles } from './styles.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
// Wipe first: a stale build/pdfjs would silently outlive a vendor update.
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, 'src/app/main.js')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  outdir: out,
  entryNames: 'bundle',
  sourcemap: false,
  minify: false,
  logLevel: 'info',
  loader: { '.css': 'css', '.json': 'json' },
  external: [],
});

// The pdf.js viewer (vendor/pdfjs, the Zotero fork of pdf.js's GENERIC build — see
// vendor/pdfjs/VERSION) is served from build/pdfjs/ so PDF items can embed it as-is:
// viewer.html + viewer.mjs + the worker and the cmaps / standard_fonts / wasm / iccs it
// resolves relative to itself. The fork is what gives PDF items dark mode: its renderer
// recolours page content from a window.theme pinboard sets (src/items/pdf/viewer.js).
// Copied as real files (a symlink would resolve outside the project and the server refuses it).
cpSync(join(root, 'vendor/pdfjs'), join(out, 'pdfjs'), { recursive: true });
// A fresh build/ must not keep a stale viewer; the caller wipes build/ first (see below).

copyFileSync(join(root, 'src/index.html'), join(out, 'index.html'));
// The laser slice's cursor rule for iframe items: linked (not inlined) from each frame's
// document, because the pdf.js viewer's CSP forbids inline <style> but permits a same-origin
// stylesheet file. Served at the root so the <link> is origin-relative from any frame.
copyFileSync(join(root, 'src/laser/frame-cursor.css'), join(out, 'laser-cursor.css'));
// Styles: one stylesheet per slice, concatenated in boot order (throws on a cross-slice rule).
writeFileSync(join(out, 'styles.css'), concatStyles(root));

// ---------- themes ----------
// A theme is a FOLDER in themes/: theme.css (whose leading comment declares name/mode — parsed
// by src/core/theme-header.js, the SAME parser the app uses at runtime, so a theme that passes
// this check is guaranteed to load) and, beside it, palette.json: the TextMate palette its code
// and markdown are coloured with. The build only VALIDATES and COPIES: it writes no manifest,
// because the server lists build/themes/ live and the app reads the headers itself. Adding a
// theme is "drop a folder in themes/ and rebuild" for development, or just "drop it in
// build/themes/" for an end user — no code change either way.
const themesDir = join(root, 'themes');
const themes = [];
for (const name of readdirSync(themesDir).sort()) {
  const dir = join(themesDir, name);
  if (!statSync(dir).isDirectory()) continue;
  const cssPath = join(dir, 'theme.css');
  if (!existsSync(cssPath)) throw new Error(`themes/${name}: a theme folder must hold theme.css`);
  const css = readFileSync(cssPath, 'utf8');
  const meta = parseThemeHeader(css);
  if (!meta) throw new Error(`themes/${name}/theme.css: missing or malformed header — expected a leading "/* theme name=… mode=light|dark */"`);
  const missing = missingThemeVars(css, { strict: true });
  if (missing.length) throw new Error(`themes/${name}/theme.css: does not define ${missing.join(', ')} (every theme must define the complete set)`);
  const palettePath = join(dir, 'palette.json');
  if (existsSync(palettePath)) {
    let palette;
    try { palette = JSON.parse(readFileSync(palettePath, 'utf8')); } catch (e) { throw new Error(`themes/${name}/palette.json: not valid JSON — ${e.message}`); }
    if (!palette || !Array.isArray(palette.tokenColors)) throw new Error(`themes/${name}/palette.json: not a TextMate palette (no tokenColors array)`);
  }
  themes.push({ id: name.toLowerCase(), ...meta, palette: existsSync(palettePath) });
}
if (!themes.some((t) => t.mode === 'dark')) throw new Error('themes/: at least one dark theme must ship');
if (!themes.some((t) => t.mode === 'light')) throw new Error('themes/: at least one light theme must ship');
cpSync(themesDir, join(out, 'themes'), { recursive: true });

console.log(`pinboard: build/ written (${themes.length} theme${themes.length === 1 ? '' : 's'}: ${themes.map((t) => t.id).join(', ')})`);
