// Volume, shared by the two players: the level maths, the wheel step, the mute key, and the
// wheel's write coalescer. Pure at import — nothing here touches the DOM — so both types'
// contracts stay importable in Node (core/state.js imports every type).
//
// The model holds two independent fields: `volume`, a level from 0 to 1 (absent is 1), and
// `muted`, a flag (absent is false). Mute is NEVER volume 0: the level stays where the
// presenter set it and unmute returns to it. Both are saved settings, not undo steps.

// How far one wheel notch moves the level: a tenth, so a full sweep is ten notches. The
// step is per NOTCH, not per pixel: a proportional step made a mouse wheel cross the whole
// range in three turns.
export const WHEEL_STEP = 0.1;

// One wheel notch, in the delta a wheel event reports it. A mouse reports about 100 per
// notch in pixel mode; a trackpad reports many small deltas that add up to roughly the same
// over one finger stroke. The accumulator below turns either into whole notches.
export const NOTCH_PX = 100;

// How long after the last wheel event a burst is taken as over, in ms. The element follows
// every event at once; this only paces the model write and the change it emits.
export const BURST_MS = 300;

// A level in 0..1. Anything that is not a finite number reads as the fallback; a number
// outside the range clamps to the nearer end rather than being discarded, because a
// hand-edited board that says 2 meant "loud", not "reset".
export function clampVolume(v, fallback = 1) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

// A wheel accumulator: turns a stream of wheel deltas into whole notches, so one mouse notch
// and one trackpad stroke both move the level by one WHEEL_STEP however many events either
// arrives as. The remainder is kept between events, so a slow trackpad swipe that totals
// 150px over twenty events yields one notch and carries 50 toward the next. The sign is the
// direction: up (a negative deltaY) is louder. Pure, and the remainder is carried in a
// closure so each view owns its own.
//
// `feed(deltaY, deltaMode)` returns the number of whole notches this event crossed —
// positive for louder, negative for quieter, 0 when the event did not complete one.
export function makeWheelNotches() {
  let carry = 0;
  let dir = 0;             // the sign of the last travel: +1 quieter, -1 louder
  return (deltaY, deltaMode = 0) => {
    const d = Number(deltaY);
    if (!Number.isFinite(d) || d === 0) return 0;
    const px = deltaMode === 1 ? d * 40 : d;
    const sign = Math.sign(px);
    // A reversal discards the part-notch already travelled the other way, so reversing the
    // wheel responds at once instead of first "undoing" the earlier travel.
    if (sign !== dir) { carry = 0; dir = sign; }
    carry += px;
    const notches = Math.trunc(-carry / NOTCH_PX);
    if (notches !== 0) carry -= -notches * NOTCH_PX;
    return notches;
  };
}

// The level after N whole notches (negative = quieter), on the notch grid — 0.5 less three
// notches is 0.2, not 0.19999999999999996, so the saved file and the slider read cleanly.
// Clamped; a notch that lands on the level it already had is the caller's signal to write
// nothing.
export function notchVolume(volume, notches) {
  const steps = Math.round(clampVolume(volume) / WHEEL_STEP) + notches;
  // The grid is tenths, so the level is kept to one decimal: 6 × 0.1 is 0.6000000000000001.
  return clampVolume(Math.round(steps * WHEEL_STEP * 10) / 10);
}

// The level after one wheel event, in whole notches — the two helpers above joined for a
// caller with no accumulator of its own. Retained for the simplest readers; a view keeps
// its own accumulator so trackpad travel is summed across events.
export function stepVolume(volume, deltaY, deltaMode = 0, acc = makeWheelNotches()) {
  return notchVolume(volume, acc(deltaY, deltaMode));
}

// The speaker icon's two states, from the mute flag ALONE — never the level, so a clip at
// volume 0 with mute off still shows an open speaker, and a muted clip at 60% still shows
// the slash. `muted` is true only for a literal true.
export function iconState(muted) {
  return muted === true ? 'muted' : 'on';
}

// `M` toggles mute. It is the item's own key, handled on the item's element like Home, End,
// `,` and `.` — an interacted item owns the keyboard, so this only ever runs while the item
// is interacted. Modifier-free: Ctrl+M, Alt+M and Shift+M belong to whoever else wants them.
// Pure over its inputs: `e` is { key, ctrlKey, altKey, metaKey, shiftKey, preventDefault() },
// `view` is { toggleMute() }. Returns true when it took the key.
export function handleMuteKey(e, view) {
  // `'M'` (with Shift) never reaches here as m: e.key carries the case, and the shift
  // guard below turns it away anyway. Only the bare lower-case key toggles.
  if (e.key !== 'm') return false;
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return false;
  e.preventDefault();
  view.toggleMute();
  return true;
}

// The wheel's coalescer. Every event updates the element at once, so the audio follows the
// wheel with no lag; the model write and the change it emits — a full board render and a
// scheduled save — happen ONCE per burst, after BURST_MS of quiet. A burst that never ends
// in silence (the user wheels and leaves interact) is flushed by the caller. `cancel()` is
// called from destroy so no write lands on a view that is gone.
//
// The timer is injected, like the scrub queue's, so the unit tier drives it with a captured
// callback and never a clock.
export function makeVolumeBurst({ commit, setTimeout: st = globalThis.setTimeout, clearTimeout: ct = globalThis.clearTimeout, burstMs = BURST_MS } = {}) {
  let timer = null;
  const flush = () => {
    if (timer == null) return;
    ct(timer);
    timer = null;
    commit();
  };
  return {
    // A wheel event moved the level: the write is owed, and the quiet window restarts.
    feed() {
      if (timer != null) ct(timer);
      timer = st(() => { timer = null; commit(); }, burstMs);
    },
    // The burst is over NOW — leaving interact, a destroy, any path that must not lose the
    // last notch. A no-op when nothing is owed.
    flush,
    // Nothing is owed any more: the view is going away and must not write after it.
    cancel() { if (timer != null) ct(timer); timer = null; },
    get pending() { return timer != null; },
  };
}

// ---------- the toolbar's volume group ----------
// The speaker's one face: a loud speaker, forced to TEXT presentation (\u{FE0E}) so it
// renders as a monochrome glyph in the toolbar's colour on every platform — never a full-
// colour emoji beside the other monochrome buttons. The muted face is the SAME glyph with a
// slash drawn over it by the stylesheet (`.muted::after`), so the two states are guaranteed
// to differ by exactly one stroke and share a baseline.
export const VOLUME_GLYPH = '\u{1F50A}\u{FE0E}';

// The two-state speaker button (it IS the mute button) and the slider, built once per mount
// for a player's mini toolbar. The DOM lives in this one builder so the audio and video
// toolbars — separate modules by design — never carry two copies of the slider's gestures.
// Pure at import: nothing here touches the DOM until mountVolumeGroup() is called.
//
// `cls` is the toolbar's class prefix ('audio-tb' or 'video-tb') so the group's nodes are
// styled by that toolbar's own rules. The api is the view's surface:
//   toggleMute()           the mute flag flips; the view writes the model and emits
//   preview(f)             the pointer moved the slider to a level f in 0..1: the ELEMENT
//                          follows at once; the model is not touched
//   commit(f)              the drag ended at f: the model is written ONCE, here
//
// The slider is a plain div track with a fill and a handle — never an <input type=range>.
// isTextInput() reads any INPUT as a text field, so a focused range input would make the
// app's capture-phase listener stand aside and swallow every item key (M, Home, End, `,`).
export function mountVolumeGroup({ cls, toggleMute, preview, commit }) {
  const group = document.createElement('span');
  group.className = `${cls}-vol`;
  // The speaker button. Its glyph, title and pressed state follow the mute flag alone.
  const icon = document.createElement('button');
  icon.type = 'button';
  icon.className = `${cls}-vol-icon`;
  icon.setAttribute('aria-label', 'Mute');
  icon.setAttribute('aria-pressed', 'false');
  icon.textContent = VOLUME_GLYPH;
  // A press never moves focus off the item wrapper, which is what the key path listens on.
  icon.addEventListener('mousedown', (e) => e.preventDefault());
  icon.addEventListener('click', (e) => { e.preventDefault(); toggleMute(); });
  // The slider: a track, its fill, and a handle. No tabindex on any part — the keys are the
  // item's and the slider is a pointer surface only.
  const track = document.createElement('div');
  track.className = `${cls}-vol-track`;
  const fill = document.createElement('div');
  fill.className = `${cls}-vol-fill`;
  const handle = document.createElement('div');
  handle.className = `${cls}-vol-handle`;
  track.append(fill, handle);
  group.append(icon, track);

  // A press on the group must never start a board drag (the toolbar stops pointerdown
  // itself, but the group is self-contained so it does too).
  group.addEventListener('pointerdown', (e) => e.stopPropagation());

  // The level under a pointer's x, as a fraction of the track's width.
  const levelAt = (clientX) => {
    const r = track.getBoundingClientRect();
    return r.width ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
  };
  // Press/drag: the element follows the pointer live through `preview`; the model is
  // written once on release through `commit`. The capture keeps the moves flowing past the
  // track's ends, and the clamp in levelAt holds the level at 0 or 1 there. Disabled while
  // muted — the stylesheet turns off its pointer events and dims it, and this guard is the
  // belt to that brace, so a muted clip's level cannot be changed by a drag.
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || track.classList.contains('disabled')) return;
    e.stopPropagation();
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    let last = levelAt(e.clientX);
    preview(last);
    const move = (ev) => { last = levelAt(ev.clientX); preview(last); };
    const up = () => {
      track.removeEventListener('pointermove', move);
      track.removeEventListener('pointerup', up);
      track.removeEventListener('pointercancel', up);
      commit(last);
    };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', up);
    track.addEventListener('pointercancel', up);
  });

  // Repaint from the model. The glyph, title and pressed state are written only when the
  // state CHANGES — sync runs on every timeupdate, and a textContent write re-lays the
  // button out. The slider's level is one custom property, which the fill and handle read.
  let shownState = null;
  function sync(muted, volume) {
    const state = iconState(muted);
    if (state !== shownState) {
      shownState = state;
      const on = state === 'on';
      icon.title = on ? 'Mute (M)' : 'Unmute (M)';
      icon.setAttribute('aria-label', icon.title);
      icon.setAttribute('aria-pressed', on ? 'false' : 'true');
      icon.classList.toggle('muted', !on);
      // The slider is disabled while muted: greyed out by the stylesheet, and untouchable.
      // It still SHOWS the level, which unmute will return to.
      track.classList.toggle('disabled', !on);
      track.setAttribute('aria-disabled', on ? 'false' : 'true');
    }
    track.style.setProperty('--v', `${clampVolume(volume) * 100}%`);
    track.setAttribute('aria-valuenow', String(Math.round(clampVolume(volume) * 100)));
  }
  sync(false, 1);

  return { el: group, icon, track, sync };
}
