// The notes slice: the speaker notes layer — the second layer every tab has, above the canvas.
//
// A presenter puts remarks here that live in board space (they pan and zoom with the tab's
// camera) and never reach the recorded frame, because the layer is OFF at every load. Each tab
// carries its own notes content in board.json (a `notes: true` marker on an item or a stroke —
// see core/layers.js), so duplicating a tab copies it.
//
// The LAYER itself is not this slice's. A board layer is a first-class thing: core/layers.js
// is its value, and the board builds its element — the whole sheet, wash and content — from
// that value (board/layer-stack.js). The canvas and the speaker notes layer are two instances
// of one structure; every content slice paints into each, and neither layer knows the other
// exists. So showing this layer can take nothing from the canvas: a layer's content is never
// filtered by which layer is showing.
//
// This slice owns exactly two things. Whether the layer is SHOWING — one flag, board-wide,
// never saved, off at every load, surviving a tab switch, and each page's own — and the one
// thing that makes the speaker notes layer look like itself: the wash's colour (notes.css).
// The toggle flips the flag and tells the stack, which shows and hides whole layers.
import { bindBindings } from './keys.js';

export class Notes {
  constructor(host) {
    this.showing = false;   // never saved, never in the store: off at every load
    // The board owns the layers and activates before this slice; its 'layers' cell is the
    // read face. Taken once, here: the stack exists from the moment the board does.
    this.layers = host.cell('layers');
  }

  // The one writer of the flag. It changes no item: nothing is emitted on the store, so a
  // toggle marks nothing dirty, schedules no save and pushes no history entry. The stack
  // shows or hides the layers' elements; every gesture on a layer that stops showing has
  // been released by the slice that owns it before the layer moves.
  //
  // The flag and the stack are written together, and the flag is what a reader of this
  // slice asks. If the stack's face were missing, the flag would say one thing and the
  // screen another — so that is an error, never a quiet no-op.
  setShowing(on) {
    const next = !!on;
    if (next === this.showing) return;
    if (!this.layers) throw new Error('notes: the board published no layer stack');
    this.showing = next;
    this.layers.toggleTop();
  }

  toggle() { this.setShowing(!this.showing); }
}

export function activate(host) {
  const notes = new Notes(host);
  host.attachBindings(bindBindings(() => notes.toggle()));
  return notes;
}
