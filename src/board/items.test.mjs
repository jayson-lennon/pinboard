// Unit tests for the board's pure item operations on the model: add, remove, duplicate,
// nudge, reorder. Each op records one history entry and leaves the DOM alone. A fake type
// (with a `copy` hook) stands in for a real one so these tests never load the registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../core/state.js';
import * as ops from './items.js';
import { convertInPlace } from '../core/items.js';

// An item-shaped object the ops accept: the type's normalize is what Store would run, but
// the ops only ever read id/x/y and push/splice — a plain object with an id is enough.
const item = (id, x = 0, y = 0, extra = {}) => ({ id, type: 'fake', src: 's', x, y, w: 100, h: 100, rotation: 0, ...extra });

// A store whose current tab holds the given items.
const storeWith = (...items) => {
  const s = new Store();
  s.tab.items.push(...items);
  return s;
};

// A type whose copy() regenerates an inner id, like the PDF's highlight ids.
// Like the real PDF hook, it leaves an item with no inner list alone.

// ---------- add ----------

test('add puts the item on the current tab', () => {
  // Given an empty store and an item
  const s = new Store();
  // When it is added
  ops.add(s, item('a'));
  // Then the tab holds it
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a']);
});

test('add gives an id-less item an id', () => {
  // Given an item with no id
  const s = new Store();
  // When it is added
  const r = ops.add(s, { type: 'fake', x: 0, y: 0 });
  // Then it has an id
  assert.ok(r.id);
});

test('add records a history entry', () => {
  // Given an empty store
  const s = new Store();
  // When an item is added
  ops.add(s, item('a'));
  // Then there is one thing to undo
  assert.equal(s.history.canUndo, true);
});

test('undoing an add removes the item', () => {
  // Given an added item
  const s = storeWith();
  ops.add(s, item('a'));
  // When undo is called
  s.history.undo();
  // Then the tab is empty
  assert.deepEqual(s.tab.items, []);
});

test('redoing an undone add puts it back', () => {
  // Given an added item that was undone
  const s = storeWith();
  ops.add(s, item('a'));
  s.history.undo();
  // When redo is called
  s.history.redo();
  // Then the item is back
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a']);
});

// ---------- remove ----------

test('remove takes the selected items off the tab', () => {
  // Given two items, one selected
  const s = storeWith(item('a'), item('b'));
  // When the selected one is removed
  ops.remove(s, new Set(['a']));
  // Then only the other remains
  assert.deepEqual(s.tab.items.map((i) => i.id), ['b']);
});

test('remove with nothing selected changes nothing', () => {
  // Given two items and an empty selection
  const s = storeWith(item('a'), item('b'));
  // When remove is called
  ops.remove(s, new Set());
  // Then both items remain
  assert.equal(s.tab.items.length, 2);
});

test('remove records a history entry', () => {
  // Given one item
  const s = storeWith(item('a'));
  // When it is removed
  ops.remove(s, new Set(['a']));
  // Then there is one thing to undo
  assert.equal(s.history.canUndo, true);
});

test('undoing a remove puts the items back', () => {
  // Given two removed items
  const s = storeWith(item('a'), item('b'));
  ops.remove(s, new Set(['a', 'b']));
  // When undo is called
  s.history.undo();
  // Then both are back
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'b']);
});

test('redoing a remove takes them away again', () => {
  // Given two removed items that were undone
  const s = storeWith(item('a'), item('b'));
  ops.remove(s, new Set(['a', 'b']));
  s.history.undo();
  // When redo is called
  s.history.redo();
  // Then the tab is empty
  assert.deepEqual(s.tab.items, []);
});

// ---------- duplicate ----------

test('duplicate copies each selected item', () => {
  // Given two items, both selected
  const s = storeWith(item('a'), item('b'));
  // When duplicated
  const copies = ops.duplicate(s, new Set(['a', 'b']));
  // Then the tab holds four items and two copies were returned
  assert.equal(s.tab.items.length, 4);
  assert.equal(copies.length, 2);
});

test('a duplicate gets a fresh id', () => {
  // Given one item
  const s = storeWith(item('a'));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then its id differs from the original's
  assert.notEqual(c.id, 'a');
});

test('a duplicate is offset by 24px so it can be seen', () => {
  // Given one item at (10, 20)
  const s = storeWith(item('a', 10, 20));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then the copy sits at (34, 44)
  assert.equal(c.x, 34);
  assert.equal(c.y, 44);
});

test('a duplicate carries the pinned flag, because the pin is a field of the item', () => {
  // Given one item whose filename chip is pinned
  const s = storeWith(item('a', 10, 20, { pinned: true }));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then the copy is pinned too
  assert.equal(c.pinned, true);
});

test('a duplicate of an unpinned item is unpinned', () => {
  // Given one item that is not pinned
  const s = storeWith(item('a', 10, 20, { pinned: false }));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then the copy is not pinned either
  assert.equal(c.pinned, false);
});

test('a duplicate carries the source import size unchanged, so its reset lands where the source’s would', () => {
  // Given one item that was resized away from its import size
  const s = storeWith(item('a', 10, 20, { w: 640, h: 320, importSize: { w: 320, h: 200 } }));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then the copy's import size is the source's, by value, not a shared reference
  assert.deepEqual(c.importSize, { w: 320, h: 200 });
  assert.notEqual(c.importSize, s.tab.items[0].importSize);
});

test('a duplicate of an item with no import size has none', () => {
  // Given one item from a board saved before import sizes existed
  const s = storeWith(item('a', 10, 20));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then the copy has no reset target either
  assert.equal('importSize' in c, false);
});

test('a duplicate does not mutate the original', () => {
  // Given one item at (10, 20)
  const s = storeWith(item('a', 10, 20));
  // When duplicated
  ops.duplicate(s, new Set(['a']));
  // Then the original is still at (10, 20)
  assert.equal(s.tab.items[0].x, 10);
  assert.equal(s.tab.items[0].y, 20);
});

test(`a type with a copy hook gets to regenerate inner ids (a PDF's highlights)`, () => {
  // Given a PDF item with two highlights whose ids must not be shared
  const hl = (id) => ({ id, pageIndex: 0, quadPoints: [0, 0, 1, 0, 1, 1, 0, 1], rect: [0, 0, 1, 1], rotation: 0, outlines: [], color: [255, 0, 0], opacity: 1, thickness: 1, deleted: false });
  const s = storeWith(item('a', 0, 0, { type: 'pdf', highlights: [hl('hl_1'), hl('hl_2')] }));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then every highlight on the copy has a fresh id
  const ids = c.highlights.map((h) => h.id);
  assert.ok(!ids.includes('hl_1') && !ids.includes('hl_2'));
});

test('a type without a copy hook is copied as-is', () => {
  // Given an image item (no copy hook) carrying extra data
  const s = storeWith(item('a', 0, 0, { type: 'image', inner: ['h1'] }));
  // When duplicated
  const [c] = ops.duplicate(s, new Set(['a']));
  // Then the extra data is carried over unchanged
  assert.deepEqual(c.inner, ['h1']);
});

test('duplicate records a history entry', () => {
  // Given one item
  const s = storeWith(item('a'));
  // When duplicated
  ops.duplicate(s, new Set(['a']));
  // Then there is one thing to undo
  assert.equal(s.history.canUndo, true);
});

test('undoing a duplicate removes the copy and leaves the original', () => {
  // Given a duplicated item
  const s = storeWith(item('a'));
  ops.duplicate(s, new Set(['a']));
  // When undo is called
  s.history.undo();
  // Then only the original remains
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a']);
});

// ---------- nudge ----------

test('nudge moves each selected item by the delta', () => {
  // Given one item at (0, 0)
  const s = storeWith(item('a'));
  // When nudged by (5, -3)
  ops.nudge(s, new Set(['a']), 5, -3);
  // Then it is at (5, -3)
  assert.equal(s.tab.items[0].x, 5);
  assert.equal(s.tab.items[0].y, -3);
});

test('nudge leaves unselected items alone', () => {
  // Given two items, one selected
  const s = storeWith(item('a'), item('b', 50, 50));
  // When the selected one is nudged
  ops.nudge(s, new Set(['a']), 10, 10);
  // Then the other has not moved
  assert.equal(s.tab.items[1].x, 50);
  assert.equal(s.tab.items[1].y, 50);
});

test('undoing a nudge restores the position', () => {
  // Given a nudged item
  const s = storeWith(item('a'));
  ops.nudge(s, new Set(['a']), 10, 10);
  // When undo is called
  s.history.undo();
  // Then it is back at the origin
  assert.equal(s.tab.items[0].x, 0);
  assert.equal(s.tab.items[0].y, 0);
});

test('redoing a nudge applies it again', () => {
  // Given a nudged item that was undone
  const s = storeWith(item('a'));
  ops.nudge(s, new Set(['a']), 10, 10);
  s.history.undo();
  // When redo is called
  s.history.redo();
  // Then it is at (10, 10) again
  assert.equal(s.tab.items[0].x, 10);
  assert.equal(s.tab.items[0].y, 10);
});

test('nudge with nothing selected records no history', () => {
  // Given an item and an empty selection
  const s = storeWith(item('a'));
  // When nudge is called
  ops.nudge(s, new Set(), 10, 10);
  // Then nothing is undoable
  assert.equal(s.history.canUndo, false);
});

// ---------- reorder ----------

test('reorder forward swaps an item with the one above it', () => {
  // Given three items in order a, b, c
  const s = storeWith(item('a'), item('b'), item('c'));
  // When b is brought forward
  ops.reorder(s, new Set(['b']), 1);
  // Then the order is a, c, b
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'c', 'b']);
});

test('reorder backward swaps an item with the one below it', () => {
  // Given three items in order a, b, c
  const s = storeWith(item('a'), item('b'), item('c'));
  // When b is sent backward
  ops.reorder(s, new Set(['b']), -1);
  // Then the order is b, a, c
  assert.deepEqual(s.tab.items.map((i) => i.id), ['b', 'a', 'c']);
});

test('reorder at the top returns false and changes nothing', () => {
  // Given three items
  const s = storeWith(item('a'), item('b'), item('c'));
  // When c is brought forward
  const r = ops.reorder(s, new Set(['c']), 1);
  // Then it reports false and the order is unchanged
  assert.equal(r, false);
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'b', 'c']);
});

test('reorder at the bottom returns false and changes nothing', () => {
  // Given three items
  const s = storeWith(item('a'), item('b'), item('c'));
  // When a is sent backward
  const r = ops.reorder(s, new Set(['a']), -1);
  // Then it reports false and the order is unchanged
  assert.equal(r, false);
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'b', 'c']);
});

test('reorder of an unknown id returns false', () => {
  // Given three items
  const s = storeWith(item('a'), item('b'), item('c'));
  // When an id not on the board is reordered
  const r = ops.reorder(s, new Set(['zzz']), 1);
  // Then it reports false
  assert.equal(r, false);
});

// ---------- reorder across the two layers ----------
// Paint order is an order WITHIN a layer. The layers are never shown together, so an item's
// partner is the nearest item on its own layer, never an invisible one on the other.

test('reorder forward skips an item on the other layer and moves past it', () => {
  // Given the canvas holding a and c, with a notes item between them in the array
  const s = storeWith(item('a'), item('n', 0, 0, { notes: true }), item('c'));
  // When a is brought forward
  ops.reorder(s, new Set(['a']), 1);
  // Then a moved above c, the next item on its layer: it was lifted past c, and the notes
  // item between them in the array moved up one slot toward where a came from
  assert.deepEqual(s.tab.items.map((i) => i.id), ['n', 'c', 'a']);
  // And every item is still on the layer it was created on
  assert.deepEqual(s.tab.items.map((i) => i.notes === true), [true, false, false]);
});

test('reorder backward on the speaker notes layer moves a notes item below another notes item', () => {
  // Given a canvas item above two notes items in the array
  const s = storeWith(item('c'), item('n1', 0, 0, { notes: true }), item('n2', 0, 0, { notes: true }));
  // When n2 is sent backward
  ops.reorder(s, new Set(['n2']), -1);
  // Then n2 moved below its partner n1, and the canvas item above them did not move: it is
  // not between the two, on either layer
  assert.deepEqual(s.tab.items.map((i) => i.id), ['c', 'n2', 'n1']);
});

test('reorder of the only item on its layer returns false and records nothing', () => {
  // Given one canvas item and two notes items
  const s = storeWith(item('a'), item('n1', 0, 0, { notes: true }), item('n2', 0, 0, { notes: true }));
  // When the canvas item is brought forward
  const r = ops.reorder(s, new Set(['a']), 1);
  // Then there was nothing on its layer to pass, so nothing moved and nothing is undoable
  assert.equal(r, false);
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'n1', 'n2']);
  assert.equal(s.history.canUndo, false);
});

test('a cross-layer reorder is one history entry whose undo restores the order', () => {
  // Given the canvas holding a and c, with a notes item between them
  const s = storeWith(item('a'), item('n', 0, 0, { notes: true }), item('c'));
  ops.reorder(s, new Set(['a']), 1);
  // When it is undone, then redone
  s.history.undo();
  const undone = s.tab.items.map((i) => i.id);
  s.history.redo();
  // Then the first pass put the array back exactly, and the second moved a again
  assert.deepEqual(undone, ['a', 'n', 'c']);
  assert.deepEqual(s.tab.items.map((i) => i.id), ['n', 'c', 'a']);
});

test('reorder forward with a group moves every member one level and keeps their order', () => {
  // Given five items in order a, b, c, d, e with b and c selected
  const s = storeWith(item('a'), item('b'), item('c'), item('d'), item('e'));
  // When both are brought forward one level
  ops.reorder(s, new Set(['b', 'c']), 1);
  // Then they both sit one level higher and c is still above b
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'd', 'b', 'c', 'e']);
});

test('reorder backward with a group moves every member one level and keeps their order', () => {
  // Given five items in order a, b, c, d, e with c and d selected
  const s = storeWith(item('a'), item('b'), item('c'), item('d'), item('e'));
  // When both are sent backward one level
  ops.reorder(s, new Set(['c', 'd']), -1);
  // Then they both sit one level lower and c is still above d
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'c', 'd', 'b', 'e']);
});

test('a group reorder at the top leaves the block where it is and records nothing', () => {
  // Given five items in order a, b, c, d, e with d and e selected, e already topmost
  const s = storeWith(item('a'), item('b'), item('c'), item('d'), item('e'));
  // When the group is brought forward
  ops.reorder(s, new Set(['d', 'e']), 1);
  // Then nothing moved and nothing is undoable
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(s.history.canUndo, false);
});

test('a group reorder records exactly one history entry, and its undo restores the order', () => {
  // Given five items with b and c selected
  const s = storeWith(item('a'), item('b'), item('c'), item('d'), item('e'));
  // When the group is brought forward and then undone
  ops.reorder(s, new Set(['b', 'c']), 1);
  assert.equal(s.history.stack.length, 1);
  s.history.undo();
  // Then every member is back in its original place in one step
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'b', 'c', 'd', 'e']);
});

test('reorder with a mixed group and single item keeps non-members in place', () => {
  // Given five items with a and c selected (non-contiguous)
  const s = storeWith(item('a'), item('b'), item('c'), item('d'), item('e'));
  // When the group is brought forward one level
  ops.reorder(s, new Set(['a', 'c']), 1);
  // Then only the members moved up one level each, over their unselected neighbours
  assert.deepEqual(s.tab.items.map((i) => i.id), ['b', 'a', 'd', 'c', 'e']);
});

test('undoing a reorder restores the order', () => {
  // Given a reordered pair
  const s = storeWith(item('a'), item('b'));
  ops.reorder(s, new Set(['b']), -1);
  // When undo is called
  s.history.undo();
  // Then the order is a, b again
  assert.deepEqual(s.tab.items.map((i) => i.id), ['a', 'b']);
});

// ---------- a captured item and the add entry ----------

test('an item converted in place after add is undone and redone as the captured item', () => {
  // Given a link added to the tab, then captured — rewritten in place into an html item
  const s = new Store();
  const placed = ops.add(s, item('k', 120, 80, { type: 'link', src: 'https://example.com/p' }));
  convertInPlace(placed, 'html', 'pins/p.html', { w: 960, h: 640 });
  assert.equal(s.tab.items[0].type, 'html');
  // When the paste is undone
  s.history.undo();
  // Then the item is gone, and the stack holds only the add — the capture made no entry
  assert.equal(s.tab.items.length, 0);
  assert.equal(s.history.stack.length, 1);
  // And when redone, it comes back as the captured html item, at the same corner
  s.history.redo();
  assert.equal(s.tab.items.length, 1);
  assert.equal(s.tab.items[0].type, 'html');
  assert.equal(s.tab.items[0].src, 'pins/p.html');
  assert.equal(s.tab.items[0].x, 120);
  assert.equal(s.tab.items[0].y, 80);
});

// ---------- remove: connections go with their items ----------

test('deleting an item takes its connections in the same undo entry', () => {
  // Given two items and a connection between them.
  const s = storeWith(item('a'), item('b'));
  s.tab.connections.push({ id: 'c', from: 'a', to: 'b', arrow: null, color: null, width: 3 });

  // When item a is deleted and then undone.
  ops.remove(s, new Set(['a']));
  const afterDelete = s.tab.connections.length;
  s.history.undo();

  // Then the connection went with the item, and one undo restored both.
  assert.equal(afterDelete, 0);
  assert.equal(s.tab.connections.length, 1);
  assert.ok(s.tab.items.some((i) => i.id === 'a'));
});
