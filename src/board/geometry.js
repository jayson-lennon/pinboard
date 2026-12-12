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
// `extraKeys` adds model fields a view's grip drag also changes (a label's fontSize), so the
// drag's undo restores them together with the geometry.
export function snapshot(item, extraKeys = []) {
  const s = { x: item.x, y: item.y, w: item.w, h: item.h, rotation: item.rotation };
  for (const k of extraKeys) s[k] = item[k];
  return s;
}

// Which resize mode a corner drag runs in. Proportional is the default for every item type;
// Ctrl held switches to free (width and height independent). Read on EVERY pointer move, so
// a Ctrl tap mid-drag flips the next recompute rather than being latched at pointer-down.
export function resizeMode(ctrlKey) {
  return ctrlKey ? 'free' : 'proportional';
}

// Corner-grip resize in one of two modes. Proportional (the default) keeps the aspect: the
// item's own at pointer-down, or the view's intrinsic aspect (an image's file, a PDF page)
// when it has one — so releasing Ctrl mid-drag puts a stretched item back to its true shape.
// The dominant drag axis drives the size so a near-vertical drag still grows the item instead
// of pinning it to a tiny width. Free solves each axis from its own delta. Both modes fix the
// corner opposite the grip and floor each axis at 16px.
// Returns the new { x, y, w, h }; the item is not mutated.
export function resize(start, handle, dx, dy, aspect, mode = 'proportional') {
  const s = start;
  const hz = handle.includes('w'), vt = handle.includes('n');
  let w, h;
  if (mode === 'free') {
    w = Math.max(16, s.w + (hz ? -dx : dx));
    h = Math.max(16, s.h + (vt ? -dy : dy));
  } else {
    // Which corner is fixed: the one opposite the grip.
    const w0 = Math.abs(dx) >= Math.abs(dy) ? s.w + (hz ? -dx : dx) : (s.h + (vt ? -dy : dy)) * aspect;
    w = Math.max(16, w0);
    h = Math.max(16 / aspect, w / aspect);
    w = h * aspect;
  }
  const x = hz ? s.x + s.w - w : s.x;
  const y = vt ? s.y + s.h - h : s.y;
  return { x, y, w, h };
}

// Edge-grip resize: change only the width, keeping the LEFT EDGE where it is in board space,
// for an item rotated by `deg`. `from`/`to` are board-space points at pointer-down and now.
//
// Two facts make this non-obvious:
//  1. The width change is the projection of the pointer's travel onto the item's OWN x-axis
//     (the item may be rotated), not the board's.
//  2. The wrapper's CSS transform is `translate(x, y) rotate(deg)` with transform-origin at
//     the CENTRE, so growing `w` with `x, y` held fixed slides the whole box: the centre moves
//     by dw/2 along the rotated x-axis and the left edge goes with it (38 px for a 45° label
//     widened by 100 px). So `x, y` are SOLVED from the left edge's midpoint, which stays put:
//        L = (x + w/2, y + h/2) + R(θ)·(-w/2, 0)
//        x = L.x - w/2 + (w/2)·cos θ ;  y = L.y - h/2 + (w/2)·sin θ
// The height is never touched: a view whose height follows its content re-reports it.
export function resizeWidth(start, from, to, min = 16) {
  const rad = (start.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const dw = (to.x - from.x) * cos + (to.y - from.y) * sin;   // travel along the item's x-axis
  const w = Math.max(min, start.w + dw);
  const cx = start.x + start.w / 2, cy = start.y + start.h / 2;   // start centre
  const L = { x: cx + (-start.w / 2) * cos, y: cy + (-start.w / 2) * sin };   // left-edge midpoint (fixed)
  return {
    x: L.x - w / 2 + (w / 2) * cos,
    y: L.y - start.h / 2 + (w / 2) * sin,
    w,
    h: start.h,
  };
}

// The world position of a box's TOP-LEFT corner under the CSS transform
// translate(x, y) rotate(θ) with transform-origin at the centre.
export function topLeftCorner(box) {
  const a = (box.rotation || 0) * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  return { x: cx + (-box.w / 2) * c - (-box.h / 2) * s, y: cy + (-box.w / 2) * s + (-box.h / 2) * c };
}

// The axis-aligned bounding box, in board space, of everything on a tab: each item's rotated
// footprint (all four corners, the same maths as topLeftCorner) and every stroke's points.
// Rotation is honoured because a tilted item's footprint is wider than its box; the centre of
// a lone item is the same either way, but a group's extents are not. Null when the tab holds
// nothing, so the caller decides what "nothing to centre on" means. A stroke's width is not
// added: its points are the stroke, and a few pixels of pen never move a centre meaningfully.
export function contentBounds(items, strokes = []) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x, y) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const it of items) {
    if (!it || !Number.isFinite(it.x) || !Number.isFinite(it.y)) continue;
    const a = (it.rotation || 0) * Math.PI / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    for (const [ux, uy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      grow(cx + (ux * it.w / 2) * c - (uy * it.h / 2) * s, cy + (ux * it.w / 2) * s + (uy * it.h / 2) * c);
    }
  }
  for (const st of strokes) {
    const p = st?.points;
    if (!Array.isArray(p)) continue;
    for (let i = 0; i + 1 < p.length; i += 2) grow(p[i], p[i + 1]);
  }
  if (minX === Infinity) return null;
  return { minX, minY, maxX, maxY };
}

// Re-solve a box's x, y so its top-left corner sits at `anchor`, for a box whose HEIGHT just
// changed under rotation (a label re-wrapping): with transform-origin at the centre, a height
// change alone would slide the box. The corner is the anchor (not the edge's midpoint) so an
// un-rotated label grows DOWNWARD from a fixed top, as a text object does. w and h are as given.
export function anchorTopLeft(box, anchor) {
  const a = (box.rotation || 0) * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return { ...box, x: anchor.x - box.w / 2 + (box.w / 2) * c - (box.h / 2) * s, y: anchor.y - box.h / 2 + (box.w / 2) * s + (box.h / 2) * c };
}

// The geometry that puts an item back to the box it had at import, or null when the item has
// no import size (a board from before the field existed) — the caller does nothing then. The
// TOP-LEFT CORNER stays where it is, for the same reason a label's re-wrap anchors there: the
// box rotates about its centre, so a size change alone would slide it. A label's import size
// carries a font size; it comes back with the box so the two land together (the view then
// re-measures the text and the board applies that height, exactly as after a grip drag).
export function resetSize(item) {
  const imp = item?.importSize;
  if (!imp || !(imp.w > 0) || !(imp.h > 0)) return null;
  const box = anchorTopLeft({ ...item, w: imp.w, h: imp.h }, topLeftCorner(item));
  const out = { x: box.x, y: box.y, w: imp.w, h: imp.h };
  if (imp.fontSize > 0) out.fontSize = imp.fontSize;
  return out;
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

// ---- screen-space rects, for the interact hit area ----
// A rect is { x0, y0, x1, y1 } in screen px (DOMRect order: x0 <= x1, y0 <= y1). The board
// stores one per interacted item: its rotated box united with its mounted toolbar's box,
// so "the pointer is over this item" is one containment test that includes the bar.

export function rectContains(r, p) {
  if (!r || !p) return false;
  return p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
}

// The smallest rect covering both. Either may be null (an item with no mounted toolbar);
// a rect with x0 > x1 or y0 > y1 (a box measured before layout) is treated as absent so it
// can never drag the union out to a bogus far corner.
const sane = (r) => (r && r.x0 <= r.x1 && r.y0 <= r.y1 ? r : null);
export function rectsUnion(a, b) {
  a = sane(a); b = sane(b);
  if (!a) return b;
  if (!b) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

// The axis-aligned rect covering a list of screen points (an item's four rotated corners).
// Null for an empty list, so an item with no geometry has no hit area rather than one at
// the origin.
export function rectOfPoints(points) {
  if (!points || points.length === 0) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x0, y0, x1, y1 };
}

// A DOMRect-shaped box (getBoundingClientRect) as a rect, or null when it has no area.
export function rectOfBox(b) {
  if (!b || b.width <= 0 || b.height <= 0) return null;
  return { x0: b.left, y0: b.top, x1: b.right, y1: b.bottom };
}

// The topmost item whose (possibly rotated) box contains a board-space point, or null.
// Items are painted in array order (the board sets zIndex = index + 1), so the LAST match
// wins. Rotation is about the item's centre: the point is un-rotated into the item's own
// frame and compared against the unrotated box. Only the content box is tested — the chip
// and control bar sit above it and are covered by the wrapper's own pointerenter instead.
export function itemAt(items, point) {
  let hit = null;
  for (const it of items) {
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    const a = -(it.rotation || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const dx = point.x - cx, dy = point.y - cy;
    const lx = dx * c - dy * s, ly = dx * s + dy * c;
    if (Math.abs(lx) <= it.w / 2 && Math.abs(ly) <= it.h / 2) hit = it;
  }
  return hit;
}
