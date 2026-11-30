// The tab rail: the show's order. Tabs are renamed, dragged to reorder, and navigated with
// keys; each tab restores its own camera. The shell owns every tab action (select, new,
// duplicate, delete, reorder, rename) — nothing outside the shell edits board.tabs.
import { uid, clampRailWidth } from '../core/state.js';
import { freshCopy } from '../items/index.js';
import { insertIndex, insertTab, dropIndex, moveTab, uniqueTabName } from './tab-rules.js';

export class Tabs {
  constructor(host) {
    this.host = host;
    this.rail = document.getElementById('rail');
    this.dropTarget = null;
    this.renaming = null; // the input element while a rename is open
    const store = host.store();
    store.on((kind) => { if (kind === 'tabs' || kind === 'change') this.render(); });
    // A window that shrinks below twice the saved width re-clamps the model silently (no
    // emit: a resize storm must not schedule saves; the next change carries the new width).
    window.addEventListener('resize', () => this.applyRailGeometry());
    this.applyRailGeometry();
    this.render();
  }

  // ---------- rail geometry (side + width) ----------
  // The one place the board's rail facts land on the page. --rail-w is read by the rail, the
  // status strip, and the hide-for-recording slide, so writing it here moves all three.
  applyRailGeometry() {
    const b = this.host.store().board;
    b.railWidth = clampRailWidth(b.railWidth, window.innerWidth / 2);
    const app = document.getElementById('app');
    app.dataset.railSide = b.railSide;
    app.style.setProperty('--rail-w', `${b.railWidth}px`);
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

  // Deep-copy the current tab — same items (new ids), strokes (new ids), camera, and the
  // name with " (copy)" — inserted right after itself and selected. Undoable. Ids are
  // re-generated so undo/redo on one copy can never touch the other's arrays.
  duplicate() {
    const store = this.host.store();
    const b = store.board;
    const i = b.currentTab;
    const copy = structuredClone(b.tabs[i]);
    copy.id = uid('tab');
    copy.name = uniqueTabName(b, `${b.tabs[i].name} (copy)`);
    // Item copies get fresh ids through each item's own type (highlights get fresh ids too —
    // the pdf viewer keys replay on them), never a bare clone.
    copy.items = copy.items.map(freshCopy);
    for (const s of copy.strokes) s.id = uid('st');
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

  // ---------- render ----------
  render() {
    const b = this.host.store().board;
    this.rail.innerHTML = '';
    b.tabs.forEach((t, i) => {
      const el = document.createElement('div');
      el.className = 'tab' + (i === b.currentTab ? ' active' : '');
      el.dataset.index = i;
      el.draggable = true;
      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = t.name;
      label.title = t.name;
      const num = document.createElement('span');
      const close = document.createElement('button');
      num.className = 'tab-num';
      num.textContent = String(i + 1);
      close.className = 'tab-close';
      close.type = 'button';
      close.textContent = '×';
      close.title = 'Delete tab';
      close.addEventListener('click', (e) => { e.stopPropagation(); this.remove(i); });
      label.addEventListener('dblclick', (e) => { e.stopPropagation(); this.startRename(el, i); });
      el.append(num, label, close);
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
    add.title = 'New tab (N)';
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
      const k = (e.code || e.key || '').toLowerCase().replace(/^key/, '');
      if (k === 'enter') { e.preventDefault(); finish(true); }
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
}
