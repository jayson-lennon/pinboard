// Pure geometry for item transforms: the proportional corner resize, the snapshot a drag
// records for undo, and the rotation a drag produces. No DOM, no state — the board calls
// these with the numbers it has.

// The offset, in board units, for the n-th item in a row placed at the viewport centre with
// no drop point (a paste, the picker). Each one steps down-right so successive pastes do not
// land exactly on top of each other; the step wraps after CASCADE_WRAP so a long run never
// walks off the screen.
export const CASCADE_STEP = 24;
export const CASCADE_WRAP = 8;
export function cascade(n) {
  const k = ((n % CASCADE_WRAP) + CASCADE_WRAP) % CASCADE_WRAP;
  return { x: k * CASCADE_STEP, y: k * CASCADE_STEP };
}

// The five transform fields a move/resize/rotate can change. History entries store these.
export function snapshot(item) { return { x: item.x, y: item.y, w: item.w, h: item.h, rotation: item.rotation }; }

// Corner-grip resize is ALWAYS proportional (the user never wants non-uniform scaling, and a
// non-uniform PDF item letterboxes its canvas, which used to slide the highlights off their
// words — D-18). The aspect is the item's own at pointer-down, or the view's intrinsic
// aspect (a PDF page's) when it has one. The dominant drag axis drives the size so a
// near-vertical drag still grows the item instead of pinning it to a tiny width.
// Returns the new { x, y, w, h }; the item is not mutated.
export function resize(start, handle, dx, dy, aspect) {
  const s = start;
  const hz = handle.includes('w'), vt = handle.includes('n');
  // Which corner is fixed: the one opposite the grip.
  const w0 = Math.abs(dx) >= Math.abs(dy) ? s.w + (hz ? -dx : dx) : (s.h + (vt ? -dy : dy)) * aspect;
  let w = Math.max(16, w0);
  let h = Math.max(16 / aspect, w / aspect);
  w = h * aspect;
  const x = hz ? s.x + s.w - w : s.x;
  const y = vt ? s.y + s.h - h : s.y;
  return { x, y, w, h };
}

// The rotation a rotate-drag produces: the angle swept around the item's centre from the
// pointer-down point to the current point, added to the start rotation. Shift snaps to 15°.
export function rotation(start, from, to, shiftKey) {
  const cx = start.x + start.w / 2, cy = start.y + start.h / 2;
  const a0 = Math.atan2(from.y - cy, from.x - cx);
  const a1 = Math.atan2(to.y - cy, to.x - cx);
  let rot = start.rotation + (a1 - a0) * 180 / Math.PI;
  if (shiftKey) rot = Math.round(rot / 15) * 15;
  return rot;
}

// Is the interact modifier held in this event? Pure on the event's modifier flags.
export function modifierHeld(e, modifier) {
  return (modifier === 'alt' && e.altKey) || (modifier === 'ctrl' && e.ctrlKey) || (modifier === 'shift' && e.shiftKey) || (modifier === 'meta' && e.metaKey);
}
