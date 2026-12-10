// Persistence: the debounced save and the flush-on-hide.
//
// This is a plain module, not a slice: it owns no view, no keys, and no styles. app/main.js
// calls installPersistence(host) FIRST, before any slice activates — board's persistCamera()
// emits 'camera' and relies on a listener already being registered (contract Trap 4).
//
// Every save names the folder this page belongs to (the `folder` the caller passes in), so
// the server can refuse a save from a page whose folder it no longer serves. The token comes
// from the folder guard (app/folder.js), not from the store. A refusal is reported through
// `onRefused` (with the folder the server says it serves), and the guard treats every
// refusal as a mismatch: the page and the server already disagree, so the page reloads.
import { serialize } from '../core/state.js';

const DEBOUNCE_MS = 1000;

export function installPersistence(host, { fetchFn = fetch, beacon = navigator.sendBeacon?.bind(navigator), setTimer = setTimeout, clearTimer = clearTimeout, folder = () => null, stale = () => false, onRefused = () => {} } = {}) {
  const store = host.store();
  let timer = null;

  // The save URL: the folder a page has not yet learned is sent as an empty value (a save
  // that lands before the first ping answered), never as an untagged one.
  const saveUrl = () => {
    const token = folder();
    return token == null ? 'save?folder=' : `save?folder=${encodeURIComponent(token)}`;
  };

  async function saveNow() {
    clearTimer(timer);
    timer = null;
    // A stale page (its server serves another folder) must not save at all: even a refused
    // write is a request against the wrong project, and the reload owns what happens next.
    if (stale()) return;
    const url = saveUrl();
    store.dirty = false;
    try {
      const r = await fetchFn(url, { method: 'POST', body: serialize(store.board), headers: { 'Content-Type': 'application/json' } });
      // A refusal (the server serves another folder, or a transient failure) is a failed
      // save: the board stays dirty so it is retried, and the page never believes a write
      // landed that did not.
      if (!r.ok) {
        store.dirty = true;
        // A 409 names the folder the server does serve: hand it to the guard, which latches
        // stale and reloads the page. Any other failure is a plain failed save.
        const reply = await r.json?.().catch(() => null);
        if (reply?.folder) onRefused(reply.folder);
      }
    } catch { store.dirty = true; }
  }
  function scheduleSave(delay = DEBOUNCE_MS) {
    clearTimer(timer);
    timer = setTimer(saveNow, delay);
  }
  function saveOnHide() {
    if (!store.dirty || stale()) return;
    // sendBeacon cannot set headers, so the folder rides in the URL — encoded, since a
    // project path is not necessarily ASCII.
    beacon?.(saveUrl(), serialize(store.board));
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveOnHide(); });
  window.addEventListener('pagehide', saveOnHide);

  // Every change and every camera move schedules a save; a camera move also marks dirty.
  store.on((kind) => { if (kind === 'change' || kind === 'camera') scheduleSave(); });
  store.on((kind) => { if (kind === 'camera') store.dirty = true; });

  return { scheduleSave, saveNow };
}
