// Unit tests for the marquee's pure geometry: the rect a drag sweeps, whether it reaches an
// item's rotated box, and the selection the gesture writes over the one it began with. No
// DOM, no browser, no camera.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dragRect, boxCorners, rectTouchesBox, marqueeSelection } from './marquee.js';

const box = (over = {}) => ({ x: 100, y: 0, w: 100, h: 20, rotation: 0, ...over });

test('dragRect sorts the corners of a drag that ran up and left', () => {
  // Given a press at (10, 20) and a pointer at (-5, 7)
  // When the drag rect is taken
  const r = dragRect({ x: 10, y: 20 }, { x: -5, y: 7 });
  // Then the rect reads in order, left to right and top to bottom
  assert.deepEqual(r, { x0: -5, y0: 7, x1: 10, y1: 20 });
});

test('dragRect of a single point has no area', () => {
  // Given a press and a pointer at the same point
  // When the drag rect is taken
  const r = dragRect({ x: 3, y: 4 }, { x: 3, y: 4 });
  // Then both corners coincide
  assert.deepEqual(r, { x0: 3, y0: 4, x1: 3, y1: 4 });
});

test('boxCorners of an unrotated box are its four corners in board space', () => {
  // Given an unrotated box at (100, 0) sized 100 by 20
  // When its corners are taken
  const c = boxCorners(box());
  // Then they are the corners in order: NW, NE, SE, SW
  assert.deepEqual(c, [{ x: 100, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 20 }, { x: 100, y: 20 }]);
});

test('boxCorners sweeps a rotated box about its centre', () => {
  // Given a 90-degree rotated box at (100, 0) sized 100 by 20, centred at (150, 10)
  // When its corners are taken
  const c = boxCorners(box({ rotation: 90 }));
  // Then the 100-wide edge runs vertically and the 20-tall edge horizontally, about the centre
  assert.deepEqual(c.map((p) => [Math.round(p.x), Math.round(p.y)]), [[160, -40], [160, 60], [140, 60], [140, -40]]);
});

test('a rect touching an unrotated box is a hit', () => {
  // Given a rect overlapping the left half of an unrotated box
  // When the two are tested
  const hit = rectTouchesBox({ x0: 90, y0: 5, x1: 150, y1: 15 }, box());
  // Then the rect reaches the box
  assert.equal(hit, true);
});

test('a rect sharing only an edge with the box is a hit', () => {
  // Given a rect whose left edge is the box's right edge
  // When the two are tested
  const hit = rectTouchesBox({ x0: 200, y0: 0, x1: 300, y1: 20 }, box());
  // Then touching counts as reached
  assert.equal(hit, true);
});

test('a rect wholly beside the box is not a hit', () => {
  // Given a rect one board unit to the right of the box
  // When the two are tested
  const hit = rectTouchesBox({ x0: 201, y0: 0, x1: 300, y1: 20 }, box());
  // Then the rect never reaches the box
  assert.equal(hit, false);
});

test('a rect the box wholly contains is a hit', () => {
  // Given a rect well inside the box
  // When the two are tested
  const hit = rectTouchesBox({ x0: 120, y0: 5, x1: 140, y1: 10 }, box());
  // Then an item fully inside the marquee is selected
  assert.equal(hit, true);
});

test('a rect in a rotated item\'s bounding box but clear of its diamond is not a hit', () => {
  // Given a 45-degree box whose corners sit at (121.7, -32.4) and (107.6, -18.3)
  const rotated = box({ rotation: 45 });
  // When a rect sits in the bounding box's top-left corner, above the diamond's edge
  const hit = rectTouchesBox({ x0: 92, y0: -40, x1: 100, y1: -32 }, rotated);
  // Then the bounding box is not the truth: the rect reaches nothing
  assert.equal(hit, false);
});

test('a rect wholly above a rotated item is not a hit', () => {
  // Given a 45-degree box and a rect above everything the box occupies
  // When the two are tested
  const hit = rectTouchesBox({ x0: 100, y0: -200, x1: 200, y1: -60 }, box({ rotation: 45 }));
  // Then the rect never reaches the rotated box
  assert.equal(hit, false);
});

test('marqueeSelection keeps the press-time members and adds every reached item', () => {
  // Given three items, one already selected before the gesture, and a rect over the others
  const items = [{ id: 'a', ...box({ x: 0 }) }, { id: 'b', ...box({ x: 400 }) }, { id: 'c', ...box({ x: 800 }) }];
  // When the marquee's selection is taken over a base holding 'b'
  const out = marqueeSelection(items, { x0: -10, y0: -10, x1: 210, y1: 30 }, new Set(['b']));
  // Then the base member survives and the reached item joins it, in paint order
  assert.deepEqual([...out], ['b', 'a']);
});

test('marqueeSelection drops a reached item once the rect moves off it', () => {
  // Given an item the rect reached on the previous move
  const items = [{ id: 'a', ...box() }];
  // When the rect has moved clear of the item and the base was empty
  const out = marqueeSelection(items, { x0: 300, y0: 300, x1: 400, y1: 400 }, new Set());
  // Then the item is no longer in the selection
  assert.deepEqual([...out], []);
});

test('marqueeSelection never mutates the base set it is given', () => {
  // Given an empty base set
  const base = new Set();
  // When a marquee over one item is taken
  marqueeSelection([{ id: 'a', ...box() }], { x0: 0, y0: 0, x1: 300, y1: 30 }, base);
  // Then the base is still empty
  assert.equal(base.size, 0);
});
