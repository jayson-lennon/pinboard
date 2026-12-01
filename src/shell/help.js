// The shortcuts popup: every keybind the app has, grouped by section, opened with ? and
// closed with Escape, ? or a click outside. It is built from the assembled key rows at open
// time (host.rows()) — the same rows the README table is generated from — so a row added by
// any slice appears here without touching this file.
//
// The grouping is pure (sections) and unit-tested; the DOM half (Help) is screen-only.
import { prettyKey } from '../core/keymap.js';

// The order the popup shows sections in, and what each row's `slice` tag is called on screen.
// Slices not listed here (a future item type) are appended after these, titled by name.
const SECTION_ORDER = ['app', 'shell', 'board', 'draw', 'import', 'pdf', 'video'];
const SECTION_TITLE = { app: 'General', shell: 'Tabs', board: 'Items', draw: 'Draw tools', import: 'Add', pdf: 'PDF', video: 'Video' };

// Pure. Group assembled rows ({ slice, keys, when, desc }) into display order:
// [{ title, rows: [{ keys, desc, items }] }]. Empty sections are dropped; a section keeps
// its rows in the order they were attached; `items` marks a row that only acts with a selection.
export function sections(rows) {
  const bySlice = new Map();
  for (const r of rows) {
    if (!bySlice.has(r.slice)) bySlice.set(r.slice, []);
    bySlice.get(r.slice).push({ keys: r.keys, desc: r.desc, items: r.when === 'items' });
  }
  const known = SECTION_ORDER.filter((s) => bySlice.has(s));
  const extra = [...bySlice.keys()].filter((s) => !SECTION_ORDER.includes(s));
  const title = (s) => SECTION_TITLE[s] ?? (s.charAt(0).toUpperCase() + s.slice(1));
  return [...known, ...extra].map((s) => ({ title: title(s), rows: bySlice.get(s) }));
}

// Pure. The one line of mouse gestures that are not key rows, shown under the key table so
// the popup is the complete reference. Kept in step with README's sentence of the same name.
export const MOUSE_GESTURES = 'Mouse: drag empty board or middle-drag = pan · wheel = zoom · Shift+wheel = scroll sideways · double-click an item = interact · hold Alt over an item = interact while held · hold Ctrl during a corner drag = free (non-proportional) resize · double-click a corner grip = reset to the imported size · double-click just outside a corner = reset rotation.';

// Build the popup's DOM from grouped sections. Everything is set through textContent: no
// description ever reaches innerHTML. The backdrop is the returned element; the panel is its
// only child, so a click whose target IS the backdrop is by construction outside the panel.
export function render(grouped) {
  const backdrop = document.createElement('div');
  backdrop.className = 'help-backdrop';
  const panel = document.createElement('div');
  panel.className = 'help-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Keyboard shortcuts');
  backdrop.appendChild(panel);

  const title = document.createElement('h2');
  title.className = 'help-title';
  title.textContent = 'Keyboard shortcuts';
  panel.appendChild(title);

  for (const s of grouped) {
    const h = document.createElement('h3');
    h.className = 'help-section';
    h.textContent = s.title;
    panel.appendChild(h);
    for (const r of s.rows) {
      const row = document.createElement('div');
      row.className = 'help-row';
      const keys = document.createElement('span');
      keys.className = 'help-keys';
      r.keys.forEach((k, i) => {
        if (i) keys.appendChild(document.createTextNode(' / '));
        const cap = document.createElement('kbd');
        cap.className = 'help-key';
        cap.textContent = prettyKey(k);
        keys.appendChild(cap);
      });
      const desc = document.createElement('span');
      desc.className = 'help-desc';
      desc.textContent = r.desc;
      row.appendChild(keys);
      row.appendChild(desc);
      if (r.items) {
        const note = document.createElement('span');
        note.className = 'help-note';
        note.textContent = 'with an item selected';
        row.appendChild(note);
      }
      panel.appendChild(row);
    }
  }

  const foot = document.createElement('p');
  foot.className = 'help-foot';
  foot.textContent = MOUSE_GESTURES;
  panel.appendChild(foot);
  return backdrop;
}

export class Help {
  constructor(host) {
    this.host = host;
    this.app = document.getElementById('app');
    this.open = false;
    this.el = null;
    // Read by app's key dispatcher: while true, every key but the two closing chords is
    // swallowed. A getter, like the 'selection' cell, because it changes at runtime.
    host.registerCell('helpOpen', { get: () => this.open });
  }

  toggle() { this.open ? this.close() : this.show(); }

  show() {
    if (this.open) return;
    // Rebuilt on every open so a row attached since the last open is listed.
    this.el = render(sections(this.host.rows()));
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.close(); });
    this.app.appendChild(this.el);
    this.open = true;
  }

  close() {
    if (!this.open) return;
    // Removed outright, not hidden: nothing left to intercept a click or take a tab stop.
    this.el.remove();
    this.el = null;
    this.open = false;
  }
}
