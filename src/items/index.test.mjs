// Unit tests for the item registry: type order, file → type resolution, and purity at import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { types, forFile, byName } from './index.js';

const F = (name, type = '') => ({ name, type });

// ---------- the list ----------

test('the registry lists markdown, text, pdf, image, video and html, in that order', () => {
  // Given the registry.
  // When listing every type's name.
  const names = types().map((t) => t.type);

  // Then the order is the one forFile() relies on: markdown precedes text because both claim .md.
  assert.deepEqual(names, ['markdown', 'text', 'pdf', 'image', 'video', 'html']);
});

test('every type in the registry exports the full contract', () => {
  // Given the registry.
  // When checking each type for the contract's required exports.
  for (const t of types()) {
    // Then every member is present with the right kind.
    assert.equal(typeof t.type, 'string', t.type);
    assert.ok(Array.isArray(t.extensions), `${t.type}.extensions`);
    assert.equal(typeof t.mime, 'function', `${t.type}.mime`);
    assert.equal(typeof t.initialSize, 'function', `${t.type}.initialSize`);
    assert.equal(typeof t.normalize, 'function', `${t.type}.normalize`);
    assert.equal(typeof t.serialize, 'function', `${t.type}.serialize`);
    assert.ok(Array.isArray(t.keys), `${t.type}.keys`);
    assert.equal(typeof t.mount, 'function', `${t.type}.mount`);
  }
});

test('byName returns the contract for a known type', () => {
  // Given the registry.
  // When looking up "pdf".
  const t = byName('pdf');

  // Then it is the pdf contract.
  assert.equal(t.type, 'pdf');
  assert.equal(t.mime(F('x.pdf', 'application/pdf')), true);
});

test('byName returns null for an unknown type', () => {
  // Given the registry.
  // When looking up a type that does not exist.
  const t = byName('hologram');

  // Then nothing comes back.
  assert.equal(t, null);
});

// ---------- purity at import (invariant 3) ----------

for (const name of ['markdown', 'text', 'pdf', 'image', 'video', 'html']) {
  test(`${name}/index.js imports in Node with no DOM`, () => {
    // Given a Node process with no `document`, `window` or `navigator`.
    // When importing the type's index.js.
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(fileURLToPath(new URL(`./${name}/index.js`, import.meta.url)))})`], { encoding: 'utf8' });

    // Then the import succeeds with exit code 0.
    assert.equal(r.status, 0, r.stderr);
  });
}

test('the registry itself imports in Node with no DOM', () => {
  // Given a Node process with no `document`.
  // When importing items/index.js.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(fileURLToPath(new URL('./index.js', import.meta.url)))})`], { encoding: 'utf8' });

  // Then the import succeeds.
  assert.equal(r.status, 0, r.stderr);
});

// ---------- forFile: extension match ----------

const CASES = [
  ['notes.md', 'markdown'], ['README.MD', 'markdown'], ['notes.markdown', 'markdown'],
  ['a.txt', 'text'], ['notes.txt', 'text'], ['debug.log', 'text'], ['a.text', 'text'],
  ['main.py', 'text'], ['app.js', 'text'], ['index.ts', 'text'], ['Comp.tsx', 'text'], ['Card.jsx', 'text'], ['style.css', 'text'], ['run.sh', 'text'],
  ['lib.rs', 'text'], ['main.go', 'text'], ['a.c', 'text'], ['a.h', 'text'], ['a.cc', 'text'], ['a.cpp', 'text'], ['a.hpp', 'text'],
  ['A.java', 'text'], ['B.kt', 'text'], ['c.rb', 'text'], ['d.json', 'text'], ['e.jsonc', 'text'], ['f.yml', 'text'], ['g.yaml', 'text'],
  ['h.toml', 'text'], ['i.ini', 'text'], ['j.cfg', 'text'], ['k.conf', 'text'], ['q.sql', 'text'],
  ['Dockerfile', 'text'], ['Makefile', 'text'], ['makefile', 'text'], ['GNUmakefile', 'text'],
  ['page.html', 'html'], ['page.htm', 'html'],
  ['doc.pdf', 'pdf'], ['pic.png', 'image'], ['clip.mp4', 'video'],
];

for (const [name, want] of CASES) {
  test(`forFile: ${name} is a ${want} item`, () => {
    // Given a dropped file named ${name}.
    const file = F(name);

    // When asking the registry which type it is.
    const t = forFile(file);

    // Then it is ${want}.
    assert.equal(t?.type, want);
  });
}

test('forFile: a dotted name like Dockerfile.prod is not recognised by name', () => {
  // Given a file whose whole name only resembles a known name once split on dots.
  const file = F('Dockerfile.prod');

  // When asking the registry.
  const t = forFile(file);

  // Then nothing claims it — there are no special cases for dotted names.
  assert.equal(t, null);
});

test('forFile: extensions are case-insensitive', () => {
  // Given a file with an upper-cased code extension.
  const file = F('MAIN.PY');

  // When asking the registry.
  const t = forFile(file);

  // Then it is a text item.
  assert.equal(t?.type, 'text');
});

// ---------- forFile: MIME fallback ----------

test('forFile: an unknown extension is ignored even with a text/plain MIME type', () => {
  // Given files whose extension no type owns, which the browser reports as text/plain.
  const files = ['a.unknown', 'archive.zip', 'binary.bin', 'data.csv'].map((n) => F(n, 'text/plain'));

  // When asking the registry about each.
  // Then none is imported — a bare text/plain could be anything and is not guessed at.
  for (const f of files) assert.equal(forFile(f), null, f.name);
});

test('forFile: a known code extension wins over a text/plain MIME type', () => {
  // Given a Python file the browser reports as text/plain.
  const file = F('x.py', 'text/plain');

  // When asking the registry.
  const t = forFile(file);

  // Then it is a text item.
  assert.equal(t?.type, 'text');
});

test('forFile: a file with no extension and a text/plain MIME type is ignored', () => {
  // Given a file called README with no extension, reported as text/plain.
  const file = F('README', 'text/plain');

  // When asking the registry.
  const t = forFile(file);

  // Then it is ignored — only the specific names (Dockerfile, Makefile…) are known by name.
  assert.equal(t, null);
});

test('forFile: a PDF with no extension is recognised by its MIME type', () => {
  // Given a file with no extension that the browser reports as application/pdf.
  const file = F('scan', 'application/pdf');

  // When asking the registry.
  const t = forFile(file);

  // Then it is a PDF item.
  assert.equal(t?.type, 'pdf');
});

test('forFile: an image with no extension is recognised by its MIME type', () => {
  // Given a file the browser reports as image/png.
  const file = F('blob', 'image/png');

  // When asking the registry.
  const t = forFile(file);

  // Then it is an image item.
  assert.equal(t?.type, 'image');
});

test('forFile: a video with no extension is recognised by its MIME type', () => {
  // Given a file the browser reports as video/mp4.
  const file = F('blob', 'video/mp4');

  // When asking the registry.
  const t = forFile(file);

  // Then it is a video item.
  assert.equal(t?.type, 'video');
});

test('forFile: an HTML file with no extension is recognised by its MIME type', () => {
  // Given a file the browser reports as text/html.
  const file = F('page', 'text/html');

  // When asking the registry.
  const t = forFile(file);

  // Then it is an HTML item.
  assert.equal(t?.type, 'html');
});

// ---------- the .md ordering rule ----------

test('forFile: a dropped .md is a markdown item, never a text item', () => {
  // Given a file with the .md extension, which both the markdown and the text tables list.
  const file = F('x.md');

  // When asking the registry.
  const t = forFile(file);

  // Then markdown wins, because the registry lists it first.
  assert.equal(t?.type, 'markdown');
});

test('forFile: a dropped .markdown is a markdown item, never a text item', () => {
  // Given a file with the .markdown extension.
  const file = F('x.markdown');

  // When asking the registry.
  const t = forFile(file);

  // Then it is a markdown item.
  assert.equal(t?.type, 'markdown');
});
