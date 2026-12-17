// The video item's mini toolbar: play/pause, the time, Back, Forward, open a range at the
// playhead, close the newest open range, remove the range at the playhead, captions, and
// volume. It floats BELOW the video item while that item is interacted (the board mounts it in
// #floating, the chrome band above strokes, and places it in screen coordinates so it stays
// upright), never in the shared toolbar.
//
// Built ONCE per mount and reused: the board rebuilds its overlay on every drag frame, and
// re-appending the same element keeps a focused control's focus.
//
// The api is the view's own surface: { get(): item, video, play(), pause(), toggle(),
// openRange(), closeNewest(), clearRanges(), removeAt(), back(), forward(), subsAvailable(),
// subsOn(), toggleSubs(), toggleMute(), previewVolume(f), commitVolume(f) }. The range
// functions are the very ones the range keys call, so a button press and a key press share one
// history path. The volume callbacks are the view's too: `toggleMute` flips the flag,
// `previewVolume` makes the ELEMENT follow a drag, and `commitVolume` writes the model once on
// release. This module never touches the model.
//
// Back and Forward are never disabled: 0 and the file's end are real destinations when no
// range start lies that way. There are deliberately no frame-step buttons: `,` and `.` step one
// frame, and that is the only way. Pure at import: nothing here touches the DOM until
// mountVideoToolbar() is called.
import { fmt } from './format.js';
import { mountVolumeGroup } from '../volume.js';

export function mountVideoToolbar(api) {
  const el = document.createElement('div');
  el.className = 'video-toolbar';
  el.setAttribute('role', 'toolbar');
  el.setAttribute('aria-label', 'Video playback');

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
  group.className = 'video-tb-group';

  const play = btn('\u25B6', 'video-tb-btn video-tb-play', 'Play', () => api.toggle());
  const time = document.createElement('span');
  time.className = 'video-tb-time';
  time.setAttribute('aria-live', 'off');
  const mStart = btn('\u27E8[', 'video-tb-btn video-tb-open', 'Open a range at the playhead (Home)', () => api.openRange());
  const mEnd = btn(']\u27E9', 'video-tb-btn video-tb-close', 'Close the newest open range at the playhead (End)', () => api.closeNewest());
  const clear = btn('\u2715', 'video-tb-btn video-tb-clear', 'Remove the range at the playhead (Shift+End)', () => api.removeAt());
  const back = btn('\u23EE', 'video-tb-btn video-tb-back', 'Back to the previous range start', () => api.back());
  const fwd = btn('\u23ED', 'video-tb-btn video-tb-forward', 'Forward to the next range start', () => api.forward());
  // Captions. The button EXISTS only while the video has a sidecar (subsAvailable), so a
  // video with no subtitles never shows a control that could do nothing; it is `.active`
  // while the captions are on. The label is the CC badge every player uses.
  const cc = btn('CC', 'video-tb-btn video-tb-cc', 'Captions', () => api.toggleSubs?.());
  // The volume group: the speaker button that IS the mute button, and the slider. Built by
  // the one shared builder so the slider's gestures are written once for both players; its
  // nodes carry this toolbar's class prefix so its own stylesheet rules style them.
  const vol = mountVolumeGroup({
    cls: 'video-tb',
    toggleMute: () => api.toggleMute(),
    preview: (f) => api.previewVolume(f),
    commit: (f) => api.commitVolume(f),
  });
  group.append(play, time, back, fwd, mStart, mEnd, clear, cc, vol.el);
  el.appendChild(group);

  function sync() {
    const it = api.get();
    const v = it && api.video ? api.video : null;
    const playing = v ? !v.paused : false;
    play.textContent = playing ? '\u23F8' : '\u25B6';
    play.title = playing ? 'Pause' : 'Play';
    play.setAttribute('aria-label', play.title);
    play.classList.toggle('active', playing);
    time.textContent = v ? `${fmt(v.currentTime)} / ${fmt(v.duration)}` : '0:00.0 / 0:00.0';
    // The close and remove buttons are disabled only when there is nothing for them to act on:
    // no open range to close, no range at all to remove. The open button never is.
    mEnd.classList.toggle('disabled', !it || !it.ranges?.some((r) => r.end == null));
    clear.classList.toggle('disabled', !it || !it.ranges?.length);
    const available = !!it && !!api.subsAvailable?.();
    cc.hidden = !available;
    const on = available && !!api.subsOn?.();
    cc.classList.toggle('active', on);
    cc.title = on ? 'Hide captions' : 'Captions';
    cc.setAttribute('aria-pressed', on ? 'true' : 'false');
    // The icon follows the mute flag alone; the slider follows the LEVEL — read from the
    // element, so a drag in progress (the element moves first, the model on release) shows
    // on the slider while the pointer is still down.
    vol.sync(it ? it.muted === true : false, v ? v.volume : (it ? it.volume : 1));
  }

  return { el, sync, destroy() { el.remove(); } };
}
