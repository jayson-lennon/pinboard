// Unit tests for the connections' pure geometry: the trim that puts a drawn endpoint on the
// rotated box it attaches to, the arrowhead, the hit tests, and the near-coincident case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimmedSegment, exitDistance, arrowHead, distanceToSegment, connectionAt, centreOf, itemAtPoint, previewSegment } from './geometry.js';

const box = (id, x, y, w = 100, h = 100, rotation = 0) => ({ id, x, y, w, h, rotation });

test('two axis-aligned boxes trim the segment to their facing edges', () => {
  // Given two boxes on one horizontal line, 200 apart.
  const a = box('a', 0, 0), b = box('b', 300, 0);

  // When the segment between their centres is trimmed.
  const seg = trimmedSegment(a, b);

  // Then it starts at a's right edge and ends at b's left edge, both at the shared mid-height.
  assert.deepEqual(seg.start, { x: 100, y: 50 });
  assert.deepEqual(seg.end, { x: 300, y: 50 });
});

test('a rotated box pushes its trimmed endpoint out to its rotated boundary', () => {
  // Given a box rotated 45° and one to its right.
  const a = box('a', 0, 0, 100, 100, 45), b = box('b', 300, 0);

  // When the segment is trimmed.
  const seg = trimmedSegment(a, b);

  // Then the start is further right than the unrotated edge (the corner reaches out).
  assert.ok(seg.start.x > 100, `expected > 100, got ${seg.start.x}`);
  // And its y is still on the horizontal centre line of the pair.
  assert.equal(Math.round(seg.start.y), 50);
});

test('an overlapping pair collapses to a point instead of drawing backwards', () => {
  // Given two boxes that overlap.
  const a = box('a', 0, 0), b = box('b', 50, 0);

  // When the segment is trimmed.
  const seg = trimmedSegment(a, b);

  // Then both endpoints are the same point, inside the overlap.
  assert.deepEqual(seg.start, seg.end);
});

test('coincident centres give no segment at all', () => {
  // Given two boxes sharing a centre.
  const a = box('a', 0, 0), b = box('b', 0, 0);

  // When the segment is trimmed.
  // Then there is none to draw.
  assert.equal(trimmedSegment(a, b), null);
});

test('exitDistance along an axis reaches the facing half-width', () => {
  // Given a 100×100 box.
  const a = box('a', 0, 0);

  // When the distance to its boundary is measured straight right, then straight down.
  // Then each is half the box's extent on that axis.
  assert.equal(exitDistance(a, 1, 0), 50);
  assert.equal(exitDistance(a, 0, 1), 50);
});

test('an arrowhead points along its direction and is as long as asked', () => {
  // Given a tip and a unit direction.
  const tip = { x: 100, y: 0 };

  // When the head is built with size 10.
  const pts = arrowHead(tip, 1, 0, 10);

  // Then the first point is the tip, and the base is 10 back along the direction.
  assert.deepEqual(pts[0], tip);
  assert.equal(pts[1].x, 90);
  assert.equal(pts[2].x, 90);
});

test('distanceToSegment measures perpendicular distance within the span', () => {
  // Given a horizontal segment.
  const a = { x: 0, y: 0 }, b = { x: 100, y: 0 };

  // When a point 5 above its middle is measured.
  // Then the distance is 5.
  assert.equal(distanceToSegment({ x: 50, y: 5 }, a, b), 5);
});

test('connectionAt finds a line within the tolerance and nothing far from it', () => {
  // Given two boxes and one connection between them.
  const items = [box('a', 0, 0), box('b', 300, 0)];
  const connections = [{ id: 'c', from: 'a', to: 'b' }];

  // When a point on the line, and a point far below it, are tested.
  // Then the line is found within 8 and not at 200 away.
  assert.equal(connectionAt(connections, items, { x: 200, y: 50 }, 8)?.id, 'c');
  assert.equal(connectionAt(connections, items, { x: 200, y: 250 }, 8), null);
});

test('itemAtPoint returns the topmost box under a point', () => {
  // Given two overlapping boxes, the second painted later.
  const items = [box('a', 0, 0), box('b', 20, 20)];

  // When a point inside both is tested.
  // Then the later item wins.
  assert.equal(itemAtPoint(items, { x: 60, y: 60 }).id, 'b');
});

test('centreOf is the box midpoint whatever the rotation', () => {
  // Given a rotated box.
  const a = box('a', 10, 20, 80, 40, 33);

  // When its centre is read.
  // Then the rotation is ignored.
  assert.deepEqual(centreOf(a), { x: 50, y: 40 });
});

test('the preview segment runs from the item boundary to the pointer', () => {
  // Given a box and a pointer well to its right.
  const a = box('a', 0, 0);

  // When the preview is built toward a point at (300, 50).
  const seg = previewSegment(a, { x: 300, y: 50 });

  // Then it starts at the box's right edge and ends at the pointer.
  assert.deepEqual(seg.start, { x: 100, y: 50 });
  assert.deepEqual(seg.end, { x: 300, y: 50 });
});

test('the preview segment is null when the pointer is at the item centre', () => {
  // Given a box and a pointer at its centre.
  const a = box('a', 0, 0);

  // When the preview is built toward the centre.
  // Then there is no direction, so no segment.
  assert.equal(previewSegment(a, { x: 50, y: 50 }), null);
});
