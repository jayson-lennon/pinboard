// The notes slice's controller, for what the unit tier can see without a browser: the layer
// is off at construction, a toggle is told to the LAYER STACK and never to the store, and so
// it marks nothing dirty, schedules no save and pushes no history entry. Where a layer's
// element sits, what it tints, and that input reaches it are the e2e tier's.
//
// The controller touches no `document` — it builds nothing — so no fake is installed. The host
// is duck-typed with the real model: a real Host would be a slice→app import, which the
// architecture checker rejects even in a test file — but a real Store is core, and it is what
// proves the invariant. The stack is duck-typed too, and it records what it is asked: what
// reaches it is the whole of what a toggle does to the screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../core/state.js';
import { CANVAS, NOTES } from '../core/layers.js';
import { Notes } from './index.js';

// A Notes over a duck-typed host and a duck-typed stack, each recording what it is asked. The
// store is real and records every emit. `top` is what the stack would be showing, so the rig
// can answer `showing()` the way the real stack does.
function rig() {
  const store = new Store();
  const emitted = [];
  store.on((kind) => emitted.push(kind));
  const asked = [];
  let top = CANVAS;
  const layers = {
    all: [CANVAS, NOTES],
    showing: () => top,
    toggleTop: () => { asked.push('toggleTop'); top = top === CANVAS ? NOTES : CANVAS; },
  };
  const host = { store: () => store, cell: (k) => (k === 'layers' ? layers : undefined) };
  const notes = new Notes(host);
  return { notes, layers, asked, emitted, store };
}

test('the layer is off at construction', () => {
  // Given a freshly activated notes slice
  const r = rig();
  // When its state is read
  // Then the layer is not showing, and the stack was told nothing yet
  assert.equal(r.notes.showing, false);
  assert.deepEqual(r.asked, []);
});

test('a toggle is told to the layer stack, once per change', () => {
  // Given a notes slice
  const r = rig();
  // When the layer is toggled on, then off
  r.notes.toggle();
  r.notes.toggle();
  // Then the stack was told each change — and nothing else was asked of it, because a toggle
  // hides or shows one element and no other slice is told
  assert.deepEqual(r.asked, ['toggleTop', 'toggleTop']);
});

test('the flag the slice holds and the layer the stack shows agree after every toggle', () => {
  // Given a notes slice over a stack
  const r = rig();
  // When the layer is toggled on
  r.notes.toggle();
  // Then the slice's flag is on and the stack shows the speaker notes layer
  assert.equal(r.notes.showing, true);
  assert.equal(r.layers.showing(), NOTES);
  // And when it is toggled off, both say so together
  r.notes.toggle();
  assert.equal(r.notes.showing, false);
  assert.equal(r.layers.showing(), CANVAS);
});

test('toggling the layer emits nothing on the store and pushes no history entry', () => {
  // Given a notes slice over a real store that records every emit
  const r = rig();
  // When the layer is toggled on and off several times
  r.notes.toggle(); r.notes.toggle(); r.notes.toggle();
  // Then nothing was emitted — so nothing is marked dirty and no save is scheduled —
  assert.deepEqual(r.emitted, []);
  // And nothing is undoable
  assert.equal(r.store.dirty, false);
  assert.equal(r.store.history.canUndo, false);
});

test('setting the layer to the value it already has tells the stack nothing', () => {
  // Given the layer off
  const r = rig();
  // When it is set to off again
  r.notes.setShowing(false);
  // Then the stack was not told
  assert.deepEqual(r.asked, []);
});

test('the flag is board-wide: it is nowhere on the board the store saves', () => {
  // Given a store whose layer has been toggled on
  const r = rig();
  r.notes.toggle();
  // When the board the store would write is read back as text
  const text = JSON.stringify(r.store.board);
  // Then no field names the showing layer — it is never saved
  assert.equal(/showing|"layer"/.test(text), false);
});

test('a toggle with no layer stack behind the slice is an error, never a silent no-op', () => {
  // Given a notes slice whose host published no stack
  const notes = new Notes({ store: () => new Store(), cell: () => undefined });
  // When the layer is toggled
  // Then it throws — the flag and the screen are written together, so a missing stack must
  // not leave the flag saying one thing and the screen another
  assert.throws(() => notes.toggle(), /published no layer stack/);
  // And the flag was never moved: the throw comes first
  assert.equal(notes.showing, false);
});
