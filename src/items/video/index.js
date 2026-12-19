// Video item. A <video> frame fills the box and a tall seek strip over its bottom edge —
// edge to edge, live only while the item is interacted — is the timeline. A new video is
// sized from its file: the real dimensions, the longer side at most MAX_EDGE, so the box is
// the picture and a portrait file gets no bars. The strip holds EVERY range the item has, each
// with two handles that ARE its start and end (drag them to move the marks); ranges may overlap
// and are coloured in turn from the theme's range palette. Play is from wherever the playhead
// is; when an end mark is ahead and playback REACHES it from before it, it STOPS without
// rewinding — from at or past the last end mark a play runs on to the file's end (an end mark
// is where playback stops, never a cage: see playrange.js). Back and Forward seek to the
// previous or next range start — they never start or stop playback. The `,` and `.` keys step
// one frame.
//
// Every interactive surface — the strip, its handles, the toolbar, the mark keys — is live only
// while the item is interacted; otherwise the video is a still frame under the shield.
//
// The contract half is pure and safe to import in Node (core/state.js imports every type).
// `mount` is the only DOM-touching export.
import { pinsUrl, placeholder, withCaptureFields, CAPTURE_CONTROLS } from '../common.js';
import { mountVideoToolbar } from './toolbar.js';
import { fmt } from './format.js';
import { makeScrubQueue } from './scrub.js';
import { clampVolume, notchVolume, makeWheelNotches, handleMuteKey, makeVolumeBurst } from '../volume.js';
import { reachedEnd, STOP_WINDOW, rememberPlayhead, openPosition } from '../playrange.js';
import {
  normalizeRanges, serializeRanges, prevStart, nextStart, nextEnd, rangeAt,
  openRange as openRangeAt, closeNewest as closeNewestIn, removeAt as removeAtIn, setRange,
} from '../ranges.js';
import { subBoxOf, isDefaultSubBox, DEFAULT_SUB_BOX, moveBox, scaleBox, pictureFit, subFontPx, deltaFrac, parseSubs, activeCue, rollingOf, rollingAt } from './subs.js';
// How long a rolling caption's one-line scroll takes, in ms. Short enough to be done before the
// next line arrives at a normal speaking pace, long enough to read as motion and not a pop.
const ROLL_MS = 240;

export const type = 'video';
export const extensions = ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'];
export const mime = (file) => !!file?.type?.startsWith('video/');
// The subtitle files that are this type's SIDECAR and never an item of their own: dropped
// beside a video, one is written into pins/ under the video's name and the video reads it
// as captions. The registry's `forSidecar` asks each type for this; `forFile` never
// returns a type for one, so a `.srt` dropped alone makes no item.
export const sidecars = ['srt', 'vtt'];

// One frame's duration in seconds: a thirtieth when the rate is unknown. The `,` and `.` keys
// step the playhead by exactly this.
export function frameStep(fps) { return 1 / (frameStep.fps(fps) ?? 30); }
// The stored frame rate, or null for anything that is not a positive finite number. It lives
// on `frameStep` so the normaliser and the helper share one reading of "known".
frameStep.fps = (fps) => { const n = Number(fps); return Number.isFinite(n) && n > 0 ? n : null; };

// The thumbnail sheet's geometry as the item stores it: the `pins/` path of the sheet, and
// the numbers the player needs to cut one cell out of it. `interval` is the server's, in
// milliseconds, so it round-trips as a whole number.
const STRIP_KEYS = ['strip', 'stripCols', 'stripRows', 'stripSecs', 'stripCount', 'stripW', 'stripH'];

// The sheet's fields off a raw record, or null when any one of them is missing or unsane.
// All-or-nothing: a half-described sheet is no sheet, since a wrong count or a missing path
// would show the player the wrong frame, or nothing where a frame should be.
function stripOf(v) {
  const path = typeof v?.strip === 'string' && v.strip ? v.strip : null;
  const pos = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null; };
  const cols = pos(v?.stripCols), rows = pos(v?.stripRows), secs = pos(v?.stripSecs);
  const count = pos(v?.stripCount), w = pos(v?.stripW), h = pos(v?.stripH);
  if (!path || !cols || !rows || !secs || !count || !w || !h) return null;
  return { strip: path, stripCols: cols, stripRows: rows, stripSecs: secs, stripCount: count, stripW: w, stripH: h };
}

// `ranges` is the item's start/end ranges — any number, each a `{ start, end }` in seconds with
// `end` null for an open one (see ranges.js) — and the only home of its marks: the old `start`
// and `end` fields are not read, so a board saved before ranges loads with none.
// `fps` is the frame rate the server measured with ffprobe at import, null when it could not.
// The thumbnail sheet's six fields are present together or absent together.
// `subs` is true only when the captions are switched on (absent, false and junk all read as
// off), and `subBox` — where the captions sit, as fractions of the picture — is present only
// when it is a usable box; absent means the default position.
// The volume is the two players' shared shape (see items/volume.js): a level in 0..1 (absent
// is 1, a non-number is 1, a number outside the range clamps to the nearer end) and a mute
// flag that is true only for a literal true. Both are saved settings, never undo steps.
function normalizeOwn(v) {
  const out = { ranges: normalizeRanges(v?.ranges), volume: clampVolume(v?.volume), fps: frameStep.fps(v?.fps), ...(stripOf(v) || {}) };
  if (v?.subs === true) out.subs = true;
  const box = subBoxOf(v?.subBox);
  if (box) out.subBox = box;
  if (v?.muted === true) out.muted = true;
  return out;
}
// The capture field (`url`) rides along after the range: a video fetched from a web address
// can be re-downloaded from the chip row.
// `fps`, the sheet's fields, `subs`, `subBox`, `volume` and `muted` are written only when
// set: a board saved before they were stored round-trips byte-identically (the same rule
// `importSize` follows).
const serializeOwn = (it) => {
  const out = serializeRanges(it.ranges);
  const volume = clampVolume(it.volume);
  if (volume !== 1) out.volume = volume;
  if (it.fps != null) out.fps = it.fps;
  const sheet = stripOf(it);
  if (sheet) for (const k of STRIP_KEYS) out[k] = sheet[k];
  if (it.subs === true) out.subs = true;
  const box = subBoxOf(it.subBox);
  if (box && !isDefaultSubBox(box)) out.subBox = box;
  if (it.muted === true) out.muted = true;
  return out;
};
const fields = withCaptureFields({ normalize: normalizeOwn, serialize: serializeOwn });
export const normalize = fields.normalize;
export const serialize = fields.serialize;
export const copy = fields.copy;
export const controls = CAPTURE_CONTROLS;

// Which thumbnail of a sheet shows the frame at `t` seconds: the bucket `t` falls in, clamped
// to the sheet's last cell so a position past the final thumb never indexes off the sheet.
export function thumbIndex(t, intervalSecs, count) {
  if (!(intervalSecs > 0) || !(count > 0)) return 0;
  return Math.min(Math.floor(t / intervalSecs), count - 1);
}

// Where the hover card's left edge goes: centred on the cursor, then clamped so the card
// stays inside the item — never spilling onto the board at either end. Expressed in the
// item's own coordinates, so the caller passes cursor and item edges on the same axis.
export function cardLeft(cursorX, itemLeft, itemWidth, cardW) {
  const min = itemLeft, max = itemLeft + Math.max(0, itemWidth - cardW);
  return Math.max(min, Math.min(cursorX - cardW / 2, max));
}

// The longest side a new video is imported at: a larger file is scaled down to it, so a 4K
// recording does not cover the whole board, while a small one is never scaled up.
export const MAX_EDGE = 1280;

// A new video's size from the file's pixel dimensions: the file's own aspect, with the longer
// side at most MAX_EDGE. A landscape file comes out wide, a portrait one tall — the box is the
// picture, so there are no bars. Dimensions that are missing or unreadable get a 16:9 default.
export function initialSize(videoWidth, videoHeight) {
  const w = videoWidth || 0, h = videoHeight || 0;
  if (!(w > 0 && h > 0)) return { w: 640, h: 360 };
  const k = Math.min(1, MAX_EDGE / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

// Read a video file's pixel dimensions once, from a throwaway element that loads only the
// metadata (the moov atom; the server serves media with Range, so a tail moov still works).
// Resolves null when the file cannot be read — the caller falls back, never throws.
function probeDimensions(src) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    const done = (dims) => { v.removeAttribute('src'); v.load(); resolve(dims); };
    v.addEventListener('loadedmetadata', () => done({ w: v.videoWidth, h: v.videoHeight }), { once: true });
    v.addEventListener('error', () => done(null), { once: true });
    v.src = pinsUrl(src);
  });
}

// A new item of this type from an imported file: the file's real dimensions, fitted to
// MAX_EDGE. This is the size import records as the item's importSize, so the corner-grip
// double-click restores it, exactly as it does for an image.
export async function create(src) {
  const dims = await probeDimensions(src);
  return initialSize(dims?.w, dims?.h);
}

// A new video has no ranges.
export const defaults = () => ({ ranges: [] });

// The range label's horizontal breathing room on top of its text, in px, when deciding
// whether the range is wide enough to show it.
const LABEL_PADDING = 8;

// The item's own keys over its ranges: Home opens a new range at the playhead, End closes the
// newest open one there, Shift+Home removes every range, Shift+End removes the one at the
// playhead; `,` and `.` step one frame. They are handled on the item's element and are in no
// key table — an interacted item owns the keyboard (the app's capture-phase listener stands
// aside), so this only ever runs while the video is interacted, which is the only time it has
// the keys.
//
// Pure over its inputs, so the unit tier can drive it: `e` is { key, shiftKey,
// preventDefault() }, `view` is the mounted view ({ openRange(), closeNewest(), clearRanges(),
// removeAt(), step(dir) }), `report` is { changed(), toast(msg) }. Returns true when it took
// the key. A key whose gesture changes nothing (End with no open range) is still TAKEN — the
// key is the item's — but reports no change and says nothing.
export function handleMarkKey(e, view, report) {
  const k = e.key;
  if (k === 'Home' && !e.shiftKey) {
    e.preventDefault();
    const t = view.openRange();
    report.changed();
    report.toast(`range opened: ${t.toFixed(2)}s`);
    return true;
  }
  if (k === 'End' && !e.shiftKey) {
    e.preventDefault();
    const closed = view.closeNewest();
    if (closed) { report.changed(); report.toast(`end mark: ${closed.toFixed(2)}s`); }
    return true;
  }
  if (k === 'Home' && e.shiftKey) {
    e.preventDefault();
    if (!view.clearRanges()) return true;
    report.changed();
    return true;
  }
  if (k === 'End' && e.shiftKey) {
    e.preventDefault();
    if (view.removeAt() < 0) return true;
    report.changed();
    return true;
  }
  // One frame back / forward. A seek and nothing else: play state is untouched, and the
  // playhead is not model state, so there is no change to report and nothing to announce.
  if (k === ',' || k === '.') {
    e.preventDefault();
    view.step(k === ',' ? -1 : 1);
    return true;
  }
  return false;
}

// The strip's colours come straight from the theme: each range block reads --range-N (its
// handle solid, its bar at 30% through color-mix) and the playhead reads --accent, all through
// board.css, so a theme change restyles the strip with nothing for the view to re-apply.

// `ctx` is the board's view context: { pushHistory(entry), emitChange(), toast(msg) }.
export function mount(item, ctx = {}) {
  if (!item.src) return { el: placeholder(item, 'Video'), destroy() {} };
  const pushHistory = ctx.pushHistory || (() => {});
  const emitChange = ctx.emitChange || (() => {});

  const wrap = document.createElement('div');
  wrap.className = 'item-video-wrap';
  const video = document.createElement('video');
  video.className = 'item-video';
  video.src = pinsUrl(item.src);
  video.preload = 'metadata';
  video.controls = false;         // never: the strip and the toolbar are the player
  video.playsInline = true;
  video.crossOrigin = 'anonymous';
  // The saved level and mute, applied before anything plays: the element's two properties
  // are set independently — mute is never volume 0 — so unmuting returns to the level.
  video.volume = clampVolume(item.volume);
  video.muted = item.muted === true;

  // ---------- the seek strip: the timeline, edge to edge along the frame's bottom ----------
  const strip = document.createElement('div');
  strip.className = 'item-video-strip';
  const track = document.createElement('div');
  track.className = 'item-video-track';
  const buffer = document.createElement('div');
  buffer.className = 'item-video-buffer';
  const fill = document.createElement('div');
  fill.className = 'item-video-fill';
  const thumb = document.createElement('div');
  thumb.className = 'item-video-thumb';
  // Every range is one block — a tinted bar with a length label and up to two handles — built
  // by applyMarks from the model and kept in a container between the fill and the playhead.
  // The container is rebuilt rather than patched: a range's identity is its index, and a drag
  // writes that index, so a stale node from an undo must never linger to take a pointer.
  const rangesEl = document.createElement('div');
  rangesEl.className = 'item-video-ranges';
  track.append(buffer, fill, rangesEl, thumb);
  strip.appendChild(track);
  // ---------- the hover card: one cell of the thumbnail sheet, above the band ----------
  // It exists from mount and stays hidden until the item has a sheet AND the pointer is over
  // the band while interacted. Nothing is shown in its place before the sheet lands: a
  // placeholder for a feature that may never arrive (no ffmpeg) would read as broken.
  const card = document.createElement('div');
  card.className = 'item-video-card';
  // ---------- captions: the cue text, over the picture, inside a box the user can drag ----------
  // The layer is sized to the PICTURE (the contain fit of the video inside the box), so a
  // Ctrl-stretched item keeps captions on the picture and out of the black bars. The box is
  // the caption's place, in fractions of the picture; its frame and corner grips are chrome
  // that shows only while the item is interacted AND the captions are on. The cues
  // themselves are content: they show whenever the toggle is on, shielded or not.
  const subs = document.createElement('div');
  subs.className = 'item-video-subs';
  const subBox = document.createElement('div');
  subBox.className = 'item-video-sub-box';
  const sub = document.createElement('span');
  sub.className = 'item-video-sub';
  subBox.appendChild(sub);
  const grip = (corner) => {
    const g = document.createElement('button');
    g.type = 'button';
    g.className = `item-video-sub-grip item-video-sub-grip-${corner}`;
    g.title = 'Resize captions';
    g.setAttribute('aria-label', 'Resize captions');
    return g;
  };
  const grips = ['nw', 'ne', 'sw', 'se'].map(grip);
  subBox.append(...grips);
  subs.appendChild(subBox);
  wrap.append(video, subs, strip, card);

  let interact = false;
  // The end-stop watch, armed by every play that starts BEFORE the end mark and cleared the
  // moment playback stops for any reason. While armed and an end mark is set, the playhead is
  // polled for a CROSSING of the mark (see playrange.js): `stopFrom` is where the playhead was
  // when play began or at the last check, so a play that starts at or past the mark — where a
  // stop, a scrub, or a frame step left it — is never armed and runs on to the file's end.
  let stopArmed = false;
  let stopFrom = 0;
  let stopTimer = null;
  // Whether this view has issued its opening seek. Until it has, the element's events are
  // a fresh element's — a durationchange at position 0 lands BEFORE the metadata's seek and
  // would write 0 over the very position this view is about to restore — so nothing is
  // written to the page's memory before the open.
  let opened = false;
  // The playhead's position in the page's memory, written live on the element's own clock
  // (see playrange.js). A reading from an element with no duration is refused inside, and
  // `opened` holds back the events of a fresh or reloaded element, so nothing writes 0 over
  // the position this view is about to restore.
  function rememberNow() { if (opened) rememberPlayhead(item.id, item.src, video.currentTime, video.duration); }
  // Open where the page remembers this player: at every `loadedmetadata`, so an element
  // that lost its resource and reloaded at 0 is put back. What is remembered is the user's
  // own last position — the live tracker wrote their scrub there — so re-seeking to it is
  // always where they want the clip, never a fight with them.
  function reopen() {
    const where = openPosition(item.id, item.src, item.ranges);
    // A position of 0 is nudged to a millisecond: the element's own resting position.
    seekTo(where > 0 ? where : 0.001);
  }
  // True from a seek being issued until its `seeked` event has been HANDLED. The element's own
  // `seeking` property flips false before `seeked` dispatches, so a poll in that gap would
  // read the landed position against a `stopFrom` that still names the pre-seek one. The flag
  // has no such gap: the watch reads nothing until the landing has re-armed it.
  let seekInFlight = false;
  // The caption cues, once the sidecar is read; null until then. `hasSubs` is the one fact
  // the toolbar's CC button reads: it exists only when a sidecar is on disk.
  let cues = null;
  let active = null;
  // The file's lines when it is a ROLLING file — one where a cue repeats the line before it —
  // and null for an ordinary file, which is shown one cue at a time exactly as before.
  let rolling = null;
  // The rolling window last put on screen, as its line ids: the "from" of the next scroll.
  let shown = [];
  // The scroll in flight, if any: cancelled and replaced when a change lands mid-scroll.
  let scroll = null;

  // ---------- the toolbar (built once; the board places it while the item is interacted) ----------
  // Built before the functions it calls are declared: they are hoisted, and the toolbar only
  // invokes them from a click long after this mount has returned.
  function toggle() { if (video.paused) play(); else pause(); }
  const tb = mountVideoToolbar({
    get: () => item, video, play, pause, toggle, openRange, closeNewest, clearRanges, removeAt, back, forward,
    subsAvailable: () => cues != null, subsOn: () => item.subs === true, toggleSubs,
    toggleMute, previewVolume, commitVolume,
  });

  // ---------- volume: a saved setting, written through ONE funnel, never an undo step ----------
  // The element from the model: the one writer of video.volume / video.muted, run at mount,
  // after undo/redo, and after a duplicate. Mute is the flag and the level is the level.
  function applyVolume() {
    video.volume = clampVolume(item.volume);
    video.muted = item.muted === true;
    tb.sync();
  }
  // The wheel's write coalescer: the element follows every event at once, the model write and
  // the change it emits land ONCE per burst, after BURST_MS of quiet. Flushed when the item
  // leaves interact, cancelled on destroy so a gone view never writes.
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
    video.volume = v;
    tb.sync();
    burst.feed();
  }
  // A slider drag's two halves: the element follows the pointer live AND the slider repaints
  // with it (the model is not touched while dragging), and the level is committed ONCE on
  // release — the same rule every handle drag on the board follows. A drag never mutes: the
  // far left is volume 0, not mute. The toolbar's sync reads the ELEMENT's level, which is
  // the one that moves during a drag.
  function previewVolume(f) { video.volume = clampVolume(f); tb.sync(); }
  function commitVolume(f) {
    video.volume = clampVolume(f);
    if (clampVolume(f) === clampVolume(item.volume)) return;
    item.volume = clampVolume(f);
    emitChange();
  }
  // Mute: a SAVED SETTING, not an undo step, like the captions. The flag flips and the level
  // is untouched; one emit persists it. Ctrl+Z must never unmute a clip.
  function toggleMute() {
    if (item.muted === true) delete item.muted; else item.muted = true;
    video.muted = item.muted === true;
    tb.sync();
    emitChange();
  }
  // The wheel adjusts the volume anywhere over the item — the picture, the seek strip, the
  // caption box — and over its toolbar too. The board already hands the wheel to an
  // interacted item's content and never zooms; this is the content's half. One NOTCH is a
  // tenth of the range, however the wheel reports it — a mouse notch or a trackpad stroke —
  // through the accumulator, so a full sweep is ten notches. Turning UP over a muted clip
  // unmutes it (a greyed slider must not be a dead end); turning down only lowers the
  // remembered level and leaves it muted. Gated on interact (a shielded item's wheel is the
  // board's zoom) and non-passive so preventDefault sticks. Only the element the pointer is
  // ON receives it, so under Alt, with the item under the cursor and a selected one both
  // interacted, only the one under the pointer changes.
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
    const t = video.currentTime;
    setRanges(openRangeAt(item.ranges, t), 'video range start');
    return t;
  }
  // Close the newest open range at the playhead. Returns the end set, or null when nothing
  // was open (or the playhead is not after its start): nothing changed, nothing to say.
  function closeNewest() {
    const t = video.currentTime;
    const next = closeNewestIn(item.ranges, t);
    if (next === item.ranges) return null;
    setRanges(next, 'video range end');
    return t;
  }
  // Remove every range. True when there was one to remove.
  function clearRanges() {
    if (!item.ranges.length) return false;
    setRanges([], 'clear video ranges');
    return true;
  }
  // Remove the range at the playhead. Its index, or -1 when there was none.
  function removeAt() {
    const i = rangeAt(item.ranges, video.currentTime);
    if (i < 0) return -1;
    setRanges(removeAtIn(item.ranges, video.currentTime), 'remove video range');
    return i;
  }
  // ---------- captions: the box is a normalisation-free model fact, moved through ONE funnel ----------
  // The box the view paints: the item's, or the default when it has none.
  const boxOf = () => subBoxOf(item.subBox) || { ...DEFAULT_SUB_BOX };
  // The picture's rectangle inside the wrap, in its own layout pixels, from the live video
  // size and the wrap's live box. Re-read on every paint: a grip-resize, an undo that
  // restores geometry, a camera zoom, and the metadata arriving all change it, and the board
  // calls no view method on some of those paths — so the paint reads the DOM, never a cache.
  function fit() {
    return pictureFit(wrap.clientWidth, wrap.clientHeight, video.videoWidth, video.videoHeight);
  }
  // Lay the caption layer and its box out from the model: the layer IS the picture, and the
  // box is its anchor and width in picture fractions. The font is the box's width fraction
  // times the picture's height, so a cue re-wraps at the same words at every video size.
  function applySubs() {
    const pic = fit();
    const on = item.subs === true;
    subs.style.left = `${pic.x}px`;
    subs.style.top = `${pic.y}px`;
    subs.style.width = `${pic.w}px`;
    subs.style.height = `${pic.h}px`;
    subs.classList.toggle('on', on);
    const box = boxOf();
    subBox.style.left = `${box.x * 100}%`;
    subBox.style.bottom = `${(1 - box.y) * 100}%`;
    subBox.style.width = `${box.w * 100}%`;
    subBox.style.fontSize = `${subFontPx(box, pic.h)}px`;
    subBox.classList.toggle('rolling', rolling != null);
    tb.sync();
  }
  // Show the cue on screen at the playhead, or none. The text is written only when the active
  // cue changes: `timeupdate` fires several times a second and a write per event would
  // re-lay the box out each time for no visible change.
  function applyCue() {
    const t = video.currentTime, on = item.subs === true;
    if (rolling) return applyRolling(on ? rollingAt(rolling, cues ?? [], t) : null);
    const c = on ? activeCue(cues ?? [], t) : null;
    if (c === active) return;
    active = c;
    sub.textContent = c ? c.text : '';
    subBox.classList.toggle('speaking', !!c);
  }

  // ---------- the rolling window: two lines, one scrolling out as one scrolls in ----------
  // One row of the window: a line of the file, in its own element so the scroll moves it.
  const row = (text) => { const r = document.createElement('span'); r.className = 'item-video-sub-row'; r.textContent = text; return r; };
  // The one media query the view reads: a user who asked for no motion gets the change as a
  // swap in place — the carried line stays, the new line appears, nothing moves.
  const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reducedMotion = () => !!motionQuery?.matches;

  // The window is a column of one line per row, two rows tall, clipped. A change is one line
  // leaving the top and one arriving from below, so the column is laid out with the outgoing
  // line above the two that will remain, and slid up by one row: the row that leaves is cut
  // off at the top and the new one rises into place. A change that fits no scroll — the first
  // window, a cleared caption, a jump of more than one line — is written in place.
  function applyRolling(w) {
    const ids = w ? w.lines.map((l) => l.id) : [];
    if (ids.join(',') === shown.join(',')) return;
    const from = shown;
    shown = ids;
    // The scroll: the old top line is gone, the old bottom line is now the top, and a line
    // arrived beneath it. Anything else is written in place.
    const scrolls = w && from.length === 2 && ids.length === 2 && ids[0] === from[1];
    if (!scrolls || reducedMotion()) { settleRolling(w); return; }
    const outgoing = rolling[from[0]], kept = rolling[ids[0]], incoming = rolling[ids[1]];
    sub.replaceChildren(row(outgoing.text), row(kept.text), row(incoming.text));
    const rowH = sub.firstElementChild.getBoundingClientRect().height;
    // The animation is on its own clock, so a pause or a seek mid-scroll lets it finish: a
    // change that lands first cancels it and writes that change's own state.
    scroll?.cancel();
    const anim = sub.animate(
      [{ transform: 'translateY(0)' }, { transform: `translateY(${-rowH}px)` }],
      { duration: ROLL_MS, easing: 'ease-out' },
    );
    scroll = anim;
    anim.onfinish = () => { if (scroll === anim) { scroll = null; settleRolling(w); } };
  }
  // Write a window as its settled two rows, no transform, nothing in transit.
  function settleRolling(w) {
    sub.replaceChildren(...(w ? w.lines.map((l) => row(l.text)) : []));
    subBox.classList.toggle('speaking', !!w);
  }
  // The caption toggle: a SAVED SETTING, not an undo step. It emits so the choice persists,
  // and pushes no history entry — Ctrl+Z must never switch a video's captions off.
  function toggleSubs() {
    if (cues == null) return;
    if (item.subs === true) delete item.subs; else item.subs = true;
    applySubs();
    applyCue();
    emitChange();
  }
  // Every box change funnels here, one history entry per gesture, exactly as setRanges does:
  // a drag writes the model ONCE on release, and undo/redo repaint through `write` because the
  // board calls no view method after restoring the model.
  function setBox(next, label_) {
    const before = boxOf();
    if (before.x === next.x && before.y === next.y && before.w === next.w) return;
    const write = (box) => {
      if (isDefaultSubBox(box)) delete item.subBox; else item.subBox = { ...box };
      applySubs();
    };
    pushHistory({ label: label_, undo: () => write(before), redo: () => write(next) });
    write(next);
    emitChange();
  }

  // ---------- the picture's fractions from the pointer ----------
  // A pointer's travel in screen pixels as a travel in picture fractions, from the item's live
  // angle and the camera's live zoom. The same conversion for both caption drags, so a turned
  // or zoomed video drags its captions the way the pointer goes.
  const travel = (dxScreen, dyScreen) => {
    const pic = fit();
    return deltaFrac(dxScreen, dyScreen, { rotation: item.rotation, zoom: ctx.board?.camera?.scale, picW: pic.w, picH: pic.h });
  };
  // The frame's drag: the box follows the pointer, the model is written ONCE on release. A
  // press on the frame must not reach the wrapper, or the board starts an item drag and a
  // double-click toggles INTERACT under the gesture.
  function dragBox(e) {
    if (!interact || item.subs !== true) return;
    e.stopPropagation();
    e.preventDefault();
    subBox.setPointerCapture(e.pointerId);
    const start = boxOf();
    const origin = { x: e.clientX, y: e.clientY };
    const at = (ev) => {
      const d = travel(ev.clientX - origin.x, ev.clientY - origin.y);
      return moveBox(start, start.x + d.dx, start.y + d.dy);
    };
    let moved = false;
    // The box follows the pointer while it moves; the model is not touched.
    const follow = (ev) => {
      const box = at(ev);
      subBox.style.left = `${box.x * 100}%`;
      subBox.style.bottom = `${(1 - box.y) * 100}%`;
    };
    const move = (ev) => {
      // A threshold in SCREEN pixels, so a click that jitters a hair is not a move.
      if (!moved && Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) < 3) return;
      moved = true;
      follow(ev);
    };
    const up = (ev) => {
      subBox.removeEventListener('pointermove', move);
      subBox.removeEventListener('pointerup', up);
      subBox.removeEventListener('pointercancel', up);
      if (moved) setBox(at(ev), 'move captions');
    };
    subBox.addEventListener('pointermove', move);
    subBox.addEventListener('pointerup', up);
    subBox.addEventListener('pointercancel', up);
  }
  subBox.addEventListener('pointerdown', dragBox);
  subBox.addEventListener('dblclick', (e) => e.stopPropagation());

  // A corner grip's drag scales the box about its anchor by how far the pointer has travelled
  // ALONG THE BOX'S WIDTH, relative to the grip's starting distance from the anchor. Width and
  // text size change together; the anchor stays put. The travel is measured in the picture's
  // own axes — the board's angle is already undone — so an east grip grows when dragged toward
  // its own edge and a west grip when dragged toward its, whatever way the item is turned. The
  // grips sit above the seek strip in the stacking order, because the default box is at the
  // bottom centre, exactly where the strip lies while the item is interacted — without that,
  // the default box could never be resized.
  function dragGrip(g, corner) {
    g.addEventListener('pointerdown', (e) => {
      if (!interact || item.subs !== true) return;
      e.stopPropagation();
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      const start = boxOf();
      const origin = { x: e.clientX, y: e.clientY };
      // The grip sits half the box's width from the anchor: a positive distance in picture px.
      const side = corner.endsWith('w') ? -1 : 1;
      const d0 = Math.max(1, (start.w / 2) * fit().w);
      const at = (ev) => {
        const along = travel(ev.clientX - origin.x, ev.clientY - origin.y).dx * fit().w;
        return scaleBox(start, (d0 + side * along) / d0);
      };
      // The box follows the pointer while it moves; the model is not touched.
      const move = (ev) => {
        const box = at(ev);
        subBox.style.left = `${box.x * 100}%`;
        subBox.style.width = `${box.w * 100}%`;
        subBox.style.fontSize = `${subFontPx(box, fit().h)}px`;
      };
      const up = (ev) => {
        g.removeEventListener('pointermove', move);
        g.removeEventListener('pointerup', up);
        g.removeEventListener('pointercancel', up);
        setBox(at(ev), 'resize captions');
      };
      g.addEventListener('pointermove', move);
      g.addEventListener('pointerup', up);
      g.addEventListener('pointercancel', up);
    });
    g.addEventListener('dblclick', (e) => e.stopPropagation());
  }
  grips.forEach((g, i) => dragGrip(g, ['nw', 'ne', 'sw', 'se'][i]));

  // ---------- the sidecar: ask the server, read it, never throw ----------
  // The lookup is the import slice's, handed in by the board. The first ask is what starts
  // an extraction of an embedded track, so a video dropped a moment ago answers `running`
  // until the sidecar lands and `done` after it; `null` is no sidecar and none coming. Every
  // step is guarded by `disposed`: the mount is async, and the tab can switch first.
  function loadSubs() {
    ctx.lookupSubs?.(item.src).then((s) => {
      if (!s?.path || disposed) return null;
      return fetch(pinsUrl(s.path)).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    }).then((text) => {
      if (disposed || text == null) return;
      cues = parseSubs(text);
      // A new file is a new set of lines: what was on screen belongs to the old one, so the
      // next paint is written in place rather than scrolled from ids that no longer mean anything.
      scroll?.cancel();
      scroll = null;
      shown = [];
      active = null;
      rolling = rollingOf(cues);
      applySubs();
      applyCue();
    }).catch(() => { /* no sidecar, an unreadable one, a tab that switched: captions stay off */ });
  }

  // ---------- geometry: everything on the strip is a percentage of the duration ----------
  const pct = (t) => `${(Math.max(0, Math.min(1, t)) * 100).toFixed(4)}%`;
  function duration() { return Number.isFinite(video.duration) ? video.duration : 0; }

  // The playhead and the buffered end, as the two variables the CSS positions by. A no-op
  // until the duration is known.
  function drawStrip() {
    const d = duration();
    if (!d) return;
    // During a scrub the pointer owns the thumb: it tracks the cursor exactly, while the
    // element's currentTime is one decode behind. Letting this run would snap it back.
    if (scrub.target != null) return;
    strip.style.setProperty('--p', pct(video.currentTime / d));
    const b = video.buffered;
    strip.style.setProperty('--b', pct(b && b.length ? b.end(b.length - 1) / d : 0));
  }
  // Build every range's block from the model. Each block is a tinted bar positioned by its
  // own --rs/--re, coloured by --range-N (N = index mod 6, so a seventh range wraps), with a
  // length label when closed and two handles — the end handle only when the range is closed,
  // since an open range has no end to drag. The whole container is rebuilt on every call: the
  // cost is a handful of nodes per range, and it is the one guarantee that no stale handle
  // from an undo or a removed range can take a pointer. Until the duration is known there is
  // nothing to clamp against; the marks are the model's.
  function applyMarks() {
    const d = duration();
    rangesEl.replaceChildren();
    item.ranges.forEach((r, i) => {
      const start = d ? Math.min(r.start, d) : r.start;
      const end = r.end == null ? null : (d ? Math.min(r.end, d) : r.end);
      // Each range is a stripe (the block) and up to two grips. The grips are positioned by a
      // PERCENTAGE of the track, so they are children of the track-sized container, never of
      // the block: a percentage left resolves against the containing block, and the block is
      // only as wide as the range — a grip inside it landed at rs% OF THE RANGE, not of the
      // track, which put every mark in the wrong place and made a drag snap the mark to the
      // pointer from far away. The range's colour rides each node as --range.
      const block = document.createElement('div');
      block.className = 'item-video-range' + (end == null ? ' open' : '');
      block.dataset.index = String(i);
      block.style.setProperty('--range', `var(--range-${(i % 6) + 1})`);
      block.style.setProperty('--rs', d ? pct(start / d) : '0%');
      block.style.setProperty('--re', d ? pct((end ?? d) / d) : '0%');
      const label = document.createElement('span');
      label.className = 'item-video-range-len';
      label.textContent = end != null ? fmt(Math.max(0, end - start)) : '';
      block.appendChild(label);
      rangesEl.appendChild(block);
      const position = (h, which) => {
        h.dataset.index = String(i);
        h.style.setProperty('--range', `var(--range-${(i % 6) + 1})`);
        h.style.setProperty('--rs', d ? pct(start / d) : '0%');
        h.style.setProperty('--re', d ? pct((end ?? d) / d) : '0%');
        return h;
      };
      dragHandle(position(handle('start'), 'start'), 'start', i, block).forEach((h) => rangesEl.appendChild(h));
      const endHandles = end != null ? dragHandle(position(handle('end'), 'end'), 'end', i, block) : [];
      endHandles.forEach((h) => rangesEl.appendChild(h));
      fitLabel(block, label);
    });
  }
  // One handle button, named for its role.
  function handle(which) {
    const h = document.createElement('button');
    h.type = 'button';
    h.className = `item-video-handle-${which}`;
    h.title = which === 'start' ? 'Start mark' : 'End mark';
    h.setAttribute('aria-label', h.title);
    return h;
  }
  // Show a block's label only when its bar is wide enough to hold it. Measured after layout,
  // so a frame later; idempotent, no model write.
  function fitLabel(block, label) {
    if (!label.textContent) { label.style.display = 'none'; return; }
    requestAnimationFrame(() => {
      if (!block.isConnected) return;
      label.style.display = block.offsetWidth >= label.offsetWidth + LABEL_PADDING ? '' : 'none';
    });
  }

  // ---------- playback: play from wherever the playhead is; the end mark stops it in place ----------
  function seekTo(t) {
    const d = duration();
    try { video.currentTime = d ? Math.max(0, Math.min(t, d)) : Math.max(0, t); } catch { /* metadata not ready */ }
  }
  function play() {
    video.play().catch(() => { /* autoplay blocked: stays paused */ });
    armStop(video.currentTime);
    tb.sync();
  }
  function pause() {
    video.pause();
    tb.sync();
  }
  // Back: seek to the previous range start (0 when there is none). Forward: seek to the next
  // range start, or the file's end when there is none. Both are SEEKS and nothing else: they
  // never start or stop playback. While playing, the end-stop follows the seek's landing (see
  // the `seeked` handler): a jump is a scrub by another name, and the watch is armed for where
  // it lands.
  function back() {
    seekTo(prevStart(item.ranges, video.currentTime));
    tb.sync();
  }
  function forward() {
    const t = nextStart(item.ranges, video.currentTime);
    seekTo(t == null ? duration() : t);
    tb.sync();
  }
  // The end mark the watch is armed for: the first one at or after `stopFrom`. With several
  // ranges there may be a mark BEHIND the playhead that a position test would trip on, so the
  // watch never asks "is there an end mark?" but "which end mark is THIS play running at?".
  let stopAt = null;
  // Stop at that end mark while the watch is armed, without rewinding. A play that has not
  // started yet (the element is still resolving its play() promise) cannot be paused: a
  // pause() in that window cancels the pending play, fires `pause`, which clears this watch,
  // and then playback proceeds anyway. A seek in flight is the same wait: currentTime is stale
  // until it lands. timeupdate fires at ~4 Hz, so poll while it matters.
  function checkEnd() {
    if (!stopArmed || stopAt == null) return;
    if (video.paused || video.seeking || seekInFlight) return;
    const t = video.currentTime;
    if (reachedEnd(stopFrom, t, stopAt)) {
      video.pause();
      tb.sync();
      return;
    }
    // The crossing is measured from the last place the playhead was seen moving: a scrub
    // back over the mark while playing must not read as reaching it from the left.
    stopFrom = t;
  }
  function tick() {
    checkEnd();
    if (stopArmed && stopAt != null) stopTimer = requestAnimationFrame(tick);
    else stopTimer = null;
  }
  // Arm the watch for a play that starts at `from` seconds, for the first end mark ahead of
  // it (see ranges.js nextEnd). A play from at or past every end mark — where the stop, a
  // scrub, or a frame step left the playhead — is not a play that can reach one, so it is
  // never armed; the file plays out to its end.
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

  // ---------- the strip's pointer gestures: a press scrubs, a handle drags a mark ----------
  // The track's x for a pointer position, as a fraction of its width.
  const fractionOf = (clientX) => {
    const r = track.getBoundingClientRect();
    return r.width ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
  };
  // Press/drag on the track seeks, mapped by x over the whole file — the range is a stop
  // marker, never a cage. Play state is untouched, so a scrub during play keeps the stop armed.
  // The scrub's seek queue: the pointer names a target, the queue paces the seeks (at most
  // one per 50 ms, never one on top of another — see scrub.js), and the thumb tracks the
  // pointer itself so it never lags the cursor.
  const scrub = makeScrubQueue({ seek: (t) => seekTo(t) });
  // Move the thumb to a fraction of the file, from the pointer: the one writer of --p while
  // a scrub is active.
  const thumbTo = (frac) => { const d = duration(); if (d) strip.style.setProperty('--p', pct(frac)); };
  track.addEventListener('pointerenter', (e) => showCardAt(fractionOf(e.clientX)));
  track.addEventListener('pointermove', (e) => { if (!track.hasPointerCapture?.(e.pointerId)) showCardAt(fractionOf(e.clientX)); });
  track.addEventListener('pointerleave', hideCard);
  track.addEventListener('pointerdown', (e) => {
    if (!interact) return;
    e.stopPropagation();
    track.setPointerCapture(e.pointerId);
    const f0 = fractionOf(e.clientX);
    thumbTo(f0);
    showCardAt(f0);
    scrub.start(f0 * duration());
    const move = (ev) => { const f = fractionOf(ev.clientX); thumbTo(f); showCardAt(f); scrub.move(f * duration()); };
    const up = () => {
      track.removeEventListener('pointermove', move);
      track.removeEventListener('pointerup', up);
      track.removeEventListener('pointercancel', up);
      // Land exactly on the final position, then let the element drive the thumb again.
      scrub.release();
      drawStrip();
      tb.sync();
      // Capture kept the moves flowing past the band's edge; now that it is released, a
      // pointer outside the band must not leave the card up.
      const r = track.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) hideCard();
    };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', up);
    track.addEventListener('pointercancel', up);
  });
  // A handle's drag: the block's variable and the label follow the pointer, and the model is
  // written ONCE on release through setRanges — so a drag is one undo entry and never a save
  // per pixel. The start handle cannot pass the end (or the file's end when the range is
  // open); the end handle cannot pass the start. `i` is the range's index — the one fact the
  // release needs to write the right range.
  function dragHandle(handle, which, i, block) {
    // A press on a button would take focus off the item wrapper, and the wrapper is what the
    // board's key path listens on: keep focus where it is.
    handle.addEventListener('mousedown', (e) => e.preventDefault());
    handle.addEventListener('pointerdown', (e) => {
      if (!interact) return;
      e.stopPropagation();
      const label = block.querySelector('.item-video-range-len');
      handle.setPointerCapture(e.pointerId);
      const limit = duration();
      const r = item.ranges[i];
      const other = which === 'start' ? (r.end ?? limit) : r.start;
      const clamp = (t) => (which === 'start' ? Math.min(t, other) : Math.max(t, other));
      // The grip keeps the press's offset from its mark: the mark follows the POINTER'S
      // travel, not the pointer's absolute position, so grabbing a 12px grip off-centre
      // never jumps the mark on the first move.
      const grabOffset = e.clientX - handle.getBoundingClientRect().x - handle.offsetWidth / 2;
      // The block's variable, the grip's own, and the label follow the pointer; the model is
      // not touched.
      const preview = (t) => {
        const f = Math.max(0, Math.min(clamp(t), limit));
        block.style.setProperty(which === 'start' ? '--rs' : '--re', pct(f / limit));
        handle.style.setProperty('--rs', block.style.getPropertyValue('--rs'));
        handle.style.setProperty('--re', block.style.getPropertyValue('--re'));
        const rs = which === 'start' ? f : r.start;
        const re = which === 'end' ? f : (r.end ?? limit);
        label.textContent = fmt(Math.max(0, re - rs));
        label.style.display = '';
        fitLabel(block, label);
      };
      // The last x the pointer was at, so release commits there and not where the press began.
      let x = e.clientX;
      const at = () => clamp(fractionOf(x - grabOffset) * limit);
      preview(at());
      const move = (ev) => { x = ev.clientX; preview(at()); };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        // ONE model write per gesture, through the funnel every range change takes. The
        // index may have shifted under the drag (a sync, an undo): write only if it is still
        // the range that was grabbed.
        if (item.ranges[i] !== r) return;
        setRanges(setRange(item.ranges, i, which === 'start' ? at() : r.start, which === 'end' ? at() : r.end), 'drag video range');
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    return [handle];
  }

  // ---------- interaction is live only while interacted ----------
  // Leaving interact flushes an owed wheel write: the level must not be lost because the user
  // wheeled and let go of Alt inside the burst window.
  function applyInteract() {
    wrap.classList.toggle('live', interact);
    if (!interact) { hideCard(); burst.flush(); }
  }

  // ---------- the thumbnail sheet: adopt it when it lands, show one cell per hover ----------
  // The sheet is a normalisation, never an undo step: the model is written and a change is
  // emitted — the way the board's applyFit records an image's reported size — so Ctrl+Z can
  // never strip the previews off a video the user did not touch. (patchItem would push one.)
  function adoptStrip(geometry) {
    if (!geometry?.path || disposed) return;
    const cols = Number(geometry.cols), rows = Number(geometry.rows), interval = Number(geometry.interval);
    const count = Number(geometry.count), w = Number(geometry.w), h = Number(geometry.h);
    Object.assign(item, { strip: geometry.path, stripCols: cols, stripRows: rows, stripSecs: interval / 1000, stripCount: count, stripW: w, stripH: h });
    delete item._stripJob;
    emitChange();
    applyStrip();
  }
  // Paint the card from the model: the sheet as a sprite, sized so one cell is the card.
  function applyStrip() {
    const sheet = stripOf(item);
    if (!sheet) { card.style.backgroundImage = ''; card.style.removeProperty('--card-h'); hideCard(); return; }
    card.style.backgroundImage = `url("${pinsUrl(sheet.strip)}")`;
    // The sheet is a grid of cells already the card's size (160 wide, stripH tall), so it is
    // drawn at its NATURAL size and one cell fills the card. The position then steps by whole
    // cells: -col * 160px, -row * stripH. (Sizing it cols×100% would stretch the whole sheet
    // to cols× the CARD — cells off-image, a blank box.)
    card.style.backgroundSize = 'auto';
    card.style.setProperty('--card-h', `${sheet.stripH}px`);
    card.style.setProperty('--card-w', `${sheet.stripW}px`);
  }
  function showCardAt(frac) {
    const sheet = stripOf(item);
    if (!interact || !sheet) return;
    const i = thumbIndex(frac * duration(), sheet.stripSecs, sheet.stripCount);
    const col = i % sheet.stripCols, row = Math.floor(i / sheet.stripCols);
    card.style.backgroundPosition = `${-col * sheet.stripW}px ${-row * sheet.stripH}px`;
    // getBoundingClientRect reports SCREEN pixels, already multiplied by the camera zoom;
    // `left` is written in the wrap's OWN (unzoomed) pixels. Divide the screen width by the
    // layout width to recover that zoom, or the card lands zoom× away from the cursor —
    // zero error at the item's left edge, growing to the right, exactly the reported drift.
    const wr = wrap.getBoundingClientRect(), tr = track.getBoundingClientRect();
    const zoom = wr.width / wrap.offsetWidth || 1;
    const cursorX = (tr.left - wr.left + frac * tr.width) / zoom;
    card.style.left = `${cardLeft(cursorX, 0, wrap.offsetWidth, sheet.stripW)}px`;
    card.classList.add('show');
  }
  function hideCard() { card.classList.remove('show'); }
  // At mount: a sheet already on the item, or one the server says is done, is adopted now;
  // a running one — or no word at all, after a reload — is asked for by pins path.
  let disposed = false;
  const sheet = stripOf(item);
  if (sheet) applyStrip();
  else if (item._stripJob?.status === 'done') adoptStrip(item._stripJob);
  // The lookup is the import slice's, handed in by the board — a type never imports a slice.
  else ctx.lookupStrip?.(item.src).then((g) => { if (g) adoptStrip(g); });
  // The captions' sidecar is asked for the same way, and for the same reason: the first ask
  // is what starts an extraction, so a fresh drop and a reload both find their sidecar here.
  loadSubs();

  // ---------- the element's own events ----------
  video.addEventListener('loadedmetadata', () => {
    drawStrip();
    applyMarks();
    // The picture's size is known now, so the caption layer can be fitted to it.
    applySubs();
    applyCue();
    // Where this player opens: where the page last left its playhead (a tab switch back),
    // else its first range's start — a clip with a marked frame opens on it. With preload="metadata"
    // a paused video at 0 shows black, and the seek decodes the frame either way, so an
    // unmarked video still shows its poster-like frame after a reload. A seek is not a model
    // change: no history entry, no emit, no save. Issued at every `loadedmetadata` (see
    // reopen): an element that lost its resource and reloaded at 0 is put back where the
    // presenter left the clip.
    opened = true;
    reopen();
    rememberNow();
  });
  // Every later load step and every seek is where the clock's advance is written to the
  // page's memory, so the latest position is always the one remembered.
  video.addEventListener('durationchange', () => { drawStrip(); applyMarks(); rememberNow(); });
  video.addEventListener('canplay', () => rememberNow());
  video.addEventListener('timeupdate', () => { drawStrip(); applyCue(); rememberNow(); });
  video.addEventListener('seeking', () => { seekInFlight = true; });
  // The element lost its resource: between here and the next metadata it reports a duration
  // with position 0, which is not where anything was. Nothing is recorded until the next
  // metadata has opened it again.
  video.addEventListener('emptied', () => { opened = false; });
  video.addEventListener('progress', drawStrip);
  video.addEventListener('seeked', () => {
    // A scrub's seek completed: the decoder is free, so the queue takes the freshest target
    // now. Guarded, because every seek fires this — a frame step's or a jump's must not drain
    // a scrub that is not happening.
    if (scrub.target != null) scrub.settled();
    drawStrip();
    applyCue();
    rememberNow();
    seekInFlight = false;
    // A seek that lands while PLAYING is a play from where it lands: the watch is re-armed
    // for the landed position, so a jump or a scrub back before the end mark stops there,
    // and one to at or past the mark plays on. (A scrub while paused arms nothing: the next
    // play() arms from its own position.)
    if (!video.paused) armStop(video.currentTime);
  });
  video.addEventListener('play', () => tb.sync());
  video.addEventListener('pause', () => { stopArmed = false; tb.sync(); rememberNow(); });
  video.addEventListener('ended', () => { stopArmed = false; tb.sync(); rememberNow(); });
  video.addEventListener('error', () => { video.classList.add('failed'); });

  const view = {
    el: wrap,
    kind: 'video',
    video,
    // Every view toolbar is shown by the one predicate, isInteracted(); there is no per-view
    // gate. The edge is this view's one declaration: a player's controls belong underneath.
    toolbarEdge: 'bottom',
    setInteract(on) { interact = !!on; applyInteract(); },
    setRanges,
    openRange, closeNewest, clearRanges, removeAt,
    back, forward,
    // One frame back (dir -1) or forward (dir +1). A seek; play state is untouched.
    step(dir) { seekTo(video.currentTime + dir * frameStep(item.fps)); tb.sync(); },
    currentTime() { return video.currentTime; },
    // The volume surface, for the toolbar's api and the test hook.
    toggleMute,
    setVolume,
    // The item's own keys. The board forwards each keydown addressed to the interacted item
    // here (see its per-item listener); true means the key was taken and the event stops.
    // M toggles mute; the rest are the mark and frame-step keys.
    onKey(e) {
      if (handleMuteKey(e, view)) return true;
      return handleMarkKey(e, view, { changed: () => emitChange(), toast: (m) => ctx.toast?.(m) });
    },
    // After undo/redo the model is restored but the view is not re-mounted: follow it. The
    // volume too — an undo that restores a duplicate's source re-applies its level.
    refresh() { applyMarks(); applyStrip(); applySubs(); applyVolume(); },
    // A subtitle file just landed beside this video (the user dropped one): ask for it
    // again. The mount-time ask is answered `none` once and never repeated, so without this
    // a sidecar dropped onto a video already on the board would need a reload to be found.
    // Only captions change here — whether they are on is the user's setting and is not touched.
    reloadSubs() { loadSubs(); },
    // The board calls this after a grip-resize and on camera changes: the caption layer is
    // laid out in layout pixels, so it must follow the wrap's new box. (A ResizeObserver below
    // covers the paths the board does not call — an undo that restores geometry.)
    resize() { applySubs(); },
    toolbar() { tb.sync(); return tb.el; },
    destroy() {
      disposed = true;
      // Where the playhead is, for the view that replaces this one (a tab switch back): the
      // last of the live writes, made before the element is emptied and its position lost.
      rememberNow();
      if (stopTimer) cancelAnimationFrame(stopTimer);
      scrub.release();
      // An owed wheel write is dropped, not flushed: the view is going away, and a write
      // from a destroyed view would emit into a board that has moved on.
      burst.cancel();
      scroll?.cancel();
      wrap.removeEventListener('wheel', onWheel);
      tb.el.removeEventListener('wheel', onWheel);
      hideCard();
      offResize?.();
      tb.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };


  // The caption layer's size is the wrap's, so it follows every change to the wrap: a
  // grip-resize, an undo or redo that restores geometry (which calls no view method), a
  // duplicate, a camera zoom. One observer covers them all, and fires only on a real change.
  const offResize = typeof ResizeObserver === 'function'
    ? (() => { const ro = new ResizeObserver(() => applySubs()); ro.observe(wrap); return () => ro.disconnect(); })()
    : null;

  applyInteract();
  applyMarks();
  applySubs();
  return view;
}
