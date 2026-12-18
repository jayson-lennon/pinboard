// The board slice: camera (pan/zoom), item layer, selection, handles, and the interaction
// shield. It is type-blind — it mounts every item through the registry and names no type.
//
// DOM per item (all inside the showing layer's items mount, which carries the camera CSS
// transform — see "the layers" below):
//   .item (wrapper: position + rotation via CSS transform; width/height = item.w/h)
//     .item-content  (the view's element: img / video / iframe / pdf)
//     .item-shield   (transparent; intercepts pointer events so the board can pan/drag)
//     .item-handles  (only on the selected item)
//     .item-filename (outside the box, above its top-left corner: a pushpin, then the web
//                    address the item came from over the file's name; shown while the item
//                    is interacted, or always once pinned)
//
// Coordinate rule: the wrapper's transform is `translate(x,y) rotate(deg)` in board px;
// the layer's transform is the camera. Pointer → board coords via camera.toBoard().
//
// Key bindings it owns: the item verbs — delete/backspace, ctrl+d, the arrows, [ and ].
import { Camera } from '../core/camera.js';
import { CONFIG } from '../core/keys.js';
import { GridLayer } from '../core/grid.js';
import { createGlide, extendGlide, sampleGlide, glideDone } from '../core/zoom-glide.js';
import { normalizeItem } from '../core/state.js';
import { Interact, isInteracted, isSticky, next } from '../core/interact.js';
import { mountView as mountItem, types as registeredTypes, byName } from '../items/index.js';
import * as ops from './items.js';
import { snapshot, resize as resizeGeometry, resizeMode, resizeWidth, topLeftCorner, anchorTopLeft, rotation, modifierHeld, contentBounds, resetSize, itemAt, rectContains, rectsUnion, rectOfPoints, rectOfBox } from './geometry.js';
import { handlesFor, isRotate } from './handles.js';
import { controlBarState, chipLabel } from './chip.js';
import { CANVAS, LAYERS, NOTES, layerOf, onLayer, onLayers } from '../core/layers.js';
import { toggleSelection } from './selection.js';
import { dragRect, marqueeSelection } from './marquee.js';
import { LayerStack } from './layer-stack.js';

const CORNERS = ['nw', 'ne', 'sw', 'se'];

export class Board {
  constructor(host) {
    this.host = host;
    this.store = host.store();
    this.dom = document.getElementById('board');
    // ---------- the layers ----------
    // Every board layer's element is built here, inside the board's own event surface, from
    // its layer value by one builder (layer-stack.js). The canvas and the speaker notes layer
    // are two instances of the same thing: neither this slice nor any other builds a layer's
    // element by hand, and the code below never branches on which layer it is holding.
    //
    // The stack owns the one showing fact. It is read — here, at the point where input or
    // creation is decided — and never kept: no field on this board says which layer is
    // showing. What is PAINTED never asks; each layer paints its own content whatever is
    // showing, which is why nothing on a layer can vanish because another one was toggled.
    this.stack = new LayerStack(document, this.dom);
    // Each layer's items mount: a zero-size origin the camera transforms, holding wrappers
    // placed in board units. A wrapper lives in the one for ITS layer.
    this.itemLayers = new Map(LAYERS.map((l) => [l, this.stack.mount(l, 'items')]));
    this.itemLayers.get(CANVAS).id = 'item-layer';
    this.itemLayers.get(NOTES).id = 'notes-item-layer';
    this.floating = document.getElementById('floating');   // top-level: the label toolbar lives here, above strokes
    this.camera = new Camera(this.store.tab.camera);
    this.views = new Map();     // item.id -> view
    this.selected = new Set();  // item ids
    // Interact, as ONE value per item: NONE (absent), INTERACT (Alt held over it) or
    // INTERACT_STICKY (double-clicked). The only state; every surface reads it through
    // isInteract(item). Written in exactly one place, setInteract(). At most one item is
    // sticky; a sticky item and an Alt-hovered item can both be interacted at once.
    this.interact = new Map();  // item.id -> Interact variant
    this.modifierHeld = false;  // the interact modifier is down: every item shows its command bar
    // The last pointer position, in both spaces: BOARD for the content-box hit-test (so
    // Alt-down can hit-test without a move), SCREEN for the toolbar-union hit-test.
    this.pointerBoard = null;
    this.pointerScreen = null;
    // Per interacted item: the screen rect of its rotated box united with its mounted toolbar's
    // box, rebuilt by renderSelection. itemUnderPointer() falls back to it.
    this.hitAreas = new Map();
    this.spotlight = false;     // screen state, like INTERACT: never written to the store
    this.tool = 'select';
    this.modifier = CONFIG.interactModifier;
    // The grid is the canvas layer's: its canvas sits in that layer's grid mount, behind the
    // layer's items, and is redrawn from the camera.
    this.grid = new GridLayer(this.stack.mount(CANVAS, 'grid'), () => getComputedStyle(this.dom).getPropertyValue('--bg-grid').trim());
    this.grid.setAngle(CONFIG.gridAngle);
    this._onResize = () => this.grid.resize();
    this.pendingEdit = null;   // item id to put straight into editing once its view has mounted
    window.addEventListener('resize', this._onResize);

    this.pointer = { down: false, mode: null, start: null, item: null, handle: null, moved: false };
    // The Shift+drag selection rectangle, or null. Board state only: it never enters the
    // store, so a marquee marks nothing dirty and schedules no save.
    this.marquee = null;
    // The running wheel-zoom glide, and the one animation frame it has pending. The glide
    // itself is pure maths (core/zoom-glide.js); this loop applies one frame at a time.
    this.zoom = null;
    this.zoomRaf = 0;
    // Which half of the palette pair a new doc frame should show first, and the pair itself.
    // The themes slice sets both before the first item mounts; the defaults only exist so a
    // frame can never be built without a pair.
    this.themeMode = 'dark';
    this.palette = { light: 'one-light', dark: 'sonokai' };

    this.bind();
    this.store.on((kind) => this.onStore(kind));
    this.render();
    this.applyCamera();
    // A gesture in flight on a layer that is about to stop showing is rolled back by this
    // board, through the stack's release hook — before the layer is hidden, so nothing is
    // left half-done in the model against items the user can no longer see.
    for (const layer of LAYERS) this.stack.onRelease(layer, () => this.releaseLayer(layer));
    // The role, last for the same reason: a page that boots as a follower is told so after
    // every slice exists, and surrendering re-renders.
    host.onLeader((isLeader) => { if (!isLeader) this.surrender(); });
    // The layers' read face: what every other slice reaches a layer through. It is registered
    // after the stack exists and before any content slice activates.
    host.registerCell('layers', this.layerFace());
  }

  // ---------- the read face ----------
  // What the rest of the app is given. A content slice takes a layer's mount and paints into
  // it; whoever gates input or creation reads `showing` at the moment of use. There is no
  // event here and nothing to subscribe to: a layer change is not announced, because nothing
  // that paints depends on it.
  layerFace() {
    const stack = this.stack;
    return Object.freeze({
      all: LAYERS,
      showing: () => stack.showing(),
      mount: (layer, kind) => stack.mount(layer, kind),
      // The top layer's showing is the notes slice's to decide; it is the one writer.
      toggleTop: () => this.toggleTopLayer(),
      onRelease: (layer, fn) => stack.onRelease(layer, fn),
      onShown: (layer, fn) => stack.onShown(layer, fn),
    });
  }

  // Show the top layer, or the canvas again. The notes slice's key lands here. It changes
  // NO item: the model is untouched, nothing is emitted, so nothing is marked dirty and no
  // history entry is pushed. The stack hides and shows the layers' elements; every gesture
  // on a layer that stops showing has been released first.
  toggleTopLayer() {
    this.stack.show(this.stack.showing() === NOTES ? CANVAS : NOTES);
    // The camera moved for nothing, but the pointer may now be over a different item.
    this.pointerBoard = null; this.pointerScreen = null;
    this.resolveHoverInteract();
  }

  // End every gesture the board has in flight, as if the pointer were lifted somewhere it
  // could never be released. An item drag is the one that matters: it has been writing
  // straight to the model with nothing recorded yet (the history entry and the save are both
  // made on release), so simply dropping it would leave the item moved with no undo and no
  // save — a change the layer toggle must never make. It is rolled back to the exact state
  // it had at pointer-down, the same snapshot a drag is always recomputed from, so the model
  // is what it was before the gesture began. A group drag puts every member back. A pan has
  // published nothing that is not already the camera's own (and a pan is not undoable), and
  // the marquee's rectangle is screen state that endMarquee discards.
  cancelGestures() {
    const p = this.pointer;
    if (p.down && p.moved) {
      if (p.group) {
        for (const g of p.groupFrom) Object.assign(g.item, { x: g.x, y: g.y });
      } else {
        Object.assign(p.item, p.before);
        this.views.get(p.item.id)?.resize?.();
      }
    }
    // Release the pointer the drag captured: the browser holds it until pointerup or an
    // explicit release, and the next gesture should start from a board that holds none.
    if (this.dom.hasPointerCapture?.(p.pointerId)) this.dom.releasePointerCapture(p.pointerId);
    this.endMarquee();
    this.panPointer = null;
    p.down = false; p.moved = false;
    this.dom.classList.remove('dragging');
  }

  // A layer is about to stop showing, and the stack runs this before it does — while the
  // layer is still what the user sees. Any gesture in flight belongs to it: a drag, a pan or
  // a marquee carried on by muscle memory would act on items the user can no longer see.
  // Interact is screen state keyed to an item that can be seen and pressed: a sticky item on
  // the layer would otherwise keep the KEYBOARD, so every interact ends here. The selection
  // holds nothing the layer does not display: its members on it are dropped, the rest kept.
  releaseLayer(layer) {
    this.cancelGestures();
    this.clearInteract();
    const kept = new Set([...this.selected].filter((id) => layerOf(this.itemById(id)) !== layer));
    if (kept.size !== this.selected.size) this.setSelection(kept);
  }

  // ---------- the layers ----------
  // Every layer's items mount, for a sweep or a flag that must reach every wrapper whatever
  // layer it is on.
  layers() { return LAYERS.map((l) => this.itemLayers.get(l)); }

  // The items mount an item's wrapper belongs to: each layer holds its own items.
  layerFor(item) { return this.itemLayers.get(layerOf(item)); }

  // The layer showing now. Read from the stack at every use — the one place it lives.
  showing() { return this.stack.showing(); }

  // Is this item's layer the one showing? A layer beneath the showing one is painted — it is
  // the overlay's ghost — but unreachable: not clickable, not focusable, not hit-tested. This
  // is the one predicate every input path asks.
  onShowingLayer(item) { return layerOf(item) === this.showing(); }

  // The tab's items that are on the layer showing now — what every hit-test, selection
  // gesture and connection consults. Another layer's items are on screen but are simply not
  // there: a ghost the overlay is read against, never a thing a gesture can act on.
  visibleItems() { return onLayers(this.showing(), this.store.tab.items); }

  // End every gesture the board has in flight, as if the pointer were lifted somewhere it
  // could never be released. An item drag is the one that matters: it has been writing
  // straight to the model with nothing recorded yet (the history entry and the save are both
  // made on release), so simply dropping it would leave the item moved with no undo and no
  // save — a change a layer change must never make. It is rolled back to the exact state it
  // had at pointer-down, the same snapshot a drag is always recomputed from, so the model is
  // what it was before the gesture began. A group drag puts every member back. A pan has
  // published nothing that is not already the camera's own (and a pan is not undoable), and
  // the marquee's rectangle is screen state that endMarquee discards.
  onStore(kind) {
    if (kind === 'tab') {
      // A zoom glide belongs to the tab being left; the camera is replaced on the next
      // line, so there is nothing to land. Drop it before anything can fire at the new tab.
      this.dropZoom();
      this.camera = new Camera(this.store.tab.camera);
      this.setSpotlight(false);
      this.modifierHeld = false; this.pointerBoard = null; this.pointerScreen = null; this.syncModifierChrome();
      this.endMarquee();
      this.interact.clear();
      this.selected = new Set();
      this.teardown(); this.render(); this.applyCamera();
      this.host.setMode('BOARD');
      // Which layer is showing is deliberately NOT touched: it is the stack's, board-wide
      // screen state, and survives a tab switch. Each tab's own content is what changes.
      return;
    }
    if (kind === 'change') this.render();
    // A camera that moved in the MODEL — the leader's camera, arriving on a follower — is
    // adopted here. On a leader this finds its own camera already equal to the model's
    // (persistCamera writes the model from it before emitting), so it changes nothing.
    if (kind === 'camera') {
      this.adoptCamera();
      this.positionControlBars();
    }
  }

  // Take the tab's saved camera as this board's camera, keeping the camera OBJECT (views and
  // the draw slice hold it) and re-applying it to every layer.
  adoptCamera() {
    const saved = this.store.tab.camera;
    const moved = saved.x !== this.camera.x || saved.y !== this.camera.y || saved.scale !== this.camera.scale;
    if (!moved) return;
    this.camera.x = saved.x;
    this.camera.y = saved.y;
    this.camera.scale = saved.scale;
    this.applyCamera();
  }

  // Keep every capture bar on screen. The bar hangs from the item's top-right corner, which
  // is off screen whenever the item runs past the viewport's right edge (a wide page, a
  // zoomed-in board, a pan): the bar was drawn there, invisible, while the chip at the
  // top-left — the corner items are placed by — stayed in view. So the bar's right edge is
  // clamped to the viewport's, expressed as the wrapper-local `right` it needs. Board
  // units throughout: the wrapper is scaled by the camera.
  positionControlBars() {
    for (const item of this.store.tab.items) {
      const w = this.wrapperFor(item);
      if (w) this.positionControlBar(w, item);
    }
  }

  teardown() {
    for (const v of this.views.values()) v.destroy?.();
    this.views.clear();
    for (const layer of this.layers()) layer.innerHTML = '';
    // The label toolbar lives outside the item layer; a view's destroy removes its own, but a
    // toolbar whose view is gone must not survive the tab switch.
    this.floating.innerHTML = '';
  }

  setTool(tool) {
    this.tool = tool;
    this.dom.dataset.tool = tool;
    // A tool that is not select clears the item selection (so a draw/connect gesture never
    // acts on items). The connect tool also drops any selected connection, so its press
    // always starts a fresh link; the connections slice is told through the host.
    if (tool !== 'select') this.clearSelection();
    if (tool !== 'select') this.host.cell('connections')?.select(null);
  }

  // The active theme changed. Doc frames (text / markdown) carry their own stylesheet built
  // for a PAIR of TextMate palettes — the one the installed light theme names and the one the
  // dark theme names.
  //   same pair, new mode  → flip data-mode on the frame, no re-render
  //   new pair             → the frame was built for colours that no longer apply; re-mount it
  // Everything else is coloured by CSS variables and follows <html data-theme> on its own.
  // Both are remembered so a view mounting later starts with the right ones.
  setTheme(themeId, mode, palette = this.palette) {
    const m = mode === 'light' ? 'light' : 'dark';
    const pairChanged = !samePalette(palette, this.palette);
    this.themeMode = m;
    this.palette = palette;
    if (pairChanged) {
      for (const [id, v] of this.views) {
        if (!v?.setPalette) continue;
        const item = this.store.tab.items.find((i) => i.id === id);
        const w = item ? this.wrapperFor(item) : null;
        if (item && w) this.mountView(item, w);
      }
    }
    // Each view is told the mode IT resolves to, not the board's: a type may let an item
    // override the board (a PDF's own colour choice), and the type resolves it (resolveMode).
    for (const [id, v] of this.views) v.setMode?.(this.resolvedMode(this.itemById(id)), themeId);
  }

  // The mode an item's view is shown in: the type's own resolution of the item's choice over
  // the board's mode when the type has one, else the board's. Asked through the registry, so
  // the board never names a type.
  resolvedMode(item) {
    return byName(item?.type)?.resolveMode?.(item.color, this.themeMode) ?? this.themeMode;
  }

  // ---------- rendering ----------
  render() {
    const items = this.store.tab.items;
    const live = new Set(items.map((i) => i.id));
    for (const [id, v] of this.views) {
      if (!live.has(id)) { v.destroy?.(); this.views.delete(id); this.findWrapper(id)?.remove(); }
    }
    // Belt and braces for the tab-switch ghost: drop any wrapper whose id is not in
    // the current tab, even if no view is registered for it (async mounts).
    for (const layer of this.layers()) {
      for (const w of layer.querySelectorAll(':scope > .item')) {
        if (!live.has(w.dataset.id)) w.remove();
      }
    }
    items.forEach((item, idx) => {
      // An item's wrapper lives in the layer for ITS layer, so it is looked for in that one
      // and nowhere else; a stale twin in another layer's mount is removed, never reused.
      const layer = this.layerFor(item);
      let w = layer.querySelector(`:scope > .item[data-id="${item.id}"]`);
      for (const other of this.layers()) {
        if (other !== layer) other.querySelector(`:scope > .item[data-id="${item.id}"]`)?.remove();
      }
      if (!w) { w = this.makeWrapper(item); layer.appendChild(w); this.mountView(item, w); }
      else if (!w.classList.contains(`item-${item.type}`)) this.remountView(item, w);
      else this.reloadViewIfMoved(item);
      this.styleWrapper(w, item, idx);
    });
    this.renderSelection();
  }

  // A wrapper by id, in whichever layer holds it. For the one sweep that knows an id and not
  // its item (a view that has gone); everything else goes through wrapperFor(item).
  findWrapper(id) {
    for (const layer of this.layers()) {
      const w = layer.querySelector(`:scope > .item[data-id="${id}"]`);
      if (w) return w;
    }
    return null;
  }

  // An item whose FILE changed under its view while its type did not: a re-download wrote
  // the same pins/ path with new contents. The view remembers the src it was mounted for;
  // a different one now means the file is new and the view is asked to show it (the type's
  // optional `reload`, for a view that can re-read in place; otherwise a remount). The board
  // never reaches into a view — it says "your file changed", the view does the rest.
  reloadViewIfMoved(item) {
    const v = this.views.get(item.id);
    if (!v) return;
    // Either the file's path changed, or the file at the same path was rewritten (the item's
    // reload count moved on): in both cases what the view shows is stale.
    const stale = (v.src ?? item.src) !== item.src || (v.reloads || 0) !== (item.reloads || 0);
    if (!stale) return;
    if (v.reload) { v.reload(); v.src = item.src; v.reloads = item.reloads || 0; }
    else { const w = this.wrapperFor(item); if (w) this.remountView(item, w); }
  }

  // An item that changed type under its wrapper (a link that became a captured page, or a
  // file): the wrapper's class list records what its view was mounted for, so a missing
  // `item-<type>` means the view is of the old type. Tear it down and mount the new one in
  // the same wrapper — the same id, the same corner, so nothing moves. mountView handles
  // the async race and re-applies INTERACT once the view exists.
  remountView(item, w) {
    this.views.get(item.id)?.destroy?.();
    this.views.delete(item.id);
    w.querySelector('.item-content').innerHTML = '';
    // Only the type class goes: a state class that happens to share the prefix (a capturing
    // item's) must survive the swap.
    for (const t of registeredTypes()) w.classList.remove(`item-${t.type}`);
    w.classList.add(`item-${item.type}`);
    // The control bar is the type's declaration made visible, so a new type means new
    // controls: a link that became a page swaps its lone spinner for the capture trio.
    this.rebuildControlBar(w.querySelector('.item-control-bar'), item);
    this.mountView(item, w);
  }

  makeWrapper(item) {
    const w = document.createElement('div');
    w.className = `item item-${item.type}`;
    w.dataset.id = item.id;
    // Focusable (programmatically) so an interacted item can hold the keyboard: setInteract
    // focuses it, keys are addressed to the item, and the view's own handlers hear them.
    w.tabIndex = -1;
    const content = document.createElement('div');
    content.className = 'item-content';
    const shield = document.createElement('div');
    shield.className = 'item-shield';
    const chip = this.makeFilenameChip(item);
    const bar = this.makeControlBar();
    this.rebuildControlBar(bar, item);
    w.append(content, shield, chip, bar);
    w.addEventListener('pointerdown', (e) => this.onItemPointerDown(e, item));
    w.addEventListener('dblclick', (e) => this.onItemDblClick(e, item));
    w.addEventListener('pointerenter', (e) => this.onItemEnter(e, item));
    w.addEventListener('pointerleave', (e) => this.onItemLeave(e, item));
    // Keys addressed to an interacted item arrive here: the wrapper is what setInteract
    // focuses, so this element is the event's target. Two host-side handlers, in order:
    //   1. the view's own keys (a player's mark keys) — `view.onKey(e)` returns true when it
    //      took the key, and the event stops there;
    //   2. an Escape the view did not take leaves INTERACT and clears the selection. (A label
    //      takes Escape itself, through its textarea's own handler, which stops the event
    //      long before it bubbles here.)
    // The app's capture-phase listener stands aside for an interacted item, so this is the
    // only host-side path an item's keys have.
    w.addEventListener('keydown', (e) => {
      if (!this.isInteract(item)) return;
      const view = this.views.get(item.id);
      if (view?.onKey?.(e)) { e.preventDefault(); e.stopPropagation(); return; }
      if (e.key !== 'Escape') return;
      e.preventDefault();
      this.exitInteract(item);
      this.clearSelection();
    });
    w.addEventListener('contextmenu', (e) => e.preventDefault());
    return w;
  }

  // The filename chip: a pushpin, then the item's web address (when it remembers one)
  // above the file's name, at the pushpin's right. Built once per wrapper, with the
  // pushpin's own handlers bound here; styleFilenameChip keeps the chip's text and pinned
  // state in step with the model, from the rule in chip.js. The pushpin must swallow the
  // press itself: with the interact modifier held, onItemPointerDown would otherwise start
  // a drag from it, and a double-click on it would toggle INTERACT.
  //
  // The chip's element (the hover reach) is taller than the box the user sees: it extends
  // down to the item's top edge so the pointer never leaves the item wrapper on the way
  // from the item to the chip. The visible box is .item-filename-box inside it.
  makeFilenameChip(item) {
    const chip = document.createElement('div');
    chip.className = 'item-filename';
    const box = document.createElement('div');
    box.className = 'item-filename-box';
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'item-pin';
    // The pushpin glyph with the text variation selector (U+FE0E), which asks for the
    // monochrome form. Without it the colour-emoji font takes over and paints the glyph in
    // its own colours, so the amber that marks a pin as in would never show. Measured in
    // the test browser: the emoji form renders 20px wide from the colour font, the text
    // form 16px from the symbol font, and every candidate font draws it.
    pin.textContent = '\u{1F4CC}\u{FE0E}';
    pin.setAttribute('aria-label', 'Pin the file name');
    // Two rows in a column at the pin's right: the address above the file's name. The
    // address row is never removed, only emptied and hidden, so the chip's DOM is the same
    // for every item and only the text decides what is drawn. The pin stays a sibling of
    // the column, not of the rows, so its 16px slot and its click target are the same for
    // a one-row chip and a two-row one.
    const rows = document.createElement('span');
    rows.className = 'item-filename-rows';
    const url = document.createElement('span');
    url.className = 'item-filename-url';
    const name = document.createElement('span');
    name.className = 'item-filename-name';
    url.hidden = true;
    rows.append(url, name);
    box.append(pin, rows);
    chip.append(box);
    for (const type of ['pointerdown', 'dblclick']) {
      pin.addEventListener(type, (e) => e.stopPropagation());
    }
    pin.addEventListener('click', (e) => { e.stopPropagation(); this.togglePin(item); });
    return chip;
  }

  // The item control bar: the row above the item at its TOP-RIGHT, a sibling of the filename
  // chip (which sits top-left). It is a GENERIC surface — the board owns the shell and draws
  // whatever the item's type declares (`controls` on its contract), so it never names a type
  // and never builds a type's DOM. Built once per wrapper; the chip rule (chip.js) decides
  // whether it is shown and styleControlBar refreshes what it shows. Its controls swallow the
  // press for the same reason the pushpin does: a drag or a toggle of INTERACT must not start
  // from them.
  makeControlBar() {
    const bar = document.createElement('div');
    bar.className = 'item-control-bar';
    const box = document.createElement('div');
    box.className = 'item-control-bar-box';
    bar.append(box);
    return bar;
  }

  // Fill the bar's box with one flat element per declared control, in declaration order, each
  // tagged data-ctl so styleControlBar can find it again without knowing what it is. Called
  // at wrapper build and again when an item changes type under its wrapper (a link that
  // becomes a captured page or a PDF): the declaration is the type's, so it is the type's to
  // re-declare. `bar` is passed in because the item's wrapper may not be in the DOM yet.
  rebuildControlBar(bar, item) {
    const box = bar.querySelector('.item-control-bar-box');
    box.innerHTML = '';
    for (const c of byName(item.type)?.controls || []) {
      const el = this.makeControl(c, item);
      if (el) box.appendChild(el);
    }
  }

  // One control, by its declared kind. A kind the board does not know draws nothing, so a
  // type can never break the board by declaring something new.
  makeControl(c, item) {
    let el;
    if (c.kind === 'action' || c.kind === 'cycle') {
      el = document.createElement('button');
      el.type = 'button';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (c.kind === 'action') this.runControl(item, c);
        else this.cycleColor(item, c);
      });
    } else if (c.kind === 'checkbox') {
      el = document.createElement('label');
      const tick = document.createElement('input');
      tick.type = 'checkbox';
      tick.className = 'item-ctl-box';
      tick.addEventListener('change', () => this.setSetting(item, c.field, tick.checked ? true : undefined));
      const text = document.createElement('span');
      text.className = 'item-ctl-text';
      text.textContent = typeof c.label === 'function' ? c.label(item) : c.label;
      el.append(tick, text);
      for (const t of ['pointerdown', 'dblclick', 'click']) tick.addEventListener(t, (e) => e.stopPropagation());
    } else if (c.kind === 'status') {
      el = document.createElement('span');
      el.setAttribute('aria-hidden', 'true');
    } else {
      return null;
    }
    el.dataset.ctl = c.id;
    el.className = `item-ctl item-ctl-${c.id}`;
    // A press on a control must never start a board drag, and a double-click on one must
    // never toggle INTERACT — the same reason the pushpin swallows them.
    for (const t of ['pointerdown', 'dblclick']) el.addEventListener(t, (e) => e.stopPropagation());
    return el;
  }

  // Run an `action` control's verb. A host cell of that name wins (the import slice's
  // `capture` is one); otherwise the verb names a method on the item's own view, so a type can
  // offer a control that acts on its own content without the board learning anything about it.
  runControl(item, control) {
    const cell = this.host.cell(control.verb);
    if (cell) { cell(item); return; }
    this.views.get(item.id)?.[control.verb]?.(item);
  }

  async mountView(item, w) {
    const content = w.querySelector('.item-content');
    const view = await mountItem(item, {
      devicePixelRatio: window.devicePixelRatio,
      board: this,
      // A view whose content has its own height (a label's text) reports it here; the board
      // applies it to the model with NO emit — a normalisation, like the mount-time `fit`.
      onFit: (it, fit) => this.applyFit(it, fit),
      // Leave INTERACT for one item while keeping it selected (a label's Escape key).
      exitInteract: (it) => this.exitInteract(it),
      // A view that changes its own item's fields from a gesture (an audio item's range
      // drag) records ONE history entry and emits ONE change through these, rather than
      // reaching into the store or the host — the board is the only edge to either.
      pushHistory: (entry) => this.store.history.push(entry),
      emitChange: () => this.host.emit('change'),
      onTheme: (cb) => this.host.onTheme(cb),
      // A view's own keys (a player's mark keys) report through the same toast the board's do.
      toast: (msg) => this.host.toast(msg),
      // The import slice's thumbnail-sheet lookup, by pins path (a video adopts its sheet at
      // mount). Read per mount, not at construction: import activates after the board.
      lookupStrip: (src) => this.host.cell('strip')?.(src) ?? Promise.resolve(null),
      // The import slice's subtitle lookup, by pins path, for the same reason: a video asks
      // at mount, and the ask is what starts an extraction. A board restored from board.json
      // mounts its views during the board's own activate, BEFORE import registers the cell,
      // so a lookup made then waits for the cell rather than resolving "no sidecar" — the one
      // difference from the strip above, whose result is persisted on the item and so
      // survives a mount that ran too early.
      lookupSubs: (src) => {
        const lookup = this.host.cell('subs');
        return lookup ? lookup(src) : new Promise((resolve) => this.host.cell('subs', (late) => resolve(late(src))));
      },
      // Upload one picked file into pins/ and resolve the reply ({ path, fps, strip }). The
      // import slice owns this and publishes it as a cell; a card row's image is a picked
      // file like any other. Undefined until import activates, which is after the board.
      upload: (file) => this.host.cell('upload')?.(file) ?? Promise.reject(new Error('import is not ready')),
    });
    if (!w.isConnected) { view.destroy?.(); return; }
    content.innerHTML = '';
    content.appendChild(view.el);
    // What this view shows: the path, and the item's reload count at mount. Either moving
    // on means the view is stale (reloadViewIfMoved).
    view.src = item.src;
    view.reloads = item.reloads || 0;
    this.views.set(item.id, view);
    // A view whose content has its own height (a label's text) may report that the stored
    // box disagrees with it. Apply it straight to the model and re-style this one wrapper
    // — with NO emit. It is a normalisation, not a user change:
    // it makes no history entry and does not mark the board dirty (every emit does both),
    // so the next real change is what persists it. The width guard drops a correction that
    // raced a resize while the view was still mounting: a stale fit is simply discarded.
    // A just-created item was centred on its nominal size; if its content's real height differs
    // (an empty label is shorter than its default box), re-centre it on the real one so it lands
    // where the user expects — before the pending edit opens.
    if (this.pendingEdit === item.id) { this._centreOn = item.h; this.applyFit(item, view.fit); if (item.h !== this._centreOn) item.y += (this._centreOn - item.h) / 2; this._centreOn = null; }
    else this.applyFit(item, view.fit);
    // The view may finish mounting AFTER a double-click set INTERACT (video/pdf/iframe
    // mounts are async), so re-apply the interact state now that the view exists.
    this.updateInteractClass(item);
    // A just-created item (a label from `T`) goes straight into editing, now that its view exists.
    if (this.pendingEdit === item.id) {
      this.pendingEdit = null;
      this.enterEdit(item, { selectAll: true });
    }
  }

  wrapperFor(it) { return it ? this.layerFor(it).querySelector(`:scope > .item[data-id="${it.id}"]`) : null; }

  // Apply a view-reported box correction ({ w, h }) to the model and the wrapper, with no
  // emit. The width guard drops a report that raced a resize (a stale fit is discarded).
  applyFit(item, fit) {
    if (!fit || item.w !== fit.w) return false;
    if (Math.abs((fit.h ?? item.h) - item.h) < 0.5) return false;
    // A view whose width is set independently (a label) keeps its TOP-LEFT CORNER where it is
    // when the content height changes under rotation: the box rotates about its centre, so a
    // height change alone would slide it. Re-solve x, y from the corner.
    const anchor = this.views.get(item.id)?.wantsEdgeGrip ? topLeftCorner(item) : null;
    item.h = fit.h;
    if (anchor) Object.assign(item, anchorTopLeft(item, anchor));
    const w = this.wrapperFor(item);
    if (w) this.styleWrapper(w, item, this.store.tab.items.indexOf(item));
    this.renderSelection();
    return true;
  }

  // The API a view's mini toolbar receives: read the item, write a patch (one history entry
  // per control use), and the colour palette (the stroke palette — one palette for both).
  toolbarApi(item) {
    return {
      get: () => item,
      set: (patch) => this.patchItem(item, patch),
      palette: () => CONFIG.palette,
    };
  }

  // Apply a formatting patch from a view's toolbar: ONE history entry per control use, the
  // view refreshed on undo/redo too, and a change emitted so it persists.
  patchItem(item, patch) {
    const before = {};
    for (const k of Object.keys(patch)) before[k] = item[k];
    const after = { ...patch };
    const view = this.views.get(item.id);
    const apply = (values) => { Object.assign(item, values); view?.refresh?.(); this.host.emit('change'); this.render(); };
    this.store.history.push({ label: 'format label', undo: () => apply(before), redo: () => apply(after) });
    apply(after);
  }

  // Create a blank item of a type that is made on the board (a label), at the viewport centre,
  // straight into editing. The type supplies its size and defaults; the board supplies the
  // place and the model's normalisation. Works in any tool, exactly like a file drop.
  addBlank(type) {
    const size = type.initialSize(), defaults = type.defaults?.() || {};
    const record = { type: type.type, src: '', x: 0, y: 0, rotation: 0, ...size, ...defaults };
    // The box a label is created at is a function of its font size (the text re-wraps), so a
    // label's import size carries the font too: a reset puts both back.
    const fontSize = defaults.fontSize;
    record.importSize = { w: size.w, h: size.h, ...(fontSize ? { fontSize } : {}) };
    // A label takes the current stroke colour (one palette for strokes and labels): the draw
    // slice publishes it as the --stroke CSS variable on <html>.
    const stroke = getComputedStyle(document.documentElement).getPropertyValue('--stroke').trim();
    if (stroke && /^#[0-9a-f]{6}$/i.test(stroke)) record.color = stroke.toLowerCase();
    // Whatever is created is created on the layer showing: one rule for every creation
    // route, with no per-type case. On the canvas the record carries no marker at all.
    const item = normalizeItem(onLayer(this.showing(), record));
    if (!item) return null;
    const centre = this.camera.toBoard(window.innerWidth / 2, window.innerHeight / 2);
    item.x = centre.x - item.w / 2; item.y = centre.y - item.h / 2;
    this.pendingEdit = item.id;
    return this.add(item);
  }

  // End interact for `item`, keeping it selected (a label's own Escape calls this). The
  // view is told through setInteract → updateInteractClass → view.setInteract(false).
  exitInteract(item) {
    if (!this.isInteract(item)) return;
    this.setInteract(item, Interact.NONE);
  }

  // End interact for every interacted item — click on empty board, delete, tab switch.
  // Iterates a copy: setInteract mutates the map.
  clearInteract() {
    for (const id of this.interactedIds()) {
      const it = this.itemById(id);
      if (it) this.setInteract(it, Interact.NONE); else this.interact.delete(id);
    }
  }

  // A follower holds no screen state. When this page stops leading — its leadership was
  // taken while a drag, an edit or a selection was live — every gesture is rolled back as
  // the layer toggle rolls one back, interact ends (which returns the keyboard to the
  // board and closes an open editor), and the selection empties. Without this an editor
  // could hold focus on a page that is now a follower, and its first keystroke after the
  // page leads again would land in an edit nobody opened.
  surrender() {
    this.cancelGestures();
    this.clearInteract();
    this.clearSelection();
    this.stack.reset();
  }

  // Put `item` into editing: sticky INTERACT (the shield drops, the view's setInteract(true)
  // opens its editor), selected, mode INTERACT.
  enterEdit(item, opts) {
    this.setSelection(new Set([item.id]));
    // Order matters: the view must receive the options with its FIRST setInteract(true) — a
    // view ignores a second "enter" while already editing — so pass them before the state
    // change propagates, by telling the view first and then letting the board's own
    // propagation (setInteract → updateInteractClass) confirm the class and the mode.
    this.views.get(item.id)?.setInteract?.(true, opts);
    this.setInteract(item, Interact.STICKY);
    this.render();
    this.updateInteractClass(item);
  }

  styleWrapper(w, item, idx) {
    w.style.transform = `translate(${item.x}px, ${item.y}px) rotate(${item.rotation}deg)`;
    w.style.width = `${item.w}px`;
    w.style.height = `${item.h}px`;
    // Within its own layer an item keeps its paint order. The layers themselves stack, so an
    // item is never compared with one on another layer. A layer beneath the showing one stays
    // on screen — the ghost an overlay is read against — in its own order.
    w.style.zIndex = String(idx + 1);
    w.classList.toggle('selected', this.selected.has(item.id));
    w.classList.toggle('interact', this.isInteract(item));
    // The chip is refreshed here, on every render, so undo/redo and a duplicate come out
    // right with no separate wiring: the model is the only source of its text and state.
    this.styleFilenameChip(w, item);
    this.positionControlBar(w, item);
  }

  // The board x at the right edge of the board's USABLE area: the viewport minus the tab
  // rail, which floats over one edge. Both the rail's side and width are board state, so
  // this reads no DOM: the shell keeps --rail-w on #app in step with the same field.
  controlBarRight(item) {
    const s = this.camera.scale;
    const board = this.store.board;
    const railW = board.railSide === 'right' ? (board.railWidth || 0) : 0;
    const usableRight = (window.innerWidth - railW - this.camera.x) / s;
    return Math.max(0, item.x + item.w - usableRight);
  }

  positionControlBar(w, item) {
    const bar = w.querySelector('.item-control-bar');
    if (bar) bar.style.right = `${this.controlBarRight(item)}px`;
    // The chip and the bar are the two ends of one row above the item, and the chip's reach
    // is capped at the item's width. On an item narrower than the two together, the chip
    // would run under the bar: so the chip leaves the bar its width, and truncates its rows
    // instead. The bar's width is its controls' — the type's declaration — so it is read
    // from the bar itself rather than guessed. Written only on change, like the `right`
    // above. When the bar is not shown (display: none, so no width) the cap is released and
    // the stylesheet's max-width: 100% stands.
    const chip = w.querySelector('.item-filename');
    if (!chip) return;
    const barW = bar && bar.offsetWidth ? bar.offsetWidth : 0;
    const cap = barW ? `${Math.max(0, item.w - barW)}px` : '';
    if (chip.style.maxWidth !== cap) chip.style.maxWidth = cap;
  }

  // What the chip says is the rule's (chipLabel, chip.js): the item's web address, when it
  // remembers one, above the file's name without its folder (`lib.rs`, never
  // `pins/lib.rs`). Only an item made from a file has a chip: a link's src is its URL, and
  // its last path segment would read like a file name. The text is written only on change:
  // this runs on every render, and a per-render textContent write on every item would be
  // layout thrash on a drag.
  styleFilenameChip(w, item) {
    const chip = w.querySelector('.item-filename');
    if (!chip) return;
    const { url, name } = chipLabel(item);
    const label = chip.querySelector('.item-filename-name');
    const address = chip.querySelector('.item-filename-url');
    const pin = chip.querySelector('.item-pin');
    // The tooltip goes on the visible box, so it appears when the pointer is on what the
    // user sees as the chip, not in the transparent reach beneath it.
    const box = chip.querySelector('.item-filename-box');
    if (label.textContent !== name) label.textContent = name;
    if (address.textContent !== url) address.textContent = url;
    // The address row takes no room when there is no address: an empty line above the name
    // would read as a gap in the chip.
    if (address.hidden !== !url) address.hidden = !url;
    // Two lines when there is an address and never a doubled one: the rows that have text,
    // joined. (Only one row can be empty — a file with no name is `no-file`, below.)
    const title = url ? `${url}\n${name}` : name;
    if (box.title !== title) box.title = title;
    chip.classList.toggle('no-file', !name);
    const pinned = !!item.pinned;
    w.classList.toggle('pinned', pinned);
    pin.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    pin.title = pinned ? 'Unpin the file name' : 'Keep the file name shown after leaving interact';
    this.styleControlBar(w, item);
  }

  // Refresh the item control bar from the model: whether its type has anything to show at
  // all (the `unused` rule, chip.js), whether a status is capturing, and what each of its
  // controls reads. Whether it is SHOWN is not decided here — the stylesheet's rule over
  // the modifier-held / interacted / pinned / capturing classes owns that, so a modifier
  // hold lights every bar with no per-item pass. Run on every render, so undo, a duplicate
  // and a click on the bar itself all come out right with no extra wiring — the model is
  // the only source. Each control is found by data-ctl, so the board never knows which one
  // it is painting.
  styleControlBar(w, item) {
    const state = controlBarState(item);
    // Both flags land on the WRAPPER, where the stylesheet's visibility selectors read them.
    w.classList.toggle('controlbar-unused', state.unused);
    w.classList.toggle('capturing', state.capturing);
    const bar = w.querySelector('.item-control-bar');
    if (!bar) return;
    bar.classList.toggle('unused', state.unused);
    for (const c of byName(item.type)?.controls || []) {
      const el = bar.querySelector(`[data-ctl="${c.id}"]`);
      if (!el) continue;
      // A control that does not apply right now (the redo button while capturing) is hidden
      // in place; the bar's own display is the rule's, above.
      el.hidden = c.when ? !c.when(item) : false;
      const text = (v) => (typeof v === 'function' ? v(item) : v);
      if (c.kind === 'checkbox') {
        const tick = el.querySelector('input');
        if (tick) { tick.checked = item[c.field] === true; tick.disabled = !!c.disabled?.(item); }
        el.title = text(c.title);
      } else if (c.kind === 'cycle') {
        el.textContent = c.glyphs[item[c.field]] ?? c.glyphs[c.values[0]];
        el.setAttribute('aria-label', text(c.label));
        el.title = text(c.title);
      } else if (c.kind === 'action') {
        el.textContent = c.glyph;
        el.setAttribute('aria-label', text(c.label));
        el.title = text(c.title);
        el.disabled = !!c.disabled?.(item);
      }
    }
    this.positionControlBar(w, item);
  }

  // Write one of an item's settings from a control bar checkbox: a choice about the item,
  // kept on it and saved with the board, but NOT an undo step — it changes nothing on the
  // board, and the checkbox is its own instant reverse. An unticked box deletes the field,
  // so a board whose settings are all default stays byte-identical to one saved before the
  // field existed.
  setSetting(item, field, value) {
    if (value === undefined || value === false) delete item[field]; else item[field] = value;
    this.host.emit('change');
  }

  // Advance a cycled setting (a PDF's colour) one step through the control's declared
  // values. Like a checkbox it is a setting, not an undo step. Unlike a checkbox its default
  // is a VALUE, not an absent key — 'inherit' stays on the model and is simply never
  // written — so the field is assigned, never deleted. The view is told the new resolved
  // mode first (it repaints in place, or ignores a repeat), then the bar re-renders so the
  // glyph and tooltip read the new choice.
  cycleColor(item, c) {
    const i = c.values.indexOf(item[c.field]);
    item[c.field] = c.values[(Math.max(0, i) + 1) % c.values.length];
    this.host.emit('change');
    this.views.get(item.id)?.setMode?.(this.resolvedMode(item));
    this.render();
  }

  // Pin or unpin one item's filename chip. The pin is a model field, so this is a normal
  // change: one history entry (undo restores the previous pin), and emit marks the board
  // dirty so the pin is saved with it.
  togglePin(item) {
    const before = !!item.pinned;
    const after = !before;
    const apply = (on) => {
      item.pinned = on;
      const w = this.wrapperFor(item);
      if (w) this.styleFilenameChip(w, item);
    };
    apply(after);
    this.store.history.push({ label: 'filename pin', undo: () => apply(before), redo: () => apply(after) });
    this.host.emit('change');
  }

  // The handles of the single selected item, rebuilt from the layout every time (it runs on
  // every drag frame; the list is eight or nine small nodes). The layout list is in paint
  // order, so appending in that order is the layering: rotation zones under, grips over.
  // Each node carries data-handle (its name, what the drag carries) and data-kind (rotate /
  // resize), which is all the stylesheet needs — nothing here names a colour or a shape.
  // Every mini toolbar class the board sweeps. A view's toolbar is built by its type, so the
  // board learns the class from the element it is handed; this list is only the sweep.
  static TOOLBARS = '.text-toolbar, .audio-toolbar, .video-toolbar';

  renderSelection() {
    for (const layer of this.layers()) layer.querySelectorAll('.item-handles').forEach((n) => n.remove());
    // The mini toolbars live outside the item layer, so the sweep above never reaches them.
    // Take down the ones no longer asked for — but NOT the ones that stay: removing a
    // focused control from the DOM blurs it, and every format change re-renders, so a
    // sweep-and-remount would drop the keyboard to <body> after each toolbar click. A
    // toolbar that is still wanted is left in place and merely re-positioned below.
    const owners = this.toolbarOwners().filter((it) => this.views.get(it.id)?.toolbar);
    const wanted = new Set(owners.map((it) => it.id));
    this.floating.querySelectorAll(Board.TOOLBARS).forEach((n) => { if (!wanted.has(n.dataset.for)) n.remove(); });
    // Toolbars are keyed to the one predicate — every interacted item with a view toolbar
    // gets one — and are re-derived here, which setInteract calls on every change. Nothing
    // selected returns early below; the bars are mounted before that, independently of it.
    for (const it of owners) {
      const view = this.views.get(it.id);
      const mounted = [...this.floating.querySelectorAll(Board.TOOLBARS)].find((n) => n.dataset.for === it.id);
      if (mounted) { view.toolbar(this.toolbarApi(it)); this.placeToolbar(it, mounted); }
      else this.mountToolbar(it, view);
    }
    this.buildHitAreas(owners);
    if (this.selected.size !== 1) return;
    const item = this.itemById([...this.selected][0]);
    // A selected item on a hidden layer shows no handles: its layer is inert, so a handle
    // would be painted and grab nothing.
    if (!item || !this.onShowingLayer(item)) return;
    const w = this.wrapperFor(item);
    const view = this.views.get(item.id);
    const h = document.createElement('div');
    h.className = 'item-handles';
    // The overlay is inside the rotated wrapper, so it turns with the item. That is right for
    // the HIT AREA (.handle): its clip faces into the item in the item's own frame, so the
    // half of the circle that is inside the item never grabs, at any angle. What must NOT
    // turn is the PAINTED part (.handle-grip, a child): it counter-rotates by -rotation so
    // the visible circle and the I-beam stay upright and the same size on screen.
    h.style.setProperty('--counter', `${-item.rotation}deg`);
    for (const hd of handlesFor(item, { edge: !!view?.wantsEdgeGrip, scale: this.camera.scale })) {
      const g = document.createElement('div');
      g.className = 'handle';
      g.dataset.handle = hd.name;
      g.dataset.kind = hd.kind;
      // The corner, for the stylesheet: every shape rule keys on data-corner and data-kind,
      // never on the handle's name, so rotate-se and se share one anchor and one clip rule.
      if (hd.corner) g.dataset.corner = hd.corner;
      g.style.width = g.style.height = `${hd.size}px`;
      // Centred on its anchor by the margin, not a transform (see .handle in board.css):
      // a transform would make the hit area a stacking context and trap the grip's paint.
      g.style.margin = `${-hd.size / 2}px`;
      // A double-click on a grip is a reset (size, or rotation for a zone) and must never
      // reach the wrapper's own dblclick, which toggles INTERACT.
      g.addEventListener('pointerdown', (e) => this.onHandleDown(e, item, hd.name));
      g.addEventListener('dblclick', (e) => { e.stopPropagation(); e.preventDefault(); this.onHandleDblClick(item, hd); });
      const grip = document.createElement('div');
      grip.className = 'handle-grip';
      g.appendChild(grip);
      h.appendChild(g);
    }
    w.appendChild(h);
  }

  // Every item that shows a mini toolbar right now: each interacted item whose view has a
  // toolbar. The rule is the one predicate and nothing else — a sticky item and an
  // Alt-hovered item can both show theirs at once, and selection is never consulted: a
  // bar keyed to selection showed while the item was shielded. A view with no toolbar
  // never owns one.
  toolbarOwners() {
    const out = [];
    for (const id of this.interactedIds()) {
      const it = this.itemById(id);
      // ...and it must be on the layer showing: a hidden layer's items show no chrome, so an
      // owner here would have no bar to place. (A layer's release ends every interact on it,
      // so this holds by construction.)
      if (it && this.onShowingLayer(it) && this.views.get(it.id)?.toolbar) out.push(it);
    }
    return out;
  }

  // The selected item's mini toolbar, mounted in #floating (a top-level layer, so strokes
  // never paint over it) and placed in SCREEN coordinates from the item's rotated box. The
  // view builds the element ONCE per mount and hands back the same node every time, so
  // re-appending it on each drag frame keeps a focused control's focus.
  mountToolbar(item, view) {
    const el = view.toolbar(this.toolbarApi(item));
    // Tagged with the item it belongs to: it is outside that item's wrapper now, so this is
    // how a spec (and the sweep in renderSelection) can tell whose it is.
    el.dataset.for = item.id;
    // ...and because it is outside the wrapper, a key pressed on one of its controls never
    // bubbles through the wrapper's own listener. Give the toolbar the same one item-key
    // path: the view's keys, then an unhandled Escape leaves INTERACT. (The toolbar no
    // longer swallows keys — the app already stands aside for an interacted item.) The view
    // hands back the SAME node on every render, so the listener is added once.
    if (!el.dataset.keyed) {
      el.dataset.keyed = '1';
      el.addEventListener('keydown', (e) => {
        if (!this.isInteract(item)) return;
        if (view.onKey?.(e)) { e.preventDefault(); e.stopPropagation(); return; }
        if (e.key !== 'Escape') return;
        e.preventDefault();
        this.exitInteract(item);
        this.clearSelection();
      });
    }
    this.floating.appendChild(el);
    this.placeToolbar(item, el);
  }

  // The interact hit area, per item: the rotated box (from the live camera) united with the
  // mounted toolbar's real box (read after placeToolbar has set left/top, so it is where the
  // user sees it). Live by construction — every pan, zoom, drag frame and rotate re-runs
  // renderSelection, which re-places the bar and rebuilds this — so a rotated item's bar,
  // which lands beside it at 90 degrees and above it at 180, is always found where it is.
  // Called from renderSelection AFTER the bars are placed; owners are this render's
  // interacted-with-toolbar items, so anything no longer an owner loses its area here.
  buildHitAreas(owners) {
    this.hitAreas.clear();
    for (const it of owners) {
      const box = rectOfPoints(this.screenCorners(it));
      const bar = this.floating.querySelector(`${Board.TOOLBARS}[data-for="${it.id}"]`);
      const barRect = bar ? rectOfBox(bar.getBoundingClientRect()) : null;
      this.hitAreas.set(it.id, rectsUnion(box, barRect));
    }
  }

  // The item's four corners in SCREEN space, rotated about its centre. One definition for
  // two readers: placeToolbar (which anchors the bar to the top/bottom edge) and the hit
  // area (which unites the box with the bar). Computed from the live camera every time, so a
  // pan or a rotate is never stale.
  screenCorners(item) {
    const a = (item.rotation || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const cx = item.x + item.w / 2, cy = item.y + item.h / 2;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([ux, uy]) => this.camera.toScreen(cx + (ux * item.w / 2) * c - (uy * item.h / 2) * s, cy + (ux * item.w / 2) * s + (uy * item.h / 2) * c));
  }

  // Put the toolbar 6px above the item's rotated top edge, left-aligned with the top-left
  // corner of that edge, clamped inside the viewport. The toolbar is upright whatever the
  // item's rotation. When there is no room above — the label sits under the app's own toolbar,
  // which spans the top of the window and sits above the board — flip it below the label. The
  // threshold is the chrome's real bottom edge, not a hard-coded number.
  placeToolbar(item, el) {
    // The item's four corners in screen space; the top edge is the lowest y.
    const corners = this.screenCorners(item);
    let top = corners[0];
    for (const p of corners) if (p.y < top.y) top = p;
    let bottom = corners[0];
    for (const p of corners) if (p.y > bottom.y) bottom = p;
    const gap = 6;
    const width = el.offsetWidth, height = el.offsetHeight;
    const left = Math.max(8, Math.min(top.x, window.innerWidth - width - 8));
    const chromeBottom = document.getElementById('toolbar')?.getBoundingClientRect().bottom ?? 0;
    // A view may declare `toolbarEdge: 'bottom'` (an audio player's controls belong
    // underneath): anchor below the item's bottom edge, flipping above when the window ends.
    // Otherwise, as ever: above the top edge, flipping below when the app's toolbar is there.
    const edge = this.views.get(item.id)?.toolbarEdge;
    let below, y;
    if (edge === 'bottom') {
      below = true;
      y = bottom.y + gap;
      if (y + height > window.innerHeight - 4) { below = false; y = top.y - height - gap; }
    } else {
      below = top.y - height - gap < chromeBottom + 4;
      y = below ? bottom.y + gap : top.y - height - gap;
    }
    el.style.left = `${left}px`;
    el.style.top = `${y}px`;
    el.classList.toggle('below', below);
  }

  // A double-click on a handle is a reset: a grip puts the item back to its import size (a
  // label's font with it), a rotation zone sets the rotation to 0. Each is ONE history entry,
  // like a drag would have been, and a no-op when there is nothing to reset.
  onHandleDblClick(item, hd) {
    const view = this.views.get(item.id);
    const commit = (label, before, after) => {
      const it = item;
      // The emit persists the change and re-renders through the store listener; the view's
      // resize re-measures a label's text at the restored font.
      const apply = (values) => { Object.assign(it, values); view?.resize?.(); this.host.emit('change'); };
      this.store.history.push({ label, undo: () => apply(before), redo: () => apply(after) });
      apply(after);
    };
    const before = snapshot(item, view?.fields);
    if (hd.kind === 'rotate') {
      if (item.rotation === 0) return;
      item.rotation = 0;
      commit('reset rotation', before, snapshot(item, view?.fields));
      return;
    }
    const next = resetSize(item);
    if (!next) return;
    Object.assign(item, next);
    // A label's real height is its text's: let the view re-measure at the restored font and
    // width, then apply what it reports (which also keeps the top-left corner anchored).
    view?.resize?.();
    this.applyFit(item, view?.fit);
    commit('reset size', before, snapshot(item, view?.fields));
  }

  // ---------- shield / interact ----------
  held(e) { return modifierHeld(e, this.modifier); }
  // The one predicate. Every surface — the .interact class, the shield, the custom bars,
  // the per-item key gate, focus — asks this and nothing else. Never a variant directly.
  isInteract(item) { return isInteracted(this.interact.get(item.id)); }

  // Which item is the pointer over? Two tests, in order. The content box, in board space
  // and paint order (itemAt), is the truth whenever it matches. The hit-area union — the
  // item's rotated box united with its mounted custom toolbar's box, in SCREEN space, rebuilt
  // by renderSelection — catches the one thing the box test cannot: the toolbar, which lives
  // outside the item in the chrome layer. Without it, Alt + moving from an item onto its own
  // toolbar would leave the item and drop INTERACT with the bar. Returns null when the
  // pointer is over nothing, or when no pointer position is known yet.
  itemUnderPointer() {
    if (!this.pointerBoard) return null;
    // Only the layer showing is hit-tested. A hidden layer's items are on screen but are
    // not under the pointer however exactly it sits on one: Alt over where a notes item is
    // painted must not light it up.
    const byBox = itemAt(this.visibleItems(), this.pointerBoard);
    if (byBox) return byBox;
    if (!this.pointerScreen) return null;
    for (const [id, r] of this.hitAreas) {
      if (rectContains(r, this.pointerScreen)) { const it = this.itemById(id); if (it) return it; }
    }
    return null;
  }
  // Every interacted item, sticky or Alt-hovered, in map order.
  interactedIds() { return [...this.interact].filter(([, s]) => isInteracted(s)).map(([id]) => id); }
  anyInteracted() { return this.interactedIds().length > 0; }
  anySticky() { for (const [, s] of this.interact) if (isSticky(s)) return true; return false; }

  // Give an interacted item the keyboard, and follow it there for the modifier: focus the
  // view's own element if it names one (an iframe-based item's frame), else the wrapper when
  // nothing inside already holds focus; then the Alt listeners live on that document, so Alt
  // released inside a focused frame still clears the hold. The one body both the sticky and
  // the (nothing-sticky) Alt-hover case run, so they cannot drift.
  takeKeyboard(item, view, w) {
    this.rehomeModifierListeners(null);
    // The focus() below fires the window's blur SYNCHRONOUSLY, before activeElement has moved
    // and (on real Firefox) while document.hasFocus() still says false — a blur that, read
    // cold, is indistinguishable from the user leaving the window. But we know its cause:
    // this call. While it runs, a blur is focus moving INTO the board, never away from it.
    this.focusingItem = true;
    try {
      if (view?.focus) view.focus();
      else if (w && !w.contains(document.activeElement)) w.focus({ preventScroll: true });
    } finally {
      this.focusingItem = false;
    }
    this.rehomeModifierListeners(view?.keyDocument?.() ?? null);
  }

  updateInteractClass(item) {
    const w = this.wrapperFor(item);
    if (!w) return;
    const on = this.isInteract(item);
    w.classList.toggle('interact', on);
    this.views.get(item.id)?.setInteract?.(on);
    // The command bar's visibility is NOT set here: it is one stylesheet rule over three
    // independent conditions (the modifier held board-wide, this item interacted, this item
    // pinned, a status capturing), so an Alt transition lights every bar with no per-item
    // recomputation. See board.css, the `.item-filename` and `.item-control-bar` rules.
    if (on) this.positionControlBar(w, item);
    // Both interacted variants must unlock the SAME ancestor chain: Blink will not let a
    // span re-enable selection under a user-select:none body, and the chain is keyed on
    // html[data-interact]. Read from ANY interacted item, not this one — a sticky item
    // losing interact while another is Alt-hovered must leave the attribute set.
    document.documentElement.dataset.interact = this.anyInteracted() ? '1' : '0';
  }

  // The single writer of the board-wide flag. The flag drives one class on the item layer,
  // which the stylesheet reads to show every item's command bar at once; it also decides
  // whether the item under the pointer is in INTERACT, so a change re-resolves that.
  setModifierHeld(held) {
    held = !!held;
    if (held === this.modifierHeld) return;
    this.modifierHeld = held;
    this.syncModifierChrome();
    this.resolveHoverInteract();
  }

  // A group is the subject while two or more items are selected; interact is for exactly one
  // item and multiselect is its own isolated mechanism, so the modifier is inert then. The
  // one place the question is asked: the hover rule below and the board-wide chrome flag
  // both read it, so they cannot disagree.
  groupSelection() { return this.selected.size > 1; }

  // Keep the stylesheet's board-wide .modifier-held flag in step with the tree-state that
  // gates it. It lights every item's command bar while Alt is held with at most one item
  // selected; a group shows no bar at all.
  syncModifierChrome() {
    const on = this.modifierHeld && !this.groupSelection();
    for (const layer of this.layers()) layer.classList.toggle('modifier-held', on);
  }

  // The two Alt rules, with the one gate in front of both: while Alt is held, the item under
  // the cursor is interacted and every selected item is interacted. They are not exclusive —
  // a selected item and the item under the cursor are both in the wanted set. The gate: with
  // two or more items selected Alt is inert (groupSelection), because multiselect is its own
  // mechanism and interact is for exactly one item. This function is the one place a
  // non-sticky INTERACT is granted or dropped; it runs on every Alt key event, every pointer
  // move, and every selection change while Alt is held (setSelection). The reconcile is one
  // loop: every interacted item not wanted gets 'alt-up' (next(STICKY, 'alt-up') is STICKY,
  // so a sticky item is never touched), every wanted item gets 'alt-over'. With Alt released
  // the wanted set is empty, which is what drops the hover.
  //
  // `entered` is the item a wrapper's pointerenter named. The browser has already hit-tested
  // that enter, and the chip's hover reach is inside the wrapper where the box hit-test would
  // miss it — so the enter's item is the cursor's item for this call. The resolver still owns
  // the decision; the enter only says where the cursor is.
  resolveHoverInteract(entered = null) {
    const wanted = new Map();
    if (this.modifierHeld && !this.groupSelection()) {
      for (const id of this.selected) { const it = this.itemById(id); if (it && this.onShowingLayer(it)) wanted.set(it.id, it); }
      const under = entered ?? this.itemUnderPointer();
      if (under && this.onShowingLayer(under)) wanted.set(under.id, under);
    }
    for (const id of this.interactedIds()) {
      if (wanted.has(id)) continue;
      const it = this.itemById(id);
      if (it) this.setInteract(it, next(this.interact.get(id), 'alt-up'));
    }
    for (const it of wanted.values()) this.setInteract(it, next(this.interact.get(it.id), 'alt-over'));
    // An Alt-hovered frame that took focus from a click kept the modifier listeners in its
    // document; with it no longer interacted they must not stay there, or Alt-up over the
    // board still reads a stale hold. The sticky case is re-homed by setInteract itself.
    if (!this.anyInteracted()) this.rehomeModifierListeners(null);
  }

  // Alt released while another window had focus never delivers its keyup, so the window
  // blur clears the board-wide state rather than leaving every bar stuck on.
  //
  // But `blur` on the window also fires when focus merely moves INTO one of the board's own
  // iframes (a PDF, an html item): the parent window blurs, the iframe's document focuses,
  // and `document.hasFocus()` stays true. That is not the user leaving — Alt is still down
  // and the pointer is still on the item — so clearing there would drop the outline, hide
  // every bar and put the shield back over the very iframe that was just clicked (which
  // then also stole the wheel: the shield zooms the board). Only a real loss of focus
  // (another window, the devtools, the address bar) clears the hold.
  clearModifier() {
    // The window blurred because focus moved INTO one of the board's own frames — a content
    // press on an interacted PDF or html item does this, under Alt-hover as under sticky.
    // Follow the keyboard: the modifier listeners move to the frame's document, or Alt
    // released inside the frame never reaches the parent and the hold sticks. Only a frame
    // that belongs to an interacted item is followed (a blurred parent with focus elsewhere
    // in this document is not a frame at all). No variant: the press that focused it was a
    // content press under either.
    //
    // And then STOP. This blur is focus moving INTO the board, not away from it, whatever
    // document.hasFocus() says at this instant: on real Firefox the parent window reports
    // hasFocus() === false for a moment after an interacted frame takes focus (headless
    // Firefox does not), so reading it here would clear the Alt flag and drop the interact
    // the frame was focused FOR — the amber outline vanishes with Alt still held, the
    // shield comes back over the page, and the next press is a board click. Which frame has
    // focus is the fact; hasFocus() is a timing.
    // First: is the board itself moving focus into an item right now? Then this blur is that
    // move — see takeKeyboard — and nothing about it says the user left. Decide it by cause,
    // not by what activeElement or hasFocus() happen to read mid-transition.
    if (this.focusingItem) return;
    const el = document.activeElement;
    const owner = el && el.tagName === 'IFRAME' ? [...this.views].find(([, v]) => v.keyDocument?.() === el.contentDocument) : null;
    if (owner && this.isInteract(this.itemById(owner[0]))) { this.rehomeModifierListeners(el.contentDocument); return; }
    if (document.hasFocus()) return;
    // A marquee whose release never arrives (the window lost the gesture) must not survive
    // the blur: the next move would keep drawing a rectangle nobody is holding.
    this.endMarquee();
    this.pointerBoard = null; this.pointerScreen = null;
    this.setModifierHeld(false);
    this.resolveHoverInteract();
  }

  // The pointer's board position, recorded from every pointer event the board already
  // receives. Registered before the drag listeners in bind(), because onPointerMove returns
  // early when nothing is being dragged and this must run always.
  onPointerTrack(e) {
    this.trackPointer(e);
    this.resolveHoverInteract();
    // The connections slice's bar shows while the interact modifier is held over a line
    // (its own Alt rule, keyed to the same modifier). It reads the modifier from the event.
    this.host.cell('connections')?.updateHover(e);
  }

  onItemEnter(e, item) {
    this.trackPointer(e);
    this.setModifierHeld(this.held(e));
    // The browser already hit-tested this enter, and the chip's hover reach is part of this
    // wrapper, so the event is authoritative about WHICH item — the box hit-test below the
    // chip would miss it. (Holding Alt and moving up into the chip must keep the pushpin
    // clickable; see text.spec.) So THIS item is handed to the resolver as the cursor's
    // item; the resolver still owns the decision, so the two Alt rules stay in one place.
    if (this.modifierHeld) this.resolveHoverInteract(item);
  }
  onItemLeave(e, item) {
    // The pointer left this wrapper — for empty board, for another item, or for this item's
    // own toolbar, which lives in the chrome layer OUTSIDE the wrapper. The resolver decides
    // which: it reads the cursor's position against the hit-area union, so a cursor that has
    // crossed onto the bar is still over this item and nothing drops. Leave does not drop
    // INTERACT itself — there is no second writer of interact.
    this.trackPointer(e);
    this.resolveHoverInteract();
  }

  // Record the cursor in both spaces from one event. The one place that does it.
  trackPointer(e) {
    this.pointerBoard = this.camera.toBoard(e.clientX, e.clientY);
    this.pointerScreen = { x: e.clientX, y: e.clientY };
  }
  onItemDblClick(e, item) {
    e.preventDefault();
    if (this.tool !== 'select') return;
    // One gesture, one table lookup: double-click makes it sticky, or drops it if it
    // already was. setInteract fires the change signal (views, class, bars, mode).
    const was = this.isInteract(item);
    this.setInteract(item, next(this.interact.get(item.id), 'dblclick'));
    this.setSelection(new Set([item.id]));
    // render() only toggles the CSS class; setInteract() tells the view (native
    // controls, text layer, shield drop). For async mounts the view may not exist
    // yet, so updateInteractClass is also re-run at the end of mountView.
    if (was !== this.isInteract(item)) this.updateInteractClass(item);
  }

  // Called on every keydown/keyup so Alt-hold is tracked even when the pointer has not moved.
  // The flag change re-resolves the hover from the tracked pointer position, which is what
  // puts the outline on the item under a still pointer the instant Alt goes down.
  syncModifier(e) {
    this.setModifierHeld(this.held(e));
  }

  // ---------- selection ----------
  itemById(id) { return this.store.tab.items.find((i) => i.id === id); }
  view(id) { return this.views.get(id); }
  clearSelection() { if (this.selected.size) { this.setSpotlight(false); this.setSelection(new Set()); } }

  // The ONE writer of the selection. Every change to it re-renders, and — while Alt is held
  // — re-runs the two Alt rules, because "selected + Alt → interacted" is a rule about the
  // selection: an item selected under a held Alt is interacted on the same pass, and an item
  // that stops being selected drops on that pass too. With Alt released this is only the
  // assignment and the render.
  setSelection(next) {
    this.selected = next;
    this.render();
    // A selection change can cross the one-item/group line, which gates both the chrome flag
    // and the Alt rules: re-sync them together.
    this.syncModifierChrome();
    if (this.modifierHeld) this.resolveHoverInteract();
  }

  // ---------- spotlight ----------
  // The single place the spotlight changes. Screen state only, like INTERACT: nothing is
  // emitted, so the board is never marked dirty and no save is scheduled. Turning it on
  // needs a selection (the lit item); turning it off always works. The flag drives one
  // class on the item layer (the stylesheet dims every .item that is not .selected) and
  // is published through the host so the draw slice dims its stroke layer.
  setSpotlight(on) {
    if (on && this.selected.size === 0) return;
    if (on === this.spotlight) return;
    this.spotlight = on;
    for (const layer of this.layers()) layer.classList.toggle('spotlight', on);
    this.host.setSpotlight(on);
  }
  toggleSpotlight() { this.setSpotlight(!this.spotlight); }

  // ---------- pointer: items ----------
  onItemPointerDown(e, item) {
    // The connect tool: a press on an item starts a link (the connections slice records the
    // item and the release decides). It neither selects nor drags, and it stops the press so
    // the board's own pointerdown does not pan under it.
    if (this.tool === 'connect' && e.button === 0) {
      e.stopPropagation();
      // A press starts a link only from an item on the layer showing.
      this.host.cell('connections')?.pointerDown(e, this.onShowingLayer(item) ? item : null);
      return;
    }
    if (this.tool !== 'select' || e.button !== 0) return;   // middle/right → board pan
    // Let the two Alt rules run with THIS press's position before deciding anything: under a
    // held Alt the item the press is on is interacted — by the hover if the pointer moved
    // here, else by this resolve — and a press on an interacted item is a content press.
    // (A sticky item elsewhere is untouched by this — the two can be interacted at once.)
    if (this.held(e)) {
      this.setModifierHeld(true);
      this.trackPointer(e);
      this.resolveHoverInteract();
    }
    // An interacted item gets real events on its content — the shield is still above the
    // content, so route by toggling CSS pointer-events (see styles: .item.interact
    // .item-shield { pointer-events: none }). THE rule, with nothing added to it: the item
    // is interacted → the content owns the press. No modifier check — an Alt-held press on
    // an interacted item IS a content press (selecting text in a web page under Alt); a
    // modifier check here is the two-field model's "Alt-click means select" fossil. And no
    // variant check: sticky and Alt-hover behave the same.
    if (this.isInteract(item)) return;
    e.stopPropagation();
    // Pressing an item ends any selected connection: the two selections do not fight for
    // Delete — the most recent press wins.
    this.host.cell('connections')?.select(null);
    const id = item.id;
    // Shift-click edits the group: an unselected item joins it, a selected one leaves. It
    // never drags and never pans — Shift only changes membership, and the group moves from
    // a PLAIN press on any member. This comes after the interacted-item gate above, so a
    // Shift press on an interacted item stays the content's press (text selection in a PDF
    // or page must keep Shift).
    if (e.shiftKey) {
      this.setSelection(toggleSelection(this.selected, id));
      return;
    }
    // The item was not interacted at press time, so this is a board press: it selects for
    // moving and may start a drag. A plain click is not an interact gesture, so whatever is
    // interacted elsewhere stays interacted (a sticky item keeps its stickiness — only
    // double-click, Escape, Alt-up or clicking away changes interact).
    if (!this.selected.has(id)) this.setSelection(new Set([id]));
    this.beginDrag(e, item, null);
  }

  // The ONE writer of interact. Every gesture ends here with a value from next(); nothing
  // else writes the map. It enforces the one invariant the enum cannot express — at most
  // one item is sticky — tells the views, moves focus, and fires the change signal that
  // every chrome surface (the .interact class, the custom bars, the page mode) listens to.
  setInteract(item, variant) {
    const prev = this.interact.get(item.id) ?? Interact.NONE;
    if (prev === variant) return;
    // One sticky at most: making this item sticky ends any other item's stickiness.
    if (variant === Interact.STICKY) {
      for (const id of this.interactedIds()) {
        if (id === item.id || !isSticky(this.interact.get(id))) continue;
        const other = this.itemById(id);
        this.interact.delete(id);
        if (other) this.updateInteractClass(other);
      }
    }
    if (variant === Interact.NONE) this.interact.delete(item.id); else this.interact.set(item.id, variant);
    this.updateInteractClass(item);
    // An interacted item owns the keyboard, so it must HAVE it. A view may say where its
    // keys land (view.focus(): an iframe-based item focuses its frame so the viewer inside
    // gets them); otherwise the item's wrapper (tabindex -1, set in makeWrapper) is focused
    // when nothing inside it already holds focus — keys are then addressed to the item and
    // the board's per-item listener forwards them to the view. A later click into the item's
    // content (a label's textarea, a player) moves focus to that content.
    //
    // A sticky item takes the keyboard unconditionally. An Alt-hovered one takes it only when
    // no item is sticky — the sticky one owns the keyboard, and a hover over a second item
    // must not pull it out from under the one the user double-clicked. The hover case is
    // not optional otherwise: Firefox focuses an iframe ON the mousedown, in the middle of
    // the gesture, and that focus change cancels the text selection the press had started —
    // so the FIRST drag-select inside a PDF or html page under Alt selects nothing and the
    // second one works ("it takes two clicks"). Chromium focuses before dispatching the
    // press and never shows it. The frame must already hold focus when the press arrives,
    // and the press over an interacted iframe never reaches the parent document at all in
    // Firefox (not even in capture), so "when it becomes interacted" is the only moment.
    const view = this.views.get(item.id);
    const w = this.wrapperFor(item);
    if (isSticky(variant)) {
      this.takeKeyboard(item, view, w);
    } else if (this.isInteract(item)) {
      if (!this.anySticky()) this.takeKeyboard(item, view, w);
    } else {
      this.rehomeModifierListeners(null);
    }
    // The change signal: the custom bars are re-derived from the one predicate, and the
    // page mode says INTERACT while anything is interacted — except that an active drawing
    // tool owns the mode and must not be clobbered (the draw slice recomputes it from the
    // `interacted` cell on a tool switch).
    this.renderSelection();
    if (this.host.mode !== 'DRAW') this.host.setMode(this.anyInteracted() ? 'INTERACT' : 'BOARD');
  }

  // Alt-hold is tracked from keydown/keyup on the parent document — but once a frame holds
  // the keyboard (a focused PDF or html item), its key events land in the FRAME's document
  // and never reach the parent. While such an item is interacted, the same two listeners
  // also live on the frame's document, so Alt-up over the board still clears the hold.
  // `doc` is the frame's document, or null to drop them.
  rehomeModifierListeners(doc) {
    for (const [d, fn] of this.modifierDocs ?? []) d.removeEventListener('keydown', fn), d.removeEventListener('keyup', fn);
    this.modifierDocs = [];
    if (!doc) return;
    const fn = (e) => this.syncModifier(e);
    doc.addEventListener('keydown', fn);
    doc.addEventListener('keyup', fn);
    this.modifierDocs.push([doc, fn]);
  }

  onHandleDown(e, item, handle) {
    // Only the PRIMARY button drives a handle. A middle press is a pan anywhere — over
    // items too — and it must reach the board: a handle is now a large hit area, so a
    // middle press near an item's corner lands on one, and swallowing it here would
    // silently kill the pan.
    if (this.tool !== 'select' || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    this.beginDrag(e, item, handle);
  }

  beginDrag(e, item, handle) {
    const b = this.camera.toBoard(e.clientX, e.clientY);
    // A press with no handle on a member of a multi-item selection moves the whole group.
    // The member positions are taken here, at the press, so a group drag is one delta from
    // one gesture — never the sum of per-frame steps. The pressed item is still `item`; the
    // group is the extra thing the drag carries.
    const group = !handle && this.selected.size > 1 && this.selected.has(item.id)
      ? [...this.selected].map((id) => this.itemById(id)).filter(Boolean)
      : null;
    this.pointer = {
      down: true, handle, item, moved: false, group,
      groupFrom: group ? group.map((it) => ({ item: it, x: it.x, y: it.y })) : null,
      // The pointer-down snapshot carries the view's own grip fields (a label's fontSize) so a
      // drag is always recomputed from the same start, and so applyGrip can read them.
      start: { ...b, item: snapshot(item, this.views.get(item.id)?.fields) },
      pointerId: e.pointerId,
      // A plain press on one member of a group that never passes the move threshold narrows
      // the selection to that item on release (see onPointerUp). It is recorded here, at the
      // press, because only a press that BEGAN on a member may narrow — a no-motion Shift
      // press must leave the group the user just built alone.
      narrowOnRelease: !handle && this.selected.size > 1 && this.selected.has(item.id),
    };
    // Pointer capture would swallow the second click of a double-click, so capture
    // lazily: on first real movement (see onPointerMove).
    this.dom.classList.add('dragging');
  }

  onPointerMove(e) {
    if (!this.pointer.down) return;
    const p = this.pointer;
    const b = this.camera.toBoard(e.clientX, e.clientY);
    const dx = b.x - p.start.x, dy = b.y - p.start.y;
    if (!p.moved && Math.hypot(dx, dy) * this.camera.scale < 3) return;
    const it = p.item;
    const view = this.views.get(it.id);
    if (!p.moved) { p.moved = true; p.before = snapshot(it, view?.fields); this.dom.setPointerCapture?.(p.pointerId); }
    if (p.group) {
      // Every member of the group moves by the same board-space delta, from its own
      // pointer-down position. The MODEL emits nothing until the drag ends, so every
      // wrapper is re-styled here — the pressed one is not the only one that moved.
      for (const g of p.groupFrom) {
        g.item.x = g.x + dx;
        g.item.y = g.y + dy;
        this.styleWrapper(this.wrapperFor(g.item), g.item, this.store.tab.items.indexOf(g.item));
      }
    } else if (!p.handle) { it.x = p.start.item.x + dx; it.y = p.start.item.y + dy; }
    else if (isRotate(p.handle)) {
      it.rotation = rotation(p.start.item, p.start, b, e.shiftKey);
    } else if (view?.applyGrip) {
      // A view with its own grip behaviour (a label: corner = font scale, edge = width) applies
      // the drag itself, always from the pointer-down snapshot so nothing accumulates. For a
      // corner the board still supplies the proportional geometry, so that math has one home.
      const aspect = p.start.item.w / p.start.item.h;
      const corner = CORNERS.includes(p.handle) ? resizeGeometry(p.start.item, p.handle, dx, dy, aspect) : null;
      const edge = p.handle === 'e' ? resizeWidth(p.start.item, p.start, b) : null;
      view.applyGrip(p.handle, { dx, dy, from: p.start, to: b, corner, edge }, p.start.item, it);
    } else {
      // The mode is read on EVERY move, so a Ctrl tap mid-drag flips the next recompute.
      // The lock is the view's intrinsic aspect when it has one (an image's file, a PDF
      // page) and otherwise the pointer-down ratio — never the live box, or releasing Ctrl
      // after a free stretch would lock to the stretched shape instead of repairing it.
      const aspect = view?.aspect || p.start.item.w / p.start.item.h;
      Object.assign(it, resizeGeometry(p.start.item, p.handle, dx, dy, aspect, resizeMode(e.ctrlKey)));
    }
    if (!p.group) this.styleWrapper(this.wrapperFor(it), it, this.store.tab.items.indexOf(it));
    this.renderSelection();
    // The item geometry changed mid-drag; connections attached to it must follow live (the
    // model does not emit 'change' until the drag ends).
    this.host.cell('connections')?.refresh();
    // Keep the content crisp while a resize is in progress (not only at pointer-up).
    // Throttle to one re-render per frame: PDF/video re-renders are not free.
    if (p.handle && !isRotate(p.handle)) this.resizeRenderFrame(p.item);
  }

  resizeRenderFrame(item) {
    if (this._resizeRaf) return;
    this._resizeRaf = requestAnimationFrame(() => {
      this._resizeRaf = null;
      if (!this.pointer.down) return;
      this.views.get(item.id)?.resize?.();
    });
  }

  onPointerUp(e) {
    // A marquee is its own gesture with its own pointer record: it must end before the pan
    // and item-drag early returns below, or a selection drag that never started a pan would
    // leave the rectangle on screen forever.
    if (this.marquee) { this.endMarquee(); return; }
    // The pan already published on its last move (see bind), so release only clears the pan.
    if (this.panPointer != null) { this.panPointer = null; if (!this.pointer.down) return; }
    if (!this.pointer.down) return;
    const p = this.pointer;
    this.pointer.down = false;
    this.dom.classList.remove('dragging');
    if (p.moved) {
      if (p.group) {
        // One entry for the gesture: every member's before and after, read now, in one pair
        // of closures — so one undo reverses the whole group move.
        const moved = p.groupFrom.map((g) => ({ item: g.item, before: { x: g.x, y: g.y }, after: snapshot(g.item) }));
        this.store.history.push({
          label: 'move',
          undo: () => { for (const m of moved) Object.assign(m.item, { x: m.before.x, y: m.before.y }); },
          redo: () => { for (const m of moved) Object.assign(m.item, m.after); },
        });
      } else {
        const after = snapshot(p.item, this.views.get(p.item.id)?.fields);
        const before = p.before;
        const item = p.item;
        this.store.history.push({
          label: p.handle ? 'resize/rotate' : 'move',
          undo: () => Object.assign(item, before),
          redo: () => Object.assign(item, after),
        });
      }
      this.host.emit('change');
      this.views.get(p.item.id)?.resize?.();
    } else if (p.narrowOnRelease && this.selected.size > 1) {
      // The press began on a member and never passed the move threshold: the user meant to
      // pick that one item out of the group, not to drag it.
      this.setSelection(new Set([p.item.id]));
    }
  }

  // ---------- pointer: board (pan / middle-drag / empty click) ----------
  bind() {
    // Pointer tracking first: it must see every event, while the drag listener below
    // returns early when nothing is being dragged.
    this.dom.addEventListener('pointermove', (e) => this.onPointerTrack(e));
    this.dom.addEventListener('pointerdown', (e) => this.onPointerTrack(e));
    // The pointer left the board's own DOM — but "the board" for interact includes the
    // chrome layer where the custom toolbars live (#floating is a sibling of this.dom, so
    // moving from an item onto its bar fires THIS leave). Leaving into a mounted toolbar is
    // not leaving: the pointer position is kept, so the hit-area union still finds the item.
    // relatedTarget names where the pointer went.
    this.dom.addEventListener('pointerleave', (e) => {
      if (e.relatedTarget && this.floating.contains(e.relatedTarget)) return;
      this.pointerBoard = null; this.pointerScreen = null; this.resolveHoverInteract();
    });
    this.dom.addEventListener('pointerdown', (e) => this.onBoardDown(e));
    this.dom.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.dom.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.dom.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.dom.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.dom.addEventListener('pointermove', (e) => {
      if (this.marquee) { this.onMarqueeMove(e); return; }
      if (this.panPointer != null) {
        this.camera.pan(e.clientX - this.panLast.x, e.clientY - this.panLast.y);
        this.panLast = { x: e.clientX, y: e.clientY };
        this.applyCamera();
        // Publish on every move, like the wheel path: the draw layer follows the camera
        // only through the 'camera' event, so strokes move with the canvas while panning.
        this.persistCamera();
      }
    });
  }

  onBoardDown(e) {
    // A pan starting mid-zoom lands the glide at its target first, so the drag starts from
    // a camera that is not still moving.
    this.finishZoom();
    if (e.button === 1) { // middle mouse: pan anywhere, including over items
      e.preventDefault();
      this.panPointer = e.pointerId; this.panLast = { x: e.clientX, y: e.clientY };
      this.dom.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    // Select and connect both pan from empty board; a drawing tool takes the stage (handled
    // by the draw slice) and never reaches here.
    if (this.tool !== 'select' && this.tool !== 'connect') return;
    // A press inside an interacted item belongs to the item's content, not the board —
    // whether it is interacted persistently (double-click) or because the modifier is
    // held over it (Alt). The wrapper's own pointerdown returns early for interacted
    // items WITHOUT stopping propagation, so the event still reaches here; exit
    // INTERACT / start a pan only when the press is genuinely on empty board.
    if (e.target.closest?.('.item.interact')) return;
    // A press on a connection's drawn line (with the select tool) selects it — and starts
    // no pan, so a click on a line never nudges the camera. Item boxes win: pressing an item
    // reaches the wrapper, not here, so this only sees truly empty board.
    if (this.tool === 'select') {
      const connections = this.host.cell('connections');
      const id = connections?.lineUnderScreen({ x: e.clientX, y: e.clientY }, e);
      if (id) { connections.select(id); return; }
    }
    // Empty board click: clear selection, spotlight, and every interact — sticky included.
    // A selected connection goes too, so Delete never acts on a line the user clicked away from.
    this.host.cell('connections')?.select(null);
    this.clearInteract();
    // Shift on empty board is the marquee. It takes the board's attention exactly as the
    // click does — INTERACT and a selected line go — but it does NOT empty the selection:
    // the gesture adds to what was selected at press, and a press that never moves must
    // leave the group the user just built alone. It never pans.
    if (e.shiftKey && this.tool === 'select') {
      this.host.setMode('BOARD');
      this.setSpotlight(false);
      this.beginMarquee(e);
      return;
    }
    this.clearSelection();
    this.host.setMode('BOARD');
    this.panPointer = e.pointerId; this.panLast = { x: e.clientX, y: e.clientY };
    this.dom.setPointerCapture(e.pointerId);
  }

  // ---------- pointer: the marquee (Shift+drag on empty board) ----------
  // The press records where the gesture began, in board space, and the selection it is
  // adding to. Nothing is drawn and nothing is selected until the pointer moves past the
  // same 3px threshold an item drag uses, so a stray Shift click is not a selection change.
  beginMarquee(e) {
    this.marquee = {
      pointerId: e.pointerId,
      from: this.camera.toBoard(e.clientX, e.clientY),
      fromScreen: { x: e.clientX, y: e.clientY },
      base: new Set(this.selected),
      active: false,
      el: null,
    };
  }

  onMarqueeMove(e) {
    const m = this.marquee;
    if (!m || e.pointerId !== m.pointerId) return;
    if (!m.active) {
      const travelled = Math.hypot(e.clientX - m.fromScreen.x, e.clientY - m.fromScreen.y);
      if (travelled < 3) return;
      m.active = true;
      m.el = document.createElement('div');
      m.el.className = 'item-marquee';
      // Above every wrapper: items carry z-index 1..n (styleWrapper), so n+1 is the top of
      // the item stack, and the rectangle is inside an items mount, so it is in board units.
      // It goes in the layer showing, so a marquee on one layer is drawn above that layer's
      // content — and never on another.
      m.el.style.zIndex = String(this.store.tab.items.length + 2);
      this.stack.mount(this.showing(), 'items').appendChild(m.el);
      this.dom.setPointerCapture?.(e.pointerId);
    }
    const to = this.camera.toBoard(e.clientX, e.clientY);
    const r = dragRect(m.from, to);
    m.el.style.transform = `translate(${r.x0}px, ${r.y0}px)`;
    m.el.style.width = `${r.x1 - r.x0}px`;
    m.el.style.height = `${r.y1 - r.y0}px`;
    // The selection is recomputed from the press-time base on EVERY move, so an item the
    // rectangle has left drops out while an earlier member never does.
    // Only the layer showing is swept: a rectangle on one layer must not reach through to
    // another layer's items that happen to lie under it.
    const next = marqueeSelection(this.visibleItems(), r, m.base);
    if (!sameIds(this.selected, next)) this.setSelection(next);
  }

  // End the gesture: the rectangle is screen state, so it is removed and nothing else is
  // written. The live selection stays — that is the result the drag produced.
  endMarquee() {
    const m = this.marquee;
    this.marquee = null;
    if (!m) return;
    m.el?.remove();
    if (m.active && this.dom.hasPointerCapture?.(m.pointerId)) this.dom.releasePointerCapture(m.pointerId);
  }

  // Every wheel path but the last is instant, so each one lands any running zoom glide at
  // its target first: two things must never move the camera at once.
  onWheel(e) {
    // THE rule, the wheel's half of it: the pointer is over an interacted item → the wheel
    // is the content's (a PDF page, an html page, a scrollable label scrolls; the board does
    // not zoom). Return BEFORE preventDefault so the event continues to the content. No
    // variant check — sticky and Alt-hover behave the same. (For an iframe item the event
    // is inside the frame and never reaches this listener at all; the gate matters for
    // non-frame content, and for the board not zooming over a frame item's toolbar.)
    const over = this.itemUnderPointer();
    if (over && this.isInteract(over)) return;
    e.preventDefault();
    if (e.shiftKey && !e.ctrlKey) {
      // Shift+wheel: horizontal scroll
      this.finishZoom();
      this.camera.pan(e.deltaY * (e.deltaMode ? 40 : 1), 0);
    } else if (e.ctrlKey) {
      // Trackpad pinch arrives as ctrl+wheel; zoom around the cursor.
      this.finishZoom();
      this.camera.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01));
    } else if (Math.abs(e.deltaX) > 0 && e.deltaMode === 0 && !e.shiftKey) {
      // Two-finger pan: use both axes, don't zoom
      this.finishZoom();
      this.camera.pan(-e.deltaX, -e.deltaY);
    } else {
      // Plain wheel: a notch is one large step (CONFIG.zoomStep), so it is eased over CONFIG.zoomDuration
      // around the cursor (core/zoom-glide.js) rather than landing at once. startZoom owns
      // the apply and publish for this event.
      this.startZoom(e.clientX, e.clientY, e.deltaMode ? e.deltaY * 40 : e.deltaY);
      return;
    }
    this.applyCamera();
    this.persistCamera();
  }

  // ---------- wheel zoom glide ----------
  // A plain-wheel notch lands here. A notch mid-glide EXTENDS the glide toward the new
  // target instead of restarting it (see extendGlide), so fast spinning stays continuous.
  // When no glide comes out — duration 0, or a factor the clamp turned into no motion —
  // the notch is applied at once, exactly as the instant path did.
  startZoom(sx, sy, dy) {
    // One notch (100 units of deltaY) is CONFIG.zoomStep, so a partial notch is the same
    // proportion of it: step^(notches), i.e. exp(notches × ln step) — a constant ratio per
    // notch at every zoom level, so the perceived step is even across the whole range.
    const factor = CONFIG.zoomStep ** (-dy / 100);
    const duration = CONFIG.zoomDuration;
    const now = performance.now();
    let next = null;
    if (this.zoom && !glideDone(this.zoom, now)) {
      next = extendGlide(this.zoom, this.camera.serialize(), sx, sy, factor, now, duration);
    } else {
      // A glide whose clock ran out but whose last frame is still pending: land it first.
      if (this.zoom) this.finishZoom();
      next = createGlide(this.camera, sx, sy, factor, now, duration);
    }
    if (!next) {
      this.camera.zoomAt(sx, sy, factor);
      this.applyCamera();
      this.persistCamera();
      return;
    }
    this.zoom = next;
    if (!this.zoomRaf) this.zoomRaf = requestAnimationFrame((t) => this.zoomFrame(t));
  }

  // One frame of the glide: sample the camera, apply it, and publish it on the same path a
  // pan move takes, so the draw layer and the grid follow frame by frame. Stops for good
  // on the frame that reaches the target.
  zoomFrame(now) {
    this.zoomRaf = 0;
    if (!this.zoom) return;   // dropped between schedule and frame (a tab switch)
    const s = sampleGlide(this.zoom, now);
    this.camera.x = s.x; this.camera.y = s.y; this.camera.scale = s.scale;
    this.applyCamera();
    this.persistCamera();
    if (glideDone(this.zoom, now)) this.zoom = null;
    else this.zoomRaf = requestAnimationFrame((t) => this.zoomFrame(t));
  }

  // Land a running glide at its target: the one door every other camera change goes
  // through before it applies itself.
  finishZoom() {
    if (!this.zoom) return;
    const t = this.zoom.target;
    this.dropZoom();
    this.camera.x = t.x; this.camera.y = t.y; this.camera.scale = t.scale;
    this.applyCamera();
    this.persistCamera();
  }

  // Stop the glide without touching the camera. Only a tab switch wants this: the camera
  // is replaced on the very next line, so there is nothing to land.
  dropZoom() {
    if (this.zoomRaf) { cancelAnimationFrame(this.zoomRaf); this.zoomRaf = 0; }
    this.zoom = null;
  }

  // `0`: put the centre of everything on the tab — items and strokes alike — at the centre
  // of the viewport, keeping the zoom. An empty tab has nothing to centre on, so nothing
  // happens: no jump to the origin, and a glide that happens to be running is left alone
  // too, which is why the check comes before finishZoom. Like every other camera change, a
  // running glide is landed at its target first so two things never move the camera at
  // once. Not on the undo stack: no camera move is.
  recenter() {
    const b = contentBounds(this.store.tab.items, this.store.tab.strokes);
    if (!b) return;
    this.finishZoom();
    this.camera.centerOn((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, window.innerWidth, window.innerHeight);
    this.applyCamera();
    this.persistCamera();
  }

  applyCamera() {
    // Every layer's items mount takes the SAME camera, written in the same breath, so the
    // layers move and scale exactly together — a pan or a zoom is one transform applied to
    // each, never several that can drift.
    const transform = `translate(${this.camera.x}px, ${this.camera.y}px) scale(${this.camera.scale})`;
    for (const layer of this.layers()) {
      layer.style.transform = transform;
      layer.style.transformOrigin = '0 0';
    }
    // The grid is a viewport canvas (see grid.js): it follows the camera with its phase
    // snapped to whole pixels, redraws once per frame at most, and skips work when nothing
    // that changes the picture has changed.
    this.grid.setCamera(this.camera);
    // Handles are sized in board units from the camera scale, so a zoom changes them. Only
    // a scale change matters (a pan moves the whole layer, handles with it), and a glide
    // fires this per frame, so the rebuild is coalesced to one per animation frame.
    const scaleChanged = this._lastScale !== this.camera.scale;
    this._lastScale = this.camera.scale;
    const toolbar = this.floating.querySelector(Board.TOOLBARS);
    // A pan moves the label on screen, so the toolbar must follow even at a fixed scale; a
    // zoom changes the handle sizes too. Either way, coalesce to one update per frame.
    if (scaleChanged || toolbar) {
      if (!this._handlesRaf) this._handlesRaf = requestAnimationFrame(() => { this._handlesRaf = 0; this.renderSelection(); });
    }
    // The camera moved under a pointer that may not have moved, so the item now under it
    // can be a different one: keep the Alt outline on the right item. A no-op unless the
    // modifier is held (resolveHoverInteract early-returns on an unchanged null).
    this.resolveHoverInteract();
  }

  persistCamera() {
    Object.assign(this.store.tab.camera, this.camera.serialize());
    this.store.dirty = true;
    this.store.emit('camera');
  }

  // ---------- item operations ----------
  // Show page p of the given item, for a type whose view pages (a PDF). Records one
  // history entry and toasts. Clamped by the view; no-op when already on that page.
  goToPage(item, p) {
    const view = this.views.get(item.id);
    if (!view?.setPage || !view.numPages) return;
    const after = Math.min(view.numPages, Math.max(1, Math.floor(Number(p) || 1)));
    const before = item.page ?? 1;
    if (after === before) return;
    view.setPage(after);
    this.store.history.push({
      label: 'page',
      undo: () => { item.page = before; this.views.get(item.id)?.setPage(before); },
      redo: () => { item.page = after; this.views.get(item.id)?.setPage(after); },
    });
    this.host.emit('change');
    this.host.toast(`${item.src.split('/').pop()} — page ${after} / ${view.numPages}`);
  }

  // Add one item to the tab. Every creation route ends here — the T key, a drop, a paste, the
  // picker — so it is the one place the rule "whatever is created is created on the layer
  // showing" is applied. (addBlank tags its record before normalising; this covers every
  // other caller, which hands a plain record.)
  add(item) {
    const r = ops.add(this.store, onLayer(this.showing(), item));
    this.setSelection(new Set([r.id]));
    this.host.emit('change');
    return r;
  }
  // Delete removes the selected connection if one is selected, else the selected items. One
  // key binding (the board's) serves both: a selected line never becomes unreachable to
  // Delete. The connections slice asks the store and returns whether it took the key.
  deleteSelected() {
    if (this.host.cell('connections')?.deleteSelected()) return;
    ops.remove(this.store, this.selected);
    this.clearInteract();
    this.clearSelection();
    this.host.emit('change');
  }
  // A sidecar landed for the video at `src`: tell every mounted view showing that file.
  subsLanded(src) {
    for (const [id, v] of this.views) {
      if (this.itemById(id)?.src === src) v.reloadSubs?.();
    }
  }
  duplicateSelected() { const copies = ops.duplicate(this.store, this.selected); this.setSelection(new Set(copies.map((c) => c.id))); this.host.emit('change'); }
  nudge(dx, dy) { ops.nudge(this.store, this.selected, dx, dy); this.host.emit('change'); }
  reorder(dir) { if (ops.reorder(this.store, this.selected, dir)) this.host.emit('change'); }
}

// Two id sets holding the same ids, so a marquee that has not changed its result does not
// re-render the board on every pointer move.
function sameIds(a, b) {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function samePalette(a, b) { return !!a && !!b && a.light === b.light && a.dark === b.dark; }
