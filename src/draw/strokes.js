// Stroke data → Konva node (board coordinates). This is the only file in the draw slice
// that touches Konva; the tools table and geometry in tools.js stay pure.
import Konva from 'konva';

export function nodeFor(s, inProgress = false) {
  const common = {
    id: s.id,
    stroke: s.color,
    strokeWidth: s.width,
    lineJoin: 'round',
    lineCap: 'round',
    strokeScaleEnabled: false,
    listening: false,
    draggable: false,
    perfectDrawEnabled: !inProgress,
  };
  let node;
  if (s.tool === 'freehand') {
    node = new Konva.Line({ ...common, points: s.points, tension: 0.4 });
  } else if (s.tool === 'line' || s.tool === 'arrow') {
    const [x0, y0, x1, y1] = s.points;
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const head = Math.min(18 + s.width * 2, len * 0.6);
    const ux = dx / len, uy = dy / len;
    // Shorten the shaft so the arrowhead tip lands exactly on the end point.
    const sx = x1 - ux * head * 0.8, sy = y1 - uy * head * 0.8;
    node = new Konva.Group({ ...common, x: 0, y: 0 });
    node.add(new Konva.Line({ ...common, points: [x0, y0, sx, sy] }));
    if (s.tool === 'arrow') {
      node.add(new Konva.Line({
        ...common, closed: true, fill: s.color,
        points: [x1, y1, x1 - ux * head - uy * head * 0.5, y1 - uy * head + ux * head * 0.5, x1 - ux * head + uy * head * 0.5, y1 - uy * head - ux * head * 0.5],
      }));
    }
  } else if (s.tool === 'rect') {
    node = new Konva.Rect({ ...common, x: Math.min(s.points[0], s.points[2]), y: Math.min(s.points[1], s.points[3]), width: Math.abs(s.points[2] - s.points[0]), height: Math.abs(s.points[3] - s.points[1]) });
  } else if (s.tool === 'ellipse') {
    const cx = (s.points[0] + s.points[2]) / 2, cy = (s.points[1] + s.points[3]) / 2;
    node = new Konva.Ellipse({ ...common, x: cx, y: cy, radiusX: Math.abs(s.points[2] - s.points[0]) / 2, radiusY: Math.abs(s.points[3] - s.points[1]) / 2 });
  }
  return node;
}

// Update the in-progress node from stroke data without recreating it.
export function updateNode(node, s) {
  if (!node) return;
  if (s.tool === 'freehand') { node.points(s.points); return; }
  const [x0, y0, x1, y1] = s.points;
  if (s.tool === 'rect') {
    node.setAttrs({ x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) });
  } else if (s.tool === 'ellipse') {
    node.setAttrs({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, radiusX: Math.abs(x1 - x0) / 2, radiusY: Math.abs(y1 - y0) / 2 });
  } else {
    // line / arrow: swap the group for a freshly built one (cheap; 2 children max)
    const fresh = nodeFor(s, true);
    const parent = node.getParent();
    const idx = node.zIndex();
    node.destroy();
    parent.add(fresh);
    fresh.zIndex(idx);
    return fresh;
  }
}
