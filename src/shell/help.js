// The shortcuts popup: every keybind the app has, grouped by section, opened with ? and
// closed with Escape, ? or a click outside. It is built from the assembled key bindings at open
// time (host.bindings()), so a binding added by any slice appears here without touching this file.
//
// The grouping is pure (sections) and unit-tested; the DOM half (Help) is screen-only.
import { prettyKey } from '../core/keymap.js';
import { CONFIG, MOD_LABEL } from '../core/keys.js';

// The order the popup shows the slice sections in, and what each binding's `slice` tag is called
// on screen. A slice not listed here (a future slice) is appended after these, titled by name.
const SECTION_ORDER = ['app', 'shell', 'board', 'draw', 'connections', 'notes', 'import'];
const SECTION_TITLE = { app: 'General', shell: 'Tabs', board: 'Items', draw: 'Draw tools', connections: 'Connections', notes: 'Speaker notes', import: 'Add' };

// Pure. Group assembled bindings ({ slice, keys, when, desc }) into display order:
// [{ title, bindings: [{ keys, desc }] }]). Grouping is by SCOPE:
//   - an `always` binding goes under its slice's section;
//   - a `selected` binding goes under "Selected items" (it fires while anything is selected).
// The table is about the board only — an item's own keys are the item's and never appear here.
// Empty sections are dropped; a section keeps its bindings in the order they were attached.
export function sections(bindings) {
  const byKey = new Map();
  // `items` marks a binding that only acts with a selection, for the "with an item selected" label.
  const push = (key, r, items) => {
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ keys: r.keys, desc: r.desc, items });
  };
  for (const r of bindings) {
    if (r.when === 'selected') push('\u0000selected', r, true);
    else push(r.slice, r, false);
  }
  const slices = [...SECTION_ORDER.filter((s) => byKey.has(s)), ...[...byKey.keys()].filter((s) => !SECTION_ORDER.includes(s) && s !== '\u0000selected')];
  const title = (s) => SECTION_TITLE[s] ?? (s.charAt(0).toUpperCase() + s.slice(1));
  const out = slices.map((s) => ({ title: title(s), bindings: byKey.get(s) }));
  // "Selected items" sits after the slice sections: the manipulation verbs read as board-level.
  if (byKey.has('\u0000selected')) out.push({ title: 'Selected items', bindings: byKey.get('\u0000selected') });
  return out;
}

// Pure. The one line of mouse gestures that are not key bindings, shown under the key table so
// the popup is the complete reference.
export const MOUSE_GESTURES = `Mouse: drag empty board or middle-drag = pan · wheel = zoom · Shift+wheel = scroll sideways · Shift-click an item = add it to or remove it from the selection · Shift-drag empty board = select every item the rectangle touches (added to the selection) · drag any selected item = move the whole selection · double-click an item = interact · hold ${MOD_LABEL[CONFIG.interactModifier]} = show every item's command bar, and the item under the pointer is interacted while held · hold Ctrl during a corner drag = free (non-proportional) resize · double-click a corner grip = reset to the imported size · double-click just outside a corner = reset rotation · click Leader | Follower on a page that is following = take leadership (the other pages then follow this one).`;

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
    for (const r of s.bindings) {
      const binding = document.createElement('div');
      binding.className = 'help-binding';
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
      binding.appendChild(keys);
      binding.appendChild(desc);
      if (r.items) {
        const label = document.createElement('span');
        label.className = 'help-note';
        label.textContent = 'with an item selected';
        binding.appendChild(label);
      }
      panel.appendChild(binding);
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
    // Rebuilt on every open so a binding attached since the last open is listed.
    this.el = render(sections(this.host.bindings()));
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
