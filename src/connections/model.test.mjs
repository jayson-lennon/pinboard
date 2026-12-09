// Unit tests for connections on the model: add, remove, a style change, and the item-delete
// detach folded into core/links. Pure over the store; no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, emptyBoard, normalizeItem } from '../core/state.js';
import { add, remove, style } from './model.js';
import { detachItems, reattach, attached } from '../core/links.js';

// A store with two text items on its current tab.
const storeWithTwo = () => {
  const s = new Store(emptyBoard());
  s.tab.items.push(normalizeItem({ id: 'a', type: 'text', src: '' }));
  s.tab.items.push(normalizeItem({ id: 'b', type: 'text', src: '' }));
  return s;
};
const ids = (s) => s.tab.connections.map((c) => c.id);

test('add pushes one connection between two items and records a history entry', () => {
  // Given a store with two items.
  const s = storeWithTwo();

  // When a connection between them is added.
  const c = add(s, 'a', 'b');

  // Then it is on the tab, plain, with one thing to undo.
  assert.equal(s.tab.connections.length, 1);
  assert.equal(c.from, 'a');
  assert.equal(c.to, 'b');
  assert.equal(c.arrow, null);
  assert.equal(s.history.canUndo, true);
});

test('add refuses a self-connection and an absent item', () => {
  // Given a store with two items.
  const s = storeWithTwo();

  // When a self-connection and a connection to a ghost are added.
  // Then neither is made.
  assert.equal(add(s, 'a', 'a'), null);
  assert.equal(add(s, 'a', 'ghost'), null);
  assert.equal(s.tab.connections.length, 0);
});

test('undoing an add removes the connection, redo restores it', () => {
  // Given an added connection.
  const s = storeWithTwo();
  const c = add(s, 'a', 'b');

  // When undo, then redo.
  s.history.undo();
  const afterUndo = s.tab.connections.length;
  s.history.redo();

  // Then the connection is gone after undo and back after redo.
  assert.equal(afterUndo, 0);
  assert.deepEqual(ids(s), [c.id]);
});

test('remove takes the connection off and undo puts it back at its index', () => {
  // Given three connections.
  const s = storeWithTwo();
  const [c1] = [add(s, 'a', 'b')];
  const c2 = add(s, 'a', 'b');
  add(s, 'a', 'b');

  // When the middle one is removed.
  remove(s, c2.id);
  const afterRemove = ids(s);

  // Then it is gone, and undo restores it between its neighbours.
  assert.ok(!afterRemove.includes(c2.id));
  s.history.undo();
  assert.deepEqual(ids(s), [c1.id, c2.id, ids(s)[2]]);
});

test('style sets an arrow as one history entry and undo restores the default', () => {
  // Given a plain connection.
  const s = storeWithTwo();
  const c = add(s, 'a', 'b');

  // When its arrow is set to "to".
  style(s, c.id, 'arrow', 'to');
  const after = c.arrow;

  // Then the model carries it, and undo drops the field again.
  assert.equal(after, 'to');
  s.history.undo();
  assert.ok(!('arrow' in c));
});

test('style of the default width deletes the field so the key is not written', () => {
  // Given a connection with a thick line.
  const s = storeWithTwo();
  const c = add(s, 'a', 'b');
  style(s, c.id, 'width', 9);

  // When the width is set back to the default.
  style(s, c.id, 'width', 3);

  // Then the field is gone.
  assert.ok(!('width' in c));
});

test('style refuses an unknown field and a junk colour', () => {
  // Given a plain connection.
  const s = storeWithTwo();
  const c = add(s, 'a', 'b');

  // When an unknown field and a malformed colour are applied.
  // Then neither changes it.
  assert.equal(style(s, c.id, 'label', 'x'), false);
  assert.equal(style(s, c.id, 'color', 'red'), false);
  assert.equal(c.color, null);
});

test('detachItems returns the removed connections and reattach puts them back in order', () => {
  // Given three connections on a tab.
  const s = storeWithTwo();
  const c1 = add(s, 'a', 'b'), c2 = add(s, 'a', 'b'), c3 = add(s, 'a', 'b');

  // When they are detached against item a, then reattached.
  const removed = detachItems(s.tab, new Set(['a']));
  const during = s.tab.connections.length;
  reattach(s.tab, removed);

  // Then all three were detached and came back in their original order.
  assert.equal(during, 0);
  assert.deepEqual(ids(s), [c1.id, c2.id, c3.id]);
});

test('attached lists only the connections touching the given ids', () => {
  // Given two connections, one touching item a.
  const s = storeWithTwo();
  const c = add(s, 'a', 'b');

  // When the connections attached to a are listed.
  // Then only that one is found.
  assert.deepEqual(attached(s.tab.connections, new Set(['a'])).map((x) => x.connection.id), [c.id]);
});
