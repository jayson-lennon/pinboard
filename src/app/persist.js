// Persistence: the debounced save and the flush-on-hide.
//
// This is a plain module, not a slice: it owns no view, no keys, and no styles. app/main.js
// calls installPersistence(host) FIRST, before any slice activates, so no slice can emit a
// change before there is a listener to schedule its save.
//
// Every save names the folder this page belongs to (the `folder` the caller passes in), so
// the server can refuse a save from a page whose folder it no longer serves. The token comes
// from the folder guard (app/folder.js), not from the store. A refusal is reported through
// `onRefused` (with the folder the server says it serves), and the guard treats every
// refusal as a mismatch: the page and the server already disagree, so the page reloads.
//
// Only the LEADER saves (see the sync slice). Every path to a save — the debounce, the
// flush when the tab hides, and the heartbeat's save when the server returns — runs through
// `saveNow` or `saveOnHide` here, so both read `leader()` once and stop. A follower still
// receives the leader's board, which marks the store dirty; the flag is cleared on a
// follower so that taking leadership later does not write a stale board on the next change.
import { serialize } from '../core/state.js';

const DEBOUNCE_MS = 1000;

export function installPersistence(host, { fetchFn = fetch, beacon = navigator.sendBeacon?.bind(navigator), setTimer = setTimeout, clearTimer = clearTimeout, folder = () => null, stale = () => false, leader = () => true, page = () => null, roleKnown = () => true, onRoleKnown = () => () => {}, onRefused = () => {} } = {}) {
  const store = host.store();
  let timer = null;

  // The save URL: the folder a page has not yet learned is sent as an empty value (a save
  // that lands before the first ping answered), never as an untagged one. A page the sync
  // socket has named also sends its own id, so the server can tell the leader's save from a
  // follower's; a page with no socket yet sends none and is treated as no connected page.
  const saveUrl = () => {
    const token = folder();
    const own = page();
    const query = token == null ? 'folder=' : `folder=${encodeURIComponent(token)}`;
    return own == null ? `save?${query}` : `save?${query}&page=${own}`;
  };

  // A follower never saves: its board is the leader's, and the server would refuse the write
  // anyway. Its pending save is dropped and the board is left clean — a follower's store is
  // marked dirty by every board it receives, and a stale flag would write that board again
  // the moment the page takes leadership.
  const follower = () => {
    if (leader()) return false;
    clearTimer(timer);
    timer = null;
    store.dirty = false;
    return true;
  };

  // Until the server has named this page's role, nothing is saved. A page boots believing it
  // is the leader (so one device needs no socket), and the theme applied at boot marks the
  // board dirty and schedules a save one second later. If that save left before the socket's
  // first frame it would name no page — and the server refuses a save that is not the
  // connected leader's, so it would fail, stay dirty, and be retried; worse, on a server that
  // knew this page it could race its own hello. The save is HELD, not dropped: the role
  // arrives in a moment, and the save then goes out or is dropped for good, by which role
  // it names.
  const waiting = () => {
    if (roleKnown()) return false;
    clearTimer(timer);
    timer = null;
    return true;
  };
  // The hold is re-armed on every socket drop and lifted by the next hello, so a save the
  // heartbeat asks for on "the server is back" is held here and resumed below, rather than
  // racing the hello that re-names this page.
  onRoleKnown(() => {
    // Resume the SAME debounced save the hold interrupted, never a fresh immediate one: a
    // save fired here would serialize the board as it is at this instant and race the user's
    // first edit, landing an older board on disk after the edit's own save was scheduled.
    // Re-arming keeps one timer for boot and first edit alike, as it was before the hold.
    // A follower's resumed timer meets the follower gate and sends nothing.
    if (store.dirty && !follower()) scheduleSave();
  });

  async function saveNow() {
    clearTimer(timer);
    timer = null;
    // A stale page (its server serves another folder) must not save at all: even a refused
    // write is a request against the wrong project, and the reload owns what happens next.
    if (stale()) return;
    if (waiting()) return;
    if (follower()) return;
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
    if (!store.dirty || stale() || waiting() || follower()) return;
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
