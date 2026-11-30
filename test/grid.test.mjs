import test from 'node:test';
import assert from 'node:assert/strict';
import { GRID_MIN_SPACING, GRID_PITCH, gridSpacing, gridTileGeometry } from '../src/grid.js';

test('grid: spacing is 60 board px at 100% and scales linearly with zoom', () => {
  assert.equal(gridSpacing(1), GRID_PITCH);
  assert.equal(gridSpacing(0.5), 30);
  assert.equal(gridSpacing(3), 180);
});

test('grid: spacing bottoms out at the floor when zoomed far out (never mush)', () => {
  assert.equal(gridSpacing(0.1), GRID_MIN_SPACING);
  assert.equal(gridSpacing(0.02), GRID_MIN_SPACING);
  assert.equal(gridSpacing(0), GRID_MIN_SPACING);
});

test('grid: the tile side is EXACTLY one period (D·√2) in whole, even device pixels', () => {
  // A 45° line with perpendicular spacing D repeats with period D·√2 along each axis.
  // The tile must be that period snapped to the pixel grid, or lines meet their
  // neighbours a fraction off and the error accumulates into seams.
  for (const [spacing, dpr] of [[60, 1], [60, 2], [30, 1], [15, 2], [8, 1], [8, 3], [180, 1]]) {
    const g = gridTileGeometry(spacing, dpr);
    assert.ok(Number.isInteger(g.side), `side integer for ${spacing}@${dpr}`);
    assert.ok(Math.abs(g.side - spacing * Math.SQRT2 * dpr) <= 0.5 + 1e-9, `side within HALF a device px of D·√2·dpr for ${spacing}@${dpr}: ${g.side}`);
    // The realised spacing is DERIVED from the snapped side, so it is exactly one period.
    assert.ok(Math.abs(g.spacingCss * Math.SQRT2 * dpr - g.side) < 1e-9, 'realised period equals the tile side');
    assert.equal(g.cssSize, g.side / dpr);
  }
});

test('grid: a snapped tile still lands within a pixel of the requested spacing at every zoom', () => {
  // The user asked for 60px at 100%; snapping may shift it, but never noticeably.
  for (const z of [4, 3, 2, 1, 0.75, 0.5, 0.25]) {
    const g = gridTileGeometry(gridSpacing(z), 1);
    assert.ok(Math.abs(g.spacingCss - gridSpacing(z)) <= 0.5 / Math.SQRT2 + 1e-9, `zoom ${z}: realised ${g.spacingCss} vs wanted ${gridSpacing(z)}`);
  }
});

test('grid: the tile never collapses for tiny inputs', () => {
  assert.ok(gridTileGeometry(0.001, 1).side >= 4);
  assert.ok(gridTileGeometry(0, 0.5).side >= 4);
});
