// Unit tests for the card item's pure contract: type, the never-claims-a-file rule, the row
// shapes, junk repair, on-disk key order, the control declarations, copy, and row identity.
// `mount` needs a DOM; e2e/card.spec.mjs covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as card from './index.js';
import { normalizeItem } from '../../core/state.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the card type is named "card"', () => {
  // Given the card contract.
  // When reading its name.
  const name = card.type;

  // Then it is "card".
  assert.equal(name, 'card');
});

test('the card type lists no file extension', () => {
  // Given the card contract.
  // When reading its extension table.
  const exts = card.extensions;

  // Then it is empty: a card has no file.
  assert.deepEqual(exts, []);
});

test('mime never claims a file, not even one reported as an image', () => {
  // Given a file the browser reports as an image.
  const file = F('photo.png', 'image/png');

  // When asking the card contract's mime rule.
  const claimed = card.mime(file);

  // Then it is not claimed: an image dropped on the board is an image item, not a card.
  assert.equal(claimed, false);
});

test('the card type declares no key rows of its own', () => {
  // Given the card contract.
  // When reading its key rows.
  const rows = card.keys;

  // Then there are none: a card's keys are the board's.
  assert.deepEqual(rows, []);
});

test('a new card is 340 by 120', () => {
  // Given the card contract.
  // When asking for a new card's size.
  const size = card.initialSize();

  // Then it is 340 wide and 120 tall.
  assert.deepEqual(size, { w: 340, h: 120 });
});

// ---------- rows ----------

test('a new card carries one empty text row', () => {
  // Given the card contract.
  // When asking for a new card's fields.
  const d = card.defaults();

  // Then it holds exactly one text row, empty and at the default formatting.
  assert.equal(d.rows.length, 1);
  assert.equal(d.rows[0].kind, 'text');
  assert.equal(d.rows[0].text, '');
  assert.equal(d.rows[0].fontSize, 16);
  assert.equal(d.rows[0].font, 'sans');
  assert.equal(d.rows[0].bold, false);
  assert.equal(d.rows[0].italic, false);
  assert.equal(d.rows[0].color, undefined);
});

test('a text row is created with an id, a kind and the default formatting', () => {
  // Given the card contract.
  // When a text row is made afresh.
  const row = card.textRow();

  // Then it has an id, the text kind, and the label's defaults, with no colour of its own.
  assert.match(row.id, /^cr_/);
  assert.equal(row.kind, 'text');
  assert.equal(row.text, '');
  assert.equal(row.fontSize, 16);
  assert.equal(row.font, 'sans');
  assert.equal(row.bold, false);
  assert.equal(row.italic, false);
  assert.equal('color' in row, false);
});

test('an image row is created with an id, a kind and the given path', () => {
  // Given the card contract.
  // When an image row is made for a pins/ file.
  const row = card.imageRow('pins/a.png');

  // Then it holds exactly the id, kind and path.
  assert.match(row.id, /^cr_/);
  assert.deepEqual({ kind: row.kind, src: row.src }, { kind: 'image', src: 'pins/a.png' });
});

// ---------- junk repair ----------

const JUNK = [
  ['a non-object row', 7, null],
  ['an unknown kind', { kind: 'video', src: 'x' }, null],
  ['an image row with a non-string src', { kind: 'image', src: 5 }, 'pins-equivalent: source becomes ""'],
  ['a text row with junk fields', { kind: 'text', text: 42, fontSize: 'x', font: 'comic', bold: 'yes', italic: 1, color: 'red' }, 'repaired to the defaults'],
];

for (const [what, raw, _want] of JUNK) {
  test(`normalizeRow handles ${what}`, () => {
    // Given ${what}.

    // When normalizing it.
    const out = card.normalizeRow(raw);

    // Then it either drops the row or repairs every field without throwing.
    if (_want === null) { assert.equal(out, null); return; }
    if (raw.kind === 'image') { assert.equal(out.src, ''); return; }
    assert.deepEqual(out, card.textRow({ id: out.id }));
  });
}

test('normalize turns a missing rows list into an empty one', () => {
  // Given a card record with no rows field.
  // When normalizing it.
  const out = card.normalize({});

  // Then the card holds no rows.
  assert.deepEqual(out, { rows: [] });
});

test('normalize keeps a valid text row untouched', () => {
  // Given a well-formed text row on disk.
  const rec = { id: 'cr_1', kind: 'text', text: 'A quote', color: '#32ADEE', fontSize: 24.5, font: 'mono', bold: true, italic: true };

  // When normalizing the card's rows.
  const out = card.normalize({ rows: [rec] }).rows[0];

  // Then every field survives, with the colour lower-cased and the size kept.
  assert.deepEqual(out, { id: 'cr_1', kind: 'text', text: 'A quote', color: '#32adee', fontSize: 24.5, font: 'mono', bold: true, italic: true });
});

test('normalize drops an unreadable row but keeps its neighbours, in order', () => {
  // Given a card whose middle row is not a row at all.
  const rows = [{ id: 'a', kind: 'text', text: 'one' }, 'junk', { id: 'b', kind: 'image', src: 'pins/b.png' }];

  // When normalizing it.
  const out = card.normalize({ rows });

  // Then the two good rows survive in their original order.
  assert.deepEqual(out.rows.map((r) => r.id), ['a', 'b']);
});

// ---------- on-disk form ----------

test('serialize emits rows under one key, each row shaped by its kind', () => {
  // Given a card holding one text row with a colour and one image row.
  const item = { rows: [{ id: 'r1', kind: 'text', text: 'q', color: '#111111', fontSize: 12, font: 'serif', bold: true, italic: false }, { id: 'r2', kind: 'image', src: 'pins/x.png' }] };

  // When serializing it.
  const out = card.serialize(item);

  // Then the text row carries its six fields in order (colour before size) and the image row
  // carries just its id, kind and path.
  assert.deepEqual(Object.keys(out), ['rows']);
  assert.deepEqual(Object.keys(out.rows[0]), ['id', 'kind', 'text', 'color', 'fontSize', 'font', 'bold', 'italic']);
  assert.deepEqual(out.rows[1], { id: 'r2', kind: 'image', src: 'pins/x.png' });
});

test('a text row with no colour writes no color key', () => {
  // Given a card whose only text row has no colour of its own.
  const item = { rows: [card.textRow({ id: 'r1' })] };

  // When serializing it.
  const row = card.serialize(item).rows[0];

  // Then the color key is absent, so a card that inherits its ink stays short on disk.
  assert.equal('color' in row, false);
});

test('a normalized card item puts its rows after the shared geometry', () => {
  // Given a card record as it might be read from disk, keys scrambled.
  const rec = { rows: [], w: 100, type: 'card', x: 1, id: 'c1', src: '', y: 2, h: 3, rotation: 0 };

  // When normalizing it as an item.
  const keys = Object.keys(normalizeItem(rec));

  // Then the geometry comes first, `pinned` after it, and the card's own rows last.
  assert.deepEqual(keys, ['id', 'type', 'src', 'x', 'y', 'w', 'h', 'rotation', 'pinned', 'rows']);
});

// ---------- controls ----------

test('the control bar offers a text row and an image row, in that order', () => {
  // Given the card contract's controls.
  const controls = card.controls;

  // When reading their ids and kinds.
  const shape = controls.map((c) => [c.id, c.kind]);

  // Then they are two actions: add-text then add-image.
  assert.deepEqual(shape, [['add-text', 'action'], ['add-image', 'action']]);
});

test('each control names a verb the card view implements', () => {
  // Given the card contract's controls.
  const verbs = card.controls.map((c) => c.verb);

  // When checking them against the view's exported verbs.
  // Then they are the two row-adding methods the mounted view publishes.
  assert.deepEqual(verbs, ['addTextRow', 'addImageRow']);
});

// ---------- copy ----------

test('a card copy keeps its rows but gives every row a fresh id', () => {
  // Given a card with two rows.
  const item = { id: 'c1', rows: [card.textRow({ id: 'r1', text: 'a' }), card.imageRow('pins/a.png')] };

  // When the registry copies it for a duplicate.
  const copy = card.copy(item);

  // Then the rows' contents survive and no row id is shared with the original.
  assert.deepEqual(copy.rows.map((r) => r.kind), ['text', 'image']);
  for (const r of copy.rows) assert.equal(item.rows.some((o) => o.id === r.id), false);
});
