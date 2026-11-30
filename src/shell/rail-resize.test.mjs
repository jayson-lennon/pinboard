// The rail-resize handle's pure arithmetic: a pointer's X becomes a rail width for either
// docking side, clamped to the floor and to half the window. The class itself needs a DOM
// and is covered by the e2e specs; this file imports the module in Node, which is why every
// document/window touch lives inside the class and none at module scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { widthFromPointer } from './rail-resize.js';
import { MIN_RAIL_WIDTH } from '../core/state.js';

test('a pointer on a right-docked rail reads as its distance from the right edge', () => {
  // Given a 1280px window with the rail docked right.
  // When the pointer is 280px from the right edge.
  const w = widthFromPointer(1000, 1280, 'right');

  // Then the rail width is that distance.
  assert.equal(w, 280);
});

test('a pointer on a left-docked rail reads as its distance from the left edge', () => {
  // Given a 1280px window with the rail docked left and no chrome inset.
  // When the pointer is 280px from the left edge.
  const w = widthFromPointer(280, 1280, 'left');

  // Then the rail width is that distance.
  assert.equal(w, 280);
});

test('a pointer on the rail\'s inner edge reads as the current width, so grabbing never jumps', () => {
  // Given a 1280px window with the rail docked right, flush to the window, so a 200px rail's
  // inner edge — where the handle's centre sits — is at x = 1280 - 200 = 1080.
  // When the pointer is on that inner edge.
  const w = widthFromPointer(1080, 1280, 'right');

  // Then the rail width is exactly 200 — grabbing the handle never jumps the width.
  assert.equal(w, 200);
});

test('a pointer dragged past the midpoint stops at half the window', () => {
  // Given a 1280px window with the rail docked left.
  // When the pointer is dragged to 1000px, well past the midpoint.
  const w = widthFromPointer(1000, 1280, 'left');

  // Then the rail width is half the window.
  assert.equal(w, 640);
});

test('a pointer dragged past the rail edge stops at the minimum width', () => {
  // Given a 1280px window with the rail docked right.
  // When the pointer is dragged to within 5px of the right edge.
  const w = widthFromPointer(1275, 1280, 'right');

  // Then the rail width is the minimum.
  assert.equal(w, MIN_RAIL_WIDTH);
  assert.equal(w, 60);
});
