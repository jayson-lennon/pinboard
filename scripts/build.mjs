// esbuild bundler for pinboard.
// Produces build/index.html, build/bundle.js, build/styles.css, build/pdfjs/ (the pdf.js viewer),
// and build/themes/ (one CSS file per theme). There is deliberately no theme manifest: the
// server lists build/themes/ and the app parses each file's header at startup.
import { build } from 'esbuild';
import { cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { missingThemeVars, parseThemeHeader, themeIdFromFile } from '../src/core/theme-header.js';
import { concatStyles } from './styles.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
// Wipe first: a stale build/pdfjs would silently outlive a vendor update.
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ---------- TextMate theme registry (generated) ----------
// A theme file's `tm=` may name ANY TextMate theme @shikijs/themes publishes. Each one becomes a
// lazy import in its own esbuild chunk, so only the palettes a project's theme files actually
// name are ever fetched. The list comes from the package's own `themeNames`, so a package update
// adds themes with no code change; this file is regenerated on every build.
const { themeNames } = await import('@shikijs/themes');
const tmCases = themeNames.map((id) => `    case '${id}': return (await import('@shikijs/themes/${id}')).default;`).join('\n');
const tmRegistryPath = join(root, 'src/core/tm-registry.generated.js');
const tmRegistryPrev = existsSync(tmRegistryPath) ? readFileSync(tmRegistryPath, 'utf8') : '';
const tmRegistryNext = readFileSync(join(root, 'scripts/tm-registry.template.js'), 'utf8')
  .replace('/*IDS*/[]', JSON.stringify(themeNames))
  .replace('/*CASES*/', tmCases);
// Write only on change, so an unchanged registry doesn't churn git or rebuild caches.
if (tmRegistryNext !== tmRegistryPrev) writeFileSync(tmRegistryPath, tmRegistryNext);

await build({
  entryPoints: [join(root, 'src/app/main.js')],
  bundle: true,
  // Splitting is what lets a `tm=` load one palette chunk on demand instead of inlining all 65.
  splitting: true,
  format: 'esm',
  target: 'es2022',
  outdir: out,
  // Keep chunk names stable and readable: chunk-<hash>.js beside bundle.js.
  chunkNames: 'chunks/[name]-[hash]',
  // src/ is the base, so chunks land in build/chunks/ rather than build/src/chunks/.
  outbase: join(root, 'src'),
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
// Copied as real files (a symlink would resolve outside the project and server.py refuses it).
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
  const missing = missingThemeVars(css, { strict: true });
  if (missing.length) throw new Error(`themes/${file}: does not define ${missing.join(', ')} (every theme must define the complete set)`);
  themes.push({ id: themeIdFromFile(file), file, ...meta });
}
cpSync(themesDir, join(out, 'themes'), { recursive: true });

console.log(`pinboard: build/ written (${themes.length} theme${themes.length === 1 ? '' : 's'}: ${themes.map((t) => t.id).join(', ')})`);
