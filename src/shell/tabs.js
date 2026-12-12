// The tab rail: the show's order. Tabs are renamed, dragged to reorder, and navigated with
// keys; each tab restores its own camera. The shell owns every tab action (select, new,
// duplicate, delete, reorder, rename) — nothing outside the shell edits board.tabs.
//
// Each tab bar also carries a timer: the title row over a timer row. The timer of the ACTIVE
// tab is the only one that accumulates; switching tabs pauses the one left and resumes the one
// entered at its accumulated time. Elapsed time is view state (never on the model, never
// saved); a tab's time LIMIT is model state. The 1 Hz tick never rebuilds the rail — render()
// runs on every 'change' and would destroy a mid-tick clock — so the tick paints one tab bar's
// text and colour attribute in place.
import { uid, clampRailWidth } from '../core/state.js';
import { freshCopy } from '../items/index.js';
import { insertIndex, insertTab, dropIndex, moveTab, uniqueTabName, timerColor, timerText, parseLimit, pageDownAction } from './tab-rules.js';

// Enter on the main block or on the numpad: the keymap names keys by physical code, where the
// numpad's Enter is its own code, so either spelling confirms an inline edit.
const isEnter = (e) => e.code === 'NumpadEnter' || e.key === 'Enter';

const TICK_MS = 1000;

export class Tabs {
  constructor(host) {
    this.host = host;
    this.rail = document.getElementById('rail');
    this.dropTarget = null;
    this.renaming = null; // the input element while a rename is open
    // Timer state, keyed by tab id so a reorder never shuffles it. Never on the model.
    this.elapsed = new Map();
    this.lastTick = null;
    this.tickTimer = null;
    const store = host.store();
    // 'tab' is included: remove() and duplicate's undo emit it BEFORE 'change', and the rail
    // must rebuild with the right active bar on the first of the two.
    store.on((kind) => { if (kind === 'tabs' || kind === 'change' || kind === 'tab') this.render(); });
    // A window that shrinks below twice the saved width re-clamps the model silently (no
    // emit: a resize storm must not schedule saves; the next change carries the new width).
    window.addEventListener('resize', () => this.applyRailGeometry());
    this.applyRailGeometry();
    this.render();
    this.startClock();
  }

  // ---------- rail geometry (side + width) ----------
  // The one place the board's rail facts land on the page. --rail-w is read by the rail
  // and the hide-for-recording slide, so writing it here moves both.
  //
  // The width is clamped to half THIS window on the page. It is written back into the model
  // only while this page is the leader: a follower's model is the leader's, and a clamp
  // against a smaller notes screen would be a local edit — one that would be saved, as a
  // changed rail width, the moment the page took leadership. A follower shows the clamped
  // width and keeps the leader's value.
  applyRailGeometry() {
    const b = this.host.store().board;
    const width = clampRailWidth(b.railWidth, window.innerWidth / 2);
    if (this.host.leader) b.railWidth = width;
    const app = document.getElementById('app');
    app.dataset.railSide = b.railSide;
    app.style.setProperty('--rail-w', `${width}px`);
  }
  setRailSide(side) {
    this.host.store().board.railSide = side === 'left' ? 'left' : 'right';
    this.applyRailGeometry();
    this.host.emit('change');
  }

  // ---------- actions (every tab mutation goes through here) ----------
  // Flip the index BEFORE emitting: 'tab' makes the board teardown + re-render from
  // store.tab, which must already be the NEW tab or the old tab's wrappers get re-created
  // and orphaned (the "ghost" that stayed on screen after a switch).
  select(i) {
    const b = this.host.store().board;
    if (i < 0 || i >= b.tabs.length || b.currentTab === i) return;
    b.currentTab = i;
    this.host.emit('tab');
    this.host.emit('change');
  }

  newTab() {
    const b = this.host.store().board;
    const i = insertIndex(b);
    insertTab(b);
    this.select(i);
  }

  // PageDown is the presenter's advance key. It enters the next tab when there is one; at the
  // end of the rail it inserts a tab after a tab that holds content (the same route the rail's
  // + button takes, so the same undoless creation), and from an empty last tab it does nothing
  // — the rail never grows two empty tabs in a row. The choice is the pure rule in
  // tab-rules.js. These two — + and PageDown — are the only ways to make a new tab: it has
  // no key of its own.
  pageDown() {
    const b = this.host.store().board;
    const action = pageDownAction(b);
    if (action === 'next') this.select(b.currentTab + 1);
    else if (action === 'insert') this.newTab();
  }

  // Deep-copy the current tab — same items (new ids), strokes (new ids), camera, time limit,
  // and the name with " (copy)" — inserted right after itself and selected. Undoable. Ids are
  // re-generated so undo/redo on one copy can never touch the other's arrays; the copy's timer
  // starts at zero because the elapsed map is keyed by the fresh id.
  duplicate() {
    const store = this.host.store();
    const b = store.board;
    const i = b.currentTab;
    const copy = structuredClone(b.tabs[i]);
    copy.id = uid('tab');
    copy.name = uniqueTabName(b, `${b.tabs[i].name} (copy)`);
    // Item copies get fresh ids through each item's own type (highlights get fresh ids too —
    // the pdf viewer keys replay on them), never a bare clone. The connection ids are remapped
    // through the SAME id map, or a copy's lines would name the original tab's items.
    const idMap = new Map();
    copy.items = copy.items.map((it) => { const c = freshCopy(it); idMap.set(it.id, c.id); return c; });
    for (const s of copy.strokes) s.id = uid('st');
    copy.connections = (copy.connections ?? []).map((c) => ({
      ...c, id: uid('cn'), from: idMap.get(c.from) ?? c.from, to: idMap.get(c.to) ?? c.to,
    }));
    b.tabs.splice(i + 1, 0, copy);
    this.select(i + 1);
    store.history.push({
      label: 'duplicate tab',
      undo: () => { const k = b.tabs.indexOf(copy); if (k >= 0) b.tabs.splice(k, 1); if (b.currentTab >= b.tabs.length) b.currentTab = b.tabs.length - 1; store.emit('tab'); store.emit('change'); },
      redo: () => { b.tabs.splice(i + 1, 0, copy); b.currentTab = i + 1; store.emit('tab'); store.emit('change'); },
    });
    this.host.toast(`Duplicated "${b.tabs[i].name}"`);
  }

  remove(i) {
    const store = this.host.store();
    const b = store.board;
    if (b.tabs.length <= 1) { this.host.toast('At least one tab is required'); return; }
    if (!confirm(`Delete tab "${b.tabs[i].name}"?`)) return;
    b.tabs.splice(i, 1);
    if (b.currentTab >= b.tabs.length) b.currentTab = b.tabs.length - 1;
    else if (i < b.currentTab) b.currentTab -= 1;
    store.emit('tab');
    store.emit('change');
  }

  // Move tab `from` to index `to`, keeping the CURRENT tab current (the rule is in tab-rules.js).
  moveTab(from, to) {
    moveTab(this.host.store().board, from, to);
    this.host.emit('change');
  }

  // ---------- timer ----------
  // Elapsed milliseconds for tab `i`; zero until the tab has run. Keyed by id so a reorder
  // keeps each tab's time with it.
  elapsedOf(i) {
    const t = this.host.store().board.tabs[i];
    return (t && this.elapsed.get(t.id)) || 0;
  }

  // One interval for the whole rail. The delta is wall-clock (now - lastTick), not a fixed
  // second: a background tab throttles setInterval, and a fixed increment would lose the time.
  startClock() {
    this.lastTick = performance.now();
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
  }

  tick() {
    const now = performance.now();
    const i = this.host.store().board.currentTab;
    const t = this.host.store().board.tabs[i];
    if (t) this.elapsed.set(t.id, (this.elapsed.get(t.id) || 0) + (now - this.lastTick));
    this.lastTick = now;
    this.paint(i);
  }

  // Paint tab `i`'s timer text and, for the active bar only, the timer colour. This is the
  // one DOM write outside render(), and it never emits on the store: a tick must not schedule
  // a save or rebuild the rail.
  paint(i) {
    const b = this.host.store().board;
    const t = b.tabs[i];
    const el = this.rail.querySelector(`.tab[data-index="${i}"]`);
    if (!t || !el) return;
    const ms = this.elapsed.get(t.id) || 0;
    const time = el.querySelector('.tab-time');
    if (time) time.textContent = timerText(ms, t.limitMinutes);
    if (i === b.currentTab) el.dataset.timer = timerColor(ms, t.limitMinutes);
    else delete el.dataset.timer;
  }

  // Zero tab `i`'s timer. Not undoable and not emitted: a reset is a start-over gesture, not
  // board content, and must not schedule a save.
  reset(i) {
    const t = this.host.store().board.tabs[i];
    if (!t) return;
    this.elapsed.set(t.id, 0);
    this.paint(i);
  }

  resetAll() {
    const tabs = this.host.store().board.tabs;
    tabs.forEach((t, i) => { this.elapsed.set(t.id, 0); this.paint(i); });
  }

  // ---------- render ----------
  render() {
    const b = this.host.store().board;
    // First, because the rail's own width decides how its bars are laid out. This is also
    // how a board received from the leader moves the rail: it arrives as a 'change'.
    this.applyRailGeometry();
    this.rail.innerHTML = '';
    b.tabs.forEach((t, i) => {
      const el = document.createElement('div');
      el.className = 'tab' + (i === b.currentTab ? ' active' : '');
      el.dataset.index = i;
      const ms = this.elapsed.get(t.id) || 0;
      if (i === b.currentTab) el.dataset.timer = timerColor(ms, t.limitMinutes);
      el.draggable = true;

      // The body carries the tinted ramp; the close button sits outside it, spanning both
      // rows, so it is centred on the whole tab bar and not on the title row alone.
      const body = document.createElement('div');
      body.className = 'tab-body';

      // Row 1: the title.
      const row = document.createElement('div');
      row.className = 'tab-row';
      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = t.name;
      label.title = t.name;
      const num = document.createElement('span');
      num.className = 'tab-num';
      num.textContent = String(i + 1);
      label.addEventListener('dblclick', (e) => { e.stopPropagation(); this.startRename(el, i); });
      row.append(num, label);

      // Row 2: the timer — a reset button, then the elapsed time over the limit. Double-click
      // the time to set the tab's limit; shift-click reset to zero every tab's timer.
      const timer = document.createElement('div');
      timer.className = 'tab-row tab-row-time';
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'tab-reset';
      reset.textContent = '↺';
      reset.title = 'Reset timer (Shift-click: reset every tab)';
      reset.setAttribute('aria-label', 'Reset timer');
      reset.addEventListener('click', (e) => { e.stopPropagation(); if (e.shiftKey) this.resetAll(); else this.reset(i); });
      const time = document.createElement('span');
      time.className = 'tab-time';
      time.textContent = timerText(ms, t.limitMinutes);
      time.title = 'Double-click to set the time limit (minutes)';
      time.addEventListener('dblclick', (e) => { e.stopPropagation(); this.startLimitEdit(el, i); });
      timer.append(reset, time);
      body.append(row, timer);

      // The close button, beside both rows.
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'tab-close';
      close.textContent = '×';
      close.title = 'Delete tab';
      close.addEventListener('click', (e) => { e.stopPropagation(); this.remove(i); });

      // The close button goes inside the body so it sits on the timer colour, not beside it.
      body.append(close);
      el.append(body);
      el.addEventListener('click', () => this.select(i));
      el.addEventListener('dragstart', (e) => this.onDragStart(e, i));
      el.addEventListener('dragover', (e) => this.onDragOver(e, i));
      el.addEventListener('drop', (e) => this.onDrop(e));
      el.addEventListener('dragend', () => this.clearDropMarks());
      this.rail.appendChild(el);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'tab-add';
    add.textContent = '+';
    add.title = 'New tab';
    add.addEventListener('click', () => this.newTab());
    this.rail.appendChild(add);

    // The dock pill, under the + button: one icon-only button that flips the rail to the
    // other edge. Docking is either/or, so one button is enough; the title names the side it
    // WILL go to, and re-renders with the change setRailSide emits.
    const dock = document.createElement('button');
    const other = b.railSide === 'right' ? 'left' : 'right';
    dock.type = 'button';
    dock.className = 'tab-dock';
    dock.textContent = '⇄';
    dock.title = `Dock rail ${other}`;
    dock.setAttribute('aria-label', dock.title);
    dock.addEventListener('click', () => this.setRailSide(other));
    this.rail.appendChild(dock);
  }

  onDragStart(e, i) {
    e.dataTransfer.setData('application/x-pinboard-tab', String(i));
    e.dataTransfer.effectAllowed = 'move';
  }

  onDragOver(e, i) {
    if (!e.dataTransfer.types.includes('application/x-pinboard-tab')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    this.clearDropMarks();
    const rect = e.currentTarget.getBoundingClientRect();
    const before = (e.clientY - rect.top) < rect.height / 2;
    e.currentTarget.classList.add(before ? 'drop-before' : 'drop-after');
    this.dropTarget = { i, before };
  }

  onDrop(e) {
    if (!e.dataTransfer.types.includes('application/x-pinboard-tab')) return;
    e.preventDefault();
    const from = Number(e.dataTransfer.getData('application/x-pinboard-tab'));
    this.clearDropMarks();
    if (Number.isNaN(from) || !this.dropTarget) return;
    const to = dropIndex(from, this.dropTarget.i, this.dropTarget.before);
    if (from !== to) this.moveTab(from, to);
    this.dropTarget = null;
  }

  clearDropMarks() {
    this.rail.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  }

  // ---------- rename ----------
  startRename(el, i) {
    const tab = this.host.store().board.tabs[i];
    const label = el.querySelector('.tab-label');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tab-rename';
    input.value = tab.name;
    label.replaceWith(input);
    input.focus();
    input.select();
    this.renaming = input;
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      this.renaming = null;
      const name = input.value.trim();
      if (commit && name) tab.name = name;
      this.host.emit('tabs');
      if (commit && name) this.host.emit('change');
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (isEnter(e)) { e.preventDefault(); finish(true); }
      const k = (e.code || e.key || '').toLowerCase().replace(/^key/, '');
      if (k === 'escape') { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    input.addEventListener('keypress', (e) => e.stopPropagation());
  }

  renameCurrent() {
    const el = this.rail.querySelector(`.tab[data-index="${this.host.store().board.currentTab}"]`);
    if (el) this.startRename(el, this.host.store().board.currentTab);
  }

  // ---------- the time limit ----------
  // Double-click the timer text to type a number of minutes in place, on the rename pattern:
  // Enter or blur commits, Escape cancels, and the key events never reach the board's key rows
  // while the input has focus. 'tabs' rebuilds the rail (text back in place) without scheduling
  // a save; 'change' follows only when the limit actually moved, so junk types nothing.
  startLimitEdit(el, i) {
    const tab = this.host.store().board.tabs[i];
    const time = el.querySelector('.tab-time');
    if (!time) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tab-limit';
    input.inputMode = 'decimal';
    input.value = String(tab.limitMinutes);
    time.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const parsed = commit ? parseLimit(input.value) : null;
      if (parsed != null && parsed !== tab.limitMinutes) {
        tab.limitMinutes = parsed;
        this.host.emit('change');
      }
      this.host.emit('tabs');
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (isEnter(e)) { e.preventDefault(); finish(true); }
      const k = (e.code || e.key || '').toLowerCase().replace(/^key/, '');
      if (k === 'escape') { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    input.addEventListener('keypress', (e) => e.stopPropagation());
  }
}
