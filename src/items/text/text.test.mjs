// Unit tests for the text item's pure contract: type, the derived extension table, the
// never-claims-by-MIME rule, name-only recognition (Dockerfile / Makefile), default size, and
// that a text item carries no fields of its own. `mount` needs a DOM (a srcdoc iframe) and
// Shiki; test/text.test.mjs and the visual driver cover it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as text from './index.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the text type is named "text"', () => {
  // Given the text contract.
  // When reading its name.
  const name = text.type;

  // Then it is "text".
  assert.equal(name, 'text');
});

const EXTENSIONS = ['txt', 'log', 'text', 'py', 'js', 'json'];

for (const ext of EXTENSIONS) {
  test(`the text type lists the .${ext} extension`, () => {
    // Given the text contract's extension table.
    const exts = text.extensions;

    // When checking for .${ext}.
    const listed = exts.includes(ext);

    // Then it is there.
    assert.equal(listed, true);
  });
}

test('the text type lists exactly 40 extensions', () => {
  // Given the text contract's extension table, derived from the shared language table.
  const exts = text.extensions;

  // When counting them.
  const count = exts.length;

  // Then there are 40 — one per grammar plus the plain .txt/.log/.text.
  assert.equal(count, 40);
});

test('mime never claims a file, not even one reported as text/plain', () => {
  // Given a file the browser reports as text/plain — which could be anything.
  const file = F('notes', 'text/plain');

  // When asking the text contract's mime rule.
  const claimed = text.mime(file);

  // Then it is not claimed: a bare text/plain is never guessed at, the extension must name it.
  assert.equal(claimed, false);
});

test('mime never claims a file with no MIME type', () => {
  // Given a file object with no `type` at all.
  const file = {};

  // When asking the text contract's mime rule.
  const claimed = text.mime(file);

  // Then it is not claimed.
  assert.equal(claimed, false);
});

// ---------- matchesName: files known by NAME, with no useful extension ----------

test('a file named "dockerfile" is a text item by name', () => {
  // Given the file name "dockerfile" (the registry lower-cases before asking).
  const name = 'dockerfile';

  // When asking the text contract's name rule.
  const matched = text.matchesName(name);

  // Then it matches.
  assert.equal(matched, true);
});

test('a file named "makefile" is a text item by name', () => {
  // Given the file name "makefile".
  const name = 'makefile';

  // When asking the text contract's name rule.
  const matched = text.matchesName(name);

  // Then it matches.
  assert.equal(matched, true);
});

test('a file named "readme" is NOT a text item by name', () => {
  // Given the file name "readme" — a plain name with no extension and no grammar.
  const name = 'readme';

  // When asking the text contract's name rule.
  const matched = text.matchesName(name);

  // Then it does not match: only the specific names (Dockerfile, Makefile…) are known.
  assert.equal(matched, false);
});

test('matchesName is case-insensitive, so "Dockerfile" matches too', () => {
  // Given the file name "Dockerfile" with its real-world capitalisation.
  const name = 'Dockerfile';

  // When asking the text contract's name rule.
  const matched = text.matchesName(name);

  // Then it matches.
  assert.equal(matched, true);
});

// ---------- size ----------

test('a new text item is sized 720×540', () => {
  // Given the text contract.
  // When asking for the initial size of a text item.
  const size = text.initialSize();

  // Then it is 720×540.
  assert.deepEqual(size, { w: 720, h: 540 });
});

// ---------- per-type fields ----------

test('normalize adds no fields to a text item', () => {
  // Given a text item carrying only the shared geometry.
  const raw = { type: 'text', src: 'media/main.py', x: 0, y: 0, w: 720, h: 540 };

  // When normalising the text item's own fields.
  const out = text.normalize(raw);

  // Then nothing comes back — a text item has no fields of its own.
  assert.deepEqual(out, {});
});

test('serialize writes no per-type fields for a text item', () => {
  // Given a text item.
  const item = { type: 'text', src: 'media/main.py', x: 0, y: 0, w: 720, h: 540 };

  // When serialising the text item's own fields.
  const out = text.serialize(item);

  // Then nothing is written beyond the shared geometry.
  assert.deepEqual(out, {});
});

test('the text type binds no keys', () => {
  // Given the text contract's key rows.
  const rows = text.keys;

  // When counting them.
  const count = rows.length;

  // Then there are none.
  assert.equal(count, 0);
});
