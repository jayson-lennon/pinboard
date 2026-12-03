// Time formatting for the video item, shared by its toolbar's readout and its range's length
// label so the two can never disagree. Pure at import.
//
// The audio item's `format.js`, copied rather than imported: a type directory may import
// nothing under another type's directory (the architecture checker fails the build on it),
// and the two players are deliberately independent.

// `m:ss.d` under an hour, `h:mm:ss` at or above. Not-a-number and negatives read as zero.
export function fmt(t) {
  if (!Number.isFinite(t)) return '0:00.0';
  const s = Math.max(0, t);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(Math.floor(sec)).padStart(2, '0')}`;
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
}
