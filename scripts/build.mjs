// esbuild bundler for pinboard.
// Produces build/index.html, build/bundle.js, build/styles.css, build/pdf.worker.min.mjs.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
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

// pdf.js requires its worker to be served as a separate file.
copyFileSync(
  join(root, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
  join(out, 'pdf.worker.min.mjs'),
);

copyFileSync(join(root, 'src/index.html'), join(out, 'index.html'));
copyFileSync(join(root, 'src/styles.css'), join(out, 'styles.css'));

console.log('pinboard: build/ written');
