// The text faces and text constants shared by a label and a card text row. Pure: no DOM,
// importable in Node.
//
// Three GENERIC families only — every system has them, nothing is loaded, and a board renders
// the same on any machine (the no-network-fetch invariant holds). The user chose this over a
// free-text font field, which would render differently on another machine with no warning.

export const PLACEHOLDER = 'Type a label';
// A card text row's empty hint.
export const CARD_PLACEHOLDER = 'Type text';
// The default ink a new label or text row carries (near-black, readable on a light card).
export const DEFAULT_TEXT_COLOR = '#1b1d22';
// The default body size of a new label or text row, in px.
export const DEFAULT_FONT_SIZE = 16;

// The stored names, in picker order.
export const LABEL_FONTS = ['sans', 'serif', 'mono'];

// Stored name → CSS font-family.
export const FAMILIES = {
  sans: 'var(--font)',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

// Human labels for the picker.
export const FONT_LABELS = { sans: 'Sans', serif: 'Serif', mono: 'Mono' };

// The stepper's ladder: − / + move to the neighbouring rung. Denser where labels live.
export const SIZE_LADDER = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 56, 64, 72, 96, 128, 192, 256, 400];

// The rung above (`dir` = 1) or below (`dir` = -1) a size. A size between rungs goes to the
// next rung in that direction; the ends clamp.
export function stepSize(size, dir) {
  const s = Number(size);
  if (dir > 0) return SIZE_LADDER.find((v) => v > s) ?? SIZE_LADDER[SIZE_LADDER.length - 1];
  const below = SIZE_LADDER.filter((v) => v < s);
  return below.length ? below[below.length - 1] : SIZE_LADDER[0];
}
