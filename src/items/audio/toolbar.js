// The audio item's mini toolbar: play/pause, the time, mark start, mark end, clear range,
// replay. It floats BELOW the audio item while that item is interacted (the board mounts it
// in #floating, the chrome band above strokes, and places it in screen coordinates so it stays
// upright), never in the shared toolbar.
//
// Built ONCE per mount and reused: the board rebuilds its overlay on every drag frame, and
// re-appending the same element keeps a focused control's focus.
//
// The api is the view's own surface: { get(): item, play(), pause(), mark(which), clearMarks(),
// replay() }. `mark`/`clearMarks` are the very functions the mark keys call, so a button press
// and a key press share one history path. This module never touches the model itself.
// Pure at import: nothing here touches the DOM until mountAudioToolbar() is called.
const fmt = (t) => {
  if (!Number.isFinite(t)) return '0:00.0';
  const s = Math.max(0, t);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(Math.floor(sec)).padStart(2, '0')}`;
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
};

export function mountAudioToolbar(api) {
  const el = document.createElement('div');
  el.className = 'audio-toolbar';
  el.setAttribute('role', 'toolbar');
  el.setAttribute('aria-label', 'Audio playback');

  // A press on the toolbar must never start a board drag, and a key pressed inside a control
  // must never reach the app's bindings (a <button> is not a text input, so the app's own
  // guard does not cover it).
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  for (const t of ['keydown', 'keyup', 'keypress']) el.addEventListener(t, (e) => e.stopPropagation());

  const btn = (label, cls, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.textContent = label;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // a press never moves focus off the item
    b.addEventListener('click', (e) => { e.preventDefault(); onClick(); });
    return b;
  };

  const group = document.createElement('span');
  group.className = 'audio-tb-group';

  const play = btn('\u25B6', 'audio-tb-btn audio-tb-play', 'Play', () => api.play());
  const time = document.createElement('span');
  time.className = 'audio-tb-time';
  time.setAttribute('aria-live', 'off');
  const mStart = btn('\u27E8[', 'audio-tb-btn', 'Mark start at the playhead', () => api.mark('start'));
  const mEnd = btn(']\u27E9', 'audio-tb-btn', 'Mark end at the playhead', () => api.mark('end'));
  const clear = btn('\u2715', 'audio-tb-btn audio-tb-clear', 'Clear the range', () => api.clearMarks());
  const replay = btn('\u27F3', 'audio-tb-btn audio-tb-replay', 'Replay from the start mark', () => api.replay());
  group.append(play, time, mStart, mEnd, clear, replay);
  el.appendChild(group);

  function sync() {
    const it = api.get();
    const a = it && api.audio ? api.audio : null;
    const playing = a ? !a.paused : false;
    play.textContent = playing ? '\u23F8' : '\u25B6';
    play.title = playing ? 'Pause' : 'Play';
    play.classList.toggle('active', playing);
    time.textContent = a ? `${fmt(a.currentTime)} / ${fmt(a.duration)}` : '0:00.0 / 0:00.0';
    const none = !it || ((it.start ?? 0) === 0 && it.end == null);
    clear.classList.toggle('disabled', none);
  }

  return { el, sync, destroy() { el.remove(); } };
}
