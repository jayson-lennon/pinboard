// The board slice: camera (pan/zoom), item layer, selection, handles, and the interaction
// shield. It is type-blind — it mounts every item through the registry and names no type.
//
// DOM per item (all inside #item-layer, which carries the camera CSS transform):
//   .item (wrapper: position + rotation via CSS transform; width/height = item.w/h)
//     .item-content  (the view's element: img / video / iframe / pdf)
//     .item-shield   (transparent; intercepts pointer events so the board can pan/drag)
//     .item-handles  (only on the selected item)
//     .item-filename (outside the box, above its top-left corner: the file's name and a
//                    pushpin; shown while the item is interacted, or always once pinned)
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
import { mountView as mountItem, isFileSrc, types as registeredTypes, byName } from '../items/index.js';
import * as ops from './items.js';
import { snapshot, resize as resizeGeometry, resizeMode, resizeWidth, topLeftCorner, anchorTopLeft, rotation, modifierHeld, contentBounds, resetSize, itemAt } from './geometry.js';
import { handlesFor, isRotate } from './handles.js';
import { controlBarState } from './chip.js';

const CORNERS = ['nw', 'ne', 'sw', 'se'];

export class Board {
  constructor(host) {
    this.host = host;
    this.store = host.store();
    this.layer = document.getElementById('item-layer');
    this.dom = document.getElementById('board');
    this.floating = document.getElementById('floating');   // top-level: the note toolbar lives here, above strokes
    this.camera = new Camera(this.store.tab.camera);
    this.views = new Map();     // item.id -> view
    this.selected = new Set();  // item ids
    // Interact, as ONE value per item: NONE (absent), INTERACT (Alt held over it) or
    // INTERACT_STICKY (double-clicked). The only state; every surface reads it through
    // isInteract(item). Written in exactly one place, setInteract(). At most one item is
    // sticky; a sticky item and an Alt-hovered item can both be interacted at once.
    this.interact = new Map();  // item.id -> Interact variant
    this.modifierHeld = false;  // the interact modifier is down: every item shows its command bar
    this.pointerBoard = null;   // last pointer position in BOARD space, so Alt-down can hit-test without a move
    this.spotlight = false;     // screen state, like INTERACT: never written to the store
    this.tool = 'select';
    this.modifier = CONFIG.interactModifier;
    // The grid canvas sits behind the item layer and is redrawn from the camera.
    this.grid = new GridLayer(this.dom, () => getComputedStyle(this.dom).getPropertyValue('--bg-grid').trim());
    this.grid.setAngle(CONFIG.gridAngle);
    this._onResize = () => this.grid.resize();
    this.pendingEdit = null;   // item id to put straight into editing once its view has mounted
    window.addEventListener('resize', this._onResize);

    this.pointer = { down: false, mode: null, start: null, item: null, handle: null, moved: false };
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
  }

  // ---------- lifecycle ----------
  onStore(kind) {
    if (kind === 'tab') {
      // A zoom glide belongs to the tab being left; the camera is replaced on the next
      // line, so there is nothing to land. Drop it before anything can fire at the new tab.
      this.dropZoom();
      this.camera = new Camera(this.store.tab.camera);
      this.setSpotlight(false);
      this.selected.clear(); this.interact.clear();
      this.modifierHeld = false; this.pointerBoard = null; this.layer.classList.remove('modifier-held');
      this.teardown(); this.render(); this.applyCamera();
      this.host.setMode('BOARD');
      return;
    }
    if (kind === 'change') this.render();
    // A pan or zoom moves the item's right edge on screen, so the capture bar — anchored
    // there, and kept inside the viewport — follows the camera without a full render.
    if (kind === 'camera') this.positionControlBars();
  }

  // Keep every capture bar on screen. The bar hangs from the item's top-right corner, which
  // is off screen whenever the item runs past the viewport's right edge (a wide page, a
  // zoomed-in board, a pan): the bar was drawn there, invisible, while the chip at the
  // top-left — the corner items are placed by — stayed in view. So the bar's right edge is
  // clamped to the viewport's, expressed as the wrapper-local `right` it needs. Board
  // units throughout: the wrapper is scaled by the camera.
  positionControlBars() {
    for (const item of this.store.tab.items) {
      const w = this.layer.querySelector(`:scope > .item[data-id="${item.id}"]`);
      if (w) this.positionControlBar(w, item);
    }
  }

  teardown() {
    for (const v of this.views.values()) v.destroy?.();
    this.views.clear();
    this.layer.innerHTML = '';
    // The note toolbar lives outside the item layer; a view's destroy removes its own, but a
    // toolbar whose view is gone must not survive the tab switch.
    this.floating.innerHTML = '';
  }

  setTool(tool) {
    this.tool = tool;
    this.dom.dataset.tool = tool;
    if (tool !== 'select') this.clearSelection();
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
        const w = this.layer.querySelector(`[data-id="${id}"]`);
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
      if (!live.has(id)) { v.destroy?.(); this.views.delete(id); this.layer.querySelector(`[data-id="${id}"]`)?.remove(); }
    }
    // Belt and braces for the tab-switch ghost: drop any wrapper whose id is not in
    // the current tab, even if no view is registered for it (async mounts).
    for (const w of this.layer.querySelectorAll(':scope > .item')) {
      if (!live.has(w.dataset.id)) w.remove();
    }
    items.forEach((item, idx) => {
      let w = this.layer.querySelector(`:scope > .item[data-id="${item.id}"]`);
      if (!w) { w = this.makeWrapper(item); this.layer.appendChild(w); this.mountView(item, w); }
      else if (!w.classList.contains(`item-${item.type}`)) this.remountView(item, w);
      else this.reloadViewIfMoved(item);
      this.styleWrapper(w, item, idx);
    });
    this.renderSelection();
  }

  // An item whose FILE changed under its view while its type did not: a re-download wrote
  // the same media/ path with new contents. The view remembers the src it was mounted for;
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
    w.addEventListener('pointerleave', () => this.onItemLeave(item));
    // Keys addressed to an interacted item arrive here: the wrapper is what setInteract
    // focuses, so this element is the event's target. Two host-side handlers, in order:
    //   1. the view's own keys (a player's mark keys) — `view.onKey(e)` returns true when it
    //      took the key, and the event stops there;
    //   2. an Escape the view did not take leaves INTERACT and clears the selection. (A note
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

  // The filename chip: the file's name with a pushpin to its left. Built once per wrapper,
  // with the pushpin's own handlers bound here; styleWrapper keeps the chip's text and
  // pinned state in step with the model. The pushpin must swallow the press itself: with
  // the interact modifier held, onItemPointerDown would otherwise start a drag from it,
  // and a double-click on it would toggle INTERACT.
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
    const name = document.createElement('span');
    name.className = 'item-filename-name';
    box.append(pin, name);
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
        if (c.kind === 'action') this.host.cell(c.verb)?.(item);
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

  async mountView(item, w) {
    const content = w.querySelector('.item-content');
    const view = await mountItem(item, {
      devicePixelRatio: window.devicePixelRatio,
      board: this,
      // A view whose content has its own height (a note's text) reports it here; the board
      // applies it to the model with NO emit — a normalisation, like the mount-time `fit`.
      onFit: (it, fit) => this.applyFit(it, fit),
      // Leave INTERACT for one item while keeping it selected (a note's Escape key).
      exitInteract: (it) => this.exitInteract(it),
      // A view that changes its own item's fields from a gesture (an audio item's range
      // drag) records ONE history entry and emits ONE change through these, rather than
      // reaching into the store or the host — the board is the only edge to either.
      pushHistory: (entry) => this.store.history.push(entry),
      emitChange: () => this.host.emit('change'),
      onTheme: (cb) => this.host.onTheme(cb),
      // A view's own keys (a player's mark keys) report through the same toast the board's do.
      toast: (msg) => this.host.toast(msg),
    });
    if (!w.isConnected) { view.destroy?.(); return; }
    content.innerHTML = '';
    content.appendChild(view.el);
    // What this view shows: the path, and the item's reload count at mount. Either moving
    // on means the view is stale (reloadViewIfMoved).
    view.src = item.src;
    view.reloads = item.reloads || 0;
    this.views.set(item.id, view);
    // A view whose content has its own height (a note's text) may report that the stored
    // box disagrees with it. Apply it straight to the model and re-style this one wrapper
    // — with NO emit. It is a normalisation, not a user change:
    // it makes no history entry and does not mark the board dirty (every emit does both),
    // so the next real change is what persists it. The width guard drops a correction that
    // raced a resize while the view was still mounting: a stale fit is simply discarded.
    // A just-created item was centred on its nominal size; if its content's real height differs
    // (an empty note is shorter than its default box), re-centre it on the real one so it lands
    // where the user expects — before the pending edit opens.
    if (this.pendingEdit === item.id) { this._centreOn = item.h; this.applyFit(item, view.fit); if (item.h !== this._centreOn) item.y += (this._centreOn - item.h) / 2; this._centreOn = null; }
    else this.applyFit(item, view.fit);
    // The view may finish mounting AFTER a double-click set INTERACT (video/pdf/iframe
    // mounts are async), so re-apply the interact state now that the view exists.
    this.updateInteractClass(item);
    // A just-created item (a note from `T`) goes straight into editing, now that its view exists.
    if (this.pendingEdit === item.id) {
      this.pendingEdit = null;
      this.enterEdit(item, { selectAll: true });
    }
  }

  wrapperFor(it) { return this.layer.querySelector(`:scope > .item[data-id="${it.id}"]`); }

  // Apply a view-reported box correction ({ w, h }) to the model and the wrapper, with no
  // emit. The width guard drops a report that raced a resize (a stale fit is discarded).
  applyFit(item, fit) {
    if (!fit || item.w !== fit.w) return false;
    if (Math.abs((fit.h ?? item.h) - item.h) < 0.5) return false;
    // A view whose width is set independently (a note) keeps its TOP-LEFT CORNER where it is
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
    this.store.history.push({ label: 'format note', undo: () => apply(before), redo: () => apply(after) });
    apply(after);
  }

  // Create a blank item of a type that is made on the board (a note), at the viewport centre,
  // straight into editing. The type supplies its size and defaults; the board supplies the
  // place and the model's normalisation. Works in any tool, exactly like a file drop.
  addBlank(type) {
    const size = type.initialSize(), defaults = type.defaults();
    const record = { type: type.type, src: '', x: 0, y: 0, rotation: 0, ...size, ...defaults };
    // The box a note is created at is a function of its font size (the text re-wraps), so a
    // note's import size carries the font too: a reset puts both back.
    const fontSize = defaults.fontSize;
    record.importSize = { w: size.w, h: size.h, ...(fontSize ? { fontSize } : {}) };
    // A note takes the current stroke colour (one palette for strokes and notes): the draw
    // slice publishes it as the --stroke CSS variable on <html>.
    const stroke = getComputedStyle(document.documentElement).getPropertyValue('--stroke').trim();
    if (stroke && /^#[0-9a-f]{6}$/i.test(stroke)) record.color = stroke.toLowerCase();
    const item = normalizeItem(record);
    if (!item) return null;
    const centre = this.camera.toBoard(window.innerWidth / 2, window.innerHeight / 2);
    item.x = centre.x - item.w / 2; item.y = centre.y - item.h / 2;
    this.pendingEdit = item.id;
    return this.add(item);
  }

  // End interact for `item`, keeping it selected (a note's own Escape calls this). The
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

  // Put `item` into editing: sticky INTERACT (the shield drops, the view's setInteract(true)
  // opens its editor), selected, mode INTERACT.
  enterEdit(item, opts) {
    this.selected = new Set([item.id]);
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
  }

  // The file's name, without its folder: the chip shows `lib.rs`, never `media/lib.rs`.
  // Only an item made from a file has a chip: a link's src is its URL, and its last path
  // segment would read like a file name.
  styleFilenameChip(w, item) {
    const chip = w.querySelector('.item-filename');
    if (!chip) return;
    const name = isFileSrc(item.src) ? item.src.split('/').pop() : '';
    const label = chip.querySelector('.item-filename-name');
    const pin = chip.querySelector('.item-pin');
    // The tooltip goes on the visible box, so it appears when the pointer is on what the
    // user sees as the chip, not in the transparent reach beneath it.
    const box = chip.querySelector('.item-filename-box');
    if (label.textContent !== name) {
      label.textContent = name;
      box.title = name;
    }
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
  static TOOLBARS = '.note-toolbar, .audio-toolbar';

  renderSelection() {
    this.layer.querySelectorAll('.item-handles').forEach((n) => n.remove());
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
    if (this.selected.size !== 1) return;
    const item = this.itemById([...this.selected][0]);
    if (!item) return;
    const w = this.layer.querySelector(`:scope > .item[data-id="${item.id}"]`);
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
      if (it && this.views.get(it.id)?.toolbar) out.push(it);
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

  // Put the toolbar 6px above the item's rotated top edge, left-aligned with the top-left
  // corner of that edge, clamped inside the viewport. The toolbar is upright whatever the
  // item's rotation. When there is no room above — the note sits under the app's own toolbar,
  // which spans the top of the window and sits above the board — flip it below the note. The
  // threshold is the chrome's real bottom edge, not a hard-coded number.
  placeToolbar(item, el) {
    const cam = this.camera;
    // The item's four corners in screen space; the top edge is the lowest y.
    const a = (item.rotation || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const cx = item.x + item.w / 2, cy = item.y + item.h / 2;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([ux, uy]) => cam.toScreen(cx + (ux * item.w / 2) * c - (uy * item.h / 2) * s, cy + (ux * item.w / 2) * s + (uy * item.h / 2) * c));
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
  // note's font with it), a rotation zone sets the rotation to 0. Each is ONE history entry,
  // like a drag would have been, and a no-op when there is nothing to reset.
  onHandleDblClick(item, hd) {
    const view = this.views.get(item.id);
    const commit = (label, before, after) => {
      const it = item;
      // The emit persists the change and re-renders through the store listener; the view's
      // resize re-measures a note's text at the restored font.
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
    // A note's real height is its text's: let the view re-measure at the restored font and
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
  // Every interacted item, sticky or Alt-hovered, in map order.
  interactedIds() { return [...this.interact].filter(([, s]) => isInteracted(s)).map(([id]) => id); }
  anyInteracted() { return this.interactedIds().length > 0; }

  updateInteractClass(item) {
    const w = this.layer.querySelector(`:scope > .item[data-id="${item.id}"]`);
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
    this.layer.classList.toggle('modifier-held', held);
    this.resolveHoverInteract();
  }

  // The Alt rule, as one loop over the transition table: the item under the pointer while
  // the modifier is held gets 'alt-over'; every OTHER item that is in plain INTERACT (a
  // non-sticky hover) gets 'alt-up' — which is also what Alt-release and pointer-leave do
  // to it. A sticky item is never touched here: next(STICKY, 'alt-up') is STICKY. So this
  // one function covers Alt-down with a still pointer (the hit-test, not a pointerenter),
  // the pointer moving from one item to another, the pointer leaving for empty board, and
  // Alt released. Each change goes through setInteract, which is the change signal.
  resolveHoverInteract() {
    const want = this.modifierHeld && this.pointerBoard ? itemAt(this.store.tab.items, this.pointerBoard) : null;
    for (const id of this.interactedIds()) {
      if (want && id === want.id) continue;
      const it = this.itemById(id);
      if (it) this.setInteract(it, next(this.interact.get(id), 'alt-up'));
    }
    if (want) this.setInteract(want, next(this.interact.get(want.id), 'alt-over'));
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
    if (document.hasFocus()) return;
    this.pointerBoard = null;
    this.setModifierHeld(false);
    this.resolveHoverInteract();
  }

  // The pointer's board position, recorded from every pointer event the board already
  // receives. Registered before the drag listeners in bind(), because onPointerMove returns
  // early when nothing is being dragged and this must run always.
  onPointerTrack(e) {
    this.pointerBoard = this.camera.toBoard(e.clientX, e.clientY);
    this.resolveHoverInteract();
  }

  onItemEnter(e, item) {
    this.pointerBoard = this.camera.toBoard(e.clientX, e.clientY);
    this.setModifierHeld(this.held(e));
    // The browser already hit-tested this enter, and the chip's hover reach is part of this
    // wrapper, so the event is authoritative about WHICH item — the box hit-test below the
    // chip would miss it. (Holding Alt and moving up into the chip must keep the pushpin
    // clickable; see text.spec.) Land on THIS item, not whatever the box hit-test says.
    if (this.modifierHeld) this.setInteract(item, next(this.interact.get(item.id), 'alt-over'));
  }
  onItemLeave(item) {
    // The pointer left this item. Under Alt, a plain INTERACT hover ends with it; a sticky
    // item stays sticky (next(STICKY, 'pointer-leave') is STICKY). The next item's own
    // enter, or resolveHoverInteract on Alt-up, lands the next hover.
    if (this.isInteract(item) && this.modifierHeld) this.setInteract(item, next(this.interact.get(item.id), 'pointer-leave'));
  }
  onItemDblClick(e, item) {
    e.preventDefault();
    if (this.tool !== 'select') return;
    // One gesture, one table lookup: double-click makes it sticky, or drops it if it
    // already was. setInteract fires the change signal (views, class, bars, mode).
    const was = this.isInteract(item);
    this.setInteract(item, next(this.interact.get(item.id), 'dblclick'));
    this.selected = new Set([item.id]);
    this.render();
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
  selectedItem() { return this.selected.size === 1 ? this.itemById([...this.selected][0]) : null; }
  view(id) { return this.views.get(id); }
  clearSelection() { if (this.selected.size) { this.setSpotlight(false); this.selected.clear(); this.render(); } }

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
    this.layer.classList.toggle('spotlight', on);
    this.host.setSpotlight(on);
  }
  toggleSpotlight() { this.setSpotlight(!this.spotlight); }

  // ---------- pointer: items ----------
  onItemPointerDown(e, item) {
    if (this.tool !== 'select' || e.button !== 0) return;   // middle/right → board pan
    // An interacted item (sticky, or Alt over it) gets real events on its content — the
    // shield is still above the content, so route by toggling CSS pointer-events (see
    // styles: .item.interact .item-shield { pointer-events: none }). Here: this item is
    // interacted and the modifier is not held → the content owns the press. The predicate
    // is isInteract(), never a variant: both interacted states behave the same.
    if (this.isInteract(item) && !this.held(e)) return;
    // Modifier held: the press belongs to the item's content. Resolve the hover first so
    // the item under the pointer is interacted (shield down) even if no pointermove has
    // landed since Alt went down. A sticky item elsewhere is untouched by this — the two
    // can be interacted at once, by the enum's rule.
    if (this.held(e)) {
      this.setModifierHeld(true);
      this.pointerBoard = this.camera.toBoard(e.clientX, e.clientY);
      this.resolveHoverInteract();
      return;
    }
    e.stopPropagation();
    const id = item.id;
    // A plain click selects for moving; it is not an interact gesture, so whatever is
    // interacted stays interacted (a sticky item elsewhere keeps its stickiness — only
    // double-click, Escape, Alt-up or clicking away changes interact).
    if (!this.selected.has(id)) { this.selected = new Set([id]); this.render(); }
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
    // content (a note's textarea, a player) moves focus to that content. Only the sticky
    // variant takes focus: an Alt-hover over a second item must not pull the keyboard out
    // of the item the user double-clicked.
    const view = this.views.get(item.id);
    const w = this.wrapperFor(item);
    if (isSticky(variant)) {
      this.rehomeModifierListeners(null);
      if (view?.focus) view.focus();
      else if (w && !w.contains(document.activeElement)) w.focus({ preventScroll: true });
      this.rehomeModifierListeners(view?.keyDocument?.() ?? null);
    } else if (!this.isInteract(item)) {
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
    this.pointer = {
      down: true, handle, item, moved: false,
      // The pointer-down snapshot carries the view's own grip fields (a note's fontSize) so a
      // drag is always recomputed from the same start, and so applyGrip can read them.
      start: { ...b, item: snapshot(item, this.views.get(item.id)?.fields) },
      pointerId: e.pointerId,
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
    if (!p.handle) { it.x = p.start.item.x + dx; it.y = p.start.item.y + dy; }
    else if (isRotate(p.handle)) {
      it.rotation = rotation(p.start.item, p.start, b, e.shiftKey);
    } else if (view?.applyGrip) {
      // A view with its own grip behaviour (a note: corner = font scale, edge = width) applies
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
    this.styleWrapper(this.wrapperFor(it), it, this.store.tab.items.indexOf(it));
    this.renderSelection();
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
    // The pan already published on its last move (see bind), so release only clears the pan.
    if (this.panPointer != null) { this.panPointer = null; if (!this.pointer.down) return; }
    if (!this.pointer.down) return;
    const p = this.pointer;
    this.pointer.down = false;
    this.dom.classList.remove('dragging');
    if (p.moved) {
      const after = snapshot(p.item, this.views.get(p.item.id)?.fields);
      const before = p.before;
      const item = p.item;
      this.store.history.push({
        label: p.handle ? 'resize/rotate' : 'move',
        undo: () => Object.assign(item, before),
        redo: () => Object.assign(item, after),
      });
      this.host.emit('change');
      this.views.get(item.id)?.resize?.();
    }
  }

  // ---------- pointer: board (pan / middle-drag / empty click) ----------
  bind() {
    // Pointer tracking first: it must see every event, while the drag listener below
    // returns early when nothing is being dragged.
    this.dom.addEventListener('pointermove', (e) => this.onPointerTrack(e));
    this.dom.addEventListener('pointerdown', (e) => this.onPointerTrack(e));
    this.dom.addEventListener('pointerleave', () => { this.pointerBoard = null; this.resolveHoverInteract(); });
    this.dom.addEventListener('pointerdown', (e) => this.onBoardDown(e));
    this.dom.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.dom.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.dom.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.dom.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.dom.addEventListener('pointermove', (e) => {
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
    if (this.tool !== 'select') return;
    // A press inside an interacted item belongs to the item's content, not the board —
    // whether it is interacted persistently (double-click) or because the modifier is
    // held over it (Alt). The wrapper's own pointerdown returns early for interacted
    // items WITHOUT stopping propagation, so the event still reaches here; exit
    // INTERACT / start a pan only when the press is genuinely on empty board.
    if (e.target.closest?.('.item.interact')) return;
    // Empty board click: clear selection, spotlight, and every interact — sticky included.
    this.clearInteract();
    this.setSpotlight(false);
    this.selected.clear();
    this.render();
    this.host.setMode('BOARD');
    this.panPointer = e.pointerId; this.panLast = { x: e.clientX, y: e.clientY };
    this.dom.setPointerCapture(e.pointerId);
  }

  // Every wheel path but the last is instant, so each one lands any running zoom glide at
  // its target first: two things must never move the camera at once.
  onWheel(e) {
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
      // Plain wheel: a notch is one large step, so it is eased over CONFIG.zoomDuration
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
    const factor = Math.exp(-dy * 0.0015);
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
    this.layer.style.transform = `translate(${this.camera.x}px, ${this.camera.y}px) scale(${this.camera.scale})`;
    this.layer.style.transformOrigin = '0 0';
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
    // A pan moves the note on screen, so the toolbar must follow even at a fixed scale; a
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

  add(item) { const r = ops.add(this.store, item); this.selected = new Set([r.id]); this.host.emit('change'); return r; }
  deleteSelected() { ops.remove(this.store, this.selected); this.selected.clear(); this.setSpotlight(false); this.clearInteract(); this.host.emit('change'); }
  duplicateSelected() { const copies = ops.duplicate(this.store, this.selected); this.selected = new Set(copies.map((c) => c.id)); this.host.emit('change'); }
  nudge(dx, dy) { ops.nudge(this.store, this.selected, dx, dy); this.host.emit('change'); }
  reorder(dir) { ops.reorder(this.store, [...this.selected][0], dir); this.host.emit('change'); }
}

function samePalette(a, b) { return !!a && !!b && a.light === b.light && a.dark === b.dark; }
