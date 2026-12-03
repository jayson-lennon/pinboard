// The board slice's key bindings, as pure data. Nothing here needs a DOM or a board: the table
// is what app/bindings.js assembles and what README must agree with. The binding-integrity
// tests (no double bind, well-formed key, KeyboardEvent round-trip) live in
// src/app/bindings.test.mjs and cover these bindings once they are assembled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_BINDINGS, bindBindings } from './keys.js';

test('the board binds S in the selected scope to spotlight the selection', () => {
  // Given the board's key bindings
  // When the binding keyed "s" is looked up
  const binding = KEY_BINDINGS.find((r) => r.keys.length === 1 && r.keys[0] === 's');
  // Then it exists, runs only while something is selected, and names the spotlight
  assert.ok(binding, 'the board has no "s" binding');
  assert.equal(binding.slice, 'board');
  assert.equal(binding.when, 'selected');
  assert.match(binding.desc, /spotlight/i);
});

test('binding the bindings wires the s action to the s binding', () => {
  // Given a run callback registered under the key "s"
  const run = () => {};
  // When the bindings are bound
  const bound = bindBindings({ s: run });
  // Then the s binding carries that callback and every other binding carries none
  const s = bound.find((r) => r.keys[0] === 's');
  assert.equal(s.run, run);
  assert.ok(bound.filter((r) => r.keys[0] !== 's').every((r) => r.run === undefined));
});

test('the board binds 0 in the always scope to recenter the view', () => {
  // Given the board's key bindings
  // When the binding keyed "0" is looked up
  const binding = KEY_BINDINGS.find((r) => r.keys.length === 1 && r.keys[0] === '0');
  // Then it exists, runs with or without a selection, and names recentering
  assert.ok(binding, 'the board has no "0" binding');
  assert.equal(binding.slice, 'board');
  assert.equal(binding.when, 'always');
  assert.match(binding.desc, /recenter/i);
});

test('binding the bindings wires the 0 action to the 0 binding', () => {
  // Given a run callback registered under the key "0"
  const run = () => {};
  // When the bindings are bound
  const bound = bindBindings({ '0': run });
  // Then the 0 binding carries that callback and every other binding carries none
  const zero = bound.find((r) => r.keys[0] === '0');
  assert.equal(zero.run, run);
  assert.ok(bound.filter((r) => r.keys[0] !== '0').every((r) => r.run === undefined));
});
