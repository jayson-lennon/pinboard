// Unit tests for the item registry: type order, file → type resolution, and purity at import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { types, forFile, forText, forHtml, forSidecar, byName } from './index.js';

const F = (name, type = '') => ({ name, type });

// ---------- the list ----------

test('the registry lists markdown, text, pdf, image, video, html, link, label and card, in that order', () => {
  // Given the registry.
  // When listing every type's name.
  const names = types().map((t) => t.type);

  // Then the order is the one forFile() relies on: markdown precedes text because both claim .md,
  // and label is last because it claims no file at all.
  assert.deepEqual(names, ['markdown', 'text', 'pdf', 'image', 'video', 'audio', 'html', 'link', 'label', 'card']);
});

test('every type in the registry exports the full contract', () => {
  // Given the registry.
  // When checking each type for the contract's required exports.
  for (const t of types()) {
    // Then every member is present with the right kind. No `keys`: an item handles its own
    // keys on its own element and contributes nothing to the key table.
    assert.equal(typeof t.type, 'string', t.type);
    assert.ok(Array.isArray(t.extensions), `${t.type}.extensions`);
    assert.equal(typeof t.mime, 'function', `${t.type}.mime`);
    assert.equal(typeof t.initialSize, 'function', `${t.type}.initialSize`);
    assert.equal(typeof t.normalize, 'function', `${t.type}.normalize`);
    assert.equal(typeof t.serialize, 'function', `${t.type}.serialize`);
    assert.equal((t.keys ?? []).length, 0, `${t.type} must contribute no key bindings`);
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

// ---------- purity at import ----------

for (const name of ['markdown', 'text', 'pdf', 'image', 'video', 'audio', 'html', 'link', 'label', 'card']) {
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
  ['doc.pdf', 'pdf'], ['pic.png', 'image'], ['clip.mp4', 'video'], ['clip.mkv', 'video'], ['Clip.MKV', 'video'],
  ['song.mp3', 'audio'], ['beep.wav', 'audio'], ['tone.ogg', 'audio'], ['clip.ogv', 'video'],
  ['voice.m4a', 'audio'], ['chime.aac', 'audio'], ['bass.flac', 'audio'], ['note.weba', 'audio'],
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

test('forFile: a .mkv the browser reports as video/x-matroska is a video item', () => {
  // Given a dropped file named clip.mkv, whose MIME the browser reports as video/x-matroska.
  const file = F('clip.mkv', 'video/x-matroska');

  // When asking the registry.
  const t = forFile(file);

  // Then it is the video type — the extension is found first, and the file is claimed either way.
  assert.equal(t?.type, 'video');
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

test('forFile: a label is never a file item, whatever the name or MIME type', () => {
  // Given files that might be mistaken for a label — a .label extension, a file NAMED note, and a bare text/plain.
  const files = [F('x.note'), F('note', 'text/plain'), F('notes.txt', 'text/plain')];

  // When asking the registry about each.
  // Then none resolves to a label: a label has no file, so it claims no extension and no MIME type.
  for (const f of files) assert.notEqual(forFile(f)?.type, 'label', f.name);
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

// ---------- forText: which type wants clipboard text ----------

test('forText: a bare https URL is wanted by the link type', () => {
  // Given clipboard text that is exactly one https URL.
  // When asking the registry which type wants it.
  const hit = forText('https://example.com/a?b=c');

  // Then the link type answers with the URL as its value.
  assert.equal(hit?.type.type, 'link');
  assert.equal(hit?.value, 'https://example.com/a?b=c');
});

test('forText: a file:// URL is wanted by no type', () => {
  // Given clipboard text that is a file:// URL — a path, not a link.
  // When asking the registry.
  const hit = forText('file:///home/you/notes.txt');

  // Then no type wants it.
  assert.equal(hit, null);
});

test('forText: plain words are wanted by no type', () => {
  // Given clipboard text that is an ordinary sentence.
  // When asking the registry.
  const hit = forText('see https://example.com here');

  // Then no type wants it.
  assert.equal(hit, null);
});

// ---------- forHtml: which type wants clipboard HTML ----------

const KAGI = '<meta http-equiv="content-type" content="text/html; charset=utf-8"><img src="https://p.kagi.com/proxy/Sample-Final-blue-6d294ab8024a4cdca8050cc58ab20c42.jpg?c=ex-HQjOvs1gvVedvCIaSxQ90orVlD_I2Fqs45DZpQhGA2_3PlaiGZl5z8CfRzqUirRghbPAY3I6qR8ipuoGPQF3_dgzypueOPgUVILS4O-UJ6Ov8mOT1Lq-h5d86Nl-nnmNbVlaO79ULO3Jn3BFXwledIqwlfqHHT9dtpSvBmL-UL4C3oXMxG1xmlUqlseZiuQqQoNJjgusUkC26bPSg4aB57YC3Bv5BRz4jmYCzC2d1EDp4NAK7Lpr2vp-XYxKJ" id="PreviewImageElement">';

test('forHtml: a web "copy image" is wanted by the image type, with the src as its value', () => {
  // Given the HTML a browser puts on the clipboard for a copied web image.
  // When asking the registry which type wants it.
  const hit = forHtml(KAGI);

  // Then the image type answers with the picture's address.
  assert.equal(hit?.type.type, 'image');
  assert.equal(hit?.value, 'https://p.kagi.com/proxy/Sample-Final-blue-6d294ab8024a4cdca8050cc58ab20c42.jpg?c=ex-HQjOvs1gvVedvCIaSxQ90orVlD_I2Fqs45DZpQhGA2_3PlaiGZl5z8CfRzqUirRghbPAY3I6qR8ipuoGPQF3_dgzypueOPgUVILS4O-UJ6Ov8mOT1Lq-h5d86Nl-nnmNbVlaO79ULO3Jn3BFXwledIqwlfqHHT9dtpSvBmL-UL4C3oXMxG1xmlUqlseZiuQqQoNJjgusUkC26bPSg4aB57YC3Bv5BRz4jmYCzC2d1EDp4NAK7Lpr2vp-XYxKJ');
});

test('forHtml: HTML with no image is wanted by no type', () => {
  // Given a paragraph of pasted HTML.
  // When asking the registry.
  const hit = forHtml('<p>just <b>text</b></p>');

  // Then no type wants it.
  assert.equal(hit, null);
});

test('forHtml: a data: image is wanted by no type', () => {
  // Given HTML whose image is inline data — nothing to download.
  // When asking the registry.
  const hit = forHtml('<img src="data:image/png;base64,iVBORw0KGgo=">');

  // Then no type wants it.
  assert.equal(hit, null);
});

// ---------- forSidecar: a file that belongs beside an item and is never one ----------

for (const ext of ['srt', 'vtt']) {
  test(`forSidecar: a .${ext} is the video type's sidecar`, () => {
    // Given a subtitle file.
    // When asking the registry whose sidecar it is.
    const owner = forSidecar(F(`movie.${ext}`));

    // Then it is the video type, and forFile makes no item of it.
    assert.equal(owner?.type, 'video');
    assert.equal(forFile(F(`movie.${ext}`)), null);
  });
}

test('forSidecar: extensions are case-insensitive', () => {
  // Given an upper-cased subtitle file.
  // When asking whose sidecar it is.
  const owner = forSidecar(F('movie.SRT'));

  // Then it is the video type's.
  assert.equal(owner?.type, 'video');
});

test('forSidecar: an item file is nobody\'s sidecar', () => {
  // Given a video file itself.
  // When asking whose sidecar it is.
  const owner = forSidecar(F('movie.mkv'));

  // Then nobody\'s: it is an item.
  assert.equal(owner, null);
});
