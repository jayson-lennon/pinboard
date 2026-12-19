// Audio item. A wavesurfer.js waveform over a hidden <audio> element, with one REGION per
// range the item has, each region being that range's start/end marks (drag its handles to move
// them). Ranges may overlap and are coloured in turn from the theme's range palette. Play
// starts from the playhead wherever a scrub or a stop left it. Back and Forward seek to the
// previous or next range start and never change whether the item is playing. The playhead
// always stops at the end of an audio track, and stops when it REACHES an end mark from before
// it — from at or past the last end mark a play runs on to the track's end (an end mark is
// where playback stops, never a cage: see playrange.js). It is never rewound by either.
//
// Every interactive surface — seek, scrub, the region's handles, the toolbar, the mark keys —
// is live only while the item is interacted; otherwise the waveform is a still picture.
//
// The contract half is pure and safe to import in Node (core/state.js imports every type).
// `mount` is the only DOM-touching export, and it is the only place wavesurfer is imported —
// dynamically — so this module never drags the library into the unit tier.
import { pinsUrl, placeholder, withCaptureFields, CAPTURE_CONTROLS } from '../common.js';
import { mountAudioToolbar } from './toolbar.js';
import { fmt } from './format.js';
import { clampVolume, notchVolume, makeWheelNotches, handleMuteKey, makeVolumeBurst } from '../volume.js';
import { reachedEnd, STOP_WINDOW, rememberPlayhead, openPosition } from '../playrange.js';
import {
  normalizeRanges, serializeRanges, prevStart, nextStart, nextEnd, rangeAt,
  openRange as openRangeAt, closeNewest as closeNewestIn, removeAt as removeAtIn, setRange,
} from '../ranges.js';

export const type = 'audio';
export const extensions = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba'];
export const mime = (file) => !!file?.type?.startsWith('audio/');

// `ranges` is the item's start/end ranges — any number, each a `{ start, end }` in seconds with
// `end` null for an open one (see ranges.js) — and the only home of its marks: the old `start`
// and `end` fields are not read, so a board saved before ranges loads with none.
// The volume is the two players' shared shape: a level in 0..1 (absent is 1, a non-number
// is 1, a number outside the range clamps to the nearer end) and a mute flag that is true
// only for a literal true. Both are saved settings, never undo steps.
function normalizeOwn(v) {
  const out = { ranges: normalizeRanges(v?.ranges), volume: clampVolume(v?.volume) };
  if (v?.muted === true) out.muted = true;
  return out;
}
// The capture field (`url`) rides along after the range: an audio file fetched from a web
// address can be re-downloaded from the chip row, like a video's or an image's.
// `volume` and `muted` are written only when non-default, so a board saved before they were
// stored round-trips byte-identically (the same rule `fps` and `subs` follow).
const serializeOwn = (it) => {
  const out = serializeRanges(it.ranges);
  const volume = clampVolume(it.volume);
  if (volume !== 1) out.volume = volume;
  if (it.muted === true) out.muted = true;
  return out;
};
const fields = withCaptureFields({ normalize: normalizeOwn, serialize: serializeOwn });
export const normalize = fields.normalize;
export const serialize = fields.serialize;
export const copy = fields.copy;
export const controls = CAPTURE_CONTROLS;

// A waveform is a strip: wide and short, the shape the user sized their own audio items to.
// The corner-grip double-click restores this as the import size.
export const initialSize = () => ({ w: 500, h: 80 });

// A new item of this type from an imported file: a fixed size, never read from the file.
export const create = () => initialSize();

// A new audio item has no ranges.
export const defaults = () => ({ ranges: [] });

// The range label's horizontal breathing room on top of its text, in px, when deciding
// whether the range is wide enough to show it.
const LABEL_PADDING = 8;

// The Home / End keys are the audio item's own, over its ranges: Home opens a new range at the
// playhead, End closes the newest open one there, Shift+Home removes every range, Shift+End
// removes the one at the playhead. They are handled on the item's element and are in no key
// table — an interacted item owns the keyboard (the app's capture-phase listener stands
// aside), so this only ever runs while the item is interacted. Pure over its inputs so the
// unit tier can drive it: `e` is { key, shiftKey, preventDefault() }, `view` is
// { openRange(), closeNewest(), clearRanges(), removeAt() }, `report` is { toast(msg) }. The
// view's own range functions record history and emit, so there is nothing to report as
// changed. Returns true when it took the key. A key whose gesture changes nothing (End with
// no open range) is still TAKEN — the key is the item's — but says nothing.
export function handleMarkKey(e, view, report) {
  const k = e.key;
  if (k === 'Home' && !e.shiftKey) {
    e.preventDefault();
    report.toast(`range opened: ${view.openRange().toFixed(2)}s`);
    return true;
  }
  if (k === 'End' && !e.shiftKey) {
    e.preventDefault();
    const closed = view.closeNewest();
    if (closed) report.toast(`end mark: ${closed.toFixed(2)}s`);
    return true;
  }
  if (k === 'Home' && e.shiftKey) {
    e.preventDefault();
    view.clearRanges();
    return true;
  }
  if (k === 'End' && e.shiftKey) {
    e.preventDefault();
    view.removeAt();
    return true;
  }
  return false;
}

// The colours the waveform draws with, read from the active theme's CSS variables. Read at
// mount and again on every theme change; nothing here is hard-coded. Returns resolved strings
// because wavesurfer paints with canvas, which cannot read a var().
// The range's fill: the theme's foreground at low alpha, so the waveform shows through it and
// the playhead (the accent) is the one line the eye finds. Any CSS colour the theme writes is
// resolved through a 1x1 canvas — the browser's own parser — and re-emitted as rgba(); a value
// it cannot resolve falls back to a neutral tint rather than throwing.
function tint(fg, alpha) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    g.fillStyle = '#000';
    g.fillStyle = fg;
    g.fillRect(0, 0, 1, 1);
    const [r, g_, b] = g.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g_}, ${b}, ${alpha})`;
  } catch {
    return `rgba(128, 128, 128, ${alpha})`;
  }
}
// The theme's range palette: --range-1..6, each resolved through the canvas to an rgba()
// (the plugin paints a region's body INLINE from its `color`, so a var() would never resolve
// inside its shadow root), and a theme that omits one falls back to RANGE_FALLBACK. The
// palette's order is the variables' order; a range's index picks its colour by modulo.
export const RANGE_FALLBACK = ['#00bab4', '#bab408', '#ba0ab7', '#12ba1d', '#ba1313', '#dddddd'];
function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
  const accent = v('--accent', '#e6a23c');
  return {
    wave: v('--fg-dim', 'rgba(255,255,255,0.45)'),
    progress: accent,
    cursor: accent,
    // The six range colours: 30% tints for the regions' bodies (painted inline by the plugin,
    // so overlapping ranges read as two colours where they cross) and solid for their handles.
    range: RANGE_FALLBACK.map((fb, i) => tint(v(`--range-${i + 1}`, fb), 0.3)),
    rangeSolid: RANGE_FALLBACK.map((fb, i) => tint(v(`--range-${i + 1}`, fb), 1)),
  };
}

// `ctx` is the board's view context: { pushHistory(entry), emitChange(), onTheme(fn) }.
export async function mount(item, ctx = {}) {
  if (!item.src) return { el: placeholder(item, 'Audio'), destroy() {} };
  const pushHistory = ctx.pushHistory || (() => {});
  const emitChange = ctx.emitChange || (() => {});
  const onTheme = ctx.onTheme || null;

  const wrap = document.createElement('div');
  wrap.className = 'item-audio-wrap';
  // The one playback element. Wavesurfer is handed it (its `media` option) so the item never
  // has a second playback path; the flat-bar fallback drives this same element.
  const audio = document.createElement('audio');
  audio.className = 'item-audio-media';
  audio.preload = 'metadata';
  audio.src = pinsUrl(item.src);
  // The saved level and mute, applied before anything plays: the element's two properties
  // are set independently — mute is never volume 0 — so unmuting returns to the level.
  audio.volume = clampVolume(item.volume);
  audio.muted = item.muted === true;
  const bar = document.createElement('div');
  bar.className = 'item-audio-bar';
  const head = document.createElement('div');
  head.className = 'item-audio-bar-head';
  bar.appendChild(head);
  wrap.append(audio, bar);

  let ws = null;
  let regions = null;
  // One wavesurfer region per range, in the item's stored order — regions[i] draws
  // item.ranges[i]. Rebuilt by applyMarks; `regionOf` is the map back from a wavesurfer region
  // to its index, the one fact the drag handler needs to write the right range.
  let drawn = [];
  const regionOf = new WeakMap();
  let ready = false;
  let failed = false;
  let interact = false;
  let applying = false;
  let mode = 'idle';            // idle | playing
  // The end-stop watch: armed by every play and kept across a jump while playing. Cleared
  // the moment playback stops for any reason.
  let stopArmed = false;
  // `stopFrom` is where the playhead was when play began or at the last check: the stop is a
  // CROSSING of the mark from there (see playrange.js), never a position test, so a play
  // from at or past the mark — where a stop, a scrub, or the file's end left the playhead —
  // runs on to the clip's end.
  let stopFrom = 0;
  let stopTimer = null;
  // True from a seek being issued until its `seeked` event has been HANDLED: the watch reads
  // nothing between the two, so a landed position is never judged against a pre-seek
  // `stopFrom`. As on video.
  let seekInFlight = false;
  // Whether this view has issued its opening seek. Until it has, the element's events are
  // a fresh element's — a durationchange at position 0 lands BEFORE the metadata's seek and
  // would write 0 over the very position this view is about to restore — so nothing is
  // written to the page's memory before the open.
  let opened = false;
  // The playhead's position in the page's memory, written live on the element's own clock
  // (see playrange.js). A reading from an element with no duration is refused inside, and
  // `opened` holds back the events of a fresh or reloaded element, so nothing writes 0 over
  // the position this view is about to restore.
  function rememberNow() { if (opened) rememberPlayhead(item.id, item.src, audio.currentTime, audio.duration); }
  // Open where the page remembers this player: at every `loadedmetadata`, so an element
  // that lost its resource and reloaded at 0 is put back. What is remembered is the user's
  // own last position — the live tracker wrote their scrub there — so re-seeking to it is
  // always where they want the clip, never a fight with them.
  function reopen() {
    const where = openPosition(item.id, item.src, item.ranges);
    // Straight to the element: the open must land before wavesurfer exists, and the plugin
    // is handed this very element, so the two can never disagree about where it is.
    try { audio.currentTime = where > 0 ? where : 0.001; } catch { /* not ready */ }
  }
  let colors = themeColors();

  // ---------- the toolbar (built once; the board places it while the item is interacted) ----------
  // It is built before the functions it calls are declared: they are hoisted, and the toolbar
  // only invokes them from a click long after this mount has returned.
  // The toolbar's one play button: pause if playing, else play. The icon follows the
  // element's own play/pause events (which re-sync the toolbar), never the click.
  function toggle() { if (audio.paused) play(); else pause(); }
  const tb = mountAudioToolbar({
    get: () => item, audio, play, pause, toggle, openRange, closeNewest, clearRanges, removeAt, back, forward,
    toggleMute, previewVolume, commitVolume,
  });

  // ---------- volume: a saved setting, written through ONE funnel, never an undo step ----------
  // The element from the model: the one writer of audio.volume / audio.muted, run at mount,
  // after undo/redo, and after a duplicate. Mute is the flag and the level is the level.
  function applyVolume() {
    audio.volume = clampVolume(item.volume);
    audio.muted = item.muted === true;
    tb.sync();
  }
  // The wheel's write coalescer: the element follows every event at once, the model write and
  // the change it emits land ONCE per burst, after BURST_MS of quiet. Flushed when the item
  // leaves interact or is destroyed, so a level is never lost; cancelled on destroy so a
  // gone view never writes.
  const burst = makeVolumeBurst({ commit: () => emitChange() });
  // The level changed (wheel or slider): the model holds it, the element follows now, the
  // toolbar repaints, and the change is owed to the coalescer. A wheel event that lands on
  // the level it already had — a notch up at full, a notch down at zero — asks for nothing:
  // no write, no window restart, no emit. (An owed write from earlier in the burst still
  // lands on its own timer.)
  function setVolume(next) {
    const v = clampVolume(next);
    if (v === clampVolume(item.volume)) return;
    item.volume = v;
    audio.volume = v;
    tb.sync();
    burst.feed();
  }
  // A slider drag's two halves: the element follows the pointer live AND the slider repaints
  // with it (the model is not touched while dragging), and the level is committed ONCE on
  // release — the same rule every handle drag on the board follows. A drag never mutes: the
  // far left is volume 0, not mute. The toolbar's sync reads the ELEMENT's level, which is
  // the one that moves during a drag.
  function previewVolume(f) { audio.volume = clampVolume(f); tb.sync(); }
  function commitVolume(f) {
    audio.volume = clampVolume(f);
    if (clampVolume(f) === clampVolume(item.volume)) return;
    item.volume = clampVolume(f);
    emitChange();
  }
  // Mute: a SAVED SETTING, not an undo step, like a video's captions. The flag flips and the
  // level is untouched; one emit persists it. Ctrl+Z must never unmute a clip.
  function toggleMute() {
    if (item.muted === true) delete item.muted; else item.muted = true;
    audio.muted = item.muted === true;
    tb.sync();
    emitChange();
  }
  // The wheel adjusts the volume anywhere over the item, and over its toolbar too. The board
  // already hands the wheel to an interacted item's content and never zooms; this is the
  // content's half. One NOTCH is a tenth of the range, however the wheel reports it — a
  // mouse notch or a trackpad stroke — through the accumulator, so a full sweep is ten
  // notches. Turning UP over a muted clip unmutes it (a greyed slider must not be a dead
  // end); turning down only lowers the remembered level and leaves it muted. Gated on
  // interact — a shielded item's wheel is the board's zoom — and non-passive so
  // preventDefault sticks. Only the element the pointer is ON receives it, so under Alt,
  // with the item under the cursor and a selected one both interacted, only the one under
  // the pointer changes.
  const notches = makeWheelNotches();
  function onWheel(e) {
    if (!interact) return;
    e.preventDefault();
    const n = notches(e.deltaY, e.deltaMode);
    if (n === 0) return;
    if (n > 0 && item.muted === true) toggleMute();
    setVolume(notchVolume(item.volume, n));
  }
  wrap.addEventListener('wheel', onWheel, { passive: false });
  tb.el.addEventListener('wheel', onWheel, { passive: false });

  // ---------- ranges: every path funnels here, one history entry per gesture ----------
  // `next` is the whole new ranges array (the pure functions in ranges.js return one); the SAME
  // array means nothing changed, and no history entry is recorded for an empty gesture.
  function setRanges(next, label_) {
    if (next === item.ranges) return;
    const before = item.ranges;
    const after = next;
    const write = (values) => { item.ranges = values; applyMarks(); tb.sync(); };
    pushHistory({ label: label_, undo: () => write(before), redo: () => write(after) });
    write(after);
    emitChange();
  }
  // Open a new start-only range at the playhead. Returns the playhead, for the toast.
  function openRange() {
    const t = audio.currentTime;
    setRanges(openRangeAt(item.ranges, t), 'audio range start');
    return t;
  }
  // Close the newest open range at the playhead. Returns the end set, or null when nothing
  // was open (or the playhead is not after its start): nothing changed, nothing to say.
  function closeNewest() {
    const t = audio.currentTime;
    const next = closeNewestIn(item.ranges, t);
    if (next === item.ranges) return null;
    setRanges(next, 'audio range end');
    return t;
  }
  // Remove every range. True when there was one to remove.
  function clearRanges() {
    if (!item.ranges.length) return false;
    setRanges([], 'clear audio ranges');
    return true;
  }
  // Remove the range at the playhead. Its index, or -1 when there was none.
  function removeAt() {
    const i = rangeAt(item.ranges, audio.currentTime);
    if (i < 0) return -1;
    setRanges(removeAtIn(item.ranges, audio.currentTime), 'remove audio range');
    return i;
  }

  // Draw one wavesurfer region per range. Only after `ready`; guarded so the region events
  // this fires never re-enter history. The whole set is removed and re-added on every call:
  // the plugin paints a region's colour inline at init and its setOptions re-paints only the
  // body, so a re-add is the one way the handles follow a theme change too, and it is the one
  // guarantee that no stale region can report a drag for a range that has moved index.
  function applyMarks() {
    if (!ws || !regions || !ready) return;
    applying = true;
    try {
      const duration = ws.getDuration() || 0;
      for (const r of drawn) { try { r.remove(); } catch { /* already gone */ } }
      drawn = [];
      regionOf.clear?.();
      item.ranges.forEach((range, i) => {
        const start = Math.min(range.start, duration);
        const end = range.end != null ? Math.min(range.end, duration) : duration;
        const closed = range.end != null && end - start >= 0.05;
        // The range's length, shown inside the range at its bottom-right. A start-only range has
        // an open end and so no length to show; a degenerate range has none worth showing. The
        // label is an ELEMENT the plugin mounts inside the range and tags part="region-content",
        // so board.css styles it across the shadow boundary; the pill's pointer-events is none
        // so a press on it scrubs like any press on the body.
        const label = closed ? document.createElement('span') : null;
        if (label) { label.className = 'audio-range-len'; label.textContent = fmt(end - start); }
        const region = regions.addRegion({
          start, end,
          color: colors.range[i % colors.range.length],
          drag: false,                  // the body does not move; only the handles set the marks
          resizeStart: true,
          resizeEnd: range.end != null,  // a start-only range has an open end
          content: label ?? '',
        });
        regionOf.set(region, i);
        drawn.push(region);
        // The handles are painted with the range's SOLID colour. The plugin gives each handle
        // a fixed grey border inline and never re-paints it (setOptions touches the body
        // only), and an outer stylesheet cannot reach into the shadow root by an attribute on
        // the region — so the view writes the two border colours on the handle elements
        // themselves. Their elements exist from the region's constructor, so this is immediate.
        paintHandles(region, colors.rangeSolid[i % colors.rangeSolid.length]);
        if (label) fitLabel(region, label);
      });
    } finally {
      applying = false;
    }
  }

  // Give a region's two handles their range's SOLID colour, as a custom property the
  // stylesheet reads (board.css paints the grip from --range-solid through ::part). A custom
  // property is the one thing that crosses the shadow boundary, and it keeps the paint in CSS,
  // where the hover state lives too. The handles are queried by part so a plugin layout change
  // fails loudly here rather than silently unstyling.
  function paintHandles(region, color) {
    const el = region.element;
    if (!el) return;
    for (const part of ['region-handle-left', 'region-handle-right']) {
      const h = el.querySelector(`[part~="${part}"]`);
      if (h) h.style.setProperty('--range-solid', color);
    }
  }

  // Show the label only when the range is wide enough to hold it: a label wider than its
  // range would cover waveform it does not describe. Measured after layout — offsetWidth is
  // 0 until the element is in the shadow DOM and positioned — so this runs a frame later,
  // and is safe to call on every update (idempotent, no model write).
  function fitLabel(region, label) {
    if (!label || !region?.element) return;
    let tries = 0;
    const measure = () => {
      if (!label || !region?.element) return;
      const regionW = region.element.getBoundingClientRect().width;
      // The plugin appends a new region's element on a zero-second timeout, so for a frame
      // or two it has no layout: wait on a real width, not on a clock, and give up quietly.
      if (regionW === 0 && tries++ < 30) { requestAnimationFrame(measure); return; }
      const need = label.offsetWidth + LABEL_PADDING;
      label.style.display = regionW >= need ? '' : 'none';
    };
    requestAnimationFrame(measure);
  }

  // ---------- playback ----------
  function seekTo(t) {
    if (ws && ready) ws.setTime(t); else { try { audio.currentTime = t; } catch { /* not ready */ } }
  }
  function play() {
    mode = 'playing';
    const p = (ws && ready ? ws.play() : audio.play());
    p?.catch(() => { /* autoplay blocked: stays paused */ });
    // Play starts from the playhead: the watch is armed for a play that starts before the end
    // mark, and for nothing from at or past it.
    armStop(audio.currentTime);
    tb.sync();
  }
  // Back: seek to the previous range start (0 when there is none). Forward: seek to the next
  // range start, or the file's end when there is none. Both are SEEKS and nothing else: they
  // never start or stop playback. While playing, the end-stop follows the seek's landing (see
  // the `seeked` listener): a jump is a scrub by another name.
  function back() {
    seekTo(prevStart(item.ranges, audio.currentTime));
    tb.sync();
  }
  function forward() {
    const t = nextStart(item.ranges, audio.currentTime);
    seekTo(t == null ? (audio.duration || 0) : t);
    tb.sync();
  }
  function pause() {
    if (ws && ready) ws.pause(); else audio.pause();
    mode = 'idle';
    tb.sync();
  }
  // The end mark the watch is armed for: the first one at or after `stopFrom`. With several
  // ranges there may be a mark BEHIND the playhead that a position test would trip on, so the
  // watch never asks "is there an end mark?" but "which end mark is THIS play running at?".
  let stopAt = null;
  // Stop at that end mark while the watch is armed, without rewinding: a CROSSING of the mark
  // from before it, never a position test. Armed by every play and re-armed by a seek that
  // lands while playing; cleared by pause and by the clip's end. timeupdate fires at ~4 Hz,
  // so poll while it matters.
  function checkEnd() {
    if (!stopArmed || stopAt == null) return;
    // A play that has not started yet (the element is still resolving its play() promise)
    // cannot be paused: a pause() in that window cancels the pending play, fires `pause`,
    // which clears this watch, and then playback proceeds anyway. Wait for the element to
    // report playing before the end mark is consulted. A seek in flight is the same wait:
    // currentTime is stale until it lands, so a check mid-seek reads the wrong position.
    if (audio.paused || audio.seeking || seekInFlight) return;
    const t = audio.currentTime;
    if (reachedEnd(stopFrom, t, stopAt)) {
      if (ws && ready) ws.pause(); else audio.pause();
      mode = 'idle';
      tb.sync();
      return;
    }
    // The crossing is measured from the last place the playhead was seen moving.
    stopFrom = t;
  }
  function tick() {
    checkEnd();
    if (stopArmed && stopAt != null) stopTimer = requestAnimationFrame(tick);
    else stopTimer = null;
  }
  // Arm the watch for a play that starts at `from` seconds, for the first end mark ahead of
  // it (see ranges.js nextEnd). A play from at or past every end mark is not a play that can
  // reach one, so it is never armed: the clip plays out.
  function armStop(from) {
    if (stopTimer) cancelAnimationFrame(stopTimer);
    stopTimer = null;
    stopArmed = false;
    stopAt = nextEnd(item.ranges, from, STOP_WINDOW);
    if (stopAt == null) return;
    stopFrom = from;
    stopArmed = true;
    stopTimer = requestAnimationFrame(tick);
  }

  // ---------- interaction is live only while interacted ----------
  // Leaving interact flushes an owed wheel write: the level must not be lost because the user
  // wheeled and let go of Alt inside the burst window.
  function applyInteract() {
    if (ws && ready) ws.setOptions({ interact: interact, dragToSeek: interact });
    bar.classList.toggle('live', interact);
    if (!interact) burst.flush();
  }

  // ---------- the flat-bar fallback ----------
  function fail() {
    if (failed) return;
    failed = true;
    try { ws?.destroy(); } catch { /* ignore */ }
    ws = null; regions = null; drawn = [];
    bar.classList.add('on');
    applyInteract();
  }
  function drawBar() {
    const d = audio.duration;
    head.style.left = d ? `${(audio.currentTime / d) * 100}%` : '0%';
    tb?.sync();
  }
  // Press/drag on the bar seeks, mapped by x, only while interacted.
  bar.addEventListener('pointerdown', (e) => {
    if (!interact) return;
    e.stopPropagation();
    bar.setPointerCapture(e.pointerId);
    const seek = (ev) => {
      const r = bar.getBoundingClientRect();
      const d = audio.duration;
      if (d) audio.currentTime = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * d;
    };
    seek(e);
    const move = (ev) => seek(ev);
    const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  });

  audio.addEventListener('timeupdate', () => { drawBar(); rememberNow(); });
  audio.addEventListener('play', () => { if (mode === 'idle') mode = 'playing'; tb.sync(); });
  audio.addEventListener('pause', () => { mode = 'idle'; stopArmed = false; tb.sync(); rememberNow(); });
  audio.addEventListener('ended', () => { mode = 'idle'; stopArmed = false; tb.sync(); rememberNow(); });
  // Where this player opens: where the page last left its playhead (a tab switch back),
  // else its first range's start — a clip with a marked frame opens on it. A seek is not a model
  // change: no history entry, no emit, no save. Issued at every `loadedmetadata` (see
  // reopen): an element that lost its resource and reloaded at 0 is put back where the
  // presenter left the clip.
  audio.addEventListener('loadedmetadata', () => {
    drawBar();
    opened = true;
    reopen();
    rememberNow();
  });
  // Every later load step and every seek is where the clock's advance is written to the
  // page's memory, so the latest position is always the one remembered.
  audio.addEventListener('durationchange', () => rememberNow());
  audio.addEventListener('canplay', () => rememberNow());
  audio.addEventListener('seeked', () => {
    rememberNow();
    seekInFlight = false;
    if (!audio.paused) armStop(audio.currentTime);
  });
  // A seek that lands while PLAYING is a play from where it lands: the watch is re-armed for
  // the landed position, so a jump or a scrub back before the end mark stops there, and one
  // to at or past the mark plays on. (A seek while paused arms nothing: the next play() arms
  // from its own position.)
  audio.addEventListener('seeking', () => { seekInFlight = true; });
  // The element lost its resource: between here and the next metadata it reports a duration
  // with position 0, which is not where anything was. Nothing is recorded until the next
  // metadata has opened it again.
  audio.addEventListener('emptied', () => { opened = false; });

  // ---------- wavesurfer ----------
  try {
    const [{ default: WaveSurfer }, { default: RegionsPlugin }] = await Promise.all([
      import('wavesurfer.js'),
      import('wavesurfer.js/dist/plugins/regions.js'),
    ]);
    ws = WaveSurfer.create({
      container: wrap,
      media: audio,
      backend: 'MediaElement',
      interact: false,
      dragToSeek: false,
      height: 'auto',
      fillParent: true,
      waveColor: colors.wave,
      progressColor: colors.progress,
      cursorColor: colors.cursor,
      barWidth: 2,
      barGap: 1,
      barRadius: 1,
      autoScroll: false,
      hideScrollbar: true,
      normalize: false,
    });
    regions = ws.registerPlugin(RegionsPlugin.create());
    ws.on('ready', () => {
      ready = true;
      if (ws.getDuration() === 0) { fail(); return; }
      // Tag wavesurfer's shadow host (an anonymous div it appends under the wrap) so board.css
      // can reach the region through ::part — the only way across the shadow boundary.
      ws.getWrapper()?.getRootNode?.()?.host?.setAttribute('part', 'wave');
      applyMarks();
      applyInteract();
      drawBar();
      // The library has taken the element over by now: its load may well have moved the
      // playhead, and whatever position it left is the one remembered.
      rememberNow();
    });
    ws.on('error', fail);
    ws.on('timeupdate', checkEnd);
    // The number follows the handle while it is dragged (region-update fires per move);
    // the model is written once at the end (region-updated), as before.
    // The number follows the handle while it is dragged (region-update fires per move); the
    // model is written once at the end (region-updated). `r` is the region object, so the
    // index it was drawn for is the one fact the write needs.
    regions.on('region-update', (r) => {
      if (applying || !drawn.includes(r)) return;
      const label = r.content;
      if (!(label instanceof HTMLElement)) return;
      const i = regionOf.get(r);
      const range = item.ranges[i];
      // While the drag runs the model still holds the pre-drag marks; the live length is the
      // region's own span.
      label.textContent = fmt(Math.max(0, r.end - r.start));
      if (range.end != null) fitLabel(r, label);
    });
    regions.on('region-updated', (r) => {
      if (applying || !drawn.includes(r)) return;
      const i = regionOf.get(r);
      const range = item.ranges[i];
      if (!range) return;
      // A range that was open stays open however far its start handle is dragged: an open end
      // is the model's fact, not the region's (which the plugin closes at the file's end).
      const end = range.end != null ? r.end : null;
      setRanges(setRange(item.ranges, i, r.start, end), 'drag audio range');
    });
  } catch {
    fail();
  }

  const view = {
    el: wrap,
    kind: 'audio',
    audio,
    // Every view toolbar is shown by the one predicate, isInteracted(); there is no per-view
    // gate. The edge is this view's one declaration: a player's controls belong underneath.
    toolbarEdge: 'bottom',
    setInteract(on) { interact = !!on; applyInteract(); },
    setRanges,
    openRange, closeNewest, clearRanges, removeAt,
    back, forward,
    // The volume surface, for the toolbar's api and the test hook.
    toggleMute,
    setVolume,
    currentTime() { return audio.currentTime; },
    // The item's own keys. The board forwards each keydown addressed to the interacted item
    // here (see its per-item listener); true means the key was taken and the event stops.
    // M toggles mute; the rest are the mark keys.
    onKey(e) {
      if (handleMuteKey(e, view)) return true;
      return handleMarkKey(e, view, { toast: (m) => ctx.toast?.(m) });
    },
    // Enter the flat-bar fallback now. A decode failure reaches it through wavesurfer's own
    // `error`; this is the same door, exposed so a test can walk through it without a file
    // no browser can decode.
    fail,
    // After undo/redo the model is restored but the view is not re-mounted: follow it. The
    // volume too — an undo that restores a duplicate's source re-applies its level.
    refresh() { applyMarks(); applyVolume(); },
    toolbar() { tb.sync(); return tb.el; },
    destroy() {
      // Where the playhead is, for the view that replaces this one (a tab switch back): the
      // last of the live writes, made before the element is emptied and its position lost.
      rememberNow();
      if (stopTimer) cancelAnimationFrame(stopTimer);
      // An owed wheel write is dropped, not flushed: the view is going away, and a write
      // from a destroyed view would emit into a board that has moved on.
      burst.cancel();
      wrap.removeEventListener('wheel', onWheel);
      tb.el.removeEventListener('wheel', onWheel);
      offTheme?.();
      tb.destroy();
      try { ws?.destroy(); } catch { /* ignore */ }
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    },
  };

  const offTheme = onTheme ? onTheme(() => {
    colors = themeColors();
    if (ws && ready) ws.setOptions({ waveColor: colors.wave, progressColor: colors.progress, cursorColor: colors.cursor });
    // The regions' bodies are painted inline by the plugin from the `color` each was given at
    // init, so a theme change re-adds them under the new palette; the handles follow through
    // the data-range tag each re-add writes and board.css's per-index rules.
    applyMarks();
  }) : null;

  applyInteract();
  return view;
}
