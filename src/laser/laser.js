// The laser itself: state, pointer tracking (the parent document; frames are added as they load),
// the trail render loop, and cursor hiding. trail.js holds the pure geometry; this file owns
// the DOM.
//
// Policy: the laser is a VIEW. It never emits a store event, never touches history, and never
// calls preventDefault on a pointer event — clicks, drags and pans reach whatever is under
// the pointer exactly as if it were not there. Its canvas is pointer-events: none.
import { push, draw, LIFETIME_MS } from './trail.js';

export const DEFAULT_COLOR = '#ff3b30';

export class Laser {
  constructor(host) {
    this.host = host;
    this.on = false;
    this.colorValue_ = DEFAULT_COLOR;
    this.ui = null;            // the toolbar slot's handles, handed back by app after mount
    this.points = [];          // [{ x, y, t }] screen CSS px, newest last
    this.raf = null;           // pending requestAnimationFrame id, or null when idle
    this.frames = new Map();   // HTMLIFrameElement -> { doc, listener, style, onLoad }, one per loaded frame

    this.build();
    window.addEventListener('resize', () => this.resize());
    // Capture on window: the laser never originates the event, it observes the one that is
    // already on its way to whatever is under the pointer.
    window.addEventListener('pointermove', (e) => this.onPointer(e.clientX, e.clientY), true);
    // Items mount AFTER the store change that announced them (the board's mountView is
    // async: upload, then append on a later tick), so a store listener alone misses the
    // moment a frame appears. Watch the DOM for iframes being added or removed — the one
    // fact the laser needs, with no knowledge of how the board mounts a view. The store
    // 'tab' event still matters: a tab switch replaces every wrapper at once.
    host.store().on((kind) => { if (kind === 'tab') this.rescanFrames(); });
    const app = document.getElementById('app');
    this.observer = new MutationObserver(() => this.rescanFrames());
    this.observer.observe(app, { childList: true, subtree: true });
    this.rescanFrames();
  }

  // ---------- frames ----------
  // A parent-level listener sees nothing over an iframe: the browser delivers the event to the
  // frame's document, not ours. Every frame pinboard embeds is same-origin (the PDF bridge,
  // the HTML item and the doc frames all need allow-same-origin), so the laser attaches its
  // own listener to each frame's document and converts the frame-local coordinates to screen
  // coordinates with the frame's bounding rect — read per event, so a pan needs no invalidation.
  // Nothing is injected into pdf.js or any item, and nothing is posted between documents.
  rescanFrames() {
    const app = document.getElementById('app');
    const live = new Set(app.querySelectorAll('iframe'));
    for (const f of [...this.frames.keys()]) if (!live.has(f)) this.detach(f);
    for (const f of live) if (!this.frames.has(f)) this.attach(f);
  }

  attach(frame) {
    const doc = this.docOf(frame);
    // A frame's first document is about:blank (the board appends the element, then mount sets
    // src / srcdoc). It has a <body>, so "has a body" cannot mean "loaded": wait for the real
    // document on 'load' whenever we are looking at about:blank.
    const blank = !doc || doc.URL === 'about:blank' || !doc.body;
    const entry = this.frames.get(frame) || {};
    if (blank) {
      if (!entry.onLoad) {
        entry.onLoad = () => { entry.onLoad = null; this.attach(frame); };
        frame.addEventListener('load', entry.onLoad, { once: true });
      }
      this.frames.set(frame, entry);
      return;
    }
    if (entry.onLoad) { frame.removeEventListener('load', entry.onLoad); entry.onLoad = null; }
    if (entry.doc === doc) return; // already attached to this document
    // The document was replaced (navigation inside the frame): drop the old listener and style.
    if (entry.listener) entry.doc?.removeEventListener('pointermove', entry.listener, true);
    entry.style?.remove();
    entry.doc = doc;
    entry.listener = (e) => {
      const r = frame.getBoundingClientRect();
      this.onPointer(r.left + e.clientX, r.top + e.clientY);
    };
    doc.addEventListener('pointermove', entry.listener, true);
    // The cursor rule cannot cross the frame boundary: carry it in as a same-origin <link>,
    // enabled only while on. Not an inline <style> — the pdf.js viewer's own CSP
    // (style-src 'self') blocks that, but permits a stylesheet served from this origin.
    const style = doc.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/laser-cursor.css';
    style.disabled = !this.on;
    (doc.head || doc.documentElement).appendChild(style);
    entry.style = style;
    this.frames.set(frame, entry);
  }

  // The frame's document, or null when it is not reachable (cross-origin, or not loaded).
  // Never throws, never logs: a frame the laser cannot read is simply not tracked.
  docOf(frame) {
    try { return frame.contentDocument || null; } catch { return null; }
  }

  detach(frame) {
    const entry = this.frames.get(frame);
    if (!entry) return;
    if (entry.onLoad) frame.removeEventListener('load', entry.onLoad);
    if (entry.listener) entry.doc?.removeEventListener('pointermove', entry.listener, true);
    entry.style?.remove();
    this.frames.delete(frame);
  }

  build() {
    const layer = document.createElement('div');
    layer.id = 'laser-layer';
    layer.hidden = true;
    const canvas = document.createElement('canvas');
    layer.appendChild(canvas);
    document.getElementById('app').appendChild(layer);
    this.layer = layer;
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.resize();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
    // Draw in CSS px regardless of device pixel ratio.
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ---------- pointer ----------
  onPointer(x, y) {
    if (!this.on) return;
    push(this.points, x, y, performance.now());
    if (this.raf == null) this.raf = requestAnimationFrame(() => this.frame());
  }

  frame() {
    this.raf = null;
    const now = performance.now();
    draw(this.g, this.points, { color: this.colorValue_, now, w: window.innerWidth, h: window.innerHeight });
    // Keep animating while any point is still fading; stop (and clear once) when all have.
    if (this.points.length && now - this.points[this.points.length - 1].t < LIFETIME_MS) {
      this.raf = requestAnimationFrame(() => this.frame());
    } else {
      this.points.length = 0;
      this.g.clearRect(0, 0, window.innerWidth, window.innerHeight);
    }
  }

  // ---------- state ----------
  toggle() { this.setOn(!this.on); }

  setOn(v) {
    const next = !!v;
    if (next === this.on) return;
    this.on = next;
    // The one cursor rule keys on <html> (see laser.css): the style check assigns #app to
    // the shell slice, and html[...] belongs to no slice.
    if (this.on) document.documentElement.dataset.laser = '1';
    else delete document.documentElement.dataset.laser;
    this.layer.hidden = !this.on;
    // Carry the cursor rule into every tracked frame: a parent rule cannot cross the boundary.
    for (const entry of this.frames.values()) if (entry.style) entry.style.disabled = !this.on;
    this.points.length = 0;
    if (this.raf != null) { cancelAnimationFrame(this.raf); this.raf = null; }
    this.g.clearRect(0, 0, window.innerWidth, window.innerHeight);
    this.ui?.setActive(this.on);
    // The cursor rule cannot cross a frame boundary: each tracked frame carries its own copy,
    // enabled only while the laser is on.
    for (const f of this.frames.values()) if (f.style) f.style.disabled = !this.on;
  }

  setColor(c) { this.colorValue_ = c; this.ui?.setColor(c); }

  // The shell renders every slot after all slices have activated; app (the composition root)
  // then hands the slice the handles its own slot returned.
  attachUi(ui) { this.ui = ui; this.ui?.setActive(this.on); this.ui?.setColor(this.colorValue_); }

  // ---------- test hook (e2e reads these through app.__pinboard.laser) ----------
  head() { return this.points.length ? { x: this.points[this.points.length - 1].x, y: this.points[this.points.length - 1].y } : null; }
  color() { return this.colorValue_; }
}
