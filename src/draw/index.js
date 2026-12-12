// The draw slice: the Konva layers, the tools, the toolbar buttons, and the tool keys.
//
// Trap avoidance: each Konva stage is a top-level element that is NEVER css-transformed.
// The camera is applied to the Konva layer inside it (layer.scale / layer.position), so
// Konva's own pointer math stays correct. A stage has pointer-events:none unless a drawing
// tool is active AND the stage is for the layer showing.
//
// Strokes are plain data in the board model (tab.strokes); Konva is a view rebuilt from it.
//
// Every tab has two LAYERS (core/layers.js), and there is ONE STAGE PER LAYER: a layer's
// strokes live in a Konva stage mounted in that layer's own element. The slice is handed each
// layer's mount by the board's layer stack, builds the same thing into each, and each stage
// holds its own layer's strokes only — whatever layer is showing. Nothing here is told when
// a layer is shown or hidden, and no stage is emptied, hidden or rebuilt because another
// layer was toggled: the layers' elements are shown and hidden as whole sheets by the stack,
// and this slice's stages go with them.
//
// What the showing layer decides here is INPUT only, read from the stack at the moment of
// use and never kept: which stage listens for a press, and which layer a new stroke is
// created on. `stage`/`layer` are the CANVAS's, so a reader of the draw handle (the pan specs
// read `draw.layer`'s position and opacity) is reading the canvas's strokes; `notesStage`/
// `notesLayer` are the speaker notes layer's.
//
// This slice OWNS setTool: a tool switch touches the board (a non-select tool clears the
// selection), the Konva stages (listening on/off), and the mode — which it computes from
// the board's 'interacted' cell so returning to the select tool lands back in INTERACT when an
// item was being interacted with. Nothing outside this slice knows a tool name.
import Konva from 'konva';
import { uid } from '../core/ids.js';
import { CANVAS, NOTES, layerOf, onLayer, onLayers } from '../core/layers.js';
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

    // The stages, one per layer, each mounted in its layer's strokes mount. A Konva stage
    // is a top-level element that is never CSS-transformed (the camera is applied to the
    // Konva layer inside it), and a layer's strokes mount is an untransformed band inside the
    // layer's sheet, so the stage goes straight into it.
    this.layersApi = host.cell('layers');
    this.stagesByLayer = new Map();
    this.layersByLayer = new Map();
    for (const layer of this.layersApi.all) {
      const mount = this.layersApi.mount(layer, 'strokes');
      // The two ids are what the specs read; each is this slice's own container either way.
      if (layer === CANVAS) mount.id = 'draw-layer';
      if (layer === NOTES) mount.id = 'draw-layer-notes';
      const stage = new Konva.Stage({ container: mount, listening: false });
      const konvaLayer = new Konva.Layer();
      stage.add(konvaLayer);
      this.stagesByLayer.set(layer, stage);
      this.layersByLayer.set(layer, konvaLayer);
    }
    this.stage = this.stagesByLayer.get(CANVAS);
    this.layer = this.layersByLayer.get(CANVAS);
    this.notesStage = this.stagesByLayer.get(NOTES);
    this.notesLayer = this.layersByLayer.get(NOTES);
    this.resize();
    window.addEventListener('resize', () => this.resize());

    // Strokes are authored in board coordinates; we feed Konva stage (screen) coords
    // and convert with the camera. Both stages take the same handlers: a press is a press,
    // and which layer it lands on is no decision at all — it is the layer of the STAGE that
    // received it. Only the showing layer's stage listens (syncListening), so that is the
    // only stage a press can reach; the layer is read back from the stage, never from a flag.
    for (const stage of this.stages()) {
      stage.on('pointerdown', (e) => this.onDown(e));
      stage.on('pointermove', (e) => this.onMove(e));
    }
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

    // The board publishes the spotlight (dim everything but the selected item). No stroke
    // geometry is consulted: the whole layer dims together, and both layers dim alike. Set on
    // the LAYER, never per node: rebuild() recreates every node on each change.
    host.onSpotlight((on) => {
      for (const layer of this.layers()) { layer.opacity(on ? 0.25 : 1); layer.batchDraw(); }
    });

    // Nothing subscribes to the showing layer here; the stack tells this slice about a layer
    // change at the two moments it needs one.
    //
    // BEFORE the fact moves, for the layer going away: a stroke or an eraser sweep in flight
    // on it is ended, so the stroke is dropped and the sweep gets its undo entry against the
    // layer it was begun on — never half of one and half of the other.
    //
    // AFTER the fact has moved, for the layer now shown: which stage listens, and which wears
    // the crosshair, follow from the tool and the layer showing. Re-derived here, from the new
    // fact — NOT in the release hook, where the fact still names the layer going away, and
    // doing it there would leave the old stage listening and the new one dead until the next
    // tool change. The tool itself is untouched by a layer change: what was chosen keeps
    // working, on the layer switched to.
    for (const layer of this.layersApi.all) {
      this.layersApi.onRelease(layer, () => { if (this.live) this.cancel(); this.endSweep(); });
      this.layersApi.onShown(layer, () => { this.syncListening(); this.syncCursor(); });
    }

    // The board is already in the store before any slice activates (main.js loads it first),
    // and nothing emits 'change' after boot — only 'camera' does, which moves the layers but
    // never populates them. So the view must render its loaded model itself, exactly as
    // Board's constructor renders its items; a view that waits for an event stays empty until
    // the first edit or tab switch.
    this.rebuild();
  }

  // Every stage, and every Konva layer, for the sweeps that must reach each alike (the
  // camera, the spotlight, the resize).
  stages() { return [...this.stagesByLayer.values()]; }
  layers() { return [...this.layersByLayer.values()]; }

  resize() {
    for (const stage of this.stages()) { stage.width(window.innerWidth); stage.height(window.innerHeight); }
  }

  // Put each stage's listening flag right for the tool and the layer showing. Listening is
  // the ONE rule for which stage a press can land on: a drawing tool must be active, and the
  // stage must be for the layer showing. The stack shows and hides whole layers, so a hidden
  // layer's stage is not on screen at all; but a layer BENEATH the showing one is on screen,
  // and its stage must not listen — or an invisible sheet of it would take every press, and a
  // pan, a marquee or an item's drag on the showing layer would never start.
  syncListening() {
    const active = isDrawingTool(this.tool);
    const showing = this.layersApi.showing();
    for (const [layer, stage] of this.stagesByLayer) {
      const listens = active && layer === showing;
      stage.listening(listens);
      stage.container().style.pointerEvents = listens ? 'auto' : 'none';
    }
  }

  // The crosshair says "a press here draws" — so it is on only for the stage that listens.
  syncCursor() {
    const active = isDrawingTool(this.tool);
    const showing = this.layersApi.showing();
    for (const [layer, stage] of this.stagesByLayer) {
      stage.container().style.cursor = active && layer === showing ? 'crosshair' : 'default';
    }
  }

  camera() { return this.host.cell('camera')?.get(); }

  // Both Konva layers take the SAME camera, written in the same breath, so the two sets of
  // strokes move and scale together and can never drift apart.
  applyCamera() {
    const c = this.camera();
    if (!c) return;
    for (const layer of this.layers()) {
      layer.scale({ x: c.scale, y: c.scale });
      layer.position({ x: c.x, y: c.y });
      // Keep stroke width constant on screen regardless of zoom (shapes only; Groups don't have it).
      layer.getChildren().forEach((g) => (g.getChildren ? g.getChildren() : [g]).forEach((n) => n.strokeScaleEnabled?.(false)));
      layer.batchDraw();
    }
  }

  // The one place the active tool changes. Publishes the tool (the board follows it),
  // flips the stage's listening, and sets the mode from the board's interacted cell.
  setTool(tool) {
    this.tool = tool;
    const active = isDrawingTool(tool);
    this.syncListening();
    this.syncCursor();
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
  // Rebuild every stage from the model: each is filled from its own layer's strokes, exactly
  // as the model holds them. The same work per stage whatever is showing — so nothing about
  // a layer toggle reaches here.
  rebuild() {
    for (const [layer, konvaLayer] of this.layersByLayer) {
      konvaLayer.destroyChildren();
      for (const s of onLayers(layer, this.store.tab.strokes)) konvaLayer.add(nodeFor(s));
    }
    this.applyCamera();
  }

  // ---------- pointer (stage coords = screen px) ----------
  toBoard(pos) { return this.camera().toBoard(pos.x, pos.y); }

  onDown(e) {
    if (this.tool === 'select') return;
    if (this.tool === 'eraser') {
      // A press erases what is under it at once (a click needs no movement), and the sweep
      // continues from here on every move until pointer-up.
      const p = this.pointerOn(e);
      this.sweep = { last: p, removed: [] };
      this.eraseSweepSegment(p, p);
      return;
    }
    e.evt.preventDefault();
    const p = this.pointerOn(e);
    // Shapes (line/arrow/rect/ellipse) hold two points (start, end); seed both with the start.
    const pts = this.tool === 'freehand' ? [p.x, p.y] : [p.x, p.y, p.x, p.y];
    // The stroke is created on the layer of the stage that took the press — and a stroke on
    // the canvas carries no marker at all, so a board with no notes strokes stays byte for
    // byte what it was.
    this.live = onLayer(this.pressedLayer, { id: uid('st'), tool: this.tool, color: this.color, width: this.width, points: pts });
    this.liveNode = nodeFor(this.live, true);
    this.layersByLayer.get(this.pressedLayer).add(this.liveNode);
  }

  // The press or move's position, in board units, read from the STAGE THAT RECEIVED IT. Only
  // the stage for the layer showing listens, and it is the only one with a pointer position,
  // so its reading is the press. (The event's target is the stage itself: its nodes do not
  // listen, and a Stage's getStage() answers itself.) The stage is also what says which layer
  // the press is on: the layer whose mount the stage was built in, read back from it here.
  pointerOn(e) {
    const stage = e.target.getStage();
    this.pressedLayer = this.layerOfStage(stage);
    return this.toBoard(stage.getPointerPosition());
  }

  // The layer a stage belongs to: the one its mount is in.
  layerOfStage(stage) {
    for (const [layer, s] of this.stagesByLayer) if (s === stage) return layer;
    throw new Error('draw: a press reached a stage that belongs to no layer');
  }

  onMove(e) {
    if (this.sweep) {
      // Eraser: test the whole segment since the last sample, not just this point. A fast
      // sweep jumps between pointer events, and a thin stroke in that gap would be skipped.
      e.evt.preventDefault();
      const p = this.pointerOn(e);
      this.eraseSweepSegment(this.sweep.last, p);
      this.sweep.last = p;
      return;
    }
    if (!this.live) return;
    e.evt.preventDefault();
    const p = this.pointerOn(e);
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
    this.layersByLayer.get(this.pressedLayer).batchDraw();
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
  // Only the layer the sweep began on is erased. Another layer's strokes may be on screen
  // beneath the one being erased, so the model is the only thing that can tell them apart:
  // each stroke's layer is compared with the sweep's HERE. The other stage does not listen
  // (syncListening), which keeps a press off it, and this filter is what keeps a sweep that
  // outlives the layer it began on (ended by the stack's release before the layer is hidden)
  // from ever eating the other layer's strokes. The eraser on one layer removes no stroke of
  // the other.
  eraseSweepSegment(a, b) {
    const strokes = this.store.tab.strokes;
    const tol = 6 / this.camera().scale;
    let removedAny = false;
    for (let i = 0; i < strokes.length; i++) {
      if (layerOf(strokes[i]) !== this.pressedLayer) continue;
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
