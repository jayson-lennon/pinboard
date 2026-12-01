// Unit tests for the camera's coordinate mapping and zoom-at-point math.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Camera, cssTransform } from './camera.js';
import { MAX_SCALE, MIN_SCALE } from './state.js';

const near = (a, b) => Math.abs(a - b) < 1e-9;

// ---------- identity ----------

test('an identity camera maps a board point to the same screen point', () => {
  // Given a camera at the origin, scale 1
  const c = new Camera();
  // When (100, 50) is mapped to the screen
  // Then it is unchanged
  assert.deepEqual(c.toScreen(100, 50), { x: 100, y: 50 });
});

test('an identity camera maps a screen point to the same board point', () => {
  // Given a camera at the origin, scale 1
  const c = new Camera();
  // When (100, 50) is mapped to the board
  // Then it is unchanged
  assert.deepEqual(c.toBoard(100, 50), { x: 100, y: 50 });
});

// ---------- toBoard / toScreen ----------

test('toBoard undoes toScreen under pan and zoom', () => {
  // Given a camera panned and zoomed
  const c = new Camera({ x: -320, y: 120, scale: 1.75 });
  const s = c.toScreen(40, 90);
  // When that screen point is mapped back
  const b = c.toBoard(s.x, s.y);
  // Then the original board point is recovered
  assert.ok(near(b.x, 40) && near(b.y, 90));
});

// ---------- zoomAt ----------

test('zoomAt sets the new scale', () => {
  // Given a camera at scale 1
  const c = new Camera({ x: 100, y: 200, scale: 1 });
  // When zooming to 2 at a point
  c.zoomAt(640, 400, 2);
  // Then the scale is 2
  assert.equal(c.scale, 2);
});

test('zoomAt keeps the board point under the cursor fixed', () => {
  // Given a camera and a cursor position
  const c = new Camera({ x: 100, y: 200, scale: 1 });
  const before = c.toBoard(640, 400);
  // When zooming at that position
  c.zoomAt(640, 400, 2);
  // Then the same board point is still under the cursor
  const after = c.toBoard(640, 400);
  assert.ok(near(after.x, before.x) && near(after.y, before.y));
});

test('zoomAt leaves the screen position of the zoomed point unchanged', () => {
  // Given a camera and a board point under the cursor
  const c = new Camera({ x: 100, y: 200, scale: 1 });
  const p = c.toBoard(640, 400);
  // When zooming at the cursor
  c.zoomAt(640, 400, 2);
  // Then that board point still renders at the cursor
  const s = c.toScreen(p.x, p.y);
  assert.ok(near(s.x, 640) && near(s.y, 400));
});

test('zoomAt clamps a huge zoom to MAX_SCALE', () => {
  // Given an identity camera
  const c = new Camera();
  // When zooming to a million
  c.zoomAt(0, 0, 1e6);
  // Then the scale is MAX_SCALE
  assert.equal(c.scale, MAX_SCALE);
});

test('zoomAt clamps a tiny zoom to MIN_SCALE', () => {
  // Given an identity camera
  const c = new Camera();
  // When zooming to a billionth
  c.zoomAt(0, 0, 1e-9);
  // Then the scale is MIN_SCALE
  assert.equal(c.scale, MIN_SCALE);
});

// ---------- centerOn ----------

test('centerOn puts a board point at the centre of the viewport', () => {
  // Given a camera panned and zoomed away from the origin
  const c = new Camera({ x: -300, y: 120, scale: 2 });
  // When a board point is centred in a 1000 × 800 viewport
  c.centerOn(250, -75, 1000, 800);
  // Then that point maps to the viewport centre
  const s = c.toScreen(250, -75);
  assert.ok(near(s.x, 500) && near(s.y, 400), `point landed at (${s.x}, ${s.y})`);
});

test('centerOn leaves the scale unchanged', () => {
  // Given a camera at some scale
  const c = new Camera({ x: 0, y: 0, scale: 1.5 });
  // When a board point is centred
  c.centerOn(10, 20, 1000, 800);
  // Then the scale is still what it was
  assert.equal(c.scale, 1.5);
});

test('centerOn on an identity camera solves x and y directly', () => {
  // Given a camera at the origin, scale 1
  const c = new Camera();
  // When the board origin is centred in a 1000 × 800 viewport
  c.centerOn(0, 0, 1000, 800);
  // Then the camera sits at half the viewport
  assert.deepEqual(c.serialize(), { x: 500, y: 400, scale: 1 });
});

// ---------- pan ----------

test('pan shifts the origin', () => {
  // Given an identity camera
  const c = new Camera();
  // When panning by (10, -20)
  c.pan(10, -20);
  // Then the serialized camera carries that offset
  assert.deepEqual(c.serialize(), { x: 10, y: -20, scale: 1 });
});

// ---------- constructor clamps ----------

test('a persisted tiny scale is clamped to MIN_SCALE', () => {
  // Given a persisted scale of 0.0001
  // When the camera is constructed
  // Then the scale is MIN_SCALE
  assert.equal(new Camera({ x: 0, y: 0, scale: 0.0001 }).scale, MIN_SCALE);
});

test('a persisted huge scale is clamped to MAX_SCALE', () => {
  // Given a persisted scale of 999
  // When the camera is constructed
  // Then the scale is MAX_SCALE
  assert.equal(new Camera({ x: 0, y: 0, scale: 999 }).scale, MAX_SCALE);
});

test('a persisted zero scale resets to 1', () => {
  // Given a persisted scale of 0
  // When the camera is constructed
  // Then the scale is 1
  assert.equal(new Camera({ x: 0, y: 0, scale: 0 }).scale, 1);
});

test('a persisted garbage scale resets to 1', () => {
  // Given a persisted scale of "x"
  // When the camera is constructed
  // Then the scale is 1
  assert.equal(new Camera({ x: 0, y: 0, scale: 'x' }).scale, 1);
});

// ---------- cssTransform ----------

test('cssTransform is translate-then-scale', () => {
  // Given a camera at (1, 2), scale 0.5
  // When its CSS transform is rendered
  // Then it reads translate first, then scale
  assert.equal(cssTransform({ x: 1, y: 2, scale: 0.5 }), 'translate(1px, 2px) scale(0.5)');
});
