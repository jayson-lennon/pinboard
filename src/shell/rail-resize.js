// The rail's resize handle: a thin strip along the rail's inner edge. Dragging it sets the
// rail's width. The strip's position, hit area and cursor are CSS, keyed on
// #app[data-rail-side]; this class only turns pointer X into a width.
//
// During the drag nothing touches the store and nothing emits: the --rail-w variable alone
// moves the rail, the status strip and the hide-for-recording slide (all three read it). The
// store gets the final width on release, with ONE 'change' so persistence schedules a save.
// Not undoable — the rail's width is a layout setting, like its side and the theme.
import { clampRailWidth } from '../core/state.js';

// The width a pointer at `clientX` asks for, given the window, the rail's side, and the
// chrome's inset from the window edge (the CSS --edge). The rail is inset by that much, so
// docked right its inner edge sits at innerWidth - edge - width: the pointer's distance from
// the right edge, less the inset, IS the width; docked left it is clientX - edge. Clamped to
// half the window.
export function widthFromPointer(clientX, innerWidth, side, edge = 0) {
  const raw = side === 'right' ? innerWidth - edge - clientX : clientX - edge;
  return clampRailWidth(raw, innerWidth / 2);
}

export class RailResize {
  constructor(host, el) {
    this.host = host;
    this.el = el;
    this.app = document.getElementById('app');
    this.pointer = null; // the captured pointer id while dragging; null when idle
    this.last = null;    // the last width written during this drag; null until the first move
    // --edge is a CSS value (not themed, but still CSS); read it once so the pure arithmetic
    // stays free of the DOM.
    this.edge = parseFloat(getComputedStyle(this.app).getPropertyValue('--edge')) || 0;
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e));
    // Losing the window mid-drag (alt-tab, a dialog) must still commit and clean up, or the
    // rail is left transition-less with the cursor stuck.
    window.addEventListener('blur', () => { if (this.pointer !== null) this.finish(); });
  }

  onDown(e) {
    if (this.pointer !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    this.pointer = e.pointerId;
    this.last = null;
    this.app.dataset.railResizing = '1';
  }

  // With the pointer captured every move is retargeted to this element — over iframes and the
  // Konva stage too — so the drag never "loses" the pointer over an item.
  onMove(e) {
    if (e.pointerId !== this.pointer) return;
    const w = widthFromPointer(e.clientX, window.innerWidth, this.host.store().board.railSide, this.edge);
    if (w === this.last) return;
    this.last = w;
    this.app.style.setProperty('--rail-w', `${w}px`);
  }

  onUp(e) {
    if (e.pointerId !== this.pointer) return;
    this.finish();
  }

  finish() {
    if (this.el.hasPointerCapture?.(this.pointer)) this.el.releasePointerCapture(this.pointer);
    this.pointer = null;
    delete this.app.dataset.railResizing;
    // A click with no move leaves the width alone (last is null); the emit is then harmless.
    if (this.last !== null) this.host.store().board.railWidth = this.last;
    this.last = null;
    this.host.emit('change');
  }
}
