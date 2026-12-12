// The shell's tab rules: where a new tab lands, how a drop is resolved, and how the current
// tab survives a reorder. Pure — builds real boards from core and asserts on the model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyBoard, makeTab } from '../core/state.js';
import { insertIndex, nextTabName, insertTab, dropIndex, moveTab, uniqueTabName, timerColor, formatElapsed, formatLimit, timerText, parseLimit, isEmptyTab, pageDownAction } from './tab-rules.js';

// A board whose tabs are named A, B, C in order, with `current` selected.
const board = (current = 0) => {
  const b = emptyBoard();
  b.tabs = [makeTab('A'), makeTab('B'), makeTab('C')];
  b.currentTab = current;
  return b;
};
const names = (b) => b.tabs.map((t) => t.name);

// ---------- insert ----------

test('a new tab is inserted right after the current one, not at the end', () => {
  // Given a board on the first tab
  const b = board(0);
  // When a tab is inserted
  insertTab(b);
  // Then it lands at index 1 and the board has four tabs
  assert.equal(names(b).join(','), 'A,Tab 4,B,C');
  assert.equal(b.tabs.length, 4);
});

test('a new tab is inserted after the current one even when the current tab is in the middle', () => {
  // Given a board on the second tab
  const b = board(1);
  // When a tab is inserted
  insertTab(b);
  // Then it lands at index 2
  assert.equal(names(b).join(','), 'A,B,Tab 4,C');
});

test('the insert index is currentTab + 1 and the name is Tab <count + 1>', () => {
  // Given a three-tab board on the last tab
  const b = board(2);
  // When the index and name are computed
  // Then they are 3 and "Tab 4"
  assert.equal(insertIndex(b), 3);
  assert.equal(nextTabName(b), 'Tab 4');
});

// ---------- PageDown's decision ----------
// The key's three outcomes as a pure rule over the board: enter, insert-and-enter, or nothing.
// The DOM and key wiring are proved in e2e/shell.spec.mjs; here is the whole decision.

const NOTE = { id: 'n1', type: 'label', src: '', x: 10, y: 10, w: 320, h: 48, rotation: 0, text: 'beat', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false };
const STROKE = { id: 's1', tool: 'freehand', color: '#ff3b30', width: 4, points: [0, 0, 40, 40] };

test('PageDown enters the next tab even when that tab is empty', () => {
  // Given two tabs, the first holding a label and the second empty, the first current
  const b = emptyBoard();
  b.tabs = [{ ...makeTab('A'), items: [NOTE] }, makeTab('B')];
  // When the PageDown decision is read
  const action = pageDownAction(b);
  // Then it is "next": an existing tab is entered, empty or not
  assert.equal(action, 'next');
});

test('PageDown enters a next tab that holds content', () => {
  // Given two tabs both holding a label, the first current
  const b = emptyBoard();
  b.tabs = [{ ...makeTab('A'), items: [NOTE] }, { ...makeTab('B'), items: [NOTE] }];
  // When the PageDown decision is read
  // Then it is "next"
  assert.equal(pageDownAction(b), 'next');
});

test('PageDown inserts a tab after a last tab that holds an item', () => {
  // Given a two-tab board on the last tab, which holds a label
  const b = emptyBoard();
  b.tabs = [makeTab('A'), { ...makeTab('B'), items: [NOTE] }];
  b.currentTab = 1;
  // When the PageDown decision is read
  // Then it is "insert"
  assert.equal(pageDownAction(b), 'insert');
});

test('PageDown inserts a tab after a last tab that holds only a stroke', () => {
  // Given a one-tab board whose tab holds one stroke and nothing else
  const b = emptyBoard();
  b.tabs = [{ ...makeTab('A'), strokes: [STROKE] }];
  // When the PageDown decision is read
  // Then it is "insert": a tab with a stroke is not empty
  assert.equal(pageDownAction(b), 'insert');
});

test('PageDown does nothing on a last tab that is empty', () => {
  // Given a one-tab board whose only tab is empty
  const b = emptyBoard();
  // When the PageDown decision is read
  // Then it is "none": the rail never grows two empty tabs in a row
  assert.equal(pageDownAction(b), 'none');
});

test('PageDown never inserts beside an existing tab', () => {
  // Given a three-tab board on the middle tab, all holding a label
  const b = emptyBoard();
  b.tabs = [{ ...makeTab('A'), items: [NOTE] }, { ...makeTab('B'), items: [NOTE] }, { ...makeTab('C'), items: [NOTE] }];
  b.currentTab = 1;
  // When the PageDown decision is read
  // Then it is "next" — an insert only ever happens at the end of the rail
  assert.equal(pageDownAction(b), 'next');
});

test('a tab is empty exactly when it holds no items and no strokes', () => {
  // Given four tabs: bare, an item, a stroke, and both
  const bare = makeTab('bare');
  const item = { ...makeTab('item'), items: [NOTE] };
  const stroke = { ...makeTab('stroke'), strokes: [STROKE] };
  const both = { ...makeTab('both'), items: [NOTE], strokes: [STROKE] };
  // When each is tested
  // Then only the bare one is empty
  assert.deepEqual([bare, item, stroke, both].map(isEmptyTab), [true, false, false, false]);
});

// ---------- drop ----------

test('dropping tab C onto the top half of tab A moves it to the front', () => {
  // Given a three-tab board
  // When C (index 2) is dropped before A (index 0)
  // Then it lands at index 0
  assert.equal(dropIndex(2, 0, true), 0);
});

test('dropping tab C onto the bottom half of tab A moves it to index 1', () => {
  // Given a three-tab board
  // When C (index 2) is dropped after A (index 0)
  // Then the removal of C first shifts nothing before it, so it lands at index 1
  assert.equal(dropIndex(2, 0, false), 1);
});

test('dropping tab A before tab C lands at index 1, because removing A shifts C down one', () => {
  // Given a three-tab board
  // When A (index 0) is dropped before C (index 2)
  // Then it lands at index 1, not 2
  assert.equal(dropIndex(0, 2, true), 1);
});

test('dropping a tab onto its own top half is a no-op', () => {
  // Given a three-tab board
  // When B (index 1) is dropped before itself
  // Then the resolved index is its own, so nothing moves
  assert.equal(dropIndex(1, 1, true), 1);
});

// ---------- move ----------

test('moving a tab keeps the current tab current when the current tab is the one moved', () => {
  // Given a board on tab C
  const b = board(2);
  // When C is moved to the front
  moveTab(b, 2, 0);
  // Then C is first and still current
  assert.equal(names(b).join(','), 'C,A,B');
  assert.equal(b.currentTab, 0);
});

test('moving a tab keeps the current tab current when a different tab moves past it', () => {
  // Given a board on tab B
  const b = board(1);
  // When C is moved to the front
  moveTab(b, 2, 0);
  // Then B is now at index 2 and still current
  assert.equal(names(b).join(','), 'C,A,B');
  assert.equal(b.currentTab, 2);
});

// ---------- names ----------

test('a copied tab name is "<name> (copy)" when that is free', () => {
  // Given a board whose tabs are A, B, C
  // When A is copied
  // Then the copy is "A (copy)"
  assert.equal(uniqueTabName(board(), 'A (copy)'), 'A (copy)');
});

test('a copied tab name becomes "A (copy) 2" when "A (copy)" is already taken', () => {
  // Given a board that already has an "A (copy)"
  const b = board();
  b.tabs.push(makeTab('A (copy)'));
  // When A is copied again
  // Then the copy is "A (copy) 2" (the number is appended to the whole base)
  assert.equal(uniqueTabName(b, 'A (copy)'), 'A (copy) 2');
});

test('a copied tab name skips taken numbers: "A (copy)" and "A (copy) 2" taken gives "A (copy) 3"', () => {
  // Given a board that already has "A (copy)" and "A (copy) 2"
  const builder = board();
  builder.tabs.push(makeTab('A (copy)'), makeTab('A (copy) 2'));
  // When A is copied again
  // Then the copy is "A (copy) 3"
  assert.equal(uniqueTabName(builder, 'A (copy)'), 'A (copy) 3');
});

// ---------- tab timer ----------

// The three stages against a 5-minute limit, each as a fraction of it. The cut-points are the
// user's: green under 70%, yellow to the limit, red at and past it.
const MIN = 60_000;
const STAGES = [
  ['zero elapsed is green', 0, 'green'],
  ['just under 70% is green', 3.5 * MIN - 1, 'green'],
  ['exactly 70% is yellow', 3.5 * MIN, 'yellow'],
  ['just under the limit is yellow', 5 * MIN - 1, 'yellow'],
  ['exactly the limit is red', 5 * MIN, 'red'],
  ['one and a half times the limit is still red', 7.5 * MIN, 'red'],
];

for (const [what, ms, stage] of STAGES) {
  test(`timerColor: ${what}`, () => {
    // Given that much elapsed time against a 5-minute limit
    // When the timer colour is asked for
    const got = timerColor(ms, 5);
    // Then it is the stage the cut-points give
    assert.equal(got, stage);
  });
}

test('timerColor uses the default limit when the limit is junk', () => {
  // Given a NaN limit and an elapsed time that is just under 70% of the default 5 minutes
  // When the timer colour is asked for
  const got = timerColor(209_999, NaN);
  // Then it reads as green, so a junk limit divides by 5 minutes and not by NaN
  assert.equal(got, 'green');
  // And at 70% of the default it is yellow, so the cut really is on the default limit
  assert.equal(timerColor(210_000, NaN), 'yellow');
});

test('timerColor treats a non-positive limit as the default', () => {
  // Given a zero limit and an elapsed time that is exactly 70% of the default 5 minutes
  // When the timer colour is asked for
  const got = timerColor(210_000, 0);
  // Then it reads as yellow, the stage for exactly 70% of 5 minutes
  assert.equal(got, 'yellow');
});

test('timerColor keys the stage on the tab\'s own limit, not a shared one', () => {
  // Given one minute elapsed against a 1-minute limit
  // When the timer colour is asked for
  const got = timerColor(60_000, 1);
  // Then it is red, because the whole limit has run
  assert.equal(got, 'red');
});

test('timerColor reads a half-minute limit as thirty seconds', () => {
  // Given twenty seconds elapsed against a half-minute limit — two thirds through, short of
  // the 70% cut
  // When the timer colour is asked for
  const got = timerColor(20_000, 0.5);
  // Then it is green, so a decimal limit is a fraction of a minute and not zero
  assert.equal(got, 'green');
  // And twenty-two seconds, past the 70% cut of thirty, is yellow
  assert.equal(timerColor(22_000, 0.5), 'yellow');
  // And thirty seconds, the whole limit, is red
  assert.equal(timerColor(30_000, 0.5), 'red');
});

const CLOCK = [
  ['zero is 00:00:00', 0, '00:00:00'],
  ['under a second is 00:00:00', 999, '00:00:00'],
  ['one second is 00:00:01', 1000, '00:00:01'],
  ['twelve minutes thirty-four is 00:12:34', 754_000, '00:12:34'],
  ['one hour two minutes ten is 01:02:10', 3_730_000, '01:02:10'],
  ['a hundred hours is not capped', 360_000_000, '100:00:00'],
  ['a negative elapsed is clamped to zero', -5, '00:00:00'],
  ['a NaN elapsed is zero', NaN, '00:00:00'],
];

for (const [what, ms, want] of CLOCK) {
  test(`formatElapsed: ${what}`, () => {
    // Given that many elapsed milliseconds
    // When they are formatted
    const got = formatElapsed(ms);
    // Then the text is the fixed-width HH:MM:SS form
    assert.equal(got, want);
  });
}

const LIMITS = [
  ['a whole number is itself', '5', 5],
  ['a decimal is kept', '7.5', 7.5],
  ['half a minute is kept', '0.5', 0.5],
  ['a bare leading dot is half a minute', '.5', 0.5],
  ['a bare dot with hundredths is kept', '.25', 0.25],
  ['surrounding space is ignored', ' 3 ', 3],
  ['zero is clamped up to a tenth of a minute', '0', 0.1],
  ['ninety is clamped down to sixty', '90', 60],
  ['an empty entry is null', '', null],
  ['letters are null', 'abc', null],
  ['a negative number is null', '-2', null],
  ['a colon form is null', '1:30', null],
  ['a unit suffix is null', '5min', null],
  ['a lone dot is null', '.', null],
  ['a second dot is null', '0.5.5', null],
  ['a trailing dot is the whole number', '5.', 5],
  ['an exponent form is a number', '1e-1', 0.1],
  ['a hex form is a number', '0x10', 16],
  ['Infinity is null', 'Infinity', null],
];

for (const [what, text, want] of LIMITS) {
  test(`parseLimit: ${what}`, () => {
    // Given that text from the limit editor
    // When it is parsed
    const got = parseLimit(text);
    // Then it is the clamped number, or null for junk
    assert.equal(got, want);
  });
}

const LIMIT_CLOCK = [
  ['five minutes is 00:05:00', 5, '00:05:00'],
  ['a minute and a half is 00:01:30', 1.5, '00:01:30'],
  ['half a minute is 00:00:30', 0.5, '00:00:30'],
  ['a junk limit is the default', NaN, '00:05:00'],
];

for (const [what, limit, want] of LIMIT_CLOCK) {
  test(`formatLimit: ${what}`, () => {
    // Given a limit of that many minutes
    // When it is formatted
    const got = formatLimit(limit);
    // Then it is the fixed-width HH:MM:SS form, to the nearest second
    assert.equal(got, want);
  });
}

test('timerText is the elapsed time over the limit', () => {
  // Given twelve minutes thirty-four elapsed against a limit of one minute twenty-three
  // When the timer text is built
  const got = timerText(754_000, 1 + 23 / 60);
  // Then it reads elapsed, a slash, limit
  assert.equal(got, '00:12:34 / 00:01:23');
});

test('timerText shows a half-minute limit as thirty seconds', () => {
  // Given nothing elapsed against a half-minute limit
  // When the timer text is built
  const got = timerText(0, 0.5);
  // Then the limit reads as thirty seconds, which is what typing 0.5 means
  assert.equal(got, '00:00:00 / 00:00:30');
});
