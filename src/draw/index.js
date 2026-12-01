// The draw slice: the Konva layer, the tools, the toolbar buttons, and the tool keys.
//
// Trap avoidance: the Konva stage is a top-level element that is NEVER css-transformed.
// The camera is applied to the Konva layer (layer.scale / layer.position), so Konva's own
// pointer math stays correct. The stage has pointer-events:none unless a drawing tool is active.
//
// Strokes are plain data in the board model (tab.strokes); Konva is a view rebuilt from it.
//
// This slice OWNS setTool: a tool switch touches the board (a non-select tool clears the
// selection), the Konva stage (listening on/off), and the mode — which it computes from the
// board's 'interacted' cell so returning to the select tool lands back in INTERACT when an
// item was being interacted with. Nothing outside this slice knows a tool name.
import Konva from 'konva';
import { uid } from '../core/ids.js';
import { CONFIG } from '../core/keys.js';
import { TOOLS, constrain, tooSmall, strokeHit, isDrawingTool } from './tools.js';
import { bindRows } from './keys.js';
import { nodeFor, updateNode } from './strokes.js';
import { mountToolbar } from './toolbar.js';

export class DrawLayer {
  constructor(host) {
    this.host = host;
    this.store = host.store();
    this.tool = 'select';
    this.color = CONFIG.defaultColor;
    this.width = CONFIG.defaultWidth;
    this.live = null;       // in-progress stroke data
    this.liveNode = null;   // in-progress Konva node

    this.stage = new Konva.Stage({ container: document.getElementById('draw-layer'), listening: false });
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

    // The board publishes its camera through the 'camera' cell.
    host.store().on((kind) => {
      if (kind === 'tab') { this.live = null; this.rebuild(); return; }
      if (kind === 'camera') { this.applyCamera(); return; }
      if (kind === 'change') this.rebuild();
    });

    // The board publishes the spotlight (dim everything but the selected item). Strokes are
    // one Konva layer, so the whole layer dims together; no stroke geometry is consulted.
    // Set on the LAYER, never per node: rebuild() recreates every node on each change.
    host.onSpotlight((on) => { this.layer.opacity(on ? 0.25 : 1); this.layer.batchDraw(); });

    // The board is already in the store before any slice activates (main.js loads it first),
    // and nothing emits 'change' after boot — only 'camera' does, which moves the layer but
    // never populates it. So the view must render its loaded model itself, exactly as Board's
    // constructor renders its items; a view that waits for an event stays empty until the
    // first edit or tab switch.
    this.rebuild();
  }

  resize() {
    this.stage.width(window.innerWidth);
    this.stage.height(window.innerHeight);
  }

  camera() { return this.host.cell('camera')?.get(); }

  applyCamera() {
    const c = this.camera();
    if (!c) return;
    this.layer.scale({ x: c.scale, y: c.scale });
    this.layer.position({ x: c.x, y: c.y });
    // Keep stroke width constant on screen regardless of zoom (shapes only; Groups don't have it).
    this.layer.getChildren().forEach((g) => (g.getChildren ? g.getChildren() : [g]).forEach((n) => n.strokeScaleEnabled?.(false)));
    this.layer.batchDraw();
  }

  // The one place the active tool changes. Publishes the tool (the board follows it),
  // flips the stage's listening, and sets the mode from the board's interacted cell.
  setTool(tool) {
    this.tool = tool;
    const active = isDrawingTool(tool);
    this.stage.listening(active);
    this.stage.container().style.pointerEvents = active ? 'auto' : 'none';
    this.stage.container().style.cursor = active ? 'crosshair' : 'default';
    if (!active && this.live) this.cancel();
    const interacted = !!this.host.cell('interacted')?.get();
    this.host.setMode(active ? 'DRAW' : (interacted ? 'INTERACT' : 'BOARD'), active ? tool : null);
    document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  }

  setColor(c) { this.color = c; this.markSwatch(c); document.documentElement.style.setProperty('--stroke', c); }
  setWidth(w) { this.width = w; this.markWidth(w); }

  markSwatch(color) { document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === color)); }
  markWidth(w) { document.querySelectorAll('.width-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.width) === w)); }

  // ---------- model → view ----------
  rebuild() {
    this.layer.destroyChildren();
    for (const s of this.store.tab.strokes) this.layer.add(nodeFor(s));
    this.applyCamera();
  }

  // ---------- pointer (stage coords = screen px) ----------
  toBoard(pos) { return this.camera().toBoard(pos.x, pos.y); }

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
      if (Math.hypot(p.x - lx, p.y - ly) * this.camera().scale < 1.5) return; // decimate
      this.live.points.push(p.x, p.y);
    } else {
      this.live.points = [this.live.points[0], this.live.points[1], p.x, p.y];
      if (e.evt.shiftKey) this.live.points = constrain(this.live.tool, this.live.points);
    }
    this.liveNode = updateNode(this.liveNode, this.live) || this.liveNode;
    this.layer.batchDraw();
  }

  onUp(e) {
    if (!this.live) return;
    (e.evt || e).preventDefault?.();
    const s = this.live;
    this.live = null;
    this.liveNode = null;
    if (tooSmall(s, this.camera().scale)) { this.rebuild(); return; }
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
    this.host.emit('change');
  }

  eraseAt(p) {
    // Whole-stroke eraser: hit-test in screen space with a tolerance.
    const strokes = this.store.tab.strokes;
    const hit = [...strokes].reverse().find((s) => strokeHit(s, p, 6 / this.camera().scale));
    if (!hit) return;
    const idx = strokes.indexOf(hit);
    strokes.splice(idx, 1);
    this.store.history.push({
      label: 'erase',
      undo: () => { strokes.splice(idx, 0, hit); },
      redo: () => { const i = strokes.indexOf(hit); if (i >= 0) strokes.splice(i, 1); },
    });
    this.host.emit('change');
  }

  onClick(e) {
    if (this.tool !== 'eraser') return;
    this.eraseAt(this.toBoard(this.stage.getPointerPosition()));
  }
}

export function activate(host) {
  const draw = new DrawLayer(host);
  // The board publishes its camera as a live { x, y, scale } object; the draw slice reads it.
  host.attachRows(bindRows((name) => draw.setTool(name)));
  host.registerSlot('draw', (toolbar) => mountToolbar(toolbar, TOOLS, {
    onTool: (name) => draw.setTool(name),
    onColor: (c) => draw.setColor(c),
    onWidth: (w) => draw.setWidth(w),
  }));
  draw.setTool('select');
  draw.setColor(CONFIG.defaultColor);
  draw.setWidth(CONFIG.defaultWidth);
  return draw;
}
