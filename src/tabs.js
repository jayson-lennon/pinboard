// pinboard app shell: tab rail, status strip, hide-for-recording, toolbar mount.
//
// Composition: the board always covers the full viewport; chrome floats above it.
// Hidden mode sets `data-hidden="1"` on #app — chrome translates off-screen, and an
// edge proximity zone slides it back in while the pointer is near.

import { CONFIG, MOD_LABEL } from './core/keys.js';

const EDGE_ZONE = 24; // px from the rail's edge that reveals chrome while hidden

// The toolbar's mode toggle cycles in this order. Kept as a local constant (not imported
// from themes.js) so the shell stays free of the theme registry.
const MODE_ORDER = ['light', 'dark', 'system'];
const MODE_ICON = { light: '☀', dark: '☾', system: '◐' };

export class Shell {
  constructor(store, callbacks = {}) {
    this.store = store;
    this.cb = callbacks; // { onSelectTab(i), onRenameTab(i,name), onNewTab(), onDeleteTab(i) }
    this.hidden = false;
    this.mode = 'BOARD'; // BOARD | INTERACT | DRAW
    this.tool = null;    // tool name when mode === 'DRAW'
    this.interactLabel = '';

    this.app = document.getElementById('app');
    this.rail = document.getElementById('rail');
    this.status = document.getElementById('status');
    this.toolbar = document.getElementById('toolbar');
    this.toasts = document.getElementById('toasts');

    this.buildStatus();
    this.buildToolbar();
    this.renderTabs();
    this.applyRailSide();
    this.bindEdgeReveal();

    store.on((kind) => {
      if (kind === 'tabs' || kind === 'change') this.renderTabs();
      if (kind === 'change') this.updateStatus();
    });
  }

  // ---------- rail side ----------
  applyRailSide() {
    this.app.dataset.railSide = this.store.board.railSide;
  }

  setRailSide(side) {
    this.store.board.railSide = side === 'left' ? 'left' : 'right';
    this.applyRailSide();
    this.store.emit('change', { label: 'rail side' });
  }

  // ---------- status strip ----------
  buildStatus() {
    this.status.innerHTML = '';
    this.modeEl = document.createElement('span');
    this.modeEl.className = 'status-mode';
    this.modEl = document.createElement('span');
    this.modEl.className = 'status-mod';
    this.tabEl = document.createElement('span');
    this.tabEl.className = 'status-tab';
    this.posEl = document.createElement('span');
    this.posEl.className = 'status-pos';
    this.status.append(this.modeEl, this.modEl, this.tabEl, this.posEl);
    this.updateStatus();
  }

  setMode(mode, tool = null) {
    this.mode = mode;
    this.tool = tool;
    this.updateStatus();
  }

  updateStatus() {
    const b = this.store.board;
    const n = b.tabs.length;
    const i = Math.min(b.currentTab, n - 1);
    const tab = b.tabs[i];
    this.app.dataset.mode = this.mode.toLowerCase();
    let label = this.mode;
    if (this.mode === 'DRAW') label = `DRAW · ${this.tool || ''}`;
    this.modeEl.textContent = label;
    this.modeEl.dataset.mode = this.mode;
    this.modEl.textContent = `${MOD_LABEL[CONFIG.interactModifier]} = interact`;
    this.tabEl.textContent = tab ? tab.name : '';
    this.posEl.textContent = `${i + 1} / ${n}`;
  }

  // ---------- tabs ----------
  renderTabs() {
    const b = this.store.board;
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
      close.addEventListener('click', (e) => { e.stopPropagation(); this.cb.onDeleteTab?.(i); });
      label.addEventListener('dblclick', (e) => { e.stopPropagation(); this.startRename(el, i); });
      el.append(num, label, close);
      el.addEventListener('click', () => this.cb.onSelectTab?.(i));
      el.addEventListener('dragstart', (e) => this.onDragStart(e, i));
      el.addEventListener('dragover', (e) => this.onDragOver(e, i));
      el.addEventListener('drop', (e) => this.onDrop(e, i));
      el.addEventListener('dragend', () => this.clearDropMarks());
      this.rail.appendChild(el);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'tab-add';
    add.textContent = '+';
    add.title = 'New tab (N)';
    add.addEventListener('click', () => this.cb.onNewTab?.());
    this.rail.appendChild(add);
    this.updateStatus();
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
    let to = this.dropTarget.i + (this.dropTarget.before ? 0 : 1);
    if (from < to) to -= 1;
    if (from !== to) this.moveTab(from, to);
    this.dropTarget = null;
  }

  clearDropMarks() {
    this.rail.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  }

  // ---------- rename ----------
  startRename(el, i) {
    const tab = this.store.board.tabs[i];
    const label = el.querySelector('.tab-label');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tab-rename';
    input.value = tab.name;
    label.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (commit && name) tab.name = name;
      this.store.emit('tabs');
      if (commit && name) this.store.emit('change', { label: 'rename tab' });
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (eventToKeyLocal(e) === 'enter') { e.preventDefault(); finish(true); }
      if (eventToKeyLocal(e) === 'escape') { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    input.addEventListener('keypress', (e) => e.stopPropagation());
  }

  renameCurrent() {
    const el = this.rail.querySelector(`.tab[data-index="${this.store.board.currentTab}"]`);
    if (el) this.startRename(el, this.store.board.currentTab);
  }

  // ---------- hidden-for-recording ----------
  setHidden(v) {
    this.hidden = !!v;
    this.app.dataset.hidden = this.hidden ? '1' : '0';
    if (!this.hidden) this.app.dataset.reveal = '1';
    else delete this.app.dataset.reveal;
    this.updateStatus();
  }

  toggleHidden() { this.setHidden(!this.hidden); }

  bindEdgeReveal() {
    // Reveal chrome while the pointer is within EDGE_ZONE of the rail's edge.
    this.app.addEventListener('pointermove', (e) => {
      if (!this.hidden) return;
      const side = this.store.board.railSide;
      const near = side === 'right' ? e.clientX > window.innerWidth - EDGE_ZONE : e.clientX < EDGE_ZONE;
      const top = e.clientY < EDGE_ZONE;
      if (near || top) this.app.dataset.reveal = '1';
      else delete this.app.dataset.reveal;
    });
    this.app.addEventListener('pointerleave', () => { if (this.hidden) delete this.app.dataset.reveal; });
  }

  // ---------- toolbar ----------
  buildToolbar() {
    this.toolbar.innerHTML = '';
    this.toolbar.appendChild(makeToolButton('select', 'Select', 'V'));
    this.toolbar.appendChild(makeToolButton('freehand', 'Pen', 'P'));
    this.toolbar.appendChild(makeToolButton('line', 'Line', 'L'));
    this.toolbar.appendChild(makeToolButton('arrow', 'Arrow', 'A'));
    this.toolbar.appendChild(makeToolButton('rect', 'Rect', 'R'));
    this.toolbar.appendChild(makeToolButton('ellipse', 'Ellipse', 'O'));
    this.toolbar.appendChild(makeToolButton('eraser', 'Eraser', 'E'));
    this.toolbar.appendChild(sep());
    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    for (const c of CONFIG.palette) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch' + (c === CONFIG.defaultColor ? ' active' : '');
      b.style.background = c;
      b.title = c;
      b.dataset.color = c;
      b.addEventListener('click', () => this.toolbar.dispatchEvent(new CustomEvent('pinboard:color', { bubbles: true, detail: { color: c } })));
      swatches.appendChild(b);
    }
    const custom = document.createElement('label');
    custom.className = 'swatch swatch-custom';
    custom.title = 'Custom color';
    const inp = document.createElement('input');
    inp.type = 'color';
    inp.value = CONFIG.defaultColor;
    inp.addEventListener('input', () => this.toolbar.dispatchEvent(new CustomEvent('pinboard:color', { bubbles: true, detail: { color: inp.value } })));
    custom.appendChild(inp);
    swatches.appendChild(custom);
    this.toolbar.appendChild(swatches);
    this.toolbar.appendChild(sep());
    for (const w of [2, 4, 8, 14]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'width-btn' + (w === CONFIG.defaultWidth ? ' active' : '');
      b.dataset.width = String(w);
      b.title = `Stroke width ${w}`;
      const bar = document.createElement('i');
      bar.style.width = '18px';
      bar.style.height = `${Math.min(10, w)}px`;
      b.appendChild(bar);
      b.addEventListener('click', () => this.toolbar.dispatchEvent(new CustomEvent('pinboard:width', { bubbles: true, detail: { width: w } })));
      this.toolbar.appendChild(b);
    }
    // ---------- theme: 3-way mode toggle + theme picker ----------
    // The toggle shows the mode you are in and clicks to the next one (light → dark →
    // system). The picker lists the installed themes of the active mode (of the OS's current
    // scheme while in system mode). Both only dispatch; main.js owns the Themes registry,
    // persists the choice to board.json, and calls setThemeState() to sync the controls.
    this.toolbar.appendChild(sep());
    this.modeBtn = document.createElement('button');
    this.modeBtn.type = 'button';
    this.modeBtn.className = 'tool-btn mode-btn';
    this.modeBtn.dataset.action = 'mode';
    this.modeBtn.addEventListener('click', () => {
      const next = MODE_ORDER[(MODE_ORDER.indexOf(this.themeMode) + 1) % MODE_ORDER.length];
      this.toolbar.dispatchEvent(new CustomEvent('pinboard:mode', { bubbles: true, detail: { mode: next } }));
    });
    this.toolbar.appendChild(this.modeBtn);
    this.themeSel = document.createElement('select');
    this.themeSel.className = 'theme-select';
    this.themeSel.title = 'Theme';
    this.themeSel.setAttribute('aria-label', 'Theme');
    this.themeSel.addEventListener('change', () => {
      this.toolbar.dispatchEvent(new CustomEvent('pinboard:theme', { bubbles: true, detail: { theme: this.themeSel.value } }));
    });
    this.toolbar.appendChild(this.themeSel);
    this.themeMode = 'system'; // light | dark | system — NOT this.mode (the BOARD/INTERACT/DRAW badge)
    this.setThemeState(null, 'system', []);
  }

  // Reflect the current theme + mode in the controls. `themes` is the list of installed
  // theme records of the active mode ([{ id, name }]); the picker is rebuilt only when its
  // options change, so an unrelated setThemeState() never steals focus from an open menu.
  setThemeState(themeId, mode, themes) {
    this.themeMode = MODE_ORDER.includes(mode) ? mode : 'system';
    const icon = MODE_ICON[this.themeMode];
    this.modeBtn.textContent = `${icon} ${this.themeMode}`;
    this.modeBtn.title = `Theme mode: ${this.themeMode} (click for ${MODE_ORDER[(MODE_ORDER.indexOf(this.themeMode) + 1) % MODE_ORDER.length]})`;
    const list = (themes || []).map((t) => ({ id: t.id, name: t.name || t.id }));
    const key = JSON.stringify([this.themeMode, list, themeId]);
    if (key === this._themeKey) return;
    this._themeKey = key;
    this.themeSel.innerHTML = '';
    for (const t of list) {
      const o = document.createElement('option');
      o.value = t.id;
      o.textContent = t.name;
      this.themeSel.appendChild(o);
    }
    if (!list.length) {
      const o = document.createElement('option');
      o.value = themeId || '';
      o.textContent = themeId || '—';
      this.themeSel.appendChild(o);
    }
    if (themeId && list.some((t) => t.id === themeId)) this.themeSel.value = themeId;
    this.themeSel.disabled = list.length < 2;
  }

  setActiveColor(color) {
    this.toolbar.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.color === color));
    document.documentElement.style.setProperty('--stroke', color);
  }

  setActiveWidth(w) {
    this.toolbar.querySelectorAll('.width-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.width) === w));
  }

  // ---------- toasts ----------
  toast(msg, ms = 1600) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    this.toasts.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }
}

function sep() {
  const d = document.createElement('div');
  d.className = 'tool-sep';
  return d;
}

function makeToolButton(tool, label, key) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tool-btn';
  b.dataset.tool = tool;
  b.title = `${label} (${key})`;
  b.textContent = label;
  b.addEventListener('click', () => b.dispatchEvent(new CustomEvent('pinboard:tool', { bubbles: true, detail: { tool } })));
  return b;
}

function eventToKeyLocal(e) {
  return (e.code || e.key || '').toLowerCase().replace(/^key/, '');
}
