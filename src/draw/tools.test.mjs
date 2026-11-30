// The draw slice's pure geometry: Shift constraints, the too-small threshold, and the
// eraser's hit test. No DOM, no Konva — these run in Node beside the module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constrain, tooSmall, strokeHit, segDist } from './tools.js';

const angle = ([x0, y0, x1, y1]) => (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;

// ---------- constrain ----------

for (const tool of ['rect', 'ellipse']) {
  test(`Shift turns a ${tool} drag into a square anchored at its start`, () => {
    // Given a lopsided drag from (10, 10) to (110, 40)
    // When it is constrained
    const [x0, y0, x1, y1] = constrain(tool, [10, 10, 110, 40]);
    // Then width equals height and the start corner is unchanged
    assert.equal(x1 - x0, y1 - y0);
    assert.deepEqual([x0, y0], [10, 10]);
  });
}

test('a square constraint keeps the drag direction when the drag goes up and left', () => {
  // Given a drag from (100, 100) to (40, 70)
  // When it is constrained
  const [x0, y0, x1, y1] = constrain('rect', [100, 100, 40, 70]);
  // Then the square extends up and to the left, by the larger axis
  assert.deepEqual([x0, y0, x1, y1], [100, 100, 40, 40]);
});

for (const tool of ['line', 'arrow']) {
  test(`Shift snaps a ${tool} to the nearest 45° step`, () => {
    // Given a drag at roughly 30°
    // When it is constrained
    const pts = constrain(tool, [0, 0, 87, 50]);
    // Then the result is at exactly 45° and keeps the drag's length
    assert.ok(Math.abs(angle(pts) - 45) < 1e-9);
    assert.ok(Math.abs(Math.hypot(pts[2] - pts[0], pts[3] - pts[1]) - Math.hypot(87, 50)) < 1e-9);
  });
}

test('a drag already on a 0°, 45° or 90° line is left on its step at its length', () => {
  // Given three drags that are already on a step
  for (const pts of [[0, 0, 100, 0], [0, 0, 60, 60], [0, 0, 0, 80]]) {
    // When each is constrained
    const out = constrain('line', pts);
    // Then the angle and the length are unchanged (trig round-off aside)
    const close = (a, b) => Math.abs(a - b) < 1e-9;
    assert.ok(close(angle(out), angle(pts)));
    assert.ok(close(Math.hypot(out[2] - out[0], out[3] - out[1]), Math.hypot(pts[2] - pts[0], pts[3] - pts[1])));
  }
});

// ---------- tooSmall ----------

test('a shape whose points are 1 screen px apart is too small to keep', () => {
  // Given a rect drag 1px long at scale 1
  // When judged
  // Then it is too small
  assert.equal(tooSmall({ tool: 'rect', points: [0, 0, 1, 0] }, 1), true);
});

test('a shape whose points are 3 screen px apart is kept', () => {
  // Given a rect drag 3px long at scale 1
  // When judged
  // Then it is not too small
  assert.equal(tooSmall({ tool: 'rect', points: [0, 0, 3, 0] }, 1), false);
});

test('the too-small threshold is 2 SCREEN px, so at half zoom a 3 board-unit drag is too small', () => {
  // Given a 3-unit drag viewed at scale 0.5 (1.5 screen px)
  // When judged
  // Then it is too small
  assert.equal(tooSmall({ tool: 'line', points: [0, 0, 3, 0] }, 0.5), true);
});

test('a freehand with fewer than two points is too small; with two or more it is kept', () => {
  // Given a one-point freehand and a two-point freehand
  // When each is judged
  // Then only the one-point stroke is too small
  assert.equal(tooSmall({ tool: 'freehand', points: [5, 5, 5, 5] }, 1), false);
  assert.equal(tooSmall({ tool: 'freehand', points: [5, 5] }, 1), true);
});

// ---------- strokeHit ----------

test('the eraser hits a rect on its edge but not inside it', () => {
  // Given a rect from (0,0) to (100,50)
  const s = { tool: 'rect', points: [0, 0, 100, 50] };
  // When a point on the top edge and a point in the interior are tested
  // Then only the edge is a hit
  assert.equal(strokeHit(s, { x: 50, y: 0 }, 4), true);
  assert.equal(strokeHit(s, { x: 50, y: 25 }, 4), false);
});

test('the eraser hits an ellipse on its rim but not at its centre', () => {
  // Given an ellipse spanning (0,0) to (100,50): centre (50,25), radii (50,25)
  const s = { tool: 'ellipse', points: [0, 0, 100, 50] };
  // When a rim point and the centre are tested
  // Then only the rim is a hit
  assert.equal(strokeHit(s, { x: 100, y: 25 }, 4), true);
  assert.equal(strokeHit(s, { x: 50, y: 25 }, 4), false);
});

test('the eraser hits a polyline anywhere along a segment, not only at its vertices', () => {
  // Given a freehand with one segment from (0,0) to (100,0)
  const s = { tool: 'freehand', points: [0, 0, 100, 0] };
  // When a point 2 units above the segment's middle is tested
  // Then it is a hit, and a point 20 units above is not
  assert.equal(strokeHit(s, { x: 50, y: 2 }, 4), true);
  assert.equal(strokeHit(s, { x: 50, y: 20 }, 4), false);
});

test('a point far from every stroke is not a hit', () => {
  // Given a line at the origin
  // When a point 500 units away is tested
  // Then it is not a hit
  assert.equal(strokeHit({ tool: 'line', points: [0, 0, 10, 0] }, { x: 500, y: 500 }, 4), false);
});

// ---------- segDist ----------

test('segDist is the distance to the closest point of the segment, clamped to its ends', () => {
  // Given the segment from (0,0) to (10,0)
  // When a point beyond the end and a point beside the middle are measured
  // Then the first measures to the endpoint and the second to its perpendicular foot
  assert.equal(segDist(20, 0, 0, 0, 10, 0), 10);
  assert.equal(segDist(5, 3, 0, 0, 10, 0), 3);
});

test('segDist to a zero-length segment is the distance to its single point', () => {
  // Given a degenerate segment at (3,4)
  // When the origin is measured
  // Then the distance is 5
  assert.equal(segDist(0, 0, 3, 4, 3, 4), 5);
});
