// Persistence: the debounced save and the flush-on-hide.
//
// This is a plain module, not a slice: it owns no view, no keys, and no styles. app/main.js
// calls installPersistence(host) FIRST, before any slice activates — board's persistCamera()
// emits 'camera' and relies on a listener already being registered (contract Trap 4).
import { serialize } from '../core/state.js';

const DEBOUNCE_MS = 1000;

export function installPersistence(host, { fetchFn = fetch, beacon = navigator.sendBeacon?.bind(navigator), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const store = host.store();
  let timer = null;

  async function saveNow() {
    clearTimer(timer);
    timer = null;
    store.dirty = false;
    try {
      await fetchFn('save', { method: 'POST', body: serialize(store.board), headers: { 'Content-Type': 'application/json' } });
    } catch { store.dirty = true; }
  }
  function scheduleSave(delay = DEBOUNCE_MS) {
    clearTimer(timer);
    timer = setTimer(saveNow, delay);
  }
  function saveOnHide() {
    if (!store.dirty) return;
    beacon?.('save', serialize(store.board));
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveOnHide(); });
  window.addEventListener('pagehide', saveOnHide);

  // Every change and every camera move schedules a save; a camera move also marks dirty.
  store.on((kind) => { if (kind === 'change' || kind === 'camera') scheduleSave(); });
  store.on((kind) => { if (kind === 'camera') store.dirty = true; });

  return { scheduleSave, saveNow };
}
