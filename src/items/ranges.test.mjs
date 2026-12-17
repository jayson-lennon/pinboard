// Unit tests for the players' shared range model: normalisation, the Back/Forward jump targets,
// the next end mark the stop watch arms for, and the pure mutations the keys and handles make.
// Every test is one behaviour; nothing here shares state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRanges, serializeRanges, prevStart, nextStart, nextEnd, rangeAt, newestOpen,
  openRange, closeNewest, removeAt, setRange, ON_WINDOW,
} from './ranges.js';

// A board with three ranges, in stored order — deliberately NOT in time order, because nothing
// may depend on the array being sorted.
const THREE = [{ start: 4, end: 6 }, { start: 1, end: 2 }, { start: 8, end: null }];

// ---------- normalize / serialize ----------

test('normalize keeps ranges in their stored order, not sorted by time', () => {
  // Given a record whose ranges are out of time order
  const raw = THREE;
  // When normalised
  const out = normalizeRanges(raw);
  // Then the order is the record's
  assert.deepEqual(out.map((r) => r.start), [4, 1, 8]);
});

test('normalize keeps an open range as end null', () => {
  // Given a record with a range that has no end
  const raw = [{ start: 3 }];
  // When normalised
  const out = normalizeRanges(raw);
  // Then it loads open
  assert.deepEqual(out, [{ start: 3, end: null }]);
});

test('normalize nulls an end that is not after its start', () => {
  // Given a record whose end equals its start, and one whose end is before it
  const raw = [{ start: 3, end: 3 }, { start: 5, end: 4 }];
  // When normalised
  const out = normalizeRanges(raw);
  // Then both load open
  assert.deepEqual(out, [{ start: 3, end: null }, { start: 5, end: null }]);
});

test('normalize drops a negative or non-numeric start, and non-object entries', () => {
  // Given a record with junk among its ranges
  const raw = [{ start: -1 }, { start: 'x' }, 'nope', null, { start: 2 }];
  // When normalised
  const out = normalizeRanges(raw);
  // Then only the readable range survives
  assert.deepEqual(out, [{ start: 2, end: null }]);
});

test('normalize reads a non-array as no ranges', () => {
  // Given a record whose ranges field is junk of several kinds
  const junk = [undefined, null, 3, 'ranges', {}];
  // When each is normalised
  const outs = junk.map(normalizeRanges);
  // Then each loads as none, and nothing threw
  assert.deepEqual(outs, [[], [], [], [], []]);
});

test('normalize reads an empty string end as open', () => {
  // Given a record with an empty-string end — the shape a cleared input writes
  const raw = [{ start: 1, end: '' }];
  // When normalised
  const out = normalizeRanges(raw);
  // Then it loads open
  assert.deepEqual(out, [{ start: 1, end: null }]);
});

test('serialize writes ranges only when there is at least one', () => {
  // Given an item with ranges, and one with none
  const some = [{ start: 1, end: 2 }];
  // When each is serialised
  const a = serializeRanges(some), b = serializeRanges([]), c = serializeRanges(undefined);
  // Then the first carries them and the others carry nothing — byte-identical round-trip
  assert.deepEqual(a, { ranges: [{ start: 1, end: 2 }] });
  assert.deepEqual(b, {});
  assert.deepEqual(c, {});
});

test("serialize emits fresh range objects, never the model's", () => {
  // Given a model range object
  const r = { start: 1, end: 2 };
  // When serialised
  const out = serializeRanges([r]).ranges[0];
  // Then the written range is a copy: a later edit to the model's cannot reach the save
  assert.equal(out === r, false);
  assert.deepEqual(out, r);
});

test("the on-window is twenty milliseconds — the end-stop's own window", () => {
  // Given the window constant
  // When read
  const w = ON_WINDOW;
  // Then it is 0.02 seconds
  assert.equal(w, 0.02);
});

// ---------- prevStart: the Back button's destination ----------

test('Back lands on the nearest start strictly before the playhead', () => {
  // Given ranges starting at 1, 4 and 8, the playhead at 6
  // When Back is asked
  const t = prevStart(THREE, 6);
  // Then it names 4, not 1 or 8
  assert.equal(t, 4);
});

test('Back from before every start goes to 0, the start of the item', () => {
  // Given ranges starting at 1, 4 and 8, the playhead at 0.5
  // When Back is asked
  const t = prevStart(THREE, 0.5);
  // Then it names 0
  assert.equal(t, 0);
});

test('Back from ON a start goes to the previous start, never the same one', () => {
  // Given ranges starting at 1, 4 and 8, the playhead within the window of 4
  // When Back is asked
  const t = prevStart(THREE, 4 + ON_WINDOW / 2);
  // Then it names 1: a playhead on a start is "after" it for Back's purposes
  assert.equal(t, 1);
});

test('Back from the first start goes to 0', () => {
  // Given ranges starting at 1, 4 and 8, the playhead on 1
  // When Back is asked
  const t = prevStart(THREE, 1);
  // Then it names 0 — Back from the first start never bounces in place
  assert.equal(t, 0);
});

test('Back from just past the window still counts a start as before it', () => {
  // Given a start at 4 and the playhead a hair past the window
  // When Back is asked
  const t = prevStart([{ start: 4, end: null }], 4 + ON_WINDOW * 2);
  // Then it names 4: outside the window the start is strictly before the playhead
  assert.equal(t, 4);
});

test('Back with no ranges goes to 0', () => {
  // Given an item with no ranges, as an empty array and as an absent field
  // When Back is asked of each
  const a = prevStart([], 5), b = prevStart(undefined, 5);
  // Then each names 0
  assert.deepEqual([a, b], [0, 0]);
});

// ---------- nextStart: the Forward button's destination ----------

test('Forward lands on the nearest start strictly after the playhead', () => {
  // Given ranges starting at 1, 4 and 8, the playhead at 2
  // When Forward is asked
  const t = nextStart(THREE, 2);
  // Then it names 4
  assert.equal(t, 4);
});

test('Forward from ON a start goes to the next start, never the same one', () => {
  // Given ranges starting at 1, 4 and 8, the playhead within the window of 4
  // When Forward is asked
  const t = nextStart(THREE, 4 - ON_WINDOW / 2);
  // Then it names 8: a playhead on a start is "before" it for Forward's purposes
  assert.equal(t, 8);
});

test("Forward from past the last start is null — the caller seeks to the file's end", () => {
  // Given ranges starting at 1, 4 and 8, the playhead at 9
  // When Forward is asked
  const t = nextStart(THREE, 9);
  // Then no start lies ahead
  assert.equal(t, null);
});

test('Forward from ON the last start is null', () => {
  // Given ranges starting at 1, 4 and 8, the playhead on 8
  // When Forward is asked
  const t = nextStart(THREE, 8);
  // Then no start lies ahead — on the last start, Forward runs to the end
  assert.equal(t, null);
});

test('Forward with no ranges is null', () => {
  // Given an item with no ranges, as an empty array and as an absent field
  // When Forward is asked of each
  const a = nextStart([], 5), b = nextStart(undefined, 5);
  // Then each is null
  assert.deepEqual([a, b], [null, null]);
});

test('Forward and Back bracket the same playhead', () => {
  // Given ranges starting at 1, 4 and 8, the playhead at 6
  // When both are asked
  const back = prevStart(THREE, 6), fwd = nextStart(THREE, 6);
  // Then Back names 4 and Forward names 8 — the pair brackets the playhead
  assert.deepEqual([back, fwd], [4, 8]);
});

// ---------- nextEnd: the mark the stop watch arms for ----------

test('the next end is the first end mark at or after the play position', () => {
  // Given ranges ending at 2 and 6 (and one open), a play from 0
  // When asked
  const e = nextEnd(THREE, 0);
  // Then it names 2 — the FIRST end the playhead would reach
  assert.equal(e, 2);
});

test('the next end skips a mark the play begins on or past', () => {
  // Given ranges ending at 2 and 6, a play from 2
  // When asked
  const e = nextEnd(THREE, 2);
  // Then it names 6: a play from the 2 mark plays on to the next one
  assert.equal(e, 6);
});

test('the next end skips a mark the play begins within the window of', () => {
  // Given ranges ending at 2 and 6, a play from 20ms before 2 — where a stop leaves the playhead
  // When asked
  const e = nextEnd(THREE, 2 - ON_WINDOW / 2);
  // Then it names 6: a play from where a stop landed plays on, as with a single range
  assert.equal(e, 6);
});

test('the next end after the last mark is null — the clip plays out', () => {
  // Given ranges ending at 2 and 6, a play from 7
  // When asked
  const e = nextEnd(THREE, 7);
  // Then no end lies ahead
  assert.equal(e, null);
});

test('the next end with only open ranges is null', () => {
  // Given two open ranges and a play from 0
  // When asked
  const e = nextEnd([{ start: 1, end: null }, { start: 3, end: null }], 0);
  // Then nothing stops it
  assert.equal(e, null);
});

test('the next end of overlapping ranges is the earlier end', () => {
  // Given ranges 1..5 and 3..4, a play from 0
  // When asked
  const e = nextEnd([{ start: 1, end: 5 }, { start: 3, end: 4 }], 0);
  // Then it names 4: the playhead reaches that end first
  assert.equal(e, 4);
});

test('the next end with no ranges is null', () => {
  // Given no ranges, as an empty array and as an absent field
  // When asked of each
  const a = nextEnd([], 0), b = nextEnd(undefined, 0);
  // Then each is null
  assert.deepEqual([a, b], [null, null]);
});

// ---------- rangeAt: the range Shift+End removes ----------

test('the range at a playhead inside one closed range is that range', () => {
  // Given ranges 4..6, 1..2 and 8..open, the playhead at 1.5
  // When asked
  const i = rangeAt(THREE, 1.5);
  // Then it is index 1
  assert.equal(i, 1);
});

test('the range at a playhead inside overlapping ranges is the first that holds it', () => {
  // Given ranges 1..5 and 3..8, the playhead at 4 — inside both
  // When asked
  const i = rangeAt([{ start: 1, end: 5 }, { start: 3, end: 8 }], 4);
  // Then it is the first in stored order
  assert.equal(i, 0);
});

test('the range at a playhead inside an open range is that range', () => {
  // Given ranges 4..6 and 8..open, the playhead at 20
  // When asked
  const i = rangeAt(THREE, 20);
  // Then it is the open one
  assert.equal(i, 2);
});

test('the range at a playhead between ranges is the one whose start is nearest', () => {
  // Given ranges starting at 1, 4 and 8, the playhead at 6.5 — past the 4 range's end, before 8
  // When asked
  const i = rangeAt(THREE, 6.5);
  // Then it is the one starting at 8: 1.5 away, nearer than 4 at 2.5
  assert.equal(i, 2);
});

test('the range at with no ranges is -1', () => {
  // Given no ranges, as an empty array and as an absent field
  // When asked of each
  const a = rangeAt([], 1), b = rangeAt(undefined, 1);
  // Then each is -1
  assert.deepEqual([a, b], [-1, -1]);
});

// ---------- newestOpen: the range End closes ----------

test('the newest open range is the last open one in stored order', () => {
  // Given ranges 4..6, 1..2 and 8..open
  // When asked
  const i = newestOpen(THREE);
  // Then it is the open one
  assert.equal(i, 2);
});

test('the newest open range with two open ones is the later-stored one', () => {
  // Given two open ranges, stored in this order
  const rs = [{ start: 5, end: null }, { start: 1, end: null }];
  // When asked
  const i = newestOpen(rs);
  // Then it is the second, however early its start is
  assert.equal(i, 1);
});

test('the newest open range with every range closed is -1', () => {
  // Given only closed ranges, none at all, and an absent field
  // When asked of each
  const a = newestOpen([{ start: 1, end: 2 }]), b = newestOpen([]), c = newestOpen(undefined);
  // Then each is -1
  assert.deepEqual([a, b, c], [-1, -1, -1]);
});

// ---------- writing ----------

test('opening a range appends an open one at the playhead', () => {
  // Given one closed range
  const rs = [{ start: 1, end: 2 }];
  // When a range is opened at 7
  const out = openRange(rs, 7);
  // Then it is the second, open, at 7
  assert.deepEqual(out, [{ start: 1, end: 2 }, { start: 7, end: null }]);
});

test('opening a range on an item with none makes a one-element array', () => {
  // Given no ranges field at all
  // When a range is opened at 0
  const out = openRange(undefined, 0);
  // Then there is one, open, at 0
  assert.deepEqual(out, [{ start: 0, end: null }]);
});

test("opening a range never touches the ranges already there", () => {
  // Given a model array
  const before = [{ start: 1, end: 2 }];
  // When a range is opened
  openRange(before, 3);
  // Then the original array is untouched — the model's write is the funnel's, not this one's
  assert.deepEqual(before, [{ start: 1, end: 2 }]);
});

test("closing sets the newest open range's end at the playhead", () => {
  // Given ranges 4..6, 1..2 and 8..open, the playhead at 9.5
  // When closed
  const out = closeNewest(THREE, 9.5);
  // Then the open one is closed at 9.5 and the others are the same objects
  assert.deepEqual(out[2], { start: 8, end: 9.5 });
  assert.equal(out[0], THREE[0]);
  assert.equal(out[1], THREE[1]);
});

test('closing with no open range returns the same array — nothing to close', () => {
  // Given only closed ranges
  const rs = [{ start: 1, end: 2 }];
  // When End is asked at 3
  const out = closeNewest(rs, 3);
  // Then the array is the very same one: the caller sees no change and records no history
  assert.equal(out, rs);
});

test('closing at a playhead not after the open start leaves it open', () => {
  // Given an open range at 8
  const rs = [{ start: 8, end: null }];
  // When closed at 7
  const out = closeNewest(rs, 7);
  // Then it is still open — an end before the start is no end
  assert.deepEqual(out, [{ start: 8, end: null }]);
});

test('removing at a playhead drops that range and no other', () => {
  // Given ranges 4..6, 1..2 and 8..open, the playhead at 1.5
  // When removed
  const out = removeAt(THREE, 1.5);
  // Then the first remains first and the open one shifts down: the array is two long
  assert.deepEqual(out, [{ start: 4, end: 6 }, { start: 8, end: null }]);
});

test('removing with no ranges returns the same array', () => {
  // Given an empty ranges array
  const rs = [];
  // When removed at 1
  const out = removeAt(rs, 1);
  // Then the same array comes back
  assert.equal(out, rs);
});

test('setting a range by index rewrites only that one', () => {
  // Given ranges 4..6, 1..2 and 8..open
  // When the first is set to 3..5
  const out = setRange(THREE, 0, 3, 5);
  // Then the first is 3..5 and the others are the same objects
  assert.deepEqual(out[0], { start: 3, end: 5 });
  assert.equal(out[1], THREE[1]);
  assert.equal(out[2], THREE[2]);
});

test('setting a range with an end not after its start nulls the end', () => {
  // Given one range
  const rs = [{ start: 1, end: 2 }];
  // When its start is dragged past its end
  const out = setRange(rs, 0, 3, 2);
  // Then it loads open: a zero-length range is no range
  assert.deepEqual(out, [{ start: 3, end: null }]);
});

test('setting a range at an index that does not exist returns the same array', () => {
  // Given one range
  const rs = [{ start: 1, end: 2 }];
  // When index 3 is set
  const out = setRange(rs, 3, 0, 1);
  // Then the same array comes back
  assert.equal(out, rs);
});

test('setting a range clamps a negative start to 0', () => {
  // Given a handle dragged to the far left, past the strip's edge
  const rs = [{ start: 1, end: 2 }];
  // When the start is set to -0.5
  const out = setRange(rs, 0, -0.5, 2);
  // Then the start is 0
  assert.deepEqual(out, [{ start: 0, end: 2 }]);
});
