// Unit tests for the pure board model: normalization, serialization, history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  History, Store, clampScale, emptyBoard, makeTab, normalize, normalizeItem, normalizeStroke, serialize,
} from '../src/state.js';

test('emptyBoard has one tab and a default rail side', () => {
  const b = emptyBoard();
  assert.equal(b.tabs.length, 1);
  assert.equal(b.railSide, 'right');
  assert.equal(b.currentTab, 0);
  assert.deepEqual(b.tabs[0].camera, { x: 0, y: 0, scale: 1 });
  assert.equal(emptyBoard('left').railSide, 'left');
});

test('clampScale bounds zoom', () => {
  assert.equal(clampScale(0.0001), 0.05);
  assert.equal(clampScale(100), 32);
  assert.equal(clampScale(2), 2);
  assert.equal(clampScale(NaN), 1);
  assert.equal(clampScale(undefined), 1);
});

test('normalize tolerates junk and missing fields', () => {
  const n = normalize(null);
  assert.equal(n.tabs.length, 1);
  const n2 = normalize({ tabs: [], currentTab: 7, railSide: 'sideways' });
  assert.equal(n2.tabs.length, 1);
  assert.equal(n2.currentTab, 0);
  assert.equal(n2.railSide, 'right');
});

test('normalizeItem validates type and clamps numbers', () => {
  assert.equal(normalizeItem({ type: 'bogus' }), null);
  assert.equal(normalizeItem(null), null);
  const it = normalizeItem({ type: 'pdf', src: 'media/a.pdf', page: 2.7, w: -5, x: 'oops' });
  assert.equal(it.page, 2);
  assert.equal(it.w, 1);
  assert.equal(it.x, 0);
  assert.ok(it.id);
});

test('normalizeItem video marks: end before start is dropped', () => {
  const v = normalizeItem({ type: 'video', start: 10, end: 5 });
  assert.equal(v.start, 10);
  assert.equal(v.end, null);
  const v2 = normalizeItem({ type: 'video', start: 0, end: '' });
  assert.equal(v2.end, null);
});

test('normalizeStroke rejects unknown tools and <2 points', () => {
  assert.equal(normalizeStroke({ tool: 'spray', points: [[0, 0], [1, 1]] }), null);
  assert.equal(normalizeStroke({ tool: 'line', points: [0, 0] }), null);
  assert.equal(normalizeStroke({ tool: 'line', points: [0, 0, 1] }), null);   // odd length
  assert.equal(normalizeStroke({ tool: 'line', points: [0, 0, 'x', 1] }), null);
  assert.equal(normalizeStroke(null), null);
  const s = normalizeStroke({ tool: 'arrow', points: [[0, 0], [1, 1]], color: '#fff', width: 0.1 });
  assert.equal(s.width, 0.5);
});

test('normalizeStroke accepts both flat and pair-form points', () => {
  const a = normalizeStroke({ tool: 'line', points: [1, 2, 3, 4] });
  const b = normalizeStroke({ tool: 'line', points: [[1, 2], [3, 4]] });
  assert.deepEqual(a.points, [1, 2, 3, 4]);
  assert.deepEqual(b.points, [1, 2, 3, 4]);
});

test('serialize → normalize round-trips every field', () => {
  const b = emptyBoard('left');
  b.tabs[0].items.push({ id: 'a', type: 'pdf', src: 'media/a.pdf', x: 1, y: 2, w: 300, h: 400, rotation: 15, page: 4 });
  b.tabs[0].items.push({ id: 'b', type: 'video', src: 'media/b.mp4', x: 5, y: 6, w: 320, h: 180, rotation: 0, start: 1.5, end: 9 });
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#00ff00', width: 3, points: [1, 2, 3, 4, 5, 6] });
  b.tabs.push(makeTab('Second'));
  b.currentTab = 1;
  const back = normalize(JSON.parse(serialize(b)));
  assert.deepEqual(back, b);
});

test('serialize emits only persisted fields (no view state leaks)', () => {
  const b = emptyBoard();
  b.tabs[0].items.push({ id: 'a', type: 'image', src: 'media/a.png', x: 0, y: 0, w: 10, h: 10, rotation: 0, el: '<div>', foo: 1 });
  const o = JSON.parse(serialize(b));
  assert.deepEqual(Object.keys(o.tabs[0].items[0]).sort(), ['h', 'id', 'rotation', 'src', 'type', 'w', 'x', 'y']);
});

test('History: undo/redo ordering, branch discard, limits', () => {
  const h = new History(3);
  let v = 0;
  const cmd = (n) => ({ label: n, undo: () => { v -= 1; }, redo: () => { v += 1; } });
  assert.equal(h.undo(), false);
  h.push(cmd('a')); v = 1;
  h.push(cmd('b')); v = 2;
  assert.equal(h.undo(), true); assert.equal(v, 1);
  assert.equal(h.redo(), true); assert.equal(v, 2);
  h.undo(); h.undo(); assert.equal(v, 0);
  assert.equal(h.canUndo, false);
  assert.equal(h.canRedo, true);
  h.push(cmd('c')); v = 1;              // branching discards 'b'; stack is ['c']
  assert.equal(h.canRedo, false);
  h.push(cmd('d')); v = 2; h.push(cmd('e')); v = 3;
  assert.deepEqual(h.stack.map((c) => c.label), ['c', 'd', 'e']);  // at limit, nothing dropped yet
  h.push(cmd('f')); v = 4;
  assert.deepEqual(h.stack.map((c) => c.label), ['d', 'e', 'f']);  // limit 3 drops 'c'
  assert.equal(h.index, 2);
  h.clear();
  assert.equal(h.canUndo, false);
});

test('Store: commit applies, records, emits, and history undoes in reverse', () => {
  const s = new Store();
  const seen = [];
  s.on((kind, extra) => seen.push([kind, extra.label]));
  let n = 0;
  s.commit('add', () => { n += 1; }, () => { n -= 1; });
  s.commit('move', () => { n += 10; }, () => { n -= 10; });
  assert.equal(n, 11);
  assert.equal(seen.length, 2);
  assert.equal(seen[1][1], 'move');
  s.history.undo(); assert.equal(n, 1);
  s.history.undo(); assert.equal(n, 0);
  assert.equal(s.dirty, true);
});

test('Store.tab returns the current tab and normalizes on construction', () => {
  const s = new Store({ tabs: [{ name: 'X' }], currentTab: 0 });
  assert.equal(s.tab.name, 'X');
  assert.ok(s.tab.id);
  assert.equal(s.tab.items.length, 0);
});
