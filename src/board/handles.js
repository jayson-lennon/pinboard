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
//             overlapping the item. Plus, for a view that asks for it (a note), a right-edge
//             midpoint grip that changes only the width.
//
// Sizes are SCREEN pixels, divided by the camera scale to get board units, so the grab area
// is about the hand and not the board. At low zoom that would make four rotation circles
// wider than the item itself, so both are clamped to a fraction of the item's shorter edge:
// the handles shrink, but keep their shape and their layering. The rotation zone's cap is
// MUCH larger than the grip's (ROTATE_CAP_FACTOR x) for two reasons: a live ring must
// always survive the clamp (a 34px-tall note would otherwise give both the same 13.6px and
// the grip would cover the zone entirely), and rotation is grabbed in the open board
// around the item, where reach is free — only the GRIP has to stay modest because it is
// painted on the item. The zone is clipped to outside the item anyway, so a wide reach
// costs nothing inside it.
import { CONFIG } from '../core/keys.js';

// A resize grip never exceeds this times the item's shorter edge, in board units.
export const ZOOM_CLAMP_FRACTION = 0.4;
// The rotation zone's cap, as a multiple of the grip's. Well above 1: the ring stays live
// on a short item AND stays wide on a real one (a 200px-tall item gets a 180px zone).
export const ROTATE_CAP_FACTOR = 2.25;

export const CORNERS = ['nw', 'ne', 'sw', 'se'];

// A screen-pixel diameter as a board-unit diameter at `scale`, clamped to `cap`.
export function boardDiameter(diameter, item, scale = 1, capFactor = ZOOM_CLAMP_FRACTION) {
  const s = scale > 0 ? scale : 1;
  const cap = capFactor * Math.min(item.w, item.h);
  return Math.min(diameter / s, cap);
}

// Every handle for one item, in paint order: the four rotation zones first (under), then the
// four resize grips, then the edge grip when the view wants one. Each entry:
//   { name, kind: 'rotate'|'resize', corner?: 'nw'|'ne'|'sw'|'se', edge?: true, size }
// `name` is what goes in data-handle and what the drag carries ('rotate-se', 'se', 'e').
// `corner` goes in data-corner: the stylesheet keys every shape rule on data-corner and
// data-kind, never on the name, so one rule serves a corner's zone and its grip alike.
export function handlesFor(item, { edge = false, scale = 1 } = {}) {
  const resize = boardDiameter(CONFIG.handleResize, item, scale);
  // The zone's cap is strictly larger than the grip's, so even fully clamped (a short note,
  // a far zoom-out) a ring of (ROTATE_CAP_FACTOR - 1) x the grip's reach stays live.
  const rotate = Math.max(boardDiameter(CONFIG.handleRotate, item, scale, ZOOM_CLAMP_FRACTION * ROTATE_CAP_FACTOR), resize);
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
