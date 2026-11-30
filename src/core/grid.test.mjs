// Unit tests for the grid's spacing, angle and phase math (pure; no canvas).
import test from 'node:test';
import assert from 'node:assert/strict';
import { GRID_ANGLE_MAX, GRID_ANGLE_MIN, GRID_MIN_SPACING, GRID_PITCH, gridAngle, gridPhase, gridSpacing } from './grid.js';

// ---------- spacing ----------

test('grid spacing is the pitch at 100% zoom', () => {
  // Given zoom 1
  // When the spacing is computed
  // Then it is the grid pitch
  assert.equal(gridSpacing(1), GRID_PITCH);
});

test('grid spacing halves at 50% zoom', () => {
  // Given zoom 0.5
  // When the spacing is computed
  // Then it is 30
  assert.equal(gridSpacing(0.5), 30);
});

test('grid spacing triples at 300% zoom', () => {
  // Given zoom 3
  // When the spacing is computed
  // Then it is 180
  assert.equal(gridSpacing(3), 180);
});

test('grid spacing bottoms out at the floor when zoomed far out', () => {
  // Given zoom 0.1
  // When the spacing is computed
  // Then it is the minimum spacing (never mush)
  assert.equal(gridSpacing(0.1), GRID_MIN_SPACING);
});

test('grid spacing stays at the floor at extreme zoom-out', () => {
  // Given zoom 0.02
  // When the spacing is computed
  // Then it is still the minimum spacing
  assert.equal(gridSpacing(0.02), GRID_MIN_SPACING);
});

test('grid spacing at zero zoom is the floor', () => {
  // Given zoom 0
  // When the spacing is computed
  // Then it is the minimum spacing
  assert.equal(gridSpacing(0), GRID_MIN_SPACING);
});

// ---------- angle: valid angles ----------

test('a valid angle of 45 passes through', () => {
  // Given 45
  // When the angle is resolved
  // Then it is 45
  assert.equal(gridAngle(45), 45);
});

test('a valid angle of 35 passes through', () => {
  // Given 35
  // When the angle is resolved
  // Then it is 35
  assert.equal(gridAngle(35), 35);
});

test('a valid angle of 55 passes through', () => {
  // Given 55
  // When the angle is resolved
  // Then it is 55
  assert.equal(gridAngle(55), 55);
});

test('an angle 90° off is the same lattice', () => {
  // Given 135 (= 45 + 90)
  // When the angle is resolved
  // Then it is 45, the equivalent lattice angle
  assert.equal(gridAngle(135), 45);
});

test('a negative angle is taken modulo 90', () => {
  // Given -10 (≡ 80 mod 90)
  // When the angle is resolved
  // Then it is 80
  assert.equal(gridAngle(-10), 80);
});

test('an angle over 360 is taken modulo 90', () => {
  // Given 350 (≡ 80 mod 90)
  // When the angle is resolved
  // Then it is 80
  assert.equal(gridAngle(350), 80);
});

// ---------- angle: clamping ----------

test('an angle of 0 is clamped to the minimum', () => {
  // Given 0
  // When the angle is resolved
  // Then it is GRID_ANGLE_MIN, not a silently different grid
  assert.equal(gridAngle(0), GRID_ANGLE_MIN);
});

test('an angle of 90 is clamped to the minimum', () => {
  // Given 90 (≡ 0)
  // When the angle is resolved
  // Then it is GRID_ANGLE_MIN
  assert.equal(gridAngle(90), GRID_ANGLE_MIN);
});

test('an angle of -5 resolves to 85 and is left alone', () => {
  // Given -5, which is 85 modulo 90
  // When the angle is resolved
  // Then it is 85, inside the range and untouched
  assert.equal(gridAngle(-5), 85);
});

test('an angle of 180 is clamped to the minimum', () => {
  // Given 180
  // When the angle is resolved
  // Then it is GRID_ANGLE_MIN
  assert.equal(gridAngle(180), GRID_ANGLE_MIN);
});

test('an angle of 89.9 is clamped to the maximum', () => {
  // Given 89.9
  // When the angle is resolved
  // Then it is GRID_ANGLE_MAX
  assert.equal(gridAngle(89.9), GRID_ANGLE_MAX);
});

test('a fractional angle below the minimum is clamped to the minimum', () => {
  // Given 0.2
  // When the angle is resolved
  // Then it is GRID_ANGLE_MIN
  assert.equal(gridAngle(0.2), GRID_ANGLE_MIN);
});

// ---------- angle: garbage ----------

test('an undefined angle falls back to 45', () => {
  // Given undefined
  // When the angle is resolved
  // Then it is 45
  assert.equal(gridAngle(undefined), 45);
});

test('a null angle falls back to 45', () => {
  // Given null
  // When the angle is resolved
  // Then it is 45
  assert.equal(gridAngle(null), 45);
});

test('a NaN angle falls back to 45', () => {
  // Given NaN
  // When the angle is resolved
  // Then it is 45
  assert.equal(gridAngle(NaN), 45);
});

test('an infinite angle falls back to 45', () => {
  // Given Infinity
  // When the angle is resolved
  // Then it is 45
  assert.equal(gridAngle(Infinity), 45);
});

test('a string angle falls back to 45', () => {
  // Given "35"
  // When the angle is resolved
  // Then it is 45 — a string is not a number, whatever it looks like
  assert.equal(gridAngle('35'), 45);
});

// ---------- phase (snapped to whole device pixels: no shimmer) ----------

test('the phase rounds the translate to whole pixels at dpr 1', () => {
  // Given a translate of (137.42, -89.6) at dpr 1
  // When the phase is computed
  // Then each axis is rounded to the nearest whole pixel
  assert.deepEqual(gridPhase(137.42, -89.6, 1), { x: 137, y: -90 });
});

test('the phase rounds, never floors asymmetrically', () => {
  // Given (0.5, 0.49) at dpr 1
  // When the phase is computed
  // Then 0.5 rounds up and 0.49 rounds down
  assert.deepEqual(gridPhase(0.5, 0.49, 1), { x: 1, y: 0 });
});

test('the phase is in device pixels at dpr 2', () => {
  // Given (10.2, 10.2) at dpr 2
  // When the phase is computed
  // Then the result is in device pixels
  assert.deepEqual(gridPhase(10.2, 10.2, 2), { x: 20, y: 20 });
});

test('the phase rounds correctly in device pixels at dpr 2', () => {
  // Given (10.3, 10.3) at dpr 2 (20.6 device px)
  // When the phase is computed
  // Then it rounds to 21
  assert.deepEqual(gridPhase(10.3, 10.3, 2), { x: 21, y: 21 });
});

for (const dpr of [1, 2, 3]) {
  test(`the phase is whole device pixels at dpr ${dpr}`, () => {
    // Given a translate with many decimals at dpr ${dpr}
    // When the phase is computed
    const p = gridPhase(1234.5678, -9876.5432, dpr);
    // Then both axes are integers
    assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
  });
}
