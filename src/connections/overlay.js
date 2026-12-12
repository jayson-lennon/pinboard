// The connections overlay: an SVG layer that draws connections as straight segments
// between the two items' rotated-box boundaries, with optional arrowheads. It is a VIEW —
// the model is the truth and every render is rebuilt from it.
//
// There is ONE per board layer. A tab has two layers, the canvas and the speaker notes, and
// a connection joins two items on a single one of them — so each board layer's lines are
// drawn by a layer of their own, in that board layer's own place in the stack. The canvas
// layer is a child of #board; the notes layer is a child of an element the notes slice
// keeps inside its overlay for it (#notes-connection-layer), beside the notes item layer, so
// it shows and hides with the rest of the speaker notes layer. Neither layer is rebuilt, emptied or hidden because the
// other one's board layer toggled: what each draws follows from the model alone.
//
// Why a layer of its own rather than a guest inside another:
//   - #item-layer carries the camera transform AND is emptied by the board's teardown, and
//     #draw-layer is a Konva stage that destroyChildren()s on every rebuild. Neither can host
//     this SVG.
//   - #notes-item-layer is the same: a zero-size origin the board transforms and empties. An
//     SVG inside it would take the camera transform twice — once in CSS, once on this
//     layer's own <g> — so the notes layer is its SIBLING, not its child.
//   - so each layer applies the camera itself (one SVG transform) and listens to the board's
//     events to know when to redraw: 'change' (a model edit), 'tab' (a switch), and 'camera'
//     (a pan/zoom glide — the ONLY signal that moves items without a change).
//
// Pointer events pass through: the SVGs have pointer-events: none, so panning and item
// presses behave exactly as before. A press on a line is found by the board's own pointer
// path (see the Connect tool), not by hit-testing here.
//
// Colour: a connection with no stored colour draws in var(--accent), so it follows the theme.

import { DEFAULT_CONNECTION_WIDTH } from '../core/state.js';
import { trimmedSegment, arrowHead } from './geometry.js';

const NS = 'http://www.w3.org/2000/svg';

export class ConnectionLayer {
  // `notes` says which board layer this SVG draws for and where it mounts: false is the
  // canvas, a child of #board; true is the speaker notes layer, a child of the element the
  // notes slice keeps for it inside the notes overlay. It is fixed at construction — a layer never changes which board layer it
  // draws for. The name is carried as a data attribute, so the two can be told apart on
  // screen without depending on which was appended first.
  constructor(host, { camera, items, connections, above, notes = false }) {
    this.host = host;
    this.camera = camera;
    this.items = items;
    this.connections = connections;
    this.above = above;      // () => bool: connections paint above strokes
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.classList.add('connection-layer');
    this.svg.dataset.layer = notes ? 'notes' : 'canvas';
    this.group = document.createElementNS(NS, 'g');
    // The live preview while a link is being dragged: a separate group so a full render()
    // (which empties `group`) never touches it, and the two share the camera transform.
    this.preview = document.createElementNS(NS, 'g');
    this.preview.classList.add('connection-preview-group');
    this.svg.append(this.group, this.preview);
    (notes ? document.getElementById('notes-connection-layer') : document.getElementById('board')).appendChild(this.svg);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    this.svg.setAttribute('width', String(window.innerWidth));
    this.svg.setAttribute('height', String(window.innerHeight));
    this.setPaintOrder();
    this.render();
  }

  // Which z-band the layer sits in. Two saved states: below items (a dense graph must not
  // cover the documents it relates) or above strokes (a recording may need the opposite).
  // The board-wide flag is model state, so this follows it on every render.
  setPaintOrder() {
    this.svg.classList.toggle('connection-above', !!this.above());
  }

  applyCamera() {
    const c = this.camera();
    if (!c) return;
    const t = `translate(${c.x} ${c.y}) scale(${c.scale})`;
    this.group.setAttribute('transform', t);
    this.preview.setAttribute('transform', t);
  }

  // The in-progress link: a line from the from-item's boundary to the board point under the
  // pointer. Null hides it. Board coordinates (the group is camera-transformed).
  setPreview(seg, stroke, width) {
    this.preview.textContent = '';
    if (!seg) return;
    const p = document.createElementNS(NS, 'line');
    p.classList.add('connection-preview-line');
    p.setAttribute('x1', String(seg.start.x)); p.setAttribute('y1', String(seg.start.y));
    p.setAttribute('x2', String(seg.end.x)); p.setAttribute('y2', String(seg.end.y));
    p.setAttribute('stroke', stroke || 'var(--accent)');
    p.setAttribute('stroke-width', String(width ?? DEFAULT_CONNECTION_WIDTH));
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-dasharray', '6 5');
    this.preview.appendChild(p);
  }

  clearPreview() { this.preview.textContent = ''; }

  // Rebuild every line from the model. Cheap at the scale a board holds, and correctness
  // by construction: there is no incremental state that can drift from the items.
  render() {
    this.applyCamera();
    this.setPaintOrder();
    this.group.textContent = '';
    const byId = new Map(this.items().map((it) => [it.id, it]));
    for (const c of this.connections()) {
      const from = byId.get(c.from), to = byId.get(c.to);
      if (!from || !to) continue; // normalize already guarantees this, but a mid-delete render may race
      const g = document.createElementNS(NS, 'g');
      g.dataset.id = c.id;
      g.classList.add('connection');
      g.dataset.arrow = c.arrow || 'none';
      this.group.appendChild(g);
      // Geometry is filled in by draw(); it needs the trim maths and the arrowhead.
      g._from = from;
      g._to = to;
      g._model = c;
      g._headFrom = null;
      g._headTo = null;
    }
    this.draw();
  }

  // Place one connection's path and arrowheads from the live item geometry. Kept separate
  // from render() so a camera-only repaint (applyCamera) does not rebuild the DOM.
  draw() {
    for (const g of this.group.children) {
      const { _from: from, _to: to, _model: c } = g;
      if (!from || !to) continue;
      const seg = trimmedSegment(from, to);
      if (!seg) { g.textContent = ''; continue; }
      // A connection with no stored colour paints in the theme accent, so it follows a theme
      // change live; the SVG stroke takes the CSS variable as its value.
      const stroke = c.color || 'var(--accent)';
      const width = c.width ?? DEFAULT_CONNECTION_WIDTH;
      // The head is large (double the old size) so it reads at any zoom; the shaft is drawn
      // SHORT of the tip by the head's length at an end, so a rounded line-cap never pokes
      // out past the arrowhead. A head is only drawn when the segment is long enough to hold
      // it; a tiny segment keeps a plain line.
      const size = 22 + width * 3;
      const len = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
      const headTo = c.arrow === 'to' || c.arrow === 'both';
      const headFrom = c.arrow === 'from' || c.arrow === 'both';
      const long = len > size * 1.4;
      const trimTo = long && headTo ? size : 0;
      const trimFrom = long && headFrom ? size : 0;
      const p = document.createElementNS(NS, 'line');
      p.classList.add('connection-line');
      p.setAttribute('x1', String(seg.start.x + seg.dir.x * trimFrom)); p.setAttribute('y1', String(seg.start.y + seg.dir.y * trimFrom));
      p.setAttribute('x2', String(seg.end.x - seg.dir.x * trimTo)); p.setAttribute('y2', String(seg.end.y - seg.dir.y * trimTo));
      p.setAttribute('stroke', stroke);
      p.setAttribute('stroke-width', String(width));
      p.setAttribute('stroke-linecap', 'round');
      g.textContent = '';
      g.appendChild(p);
      if (long && headTo) g.appendChild(headNode(seg.end, seg.dir, size, stroke));
      if (long && headFrom) g.appendChild(headNode(seg.start, { x: -seg.dir.x, y: -seg.dir.y }, size, stroke));
    }
  }

  // A selection/hover class on one line (its bar state is the bar's own, see Bar).
  setActive(id, on) {
    for (const g of this.group.children) g.classList.toggle('connection-active', on && g.dataset.id === id);
  }
}

// A filled arrowhead as a <polygon>, tip at `tip`, pointing along `dir`.
function headNode(tip, dir, size, stroke) {
  const pts = arrowHead(tip, dir.x, dir.y, size).map((p) => `${p.x},${p.y}`).join(' ');
  const poly = document.createElementNS(NS, 'polygon');
  poly.classList.add('connection-arrow');
  poly.setAttribute('points', pts);
  poly.setAttribute('fill', stroke);
  return poly;
}
