// The selection handles, as data. Pure: no DOM, no state. The board asks this module which
// handles an item has and how big each one is, and builds the elements from the answer; the
// stylesheet styles them by `data-kind`, not by name. That split is what makes the SHAPE a
// stylesheet concern: a square grip is one `border-radius` change, not a rewrite here.
//
// Two kinds, in paint order (the list order IS the DOM order, so a later entry paints over an
// earlier one):
//   rotate  — one per corner, INVISIBLE, a large circle centred ON the corner. It is painted
//             under the resize grip on the same corner, so only its outer ring is live: the
//             pointer inside the item never rotates it, and a grab aimed at the corner
//             always resizes. It exists so rotation is reachable without any visible chrome
//             on a recorded frame.
//   resize  — one per corner, the visible grip: a circle centred on the corner, half of it
//             overlapping the item. Plus, for a view that asks for it (a label), a right-edge
//             midpoint grip that changes only the width.
//
// Sizes are SCREEN pixels, divided by the camera scale to get board units, so the grab area
// is about the hand and not the board. At low zoom that would make four rotation circles
// wider than the item itself, so both are clamped: the handles shrink, but keep their shape
// and their layering. WHAT each is clamped against differs, because the two are shaped by
// different edges. A GRIP is painted on the item, so it is capped by the item's SHORTER edge
// — it must never span the item. A ZONE is a ring that goes AROUND the item, and its room is
// the item's LONGER edge: a link card 480 wide and 40 tall has plenty of board to its sides,
// and capping its zone by the 40 would strangle the ring to nothing. The zone's cap is also
// a multiple (ROTATE_CAP_FACTOR) of the grip's, so a live ring survives even a far zoom-out.
// The zone is clipped to outside the item anyway, so a wide reach costs nothing inside it.
import { CONFIG } from '../core/keys.js';

// A resize grip never exceeds this times the item's shorter edge, in board units.
export const ZOOM_CLAMP_FRACTION = 0.4;
// The rotation zone's cap, as a multiple of the grip's. Well above 1: the ring stays live
// on a short item AND stays wide on a real one (a 200px-tall item gets a 180px zone).
export const ROTATE_CAP_FACTOR = 2.25;

export const CORNERS = ['nw', 'ne', 'sw', 'se'];

// A screen-pixel diameter as a board-unit diameter at `scale`, clamped to `capFactor` times
// the item's shorter (`short`) or longer (`long`) edge.
export function boardDiameter(diameter, item, scale = 1, capFactor = ZOOM_CLAMP_FRACTION, edge = 'short') {
  const s = scale > 0 ? scale : 1;
  const span = edge === 'long' ? Math.max(item.w, item.h) : Math.min(item.w, item.h);
  return Math.min(diameter / s, capFactor * span);
}

// Every handle for one item, in paint order: the four rotation zones first (under), then the
// four resize grips, then the edge grip when the view wants one. Each entry:
//   { name, kind: 'rotate'|'resize', corner?: 'nw'|'ne'|'sw'|'se', edge?: true, size }
// `name` is what goes in data-handle and what the drag carries ('rotate-se', 'se', 'e').
// `corner` goes in data-corner: the stylesheet keys every shape rule on data-corner and
// data-kind, never on the name, so one rule serves a corner's zone and its grip alike.
export function handlesFor(item, { edge = false, scale = 1 } = {}) {
  const resize = boardDiameter(CONFIG.handleResize, item, scale);
  // The zone is capped by the LONGER edge (see the header) and its cap is strictly larger
  // than the grip's, so even fully clamped (a far zoom-out) a ring stays live between them.
  const rotate = Math.max(
    boardDiameter(CONFIG.handleRotate, item, scale, ZOOM_CLAMP_FRACTION * ROTATE_CAP_FACTOR, 'long'), resize);
  const out = [];
  for (const corner of CORNERS) out.push({ name: `rotate-${corner}`, kind: 'rotate', corner, size: rotate });
  for (const corner of CORNERS) out.push({ name: corner, kind: 'resize', corner, size: resize });
  if (edge) out.push({ name: 'e', kind: 'resize', edge: true, size: resize });
  return out;
}

// Is a dragged handle a rotation zone? ('rotate-nw' … 'rotate-se'.)
export function isRotate(handle) {
  return typeof handle === 'string' && handle.startsWith('rotate');
}
