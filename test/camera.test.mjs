// Unit tests for the camera's coordinate mapping and zoom-at-point math.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Camera, cssTransform } from '../src/camera.js';
import { MAX_SCALE, MIN_SCALE } from '../src/state.js';

test('identity camera maps board == screen', () => {
  const c = new Camera();
  assert.deepEqual(c.toBoard(100, 50), { x: 100, y: 50 });
  assert.deepEqual(c.toScreen(100, 50), { x: 100, y: 50 });
});

test('toBoard and toScreen are inverse under pan + zoom', () => {
  const c = new Camera({ x: -320, y: 120, scale: 1.75 });
  const s = c.toScreen(40, 90);
  const b = c.toBoard(s.x, s.y);
  assert.ok(Math.abs(b.x - 40) < 1e-9 && Math.abs(b.y - 90) < 1e-9);
});

test('zoomAt keeps the board point under the cursor fixed on screen', () => {
  const c = new Camera({ x: 100, y: 200, scale: 1 });
  const sx = 640, sy = 400;
  const before = c.toBoard(sx, sy);
  c.zoomAt(sx, sy, 2);
  assert.equal(c.scale, 2);
  const after = c.toBoard(sx, sy);
  assert.ok(Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9);
  // and the screen position of that board point is unchanged
  const s = c.toScreen(before.x, before.y);
  assert.ok(Math.abs(s.x - sx) < 1e-9 && Math.abs(s.y - sy) < 1e-9);
});

test('zoomAt clamps to the model limits', () => {
  const c = new Camera();
  c.zoomAt(0, 0, 1e6);
  assert.equal(c.scale, MAX_SCALE);
  c.zoomAt(0, 0, 1e-9);
  assert.equal(c.scale, MIN_SCALE);
});

test('pan shifts the origin', () => {
  const c = new Camera();
  c.pan(10, -20);
  assert.deepEqual(c.serialize(), { x: 10, y: -20, scale: 1 });
});

test('constructor clamps a bad persisted scale', () => {
  assert.equal(new Camera({ x: 0, y: 0, scale: 0.0001 }).scale, MIN_SCALE);   // tiny → clamped
  assert.equal(new Camera({ x: 0, y: 0, scale: 999 }).scale, MAX_SCALE);      // huge → clamped
  assert.equal(new Camera({ x: 0, y: 0, scale: 0 }).scale, 1);                // zero/missing → reset
  assert.equal(new Camera({ x: 0, y: 0, scale: 'x' }).scale, 1);              // garbage → reset
});

test('cssTransform string is in translate-then-scale order', () => {
  assert.equal(cssTransform({ x: 1, y: 2, scale: 0.5 }), 'translate(1px, 2px) scale(0.5)');
});
