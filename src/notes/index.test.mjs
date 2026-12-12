// The notes slice's controller, for what the unit tier can see without a browser: the layer
// is off at construction, a toggle is published through the HOST and never through the store,
// and so it marks nothing dirty, schedules no save and pushes no history entry. Where the
// overlay sits in the stack, what it tints, and that input reaches it are the e2e tier's.
//
// The controller touches `document`, so each test installs a minimal fake (an #board that
// collects its children) and restores the real global after. The host is duck-typed with the
// real model: a real Host would be a slice→app import, which the architecture checker
// rejects even in a test file — but a real Store is core, and it is what proves the invariant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../core/state.js';
import { Notes } from './index.js';

function fakeEl() {
  return { className: '', id: '', hidden: false, children: [], parent: null, appendChild(c) { c.parent = this; this.children.push(c); } };
}

// A Notes over a fake #board and a duck-typed host that records what it is asked. The store
// is real and records every emit.
function rig() {
  const saved = globalThis.document;
  const board = fakeEl();
  globalThis.document = { getElementById: (id) => (id === 'board' ? board : null), createElement: fakeEl };
  const store = new Store();
  const emitted = [];
  store.on((kind) => emitted.push(kind));
  const cells = new Map();
  const layers = [];
  const host = { store: () => store, registerCell: (k, v) => cells.set(k, v), setLayer: (v) => layers.push(!!v) };
  const notes = new Notes(host);
  return { notes, board, cells, layers, emitted, store, restore: () => { globalThis.document = saved; } };
}

const overlays = (board) => board.children.filter((c) => c.className === 'notes-overlay');

test('the layer is off at construction, its overlay is hidden, and it is inside #board', () => {
  // Given a freshly activated notes slice
  const r = rig();
  try {
    // When its state is read
    const overlay = overlays(r.board);
    // Then the layer is not showing, exactly one overlay exists inside #board and it is hidden
    assert.equal(r.notes.showing, false);
    assert.equal(overlay.length, 1);
    assert.equal(overlay[0].hidden, true);
    // And the overlay holds the two layers other slices fill — the connections anchor and
    // the notes item layer — so all of the speaker notes layer shows and hides as one subtree
    assert.equal(overlay[0].children.length, 2);
    assert.equal(overlay[0].children[0].id, 'notes-connection-layer');
    assert.equal(overlay[0].children[1].id, 'notes-item-layer');
  } finally { r.restore(); }
});

test('the layer is published through the host at construction and on every toggle', () => {
  // Given a notes slice, whose first publish already happened
  const r = rig();
  try {
    assert.deepEqual(r.layers, [false]);
    // When the layer is toggled on, then off
    r.notes.toggle();
    r.notes.toggle();
    // Then the host was told each new value, in order
    assert.deepEqual(r.layers, [false, true, false]);
    // And the overlay's hidden flag follows
    assert.equal(overlays(r.board)[0].hidden, true);
    r.notes.toggle();
    assert.equal(overlays(r.board)[0].hidden, false);
  } finally { r.restore(); }
});

test('toggling the layer emits nothing on the store and pushes no history entry', () => {
  // Given a notes slice over a real store that records every emit
  const r = rig();
  try {
    // When the layer is toggled on and off several times
    r.notes.toggle(); r.notes.toggle(); r.notes.toggle();
    // Then nothing was emitted — so nothing is marked dirty and no save is scheduled —
    assert.deepEqual(r.emitted, []);
    // And nothing is undoable
    assert.equal(r.store.dirty, false);
    assert.equal(r.store.history.canUndo, false);
  } finally { r.restore(); }
});

test('the layer flag is published as a cell that reads the live value', () => {
  // Given the cell the slice registered
  const r = rig();
  try {
    const cell = r.cells.get('layer');
    // When the layer is toggled and the cell is read each time
    const before = cell.get();
    r.notes.toggle();
    const after = cell.get();
    // Then it is a getter over the live flag, not a snapshot taken at registration
    assert.deepEqual([before, after], [false, true]);
  } finally { r.restore(); }
});

test('setting the layer to the value it already has publishes nothing', () => {
  // Given the layer off
  const r = rig();
  try {
    // When it is set to off again
    r.notes.setShowing(false);
    // Then the host was not told a second time
    assert.deepEqual(r.layers, [false]);
  } finally { r.restore(); }
});

test('the flag is board-wide: it is nowhere on the board the store saves', () => {
  // Given a store whose layer has been toggled on
  const r = rig();
  try {
    r.notes.toggle();
    // When the board the store would write is read back as text
    const text = JSON.stringify(r.store.board);
    // Then no field names the showing layer — it is never saved
    assert.equal(/notesShowing|showing|"layer"/.test(text), false);
  } finally { r.restore(); }
});
