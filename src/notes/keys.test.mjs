// The notes slice's key table, as pure data. The assembled-table integrity (well-formed keys,
// no double bind) is covered once over every slice in src/app/bindings.test.mjs; these pin
// what THIS slice contributes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_BINDINGS, bindBindings } from './keys.js';

test('the slice binds exactly one key: n, in the always scope', () => {
  // Given the notes slice's key table
  // When its bindings are read
  const out = KEY_BINDINGS.map((b) => ({ keys: b.keys, when: b.when, slice: b.slice }));
  // Then there is one, it is n, it fires with or without a selection, and it is this slice's
  assert.deepEqual(out, [{ keys: ['n'], when: 'always', slice: 'notes' }]);
});

test('the n binding describes the speaker notes layer for the shortcuts popup', () => {
  // Given the n binding
  const binding = KEY_BINDINGS.find((b) => b.keys.includes('n'));
  // When its description is read — it is printed verbatim in the popup
  // Then it names what the key does: the speaker notes layer, and that it toggles
  assert.match(binding.desc, /speaker notes layer/i);
  assert.match(binding.desc, /toggle/i);
});

test('binding the bindings wires the toggle to the n binding and to nothing else', () => {
  // Given a toggle callback
  const calls = [];
  const toggle = () => calls.push(1);
  // When the bindings are bound and the n binding's run is called
  const bound = bindBindings(toggle);
  bound.find((b) => b.keys.includes('n')).run();
  // Then the toggle ran exactly once, and every binding has that same run
  assert.deepEqual(calls, [1]);
  assert.ok(bound.every((b) => typeof b.run === 'function'));
});
