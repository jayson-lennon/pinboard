// The notes slice: the speaker notes layer — the second layer every tab has, above the canvas.
//
// A presenter puts remarks here that live in board space (they pan and zoom with the tab's
// camera) and never reach the recorded frame, because the layer is OFF at every load. Each tab
// carries its own notes content in board.json (a `notes: true` flag on an item or a stroke —
// see core/state.js), so duplicating a tab copies it.
//
// This slice owns exactly one piece of state: whether the layer is SHOWING. That flag is
// board-wide, is never saved, starts off at every load, and survives a tab switch. It is
// published through host.setLayer, never through the store: a toggle changes no item, marks
// nothing dirty, schedules no save and pushes no history entry.
//
// What it does NOT own: the notes items and strokes themselves. They live in the model like
// any other content, and the board and draw slices paint them — told which layer is showing
// through host.onLayer, exactly as the draw slice learns about the spotlight. A slice never
// reaches into another, so this one holds no reference to either.
//
// The one element it does own is the OVERLAY: the translucent tint that says at a glance the
// layer is on. It is the notes layer's frame — it holds the board's notes item layer (the
// board appends to it), the connections slice's notes layer (it appends its own SVG there)
// and — in the band directly above it — the draw slice's notes stage, and sits above
// everything except the chrome. Each slice's part of the speaker notes layer is therefore in
// its own place: the two inside the overlay are in the one subtree that shows and hides as a
// whole, and no slice reaches into another's to put it there (this slice builds the empty
// elements, names them by id, and the owning slice finds its own). It is a true overlay: the
// canvas's items, strokes and connections stay painted beneath the tint, unreachable, so a
// note is read against the slide it belongs to, ink included. The board owns the items half
// (the canvas item layer is made inert, never hidden), the draw slice the strokes half (the
// notes layer's strokes are on a stage of their own, directly above this overlay) and the
// connections slice the lines half; this slice owns only the wash and the flag.
import { bindBindings } from './keys.js';

export class Notes {
  constructor(host) {
    this.host = host;
    this.showing = false;   // never saved, never in the store: off at every load

    // The overlay, above every content band and below the chrome (see notes.css for the
    // bands). It is hidden until the layer is first shown, so a board that never toggles it
    // paints nothing extra.
    const overlay = document.createElement('div');
    overlay.className = 'notes-overlay';
    overlay.hidden = true;
    // The notes item layer lives INSIDE the overlay so the tint, the items and the layer's
    // visibility are one subtree: showing or hiding the overlay is the whole toggle. The board
    // finds it by this id and applies the tab's camera to it, exactly as it does to the canvas
    // item layer.
    const items = document.createElement('div');
    items.id = 'notes-item-layer';
    // The connections slice's SVG mounts here, so the speaker notes layer's lines are inside
    // the same overlay as its items. It is appended BEFORE the item layer: the two are then
    // siblings in one stacking context, and DOM order is what puts the lines beneath the
    // items unless the saved setting lifts them — the same two bands the canvas's lines have
    // relative to the canvas's items (see the connections slice's stylesheet).
    const connections = document.createElement('div');
    connections.id = 'notes-connection-layer';
    overlay.appendChild(connections);
    overlay.appendChild(items);
    // The overlay goes INSIDE #board, not beside it, and that placement is what makes the
    // notes layer behave exactly like the canvas. #board is the event surface: it tracks the
    // pointer, it drives an item drag, a pan, a marquee and the wheel. The canvas's item layer
    // is its child, so a press on a canvas item bubbles to it. Notes items must bubble too,
    // so their layer sits under #board as well — with no second set of listeners and no route
    // that can drift from the canvas's. Stacking is unaffected: #board establishes no stacking
    // context (no z-index, transform or opacity of its own), so the overlay's z-index is
    // resolved among #app's children — above the canvas's strokes, below the notes layer's
    // strokes (the draw slice's second stage) and the chrome.
    document.getElementById('board').appendChild(overlay);
    this.overlay = overlay;
    this.itemLayer = items;

    host.registerCell('layer', { get: () => this.showing });
    this.publish();
  }

  // The one writer. Tells the host, which replays to the board, the draw slice and the
  // connections slice; each re-renders from the model for the layer that is now showing.
  // Nothing is emitted on the store.
  publish() {
    this.overlay.hidden = !this.showing;
    this.host.setLayer(this.showing);
  }

  setShowing(on) {
    const next = !!on;
    if (next === this.showing) return;
    this.showing = next;
    this.publish();
  }

  toggle() { this.setShowing(!this.showing); }
}

export function activate(host) {
  const notes = new Notes(host);
  host.attachBindings(bindBindings(() => notes.toggle()));
  return notes;
}
