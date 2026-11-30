// esbuild bundler for pinboard.
// Produces build/index.html, build/bundle.js, build/styles.css, build/pdfjs/ (the pdf.js viewer).
import { build } from 'esbuild';
import { cpSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  loader: { '.css': 'css' },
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

console.log('pinboard: build/ written');
