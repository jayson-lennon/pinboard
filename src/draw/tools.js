// The drawing tools, as data, and the pure geometry that serves them. No Konva, no DOM:
// everything here is testable in Node. draw/strokes.js turns a stroke into a Konva node.

// Every tool the draw slice offers. `key` is its binding; `select` is the no-tool.
// The toolbar buttons and the key rows are both generated from this table, so a new tool
// is one row here plus its node builder in strokes.js.
export const TOOLS = [
  { name: 'select', key: 'v', label: 'Select' },
  { name: 'freehand', key: 'p', label: 'Pen' },
  { name: 'line', key: 'l', label: 'Line' },
  { name: 'arrow', key: 'a', label: 'Arrow' },
  { name: 'rect', key: 'r', label: 'Rect' },
  { name: 'ellipse', key: 'o', label: 'Ellipse' },
  { name: 'eraser', key: 'e', label: 'Eraser' },
];

export const toolByName = (name) => TOOLS.find((t) => t.name === name) || null;
export const isDrawingTool = (name) => name !== 'select';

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
