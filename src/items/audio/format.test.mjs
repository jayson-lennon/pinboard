import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmt } from './format.js';

// The range label shows end minus start in the toolbar's own format; one case per shape.
const CASES = [
  { t: 25.3, want: '0:25.3' },
  { t: 85, want: '1:25.0' },
  { t: 0, want: '0:00.0' },
  { t: 3661.5, want: '1:01:01' },
  { t: Number.NaN, want: '0:00.0' },
];
for (const c of CASES) {
  test(`fmt(${c.t}) reads ${c.want}`, () => {
    // Given a duration in seconds
    const t = c.t;
    // When it is formatted
    const out = fmt(t);
    // Then it reads in the toolbar's format
    assert.equal(out, c.want);
  });
}
