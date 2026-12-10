// The heartbeat: the ONE thing that decides the server is down. It probes /ping on a timer
// and tells its two callbacks about the edges — nothing else in the app knows the overlay
// exists, and no request site is consulted: a failed probe is the whole rule.
//
// A plain module like persist.js: it owns no view, no keys, and no styles. fetch and the
// timers are injected so the state machine is unit-testable in Node with no clock.
//
// Cadence: every ONLINE_MS while the server answers, every OFFLINE_MS once it has stopped,
// so a dead server is noticed within one healthy interval and a recovered one is picked up
// fast. A probe that never answers (a wedged server, not a dead one) is aborted after
// PROBE_TIMEOUT_MS so the in-flight lock can never be held forever.

const ONLINE_MS = 5000;
const OFFLINE_MS = 2000;
const PROBE_TIMEOUT_MS = 2000;

// The folder header the server answers every probe with (see pinboard-host's Project). The
// heartbeat forwards it to `onAnswer`, which is how the page learns that the server it is
// talking to still serves its own folder.
export const FOLDER_HEADER = 'x-pinboard-folder';
// The answer is same-origin, so the header is always readable when the server sent it. An
// answer without it (an older server, a proxy) reports null, which the guard ignores.
const readFolder = (r) => r.headers?.get(FOLDER_HEADER) ?? null;

// installHeartbeat({ fetchFn, setTimer, clearTimer, onOffline, onOnline, onAnswer }) → { beat, state, stop }
//
//   onOffline()   fires once on the online → offline edge
//   onOnline()    fires once on the offline → online edge
//   onAnswer(f)   fires after EVERY successful probe with the folder it reported (null when
//                 the probe carried none). The folder guard reads it: a page whose server
//                 now serves another folder reloads, whether or not an outage was seen.
//   beat()        one probe; resolves once the callbacks have run and the next probe is
//                 scheduled. Safe to call at any time: a probe already in flight makes it a
//                 no-op, so the interval can never stack requests.
//   state()       'online' | 'offline'
//   stop()        cancels the next probe; the heartbeat stays down until beat() is called again
//
// The first probe fires on install, so the app is never blind for its first interval.
export function installHeartbeat({
  fetchFn = fetch,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onOffline = () => {},
  onOnline = () => {},
  onAnswer = () => {},
} = {}) {
  let state = 'online';
  let inFlight = false;
  let timer = null;

  async function beat() {
    if (inFlight) return;
    inFlight = true;
    if (timer !== null) clearTimer(timer);
    timer = null;

    let ok;
    let folder = null;
    try {
      // One AbortController per probe: the timeout aborts THIS request and nothing else.
      const ctrl = new AbortController();
      const abortTimer = setTimer(() => ctrl.abort(), PROBE_TIMEOUT_MS);
      const r = await fetchFn('ping', { method: 'HEAD', cache: 'no-store', signal: ctrl.signal });
      clearTimer(abortTimer);
      ok = r.ok;
      if (ok) folder = readFolder(r);
    } catch {
      // A refused connection, a reset, or the abort above: all mean "no answer".
      ok = false;
    } finally {
      inFlight = false;
    }

    // The folder is read on EVERY answer, not only on the reconnect edge: a server that took
    // the port while the tab sat idle never produces an outage, so the edge would never fire.
    if (ok) onAnswer(folder);
    if (ok && state === 'offline') { state = 'online'; onOnline(); }
    if (!ok && state === 'online') { state = 'offline'; onOffline(); }
    timer = setTimer(beat, state === 'offline' ? OFFLINE_MS : ONLINE_MS);
  }

  function stop() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  beat();
  return { beat, state: () => state, stop };
}
