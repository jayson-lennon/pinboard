// Drawing layer (Konva). Strokes are plain data in the board model (tab.strokes);
// Konva is a view that is rebuilt from that data.
//
// Trap avoidance: the Konva stage is a top-level element that is NEVER css-transformed.
// The camera is applied to the Konva layer (layer.scale / layer.position), so Konva's own
// pointer math stays correct. The stage has pointer-events:none unless a drawing tool is active.
import Konva from 'konva';
import { uid } from './core/state.js';


export class DrawLayer {
  constructor(store, shell, board, host) {
    this.store = store;
    this.shell = shell;
    this.board = board;
    this.tool = 'select';
    this.color = '#ff3b30';
    this.width = 4;
    this.live = null;       // in-progress stroke data
    this.liveNode = null;   // in-progress Konva node

    this.stage = new Konva.Stage({ container: host, listening: false });
    this.layer = new Konva.Layer();
    this.stage.add(this.layer);
    this.resize();
    window.addEventListener('resize', () => this.resize());

    // Strokes are authored in board coordinates; we feed Konva stage (screen) coords
    // and convert with the camera.
    this.stage.on('pointerdown', (e) => this.onDown(e));
    this.stage.on('pointermove', (e) => this.onMove(e));
    this.stage.on('click', (e) => this.onClick(e));
    // Finish strokes on window, not the stage: if the pointer is released over chrome
    // (rail/toolbar) Konva sees a mouseleave and never emits pointerup.
    window.addEventListener('pointerup', (e) => { if (this.live) this.onUp(e); });
    window.addEventListener('pointercancel', (e) => { if (this.live) this.onUp(e); });
    window.addEventListener('blur', () => { if (this.live) this.cancel(); });

    store.on((kind, extra) => {
      if (kind === 'tab') { this.live = null; this.rebuild(); return; }
      if (kind === 'camera') { this.applyCamera(); return; }
      if (kind === 'change') this.rebuild();
      if (extra?.label === 'color') this.color = extra.color;
    });
    this.rebuild();
    this.applyCamera();
  }

  resize() {
    this.stage.width(window.innerWidth);
    this.stage.height(window.innerHeight);
  }

  applyCamera() {
    const c = this.board.camera;
    this.layer.scale({ x: c.scale, y: c.scale });
    this.layer.position({ x: c.x, y: c.y });
    // Keep stroke width constant on screen regardless of zoom (shapes only; Groups don't have it).
    this.layer.getChildren().forEach((g) => (g.getChildren ? g.getChildren() : [g]).forEach((n) => n.strokeScaleEnabled?.(false)));
    this.layer.batchDraw();
  }

  setTool(tool) {
    this.tool = tool;
    const active = tool !== 'select';
    this.stage.listening(active);
    this.stage.container().style.pointerEvents = active ? 'auto' : 'none';
    this.stage.container().style.cursor = active ? 'crosshair' : 'default';
    if (!active && this.live) this.cancel();
  }

  setColor(c) { this.color = c; }
  setWidth(w) { this.width = w; }

  // ---------- model → view ----------
  rebuild() {
    this.layer.destroyChildren();
    for (const s of this.store.tab.strokes) this.layer.add(nodeFor(s));
    this.applyCamera();
  }

  // ---------- pointer (stage coords = screen px) ----------
  toBoard(pos) { return this.board.camera.toBoard(pos.x, pos.y); }

  onDown(e) {
    if (this.tool === 'select') return;
    if (this.tool === 'eraser') { this.eraseAt(this.toBoard(e.target.getStage().getPointerPosition())); return; }
    e.evt.preventDefault();
    const p = this.toBoard(this.stage.getPointerPosition());
    // Shapes (line/arrow/rect/ellipse) hold two points (start, end); seed both with the start.
    const pts = this.tool === 'freehand' ? [p.x, p.y] : [p.x, p.y, p.x, p.y];
    this.live = { id: uid('st'), tool: this.tool, color: this.color, width: this.width, points: pts };
    this.liveNode = nodeFor(this.live, true);
    this.layer.add(this.liveNode);
  }

  onMove(e) {
    if (!this.live) return;
    e.evt.preventDefault();
    const p = this.toBoard(this.stage.getPointerPosition());
    if (this.live.tool === 'freehand') {
      const pts = this.live.points;
      const lx = pts[pts.length - 2], ly = pts[pts.length - 1];
      if (Math.hypot(p.x - lx, p.y - ly) * this.board.camera.scale < 1.5) return; // decimate
      this.live.points.push(p.x, p.y);
    } else {
      this.live.points = [this.live.points[0], this.live.points[1], p.x, p.y];
      if (e.evt.shiftKey) this.constrainLive();
    }
    this.liveNode = updateNode(this.liveNode, this.live) || this.liveNode;
    this.layer.batchDraw();
  }

  constrainLive() {
    // Shift: straight lines (0/45/90), squares, circles.
    const [x0, y0, x1, y1] = this.live.points;
    if (this.live.tool === 'rect' || this.live.tool === 'ellipse') {
      const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      this.live.points = [x0, y0, x0 + Math.sign(x1 - x0 || 1) * s, y0 + Math.sign(y1 - y0 || 1) * s];
      return;
    }
    const dx = x1 - x0, dy = y1 - y0;
    const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const len = Math.hypot(dx, dy);
    this.live.points = [x0, y0, x0 + Math.cos(ang) * len, y0 + Math.sin(ang) * len];
  }

  onUp(e) {
    if (!this.live) return;
    (e.evt || e).preventDefault?.();
    const s = this.live;
    this.live = null;
    this.liveNode = null;
    const tooSmall = s.tool !== 'freehand' && Math.hypot(s.points[2] - s.points[0], s.points[3] - s.points[1]) < 2 / this.board.camera.scale;
    if (tooSmall || (s.tool === 'freehand' && s.points.length < 4)) { this.rebuild(); return; }
    this.commit(s);
  }

  cancel() {
    this.live = null;
    this.liveNode = null;
    this.rebuild();
  }

  commit(stroke) {
    const strokes = this.store.tab.strokes;
    strokes.push(stroke);
    this.store.history.push({
      label: 'draw',
      undo: () => { const i = strokes.indexOf(stroke); if (i >= 0) strokes.splice(i, 1); },
      redo: () => { strokes.push(stroke); },
    });
    this.store.emit('change', { label: 'draw' });
  }

  eraseAt(p) {
    // Whole-stroke eraser: hit-test in screen space with a tolerance.
    const strokes = this.store.tab.strokes;
    const hit = [...strokes].reverse().find((s) => strokeHit(s, p, 6 / this.board.camera.scale));
    if (!hit) return;
    const idx = strokes.indexOf(hit);
    strokes.splice(idx, 1);
    this.store.history.push({
      label: 'erase',
      undo: () => { strokes.splice(idx, 0, hit); },
      redo: () => { const i = strokes.indexOf(hit); if (i >= 0) strokes.splice(i, 1); },
    });
    this.store.emit('change', { label: 'erase' });
  }

  onClick(e) {
    if (this.tool !== 'eraser') return;
    this.eraseAt(this.toBoard(this.stage.getPointerPosition()));
  }
}

// ---------- stroke data → Konva node (board coordinates) ----------
function nodeFor(s, inProgress = false) {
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
function updateNode(node, s) {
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

function segDist(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x0) * dx + (py - y0) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}
