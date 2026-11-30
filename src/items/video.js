// Video item. Plays from item.start and stops at item.end (end null = play to file end).
// Seeking waits for loadedmetadata; stopping listens to timeupdate. Native controls only.
import { mediaUrl, placeholder } from './common.js';

export function mount(item) {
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

  return {
    el: wrap,
    kind: 'video',
    video,
    setInteract(on) { video.controls = on; },
    // Scrubbing alone never changes marks; only these do.
    mark(which) {
      const t = video.currentTime;
      if (which === 'start') { item.start = t; if (item.end != null && item.end < t) item.end = null; }
      if (which === 'end') { item.end = (t > (item.start ?? 0)) ? t : null; }
      return t;
    },
    clearMarks() { item.start = 0; item.end = null; },
    currentTime() { return video.currentTime; },
    destroy() {
      if (stopTimer) cancelAnimationFrame(stopTimer);
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}
