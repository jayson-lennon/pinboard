// The video item's time format: the toolbar's readout and the range's length label share it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmt } from './format.js';

test('fmt writes m:ss.d under an hour', () => {
  // Given a time of 83.46 seconds
  // When it is formatted
  const out = fmt(83.46);
  // Then it reads as minutes, seconds, and one decimal, with the seconds zero-padded
  assert.equal(out, '1:23.5');
});

test('fmt writes h:mm:ss at an hour and above', () => {
  // Given a time of 3661.9 seconds
  // When it is formatted
  const out = fmt(3661.9);
  // Then it reads as hours, zero-padded minutes, and whole seconds — no decimal
  assert.equal(out, '1:01:01');
});

test('fmt reads a non-number as zero', () => {
  // Given a duration the element has not reported yet
  // When it is formatted
  const out = fmt(NaN);
  // Then it is zero, never "NaN"
  assert.equal(out, '0:00.0');
});

test('fmt never writes a negative time', () => {
  // Given a time below zero
  // When it is formatted
  const out = fmt(-3);
  // Then it is clamped to zero
  assert.equal(out, '0:00.0');
});
