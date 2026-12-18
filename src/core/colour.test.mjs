// The colour maths the range palette is measured with. The reference values are the published
// CIEDE2000 test pairs (Sharma, Wu & Dalal 2005), so a slip in the formula fails here rather
// than letting a near-blue palette pass the theme test that depends on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToRgb, luminance, contrastRatio, deltaE2000, colourDistance } from './colour.js';

test('hexToRgb splits a hex triple into its bytes', () => {
  // Given a colour with distinct bytes.
  const hex = '#ff5370';

  // When it is split.
  const rgb = hexToRgb(hex);

  // Then each byte is its own channel.
  assert.deepEqual(rgb, [255, 83, 112]);
});

test('hexToRgb throws for anything that is not a six-digit hex colour', () => {
  // Given a value the theme never writes.
  const bad = 'rgb(1, 2, 3)';

  // When it is split.
  const split = () => hexToRgb(bad);

  // Then it throws rather than answering a wrong triple.
  assert.throws(split, /not a #rrggbb colour/);
});

test('luminance is 0 for black and 1 for white', () => {
  // Given the two extremes.
  const black = luminance(hexToRgb('#000000'));
  const white = luminance(hexToRgb('#ffffff'));

  // When they are read.
  const pair = [black, white];

  // Then they are the ends of the scale.
  assert.deepEqual(pair, [0, 1]);
});

test('contrastRatio is 21 between black and white and 1 for a colour against itself', () => {
  // Given black, white and one mid colour.
  const bw = contrastRatio('#000000', '#ffffff');
  const same = contrastRatio('#8ab4f8', '#8ab4f8');

  // When they are read.
  const ratios = [bw, same];

  // Then the extremes are 21 and 1.
  assert.equal(ratios[0], 21);
  assert.equal(ratios[1], 1);
});

// Three of Sharma's pairs: a small hue difference, a large one, and the pair the mean-hue
// correction exists for. Expected values to four decimals, as published.
const SHARMA = [
  [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
  [[50, 2.5, 0], [73, 25, -18], 27.1492],
  [[50, 2.5, 0], [50, 3.2592, 0.3350], 1.0000],
];

for (const [[L1, a1, b1], [L2, a2, b2], expected] of SHARMA) {
  test(`deltaE2000 matches the published reference ${expected} for Lab(${L1}, ${a1}, ${b1}) vs Lab(${L2}, ${a2}, ${b2})`, () => {
    // Given the reference pair.
    const a = [L1, a1, b1];
    const b = [L2, a2, b2];

    // When the difference is computed.
    const dE = deltaE2000(a, b);

    // Then it is the published value, to three decimals.
    assert.equal(dE.toFixed(3), expected.toFixed(3));
  });
}

test('colourDistance is 0 for the same colour and positive for two different ones', () => {
  // Given a colour and another one.
  const a = '#8ab4f8';
  const b = '#ff5370';

  // When both distances are computed.
  const same = colourDistance(a, a);
  const apart = colourDistance(a, b);

  // Then the same colour is 0 apart and the other is measurably far.
  assert.equal(same, 0);
  assert.ok(apart > 20);
});
