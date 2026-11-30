// Unit tests for the board's pure transform geometry: snapshot, proportional resize,
// rotation, the interact-modifier check, and the cascade offset for centre-placed items.
// No DOM, no state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshot, resize, rotation, modifierHeld, cascade, CASCADE_STEP, CASCADE_WRAP } from './geometry.js';

const ITEM = { id: 'a', type: 'x', src: 's', x: 100, y: 200, w: 400, h: 200, rotation: 30 };

// ---------- snapshot ----------

test('snapshot copies exactly the five transform fields', () => {
  // Given an item with extra fields
  // When it is snapshotted
  const s = snapshot(ITEM);
  // Then only x, y, w, h and rotation are present
  assert.deepEqual(s, { x: 100, y: 200, w: 400, h: 200, rotation: 30 });
});

test('snapshot is detached from the item', () => {
  // Given an item and its snapshot
  const s = snapshot(ITEM);
  // When the item moves
  ITEM.x = 999;
  // Then the snapshot still holds the old position
  assert.equal(s.x, 100);
  ITEM.x = 100;
});

// ---------- resize: proportional ----------

test('resizing the south-east corner grows the item by the drag', () => {
  // Given a 400×200 item and a +50, +25 drag on the se grip
  // When resized
  const r = resize(ITEM, 'se', 50, 25, 2);
  // Then the width grows by 50 and the height by 25 (the 2:1 aspect holds)
  assert.equal(r.w, 450);
  assert.equal(r.h, 225);
});

test('resizing keeps the aspect even when the drag violates it', () => {
  // Given a 2:1 item and a drag of +100, +0 on the se grip (which would be 500×200)
  // When resized
  const r = resize(ITEM, 'se', 100, 0, 2);
  // Then the aspect wins: 500×250
  assert.equal(r.w, 500);
  assert.equal(r.h, 250);
});

test('resizing the north-west grip keeps the opposite corner fixed', () => {
  // Given a 400×200 item at (100, 200)
  // When the nw grip is dragged by +40, +20 (shrinking)
  const r = resize(ITEM, 'nw', 40, 20, 2);
  // Then the se corner stays at (500, 400)
  assert.equal(r.x + r.w, 500);
  assert.equal(r.y + r.h, 400);
});

test('resizing the south-east grip keeps the north-west corner fixed', () => {
  // Given an item at (100, 200)
  // When the se grip is dragged
  const r = resize(ITEM, 'se', 40, 20, 2);
  // Then the origin does not move
  assert.equal(r.x, 100);
  assert.equal(r.y, 200);
});

test('a near-vertical drag still grows the item', () => {
  // Given a 400×200 item and a drag of +2, +40 (dominantly vertical)
  // When resized
  const r = resize(ITEM, 'se', 2, 40, 2);
  // Then the vertical axis drives the size: height +40, width +80
  assert.equal(r.h, 240);
  assert.equal(r.w, 480);
});

test('resize never shrinks an item below the minimum', () => {
  // Given a 400×200 item and a huge inward drag
  // When resized
  const r = resize(ITEM, 'se', -10000, -10000, 2);
  // Then the width is at least 16
  assert.ok(r.w >= 16);
});

test('resize does not mutate the item', () => {
  // Given an item
  // When resized
  resize(ITEM, 'se', 50, 25, 2);
  // Then the item is unchanged
  assert.deepEqual(snapshot(ITEM), { x: 100, y: 200, w: 400, h: 200, rotation: 30 });
});

// ---------- rotation ----------

// Screen coordinates: y grows DOWNWARD, so atan2 sweeps clockwise-positive. Right → down is +90°.
const CENTRE = { x: 300, y: 300 };
const RIGHT = { x: 400, y: 300 };
const DOWN = { x: 300, y: 400 };
const atAngle = (deg) => ({ x: CENTRE.x + 100 * Math.cos((deg * Math.PI) / 180), y: CENTRE.y + 100 * Math.sin((deg * Math.PI) / 180) });

test('a drag around the centre rotates by the swept angle', () => {
  // Given an item at rotation 0 and the pointer at 0° (right of centre)
  const start = { ...ITEM, rotation: 0 };
  // When the pointer sweeps a quarter turn clockwise to 90° (below centre)
  const r = rotation(start, RIGHT, DOWN, false);
  // Then the rotation is 90°
  assert.ok(Math.abs(r - 90) < 1e-9);
});

test('rotation adds to the starting rotation', () => {
  // Given an item already rotated 30°
  const start = { ...ITEM, rotation: 30 };
  // When the pointer sweeps 90° clockwise
  const r = rotation(start, RIGHT, DOWN, false);
  // Then the result is 120°
  assert.ok(Math.abs(r - 120) < 1e-9);
});

test('a counter-clockwise sweep rotates negatively', () => {
  // Given an item at rotation 0
  const start = { ...ITEM, rotation: 0 };
  // When the pointer sweeps 90° counter-clockwise (above centre)
  const r = rotation(start, RIGHT, atAngle(-90), false);
  // Then the rotation is -90°
  assert.ok(Math.abs(r + 90) < 1e-9);
});

test('Shift snaps rotation to 15° steps', () => {
  // Given an item at rotation 0
  const start = { ...ITEM, rotation: 0 };
  // When the pointer sweeps exactly 20° clockwise with Shift held
  const r = rotation(start, RIGHT, atAngle(20), true);
  // Then the result is 15°, not 20°
  assert.equal(r, 15);
});

test('without Shift rotation is not snapped', () => {
  // Given an item at rotation 0
  const start = { ...ITEM, rotation: 0 };
  // When the pointer sweeps exactly 20° clockwise without Shift
  const r = rotation(start, RIGHT, atAngle(20), false);
  // Then the result is 20°
  assert.ok(Math.abs(r - 20) < 1e-9);
});

test('Shift rounds a 22° sweep to the nearer step, 15°', () => {
  // Given an item at rotation 0
  const start = { ...ITEM, rotation: 0 };
  // When the pointer sweeps 22° with Shift held
  const r = rotation(start, RIGHT, atAngle(22), true);
  // Then the result is 15° — 22 is nearer to 15 than to 30
  assert.equal(r, 15);
});

test('Shift rounds a 23° sweep up to 30°', () => {
  // Given an item at rotation 0
  const start = { ...ITEM, rotation: 0 };
  // When the pointer sweeps 23° with Shift held
  const r = rotation(start, RIGHT, atAngle(23), true);
  // Then the result is 30° — past the half-step
  assert.equal(r, 30);
});

// ---------- modifierHeld ----------

test('the alt modifier is read from altKey', () => {
  // Given an event with altKey set
  // When checked against "alt"
  // Then it is held
  assert.equal(modifierHeld({ altKey: true }, 'alt'), true);
});

test('the ctrl modifier is read from ctrlKey', () => {
  // Given an event with ctrlKey set
  // When checked against "ctrl"
  // Then it is held
  assert.equal(modifierHeld({ ctrlKey: true }, 'ctrl'), true);
});

test('the shift modifier is read from shiftKey', () => {
  // Given an event with shiftKey set
  // When checked against "shift"
  // Then it is held
  assert.equal(modifierHeld({ shiftKey: true }, 'shift'), true);
});

test('the meta modifier is read from metaKey', () => {
  // Given an event with metaKey set
  // When checked against "meta"
  // Then it is held
  assert.equal(modifierHeld({ metaKey: true }, 'meta'), true);
});

test('a different modifier being held does not count', () => {
  // Given an event with ctrlKey set
  // When checked against "alt"
  // Then it is not held
  assert.equal(modifierHeld({ ctrlKey: true }, 'alt'), false);
});

test('no modifier held is false for every modifier', () => {
  // Given an event with no modifier flags
  const e = { altKey: false, ctrlKey: false, shiftKey: false, metaKey: false };
  // When checked against each modifier
  // Then none is held
  for (const m of ['alt', 'ctrl', 'shift', 'meta']) assert.equal(modifierHeld(e, m), false);
});

// ---------- cascade: where the n-th centre-placed item lands ----------

test('cascade: the first centre-placed item gets no offset', () => {
  // Given nothing has been placed yet.
  // When asking for the cascade offset.
  const c = cascade(0);

  // Then it is exactly the viewport centre.
  assert.deepEqual(c, { x: 0, y: 0 });
});

test('cascade: each further item steps down and right by CASCADE_STEP', () => {
  // Given three items already placed at the centre.
  // When asking for the fourth's offset.
  const c = cascade(3);

  // Then it is three steps down-right, so it does not sit on top of them.
  assert.deepEqual(c, { x: 3 * CASCADE_STEP, y: 3 * CASCADE_STEP });
});

test('cascade: the offset wraps after CASCADE_WRAP so it never walks off the screen', () => {
  // Given CASCADE_WRAP items already placed at the centre.
  // When asking for the next offset.
  const c = cascade(CASCADE_WRAP);

  // Then it is back at the centre.
  assert.deepEqual(c, { x: 0, y: 0 });
  // And the one after that is a single step again.
  assert.deepEqual(cascade(CASCADE_WRAP + 1), { x: CASCADE_STEP, y: CASCADE_STEP });
});

test('cascade: a negative count wraps instead of going up-left', () => {
  // Given a count below zero, which modulo alone would turn into a negative offset.
  // When asking for the cascade offset.
  const c = cascade(-1);

  // Then it is the last step before the wrap.
  assert.deepEqual(c, { x: (CASCADE_WRAP - 1) * CASCADE_STEP, y: (CASCADE_WRAP - 1) * CASCADE_STEP });
});
