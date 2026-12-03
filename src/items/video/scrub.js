// A scrub's seek queue of depth one: latest wins, never a backlog.
//
// A <video> seek is asynchronous and the element serialises writes to currentTime — a write
// during an in-flight seek queues rather than replaces it. A seek per pointermove therefore
// grows a queue of (moves per decode) − 1, and on a long-GOP file the picture falls seconds
// behind the thumb and stays there until the backlog drains.
//
// So the pointer never seeks. It only names a target. A tick (every 50 ms, so at most 20 seeks
// a second) marks the target pending, and a seek is issued only when none is in flight — and
// to whatever the target is at that moment, so the queue is always exactly the freshest want.
// When the decoder reports a seek complete, the next is issued at once: no idle gap.
//
// Pure: the seek, the timers, and the tick length are injected, so the unit tier drives it with
// a counted seek and a captured tick. Pure at import — nothing here touches the DOM.

// The scrub's seek cadence: one seek may be issued per tick, so at most twenty a second.
export const SCRUB_TICK_MS = 50;

// `seek(t)` issues one seek (the caller sets currentTime); `settled()` is the caller's way to
// say the element reported the previous seek complete.
export function makeScrubQueue({ seek, setInterval: si = globalThis.setInterval, clearInterval: ci = globalThis.clearInterval, tickMs = SCRUB_TICK_MS }) {
  let target = null;        // the freshest position the pointer asked for; null when not scrubbing
  let pending = false;      // a tick has asked for a seek at `target`
  let inFlight = false;     // a seek has been issued and not yet reported complete
  let timer = null;
  // Issue the freshest want if there is one and the decoder is free.
  const drain = () => { if (pending && !inFlight) { pending = false; inFlight = true; seek(target); } };
  return {
    // A press: name the target and seek at once, so the first frame answers the press; then
    // let the tick pace the rest of the drag.
    start(t) {
      target = t; pending = true; drain();
      if (timer != null) ci(timer);
      timer = si(() => { pending = target != null; drain(); }, tickMs);
    },
    // A move: only name the target. Never a seek — the tick and the decoder pace those.
    move(t) { target = t; },
    // The element finished a seek: the decoder is free, so take the freshest want now.
    settled() { inFlight = false; drain(); },
    // The gesture ended: stop the tick and land exactly on the final position, once. Safe to
    // call twice; the second call finds no target and does nothing.
    release() {
      if (timer != null) ci(timer);
      timer = null; pending = false; inFlight = false;
      if (target != null) seek(target);
      target = null;
    },
    get target() { return target; },
  };
}
