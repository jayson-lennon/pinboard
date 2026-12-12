// The composition root. This is the one file that reads index.html, builds the host, loads
// the board, runs the boot list, and binds app's own key bindings (undo, redo). It names no
// tool, no item type, no theme mode, and holds no handler for either: those belong to the
// slices, which contribute them through host.
import { Store, normalize } from '../core/state.js';
import { activeScope, eventToKey, isTextInput, lookup } from '../core/keymap.js';
import { Host } from './host.js';
import { activateAll } from './bootstrap.js';
import { APP_BINDINGS } from './bindings.js';
import { FOLDER_HEADER } from './heartbeat.js';

const app = document.getElementById('app');

// The folder the server reports on its first ping: the project this page belongs to. Read
// before the board and before any save can be scheduled, so the first save (themes emit one
// about a second after boot) already names the right folder. Null when the server answered
// without it or did not answer — the folder guard then adopts the first folder a later probe
// reports.
//
// Read BEFORE board.json on purpose: if a swap lands between the two requests, the page then
// holds the OLD folder's token with the NEW folder's board, and its save is refused. The
// other order would hold the old board with the new token — a save the server would accept.
async function bootFolder(fetchFn = fetch) {
  try {
    const r = await fetchFn('ping', { method: 'HEAD', cache: 'no-store' });
    return r.ok ? (r.headers.get(FOLDER_HEADER) ?? null) : null;
  } catch { return null; }
}

async function main() {
  const store = new Store();
  // The folder first (see bootFolder), then the board: a swap between the two leaves the page
  // with an old token, whose save the new server refuses.
  const folder = await bootFolder();
  // The server answers 204 when no board exists yet (fresh project); start empty then.
  try {
    const r = await fetch('board.json', { cache: 'no-store' });
    if (r.status === 200) store.board = normalize(await r.json());
  } catch { /* start empty */ }

  const host = new Host(store);
  // Published before any slice activates: the folder guard (bootstrap step 1) reads it, and
  // every save names it. A page that is later told a different folder reloads.
  host.registerCell('bootFolder', folder);
  const handles = await activateAll(host);

  // ---------- app's own bindings: undo / redo (one stack for strokes and items) ----------
  const undo = () => { if (store.history.undo()) host.emit('change'); };
  const redo = () => { if (store.history.redo()) host.emit('change'); };
  const APP_RUN = { 'ctrl+z': undo, 'ctrl+shift+z': redo, 'ctrl+y': redo };
  host.attachBindings(APP_BINDINGS.map((r) => ({ ...r, run: APP_RUN[r.keys[0]] })));

  // ---------- key dispatch: the app is first in the capture phase, and stands aside for an
  // interacted item ----------
  // The listener is on `document` in the CAPTURE phase, so it sees every key before any
  // element does. The one question it asks is whether an item is interacted. If one is, the
  // item owns the keyboard: the app returns and the event continues down to the item (its
  // textarea, its player, whatever it is), which decides what its keys do. If none is, these
  // are the board's keys: the app runs the key's binding and STOPS the event, so nothing
  // downstream — a focused element, the page — also acts on a key the board has taken.
  // There is no text-input special case: a label is interacted while it is typed in, so its
  // keys never come near this lookup.
  // The cell that puts the app into the 'selected' scope. It counts the item selection AND
  // a selected connection: a line selected while no item is selected must still reach Delete.
  host.registerCell('selection', {
    size: () => handles.board.selected.size + (host.cell('connections')?.selected ? 1 : 0),
  });
  const onKeydown = (e) => {
    // While the server is offline the overlay is modal with NO escape: every key is swallowed
    // before anything else looks at it, so a label that held focus cannot keep taking text
    // under the overlay and Escape cannot close help or anything else run.
    if (host.cell('offline')?.get()) { e.preventDefault(); e.stopPropagation(); return; }
    // While the shortcuts popup is open it is modal: only the two chords that close it reach
    // the bindings, and every other key is stopped so neither a slice nor the browser acts on
    // it (a stray Delete must not remove a tab while the user reads help). This gate is before
    // the interact gate because the popup is ALREADY open: it must always be closable.
    if (host.cell('helpOpen')?.get()) {
      const key = eventToKey(e);
      const closes = key === 'shift+/' || key === 'escape';
      const binding = closes ? host.bindings().find((r) => r.keys.includes(key) && r.when === 'always') : null;
      e.preventDefault(); e.stopPropagation();
      if (binding?.run) binding.run(e);
      return;
    }
    // A follower owns none of the board's keys: its board is the leader's, and undo, a tool,
    // a nudge or a new tab would change a board it does not command. ONE binding is still
    // live — the speaker notes toggle, which is the reason a follower exists and touches no
    // model — so the gate reads the binding, not the key: it is the notes slice's or nothing.
    // The event is stopped either way, so neither a slice nor the browser acts on it.
    if (!host.leader) {
      e.preventDefault();
      e.stopPropagation();
      const key = eventToKey(e);
      if (!key) return;
      const binding = lookup(host.bindings(), key, 'always');
      if (binding?.slice === 'notes') binding.run(e);
      return;
    }
    // A key addressed to a text field is the field's — an interacted item's (a label's
    // textarea), or any other input the user is typing in (the tab-rename field). The DOM
    // target decides, before any binding is consulted: this listener is in the capture
    // phase, so without this it would run the board's keys over the user's typing.
    if (isTextInput(e.target)) return;
    // An interacted item owns the keyboard. Let the event through untouched.
    if (host.cell('interacted')?.get()) return;
    // Nothing is interacted: these are the board's keys. 'selected' bindings need a selection;
    // 'always' bindings fire regardless. Both are answered with nothing interacted.
    const key = eventToKey(e);
    if (!key) return;
    const scope = activeScope(!!host.cell('selection').size());
    // Shift is a constraint modifier (nudge 10px, etc.): "shift+arrowdown" falls back to
    // the plain "arrowdown" binding and the handler reads e.shiftKey. Only when the
    // shift-chord itself is not a binding (shift+delete is a real binding).
    const plain = key.startsWith('shift+') ? key.slice(6) : key;
    const bindings = host.bindings();
    const useKey = lookup(bindings, key, scope) ? key : (lookup(bindings, plain, scope) ? plain : null);
    const binding = useKey ? lookup(bindings, useKey, scope) : null;
    if (binding?.run) { e.preventDefault(); e.stopPropagation(); binding.run(e); }
  };
  document.addEventListener('keydown', onKeydown, true);

  handles.draw.setTool('select');
  host.toast('pinboard ready');

  // Test hook: the e2e specs read board state and drive slices through this one object.
  app.__pinboard = { ...handles, store, host, setTool: (t) => handles.draw.setTool(t) };
}

main();
