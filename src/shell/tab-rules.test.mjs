// The shell's tab rules: where a new tab lands, how a drop is resolved, and how the current
// tab survives a reorder. Pure — builds real boards from core and asserts on the model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyBoard, makeTab } from '../core/state.js';
import { insertIndex, nextTabName, insertTab, dropIndex, moveTab, uniqueTabName } from './tab-rules.js';

// A board whose tabs are named A, B, C in order, with `current` selected.
const board = (current = 0) => {
  const b = emptyBoard();
  b.tabs = [makeTab('A'), makeTab('B'), makeTab('C')];
  b.currentTab = current;
  return b;
};
const names = (b) => b.tabs.map((t) => t.name);

// ---------- insert ----------

test('a new tab is inserted right after the current one, not at the end', () => {
  // Given a board on the first tab
  const b = board(0);
  // When a tab is inserted
  insertTab(b);
  // Then it lands at index 1 and the board has four tabs
  assert.equal(names(b).join(','), 'A,Tab 4,B,C');
  assert.equal(b.tabs.length, 4);
});

test('a new tab is inserted after the current one even when the current tab is in the middle', () => {
  // Given a board on the second tab
  const b = board(1);
  // When a tab is inserted
  insertTab(b);
  // Then it lands at index 2
  assert.equal(names(b).join(','), 'A,B,Tab 4,C');
});

test('the insert index is currentTab + 1 and the name is Tab <count + 1>', () => {
  // Given a three-tab board on the last tab
  const b = board(2);
  // When the index and name are computed
  // Then they are 3 and "Tab 4"
  assert.equal(insertIndex(b), 3);
  assert.equal(nextTabName(b), 'Tab 4');
});

// ---------- drop ----------

test('dropping tab C onto the top half of tab A moves it to the front', () => {
  // Given a three-tab board
  // When C (index 2) is dropped before A (index 0)
  // Then it lands at index 0
  assert.equal(dropIndex(2, 0, true), 0);
});

test('dropping tab C onto the bottom half of tab A moves it to index 1', () => {
  // Given a three-tab board
  // When C (index 2) is dropped after A (index 0)
  // Then the removal of C first shifts nothing before it, so it lands at index 1
  assert.equal(dropIndex(2, 0, false), 1);
});

test('dropping tab A before tab C lands at index 1, because removing A shifts C down one', () => {
  // Given a three-tab board
  // When A (index 0) is dropped before C (index 2)
  // Then it lands at index 1, not 2
  assert.equal(dropIndex(0, 2, true), 1);
});

test('dropping a tab onto its own top half is a no-op', () => {
  // Given a three-tab board
  // When B (index 1) is dropped before itself
  // Then the resolved index is its own, so nothing moves
  assert.equal(dropIndex(1, 1, true), 1);
});

// ---------- move ----------

test('moving a tab keeps the current tab current when the current tab is the one moved', () => {
  // Given a board on tab C
  const b = board(2);
  // When C is moved to the front
  moveTab(b, 2, 0);
  // Then C is first and still current
  assert.equal(names(b).join(','), 'C,A,B');
  assert.equal(b.currentTab, 0);
});

test('moving a tab keeps the current tab current when a different tab moves past it', () => {
  // Given a board on tab B
  const b = board(1);
  // When C is moved to the front
  moveTab(b, 2, 0);
  // Then B is now at index 2 and still current
  assert.equal(names(b).join(','), 'C,A,B');
  assert.equal(b.currentTab, 2);
});

// ---------- names ----------

test('a copied tab name is "<name> (copy)" when that is free', () => {
  // Given a board whose tabs are A, B, C
  // When A is copied
  // Then the copy is "A (copy)"
  assert.equal(uniqueTabName(board(), 'A (copy)'), 'A (copy)');
});

test('a copied tab name becomes "A (copy) 2" when "A (copy)" is already taken', () => {
  // Given a board that already has an "A (copy)"
  const b = board();
  b.tabs.push(makeTab('A (copy)'));
  // When A is copied again
  // Then the copy is "A (copy) 2" (the number is appended to the whole base)
  assert.equal(uniqueTabName(b, 'A (copy)'), 'A (copy) 2');
});

test('a copied tab name skips taken numbers: "A (copy)" and "A (copy) 2" taken gives "A (copy) 3"', () => {
  // Given a board that already has "A (copy)" and "A (copy) 2"
  const builder = board();
  builder.tabs.push(makeTab('A (copy)'), makeTab('A (copy) 2'));
  // When A is copied again
  // Then the copy is "A (copy) 3"
  assert.equal(uniqueTabName(builder, 'A (copy)'), 'A (copy) 3');
});
