// The drawing tools, as data, and the pure geometry that serves them. No Konva, no DOM:
// everything here is testable in Node. draw/strokes.js turns a stroke into a Konva node.

// Every tool the draw slice offers. `key` is its binding; `select` is the no-tool.
// The toolbar buttons and the key bindings are both generated from this table, so a new tool
// is one entry here plus its node builder in strokes.js.
export const CONNECT_TOOL = 'connect';

export const TOOLS = [
  { name: 'select', key: 'v', label: 'Select' },
  { name: 'freehand', key: 'p', label: 'Pen' },
  { name: 'line', key: 'l', label: 'Line' },
  { name: 'arrow', key: 'a', label: 'Arrow' },
  { name: 'rect', key: 'r', label: 'Rect' },
  { name: 'ellipse', key: 'o', label: 'Ellipse' },
  { name: 'eraser', key: 'e', label: 'Eraser' },
  // The connect tool: no stroke, but it takes the tool slot so a key switch lands in it and
  // the board follows. Its button is the connections slice's (the draw toolbar skips it).
  { name: CONNECT_TOOL, key: 'c', label: 'Connect', toolbar: false },
];

export const toolByName = (name) => TOOLS.find((t) => t.name === name) || null;
// A tool that takes the drawing stage and authors a stroke. `select` and the connect tool do
// not: the stage must not intercept their pointer events, which belong to the items.
export const isDrawingTool = (name) => name !== 'select' && name !== CONNECT_TOOL;

// The page mode a tool switch lands in. A drawing tool owns DRAW and names itself; the
// connect tool owns CONNECT and names itself (the board follows it); select returns to
// INTERACT or BOARD from the board's interacted cell.
export function modeFor(tool, interacted) {
  if (tool === CONNECT_TOOL) return 'CONNECT';
  if (isDrawingTool(tool)) return 'DRAW';
  return interacted ? 'INTERACT' : 'BOARD';
}

// Shift constrains a two-point stroke: straight lines (0/45/90), squares, circles.
// Returns the constrained points; the stroke is not mutated.
export function constrain(tool, points) {
  const [x0, y0, x1, y1] = points;
  if (tool === 'rect' || tool === 'ellipse') {
    const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    return [x0, y0, x0 + Math.sign(x1 - x0 || 1) * s, y0 + Math.sign(y1 - y0 || 1) * s];
  }
  const dx = x1 - x0, dy = y1 - y0;
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return [x0, y0, x0 + Math.cos(ang) * len, y0 + Math.sin(ang) * len];
}

// A stroke is too small to keep. A two-point shape is judged by the distance between its
// points in SCREEN pixels (2px, so the threshold in board units is 2/scale); a freehand is
// judged by its point count. DrawLayer.onUp calls this before committing.
export function tooSmall(stroke, scale) {
  const p = stroke.points;
  if (stroke.tool === 'freehand') return p.length < 4;
  return Math.hypot(p[2] - p[0], p[3] - p[1]) < 2 / scale;
}

// Distance from point p to a stroke's path (board units). Cheap and good enough for erasing.
export function strokeHit(s, p, tol) {
  if (s.tool === 'rect' || s.tool === 'ellipse') {
    const x0 = Math.min(s.points[0], s.points[2]), x1 = Math.max(s.points[0], s.points[2]);
    const y0 = Math.min(s.points[1], s.points[3]), y1 = Math.max(s.points[1], s.points[3]);
    if (s.tool === 'rect') {
      const nearH = p.x >= x0 - tol && p.x <= x1 + tol && (Math.abs(p.y - y0) <= tol || Math.abs(p.y - y1) <= tol);
      const nearV = p.y >= y0 - tol && p.y <= y1 + tol && (Math.abs(p.x - x0) <= tol || Math.abs(p.x - x1) <= tol);
      return nearH || nearV;
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2 || 1, ry = (y1 - y0) / 2 || 1;
    const v = ((p.x - cx) / rx) ** 2 + ((p.y - cy) / ry) ** 2;
    return Math.abs(Math.sqrt(v) - 1) * Math.min(rx, ry) <= tol;
  }
  const pts = s.points;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    if (segDist(p.x, p.y, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]) <= tol) return true;
  }
  return false;
}

export function segDist(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x0) * dx + (py - y0) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

// True when segment p1→p2 crosses or touches segment p3→p4: the orientation signs must
// straddle on both pairs, or an endpoint lies on the other segment (collinear included).
export function segmentsIntersect(p1, p2, p3, p4) {
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const d1 = cross(p3, p4, p1), d2 = cross(p3, p4, p2), d3 = cross(p1, p2, p3), d4 = cross(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const onSegment = (a, b, p) => Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) && Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y);
  if (d1 === 0 && onSegment(p3, p4, p1)) return true;
  if (d2 === 0 && onSegment(p3, p4, p2)) return true;
  if (d3 === 0 && onSegment(p1, p2, p3)) return true;
  if (d4 === 0 && onSegment(p1, p2, p4)) return true;
  return false;
}

// True when a stroke's path comes within `tol` (board units) of the sweep segment a→b
// (both {x, y} in board units). The eraser tests the whole segment between two pointer
// samples, so a fast sweep cannot skip a thin stroke that lies between them.
// Polyline strokes (freehand/line/arrow) are exact: two segments hit when they cross or
// sit within tol of each other. Rect/ellipse walk the sweep segment in tol/2 steps through
// the point test, which keeps the shape maths in strokeHit alone and bounds the miss by tol/2.
export function strokeHitSegment(s, a, b, tol) {
  const pts = s.points;
  if (s.tool === 'rect' || s.tool === 'ellipse') {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(len / (tol / 2)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      if (strokeHit(s, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, tol)) return true;
    }
    return false;
  }
  // A dot (one point, no segments) is hit when the sweep passes within tol of the point.
  if (pts.length < 4) return segDist(pts[0], pts[1], a.x, a.y, b.x, b.y) <= tol;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const p = { x: pts[i], y: pts[i + 1] }, q = { x: pts[i + 2], y: pts[i + 3] };
    if (segmentsIntersect(a, b, p, q)) return true;
    const d = Math.min(segDist(a.x, a.y, p.x, p.y, q.x, q.y), segDist(b.x, b.y, p.x, p.y, q.x, q.y),
      segDist(p.x, p.y, a.x, a.y, b.x, b.y), segDist(q.x, q.y, a.x, a.y, b.x, b.y));
    if (d <= tol) return true;
  }
  return false;
}
