// The two players' shared end-stop maths. Pure at import — nothing here touches the DOM —
// so both types' contracts stay importable in Node (core/state.js imports every type).
//
// The end mark is where playback STOPS WHEN REACHED; it is not a cage for the playhead. A
// player may sit on the far side of it — parked there by a scrub, a frame step, or the stop
// itself — and a play from there must run on to the file's end. So the watch does not ask
// "is the playhead at or past the mark?" but "did the playhead REACH the mark?" — a
// crossing, from a position before it to a position at or after it.

// How far before the end mark a stop lands, in seconds. The watch runs once a frame and the
// media clock moves between polls, so the pause is issued as soon as the playhead is within
// this window: the stop reads as "on the mark" while never overshooting it visibly.
export const STOP_WINDOW = 0.02;

// `prev` is where the playhead was when play began or at the last check; `t` is where it is
// now. True when the playhead reached the end mark on the way from `prev` to `t`: it was
// before the window and is now inside or past it. A play that BEGAN inside the window (a
// second play after a stop) has `prev` already at the mark and so never reads as a crossing —
// that is the whole point, and the reason the watch is armed with the play's own start
// position rather than with zero.
export function reachedEnd(prev, t, end) {
  if (end == null) return false;
  const at = end - STOP_WINDOW;
  return prev < at && t >= at;
}

// ---------- the playhead a player re-opens at ----------
// Where each player's playhead is, by item id, for the life of the page only. A tab switch
// destroys every view and rebuilds them on return, so without this the playhead the presenter
// parked would snap back on every flip; with it, a remount re-opens where it left off. The map
// is empty at a board load — nothing is persisted — so the FIRST mount of an item has nothing
// to restore and opens at its start mark instead. The src is kept with the position: a file
// re-downloaded under the same path is new media, and a position in the old one means nothing
// in it.
//
// The position is written LIVE — at every timeupdate, pause and seek the element reports —
// and not only when the view is destroyed. Destroy was the one writer, so everything depended
// on destroy running, in order, with a usable reading: a mount that is still pending when the
// board tears the tab down holds no view for it to destroy (audio's awaits a dynamic import),
// and a destroy whose element has already lost its resource reads 0. Each lost the position.
// With the write on the element's own clock, the latest position is in the map before
// anything tears the view down, whatever order it happens in.
const playheads = new Map();

// Whether an element's reading is worth remembering: a finite, non-negative position, and —
// when the element's `duration` is given — an element whose duration is known. An element with
// no duration has not loaded its media, so its "position" is the default 0 and not where
// anything was. A caller with no element to ask (a position it already knows is real) passes
// none, and only the position is judged.
export function usablePosition(t, duration) {
  if (!Number.isFinite(t) || t < 0) return false;
  return duration === undefined || (Number.isFinite(duration) && duration > 0);
}

// Remember (or forget, with null) where a player's playhead is, for its item and src.
// `duration` is the element's own: a reading from an element with none is refused, and an
// existing entry is left alone — a fresh element reporting 0 before its open seek must never
// erase the position the view that replaces it is about to restore.
export function rememberPlayhead(id, src, t, duration) {
  if (t == null) playheads.delete(id);
  else if (usablePosition(t, duration)) playheads.set(id, { src, t });
}

// Where a player re-opens: the remembered position for this item and THIS src, or null when
// there is none — the first mount after a board load, or a file that changed under the item.
export function recallPlayhead(id, src) {
  const p = playheads.get(id);
  return p && p.src === src ? p.t : null;
}

// The position a player opens at: where it was left, if this page remembers one for the
// item and its file; otherwise the FIRST range's start (0 for an item with none). A number
// either way. `ranges` is the item's ranges array (see ranges.js); a bare number is still
// accepted, so a caller holding only a start keeps working.
export function openPosition(id, src, ranges) {
  const t = recallPlayhead(id, src);
  if (t != null) return t;
  const first = Array.isArray(ranges) ? ranges[0]?.start : ranges;
  return Number.isFinite(first) ? first : 0;
}
