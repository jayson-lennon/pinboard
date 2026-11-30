// Status strip: sits directly above the tab rail and shows mode, interact modifier, tab
// name, and position. The shell reads the mode from host (setMode / onMode), so it never
// learns what BOARD / INTERACT / DRAW mean — only how to display them.
import { CONFIG, MOD_LABEL } from '../core/keys.js';

export class Status {
  constructor(host, el) {
    this.host = host;
    this.el = el;
    this.el.innerHTML = '';
    this.modeEl = document.createElement('span');
    this.modeEl.className = 'status-mode';
    this.modEl = document.createElement('span');
    this.modEl.className = 'status-mod';
    this.tabEl = document.createElement('span');
    this.tabEl.className = 'status-tab';
    this.posEl = document.createElement('span');
    this.posEl.className = 'status-pos';
    this.el.append(this.modeEl, this.modEl, this.tabEl, this.posEl);
    host.onMode(() => this.render());
    host.store().on((kind) => { if (kind === 'change' || kind === 'tab') this.render(); });
    this.render();
  }

  render() {
    const host = this.host;
    const b = host.store().board;
    const n = b.tabs.length;
    const i = Math.min(b.currentTab, n - 1);
    const tab = b.tabs[i];
    const { mode, tool } = host;
    document.getElementById('app').dataset.mode = mode.toLowerCase();
    let label = mode;
    if (mode === 'DRAW') label = `DRAW · ${tool || ''}`;
    this.modeEl.textContent = label;
    this.modeEl.dataset.mode = mode;
    this.modEl.textContent = `${MOD_LABEL[CONFIG.interactModifier]} = interact`;
    this.tabEl.textContent = tab ? tab.name : '';
    this.posEl.textContent = `${i + 1} / ${n}`;
  }
}
