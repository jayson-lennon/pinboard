import test from 'node:test';
import assert from 'node:assert/strict';
import { GRID_ANGLE_MAX, GRID_ANGLE_MIN, GRID_MIN_SPACING, GRID_PITCH, gridAngle, gridPhase, gridSpacing } from '../src/grid.js';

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

test('grid angle: valid angles pass through; the lattice is symmetric under 90° turns', () => {
  assert.equal(gridAngle(45), 45);
  assert.equal(gridAngle(35), 35);
  assert.equal(gridAngle(55), 55);
  assert.equal(gridAngle(135), 45); // 135 = 45 + 90 → same lattice
  assert.equal(gridAngle(-10), 80); // -10 ≡ 80 (mod 90)
  assert.equal(gridAngle(350), 80);
});

test('grid angle: 0/90 and anything outside 1..89 are clamped, not silently a different grid', () => {
  assert.equal(gridAngle(0), GRID_ANGLE_MIN);
  assert.equal(gridAngle(90), GRID_ANGLE_MIN); // 90 ≡ 0 → clamped to min
  assert.equal(gridAngle(-5), 85); // ((−5 % 90) + 90) % 90 = 85, inside the range, untouched
  assert.equal(gridAngle(180), GRID_ANGLE_MIN);
  assert.equal(gridAngle(89.9), GRID_ANGLE_MAX);
  assert.equal(gridAngle(0.2), GRID_ANGLE_MIN);
});

test('grid angle: non-finite / non-number config falls back to 45', () => {
  assert.equal(gridAngle(undefined), 45);
  assert.equal(gridAngle(null), 45);
  assert.equal(gridAngle(NaN), 45);
  assert.equal(gridAngle(Infinity), 45);
  assert.equal(gridAngle('35'), 45);
});

test('grid phase: the camera translate is snapped to WHOLE device pixels (no shimmer)', () => {
  assert.deepEqual(gridPhase(137.42, -89.6, 1), { x: 137, y: -90 });
  assert.deepEqual(gridPhase(0.5, 0.49, 1), { x: 1, y: 0 }); // rounds, never floors asymmetrically
  assert.deepEqual(gridPhase(10.2, 10.2, 2), { x: 20, y: 20 }); // dpr 2 → device px
  assert.deepEqual(gridPhase(10.3, 10.3, 2), { x: 21, y: 21 });
  for (const dpr of [1, 2, 3]) {
    const p = gridPhase(1234.5678, -9876.5432, dpr);
    assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y), `integers at dpr ${dpr}`);
  }
});
