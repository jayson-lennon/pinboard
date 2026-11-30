// Board: camera (pan/zoom), item layer, selection, handles, interaction shield.
//
// DOM per item (all inside #item-layer, which carries the camera CSS transform):
//   .item (wrapper: position + rotation via CSS transform; width/height = item.w/h)
//     .item-content  (the view's element: img / video / iframe / pdf)
//     .item-shield   (transparent; intercepts pointer events so the board can pan/drag)
//     .item-handles  (only on the selected item)
//
// Coordinate rule: the wrapper's transform is `translate(x,y) rotate(deg)` in board px;
// the layer's transform is the camera. Pointer → board coords via camera.toBoard().
import { Camera } from './core/camera.js';
import { uid } from './core/state.js';
import { CONFIG } from './core/keys.js';
import * as imageView from './items/image.js';
import * as videoView from './items/video.js';
import * as htmlView from './items/html.js';
import * as pdfView from './items/pdf.js';
import * as textView from './items/text.js';
import * as markdownView from './items/markdown.js';
import { GridLayer } from './core/grid.js';
import { placeholder } from './items/common.js';

const VIEWS = { image: imageView, video: videoView, html: htmlView, pdf: pdfView, text: textView, markdown: markdownView };

export class Board {
  constructor(store, shell, cb = {}) {
    this.store = store;
    this.shell = shell;
    this.cb = cb;
    this.layer = document.getElementById('item-layer');
    this.host = document.getElementById('board');
    this.camera = new Camera(store.tab.camera);
    this.views = new Map();     // item.id -> view
    this.selected = new Set();  // item ids
    this.interacted = null;     // item id with persistent interact (double-click)
    this.hoverInteract = null;  // item id while modifier held over it
    this.tool = 'select';
    this.modifier = CONFIG.interactModifier;
    // The grid canvas sits behind the item layer and is redrawn from the camera.
    this.grid = new GridLayer(this.host, () => getComputedStyle(this.host).getPropertyValue('--bg-grid').trim());
    this.grid.setAngle(CONFIG.gridAngle);
    this._onResize = () => this.grid.resize();
    window.addEventListener('resize', this._onResize);

    this.pointer = { down: false, mode: null, start: null, item: null, handle: null, moved: false };
    // Which half of the palette pair a new doc frame should show first, and the pair itself.
    // main.js calls setTheme() before the first item mounts, so these are replaced at boot;
    // the defaults only exist so a frame can never be built without a pair.
    this.themeMode = 'dark';
    this.palette = { light: 'one-light', dark: 'sonokai' };
    this.bind();
    store.on((kind, extra) => this.onStore(kind, extra));
    this.render();
  }

  // ---------- lifecycle ----------
  onStore(kind, extra) {
    if (kind === 'tab') { this.camera = new Camera(this.store.tab.camera); this.selected.clear(); this.interacted = null; this.hoverInteract = null; this.teardown(); this.render(); this.applyCamera(); return; }
    if (kind === 'change') { this.render(); }
    if (extra?.label === 'select tab') this.shell.setMode('BOARD');
  }

  teardown() {
    for (const v of this.views.values()) v.destroy?.();
    this.views.clear();
    this.layer.innerHTML = '';
  }

  setTool(tool) {
    this.tool = tool;
    this.host.dataset.tool = tool;
    if (tool !== 'select') this.clearSelection();
  }

  // The active theme changed. Doc frames (text / markdown) carry their own stylesheet built
  // for a PAIR of TextMate palettes — the one the installed light theme names and the one the
  // dark theme names (`palette`, from main.js, sourced from the theme files' tm= headers).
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
    for (const v of this.views.values()) v.setMode?.(m, themeId);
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
      this.styleWrapper(w, item, idx);
    });
    this.renderSelection();
  }

  makeWrapper(item) {
    const w = document.createElement('div');
    w.className = `item item-${item.type}`;
    w.dataset.id = item.id;
    const content = document.createElement('div');
    content.className = 'item-content';
    const shield = document.createElement('div');
    shield.className = 'item-shield';
    w.append(content, shield);
    w.addEventListener('pointerdown', (e) => this.onItemPointerDown(e, item));
    w.addEventListener('dblclick', (e) => this.onItemDblClick(e, item));
    w.addEventListener('pointerenter', (e) => this.onItemEnter(e, item));
    w.addEventListener('pointerleave', () => this.onItemLeave(item));
    w.addEventListener('contextmenu', (e) => e.preventDefault());
    return w;
  }

  async mountView(item, w) {
    const content = w.querySelector('.item-content');
    const mod = VIEWS[item.type];
    if (!mod) { content.appendChild(placeholder(item, 'Unknown type')); return; }
    const view = await mod.mount(item, { devicePixelRatio: window.devicePixelRatio, board: this });
    if (!w.isConnected) { view.destroy?.(); return; }
    content.innerHTML = '';
    content.appendChild(view.el);
    this.views.set(item.id, view);
    // The view may finish mounting AFTER a double-click set INTERACT (video/pdf/iframe
    // mounts are async), so re-apply the interact state now that the view exists.
    this.updateInteractClass(item);
  }

  styleWrapper(w, item, idx) {
    w.style.transform = `translate(${item.x}px, ${item.y}px) rotate(${item.rotation}deg)`;
    w.style.width = `${item.w}px`;
    w.style.height = `${item.h}px`;
    w.style.zIndex = String(idx + 1);
    w.classList.toggle('selected', this.selected.has(item.id));
    w.classList.toggle('interact', this.isInteract(item));
  }

  renderSelection() {
    this.layer.querySelectorAll('.item-handles').forEach((n) => n.remove());
    if (this.selected.size !== 1) return;
    const item = this.itemById([...this.selected][0]);
    if (!item) return;
    const w = this.layer.querySelector(`:scope > .item[data-id="${item.id}"]`);
    const h = document.createElement('div');
    h.className = 'item-handles';
    for (const name of ['nw', 'ne', 'sw', 'se']) {
      const g = document.createElement('div');
      g.className = `handle grip-${name}`;
      g.dataset.handle = name;
      g.addEventListener('pointerdown', (e) => this.onHandleDown(e, item, name));
      h.appendChild(g);
    }
    const rot = document.createElement('div');
    rot.className = 'handle grip-rotate';
    rot.dataset.handle = 'rotate';
    rot.addEventListener('pointerdown', (e) => this.onHandleDown(e, item, 'rotate'));
    h.appendChild(rot);
    w.appendChild(h);
  }

  // ---------- shield / interact ----------
  modifierHeld(e) {
    const m = this.modifier;
    return (m === 'alt' && e.altKey) || (m === 'ctrl' && e.ctrlKey) || (m === 'shift' && e.shiftKey) || (m === 'meta' && e.metaKey);
  }

  isInteract(item) {
    return this.interacted === item.id || this.hoverInteract === item.id;
  }

  updateInteractClass(item) {
    const w = this.layer.querySelector(`:scope > .item[data-id="${item.id}"]`);
    if (!w) return;
    const on = this.isInteract(item);
    w.classList.toggle('interact', on);
    this.views.get(item.id)?.setInteract?.(on);
    // Alt-hold (hoverInteract) must unlock the SAME ancestor chain as persistent
    // INTERACT: Blink will not let a span re-enable selection under a
    // user-select:none body, and the chain is keyed on html[data-interact]. Without
    // this the text layer was built on Alt but nothing could be selected.
    const any = !!this.interacted || !!this.hoverInteract;
    document.documentElement.dataset.interact = any ? '1' : '0';
  }

  onItemEnter(e, item) {
    if (this.modifierHeld(e)) { this.hoverInteract = item.id; this.updateInteractClass(item); }
  }
  onItemLeave(item) {
    if (this.hoverInteract === item.id) { this.hoverInteract = null; this.updateInteractClass(item); }
  }
  onItemDblClick(e, item) {
    e.preventDefault();
    if (this.tool !== 'select') return;
    const was = this.isInteract(item);
    this.setInteracted(this.interacted === item.id ? null : item.id);
    this.selected = new Set([item.id]);
    this.render();
    // render() only toggles the CSS class; setInteracted() tells the view (native
    // controls, text layer, shield drop). For async mounts the view may not exist
    // yet, so updateInteractClass is also re-run at the end of mountView.
    if (was !== this.isInteract(item)) this.updateInteractClass(item);
    this.shell.setMode(this.interacted ? 'INTERACT' : 'BOARD');
  }

  // Called by main.js on every keydown/keyup so Alt-hold is tracked even when the
  // pointer has not moved.
  syncModifier(e) {
    const held = this.modifierHeld(e);
    const under = this.layer.querySelector(':hover .item, .item:hover');
    const id = under?.dataset.id;
    const want = held && id ? id : null;
    if (want !== this.hoverInteract) {
      const prev = this.hoverInteract && this.itemById(this.hoverInteract);
      this.hoverInteract = want;
      if (prev) this.updateInteractClass(prev);
      if (want) this.updateInteractClass(this.itemById(want));
    }
  }

  // ---------- selection ----------
  itemById(id) { return this.store.tab.items.find((i) => i.id === id); }
  selectedItem() { return this.selected.size === 1 ? this.itemById([...this.selected][0]) : null; }
  clearSelection() { if (this.selected.size) { this.selected.clear(); this.render(); } }

  // ---------- pointer: items ----------
  onItemPointerDown(e, item) {
    if (this.tool !== 'select' || e.button !== 0) return;   // middle/right → board pan
    // In interact mode (persistent, or modifier held over this item) the content gets
    // real events — but the shield is still above the content, so route by toggling CSS
    // pointer-events (see styles: .item.interact .item-shield { pointer-events: none }).
    // Here: if this item is interacted and the modifier is NOT held, do nothing.
    if (this.interacted === item.id && !this.modifierHeld(e)) return;
    // Alt+click (modifier held) while NOT interacted: drop the shield for this item.
    if (this.modifierHeld(e) && !this.interacted) { this.hoverInteract = item.id; this.updateInteractClass(item); return; }
    e.stopPropagation();
    const id = item.id;
    if (!this.selected.has(id)) { this.selected = new Set([id]); this.setInteracted(null); this.render(); }
    this.beginDrag(e, item, null);
  }

  // Single place that changes persistent interact and tells the old + new views.
  setInteracted(id) {
    if (this.interacted === id) return;
    const prev = this.interacted && this.itemById(this.interacted);
    this.interacted = id;
    // Text selection inside an interacted item needs the whole ancestor chain to be
    // user-select:text (see styles.css); flag it on <html> while any item is interacted.
    document.documentElement.dataset.interact = (id || this.hoverInteract) ? '1' : '0';
    if (prev) this.updateInteractClass(prev);
    const next = id && this.itemById(id);
    if (next) this.updateInteractClass(next);
  }

  onHandleDown(e, item, handle) {
    if (this.tool !== 'select') return;
    e.stopPropagation();
    e.preventDefault();
    this.beginDrag(e, item, handle);
  }

  beginDrag(e, item, handle) {
    const b = this.camera.toBoard(e.clientX, e.clientY);
    this.pointer = {
      down: true, handle, item, moved: false,
      start: { ...b, item: { ...item } },
      pointerId: e.pointerId,
    };
    // Pointer capture would swallow the second click of a double-click, so capture
    // lazily: on first real movement (see onPointerMove).
    this.host.classList.add('dragging');
  }

  onPointerMove(e) {
    if (!this.pointer.down) return;
    const p = this.pointer;
    const b = this.camera.toBoard(e.clientX, e.clientY);
    const dx = b.x - p.start.x, dy = b.y - p.start.y;
    if (!p.moved && Math.hypot(dx, dy) * this.camera.scale < 3) return;
    if (!p.moved) { p.moved = true; p.before = snapshot(p.item); this.host.setPointerCapture?.(p.pointerId); }
    const it = p.item;
    if (!p.handle) { it.x = p.start.item.x + dx; it.y = p.start.item.y + dy; }
    else if (p.handle === 'rotate') {
      const cx = p.start.item.x + p.start.item.w / 2, cy = p.start.item.y + p.start.item.h / 2;
      const a0 = Math.atan2(p.start.y - cy, p.start.x - cx);
      const a1 = Math.atan2(b.y - cy, b.x - cx);
      let rot = p.start.item.rotation + (a1 - a0) * 180 / Math.PI;
      if (e.shiftKey) rot = Math.round(rot / 15) * 15;
      it.rotation = rot;
    } else {
      this.resize(it, p.handle, dx, dy, e.shiftKey);
    }
    this.styleWrapper(this.wrapperFor(it), it, this.store.tab.items.indexOf(it));
    this.renderSelection();
    // Keep the content crisp while a resize is in progress (not only at pointer-up).
    // Throttle to one re-render per frame: PDF/video re-renders are not free.
    if (p.handle && p.handle !== 'rotate') this.resizeRenderFrame(p.item);
  }

  resizeRenderFrame(item) {
    if (this._resizeRaf) return;
    this._resizeRaf = requestAnimationFrame(() => {
      this._resizeRaf = null;
      if (!this.pointer.down) return;
      this.views.get(item.id)?.resize?.();
    });
  }

  // Corner-grip resize is ALWAYS proportional (the user never wants non-uniform
  // scaling, and a non-uniform PDF item letterboxes its canvas, which used to slide
  // the highlights off their words). The aspect is the item's own at pointer-down, or
  // the view's intrinsic aspect (a PDF page's) when it has one. `lockAspect` is kept
  // in the signature for callers/history but has no effect: proportional is the only
  // mode. The dominant drag axis drives the size so a near-vertical drag still grows
  // the item instead of pinning it to a tiny width.
  resize(it, handle, dx, dy, _lockAspect) {
    const s = this.pointer.start.item;
    const view = this.views.get(it.id);
    const aspect = view?.aspect || s.w / s.h;
    const hz = handle.includes('w'), vt = handle.includes('n');
    // Which corner is fixed: the one opposite the grip.
    const w0 = Math.abs(dx) >= Math.abs(dy) ? s.w + (hz ? -dx : dx) : (s.h + (vt ? -dy : dy)) * aspect;
    let w = Math.max(16, w0);
    let h = Math.max(16 / aspect, w / aspect);
    w = h * aspect;
    const x = hz ? s.x + s.w - w : s.x;
    const y = vt ? s.y + s.h - h : s.y;
    it.x = x; it.y = y; it.w = w; it.h = h;
  }

  wrapperFor(it) { return this.layer.querySelector(`:scope > .item[data-id="${it.id}"]`); }

  onPointerUp(e) {
    if (this.panPointer != null) { this.panPointer = null; this.persistCamera(); if (!this.pointer.down) return; }
    if (!this.pointer.down) return;
    const p = this.pointer;
    this.pointer.down = false;
    this.host.classList.remove('dragging');
    if (p.moved) {
      const after = snapshot(p.item);
      const before = p.before;
      this.store.history.push({
        label: p.handle ? 'resize/rotate' : 'move',
        undo: () => Object.assign(p.item, before),
        redo: () => Object.assign(p.item, after),
      });
      this.store.emit('change', { label: 'transform' });
      this.views.get(p.item.id)?.resize?.();
    }
  }

  // ---------- pointer: board (pan / middle-drag / empty click) ----------
  bind() {
    this.host.addEventListener('pointerdown', (e) => this.onBoardDown(e));
    this.host.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.host.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.host.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.host.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.host.addEventListener('pointermove', (e) => {
      if (this.panPointer != null) {
        this.camera.pan(e.clientX - this.panLast.x, e.clientY - this.panLast.y);
        this.panLast = { x: e.clientX, y: e.clientY };
        this.applyCamera();
      }
    });
    this.applyCamera();
  }

  onBoardDown(e) {
    if (e.button === 1) { // middle mouse: pan anywhere, including over items
      e.preventDefault();
      this.panPointer = e.pointerId; this.panLast = { x: e.clientX, y: e.clientY };
      this.host.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    if (this.tool !== 'select') return;
    // A press inside an interacted item belongs to the item's content, not the board —
    // whether it is interacted persistently (double-click) or because the modifier is
    // held over it (Alt). The wrapper's own pointerdown returns early for interacted
    // items WITHOUT stopping propagation, so the event still reaches here; exit
    // INTERACT / start a pan only when the press is genuinely on empty board. (The
    // old `&& !modifierHeld` clause turned every Alt+drag into a board pan, which is
    // why Alt could never select text.)
    if (e.target.closest?.('.item.interact')) return;
    // Empty board click: clear selection and persistent interact.
    this.setInteracted(null);
    this.selected.clear();
    this.render();
    this.shell.setMode('BOARD');
    this.panPointer = e.pointerId; this.panLast = { x: e.clientX, y: e.clientY };
    this.host.setPointerCapture(e.pointerId);
  }

  onWheel(e) {
    e.preventDefault();
    if (e.shiftKey && !e.ctrlKey) {
      // Shift+wheel: horizontal scroll
      this.camera.pan(e.deltaY * (e.deltaMode ? 40 : 1), 0);
    } else if (e.ctrlKey) {
      // Trackpad pinch arrives as ctrl+wheel; zoom around the cursor.
      this.camera.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01));
    } else if (Math.abs(e.deltaX) > 0 && e.deltaMode === 0 && !e.shiftKey) {
      // Two-finger pan: use both axes, don't zoom
      this.camera.pan(-e.deltaX, -e.deltaY);
    } else {
      // ~1.1× per 100px wheel notch; clamps handle the rest.
      const dy = e.deltaMode ? e.deltaY * 40 : e.deltaY;
      this.camera.zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.0015));
    }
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
  }

  persistCamera() {
    Object.assign(this.store.tab.camera, this.camera.serialize());
    this.store.dirty = true;
    this.store.emit('camera');
  }

  // ---------- PDF highlights (called by the pdf view; history lives in main.js) ----------

  // ---------- item operations (called by main.js keys / drop) ----------
  add(item) {
    item.id = item.id || uid('it');
    this.store.tab.items.push(item);
    this.store.history.push({
      label: 'add item',
      undo: () => { const i = this.store.tab.items.indexOf(item); if (i >= 0) this.store.tab.items.splice(i, 1); },
      redo: () => { this.store.tab.items.push(item); },
    });
    this.selected = new Set([item.id]);
    this.store.emit('change', { label: 'add' });
    return item;
  }

  deleteSelected() {
    const items = this.store.tab.items;
    const removed = items.filter((i) => this.selected.has(i.id));
    if (!removed.length) return;
    this.store.history.push({
      label: 'delete',
      undo: () => { items.push(...removed); },
      redo: () => { for (const r of removed) { const i = items.indexOf(r); if (i >= 0) items.splice(i, 1); } },
    });
    for (const r of removed) { const i = items.indexOf(r); if (i >= 0) items.splice(i, 1); }
    this.selected.clear();
    this.setInteracted(null);
    this.store.emit('change', { label: 'delete' });
  }

  duplicateSelected() {
    const items = this.store.tab.items;
    const copies = [];
    for (const id of [...this.selected]) {
      const it = this.itemById(id);
      if (!it) continue;
      // Deep-copy highlights: a shallow spread would make both items share ONE array,
      // so undoing a highlight on the copy would also change the original.
      const c = { ...it, id: uid('it'), x: it.x + 24, y: it.y + 24 };
      if (Array.isArray(it.highlights)) c.highlights = it.highlights.map((h) => ({ ...h, id: uid('hl'), quadPoints: [...h.quadPoints], rect: [...h.rect], color: [...h.color], outlines: h.outlines.map((o) => [...o]) }));
      items.push(c); copies.push(c);
    }
    if (!copies.length) return;
    this.store.history.push({
      label: 'duplicate',
      undo: () => { for (const c of copies) { const i = items.indexOf(c); if (i >= 0) items.splice(i, 1); } },
      redo: () => { items.push(...copies); },
    });
    this.selected = new Set(copies.map((c) => c.id));
    this.store.emit('change', { label: 'duplicate' });
  }

  nudge(dx, dy) {
    const moved = this.store.tab.items.filter((i) => this.selected.has(i.id));
    if (!moved.length) return;
    const before = moved.map((i) => ({ i, x: i.x, y: i.y }));
    for (const it of moved) { it.x += dx; it.y += dy; }
    this.store.history.push({
      label: 'nudge',
      undo: () => { for (const b of before) { b.i.x = b.x; b.i.y = b.y; } },
      redo: () => { for (const b of before) { b.i.x = b.x + dx; b.i.y = b.y + dy; } },
    });
    this.store.emit('change', { label: 'nudge' });
  }

  reorder(dir) {
    const items = this.store.tab.items;
    const id = [...this.selected][0];
    const i = items.findIndex((x) => x.id === id);
    if (i < 0) return;
    const j = i + dir;
    if (j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    this.store.history.push({ label: 'z-order', undo: () => { [items[i], items[j]] = [items[j], items[i]]; }, redo: () => { [items[i], items[j]] = [items[j], items[i]]; } });
    this.store.emit('change', { label: 'z-order' });
  }

  // Single entry point for "show page p of this PDF item" — used by the ‹ › buttons, the
  // click-to-type input, the wheel, and the Ctrl+PageUp/Down keys. Records one history
  // entry and toasts. Clamped by the view; no-op when already on that page.
  pdfGoTo(item, p) {
    const view = this.views.get(item.id);
    if (!view?.setPage || !view.numPages) return;
    const after = Math.min(view.numPages, Math.max(1, Math.floor(Number(p) || 1)));
    const before = item.page ?? 1;
    if (after === before) return;
    view.setPage(after);
    this.store.history.push({
      label: 'pdf page',
      undo: () => { item.page = before; this.views.get(item.id)?.setPage(before); },
      redo: () => { item.page = after; this.views.get(item.id)?.setPage(after); },
    });
    this.store.emit('change', { label: 'pdf page' });
    this.shell.toast(`${item.src.split('/').pop()} — page ${after} / ${view.numPages}`);
  }
}

function snapshot(item) { return { x: item.x, y: item.y, w: item.w, h: item.h, rotation: item.rotation }; }
// Do two palette pairs name the same two TextMate themes?
function samePalette(a, b) { return !!a && !!b && a.light === b.light && a.dark === b.dark; }
