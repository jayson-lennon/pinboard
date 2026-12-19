// Unit tests for the players' shared end-stop predicate: the end mark is a crossing, never a
// cage, so a play from at or past the mark is never stopped while a play from before it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reachedEnd, STOP_WINDOW, rememberPlayhead, recallPlayhead, openPosition, usablePosition } from './playrange.js';

const END = 4;

test('a playhead that runs from before the mark to the mark is a crossing', () => {
  // Given a play that began at 3.9, the playhead now at the mark
  // When the watch is asked
  const crossed = reachedEnd(3.9, 4, END);
  // Then it stopped: the playhead reached the mark
  assert.equal(crossed, true);
});

test('a playhead that runs from before the mark to inside the stop window is a crossing', () => {
  // Given a play that began at 3.9, the playhead now 20ms short of the mark
  // When the watch is asked
  const crossed = reachedEnd(3.9, 3.985, END);
  // Then it stopped: the window is where the stop lands
  assert.equal(crossed, true);
});

test('a play that begins inside the stop window — where the stop left it — is not a crossing', () => {
  // Given a stop that left the playhead at 3.985, a new play from there, the clock not moved
  // When the watch is asked
  const crossed = reachedEnd(3.985, 3.985, END);
  // Then it did not stop: a play from the mark plays on
  assert.equal(crossed, false);
});

test('a play that begins at the mark and runs past it is not a crossing', () => {
  // Given a play that began exactly at the mark, the playhead now past it
  // When the watch is asked
  const crossed = reachedEnd(4, 4.4, END);
  // Then it did not stop
  assert.equal(crossed, false);
});

test('a play that begins past the mark, near the file end, is not a crossing', () => {
  // Given a play that began at 4.2, the playhead now at 5.9
  // When the watch is asked
  const crossed = reachedEnd(4.2, 5.9, END);
  // Then it did not stop
  assert.equal(crossed, false);
});

test('a play from before the range, running through it, stops at the mark', () => {
  // Given a play that began at 0, the playhead now just past the mark
  // When the watch is asked
  const crossed = reachedEnd(0, 4.01, END);
  // Then it stopped: the end mark stops every playhead that reaches it from the left
  assert.equal(crossed, true);
});

test('a scrub backwards over the mark while playing does not read as a crossing', () => {
  // Given a play that began at 5, the playhead scrubbed back to 2
  // When the watch is asked
  const crossed = reachedEnd(5, 2, END);
  // Then it did not stop: the playhead moved away from the mark, not onto it
  assert.equal(crossed, false);
});

test('no end mark never stops anything', () => {
  // Given a play with no end mark
  // When the watch is asked
  const crossed = reachedEnd(0, 4, null);
  // Then it did not stop
  assert.equal(crossed, false);
});

test('the stop window is twenty milliseconds', () => {
  // Given the stop window
  // When it is read
  // Then it is 0.02 seconds
  assert.equal(STOP_WINDOW, 0.02);
});

// ---------- the playhead a player re-opens at ----------

test('with nothing remembered, a player opens at its first range\'s start', () => {
  // Given a fresh page and an item whose first range starts at 2
  rememberPlayhead('p1', null);
  // When asked where it opens
  const t = openPosition('p1', 'pins/a.mp4', [{ start: 2, end: 4 }, { start: 6, end: null }]);
  // Then it opens at 2, not at a later range's start
  assert.equal(t, 2);
});

test('with nothing remembered, an item with no ranges opens at 0', () => {
  // Given a fresh page and an item with no ranges
  rememberPlayhead('p2', null);
  // When asked where it opens
  const t = openPosition('p2', 'pins/a.mp4', []);
  // Then it opens at 0
  assert.equal(t, 0);
});

test('an item whose ranges field is junk opens at 0, never NaN', () => {
  // Given a fresh page and an item whose ranges are not an array
  rememberPlayhead('p2j', null);
  // When asked where it opens
  // Then it opens at 0 for undefined, null, and an object alike
  assert.equal(openPosition('p2j', 'pins/a.mp4', undefined), 0);
  assert.equal(openPosition('p2j', 'pins/a.mp4', null), 0);
  assert.equal(openPosition('p2j', 'pins/a.mp4', {}), 0);
});

test('a remembered position is restored for the same item and file', () => {
  // Given the playhead was at 3.5 when the view went away
  rememberPlayhead('p3', 'pins/a.mp4', 3.5);
  // When asked where it re-opens
  const t = openPosition('p3', 'pins/a.mp4', [{ start: 2, end: null }]);
  // Then it re-opens at 3.5, not at the start mark
  assert.equal(t, 3.5);
});

test('a remembered position is NOT restored when the file under the item changed', () => {
  // Given the playhead was at 3.5 in one file
  rememberPlayhead('p4', 'pins/a.mp4', 3.5);
  // When asked where it re-opens for a different file under the same item
  const t = openPosition('p4', 'pins/b.mp4', [{ start: 2, end: null }]);
  // Then it opens at the start mark: the position belongs to the old media
  assert.equal(t, 2);
});

test('a remembered position is per item: another item never inherits it', () => {
  // Given the playhead was remembered for one item
  rememberPlayhead('p5', 'pins/a.mp4', 3.5);
  // When asked where ANOTHER item with the same file opens
  const t = openPosition('p5x', 'pins/a.mp4', [{ start: 2, end: null }]);
  // Then it opens at its own start mark
  assert.equal(t, 2);
});

test('forgetting a playhead makes the next open fall back to the start mark', () => {
  // Given a remembered position
  rememberPlayhead('p6', 'pins/a.mp4', 3.5);
  // When it is forgotten
  rememberPlayhead('p6', null);
  // Then the next open is at the start mark
  assert.equal(openPosition('p6', 'pins/a.mp4', [{ start: 2, end: null }]), 2);
});

test('a position remembered at exactly zero is restored, not read as absent', () => {
  // Given the playhead was parked at 0 — a position, not "nothing"
  rememberPlayhead('p7', 'pins/a.mp4', 0);
  // When asked where it re-opens
  const t = openPosition('p7', 'pins/a.mp4', [{ start: 2, end: null }]);
  // Then it re-opens at 0
  assert.equal(t, 0);
});

// ---------- a reading worth remembering ----------

test('a reading from an element with no duration is refused and leaves the entry alone', () => {
  // Given a remembered position of 3.5
  rememberPlayhead('u1', 'pins/a.mp4', 3.5);
  // When a fresh element that has not loaded its media reports position 0 with no duration
  rememberPlayhead('u1', 'pins/a.mp4', 0, NaN);
  // Then the remembered position is still 3.5
  assert.equal(recallPlayhead('u1', 'pins/a.mp4'), 3.5);
});

test('a reading that is not a finite non-negative number is refused', () => {
  // Given nothing remembered
  rememberPlayhead('u2', null);
  // When NaN, a negative and an undefined position are each offered with a real duration
  rememberPlayhead('u2', 'pins/a.mp4', NaN, 6);
  rememberPlayhead('u2', 'pins/a.mp4', -1, 6);
  rememberPlayhead('u2', 'pins/a.mp4', undefined, 6);
  // Then nothing is remembered
  assert.equal(recallPlayhead('u2', 'pins/a.mp4'), null);
});

test('a reading of exactly zero from an element with a duration IS remembered', () => {
  // Given nothing remembered
  rememberPlayhead('u3', null);
  // When a loaded element parked at the very start reports 0
  rememberPlayhead('u3', 'pins/a.mp4', 0, 6);
  // Then 0 is the remembered position — a parked clip at the top is a position, not an absence
  assert.equal(recallPlayhead('u3', 'pins/a.mp4'), 0);
});

test('usablePosition is the one rule: a finite non-negative position from a known duration', () => {
  // Given the pairs of a position and a duration
  // When each is asked
  // Then only a loaded element with a real position answers true
  assert.equal(usablePosition(1, 6), true);
  assert.equal(usablePosition(0, 6), true);
  assert.equal(usablePosition(1, NaN), false);
  assert.equal(usablePosition(1, 0), false);
  assert.equal(usablePosition(NaN, 6), false);
  assert.equal(usablePosition(-0.5, 6), false);
});
