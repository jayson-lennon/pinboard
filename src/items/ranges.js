// The two players' shared range model. Pure at import — nothing here touches the DOM — so both
// types' contracts stay importable in Node (core/state.js imports every type).
//
// A player holds ANY NUMBER of ranges, each `{ start, end }` in seconds: `end` is null for an
// open range (a start with no end yet). Ranges are kept in STORED ORDER — the order they were
// opened in — because two things read it: a range's colour rotates by its index, and "the newest
// open range" is the last open one in the array. Ranges may overlap; nothing here sorts them by
// time, and nothing here enforces an order between them.
//
// Every function here is a pure function over an array of ranges and returns a NEW array; the
// view owns the one write to the item (through the funnel that records history).

// How close, in seconds, the playhead must be to a start for "strictly before / after" to read
// it as ON that start rather than beside it. The same window the end-stop uses (playrange.js):
// a jump lands within it, and Back from a start must go to the PREVIOUS one, never re-land on
// the same spot and look broken.
export const ON_WINDOW = 0.02;

// The item's ranges from a raw record: an array of `{ start, end }` with finite, non-negative
// seconds, `end` null when absent or not after `start`. Anything that is not an array, or an
// entry that is not an object with a readable start, is dropped — junk in loads as fewer ranges,
// never a crash. The order is the record's.
export function normalizeRanges(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const r of v) {
    if (!r || typeof r !== 'object') continue;
    const s = Number(r.start);
    if (!Number.isFinite(s) || s < 0) continue;
    const start = s;
    let end = null;
    if (r.end != null && r.end !== '') {
      const e = Number(r.end);
      if (Number.isFinite(e) && e > start) end = Math.max(0, e);
    }
    out.push({ start, end });
  }
  return out;
}

// The ranges as the item stores them on disk: `ranges` itself when there is at least one, and
// nothing at all when there is none — so an item with no ranges round-trips byte-identically,
// the rule every optional field follows. Each range is a fresh `{ start, end }`, in order.
export function serializeRanges(ranges) {
  const rs = normalizeRanges(ranges);
  if (rs.length === 0) return {};
  return { ranges: rs.map((r) => ({ start: r.start, end: r.end })) };
}

// A range with this start and no end.
const open = (t) => ({ start: Math.max(0, t), end: null });

// ---------- reading ----------

// The start of the range whose start is nearest and STRICTLY before `t`: the Back button's
// destination. A start the playhead is ON (within ON_WINDOW) does not count as before it. With
// no such start, 0 — the start of the item.
export function prevStart(ranges, t) {
  let best = 0;
  for (const r of ranges ?? []) {
    if (r.start < t - ON_WINDOW && r.start > best) best = r.start;
  }
  return best;
}

// The start of the range whose start is nearest and STRICTLY after `t`: the Forward button's
// destination. A start the playhead is ON does not count as after it. With no such start, null —
// the caller seeks to the FILE's end, the item's forward boundary when no range lies ahead.
export function nextStart(ranges, t) {
  let best = null;
  for (const r of ranges ?? []) {
    if (r.start > t + ON_WINDOW && (best == null || r.start < best)) best = r.start;
  }
  return best;
}

// The first end mark at or after `from` seconds — where a play from `from` stops — or null
// when no closed range ends ahead of it. The stop watch is armed for THIS mark and no other: a
// jump past the first end mark must stop at the next one, not at one behind the playhead.
// A mark the playhead is already ON (within the stop window) is skipped: a play from the mark
// plays on, exactly as with a single range.
export function nextEnd(ranges, from, window = ON_WINDOW) {
  let best = null;
  for (const r of ranges ?? []) {
    if (r.end != null && r.end > from + window && (best == null || r.end < best)) best = r.end;
  }
  return best;
}

// The index of the range at `t`: the one whose span holds the playhead (an open range holds
// everything from its start on), else the one whose start is nearest. -1 when there are none.
// This is the range Shift+End removes and the one the length label describes.
export function rangeAt(ranges, t) {
  const rs = ranges ?? [];
  let best = -1, bestD = Infinity;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i];
    const inside = r.start - ON_WINDOW <= t && (r.end == null || t <= r.end + ON_WINDOW);
    if (inside) return i;
    const d = Math.abs(r.start - t);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

// The index of the NEWEST open range — the last one in stored order with no end — or -1 when
// every range is closed (or there are none). This is the range End closes.
export function newestOpen(ranges) {
  const rs = ranges ?? [];
  for (let i = rs.length - 1; i >= 0; i--) if (rs[i].end == null) return i;
  return -1;
}

// ---------- writing (each returns a new array, or the SAME array when nothing changed) ----------

// Open a new start-only range at `t`. Appended, so it is the newest open one End will close.
export function openRange(ranges, t) {
  return [...(ranges ?? []), open(t)];
}

// Close the newest open range at `t`: its end becomes `t` when `t` is after its start. The
// array is returned unchanged when no range is open or `t` would not be after that start.
export function closeNewest(ranges, t) {
  const i = newestOpen(ranges);
  if (i < 0 || !(t > (ranges[i].start))) return ranges ?? [];
  const out = ranges.slice();
  out[i] = { start: out[i].start, end: t };
  return out;
}

// Remove the range at `t` (see rangeAt). Unchanged when there is none.
export function removeAt(ranges, t) {
  const i = rangeAt(ranges, t);
  if (i < 0) return ranges ?? [];
  const out = ranges.slice();
  out.splice(i, 1);
  return out;
}

// Set one range's start and end by index — the handle drag's one write on release. `end` is
// nulled when it is not after the new start. Unchanged when the index is out of range.
export function setRange(ranges, i, start, end) {
  const rs = ranges ?? [];
  if (!(i >= 0 && i < rs.length)) return rs;
  const s = Math.max(0, start);
  const e = end != null && Number.isFinite(end) && end > s ? end : null;
  const out = rs.slice();
  out[i] = { start: s, end: e };
  return out;
}
