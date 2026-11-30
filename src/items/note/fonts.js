// The note's font faces and text constants. Pure: no DOM, importable in Node.
//
// Three GENERIC families only — every system has them, nothing is loaded, and a board renders
// the same on any machine (the no-network-fetch invariant holds). The user chose this over a
// free-text font field, which would render differently on another machine with no warning.

export const PLACEHOLDER = 'Type a note';

// The stored names, in picker order.
export const NOTE_FONTS = ['sans', 'serif', 'mono'];

// Stored name → CSS font-family.
export const FAMILIES = {
  sans: 'var(--font)',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

// Human labels for the picker.
export const FONT_LABELS = { sans: 'Sans', serif: 'Serif', mono: 'Mono' };

// The stepper's ladder: − / + move to the neighbouring rung. Denser where notes live.
export const SIZE_LADDER = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 56, 64, 72, 96, 128, 192, 256, 400];

// The rung above (`dir` = 1) or below (`dir` = -1) a size. A size between rungs goes to the
// next rung in that direction; the ends clamp.
export function stepSize(size, dir) {
  const s = Number(size);
  if (dir > 0) return SIZE_LADDER.find((v) => v > s) ?? SIZE_LADDER[SIZE_LADDER.length - 1];
  const below = SIZE_LADDER.filter((v) => v < s);
  return below.length ? below[below.length - 1] : SIZE_LADDER[0];
}
