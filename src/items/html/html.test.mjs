// Unit tests for the HTML item's pure contract: type, extensions, MIME rule, default size, and
// that an HTML item carries no fields of its own. `mount` needs a DOM (an <iframe>); the visual
// driver covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as html from './index.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the HTML type is named "html"', () => {
  // Given the HTML contract.
  // When reading its name.
  const name = html.type;

  // Then it is "html".
  assert.equal(name, 'html');
});

const EXTENSIONS = ['html', 'htm'];

for (const ext of EXTENSIONS) {
  test(`the HTML type lists the .${ext} extension`, () => {
    // Given the HTML contract's extension table.
    const exts = html.extensions;

    // When checking for .${ext}.
    const listed = exts.includes(ext);

    // Then it is there.
    assert.equal(listed, true);
  });
}

test('mime claims a file the browser reports as text/html', () => {
  // Given a file reported as text/html.
  const file = F('page', 'text/html');

  // When asking the HTML contract's mime rule.
  const claimed = html.mime(file);

  // Then it is claimed.
  assert.equal(claimed, true);
});

test('mime does not claim a file the browser reports as text/plain', () => {
  // Given a file reported as text/plain.
  const file = F('page', 'text/plain');

  // When asking the HTML contract's mime rule.
  const claimed = html.mime(file);

  // Then it is not claimed — only the exact text/html type is.
  assert.equal(claimed, false);
});

test('mime tolerates a missing file', () => {
  // Given no file at all.
  // When asking the HTML contract's mime rule.
  const claimed = html.mime(undefined);

  // Then it claims nothing rather than throwing.
  assert.equal(claimed, false);
});

// ---------- size ----------

test('a new HTML item is sized 960×640', () => {
  // Given the HTML contract.
  // When asking for the initial size of an HTML item.
  const size = html.initialSize();

  // Then it is 960×640.
  assert.deepEqual(size, { w: 960, h: 640 });
});

// ---------- per-type fields ----------

test('normalize adds no fields to an HTML item', () => {
  // Given an HTML item carrying only the shared geometry.
  const raw = { type: 'html', src: 'media/page.html', x: 0, y: 0, w: 960, h: 640 };

  // When normalising the HTML item's own fields.
  const out = html.normalize(raw);

  // Then nothing comes back — an HTML item has no fields of its own.
  assert.deepEqual(out, {});
});

test('serialize writes no per-type fields for an HTML item', () => {
  // Given an HTML item.
  const item = { type: 'html', src: 'media/page.html', x: 0, y: 0, w: 960, h: 640 };

  // When serialising the HTML item's own fields.
  const out = html.serialize(item);

  // Then nothing is written beyond the shared geometry.
  assert.deepEqual(out, {});
});

test('the HTML type binds no keys', () => {
  // Given the HTML contract's key rows.
  const rows = html.keys;

  // When counting them.
  const count = rows.length;

  // Then there are none.
  assert.equal(count, 0);
});
