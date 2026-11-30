// Unit tests for the paste classifier: which ONE form a clipboard resolves to, and in what
// order. Pure, so it runs in Node with no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from './clipboard.js';

const file = (type, name = 'x') => ({ kind: 'file', type, name });
const PNG = file('image/png', 'pic.png');
const TXT = file('text/plain', 'notes.txt');

// A getData reader backed by a map, so a missing type reads as ''.
const reader = (map) => (t) => map[t] ?? '';

// ---------- an image file wins ----------

test('an image file on the clipboard is the file form, whatever else is there', () => {
  // Given a clipboard with an image file, HTML and text all at once (a web image copy).
  // When classifying it.
  const form = classify(['text/html', 'text/plain'], reader({ 'text/html': '<img src="https://x/y.png">', 'text/plain': 'https://x/y.png' }), [PNG]);

  // Then the image file is the one form — one paste makes one item, and it is the picture.
  assert.deepEqual(form, { kind: 'file', file: PNG });
});

test('a non-image file is not the file form', () => {
  // Given a clipboard holding only a text file.
  // When classifying it.
  const form = classify([], () => '', [TXT]);

  // Then it is not claimed as a file — only images are imported from clipboard files.
  assert.equal(form, null);
});

// ---------- HTML before text ----------

test('HTML with no image file is the html form', () => {
  // Given a clipboard offering HTML (and the text behind it).
  // When classifying it.
  const form = classify(['text/html', 'text/plain'], reader({ 'text/html': '<img src="https://x/y.png">', 'text/plain': 'https://x/y.png' }), []);

  // Then the HTML is the form: the picture is in it, and the text is only its address.
  assert.equal(form?.kind, 'html');
  assert.equal(form?.html, '<img src="https://x/y.png">');
});

test('a clipboard offering only text is the text form', () => {
  // Given a clipboard with plain text and no HTML.
  // When classifying it.
  const form = classify(['text/plain'], reader({ 'text/plain': 'https://example.com' }), []);

  // Then the text is the form.
  assert.deepEqual(form, { kind: 'text', text: 'https://example.com' });
});

test('an HTML type whose data is empty falls through to text', () => {
  // Given a clipboard that lists text/html but reads empty for it.
  // When classifying it.
  const form = classify(['text/html', 'text/plain'], reader({ 'text/plain': 'hello' }), []);

  // Then the text form is used rather than an empty html one.
  assert.deepEqual(form, { kind: 'text', text: 'hello' });
});

// ---------- nothing ----------

test('an empty clipboard is null', () => {
  // Given a clipboard offering nothing.
  // When classifying it.
  const form = classify([], () => '', []);

  // Then there is no form.
  assert.equal(form, null);
});

test('a clipboard whose text reads empty is null', () => {
  // Given a clipboard that lists text/plain but reads empty.
  // When classifying it.
  const form = classify(['text/plain'], () => '', []);

  // Then there is no form.
  assert.equal(form, null);
});

test('a clipboard with no files argument is tolerated', () => {
  // Given a clipboard whose files list is missing entirely.
  // When classifying it.
  const form = classify(['text/plain'], reader({ 'text/plain': 'x' }));

  // Then it still resolves by its text.
  assert.deepEqual(form, { kind: 'text', text: 'x' });
});
