// The marquee's pure geometry: the board rect a Shift+drag sweeps, whether that rect reaches
// an item's rotated box at all, and the selection the gesture writes. No DOM and no camera —
// the board converts both pointer positions to board space and hands the corners here, so a
// zoom is just two different board points and the tests need no browser.
//
// A rect is { x0, y0, x1, y1 } in board units, x0 <= x1 and y0 <= y1. Membership is "any
// part of the box", not "wholly inside": a rectangle that grazes an item's corner has
// reached it, which is what a user dragging a band across a cluster expects.

// The rect between two board-space points, in reading order. The drag may run in any
// direction, so the corners are sorted rather than assumed.
export function dragRect(from, to) {
  return {
    x0: Math.min(from.x, to.x), y0: Math.min(from.y, to.y),
    x1: Math.max(from.x, to.x), y1: Math.max(from.y, to.y),
  };
}

// The box's four corners in board space, rotated about its centre — the same maths as
// geometry.js's topLeftCorner, applied to all four so the polygon is explicit.
export function boxCorners(box) {
  const a = (box.rotation || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([ux, uy]) => ({
    x: cx + (ux * box.w / 2) * c - (uy * box.h / 2) * s,
    y: cy + (ux * box.w / 2) * s + (uy * box.h / 2) * c,
  }));
}

// The axes to test for separation: the two world axes (the rect's own edges) and the box's
// two rotated axes. A separating axis proves the shapes apart; no axis left means they
// overlap or touch. Touching counts as reached, so the comparison is strict on one side.
function axesFor(box) {
  const a = (box.rotation || 0) * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return [[1, 0], [0, 1], [c, s], [-s, c]];
}

function project(points, [ax, ay]) {
  let min = Infinity, max = -Infinity;
  for (const p of points) {
    const d = p.x * ax + p.y * ay;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return { min, max };
}

// Does the rect reach any part of the (possibly rotated) box? Separating-axis test between
// two convex quadrilaterals, so a rotated item is its true diamond and not its bounding box.
export function rectTouchesBox(rect, box) {
  if (!rect || !box) return false;
  const rectCorners = [
    { x: rect.x0, y: rect.y0 }, { x: rect.x1, y: rect.y0 },
    { x: rect.x1, y: rect.y1 }, { x: rect.x0, y: rect.y1 },
  ];
  const itemCorners = boxCorners(box);
  for (const axis of axesFor(box)) {
    const a = project(rectCorners, axis);
    const b = project(itemCorners, axis);
    if (a.max < b.min || b.max < a.min) return false;
  }
  return true;
}

// The selection a marquee writes: every item the rect reaches, added to the selection that
// existed at press. The base ids keep their order (the user's earlier picks read first) and
// new members follow in paint order, so repeated moves never reshuffle the set.
export function marqueeSelection(items, rect, base) {
  const out = new Set(base);
  for (const it of items) {
    if (out.has(it.id)) continue;
    if (rectTouchesBox(rect, it)) out.add(it.id);
  }
  return out;
}
