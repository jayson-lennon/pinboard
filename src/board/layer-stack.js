// The layer stack: every board layer's element, built from its layer value.
//
// This is the one module that makes a layer's element. It belongs to the board slice — the
// slice that owns the event surface the layers are built inside and the one showing fact —
// and it imports only the pure vocabulary (core/layers.js), like every other board module. A layer's VALUE is core's;
// a layer's ELEMENT is the board's. It is called once per layer, with the
// same code for both, and nothing here branches on which layer it is building: what differs
// between the canvas and the speaker notes layer is the value handed in and the place it has
// in LAYERS. A third layer would be a third value, not a third case.
//
// The shape of one layer's element, bottom to top:
//
//   .board-layer[data-layer=<id>]          a stacking context; shown or hidden as a whole
//     .layer-wash[.notes-overlay]           the translucent wash, under everything the layer paints
//     .layer-grid                           the mount for the grid
//     .layer-connections                    the mount for the connections
//     .layer-items                          the mount for the item wrappers
//     .layer-strokes                        the mount for the strokes
//
// A layer is a sheet: everything on it is inside its element, so showing or hiding the
// element is the whole of showing or hiding the layer. The wash sits at the BOTTOM of its own
// sheet, which is why the layer's own ink is never tinted by it, while every layer below is.
//
// The five mounts are named by kind. A content slice asks for the mount of the kind it
// paints and fills it; it never builds, moves, hides or empties a layer's element, and it is
// never told which layer is showing on a paint path. Which mounts take the pointer is decided
// here, from the one showing fact this module owns.

// The mounts of a layer's element, in the order they stack.
//
// Imported here so the builder has one definition of them; `LAYERS` comes from the same
// module and is the list the stack is built over.
import { LAYERS } from '../core/layers.js';

export const MOUNTS = Object.freeze(['grid', 'connections', 'items', 'strokes']);

export class LayerStack {
  // `host` is the element the layers are built inside — the board's event surface. Every
  // pointer listener the board owns stays on that surface, once; the layers add none, so a
  // press on any layer's content bubbles along exactly the path it always did.
  constructor(doc, host) {
    this.host = host;
    this.layers = new Map();      // layer value -> { layer, el, mounts, wash }
    this.releases = new Map();    // layer value -> Set<fn>, run before the layer stops being shown
    this.showns = new Map();      // layer value -> Set<fn>, run after the layer is the one shown
    this._showing = null;
    for (const layer of LAYERS) this.layers.set(layer, this.build(doc, layer));
    // The lowest layer is showing at boot: the canvas, which is never saved as screen state
    // and is what a recording must open on.
    this._showing = LAYERS[0];
    this.apply();
  }

  build(doc, layer) {
    const el = doc.createElement('div');
    el.className = 'board-layer';
    el.dataset.layer = layer.id;
    // The sheet's place in the stack is the layer's own — written, not left to DOM order.
    // A sheet is one stacking context, so this one number carries every band inside it.
    el.style.zIndex = String(LAYERS.indexOf(layer) + 1);
    const wash = doc.createElement('div');
    // The class that says which wash this is belongs to the slice that chose its colour: the
    // speaker notes layer's orange is the notes slice's, and `notes-overlay` is the class its
    // stylesheet styles. The canvas layer's wash is nothing at all.
    wash.className = layer.notes ? 'layer-wash notes-overlay' : 'layer-wash';
    const mounts = {};
    for (const kind of MOUNTS) {
      const m = doc.createElement('div');
      m.className = `layer-${kind}`;
      m.dataset.layer = layer.id;
      mounts[kind] = m;
    }
    el.append(wash, ...MOUNTS.map((k) => mounts[k]));
    this.host.appendChild(el);
    return { layer, el, wash, mounts };
  }

  // Every layer, bottom to top.
  all() { return LAYERS; }

  // The mount of one kind on one layer. The only way a slice reaches into a layer.
  mount(layer, kind) {
    const built = this.layers.get(layer);
    if (!built || !MOUNTS.includes(kind)) throw new Error(`layer stack: no "${kind}" mount on the "${layer?.id}" layer`);
    return built.mounts[kind];
  }

  // The one showing fact. Read here, at the moment of use, by whoever gates input or
  // creation; it is never handed out as a value to keep.
  showing() { return this._showing; }

  // Show one layer: it takes the pointer, and every layer above it is hidden as a whole. A
  // hidden layer is display:none, so nothing on it can be an event target, and the layer
  // shown stays painted beneath the wash of any layer above it that is on screen.
  //
  // Nothing below the shown layer is hidden: a layer is an overlay on the ones beneath it,
  // and their content is what the layer is read against.
  //
  // Every layer that stops being the one shown runs its release hooks first: a gesture in
  // flight on it is ended by the slice that owns it, while the layer is still what the user
  // sees. That is exactly the layer that was showing. A layer that was hidden and is being
  // raised over was never taking input, so nothing can be in flight on it; and the layer
  // being shown is becoming the one that takes input, so it is not released.
  show(layer) {
    if (!this.layers.has(layer)) throw new Error(`layer stack: no "${layer?.id}" layer`);
    if (layer === this._showing) return;
    this.release(this._showing);
    this._showing = layer;
    this.apply();
    this.shown(layer);
  }

  // The canvas showing, for a page that must hold no screen state (a follower). It is
  // show() on the lowest layer, so it runs the same release hooks.
  reset() { this.show(LAYERS[0]); }

  // One layer's element: the whole sheet, wash and mounts. For the board's own sweeps over
  // a layer's content; a content slice only ever needs a mount.
  element(layer) {
    const built = this.layers.get(layer);
    if (!built) throw new Error(`layer stack: no "${layer?.id}" layer`);
    return built.el;
  }

  // Run what was registered to run before a layer stops being shown.
  release(layer) {
    for (const fn of this.releases.get(layer) ?? []) fn();
  }

  // Run what was registered to run once a layer IS the one shown.
  shown(layer) {
    for (const fn of this.showns.get(layer) ?? []) fn();
  }

  // A layer change has two moments, and a slice is told about the one it needs:
  //
  //   onRelease  runs BEFORE the fact moves, for the layer that stops being shown. A gesture
  //               in flight on it is ended there, by the slice that owns it, while the layer
  //               is still the one the user sees.
  //   onShown    runs AFTER the fact has moved, for the layer that is now shown. Whatever
  //               follows from which layer is showing — what listens, what is live — is
  //               re-derived there from the new fact. It must NOT be derived in a release
  //               hook: there the fact still names the layer going away.
  //
  // These are the only things any slice is told about a layer change, and neither is told
  // what to paint: a layer's content never depends on which one is showing.
  onRelease(layer, fn) {
    if (!this.releases.has(layer)) this.releases.set(layer, new Set());
    this.releases.get(layer).add(fn);
    return () => this.releases.get(layer)?.delete(fn);
  }

  onShown(layer, fn) {
    if (!this.showns.has(layer)) this.showns.set(layer, new Set());
    this.showns.get(layer).add(fn);
    return () => this.showns.get(layer)?.delete(fn);
  }

  // Write the showing fact to the elements — all of it, in one place. A layer is shown
  // while it is at or below the showing one; those above it are hidden as a whole. A layer
  // below the showing one stays painted as the ghost the overlay is read against, but takes
  // no input: `inert` on the sheet is what makes that true, and nothing weaker would be.
  // pointer-events cannot do it — it is inherited, and a view may set it back on its own
  // content (an interacted item's shield drops exactly that way), and whatever runs inside an
  // iframe was never this document's to reach. `inert` covers pointer hit-testing, focus and
  // the frame alike, whatever a descendant says.
  apply() {
    const top = LAYERS.indexOf(this._showing);
    for (const [i, layer] of LAYERS.entries()) {
      const { el } = this.layers.get(layer);
      el.hidden = i > top;
      el.dataset.showing = i === top ? 'true' : 'false';
      el.inert = i !== top;
    }
  }
}
