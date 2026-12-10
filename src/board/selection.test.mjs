// The Shift-click rule, as pure data: an id in the selection comes out, an id not in it goes
// in. The board's gesture is what calls this; the fact that it is a Set toggle is what these
// tests pin, without a DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toggleSelection } from './selection.js';

test('toggling an unselected id adds it to the selection', () => {
  // Given a selection holding one id
  const selected = new Set(['a']);
  // When a second id is toggled
  const out = toggleSelection(selected, 'b');
  // Then both ids are selected
  assert.deepEqual([...out], ['a', 'b']);
});

test('toggling a selected id removes it from the selection', () => {
  // Given a selection holding two ids
  const selected = new Set(['a', 'b']);
  // When the first is toggled
  const out = toggleSelection(selected, 'a');
  // Then only the second remains
  assert.deepEqual([...out], ['b']);
});

test('toggling never mutates the set it is given', () => {
  // Given a selection holding one id
  const selected = new Set(['a']);
  // When another id is toggled
  toggleSelection(selected, 'b');
  // Then the original set is unchanged
  assert.deepEqual([...selected], ['a']);
});

test('toggling the only selected id leaves an empty selection', () => {
  // Given a selection holding one id
  const selected = new Set(['a']);
  // When that id is toggled
  const out = toggleSelection(selected, 'a');
  // Then nothing is selected
  assert.equal(out.size, 0);
});
