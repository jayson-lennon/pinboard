// Audio item. A wavesurfer.js waveform over a hidden <audio> element, with ONE region that
// IS the item's start/end marks (drag its handles to set them). Play starts from the
// playhead wherever a scrub or a stop left it. The jump button only moves the playhead to
// the start mark and never changes whether the item is playing. The playhead always stops
// at the end of an audio track, and stops when it REACHES the range's end mark from before
// it — from at or past the mark a play runs on to the track's end (the end mark is where
// playback stops, never a cage: see playrange.js). It is never rewound by either.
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

export const type = 'audio';
export const extensions = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba'];
export const mime = (file) => !!file?.type?.startsWith('audio/');

// Seconds, never negative, never NaN — the video's exact shape. `end` is null when absent,
// empty, or not after `start`: a start mark alone is valid, the end mark is optional.
// The volume is the two players' shared shape: a level in 0..1 (absent is 1, a non-number
// is 1, a number outside the range clamps to the nearer end) and a mute flag that is true
// only for a literal true. Both are saved settings, never undo steps.
function normalizeOwn(v) {
  const num = (x, fallback) => { const n = Number(x); return Number.isFinite(n) ? n : fallback; };
  const start = Math.max(0, num(v?.start, 0));
  let end = v?.end == null || v?.end === '' ? null : Math.max(0, num(v.end, null) ?? 0);
  if (end != null && end <= start) end = null;
  const out = { start, end, volume: clampVolume(v?.volume) };
  if (v?.muted === true) out.muted = true;
  return out;
}
// The capture field (`url`) rides along after the range: an audio file fetched from a web
// address can be re-downloaded from the chip row, like a video's or an image's.
// `volume` and `muted` are written only when non-default, so a board saved before they were
// stored round-trips byte-identically (the same rule `fps` and `subs` follow).
const serializeOwn = (it) => {
  const out = { start: it.start ?? 0, end: it.end ?? null };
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

// A new audio item starts at 0 and has no end mark.
export const defaults = () => ({ start: 0, end: null });

// The range label's horizontal breathing room on top of its text, in px, when deciding
// whether the range is wide enough to show it.
const LABEL_PADDING = 8;

// The Home / End keys are the audio item's own: they set the marks from the playhead. They
// are handled on the item's element and are in no key table — an interacted item owns the
// keyboard (the app's capture-phase listener stands aside), so this only ever runs while
// the item is interacted. Pure over its inputs so the unit tier can drive it: `e` is
// { key, shiftKey, preventDefault() }, `view` is { markFromPlayhead(which), clearMarks() },
// `report` is { toast(msg) }. The view's own mark functions record history and emit, so
// there is nothing to report as changed. Returns true when it took the key.
export function handleMarkKey(e, view, report) {
  const k = e.key;
  if (k === 'Home' && !e.shiftKey) {
    e.preventDefault();
    report.toast(`start mark: ${view.markFromPlayhead('start').toFixed(2)}s`);
    return true;
  }
  if (k === 'End') {
    e.preventDefault();
    report.toast(`end mark: ${view.markFromPlayhead('end').toFixed(2)}s`);
    return true;
  }
  if (k === 'Home' && e.shiftKey) {
    e.preventDefault();
    view.clearMarks();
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
function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
  const accent = v('--accent', '#e6a23c');
  return {
    wave: v('--fg-dim', 'rgba(255,255,255,0.45)'),
    progress: accent,
    cursor: accent,
    region: tint(v('--fg', '#808080'), 0.2),
    // The handles are NOT the accent: the playhead is. The theme's timer grip (the
    // colourblind-safe blue) reads as
    // "marked", sits far from the accent in every shipped theme, and — unlike the foreground —
    // is mid-saturation enough to be a grip rather than a warning. Optional on a theme.
    handle: v('--timer-green', '#8ab4f8'),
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
  let region = null;
  let label = null;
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
  let colors = themeColors();
  // The range's fill and its handles are painted by board.css through these variables (see
  // the theme handler).
  wrap.style.setProperty('--audio-region', colors.region);
  wrap.style.setProperty('--audio-handle', colors.handle);

  // ---------- the toolbar (built once; the board places it while the item is interacted) ----------
  // It is built before the functions it calls are declared: they are hoisted, and the toolbar
  // only invokes them from a click long after this mount has returned.
  // The toolbar's one play button: pause if playing, else play. The icon follows the
  // element's own play/pause events (which re-sync the toolbar), never the click.
  function toggle() { if (audio.paused) play(); else pause(); }
  const tb = mountAudioToolbar({
    get: () => item, audio, play, pause, toggle, mark: markFromPlayhead, clearMarks, jumpToStart,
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

  // ---------- marks: every path funnels here, one history entry per gesture ----------
  // `start`/`end` are the item's persisted marks. A zero-length range is "no end".
  function setMarks(start, end, label) {
    const s = Math.max(0, Number(start) || 0);
    const e = (end != null && Number.isFinite(end) && end > s) ? end : null;
    const before = { start: item.start ?? 0, end: item.end ?? null };
    const after = { start: s, end: e };
    if (before.start === after.start && before.end === after.end) return;
    const write = (values) => { item.start = values.start; item.end = values.end; applyMarks(); tb.sync(); };
    pushHistory({ label, undo: () => write(before), redo: () => write(after) });
    write(after);
    emitChange();
  }
  function markFromPlayhead(which) {
    const t = audio.currentTime;
    if (which === 'start') { setMarks(t, (item.end != null && item.end > t) ? item.end : null, 'audio start mark'); }
    if (which === 'end') { setMarks(item.start ?? 0, t > (item.start ?? 0) ? t : null, 'audio end mark'); }
    return t;
  }
  function clearMarks() { setMarks(0, null, 'clear audio marks'); }

  // Move the wavesurfer region to the item's marks. Only after `ready`; guarded so the
  // region events this fires never re-enter history.
  function applyMarks() {
    if (!ws || !regions || !ready) return;
    applying = true;
    try {
      const duration = ws.getDuration() || 0;
      const start = Math.min(item.start ?? 0, duration);
      const end = item.end != null ? Math.min(item.end, duration) : duration;
      if (region) region.remove();
      // The range's length, shown inside the range at its bottom-right. A start-only mark has
      // an open end and so no length to show; a degenerate range (a marker) has none worth
      // showing. The label is an ELEMENT the plugin mounts inside the range and tags
      // part="region-content", so board.css styles it across the shadow boundary; the pill's
      // pointer-events is none so a press on it scrubs like any press on the body.
      const closed = item.end != null && end - start >= 0.05;
      label = closed ? document.createElement('span') : null;
      if (label) { label.className = 'audio-range-len'; label.textContent = fmt(end - start); }
      region = regions.addRegion({
        start, end,
        color: colors.region,
        drag: false,                  // the body does not move; only the handles set the marks
        resizeStart: true,
        resizeEnd: item.end != null,  // a start-only mark has an open end
        content: label ?? '',
      });
    } finally {
      applying = false;
    }
    fitLabel();
  }

  // Show the label only when the range is wide enough to hold it: a label wider than its
  // range would cover waveform it does not describe. Measured after layout — offsetWidth is
  // 0 until the element is in the shadow DOM and positioned — so this runs a frame later,
  // and is safe to call on every update (idempotent, no model write).
  function fitLabel() {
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
  // Jump the playhead to the start mark. It is a SEEK and nothing else: it never starts or
  // stops playback. While playing, the end-stop follows the seek's landing (see the `seeked`
  // listener): a jump is a scrub by another name. While paused, the playhead simply lands.
  function jumpToStart() {
    seekTo(item.start ?? 0);
    tb.sync();
  }
  function pause() {
    if (ws && ready) ws.pause(); else audio.pause();
    mode = 'idle';
    tb.sync();
  }
  // Stop at the end mark while the watch is armed, without rewinding: a CROSSING of the mark
  // from before it, never a position test. Armed by every play and re-armed by a seek that
  // lands while playing; cleared by pause and by the clip's end. timeupdate fires at ~4 Hz,
  // so poll while it matters.
  function checkEnd() {
    if (!stopArmed || item.end == null) return;
    // A play that has not started yet (the element is still resolving its play() promise)
    // cannot be paused: a pause() in that window cancels the pending play, fires `pause`,
    // which clears this watch, and then playback proceeds anyway. Wait for the element to
    // report playing before the end mark is consulted. A seek in flight is the same wait:
    // currentTime is stale until it lands, so a check mid-seek reads the wrong position.
    if (audio.paused || audio.seeking || seekInFlight) return;
    const t = audio.currentTime;
    if (reachedEnd(stopFrom, t, item.end)) {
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
    if (stopArmed && item.end != null) stopTimer = requestAnimationFrame(tick);
    else stopTimer = null;
  }
  // Arm the watch for a play that starts at `from` seconds. A play from at or past the end
  // mark is not a play that can reach it, so it is never armed: the clip plays out.
  function armStop(from) {
    if (stopTimer) cancelAnimationFrame(stopTimer);
    stopTimer = null;
    stopArmed = false;
    if (item.end == null) return;
    if (from >= item.end - STOP_WINDOW) return;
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
    ws = null; regions = null; region = null; label = null;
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

  audio.addEventListener('timeupdate', drawBar);
  audio.addEventListener('play', () => { if (mode === 'idle') mode = 'playing'; tb.sync(); });
  audio.addEventListener('pause', () => { mode = 'idle'; stopArmed = false; tb.sync(); });
  audio.addEventListener('ended', () => { mode = 'idle'; stopArmed = false; tb.sync(); });
  // Where this player opens: where the page last left its playhead (a tab switch back),
  // else its start mark — a clip with a marked frame opens on it. A seek is not a model
  // change: no history entry, no emit, no save.
  audio.addEventListener('loadedmetadata', () => {
    drawBar();
    const open = openPosition(item.id, item.src, item.start);
    if (audio.currentTime !== open) { try { audio.currentTime = open; } catch { /* ignore */ } }
  });
  // A seek that lands while PLAYING is a play from where it lands: the watch is re-armed for
  // the landed position, so a jump or a scrub back before the end mark stops there, and one
  // to at or past the mark plays on. (A seek while paused arms nothing: the next play() arms
  // from its own position.)
  audio.addEventListener('seeking', () => { seekInFlight = true; });
  audio.addEventListener('seeked', () => {
    seekInFlight = false;
    if (!audio.paused) armStop(audio.currentTime);
  });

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
    });
    ws.on('error', fail);
    ws.on('timeupdate', checkEnd);
    // The number follows the handle while it is dragged (region-update fires per move);
    // the model is written once at the end (region-updated), as before.
    regions.on('region-update', (r) => {
      if (applying || !label || r !== region) return;
      label.textContent = fmt(Math.max(0, r.end - r.start));
      fitLabel();
    });
    regions.on('region-updated', (r) => {
      if (applying) return;
      const end = item.end != null || r.end < (ws.getDuration() - 0.01) ? r.end : null;
      setMarks(r.start, end, 'drag audio range');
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
    setMarks,
    markFromPlayhead,
    clearMarks,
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
      // Where the playhead was, for the view that replaces this one (a tab switch back).
      // Remembered before the element is emptied, which is when its position is lost.
      if (Number.isFinite(audio.duration) && audio.duration > 0) rememberPlayhead(item.id, item.src, audio.currentTime);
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
    // The range body and handles are coloured by board.css through var(--audio-region) and
    // var(--audio-handle) — !important over wavesurfer's inline paint — so a theme change
    // only has to refresh the two variables on the wrap; both follow the theme live.
    wrap.style.setProperty('--audio-region', colors.region);
    wrap.style.setProperty('--audio-handle', colors.handle);
  }) : null;

  applyInteract();
  return view;
}
