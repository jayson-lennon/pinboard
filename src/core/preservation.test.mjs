// Behaviour preservation across the slice refactor: the on-disk form of a board is
// byte-identical. The two fixtures under test/fixtures/ were produced by the PRE-refactor
// serialize(normalize(x)) over (a) one item of every type with every persisted field and a
// stroke of every tool, and (b) a junk board that normalize repairs. Any change to the model,
// the per-type normalize/serialize, or the key order shows up here as a diff on the first
// differing line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ITEM_TYPES, normalize, serialize } from './state.js';

const fixture = (name) => readFileSync(fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url)), 'utf8');

const BOARDS = [
  ['board-all-types.json', 'a board with one item of every type, every persisted field, and a stroke of every tool'],
  ['board-junk-repaired.json', 'a junk board after normalize has repaired it'],
];

for (const [file, what] of BOARDS) {
  test(`serialize(normalize(x)) is byte-identical for ${what}`, () => {
    // Given a board exactly as the pre-refactor code wrote it to disk.
    const raw = fixture(file);

    // When it is loaded and written back through the current model.
    const out = serialize(normalize(JSON.parse(raw)));

    // Then every byte matches — same fields, same values, same key order.
    assert.equal(out, raw);
  });
}

test('the all-types fixture carries every item type the registry lists', () => {
  // Given the all-types fixture and the registry's type list.
  const raw = fixture('board-all-types.json');

  // When collecting the distinct item types in the fixture.
  const present = new Set(JSON.parse(raw).tabs.flatMap((t) => t.items.map((i) => i.type)));

  // Then every registered type appears at least once.
  for (const t of ITEM_TYPES) assert.ok(present.has(t), `fixture lacks a ${t} item`);
});
