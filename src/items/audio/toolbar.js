// The audio item's mini toolbar: play/pause, the time, Back, Forward, open a range at the
// playhead, close the newest open range, remove the range at the playhead, and volume. It
// floats BELOW the audio item while that item is interacted (the board mounts it in
// #floating, the chrome band above strokes, and places it in screen coordinates so it stays
// upright), never in the shared toolbar.
//
// Built ONCE per mount and reused: the board rebuilds its overlay on every drag frame, and
// re-appending the same element keeps a focused control's focus.
//
// The api is the view's own surface: { get(): item, audio, play(), pause(), toggle(),
// openRange(), closeNewest(), clearRanges(), removeAt(), back(), forward(), toggleMute(),
// previewVolume(f), commitVolume(f) }. The range functions are the very ones the range keys
// call, so a button press and a key press share one history path. The volume callbacks are the
// view's too: `toggleMute` flips the flag, `previewVolume` makes the ELEMENT follow a drag,
// and `commitVolume` writes the model once on release. This module never touches the model.
//
// Back and Forward are never disabled: 0 and the file's end are real destinations when no
// range start lies that way. Pure at import: nothing here touches the DOM until
// mountAudioToolbar() is called.
import { fmt } from './format.js';
import { mountVolumeGroup } from '../volume.js';

export function mountAudioToolbar(api) {
  const el = document.createElement('div');
  el.className = 'audio-toolbar';
  el.setAttribute('role', 'toolbar');
  el.setAttribute('aria-label', 'Audio playback');

  // A press on the toolbar must never start a board drag. Keys are NOT swallowed: the app's
  // capture-phase listener already stands aside while an item is interacted, and Escape has
  // to reach the board (through the toolbar's own listener in mountToolbar) so it can leave
  // INTERACT.
  el.addEventListener('pointerdown', (e) => e.stopPropagation());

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

  const play = btn('\u25B6', 'audio-tb-btn audio-tb-play', 'Play', () => api.toggle());
  const time = document.createElement('span');
  time.className = 'audio-tb-time';
  time.setAttribute('aria-live', 'off');
  const mStart = btn('\u27E8[', 'audio-tb-btn audio-tb-open', 'Open a range at the playhead (Home)', () => api.openRange());
  const mEnd = btn(']\u27E9', 'audio-tb-btn audio-tb-close', 'Close the newest open range at the playhead (End)', () => api.closeNewest());
  const clear = btn('\u2715', 'audio-tb-btn audio-tb-clear', 'Remove the range at the playhead (Shift+End)', () => api.removeAt());
  const back = btn('\u23EE', 'audio-tb-btn audio-tb-back', 'Back to the previous range start', () => api.back());
  const fwd = btn('\u23ED', 'audio-tb-btn audio-tb-forward', 'Forward to the next range start', () => api.forward());
  // The volume group: the speaker button that IS the mute button, and the slider. Built by
  // the one shared builder so the slider's gestures are written once for both players; its
  // nodes carry this toolbar's class prefix so its own stylesheet rules style them.
  const vol = mountVolumeGroup({
    cls: 'audio-tb',
    toggleMute: () => api.toggleMute(),
    preview: (f) => api.previewVolume(f),
    commit: (f) => api.commitVolume(f),
  });
  group.append(play, time, back, fwd, mStart, mEnd, clear, vol.el);
  el.appendChild(group);

  function sync() {
    const it = api.get();
    const a = it && api.audio ? api.audio : null;
    const playing = a ? !a.paused : false;
    play.textContent = playing ? '\u23F8' : '\u25B6';
    play.title = playing ? 'Pause' : 'Play';
    play.classList.toggle('active', playing);
    time.textContent = a ? `${fmt(a.currentTime)} / ${fmt(a.duration)}` : '0:00.0 / 0:00.0';
    // The close and remove buttons are disabled only when there is nothing for them to act on:
    // no open range to close, no range at all to remove. The open button never is.
    mEnd.classList.toggle('disabled', !it || !it.ranges?.some((r) => r.end == null));
    clear.classList.toggle('disabled', !it || !it.ranges?.length);
    // The icon follows the mute flag alone; the slider follows the LEVEL — read from the
    // element, so a drag in progress (the element moves first, the model on release) shows
    // on the slider while the pointer is still down.
    vol.sync(it ? it.muted === true : false, a ? a.volume : (it ? it.volume : 1));
  }

  return { el, sync, destroy() { el.remove(); } };
}
