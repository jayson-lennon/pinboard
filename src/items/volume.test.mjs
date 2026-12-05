// Unit tests for the players' shared volume maths: clamping, the wheel step, the icon's two
// states, the M key, and the wheel's write coalescer. Every test is one behaviour; the
// coalescer's timers are captured, never a clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampVolume, stepVolume, notchVolume, makeWheelNotches, iconState, handleMuteKey, makeVolumeBurst, WHEEL_STEP, BURST_MS } from './volume.js';

// A key event stub: only the fields the handler reads, with a counted preventDefault.
const KEY = (key, mods = {}) => {
  const e = { key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods, prevented: 0 };
  e.preventDefault = () => { e.prevented += 1; };
  return e;
};

// A coalescer whose timers are captured: the test fires the pending one itself.
function harness() {
  const commits = [];
  let fire = null;
  let cleared = 0;
  const burst = makeVolumeBurst({
    commit: () => commits.push('commit'),
    setTimeout: (fn, ms) => { fire = { fn, ms }; return 'timer'; },
    // A real clear disarms the pending timer; the stub must too, or `armed` lies after a flush.
    clearTimeout: () => { cleared += 1; fire = null; },
  });
  return { burst, commits, get armed() { return !!fire; }, get ms() { return fire?.ms; }, fire: () => { const f = fire; fire = null; f.fn(); }, get cleared() { return cleared; } };
}

// ---------- clampVolume ----------

test('clampVolume passes a level inside 0 to 1 through unchanged', () => {
  // Given a level of 0.37
  // When it is clamped
  // Then it is still 0.37
  assert.equal(clampVolume(0.37), 0.37);
});

test('clampVolume clamps a level above 1 down to 1', () => {
  // Given a level of 2
  // When it is clamped
  // Then it reads as 1, the nearer end
  assert.equal(clampVolume(2), 1);
});

test('clampVolume clamps a negative level up to 0', () => {
  // Given a level of -0.5
  // When it is clamped
  // Then it reads as 0
  assert.equal(clampVolume(-0.5), 0);
});

test('clampVolume reads a non-number as the fallback', () => {
  // Given a level of "loud"
  // When it is clamped with a fallback of 1
  // Then it reads as the fallback
  assert.equal(clampVolume('loud', 1), 1);
});

test('clampVolume reads NaN as the fallback', () => {
  // Given a level of NaN
  // When it is clamped
  // Then it reads as the fallback, 1
  assert.equal(clampVolume(NaN), 1);
});

test('clampVolume keeps zero as zero — a silent clip is not an absent one', () => {
  // Given a level of 0
  // When it is clamped
  // Then it is still 0
  assert.equal(clampVolume(0), 0);
});

test('clampVolume reads a numeric string as the number', () => {
  // Given a level of "0.4"
  // When it is clamped
  // Then it reads as 0.4
  assert.equal(clampVolume('0.4'), 0.4);
});

// ---------- the wheel: one notch is a tenth, however the wheel reports it ----------

test('the wheel step is a tenth of the range', () => {
  // Given nothing
  // When the step is read
  // Then a full sweep is ten notches
  assert.equal(WHEEL_STEP, 0.1);
});

test('one notch down from half lowers the level by a tenth', () => {
  // Given a level of 0.5
  // When one notch down is applied
  // Then the level is 0.4
  assert.equal(notchVolume(0.5, -1), 0.4);
});

test('one notch up from half raises the level by a tenth', () => {
  // Given a level of 0.5
  // When one notch up is applied
  // Then the level is 0.6
  assert.equal(notchVolume(0.5, 1), 0.6);
});

test('a mouse notch is exactly one step: one event of 100 pixels', () => {
  // Given a fresh accumulator
  const acc = makeWheelNotches();
  // When one mouse notch arrives, 100 pixels down
  // Then it is exactly one notch quieter
  assert.equal(acc(100), -1);
});

test('a second mouse notch is a second step', () => {
  // Given an accumulator that has taken one notch
  const acc = makeWheelNotches();
  acc(100);
  // When a second notch arrives
  // Then it is one more notch quieter
  assert.equal(acc(100), -1);
});

test('a trackpad stroke is one step: ten small deltas that total one notch', () => {
  // Given a fresh accumulator
  const acc = makeWheelNotches();
  // When ten deltas of 10 pixels arrive, totalling one notch
  const fired = Array.from({ length: 10 }, () => acc(10));
  // Then exactly one notch fired across the whole stroke, and it fired on the last
  assert.equal(fired.reduce((a, b) => a + b, 0), -1);
  assert.equal(fired[9], -1);
});

test('a part-notch of trackpad travel carries over to the next event', () => {
  // Given an accumulator that has taken 60 pixels of travel
  const acc = makeWheelNotches();
  acc(60);
  // When 50 more pixels arrive
  // Then one notch fires — 110 pixels is one notch and a carried 10
  assert.equal(acc(50), -1);
});

test('a notch up is louder: a negative deltaY is a positive notch count', () => {
  // Given a fresh accumulator
  const acc = makeWheelNotches();
  // When a notch arrives upward, −100 pixels
  // Then it is one notch louder
  assert.equal(acc(-100), 1);
});

test('reversing the wheel discards the travel made the other way', () => {
  // Given an accumulator that has taken 60 pixels down
  const acc = makeWheelNotches();
  acc(60);
  // When the wheel reverses and travels 60 pixels up
  // Then nothing fires — the 60 down is not "undone" first, it is dropped, and 60 up is short of a notch
  assert.equal(acc(-60), 0);
  // And the next 40 up completes the notch
  assert.equal(acc(-40), 1);
});

test('a line-mode event moves forty times a pixel-mode one', () => {
  // Given a fresh accumulator
  const acc = makeWheelNotches();
  // When 2.5 lines arrive (100 pixels' worth, the board's own line scaling)
  // Then exactly one notch fires
  assert.equal(acc(2.5, 1), -1);
});

test('a zero deltaY is no motion and fires nothing', () => {
  // Given a fresh accumulator
  const acc = makeWheelNotches();
  // When a horizontal-only wheel event arrives (deltaY 0)
  // Then no notch fires
  assert.equal(acc(0), 0);
});

test('a non-finite deltaY is no motion', () => {
  // Given a fresh accumulator
  const acc = makeWheelNotches();
  // When a wheel event arrives with deltaY NaN
  // Then no notch fires
  assert.equal(acc(NaN), 0);
});

test('the level never rises above 1, however many notches turn up', () => {
  // Given a level of 0.95
  // When five notches turn up
  // Then the level is 1
  assert.equal(notchVolume(0.95, 5), 1);
});

test('the level never falls below 0, however many notches turn down', () => {
  // Given a level of 0.05
  // When five notches turn down
  // Then the level is 0
  assert.equal(notchVolume(0.05, -5), 0);
});

test('the level stays on the notch grid: half less three notches is 0.2, not 0.1999…', () => {
  // Given a level of 0.5
  // When three notches turn down
  // Then the level is exactly 0.2
  assert.equal(notchVolume(0.5, -3), 0.2);
});

test('a level off the grid snaps onto it with the first notch', () => {
  // Given a level of 0.73, set by the slider
  // When one notch turns down
  // Then the level is 0.6 — 0.73 reads as 0.7, one notch down
  assert.equal(notchVolume(0.73, -1), 0.6);
});

test('notching from an absent level starts from full', () => {
  // Given a level that was never set
  // When one notch turns down
  // Then the level is 0.9
  assert.equal(notchVolume(undefined, -1), 0.9);
});

test('stepVolume joins the accumulator and the grid for a one-off read', () => {
  // Given a level of 1 and a one-off accumulator
  // When one 100-pixel notch turns down through stepVolume
  // Then the level is 0.9
  assert.equal(stepVolume(1, 100), 0.9);
});

// ---------- iconState ----------

test('the icon is muted when the flag is set, at any level', () => {
  // Given a muted clip
  // When its icon state is read
  // Then it is muted
  assert.equal(iconState(true), 'muted');
});

test('the icon is on when the flag is clear', () => {
  // Given an unmuted clip
  // When its icon state is read
  // Then it is on
  assert.equal(iconState(false), 'on');
});

test('the icon is on for an absent flag', () => {
  // Given a clip saved before mute existed
  // When its icon state is read
  // Then it is on
  assert.equal(iconState(undefined), 'on');
});

test('the icon is on for a flag that is not a literal true', () => {
  // Given a clip whose saved flag is the string "true"
  // When its icon state is read
  // Then it is on — only a literal true mutes
  assert.equal(iconState('true'), 'on');
});

// ---------- handleMuteKey ----------

test('M toggles mute and is taken', () => {
  // Given an interacted player and a count of its mute toggles
  let toggles = 0;
  // When the m key arrives with no modifier
  const took = handleMuteKey(KEY('m'), { toggleMute: () => { toggles += 1; } });
  // Then the key is taken and mute was toggled exactly once
  assert.equal(took, true);
  assert.equal(toggles, 1);
});

test('M prevents the browser default', () => {
  // Given an m key event
  const e = KEY('m');
  // When it is handled
  handleMuteKey(e, { toggleMute() {} });
  // Then preventDefault was called once
  assert.equal(e.prevented, 1);
});

test('Shift+M is left for whoever else wants it', () => {
  // Given a mute toggle count
  let toggles = 0;
  // When Shift+M arrives
  const took = handleMuteKey(KEY('m', { shiftKey: true }), { toggleMute: () => { toggles += 1; } });
  // Then the key is not taken and mute was not toggled
  assert.equal(took, false);
  assert.equal(toggles, 0);
});

test('Ctrl+M is left alone', () => {
  // Given an m key event with Ctrl held
  const e = KEY('m', { ctrlKey: true });
  // When it is handled
  const took = handleMuteKey(e, { toggleMute() {} });
  // Then the key is not taken and nothing was prevented
  assert.equal(took, false);
  assert.equal(e.prevented, 0);
});

test('Alt+M is left alone', () => {
  // Given an m key event with Alt held
  const e = KEY('m', { altKey: true });
  // When it is handled
  const took = handleMuteKey(e, { toggleMute() {} });
  // Then the key is not taken
  assert.equal(took, false);
});

test('a key that is not m is left alone', () => {
  // Given a count of mute toggles
  let toggles = 0;
  // When the Home key arrives
  const took = handleMuteKey(KEY('Home'), { toggleMute: () => { toggles += 1; } });
  // Then the key is not taken and mute was not toggled
  assert.equal(took, false);
  assert.equal(toggles, 0);
});

// ---------- makeVolumeBurst ----------

test('the burst window is three hundred milliseconds', () => {
  // Given nothing
  // When the burst length is read
  // Then it is 300 ms
  assert.equal(BURST_MS, 300);
});

test('a feed commits nothing at once — the write waits for quiet', () => {
  // Given a coalescer
  const h = harness();
  // When one event is fed
  h.burst.feed();
  // Then nothing has been committed yet
  assert.deepEqual(h.commits, []);
});

test('the burst window starts at the fed event', () => {
  // Given a coalescer
  const h = harness();
  // When one event is fed
  h.burst.feed();
  // Then a timer is armed for the burst length
  assert.equal(h.armed, true);
  assert.equal(h.ms, BURST_MS);
});

test('three events in one burst commit once, when the window closes', () => {
  // Given a coalescer fed three times in quick succession
  const h = harness();
  // When the quiet window closes
  h.burst.feed(); h.burst.feed(); h.burst.feed();
  h.fire();
  // Then exactly one commit happened
  assert.deepEqual(h.commits, ['commit']);
});

test('a feed restarts the quiet window instead of stacking a second write', () => {
  // Given a coalescer with one event fed
  const h = harness();
  h.burst.feed();
  // When a second event arrives before the window closes
  h.burst.feed();
  // Then the first timer was cleared and one is armed
  assert.equal(h.cleared, 1);
  assert.equal(h.armed, true);
});

test('a feed after a commit starts a new burst', () => {
  // Given a coalescer whose first burst has committed
  const h = harness();
  h.burst.feed(); h.fire();
  // When another event is fed and its window closes
  h.burst.feed(); h.fire();
  // Then two commits happened in all — one per burst
  assert.deepEqual(h.commits, ['commit', 'commit']);
});

test('flush commits an owed write at once', () => {
  // Given a coalescer with an event fed and the window still open
  const h = harness();
  h.burst.feed();
  // When it is flushed
  h.burst.flush();
  // Then the write is committed now, and the timer is cleared
  assert.deepEqual(h.commits, ['commit']);
  assert.equal(h.armed, false);
});

test('flush with nothing owed is a no-op', () => {
  // Given a coalescer that was never fed
  const h = harness();
  // When it is flushed
  h.burst.flush();
  // Then nothing is committed
  assert.deepEqual(h.commits, []);
});

test('cancel drops an owed write so a gone view never writes', () => {
  // Given a coalescer with an event fed
  const h = harness();
  h.burst.feed();
  // When it is cancelled
  h.burst.cancel();
  // Then nothing is committed, and nothing is owed
  assert.deepEqual(h.commits, []);
  assert.equal(h.burst.pending, false);
});

test('pending is true while a write is owed and false once committed', () => {
  // Given a coalescer
  const h = harness();
  // When an event is fed and then the window closes
  h.burst.feed();
  const owed = h.burst.pending;
  h.fire();
  // Then it was owed before and is not after
  assert.equal(owed, true);
  assert.equal(h.burst.pending, false);
});
