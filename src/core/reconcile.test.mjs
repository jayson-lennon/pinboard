// The in-place reconcile: what keeps its identity, what follows an incoming board, and what
// a view hung on an object keeps. Pure, so the unit tier proves it with the real model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyBoard, normalize, normalizeItem, serialize, Store } from './state.js';
import { reconcile } from './reconcile.js';

// A label fixture: the item type with no file, so a test needs nothing on disk.
const label = (id, text, extra = {}) => normalizeItem({ type: 'label', id, text, x: 0, y: 0, w: 100, h: 40, ...extra });

test('a board with the same shape is rewritten in place, keeping every object', () => {
  // Given a live board with one tab, one item and one stroke, each held by reference
  const board = normalize({ tabs: [{ id: 't1', name: 'One', items: [label('a', 'hi')], strokes: [{ id: 's1', tool: 'freehand', color: '#ff3b30', width: 4, points: [0, 0, 1, 1] }] }] });
  const tab = board.tabs[0];
  const item = tab.items[0];
  const stroke = tab.strokes[0];

  // When the leader\'s board arrives with the same ids and new values
  reconcile(board, { tabs: [{ id: 't1', name: 'Renamed', items: [label('a', 'bye', { x: 50 })], strokes: [{ id: 's1', tool: 'freehand', color: '#34c759', width: 8, points: [0, 0, 2, 2] }] }] });

  // Then it is the same board, tab, item and stroke, and each holds the new values
  assert.equal(board.tabs[0], tab);
  assert.equal(tab.items[0], item);
  assert.equal(tab.strokes[0], stroke);
  assert.deepEqual([tab.name, item.text, item.x, stroke.color, stroke.width], ['Renamed', 'bye', 50, '#34c759', 8]);
  // And the item array itself is the same array
  assert.equal(tab.items, board.tabs[0].items);
});

test('a tab added ahead of a held tab moves the held tab without replacing it', () => {
  // Given a live board with one tab, its tabs array held by reference
  const board = normalize({ tabs: [{ id: 't1', name: 'One', items: [] }] });
  const held = board.tabs[0];
  const tabs = board.tabs;

  // When the leader adds a tab BEFORE it
  reconcile(board, { tabs: [{ id: 't0', name: 'Zero', items: [] }, { id: 't1', name: 'One', items: [] }] });

  // Then the held tab is now second, and is still the same object
  assert.equal(board.tabs[1], held);
  // And the tabs array is the same array, so a closure over it sees the new tab
  assert.equal(board.tabs, tabs);
  assert.equal(tabs[0].id, 't0');
});

test('a removed item leaves the model and a new one arrives', () => {
  // Given a tab holding items a and b
  const board = normalize({ tabs: [{ id: 't1', items: [label('a', 'a'), label('b', 'b')] }] });
  const tab = board.tabs[0];

  // When the leader deletes a and adds c
  reconcile(board, { tabs: [{ id: 't1', items: [label('b', 'b'), label('c', 'c')] }] });

  // Then the tab holds b (the same object) and c, and a is gone
  assert.deepEqual(tab.items.map((i) => i.id), ['b', 'c']);
  assert.equal(tab.items[0].text, 'b');
});

test('a removed field disappears from the held object', () => {
  // Given a tab holding a notes-layer label
  const board = normalize({ tabs: [{ id: 't1', items: [label('a', 'a', { notes: true })] }] });
  const item = board.tabs[0].items[0];
  assert.equal(item.notes, true);

  // When the leader\'s board has the same item without the flag
  reconcile(board, { tabs: [{ id: 't1', items: [label('a', 'a')] }] });

  // Then the held item no longer carries it
  assert.equal('notes' in item, false);
});

test('a field a view hung on an item survives the merge', () => {
  // Given a held item with a transient a view added
  const board = normalize({ tabs: [{ id: 't1', items: [label('a', 'a')] }] });
  const item = board.tabs[0].items[0];
  item._stripJob = { path: 'pins/x-strip.jpg' };

  // When the board is reconciled
  reconcile(board, { tabs: [{ id: 't1', items: [label('a', 'changed')] }] });

  // Then the transient is still there
  assert.deepEqual(item._stripJob, { path: 'pins/x-strip.jpg' });
  assert.equal(item.text, 'changed');
});

test('the camera object is kept and its values follow the arrived board', () => {
  // Given a held tab with a camera a board slice holds
  const board = normalize({ tabs: [{ id: 't1', camera: { x: 1, y: 2, scale: 1 }, items: [] }] });
  const camera = board.tabs[0].camera;

  // When the leader\'s board has a moved camera
  reconcile(board, { tabs: [{ id: 't1', camera: { x: 30, y: 40, scale: 2 }, items: [] }] });

  // Then it is the same camera object, holding the new values
  assert.equal(board.tabs[0].camera, camera);
  assert.deepEqual(camera, { x: 30, y: 40, scale: 2 });
});

test('the board\'s own fields follow the arrived board, including the current tab', () => {
  // Given a board on tab 0 with the rail on the right
  const board = normalize({ railSide: 'right', tabs: [{ id: 't1', items: [] }, { id: 't2', items: [] }] });

  // When the leader\'s board is on tab 1 with the rail on the left and another theme
  reconcile(board, { railSide: 'left', theme: 'one-light', mode: 'light', currentTab: 1, tabs: [{ id: 't1', items: [] }, { id: 't2', items: [] }] });

  // Then the held board says so
  assert.deepEqual([board.railSide, board.theme, board.mode, board.currentTab], ['left', 'one-light', 'light', 1]);
});

test('an arrived board is read through normalize: an unknown type is dropped and junk falls back', () => {
  // Given an empty board
  const board = normalize(emptyBoard());

  // When the leader\'s board holds an item of a type this build does not know and a label with junk geometry
  reconcile(board, { tabs: [{ id: 't1', items: [{ id: 'x', type: 'hologram' }, label('a', 'a', { x: 'junk' })], strokes: [{ id: 's', tool: 'seismic', points: [0, 0, 1, 1] }] }] });

  // Then only the label is held, at the fallback position, and the stroke is gone
  const tab = board.tabs[0];
  assert.deepEqual(tab.items.map((i) => i.id), ['a']);
  assert.equal(tab.items[0].x, 0);
  assert.equal(tab.strokes.length, 0);
});

test('a connection is merged by id and a dropped endpoint drops the connection', () => {
  // Given a tab with two connected items
  const board = normalize({ tabs: [{ id: 't1', items: [label('a', 'a'), label('b', 'b')], connections: [{ id: 'c1', from: 'a', to: 'b' }] }] });
  const connection = board.tabs[0].connections[0];

  // When the leader recolours the connection
  reconcile(board, { tabs: [{ id: 't1', items: [label('a', 'a'), label('b', 'b')], connections: [{ id: 'c1', from: 'a', to: 'b', color: '#34c759' }] }] });

  // Then it is the same connection, recoloured
  assert.equal(board.tabs[0].connections[0], connection);
  assert.equal(connection.color, '#34c759');

  // And when the leader deletes item b, the connection goes with it
  reconcile(board, { tabs: [{ id: 't1', items: [label('a', 'a')], connections: [{ id: 'c1', from: 'a', to: 'b' }] }] });
  assert.equal(board.tabs[0].connections.length, 0);
});

test('a store over the board still serializes what was merged, with no leftover from before', () => {
  // Given a store holding a board with one label
  const store = new Store({ tabs: [{ id: 't1', name: 'Old', items: [label('a', 'old', { notes: true })], strokes: [] }] });

  // When a board arrives with the label moved onto the canvas and renamed text
  reconcile(store.board, { version: 3, railSide: 'right', theme: 'sonokai', mode: 'dark', currentTab: 0, tabs: [{ id: 't1', name: 'New', camera: { x: 0, y: 0, scale: 1 }, items: [label('a', 'new')], strokes: [] }] });

  // Then what the store would save is the arrived board, byte for byte
  assert.equal(serialize(store.board), serialize(normalize({ version: 3, railSide: 'right', theme: 'sonokai', mode: 'dark', currentTab: 0, tabs: [{ id: 't1', name: 'New', camera: { x: 0, y: 0, scale: 1 }, items: [label('a', 'new')], strokes: [] }] })));
});

test('a tab that is gone is dropped and the current tab index stays in range', () => {
  // Given a board on its second tab
  const board = normalize({ currentTab: 1, tabs: [{ id: 't1', items: [] }, { id: 't2', items: [] }] });

  // When the leader\'s board has only the first tab
  reconcile(board, { currentTab: 0, tabs: [{ id: 't1', items: [] }] });

  // Then the board holds one tab and is on it
  assert.deepEqual([board.tabs.length, board.currentTab], [1, 0]);
});
