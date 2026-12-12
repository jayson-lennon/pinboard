// Unit tests for the board's pure transform geometry: snapshot, proportional resize,
// rotation, the interact-modifier check, the item under a board point, the cascade offset for
// centre-placed items, the content bounds a recenter aims at, the import-size reset, and the
// screen-space rects that make an item's hit area (its box united with its toolbar).
// No DOM, no state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshot, resize, resizeMode, resizeWidth, topLeftCorner, anchorTopLeft, rotation, modifierHeld, itemAt, cascade, CASCADE_STEP, CASCADE_WRAP, contentBounds, resetSize, rectContains, rectsUnion, rectOfPoints, rectOfBox } from './geometry.js';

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

test('snapshot with extra keys carries the geometry and those fields', () => {
  // Given an item with a fontSize and an extra-keys list naming it.
  const it = { ...ITEM, fontSize: 20 };

  // When snapshotting with the extra keys.
  const s = snapshot(it, ['fontSize']);

  // Then the five transform fields and fontSize are present.
  assert.equal(s.fontSize, 20);
  assert.equal(Object.keys(s).length, 6);
  for (const k of ['x', 'y', 'w', 'h', 'rotation']) assert.equal(s[k], it[k]);
});

test('snapshot with extra keys is detached from the item', () => {
  // Given an item and a snapshot that carries an extra field.
  const it = { ...ITEM, fontSize: 20 };
  const s = snapshot(it, ['fontSize']);

  // When the item changes afterwards.
  it.fontSize = 40;
  it.x = 999;

  // Then the snapshot still holds the old values.
  assert.equal(s.fontSize, 20);
  assert.equal(s.x, ITEM.x);
});

test('snapshot with no extra keys is exactly the five transform fields', () => {
  // Given an item that happens to carry more fields.
  const it = { ...ITEM, fontSize: 20, text: 'x' };

  // When snapshotting without extra keys.
  const s = snapshot(it);

  // Then only the transform fields come back.
  assert.deepEqual(Object.keys(s), ['x', 'y', 'w', 'h', 'rotation']);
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

// ---------- resizeMode: Ctrl flips the default ----------

const MODE_CASES = [
  { name: 'Ctrl not held', ctrl: false, want: 'proportional' },
  { name: 'Ctrl held', ctrl: true, want: 'free' },
];

for (const c of MODE_CASES) {
  test(`resize mode is ${c.want} when ${c.name}`, () => {
    // Given ${c.name}.
    // When asking for the resize mode.
    const mode = resizeMode(c.ctrl);

    // Then it is ${c.want}.
    assert.equal(mode, c.want);
  });
}

// ---------- resize: free (width and height independent) ----------

test('a free resize grows the width and height by their own deltas', () => {
  // Given a 400×200 item and a +100, +10 drag on the se grip (which violates the 2:1 aspect)
  // When resized in free mode
  const r = resize(ITEM, 'se', 100, 10, 2, 'free');
  // Then width grows by 100 and height by 10 — the aspect is not enforced
  assert.equal(r.w, 500);
  assert.equal(r.h, 210);
  // And the origin does not move
  assert.equal(r.x, 100);
  assert.equal(r.y, 200);
});

// Each corner fixes the corner opposite it. The expected sizes are the same for every
// corner because the deltas are chosen to shrink by the same amount in each case; what
// differs is which x, y has to move to keep the far corner still.
const FREE_CORNERS = [
  { handle: 'se', dx: -100, dy: -50, x: 100, y: 200 },
  { handle: 'sw', dx: 100, dy: -50, x: 200, y: 200 },
  { handle: 'ne', dx: -100, dy: 50, x: 100, y: 250 },
  { handle: 'nw', dx: 100, dy: 50, x: 200, y: 250 },
];

for (const c of FREE_CORNERS) {
  test(`a free resize of the ${c.handle} grip shrinks both axes and keeps the opposite corner fixed`, () => {
    // Given a 400×200 item at (100, 200) and a shrink drag on the ${c.handle} grip
    // When resized in free mode
    const r = resize(ITEM, c.handle, c.dx, c.dy, 2, 'free');
    // Then the box is 300×150 with the corner opposite the grip unmoved
    assert.equal(r.w, 300);
    assert.equal(r.h, 150);
    assert.equal(r.x, c.x);
    assert.equal(r.y, c.y);
  });
}

test('a free resize floors each axis at 16px independently', () => {
  // Given a 400×200 item and a drag that collapses the width but grows the height
  // When resized in free mode
  const r = resize(ITEM, 'se', -10000, 40, 2, 'free');
  // Then the width stops at 16 while the height follows its own delta
  assert.equal(r.w, 16);
  assert.equal(r.h, 240);
});

test('a free resize does not mutate the item', () => {
  // Given an item
  // When resized in free mode
  resize(ITEM, 'se', 50, 25, 2, 'free');
  // Then the item is unchanged
  assert.deepEqual(snapshot(ITEM), { x: 100, y: 200, w: 400, h: 200, rotation: 30 });
});

// ---------- resizeWidth: the right-edge grip ----------

const BOX = { x: 100, y: 120, w: 320, h: 48, rotation: 0 };
// The world position of the box's left-edge midpoint under the CSS transform
// translate(x, y) rotate(θ) with transform-origin at the centre.
const leftMid = (b) => {
  const a = (b.rotation * Math.PI) / 180;
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  return { x: cx + (-b.w / 2) * Math.cos(a), y: cy + (-b.w / 2) * Math.sin(a) };
};
const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-9;

test('an un-rotated edge drag widens by the horizontal travel only', () => {
  // Given an un-rotated box and a pointer that moved 100 right and 40 down.
  // When computing the edge resize.
  const r = resizeWidth(BOX, { x: 420, y: 144 }, { x: 520, y: 184 });

  // Then the width grew by 100, the height and x, y are untouched.
  assert.equal(r.w, 420);
  assert.equal(r.h, 48);
  assert.equal(r.x, 100);
  assert.equal(r.y, 120);
});

test('an edge drag on a 90-degree box widens by the VERTICAL travel', () => {
  // Given a box rotated 90 degrees (its own x-axis points down the board) and a pointer that moved 60 down.
  // When computing the edge resize.
  const r = resizeWidth({ ...BOX, rotation: 90 }, { x: 100, y: 100 }, { x: 100, y: 160 });

  // Then the width grew by 60.
  assert.equal(r.w, 380);
});

test('an edge drag on a 45-degree box uses the travel projected on the box axis', () => {
  // Given a box rotated 45 degrees and a pointer that moved 100 right and 100 down.
  // When computing the edge resize.
  const r = resizeWidth({ ...BOX, rotation: 45 }, { x: 0, y: 0 }, { x: 100, y: 100 });

  // Then the width grew by the projection, 100·cos45 + 100·sin45 ≈ 141.42.
  assert.ok(Math.abs(r.w - (320 + Math.SQRT2 * 100)) < 1e-9);
});

test('an edge drag never shrinks the width below the minimum', () => {
  // Given a box 320 wide and a pointer dragged 500 back along its axis.
  // When computing the edge resize.
  const r = resizeWidth(BOX, { x: 420, y: 144 }, { x: -80, y: 144 });

  // Then the width clamps at 16.
  assert.equal(r.w, 16);
});

for (const deg of [0, 45, 90, 200]) {
  test(`an edge drag keeps the left edge still for a ${deg}-degree box`, () => {
    // Given a box rotated ${deg} degrees, and its left-edge midpoint.
    const b = { ...BOX, rotation: deg };
    const before = leftMid(b);

    // When widening it by 100 along its own axis.
    const a = (deg * Math.PI) / 180;
    const r = resizeWidth(b, { x: 0, y: 0 }, { x: 100 * Math.cos(a), y: 100 * Math.sin(a) });

    // Then the width grew by 100 and the left-edge midpoint has not moved (the result carries
    // no rotation of its own: the box keeps the one it had).
    assert.ok(Math.abs(r.w - 420) < 1e-9);
    assert.ok(near(leftMid({ ...r, rotation: deg }), before), `left edge moved: ${JSON.stringify(leftMid({ ...r, rotation: deg }))} vs ${JSON.stringify(before)}`);
  });
}

test('the edge resize leaves the height alone', () => {
  // Given a box 48 tall.
  // When resizing its edge by any amount.
  const r = resizeWidth(BOX, { x: 420, y: 144 }, { x: 520, y: 144 });

  // Then the height is still 48.
  assert.equal(r.h, 48);
});

const TL = (b) => { const a = (b.rotation * Math.PI) / 180; const cx = b.x + b.w / 2, cy = b.y + b.h / 2; return { x: cx + (-b.w / 2) * Math.cos(a) - (-b.h / 2) * Math.sin(a), y: cy + (-b.w / 2) * Math.sin(a) + (-b.h / 2) * Math.cos(a) }; };

test('anchorTopLeft keeps the top-left corner fixed when the height changes under rotation', () => {
  // Given a 45-degree box, its top-left corner, and a new height for the same width.
  const b = { x: 100, y: 100, w: 320, h: 251, rotation: 45 };
  const T = TL(b);

  // When the box grows to 351 tall and x, y are re-solved for the anchor.
  const r = anchorTopLeft({ ...b, h: 351 }, T);

  // Then the top-left corner has not moved, and the size and rotation are as given.
  assert.ok(near(TL(r), T));
  assert.equal(r.h, 351);
  assert.equal(r.w, 320);
  assert.equal(r.rotation, 45);
});

test('an un-rotated box re-anchored after a height change keeps x and y', () => {
  // Given an un-rotated box 48 tall and its top-left corner.
  const T = topLeftCorner(BOX);

  // When the box grows to 142 tall and x, y are re-solved.
  const r = anchorTopLeft({ ...BOX, h: 142 }, T);

  // Then x and y are the original ones: an un-rotated label grows downward from a fixed top.
  assert.ok(near({ x: r.x, y: r.y }, { x: 100, y: 120 }));
  assert.ok(near(T, { x: 100, y: 120 }));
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

// ---------- contentBounds ----------

test('contentBounds of one unrotated item is its box', () => {
  // Given a single item with no rotation
  const item = { x: 100, y: 200, w: 400, h: 150, rotation: 0 };
  // When the content bounds are computed
  const b = contentBounds([item]);
  // Then the box is exactly the item's x, y, w, h
  assert.deepEqual(b, { minX: 100, minY: 200, maxX: 500, maxY: 350 });
});

test('contentBounds of a rotated item keeps the item centre', () => {
  // Given a square item rotated 45 degrees
  const item = { x: 0, y: 0, w: 200, h: 200, rotation: 45 };
  // When the content bounds are computed
  const b = contentBounds([item]);
  // Then the box's centre is the item's centre
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  assert.ok(Math.abs(cx - 100) < 1e-9 && Math.abs(cy - 100) < 1e-9, `centre was (${cx}, ${cy})`);
});

test('contentBounds of an item rotated 90 degrees swaps width and height', () => {
  // Given a wide item rotated a quarter turn
  const item = { x: 0, y: 0, w: 400, h: 100, rotation: 90 };
  // When the content bounds are computed
  const b = contentBounds([item]);
  // Then the footprint is as tall as the box was wide and as wide as it was tall
  assert.ok(Math.abs((b.maxX - b.minX) - 100) < 1e-9 && Math.abs((b.maxY - b.minY) - 400) < 1e-9);
});

test('contentBounds spans two items far apart', () => {
  // Given one item near the origin and one far down-right
  const a = { x: 0, y: 0, w: 100, h: 100, rotation: 0 };
  const b = { x: 1000, y: 2000, w: 50, h: 50, rotation: 0 };
  // When the content bounds are computed
  const r = contentBounds([a, b]);
  // Then the box runs from the first item's top-left to the second item's bottom-right
  assert.deepEqual(r, { minX: 0, minY: 0, maxX: 1050, maxY: 2050 });
});

test('contentBounds of a stroke with no items is the stroke extents', () => {
  // Given a tab holding one stroke and no items
  const strokes = [{ id: 's1', tool: 'freehand', color: '#fff', width: 4, points: [10, 20, 30, 40, 25, 5] }];
  // When the content bounds are computed
  const b = contentBounds([], strokes);
  // Then the box is the min and max of the points
  assert.deepEqual(b, { minX: 10, minY: 5, maxX: 30, maxY: 40 });
});

test('contentBounds of an empty tab is null', () => {
  // Given no items and no strokes
  // When the content bounds are computed
  const b = contentBounds([], []);
  // Then there is no box
  assert.equal(b, null);
});

test('contentBounds skips an item whose position is not a number', () => {
  // Given a tab with one well-formed item and one with a NaN position
  const good = { x: 0, y: 0, w: 100, h: 100, rotation: 0 };
  const bad = { x: NaN, y: 0, w: 50, h: 50, rotation: 0 };
  // When the content bounds are computed
  const b = contentBounds([good, bad]);
  // Then the box covers only the well-formed item and nothing throws
  assert.deepEqual(b, { minX: 0, minY: 0, maxX: 100, maxY: 100 });
});

// ---------- resetSize ----------

test('resetSize restores the import box and keeps the top-left corner where it is', () => {
  // Given a resized, unrotated item whose top-left corner is at (100, 200)
  const it = { ...ITEM, rotation: 0, w: 640, h: 320, importSize: { w: 400, h: 200 } };
  // When the size is reset
  const r = resetSize(it);
  // Then the box is the import box, anchored at the same corner
  assert.deepEqual(r, { x: 100, y: 200, w: 400, h: 200 });
});

test('resetSize keeps the top-left corner fixed on a rotated item', () => {
  // Given a resized item rotated 30 degrees
  const it = { ...ITEM, w: 640, h: 320, importSize: { w: 400, h: 200 } };
  const corner = topLeftCorner(it);
  // When the size is reset
  const r = resetSize(it);
  // Then the import box's top-left corner lands on the old one (to floating-point noise)
  assert.equal(r.w, 400);
  assert.equal(r.h, 200);
  const after = topLeftCorner({ ...it, ...r });
  assert.ok(Math.abs(after.x - corner.x) < 1e-9 && Math.abs(after.y - corner.y) < 1e-9);
});

test('resetSize brings a label font back with the box', () => {
  // Given a label-like item with a font in its import size
  const it = { ...ITEM, rotation: 0, w: 640, h: 96, fontSize: 32, importSize: { w: 320, h: 48, fontSize: 16 } };
  // When the size is reset
  const r = resetSize(it);
  // Then the result carries the import font size as well as the box
  assert.equal(r.fontSize, 16);
  assert.equal(r.w, 320);
  assert.equal(r.h, 48);
});

test('resetSize returns null when the item has no import size', () => {
  // Given an item from a board saved before import sizes existed
  const it = { ...ITEM };
  // When the size is reset
  const r = resetSize(it);
  // Then there is nothing to apply
  assert.equal(r, null);
});

// ---------- itemAt ----------

test('itemAt resolves a point inside an unrotated item to that item', () => {
  // Given an unrotated item
  const it = { id: 'a', x: 100, y: 100, w: 200, h: 150, rotation: 0 };
  // When a point inside its box is tested
  const hit = itemAt([it], { x: 150, y: 150 });
  // Then the item is returned
  assert.equal(hit, it);
});

test('itemAt resolves a point outside every item to null', () => {
  // Given an unrotated item
  const it = { id: 'a', x: 100, y: 100, w: 200, h: 150, rotation: 0 };
  // When a point above and left of it is tested
  const hit = itemAt([it], { x: 50, y: 50 });
  // Then nothing is hit
  assert.equal(hit, null);
});

test('itemAt honours rotation about the item centre', () => {
  // Given a wide item turned 90 degrees: its centre is (300,150) and its footprint is
  // now x in [250,350], y in [-50,350] — tall and narrow
  const it = { id: 'a', x: 100, y: 100, w: 400, h: 100, rotation: 90 };
  // When a point inside the rotated footprint but below the unrotated box is tested
  const hit = itemAt([it], { x: 300, y: 300 });
  // Then the item is returned
  assert.equal(hit, it);
  // And a point inside the unrotated box but outside the rotated footprint misses
  assert.equal(itemAt([it], { x: 450, y: 150 }), null);
});

test('itemAt picks the topmost of two overlapping items', () => {
  // Given two items painted in array order, overlapping
  const under = { id: 'u', x: 100, y: 100, w: 200, h: 200, rotation: 0 };
  const over = { id: 'o', x: 200, y: 200, w: 200, h: 200, rotation: 0 };
  // When a point in the overlap is tested
  const hit = itemAt([under, over], { x: 250, y: 250 });
  // Then the later item, which paints on top, wins
  assert.equal(hit, over);
});

test('itemAt resolves null for an empty board', () => {
  // Given no items
  // When any point is tested
  const hit = itemAt([], { x: 10, y: 10 });
  // Then nothing is hit
  assert.equal(hit, null);
});

// ---------- screen rects: the interact hit area ----------

test('rectContains is true inside and on the edge of a rect, false outside', () => {
  // Given a rect and points inside, on its edge, and just outside it
  const r = { x0: 10, y0: 20, x1: 110, y1: 60 };
  // When the points are tested against it
  // Then inside and the edge are in; outside is out
  assert.equal(rectContains(r, { x: 50, y: 40 }), true);
  assert.equal(rectContains(r, { x: 10, y: 20 }), true);
  assert.equal(rectContains(r, { x: 110, y: 60 }), true);
  assert.equal(rectContains(r, { x: 9, y: 40 }), false);
  assert.equal(rectContains(r, { x: 50, y: 61 }), false);
});

test('rectContains is false for a missing rect or point', () => {
  // Given a rect check with one side missing
  // When the check is made
  // Then nothing is contained — never a throw
  assert.equal(rectContains(null, { x: 0, y: 0 }), false);
  assert.equal(rectContains({ x0: 0, y0: 0, x1: 1, y1: 1 }, null), false);
});

test('rectsUnion covers both rects and ignores a null or degenerate side', () => {
  // Given two overlapping rects, and a degenerate one measured before layout
  const a = { x0: 0, y0: 0, x1: 100, y1: 50 };
  const b = { x0: 60, y0: 30, x1: 140, y1: 90 };
  // When they are united
  const u = rectsUnion(a, b);
  // Then the result is the smallest rect covering both
  assert.deepEqual(u, { x0: 0, y0: 0, x1: 140, y1: 90 });
  // And a missing side yields the other, a degenerate side (measured before layout) counts as absent
  assert.deepEqual(rectsUnion(a, null), a);
  assert.deepEqual(rectsUnion(null, b), b);
  assert.deepEqual(rectsUnion(a, { x0: 300, y0: 10, x1: 200, y1: 20 }), a);
  assert.equal(rectsUnion(null, null), null);
});

test('rectOfPoints bounds a rotated item corners and is null for no points', () => {
  // Given the four corners of a 45-degree-rotated square
  // When they are bounded
  const r = rectOfPoints([{ x: 50, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 50 }]);
  // Then the rect is the axis-aligned box around them
  assert.deepEqual(r, { x0: 0, y0: 0, x1: 100, y1: 100 });
  // And no points means no rect
  assert.equal(rectOfPoints([]), null);
  assert.equal(rectOfPoints(null), null);
});

test('rectOfBox reads a DOMRect-shaped box and is null without area', () => {
  // Given a laid-out box and one measured before layout
  // When both are read
  // Then the first is a rect, the second is absent
  assert.deepEqual(rectOfBox({ left: 10, top: 20, right: 110, bottom: 60, width: 100, height: 40 }), { x0: 10, y0: 20, x1: 110, y1: 60 });
  assert.equal(rectOfBox({ left: 10, top: 20, right: 10, bottom: 60, width: 0, height: 40 }), null);
  assert.equal(rectOfBox(null), null);
});
