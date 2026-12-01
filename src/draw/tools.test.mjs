// The draw slice's pure geometry: Shift constraints, the too-small threshold, and the
// eraser's hit test. No DOM, no Konva — these run in Node beside the module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constrain, tooSmall, strokeHit, strokeHitSegment, segmentsIntersect, segDist } from './tools.js';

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

// ---------- strokeHitSegment ----------

test('a sweep that crosses a thin freehand hits it even when neither sample is near it', () => {
  // Given a 1-unit-wide freehand running vertically at x=500 and a sweep from (400,300) to (600,300) whose samples are 100 units away
  const s = { tool: 'freehand', points: [500, 0, 500, 1000] };
  // When the sweep segment is tested with a tolerance of 6
  // Then it is a hit, because the segment passes through the stroke between the two samples
  assert.equal(strokeHitSegment(s, { x: 400, y: 300 }, { x: 600, y: 300 }, 6), true);
});

test('a sweep far from every stroke is not a hit', () => {
  // Given a freehand at the origin and a sweep 500 units away
  const s = { tool: 'freehand', points: [0, 0, 100, 0] };
  // When the sweep segment is tested
  // Then it is not a hit
  assert.equal(strokeHitSegment(s, { x: 400, y: 500 }, { x: 600, y: 500 }, 6), false);
});

test('a sweep that grazes a rect\'s edge hits it; one entirely inside the rect does not', () => {
  // Given a rect from (0,0) to (100,50)
  const s = { tool: 'rect', points: [0, 0, 100, 50] };
  // When a sweep runs along just outside the top edge and another runs through the middle without reaching an edge
  // Then only the edge sweep is a hit
  assert.equal(strokeHitSegment(s, { x: -20, y: 3 }, { x: 120, y: 3 }, 6), true);
  assert.equal(strokeHitSegment(s, { x: 10, y: 25 }, { x: 90, y: 25 }, 6), false);
});

test('a sweep across an ellipse\'s rim hits it; one entirely inside the ellipse does not', () => {
  // Given an ellipse spanning (0,0) to (100,50)
  const s = { tool: 'ellipse', points: [0, 0, 100, 50] };
  // When a sweep crosses the rim at the left and another crosses the centre without reaching the rim
  // Then only the rim sweep is a hit
  assert.equal(strokeHitSegment(s, { x: -30, y: 25 }, { x: 30, y: 25 }, 6), true);
  assert.equal(strokeHitSegment(s, { x: 40, y: 25 }, { x: 60, y: 25 }, 6), false);
});

test('a sweep that touches a one-point stroke hits it', () => {
  // Given a freehand with a single point at (200,200)
  const s = { tool: 'freehand', points: [200, 200] };
  // When a sweep passes within tolerance of it
  // Then it is a hit
  assert.equal(strokeHitSegment(s, { x: 190, y: 200 }, { x: 210, y: 200 }, 6), true);
});

// ---------- segmentsIntersect ----------

test('segmentsIntersect is true for a crossing pair and false for parallel, separated and collinear-disjoint pairs', () => {
  // Given two segments that cross, and pairs that are parallel-separated, collinear but disjoint, and touching at an endpoint
  const cross = segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 });
  const parallel = segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 });
  const disjoint = segmentsIntersect({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 0 });
  const touching = segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 5 });
  // When each pair is tested
  // Then only the crossing and the touching pairs intersect
  assert.deepEqual([cross, parallel, disjoint, touching], [true, false, false, true]);
});

// ---------- undo restore ordering ----------

// A sweep records each removal's index against the array as it stands at that moment, with
// every earlier removal already gone. Restoring in reverse removal order puts each stroke
// back at its recorded index; restoring in removal order stacks an in-order sweep reversed.
function sweepRemove(strokes, predicate) {
  const removed = [];
  for (let i = 0; i < strokes.length; i++) {
    if (!predicate(strokes[i], i)) continue;
    removed.push({ stroke: strokes[i], idx: i });
    strokes.splice(i, 1);
    i--;
  }
  return removed;
}

test('undoing an in-order sweep that removed every stroke restores them in their original order', () => {
  // Given three strokes removed by a sweep in array order, so each records idx 0
  const original = ['s0', 's1', 's2'];
  const strokes = [...original];
  const removed = sweepRemove(strokes, () => true);
  assert.deepEqual(removed.map((r) => r.idx), [0, 0, 0]);
  // When undo re-inserts them in reverse removal order
  for (const r of [...removed].reverse()) strokes.splice(r.idx, 0, r.stroke);
  // Then the order is the original, and re-inserting in removal order would have reversed it
  assert.deepEqual(strokes, original);
  const forward = [];
  for (const r of removed) forward.splice(r.idx, 0, r.stroke);
  assert.deepEqual(forward, [...original].reverse());
});

test('undoing a sweep that skipped around the array restores every stroke to its original place', () => {
  // Given five strokes where the sweep removed s2 first and then s0 (indices recorded at removal time)
  const original = ['s0', 's1', 's2', 's3', 's4'];
  const strokes = [...original];
  const removed = [];
  for (const name of ['s2', 's0']) { const i = strokes.indexOf(name); removed.push({ stroke: name, idx: i }); strokes.splice(i, 1); }
  // When undo re-inserts them in reverse removal order
  for (const r of [...removed].reverse()) strokes.splice(r.idx, 0, r.stroke);
  // Then the order is the original
  assert.deepEqual(strokes, original);
});
