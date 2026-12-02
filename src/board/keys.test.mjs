// The board slice's key rows, as pure data. Nothing here needs a DOM or a board: the table
// is what app/bindings.js assembles and what README must agree with. The binding-integrity
// tests (no double bind, well-formed key, KeyboardEvent round-trip) live in
// src/app/bindings.test.mjs and cover these rows once they are assembled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_ROWS, bindRows } from './keys.js';

test('the board binds S in the selected scope to spotlight the selection', () => {
  // Given the board's key rows
  // When the row keyed "s" is looked up
  const row = KEY_ROWS.find((r) => r.keys.length === 1 && r.keys[0] === 's');
  // Then it exists, runs only while something is selected, and names the spotlight
  assert.ok(row, 'the board has no "s" row');
  assert.equal(row.slice, 'board');
  assert.equal(row.when, 'selected');
  assert.match(row.desc, /spotlight/i);
});

test('binding the rows wires the s action to the s row', () => {
  // Given a run callback registered under the key "s"
  const run = () => {};
  // When the rows are bound
  const bound = bindRows({ s: run });
  // Then the s row carries that callback and every other row carries none
  const s = bound.find((r) => r.keys[0] === 's');
  assert.equal(s.run, run);
  assert.ok(bound.filter((r) => r.keys[0] !== 's').every((r) => r.run === undefined));
});

test('the board binds 0 in the always scope to recenter the view', () => {
  // Given the board's key rows
  // When the row keyed "0" is looked up
  const row = KEY_ROWS.find((r) => r.keys.length === 1 && r.keys[0] === '0');
  // Then it exists, runs with or without a selection, and names recentering
  assert.ok(row, 'the board has no "0" row');
  assert.equal(row.slice, 'board');
  assert.equal(row.when, 'always');
  assert.match(row.desc, /recenter/i);
});

test('binding the rows wires the 0 action to the 0 row', () => {
  // Given a run callback registered under the key "0"
  const run = () => {};
  // When the rows are bound
  const bound = bindRows({ '0': run });
  // Then the 0 row carries that callback and every other row carries none
  const zero = bound.find((r) => r.keys[0] === '0');
  assert.equal(zero.run, run);
  assert.ok(bound.filter((r) => r.keys[0] !== '0').every((r) => r.run === undefined));
});
