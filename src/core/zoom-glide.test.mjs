// Unit tests for the zoom glide: the eased wheel zoom's pure maths. Every function takes
// `now` explicitly, so no clock is involved anywhere in this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zoomTarget, createGlide, extendGlide, sampleGlide, glideDone } from './zoom-glide.js';
import { Camera } from './camera.js';
import { MAX_SCALE, MIN_SCALE } from './state.js';

const near = (a, b) => Math.abs(a - b) < 1e-9;
const nearCam = (a, b) => near(a.x, b.x) && near(a.y, b.y) && near(a.scale, b.scale);

// ---------- zoomTarget ----------

test('zoomTarget agrees with Camera.zoomAt without mutating the camera', () => {
  // Given a panned camera and a zoom by 1.5 at a screen point
  const from = { x: 100, y: 200, scale: 1.75 };
  const clone = new Camera(from);
  // When zoomAt runs on the clone and zoomTarget on the original
  clone.zoomAt(640, 400, 1.5);
  const target = zoomTarget(from, 640, 400, 1.5);
  // Then both give the same camera, and the original is untouched
  assert.deepEqual(target, clone.serialize());
  assert.deepEqual(from, { x: 100, y: 200, scale: 1.75 });
});

test('zoomTarget clamps the result to MAX_SCALE exactly', () => {
  // Given a camera at scale 30
  const from = { x: 0, y: 0, scale: 30 };
  // When it zooms by 2
  const target = zoomTarget(from, 10, 10, 2);
  // Then the scale is MAX_SCALE, not 60
  assert.equal(target.scale, MAX_SCALE);
});

// ---------- createGlide ----------

test('a glide lands exactly on its target when its duration has passed', () => {
  // Given a glide from scale 1 by 1.2 over 150ms
  const cam = { x: 0, y: 0, scale: 1 };
  const g = createGlide(cam, 640, 400, 1.2, 0, 150);
  // When it is sampled at the end of its duration and long after
  const end = sampleGlide(g, 150);
  const later = sampleGlide(g, 1000);
  // Then both are exactly the target
  const target = zoomTarget(cam, 640, 400, 1.2);
  assert.deepEqual(end, target);
  assert.deepEqual(later, target);
});

test('a glide keeps the board point under the anchor fixed on every frame', () => {
  // Given a glide from a panned camera
  const cam = { x: 120, y: -80, scale: 0.8 };
  const g = createGlide(cam, 640, 400, 1.3, 0, 150);
  const underAnchor = new Camera(cam).toBoard(640, 400);
  // When it is sampled across its duration
  for (const t of [0, 17, 33, 50, 100, 149, 150]) {
    const s = sampleGlide(g, t);
    // Then the same board point is under the anchor at every frame
    const b = new Camera(s).toBoard(640, 400);
    assert.ok(near(b.x, underAnchor.x) && near(b.y, underAnchor.y), `anchor drifted at t=${t}`);
  }
});

test('a glide with duration 0 is not created', () => {
  // Given any camera and a non-zero factor
  const cam = { x: 0, y: 0, scale: 1 };
  // When a glide is requested with duration 0
  const g = createGlide(cam, 640, 400, 1.2, 0, 0);
  // Then there is no glide
  assert.equal(g, null);
});

test('a glide whose factor the clamp turns into no motion is not created', () => {
  // Given a camera already at MAX_SCALE
  const cam = { x: 0, y: 0, scale: MAX_SCALE };
  // When a glide zooms in by 2
  const g = createGlide(cam, 640, 400, 2, 0, 150);
  // Then there is no glide
  assert.equal(g, null);
});

test('a glide zooming out at MIN_SCALE is not created either', () => {
  // Given a camera already at MIN_SCALE
  const cam = { x: 0, y: 0, scale: MIN_SCALE };
  // When a glide zooms out by 0.5
  const g = createGlide(cam, 640, 400, 0.5, 0, 150);
  // Then there is no glide
  assert.equal(g, null);
});

// ---------- extendGlide ----------

test('extending a glide mid-leg ends at the product of the factors and starts where the screen is', () => {
  // Given a glide by 1.2, sampled at 50ms (the frame on screen) and extended by 1.3
  const cam = { x: 0, y: 0, scale: 1 };
  const g = createGlide(cam, 640, 400, 1.2, 0, 150);
  const live = sampleGlide(g, 50);
  const next = extendGlide(g, live, 640, 400, 1.3, 50, 150);
  // When the extension is sampled at its start and at its end
  const start = sampleGlide(next, 50);
  const end = sampleGlide(next, 200);
  // Then it starts exactly at the live frame (no jump) and ends at 1.2 × 1.3
  assert.ok(nearCam(start, live));
  assert.ok(near(end.scale, 1.2 * 1.3));
});

test('extending a glide restarts the clock from the notch', () => {
  // Given a glide extended at 50ms over 150ms
  const cam = { x: 0, y: 0, scale: 1 };
  const g = createGlide(cam, 640, 400, 1.2, 0, 150);
  const live = sampleGlide(g, 50);
  const next = extendGlide(g, live, 640, 400, 1.3, 50, 150);
  // When it is sampled one ms before the new duration ends, and at the end
  const before = sampleGlide(next, 199);
  const end = sampleGlide(next, 200);
  // Then it is not yet at the target at 199 and is exactly there at 200
  assert.ok(!nearCam(before, next.target));
  assert.deepEqual(end, next.target);
});

test('extending a glide with a new anchor keeps the new anchor fixed', () => {
  // Given a glide by 1.2 extended at 50ms around a different screen point
  const cam = { x: 0, y: 0, scale: 1 };
  const g = createGlide(cam, 640, 400, 1.2, 0, 150);
  const live = sampleGlide(g, 50);
  const next = extendGlide(g, live, 700, 300, 1.3, 50, 150);
  const underAnchor = new Camera(live).toBoard(700, 300);
  // When the extension is sampled mid-leg
  const s = sampleGlide(next, 120);
  // Then the board point under the NEW anchor is the one the live frame had there
  const b = new Camera(s).toBoard(700, 300);
  assert.ok(near(b.x, underAnchor.x) && near(b.y, underAnchor.y));
});

// ---------- glideDone ----------

test('glideDone is false one ms before the duration and true at it', () => {
  // Given a glide started at 0 over 150ms
  const g = createGlide({ x: 0, y: 0, scale: 1 }, 640, 400, 1.2, 0, 150);
  // When checked at 149 and at 150
  // Then it is not done at 149 and done at 150
  assert.equal(glideDone(g, 149), false);
  assert.equal(glideDone(g, 150), true);
});
