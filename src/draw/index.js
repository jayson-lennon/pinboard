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
import { isNotes, withNotes } from '../core/state.js';
import { CONFIG } from '../core/keys.js';
import { TOOLS, constrain, tooSmall, strokeHitSegment, isDrawingTool, modeFor } from './tools.js';
import { bindBindings } from './keys.js';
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
    this.sweep = null;      // in-progress eraser sweep: { last, removed: [{ stroke, idx }] }

    this.stage = new Konva.Stage({ container: document.getElementById('draw-layer'), listening: false });
    this.layer = new Konva.Layer();
    this.stage.add(this.layer);
    this.resize();
    window.addEventListener('resize', () => this.resize());

    // Strokes are authored in board coordinates; we feed Konva stage (screen) coords
    // and convert with the camera.
    this.stage.on('pointerdown', (e) => this.onDown(e));
    this.stage.on('pointermove', (e) => this.onMove(e));
    // Finish strokes on window, not the stage: if the pointer is released over chrome
    // (rail/toolbar) Konva sees a mouseleave and never emits pointerup.
    window.addEventListener('pointerup', (e) => { if (this.live) this.onUp(e); else this.endSweep(); });
    window.addEventListener('pointercancel', (e) => { if (this.live) this.onUp(e); else this.endSweep(); });
    window.addEventListener('blur', () => { if (this.live) this.cancel(); this.endSweep(); });

    // The board publishes its camera through the 'camera' cell.
    host.store().on((kind) => {
      if (kind === 'tab') { this.live = null; this.endSweep(); this.rebuild(); return; }
      if (kind === 'camera') { this.applyCamera(); return; }
      if (kind === 'change') this.rebuild();
    });

    // The board publishes the spotlight (dim everything but the selected item). Strokes are
    // one Konva layer, so the whole layer dims together; no stroke geometry is consulted.
    // Set on the LAYER, never per node: rebuild() recreates every node on each change.
    host.onSpotlight((on) => { this.layer.opacity(on ? 0.25 : 1); this.layer.batchDraw(); });

    // The notes slice publishes which layer is showing. Only that layer's strokes have a
    // node: the other layer's are not painted, and — because the eraser can only hit what has
    // a node — cannot be erased. The value is replayed to this late subscriber, and the
    // rebuild() at the end of this constructor already ran for the canvas (the flag is never
    // saved, so it is off at boot), so this call is what keeps the two in step.
    this.notesShowing = false;
    host.onLayer((notes) => {
      // A stroke or an eraser sweep in flight belongs to the layer being hidden. End it
      // first, exactly as a blur does — before the flag moves, so the stroke is committed to
      // (or the sweep's undo entry is recorded against) the layer it was drawn on, and never
      // half of one and half of the other.
      if (this.live) this.cancel();
      this.endSweep();
      this.notesShowing = !!notes;
      this.rebuild();
    });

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
    // Leaving the eraser mid-sweep (a key like V or P) closes the gesture: the strokes it
    // already removed get their one undo entry rather than vanishing with no record.
    if (tool !== 'eraser') this.endSweep();
    const interacted = !!this.host.cell('interacted')?.get();
    // modeFor owns the mapping (DRAW for a drawing tool, CONNECT for the connect tool, else
    // INTERACT/BOARD). Only a tool that owns the stage names itself to setMode.
    this.host.setMode(modeFor(tool, interacted), tool === 'select' ? null : tool);
    document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  }

  setColor(c) { this.color = c; this.markSwatch(c); document.documentElement.style.setProperty('--stroke', c); }
  setWidth(w) { this.width = w; this.markWidth(w); }

  markSwatch(color) { document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === color)); }
  markWidth(w) { document.querySelectorAll('.width-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.width) === w)); }

  // ---------- model → view ----------
  // The strokes on the layer showing now: a hidden layer's strokes have no node here.
  shownStrokes() { return this.store.tab.strokes.filter((s) => isNotes(s) === this.notesShowing); }

  rebuild() {
    this.layer.destroyChildren();
    for (const s of this.shownStrokes()) this.layer.add(nodeFor(s));
    this.applyCamera();
  }

  // ---------- pointer (stage coords = screen px) ----------
  toBoard(pos) { return this.camera().toBoard(pos.x, pos.y); }

  onDown(e) {
    if (this.tool === 'select') return;
    if (this.tool === 'eraser') {
      // A press erases what is under it at once (a click needs no movement), and the sweep
      // continues from here on every move until pointer-up.
      const p = this.toBoard(this.stage.getPointerPosition());
      this.sweep = { last: p, removed: [] };
      this.eraseSweepSegment(p, p);
      return;
    }
    e.evt.preventDefault();
    const p = this.toBoard(this.stage.getPointerPosition());
    // Shapes (line/arrow/rect/ellipse) hold two points (start, end); seed both with the start.
    const pts = this.tool === 'freehand' ? [p.x, p.y] : [p.x, p.y, p.x, p.y];
    // A stroke drawn while the speaker notes layer is showing is drawn ON it — and one drawn
    // on the canvas carries no flag at all, so a board with no notes strokes stays byte for
    // byte what it was.
    const stroke = { id: uid('st'), tool: this.tool, color: this.color, width: this.width, points: pts };
    this.live = this.notesShowing ? withNotes(stroke) : stroke;
    this.liveNode = nodeFor(this.live, true);
    this.layer.add(this.liveNode);
  }

  onMove(e) {
    if (this.sweep) {
      // Eraser: test the whole segment since the last sample, not just this point. A fast
      // sweep jumps between pointer events, and a thin stroke in that gap would be skipped.
      e.evt.preventDefault();
      const p = this.toBoard(this.stage.getPointerPosition());
      this.eraseSweepSegment(this.sweep.last, p);
      this.sweep.last = p;
      return;
    }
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

  // Remove every stroke the sweep segment a→b (board units) touches. Strokes only: items
  // are DOM below the Konva layer and are never consulted. Removed strokes are collected
  // on the sweep so pointer-up can push ONE undo entry for the whole gesture.
  //
  // Only the layer showing is erased. Its strokes are the only ones with a node, so the
  // eraser could not reach the others anyway — but the layer flag is read HERE too, on the
  // model: a sweep that straddles a toggle (n pressed mid-drag) must not go on eating the
  // layer that was just hidden. The eraser on the canvas removes no speaker notes stroke.
  eraseSweepSegment(a, b) {
    const strokes = this.store.tab.strokes;
    const tol = 6 / this.camera().scale;
    let removedAny = false;
    for (let i = 0; i < strokes.length; i++) {
      if (isNotes(strokes[i]) !== this.notesShowing) continue;
      if (!strokeHitSegment(strokes[i], a, b, tol)) continue;
      // The index is recorded against the array as it is NOW, so undo re-inserts ascending.
      this.sweep.removed.push({ stroke: strokes[i], idx: i });
      strokes.splice(i, 1);
      i--;
      removedAny = true;
    }
    if (removedAny) this.host.emit('change');
  }

  // Pointer-up (or cancel, blur, a tool switch, a tab switch) ends the sweep. One gesture,
  // one history entry: undo puts every removed stroke back where it was, redo removes
  // them again. A sweep that removed nothing pushes nothing.
  endSweep() {
    const sweep = this.sweep;
    if (!sweep) return;
    this.sweep = null;
    if (sweep.removed.length === 0) return;
    const strokes = this.store.tab.strokes;
    // Each index was recorded against the array as it stood at that removal, with every
    // earlier removal already gone. So the strokes go back in reverse removal order —
    // last out, first back in — and each lands at its recorded index. Re-inserting in
    // removal order would stack an in-order sweep back reversed.
    const removed = [...sweep.removed].reverse();
    this.store.history.push({
      label: 'erase',
      undo: () => { for (const r of removed) strokes.splice(Math.min(r.idx, strokes.length), 0, r.stroke); },
      redo: () => { for (const r of sweep.removed) { const i = strokes.indexOf(r.stroke); if (i >= 0) strokes.splice(i, 1); } },
    });
    this.host.emit('change');
  }
}

export function activate(host) {
  const draw = new DrawLayer(host);
  // The tool switch, published for the connections slice's own Connect button: a slice never
  // reaches into another, so the button asks the host for the switch.
  host.registerCell('setTool', (name) => draw.setTool(name));
  // The board publishes its camera as a live { x, y, scale } object; the draw slice reads it.
  host.attachBindings(bindBindings((name) => draw.setTool(name)));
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
