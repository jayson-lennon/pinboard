// Pure geometry for connections: the item centres a connection stores, the trim that puts a
// drawn endpoint on the rotated box it attaches to, the arrowhead, and the hit tests.
// No DOM, no store — every function takes numbers and returns numbers, so the unit tier
// covers rotation, the degenerate near-coincident case, and the hit tolerance without a browser.

const rad = (deg) => (deg || 0) * Math.PI / 180;

// A point in an item's own unrotated frame, relative to its centre: rotate the board-space
// vector by -rotation. Rotation is about the centre (the wrapper's transform-origin), so this
// is the box test itself, not an axis-aligned approximation of it.
export function toLocal(item, x, y) {
  const a = -rad(item.rotation), c = Math.cos(a), s = Math.sin(a);
  const dx = x - (item.x + item.w / 2), dy = y - (item.y + item.h / 2);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

export const centreOf = (item) => ({ x: item.x + item.w / 2, y: item.y + item.h / 2 });

// The topmost item (paint order = array order) whose rotated box contains a board point.
// The same test the board uses for a press; a connection's Connect tool needs it and cannot
// import the board's copy.
export function itemAtPoint(items, p) {
  let hit = null;
  for (const it of items) {
    const l = toLocal(it, p.x, p.y);
    if (Math.abs(l.x) <= it.w / 2 && Math.abs(l.y) <= it.h / 2) hit = it;
  }
  return hit;
}

// Distance from an item's centre to its rotated box boundary along a unit board direction
// (dx, dy). A unit vector stays unit under rotation, so the local components are the same
// direction seen from inside the box; the boundary is the smaller of the two axis hits.
export function exitDistance(item, dx, dy) {
  const a = -rad(item.rotation), c = Math.cos(a), s = Math.sin(a);
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;
  const tx = lx === 0 ? Infinity : (item.w / 2) / Math.abs(lx);
  const ty = ly === 0 ? Infinity : (item.h / 2) / Math.abs(ly);
  return Math.min(tx, ty);
}

// The drawn segment between two items, trimmed at each end to the rotated boxes. Returns
// null when the centres coincide (nothing to draw). When the trims meet or cross (overlapping
// boxes, or a segment shorter than the two trims together), the two endpoints are clamped to
// the centre of the span so the line never inverts — it shrinks toward a point rather than
// drawing backwards, and each endpoint stays inside its own box.
export function trimmedSegment(from, to) {
  const a = centreOf(from), b = centreOf(to);
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return null;
  const ux = dx / len, uy = dy / len;
  const ta = Math.min(len, exitDistance(from, ux, uy));
  const tb = Math.min(len, exitDistance(to, -ux, -uy));
  if (ta + tb >= len) {
    const mid = { x: a.x + ux * (len / 2), y: a.y + uy * (len / 2) };
    return { start: mid, end: mid, from: a, to: b, dir: { x: ux, y: uy }, length: len };
  }
  return {
    start: { x: a.x + ux * ta, y: a.y + uy * ta },
    end: { x: b.x - ux * tb, y: b.y - uy * tb },
    from: a,
    to: b,
    dir: { x: ux, y: uy },
    length: len,
  };
}

// A filled arrowhead whose TIP is `tip`, pointing along (dx, dy) — the direction the line
// travels INTO the tip, for the `to` end; pass the negated direction for the `from` end.
// `size` is the head's length in board units.
export function arrowHead(tip, dx, dy, size) {
  const ux = dx, uy = dy;
  const px = -uy, py = ux; // perpendicular
  const bx = tip.x - ux * size, by = tip.y - uy * size;
  const half = size * 0.45;
  return [
    { x: tip.x, y: tip.y },
    { x: bx + px * half, y: by + py * half },
    { x: bx - px * half, y: by - py * half },
  ];
}

// Distance from a point to the segment a→b. Used to decide whether a press is on a line.
export function distanceToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// The connection whose drawn line is within `tol` (board units) of `p`, or null. Later
// connections in the array paint on top, so the last match wins — mirroring the paint order.
export function connectionAt(connections, items, p, tol) {
  const byId = new Map(items.map((it) => [it.id, it]));
  let hit = null;
  for (const c of connections) {
    const from = byId.get(c.from), to = byId.get(c.to);
    if (!from || !to) continue;
    const seg = trimmedSegment(from, to);
    if (!seg) continue;
    if (distanceToSegment(p, seg.start, seg.end) <= tol) hit = c;
  }
  return hit;
}

// The live preview while the Connect tool drags: a segment from the `from` item's boundary
// toward the pointer, ending AT the pointer. Trimmed at the item box on the from side only.
// Null when the pointer is at the item's centre (no direction to draw).
export function previewSegment(from, p) {
  const c = centreOf(from);
  const dx = p.x - c.x, dy = p.y - c.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return null;
  const ux = dx / len, uy = dy / len;
  const t = Math.min(len, exitDistance(from, ux, uy));
  return { start: { x: c.x + ux * t, y: c.y + uy * t }, end: { x: p.x, y: p.y } };
}

// The connections on ONE board layer: those whose two items are both in `items`. A
// connection joins two items on a single layer — the model drops any that straddles — so a
// layer's lines are exactly the ones both of whose ends are among that layer's items. The
// two layers' sets never overlap and together are the tab's whole list.
export function connectionsAmong(connections, items) {
  const ids = new Set(items.map((it) => it.id));
  return connections.filter((c) => ids.has(c.from) && ids.has(c.to));
}
