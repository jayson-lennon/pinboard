// The connections slice: one connection per pair of items, drawn as a straight segment
// between the two rotated boxes, with an optional arrowhead, colour and thickness. The user
// word is "connection"; the CSS prefix is `.connection-`.
//
// It owns:
//   - the two SVG overlays (overlay.js) that paint the lines: one per board layer;
//   - the Connect tool: a press on one item and a release on another makes one connection;
//   - selection of a line (a press on its drawn segment) and Delete for it;
//   - the floating bar (bar.js) with the arrowhead, colour and thickness controls;
//   - the board-wide save/paint-order toggle.
//
// It never reaches into the board or the draw slice: it reads the camera, the tool and the
// store through the host, and it re-renders from the model on the board's three events.
import { CONFIG } from '../core/keys.js';
import { isNotes } from '../core/state.js';
import { ConnectionLayer } from './overlay.js';
import { mountBar, placeBar } from './bar.js';
import { itemAtPoint, trimmedSegment, connectionAt, previewSegment, connectionsAmong } from './geometry.js';
import { add, remove, style } from './model.js';
import { bindBindings } from './keys.js';

// The screen distance, per zoom, within which a press counts as "on the line".
const HIT_PX = 8;

// The interact modifier held in this event. The board has its own copy in board/geometry.js,
// but a slice imports only core, its own files, and npm packages — so this is the pure
// predicate again, on the same flags.
function modifierHeld(e, modifier) {
  return (modifier === 'alt' && e.altKey) || (modifier === 'ctrl' && e.ctrlKey) || (modifier === 'shift' && e.shiftKey) || (modifier === 'meta' && e.metaKey);
}

export class Connections {
  constructor(host) {
    this.host = host;
    this.store = host.store();
    this.barEl = null;         // the floating bar's element (mounted lazily)
    this.barFor = null;        // the connection the bar is placed for
    // Screen state, never the model: which line is selected. A selection is one id or null;
    // the board-wide item selection is separate.
    this.selected = null;
    // The screen-space line hints the board's Alt-hover consults: [{ id, a, b }] where a/b
    // are SCREEN points of the drawn segment. Rebuilt by every render, so it follows a pan.
    this.hints = [];
    // The in-progress connect gesture: { from: itemId } while a press is down, else null.
    this.drag = null;
    // The last pointer position in screen px, and the line its Alt-hover is over (if any).
    this.pointer = null;
    this.hoverId = null;
    // Which layer is showing (false is the canvas). It decides what can be ACTED ON — a
    // line can be selected, hovered, restyled or deleted only while its layer is the one
    // showing — and never what is drawn: both layers' lines are always on screen with their
    // own layer's items.
    this.notesShowing = false;

    // One SVG per board layer. Each is fed that layer's items and that layer's lines, and
    // nothing here reads which layer is showing: the canvas layer keeps its lines while the
    // speaker notes layer is on, and the notes layer's lines are inside the notes overlay,
    // which is shown and hidden by the notes slice. The canvas layer is also where the
    // Connect tool's preview is drawn; the tool only joins items on the showing layer, so
    // while that is the notes layer the preview belongs on the notes layer instead.
    const camera = () => host.cell('camera')?.get();
    const above = () => this.store.board.connectionsAbove === true;
    this.layer = new ConnectionLayer(host, {
      camera, above, notes: false,
      items: () => this.layerItems(false),
      connections: () => this.layerConnections(false),
    });
    this.notesLayer = new ConnectionLayer(host, {
      camera, above, notes: true,
      items: () => this.layerItems(true),
      connections: () => this.layerConnections(true),
    });

    // The board's three events are the only signals this overlay gets. 'change' is a model
    // edit, 'tab' a switch, and 'camera' the one event that moves items without a change
    // (a pan or a zoom glide) — a layer that listened to 'change' alone would freeze.
    this.store.on((kind) => {
      if (kind === 'tab') { this.selected = null; this.drag = null; this.render(); return; }
      if (kind === 'change') { this.render(); return; }
      if (kind === 'camera') { this.layer.applyCamera(); this.notesLayer.applyCamera(); }
    });

    // The theme can change a default-coloured line (it derives from --accent); the SVG
    // reads the CSS variable live, so a repaint is all that is needed.
    host.onTheme(() => this.renderLayers());
    host.onMode((_mode, tool) => { if (tool !== 'connect') this.drag = null; });

    // The release ends the connect gesture on the window, so a release over chrome (rail,
    // toolbar) still lands here, exactly like the draw slice finishes a stroke.
    window.addEventListener('pointerup', (e) => this.pointerUp(e));
    window.addEventListener('pointermove', (e) => { if (this.drag) this.updatePreview(e); });
    window.addEventListener('pointercancel', () => { this.drag = null; this.previewLayer().clearPreview(); });

    this.buildUi();
    this.render();

    // The notes slice publishes which layer is showing. What is DRAWN does not depend on
    // it — each SVG is fed its own board layer alone, and the notes overlay's own visibility
    // is the notes slice's — so nothing is rebuilt here. What changes is what can be acted
    // on: a selected line or an Alt-hovered one on the layer being hidden is dropped, since
    // Delete must never act on a line the user cannot see, and a Connect gesture in flight
    // is ended, because its two ends must be on one layer. The hints and the bar follow, as
    // they are built from the showing layer.
    //
    // Subscribed AFTER buildUi, never before: onLayer replays the current value at once, and
    // this settles the bar — so the bar must already exist when the replay lands.
    host.onLayer((notes) => {
      this.notesShowing = !!notes;
      this.drag = null;
      this.previewLayer().clearPreview();
      if (this.selected && !this.shownConnections().some((c) => c.id === this.selected)) this.selected = null;
      // The emphasis is cleared on BOTH layers: the flag has already moved, so the layer the
      // hover was on is no longer the one setActiveLine would pick.
      if (this.hoverId && !this.shownConnections().some((c) => c.id === this.hoverId)) {
        this.hoverId = null;
        this.layer.setActive(null, false);
        this.notesLayer.setActive(null, false);
      }
      this.rebuildHints();
      this.placeSelectedBar();
    });
  }

  // ---------- the bar (in #floating, beside the item toolbars) ----------
  buildUi() {
    const bar = mountBar({
      onArrow: (v) => { if (this.selected) this.applyStyle(this.selected, 'arrow', v === 'none' ? null : v); },
      onColor: (v) => { if (this.selected) this.applyStyle(this.selected, 'color', v); },
      onWidth: (v) => { if (this.selected) this.applyStyle(this.selected, 'width', v); },
    });
    this.bar = bar;
    this.barEl = bar.el;
    this.barEl.dataset.for = '';       // no item owns it; the board's toolbar sweep never matches it
    this.barEl.hidden = true;
    // The bar lives outside the board, so a key pressed on it never reaches the board's
    // listener; Escape on it clears the selection the same way.
    this.barEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); this.select(null); } });
    document.getElementById('floating').appendChild(this.barEl);
  }

  applyStyle(id, field, value) {
    if (!style(this.store, id, field, value)) return;
    this.host.emit('change');
  }

  // ---------- the two board layers ----------
  // The items on one board layer. This is what an SVG is fed, so it never consults which
  // layer is showing.
  layerItems(notes) { return this.store.tab.items.filter((it) => isNotes(it) === notes); }

  // The connections on one board layer: those whose two items are both on it.
  layerConnections(notes) { return connectionsAmong(this.store.tab.connections ?? [], this.layerItems(notes)); }

  // The items on the layer SHOWING — what the hit-test, the hints and the Connect tool
  // consult. A line on the other layer is on screen, but it is not under the pointer however
  // exactly it sits beneath one: nothing on a layer that is not showing can be acted on.
  shownItems() { return this.layerItems(this.notesShowing); }
  shownConnections() { return this.layerConnections(this.notesShowing); }

  // The SVG the Connect tool's preview line is drawn on: the showing layer's.
  previewLayer() { return this.notesShowing ? this.notesLayer : this.layer; }

  // ---------- render ----------
  render() {
    // The board's teardown empties #floating on a tab switch, which takes the bar with it.
    // Re-mount it (the same node) so it survives a switch; re-appending is cheap and keeps
    // its listeners.
    const floating = document.getElementById('floating');
    if (floating && !this.barEl.isConnected) floating.appendChild(this.barEl);
    this.renderLayers();
    this.rebuildHints();
    // The selected id may have gone (deleted, or a tab switch); clear it.
    if (this.selected && !this.connectionById(this.selected)) this.selected = null;
    this.setActiveLine(this.selected, !!this.selected);
    this.placeSelectedBar();
  }

  // Rebuild BOTH layers from the model. Neither depends on which layer is showing, so this
  // is the same work whether it follows a model edit, a tab switch or a theme change.
  renderLayers() { this.layer.render(); this.notesLayer.render(); }

  // The selected line's emphasis, on whichever SVG holds it: a line is only ever selected
  // on the showing layer, so exactly one of the two is told.
  setActiveLine(id, on) {
    this.layer.setActive(on && !this.notesShowing ? id : null, on);
    this.notesLayer.setActive(on && this.notesShowing ? id : null, on);
  }

  // Repaint the lines from the LIVE items without rebuilding the DOM or touching history.
  // The board calls this on every drag/resize/rotate frame: moving an item changes the
  // connection geometry, and the store emits nothing until the mouse is released.
  refresh() {
    this.layer.draw();
    this.notesLayer.draw();
    this.rebuildHints();
    this.placeSelectedBar();
  }

  rebuildHints() {
    const byId = new Map(this.shownItems().map((it) => [it.id, it]));
    const cam = this.host.cell('camera')?.get();
    this.hints = [];
    if (!cam) return;
    for (const c of this.shownConnections()) {
      const from = byId.get(c.from), to = byId.get(c.to);
      if (!from || !to) continue;
      const seg = trimmedSegment(from, to);
      if (!seg) continue;
      this.hints.push({ id: c.id, a: cam.toScreen(seg.start.x, seg.start.y), b: cam.toScreen(seg.end.x, seg.end.y) });
    }
  }

  connectionById(id) { return (this.store.tab.connections ?? []).find((c) => c.id === id) ?? null; }

  select(id) {
    if (this.selected === id) return;
    this.selected = id;
    this.setActiveLine(id, !!id);
    // Selecting a line is screen state: no history, no save. The item selection is left
    // alone — a line and the items behind it can both be selected, and Delete resolves to
    // the line (the board's handler asks this slice first).
    this.placeSelectedBar();
  }

  // Put the bar above the selected line's midpoint, or hide it. ALT-over an unselected line
  // shows the bar too (see updateHover), without selecting it.
  placeSelectedBar() {
    // The selected line owns the bar; with none selected, an Alt-hovered line may still be
    // showing it (updateHover sets hoverId), so that is honoured rather than hidden here.
    const id = this.selected ?? this.hoverId;
    const c = id ? this.connectionById(id) : null;
    if (!c) { this.barFor = null; this.bar.show(null); return; }
    this.barFor = c.id;
    this.bar.show(c);
    const cam = this.host.cell('camera')?.get();
    const hint = this.hints.find((h) => h.id === c.id);
    if (!cam || !hint) return;
    const mid = { x: (hint.a.x + hint.b.x) / 2, y: (hint.a.y + hint.b.y) / 2 };
    placeBar(this.barEl, mid);
  }

  // The interact modifier is down and the pointer is over `screen` (or not). If it is over a
  // line, that line's bar shows and moves to it; releasing Alt empties it. Called by the
  // board's point tracking (see board.js), so it runs on every pointer move.
  updateHover(e) {
    // A pointer event carries a position; a key event (Alt going down or up while the pointer
    // is still) does not, so the last pointer position is kept and reused. Without this,
    // releasing Alt over a line would leave the bar up until the next mouse move.
    if (typeof e.clientX === 'number') this.pointer = { x: e.clientX, y: e.clientY };
    const held = modifierHeld(e, CONFIG.interactModifier);
    const id = held && this.pointer ? this.lineUnderScreen(this.pointer, e) : null;
    // An Alt-hovered line shows its bar without being selected — but a SELECTED line is
    // already showing its own. Hovering a different line moves the bar to it.
    if (!id) {
      if (!this.selected) { this.barFor = null; this.bar.show(null); }
      else this.placeSelectedBar();
      if (this.hoverId) { this.setActiveLine(this.hoverId, false); this.hoverId = null; }
      return;
    }
    if (id !== this.hoverId) {
      if (this.hoverId && this.hoverId !== this.selected) this.setActiveLine(this.hoverId, false);
      this.hoverId = id;
      this.setActiveLine(id, true);
    }
    const c = this.connectionById(id);
    if (c) { this.barFor = id; this.bar.show(c); const hint = this.hints.find((h) => h.id === id); const mid = { x: (hint.a.x + hint.b.x) / 2, y: (hint.a.y + hint.b.y) / 2 }; placeBar(this.barEl, mid); }
  }

  // The line whose drawn segment is within HIT_PX of a screen point, or null. Item boxes win:
  // a press over an item is an item press, not a line press, so a line passing under an item
  // is not selectable there.
  lineUnderScreen(screen, e) {
    const cam = this.host.cell('camera')?.get();
    if (!cam) return null;
    const p = cam.toBoard(screen.x, screen.y);
    const items = this.shownItems();
    if (itemAtPoint(items, p)) return null;
    const tol = HIT_PX / cam.scale;
    const hit = connectionAt(this.shownConnections(), items, p, tol);
    return hit?.id ?? null;
  }

  // ---------- the Connect tool: press on one item, release on another ----------
  // A press with the connect tool lands here from the board (the board stands aside for the
  // tool, see board.js). It records the item the press is on, or null. The release (on
  // window, so a release over chrome still ends the gesture) decides: two DIFFERENT items
  // make one connection, anything else makes none. One gesture, at most one connection.
  pointerDown(e, item) {
    if (e.button !== 0) return;
    this.drag = item ? { from: item.id } : null;
    this.updatePreview(e);
  }

  // The live preview line: from the from-item's boundary toward the pointer, while a press
  // is down. Called on the press and on every pointer move during the drag.
  updatePreview(e) {
    const preview = this.previewLayer();
    if (!this.drag) { preview.clearPreview(); return; }
    const cam = this.host.cell('camera')?.get();
    const from = this.shownItems().find((i) => i.id === this.drag.from);
    if (!cam || !from) { preview.clearPreview(); return; }
    const p = cam.toBoard(e.clientX, e.clientY);
    // A draft connection takes the default look: accent, default width.
    preview.setPreview(previewSegment(from, p), null, null);
  }

  pointerUp(e) {
    const drag = this.drag;
    this.drag = null;
    this.previewLayer().clearPreview();
    if (!drag || e.button !== 0) return;
    const cam = this.host.cell('camera')?.get();
    if (!cam) return;
    const p = cam.toBoard(e.clientX, e.clientY);
    // Both ends of the new line come from the showing layer, so it can never straddle.
    const to = itemAtPoint(this.shownItems(), p);
    if (!to || to.id === drag.from) return;
    const c = add(this.store, drag.from, to.id);
    if (!c) return;
    this.host.emit('change');
    this.host.toast('Connected');
  }

  // ---------- Delete, and the paint-order toggle ----------
  deleteSelected() {
    if (!this.selected) return false;
    if (!remove(this.store, this.selected)) return false;
    this.selected = null;
    this.host.emit('change');
    return true;
  }

  setAbove(above) {
    const v = !!above;
    if (this.store.board.connectionsAbove === v) return;
    this.store.board.connectionsAbove = v;
    // A saved setting, not an undo step: like railSide, the reverse is the same key.
    this.host.emit('change');
  }

  toggleOrder() {
    this.setAbove(!this.store.board.connectionsAbove);
    this.host.toast(this.store.board.connectionsAbove ? 'Connections above strokes' : 'Connections below items');
  }
}

export function activate(host) {
  const connections = new Connections(host);
  host.registerCell('connections', connections);
  host.attachBindings(bindBindings(() => connections.toggleOrder()));
  // The Connect tool's button, in the toolbar beside the draw tools. It is a TOOL button
  // (data-tool="connect"): the draw slice marks the active tool by data-tool, so the button
  // lights up when the board follows the tool switch.
  host.registerSlot('connections', (toolbar) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool-btn connections-btn';
    b.dataset.tool = 'connect';
    b.textContent = 'Connect';
    b.title = 'Connect two items: press one, release another (C)';
    b.addEventListener('click', () => host.cell('setTool')?.('connect'));
    toolbar.appendChild(b);
    return { button: b };
  });
  return connections;
}
