// The composition root. This is the one file that reads index.html, builds the host, loads
// the board, runs the boot list, and binds app's own key bindings (undo, redo). It names no
// tool, no item type, no theme mode, and holds no handler for either: those belong to the
// slices, which contribute them through host.
import { Store, normalize } from '../core/state.js';
import { activeScope, eventToKey, isTextInput, lookup } from '../core/keymap.js';
import { Host } from './host.js';
import { activateAll } from './bootstrap.js';
import { APP_BINDINGS } from './bindings.js';

const app = document.getElementById('app');

async function main() {
  const store = new Store();
  // The server answers 204 when no board exists yet (fresh project); start empty then.
  try {
    const r = await fetch('board.json', { cache: 'no-store' });
    if (r.status === 200) store.board = normalize(await r.json());
  } catch { /* start empty */ }

  const host = new Host(store);
  const handles = await activateAll(host);

  // ---------- app's own bindings: undo / redo (one stack for strokes and items) ----------
  const undo = () => { if (store.history.undo()) host.emit('change'); };
  const redo = () => { if (store.history.redo()) host.emit('change'); };
  const APP_RUN = { 'ctrl+z': undo, 'ctrl+shift+z': redo, 'ctrl+y': redo };
  host.attachBindings(APP_BINDINGS.map((r) => ({ ...r, run: APP_RUN[r.keys[0]] })));

  // ---------- key dispatch: one lookup over every slice's bindings ----------
  // The active scope is decided by core's rule from two published facts: the interacted
  // item's type (the board's 'interacted' cell) and whether anything is selected (the
  // 'selection' cell, which app owns because it reads the board's selection directly).
  // Keys are mapped by canvas when nothing is interacted and by item when something is.
  host.registerCell('selection', { size: () => handles.board.selected.size });
  const onKeydown = (e) => {
    // While the server is offline the overlay is modal with NO escape: every key is swallowed
    // before anything else looks at it — before isTextInput, so a note that held focus cannot
    // keep taking text under the overlay, and before the help gate, so Escape cannot close
    // help or anything else run. The cell is a getter, like 'helpOpen', read live.
    if (host.cell('offline')?.get()) { e.preventDefault(); return; }
    if (isTextInput(e.target)) return;
    const key = eventToKey(e);
    if (!key) return;
    // While the shortcuts popup is open it is modal: only the two chords that close it reach
    // the bindings, and every other key is swallowed with preventDefault so neither a slice nor
    // the browser acts on it (a stray Delete must not remove a tab while the user reads help).
    // The cell exposes a getter — like 'selection' — because the state changes at runtime.
    if (host.cell('helpOpen')?.get()) {
      const closes = key === 'shift+/' || key === 'escape';
      const binding = closes ? host.bindings().find((r) => r.keys.includes(key) && r.when === 'always') : null;
      e.preventDefault();
      if (binding?.run) binding.run(e);
      return;
    }
    const scope = activeScope(host.cell('interacted')?.type() ?? null, !!host.cell('selection').size());
    // Shift is a constraint modifier (nudge 10px, etc.): "shift+arrowdown" falls back to
    // the plain "arrowdown" binding and the handler reads e.shiftKey. Only when the
    // shift-chord itself is not a binding (shift+delete / shift+home are real bindings).
    const plain = key.startsWith('shift+') ? key.slice(6) : key;
    const bindings = host.bindings();
    const useKey = lookup(bindings, key, scope) ? key : (lookup(bindings, plain, scope) ? plain : null);
    if (!useKey) return;
    const binding = lookup(bindings, useKey, scope);
    if (binding?.run) { e.preventDefault(); binding.run(e); }
  };
  document.addEventListener('keydown', onKeydown);

  handles.draw.setTool('select');
  host.toast('pinboard ready');

  // Test hook: the e2e specs read board state and drive slices through this one object.
  app.__pinboard = { ...handles, store, host, setTool: (t) => handles.draw.setTool(t) };
}

main();
