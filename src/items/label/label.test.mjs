// Unit tests for the label item's pure contract: type, the never-claims-a-file rule, defaults,
// junk repair per field, on-disk key order, and the font-face helpers. `mount` needs a DOM;
// e2e/label.spec.mjs covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as label from './index.js';
import { stepSize, SIZE_LADDER } from '../text-fonts.js';
import { normalizeItem } from '../../core/state.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the label type is named "label"', () => {
  // Given the label contract.
  // When reading its name.
  const name = label.type;

  // Then it is "label".
  assert.equal(name, 'label');
});

test('the label type lists no file extension', () => {
  // Given the label contract.
  // When reading its extension table.
  const exts = label.extensions;

  // Then it is empty: a label has no file.
  assert.deepEqual(exts, []);
});

test('mime never claims a file, not even one reported as text/plain', () => {
  // Given a file the browser reports as text/plain.
  const file = F('note', 'text/plain');

  // When asking the label contract's mime rule.
  const claimed = label.mime(file);

  // Then it is not claimed.
  assert.equal(claimed, false);
});

test('the label type declares no key rows of its own', () => {
  // Given the label contract.
  // When reading its key rows.
  const rows = label.keys;

  // Then there are none: every label verb is a board verb.
  assert.deepEqual(rows, []);
});

test('a new label is 320 by 48', () => {
  // Given the label contract.
  // When asking for a new label's size.
  const size = label.initialSize();

  // Then it is 320 wide and 48 tall.
  assert.deepEqual(size, { w: 320, h: 48 });
});

// ---------- defaults ----------

test('defaults are an empty label in the default formatting', () => {
  // Given the label contract.
  // When asking for a new label's fields.
  const d = label.defaults();

  // Then the text is empty and every formatting field is at its default.
  assert.deepEqual(d, { text: '', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false });
});

// ---------- junk repair ----------

const REPAIR = [
  ['fontSize', 'x', 16], ['fontSize', -3, 4], ['fontSize', 9999, 400], ['fontSize', undefined, 16],
  ['font', 'comic', 'sans'], ['font', 'SERIF', 'sans'], ['font', undefined, 'sans'],
  ['color', 'red', '#1b1d22'], ['color', '#ABCDEF', '#abcdef'], ['color', '#12345', '#1b1d22'], ['color', undefined, '#1b1d22'],
  ['bold', 'yes', false], ['bold', 1, false], ['bold', undefined, false],
  ['italic', 'true', false], ['italic', undefined, false],
  ['text', 42, ''], ['text', undefined, ''], ['text', null, ''],
];

for (const [field, raw, want] of REPAIR) {
  test(`normalize repairs a junk ${field} of ${JSON.stringify(raw)} to ${JSON.stringify(want)}`, () => {
    // Given a label record whose ${field} is ${JSON.stringify(raw)}.
    const rawRecord = { [field]: raw };

    // When normalizing it.
    const out = label.normalize(rawRecord);

    // Then ${field} is ${JSON.stringify(want)}.
    assert.equal(out[field], want);
  });
}

test('normalize keeps a valid record untouched', () => {
  // Given a well-formed label record.
  const rec = { text: 'Hi\nthere', color: '#32ADEE', fontSize: 24.5, font: 'mono', bold: true, italic: true };

  // When normalizing it.
  const out = label.normalize(rec);

  // Then every field survives, with the colour lower-cased and the size kept.
  assert.deepEqual(out, { text: 'Hi\nthere', color: '#32adee', fontSize: 24.5, font: 'mono', bold: true, italic: true });
});

// ---------- on-disk order ----------

test('serialize emits the six label fields in on-disk order', () => {
  // Given a label item.
  const item = { text: 'a', color: '#111111', fontSize: 12, font: 'serif', bold: true, italic: false };

  // When serializing it.
  const keys = Object.keys(label.serialize(item));

  // Then the order is text, color, fontSize, font, bold, italic.
  assert.deepEqual(keys, ['text', 'color', 'fontSize', 'font', 'bold', 'italic']);
});

test('a normalized label item puts its fields after the shared geometry, in order', () => {
  // Given a label record as it might be read from disk, keys in a scrambled order.
  const rec = { bold: true, type: 'label', fontSize: 20, id: 'n1', text: 'x', w: 100, src: '', x: 1, y: 2, h: 3, rotation: 0, color: '#123456', font: 'mono', italic: false };

  // When normalizing it as an item.
  const keys = Object.keys(normalizeItem(rec));

  // Then the key order is the geometry first and the label fields in on-disk order after it.
  // `pinned` is a base field (the board's filename chip), so it sits between the geometry and
  // the type's own fields; it is written to disk only when true.
  assert.deepEqual(keys, ['id', 'type', 'src', 'x', 'y', 'w', 'h', 'rotation', 'pinned', 'text', 'color', 'fontSize', 'font', 'bold', 'italic']);
});

// ---------- font faces ----------

test('fontFamily maps each stored face to a generic CSS family', () => {
  // Given the three stored faces.
  const faces = ['sans', 'serif', 'mono'];

  // When mapping each to a font-family.
  const families = faces.map((f) => label.fontFamily(f));

  // Then each is a generic family string, and none names a file or a URL.
  for (const f of families) { assert.ok(f.length > 0); assert.ok(!/url\(|\./.test(f)); }
  assert.match(families[1], /Georgia/);
  assert.match(families[2], /monospace/);
});

test('fontFamily falls back to sans for an unknown face', () => {
  // Given a face the label does not know.
  // When mapping it.
  const family = label.fontFamily('comic');

  // Then it is the sans family, the same as a known "sans".
  assert.equal(family, label.fontFamily('sans'));
});

test('stepSize moves to the neighbouring rung and clamps at the ends', () => {
  // Given sizes on, between, and beyond the ladder.
  const cases = [[16, 1, 18], [16, -1, 14], [17, 1, 18], [17, -1, 16], [400, 1, 400], [8, -1, 8]];

  // When stepping each.
  // Then the result is the next rung in that direction, or the end rung.
  for (const [size, dir, want] of cases) assert.equal(stepSize(size, dir), want, `${size} ${dir}`);
  assert.equal(SIZE_LADDER[0], 8);
});
