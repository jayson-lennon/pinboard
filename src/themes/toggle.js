// The themes slice's toolbar controls: the 3-way mode toggle and the theme picker.
// The toggle shows the mode you are in and clicks to the next one (light → dark → system).
// The picker lists the installed themes of the active mode (of the OS's current scheme while
// in system mode). Both only call back; the themes slice owns the registry and persists.

const MODE_ORDER = ['light', 'dark', 'system'];
const MODE_ICON = { light: '☀', dark: '☾', system: '◐' };

function sep() {
  const d = document.createElement('div');
  d.className = 'tool-sep';
  return d;
}

export class ThemeControls {
  constructor({ onCycleMode, onPickTheme }) {
    this.mode = 'system';
    this._key = null;
    this.onCycleMode = onCycleMode;
    this.onPickTheme = onPickTheme;
  }

  // Build into the toolbar. Called by the themes slice's slot.
  mount(toolbar) {
    toolbar.appendChild(sep());
    this.modeBtn = document.createElement('button');
    this.modeBtn.type = 'button';
    this.modeBtn.className = 'tool-btn mode-btn';
    this.modeBtn.dataset.action = 'mode';
    this.modeBtn.addEventListener('click', () => this.onCycleMode(this.next()));
    toolbar.appendChild(this.modeBtn);
    this.themeSel = document.createElement('select');
    this.themeSel.className = 'theme-select';
    this.themeSel.title = 'Theme';
    this.themeSel.setAttribute('aria-label', 'Theme');
    this.themeSel.addEventListener('change', () => this.onPickTheme(this.themeSel.value));
    toolbar.appendChild(this.themeSel);
    // Paint whatever was published before the controls existed (the boot theme).
    this.render(...(this._state || [null, 'system', []]));
  }

  next() { return MODE_ORDER[(MODE_ORDER.indexOf(this.mode) + 1) % MODE_ORDER.length]; }

  // Reflect the current theme + mode in the controls. `themes` is the list of installed
  // theme records of the active mode ([{ id, name }]); the picker is rebuilt only when its
  // options change, so an unrelated render() never steals focus from an open menu.
  // Reflect the theme + mode. Safe to call BEFORE mount(): the first publish happens while
  // the themes slice activates, and the toolbar slot is rendered only after every slice has
  // had its turn. Before the controls exist the state is just remembered; mount() paints it.
  render(themeId, mode, themes) {
    this.mode = MODE_ORDER.includes(mode) ? mode : 'system';
    this._state = [themeId, mode, themes];
    if (!this.modeBtn) return;
    const icon = MODE_ICON[this.mode];
    this.modeBtn.textContent = `${icon} ${this.mode}`;
    this.modeBtn.title = `Theme mode: ${this.mode} (click for ${this.next()})`;
    const list = (themes || []).map((t) => ({ id: t.id, name: t.name || t.id }));
    const key = JSON.stringify([this.mode, list, themeId]);
    if (key === this._key) return;
    this._key = key;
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
}

export { MODE_ORDER };
