// Video item. Plays from item.start and stops at item.end (end null = play to file end).
// Seeking waits for loadedmetadata; stopping listens to timeupdate. Native controls only.
//
// The contract half is pure and safe to import in Node. `mount` is the only DOM-touching export.
// The Home / End keys are this type's: they set the marks from the playhead of the SELECTED
// video. import/ never sizes a video from the file; the default is fixed.
import { mediaUrl, placeholder, withCaptureFields, CAPTURE_CONTROLS } from '../common.js';

export const type = 'video';
export const extensions = ['mp4', 'webm', 'mov', 'm4v', 'ogv'];
export const mime = (file) => !!file?.type?.startsWith('video/');

// Seconds, never negative, never NaN. `end` is null when absent, empty, or before `start`
// (judged against the CLAMPED start — the same rule the old inline code applied).
function normalizeOwn(v) {
  const num = (x, fallback) => { const n = Number(x); return Number.isFinite(n) ? n : fallback; };
  const start = Math.max(0, num(v?.start, 0));
  let end = v?.end == null || v?.end === '' ? null : Math.max(0, num(v.end, null) ?? 0);
  if (end != null && end < start) end = null;
  return { start, end };
}
// The capture field (`url`) rides along after the range: a video fetched from a web address
// can be re-downloaded from the chip row.
const fields = withCaptureFields({ normalize: normalizeOwn, serialize: (it) => ({ start: it.start ?? 0, end: it.end ?? null }) });
export const normalize = fields.normalize;
export const serialize = fields.serialize;
export const copy = fields.copy;
export const controls = CAPTURE_CONTROLS;

export const initialSize = () => ({ w: 640, h: 360 });

// A new item of this type from an imported file: a fixed size. The model's normalize fills
// in every other default, so import never learns them.
export const create = () => initialSize();

// A new video starts at 0 and plays to the file's end.
export const defaults = () => ({ start: 0, end: null });

// The Home / End keys are the video's own: they set the marks from the playhead. They are
// handled here, on the video's element, and are in no key table — an interacted item owns
// the keyboard (the app's capture-phase listener stands aside), so this only ever runs
// while the video is interacted, which is the only time it has the keys.
//
// Pure over its inputs, so the unit tier can drive it: `e` is { key, shiftKey,
// preventDefault() }, `view` is the mounted view ({ mark(which), clearMarks(), currentTime()
// }), `report` is { changed(), toast(msg) }. Returns true when it took the key.
export function handleMarkKey(e, view, report) {
  const k = e.key;
  if (k === 'Home' && !e.shiftKey) {
    e.preventDefault();
    const t = view.mark('start');
    report.changed();
    report.toast(`start mark: ${t.toFixed(2)}s`);
    return true;
  }
  if (k === 'End') {
    e.preventDefault();
    const t = view.mark('end');
    report.changed();
    report.toast(`end mark: ${t.toFixed(2)}s`);
    return true;
  }
  if (k === 'Home' && e.shiftKey) {
    e.preventDefault();
    view.clearMarks();
    report.changed();
    return true;
  }
  return false;
}

export function mount(item, ctx = {}) {
  if (!item.src) return { el: placeholder(item, 'Video'), destroy() {} };
  // The view's element is a wrapper so the replay button is a DOM sibling of the
  // <video> — never part of native controls, never blocking the rest of the item.
  const wrap = document.createElement('div');
  wrap.className = 'item-video-wrap';
  const video = document.createElement('video');
  video.className = 'item-video';
  video.src = mediaUrl(item.src);
  video.preload = 'metadata';
  video.controls = false;        // enabled only in interact mode
  video.playsInline = true;
  video.crossOrigin = 'anonymous';
  const replay = document.createElement('button');
  replay.type = 'button';
  replay.className = 'item-video-replay';
  replay.title = 'Replay from start mark';
  replay.textContent = '⟳';
  wrap.append(video, replay);

  let seekPending = true;
  let stopTimer = null;
  let interact = false;

  function seekToStart() {
    const s = item.start ?? 0;
    if (s > 0) {
      try { video.currentTime = s; } catch { /* metadata not ready */ }
    }
  }

  video.addEventListener('loadedmetadata', () => {
    seekPending = false;
    seekToStart();
    // With preload="metadata" a paused video at 0 shows black; a tiny seek decodes
    // the first frame so the item shows its poster-like frame after reload.
    if ((item.start ?? 0) === 0) { try { video.currentTime = 0.001; } catch { /* ignore */ } }
  });
  video.addEventListener('error', () => { video.classList.add('failed'); });
  video.addEventListener('play', () => {
    replay.classList.add('playing');
    if (seekPending) return;
    // If the user hit play before we sought, snap to the start mark first.
    if (item.start > 0 && video.currentTime < item.start - 0.05) video.currentTime = item.start;
  });
  video.addEventListener('pause', () => { replay.classList.remove('playing'); });
  // Replay: seek to the start mark and play (visible whenever paused).
  replay.addEventListener('click', (e) => {
    e.stopPropagation();
    try { video.currentTime = item.start ?? 0; } catch { /* metadata not ready */ }
    video.play().catch(() => { /* autoplay blocked: stays paused */ });
  });
  // Stop at the end mark: timeupdate fires ~4Hz, so also poll while playing for accuracy.
  video.addEventListener('timeupdate', checkEnd);
  video.addEventListener('seeked', checkEnd);
  function checkEnd() {
    const end = item.end;
    if (end == null || video.paused) return;
    if (video.currentTime >= end - 0.02) {
      video.pause();
      try { video.currentTime = item.start ?? 0; } catch { /* ignore */ }
    }
  }
  function tick() {
    checkEnd();
    if (!video.paused && item.end != null) stopTimer = requestAnimationFrame(tick);
  }
  video.addEventListener('play', () => { if (item.end != null) stopTimer = requestAnimationFrame(tick); });
  video.addEventListener('pause', () => { if (stopTimer) cancelAnimationFrame(stopTimer); });

  const view = {
    el: wrap,
    kind: 'video',
    video,
    setInteract(on) { interact = !!on; video.controls = interact; },
    // Scrubbing alone never changes marks; only these do.
    mark(which) {
      const t = video.currentTime;
      if (which === 'start') { item.start = t; if (item.end != null && item.end < t) item.end = null; }
      if (which === 'end') { item.end = (t > (item.start ?? 0)) ? t : null; }
      return t;
    },
    clearMarks() { item.start = 0; item.end = null; },
    currentTime() { return video.currentTime; },
    // The item's own keys. The board forwards each keydown addressed to the interacted item
    // here (see its per-item listener); true means the key was taken and the event stops.
    // The board only forwards while the item is interacted, so no gate is needed here.
    onKey(e) {
      return handleMarkKey(e, view, { changed: () => ctx.emitChange?.(), toast: (m) => ctx.toast?.(m) });
    },
    destroy() {
      if (stopTimer) cancelAnimationFrame(stopTimer);
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
  return view;
}
