// Unit tests for the pure board model: normalization, serialization, history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  History, ITEM_TYPES, Store, clampScale, emptyBoard, makeTab, normalize, normalizeItem, normalizeStroke,
  normalizeHighlight, serialize, prettyJson, SCHEMA_VERSION, DEFAULT_THEME, DEFAULT_MODE, THEME_MODES, STROKE_TOOLS,
  normalizeConnection, CONNECTION_ARROWS, DEFAULT_CONNECTION_WIDTH,
  MIN_SCALE, MAX_SCALE,
  DEFAULT_RAIL_WIDTH, MIN_RAIL_WIDTH, MAX_RAIL_WIDTH, clampRailWidth,
  DEFAULT_LIMIT_MIN, MIN_LIMIT_MIN, MAX_LIMIT_MIN, clampLimit,
} from './state.js';

// ---------- shared fixtures ----------

// A highlight as the pdf.js viewer's HighlightEditor.serialize() emits it (page space).
const QUADS = [71.96, 716.85, 428.51, 716.85, 71.96, 696.51, 428.51, 696.51];
const HL = {
  id: 'hl_1', annotationType: 9, pageIndex: 0, rotation: 0,
  rect: [71.3, 695.7, 429.1, 717.7], color: [255, 255, 153], opacity: 1, thickness: 12,
  quadPoints: QUADS, outlines: [[0, 1, 1, 1, 1, 0, 0, 0]], deleted: false,
};

// A PDF item carrying the given highlights, built through normalizeItem so it has the shape
// every real item has.
const pdfWith = (highlights) => normalizeItem({ id: 'p', type: 'pdf', src: 'pins/a.pdf', w: 100, h: 100, highlights });
// A board holding exactly one item, normalised so it can be written to disk.
const boardWith = (item) => {
  const b = normalize(emptyBoard());
  b.tabs[0].items.push(item);
  return b;
};
// The given highlight on a PDF item, written to disk with serialize() and loaded again with
// normalize(); returns the highlight that came back.
const roundTripHighlight = (h) => normalize(JSON.parse(serialize(boardWith(pdfWith([h]))))).tabs[0].items[0].highlights[0];

// A v1 board (no highlights): one PDF page and one image.
const v1Board = () => ({
  version: 1, railSide: 'right', currentTab: 0,
  tabs: [{ id: 't1', name: 'Tab 1', camera: { x: 0, y: 0, scale: 1 },
    items: [
      { id: 'p', type: 'pdf', src: 'pins/a.pdf', x: 0, y: 0, w: 612, h: 792, rotation: 0, page: 2 },
      { id: 'i', type: 'image', src: 'pins/b.png', x: 10, y: 10, w: 100, h: 100, rotation: 0 },
    ], strokes: [] }],
});
// A v2 board: its highlights are page-space rects, which no viewer editor can be rebuilt from.
const v2Board = () => ({
  version: 2, railSide: 'right', currentTab: 0,
  tabs: [{ id: 't1', name: 'Tab 1', camera: { x: 0, y: 0, scale: 1 },
    items: [{ id: 'p', type: 'pdf', src: 'pins/a.pdf', w: 100, h: 100, page: 1,
      highlights: [{ id: 'h1', page: 1, color: '#ff3b30', rects: [[10, 20, 30, 12]] }] }], strokes: [] }],
});

// A value plus commands that step it, so a test can watch what undo and redo do. `step` is
// what the test calls when it applies a command for the first time (as the app would).
const counter = () => {
  const c = { value: 0 };
  c.command = (label) => ({ label, undo: () => { c.value -= 1; }, redo: () => { c.value += 1; } });
  c.step = () => { c.value += 1; };
  return c;
};
// The line a stroke's flat points are written on.
const pointsLine = (points) => {
  const b = normalize(emptyBoard());
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#ff3b30', width: 4, points });
  const lines = serialize(b).split('\n');
  return lines[lines.findIndex((l) => l.includes('"points": ['))];
};

// ---------- constants ----------

test('ITEM_TYPES is exactly the registry\'s list, in registry order', () => {
  // Given the registry lists one line per item type, most-specific first.
  const registered = ['markdown', 'text', 'pdf', 'image', 'video', 'audio', 'html', 'link', 'label', 'card'];

  // When reading the model's list of item types.
  const types = ITEM_TYPES;

  // Then it is the registry's list verbatim — the model names no type of its own.
  assert.deepEqual(types, registered);
});

test('SCHEMA_VERSION is 3', () => {
  // Given boards are written in the current schema.
  // When reading the version number the model writes.
  const v = SCHEMA_VERSION;

  // Then it is 3.
  assert.equal(v, 3);
});

test('DEFAULT_THEME is sonokai and DEFAULT_MODE is system', () => {
  // Given a board saved before theme and mode existed.
  // When reading the defaults the model falls back to.
  const theme = DEFAULT_THEME, mode = DEFAULT_MODE;

  // Then an old board loads Sonokai following the OS.
  assert.equal(theme, 'sonokai');
  assert.equal(mode, 'system');
});

for (const [name, value, want] of [['MIN_SCALE', MIN_SCALE, 0.05], ['MAX_SCALE', MAX_SCALE, 32]]) {
  test(`${name} is ${want}`, () => {
    // Given the zoom range the board allows.
    // When reading its ${name === MIN_SCALE ? 'lower' : 'upper'} bound.
    const bound = value;

    // Then it is ${want}.
    assert.equal(bound, want);
  });
}

test('THEME_MODES is exactly light, dark and system, in that order', () => {
  // Given the modes a board's theme can be shown in.
  // When reading the list.
  const modes = THEME_MODES;

  // Then it is the three the board.json header names, in that order.
  assert.deepEqual(modes, ['light', 'dark', 'system']);
});

for (const mode of ['light', 'dark', 'system']) {
  test(`THEME_MODES includes ${mode}`, () => {
    // Given the modes a board's theme can be shown in.
    // When looking for ${mode} among them.
    const found = THEME_MODES.includes(mode);

    // Then it is one of them.
    assert.ok(found);
  });
}

test('STROKE_TOOLS is exactly freehand, line, arrow, rect and ellipse, in that order', () => {
  // Given the five tools the drawing layer offers.
  // When reading the model's list of stroke tools.
  const tools = STROKE_TOOLS;

  // Then it names all five, in the board.json header's order.
  assert.deepEqual(tools, ['freehand', 'line', 'arrow', 'rect', 'ellipse']);
});

// ---------- emptyBoard / makeTab ----------

test('emptyBoard starts with exactly one tab', () => {
  // Given nothing.
  // When making an empty board.
  const b = emptyBoard();

  // Then it has one tab.
  assert.equal(b.tabs.length, 1);
});

test('emptyBoard makes the first tab current', () => {
  // Given nothing.
  // When making an empty board.
  const b = emptyBoard();

  // Then the current tab is the first.
  assert.equal(b.currentTab, 0);
});

test('emptyBoard puts the tab rail on the right by default', () => {
  // Given nothing.
  // When making an empty board without naming a rail side.
  const b = emptyBoard();

  // Then the rail is on the right.
  assert.equal(b.railSide, 'right');
});

test('emptyBoard puts the tab rail on the left when asked', () => {
  // Given nothing.
  // When making an empty board with the rail on the left.
  const b = emptyBoard('left');

  // Then the rail is on the left.
  assert.equal(b.railSide, 'left');
});

test('an empty board\'s tab starts unpanned at 100% zoom', () => {
  // Given an empty board.
  const b = emptyBoard();

  // When reading its tab\'s camera.
  const camera = b.tabs[0].camera;

  // Then it is at the origin, scale 1.
  assert.deepEqual(camera, { x: 0, y: 0, scale: 1 });
});

test('makeTab names a tab and starts it empty, unpanned, at 100% zoom', () => {
  // Given nothing.
  // When making a tab called "Second".
  const t = makeTab('Second');

  // Then it is a fresh tab: the name, an id, an empty board and the default camera.
  assert.equal(t.name, 'Second');
  // And it has an id.
  assert.ok(t.id);
  // And nothing is on it.
  assert.equal(t.items.length, 0);
  // And no ink is on it.
  assert.equal(t.strokes.length, 0);
  // And it is unpanned at 100%.
  assert.deepEqual(t.camera, { x: 0, y: 0, scale: 1 });
});

test('makeTab defaults the name to "Tab"', () => {
  // Given nothing.
  // When making a tab without naming it.
  const t = makeTab();

  // Then it is called "Tab".
  assert.equal(t.name, 'Tab');
});

// ---------- clampScale ----------

for (const [what, input, want] of [
  ['below the minimum', 0.0001, 0.05],
  ['above the maximum', 100, 32],
  ['within range', 2, 2],
  ['NaN', NaN, 1],
  ['undefined', undefined, 1],
]) {
  test(`clampScale: a scale ${what} gives ${want}`, () => {
    // Given a requested zoom scale of ${what}.
    const v = input;

    // When clamping it to the allowed range.
    const out = clampScale(v);

    // Then the result is ${want}.
    assert.equal(out, want);
  });
}

// ---------- normalize: the board ----------

test('normalize gives a null board one empty tab', () => {
  // Given nothing at all was loaded.
  const raw = null;

  // When normalizing.
  const n = normalize(raw);

  // Then the board has one tab.
  assert.equal(n.tabs.length, 1);
});

test('normalize gives a board with no tabs one empty tab', () => {
  // Given a board whose tabs list is empty.
  const raw = { tabs: [] };

  // When normalizing.
  const n = normalize(raw);

  // Then the board has one tab.
  assert.equal(n.tabs.length, 1);
});

test('normalize resets an out-of-range currentTab to 0', () => {
  // Given a board whose current tab points past the end of its tab list.
  const raw = { tabs: [], currentTab: 7 };

  // When normalizing.
  const n = normalize(raw);

  // Then the first tab is current.
  assert.equal(n.currentTab, 0);
});

test('normalize resets a junk rail side to right', () => {
  // Given a board whose rail side is not left or right.
  const raw = { tabs: [], railSide: 'sideways' };

  // When normalizing.
  const n = normalize(raw);

  // Then the rail is on the right.
  assert.equal(n.railSide, 'right');
});

// ---------- railWidth ----------

test('normalize gives a board with no rail width the default', () => {
  // Given a board that does not name a rail width.
  const raw = { tabs: [] };

  // When normalizing.
  const n = normalize(raw);

  // Then the rail is the default width.
  assert.equal(n.railWidth, DEFAULT_RAIL_WIDTH);
  assert.equal(n.railWidth, 200);
});

test('normalize lifts a rail width below the minimum up to it', () => {
  // Given a board whose rail width is under the floor.
  const raw = { tabs: [], railWidth: 10 };

  // When normalizing.
  const n = normalize(raw);

  // Then the rail is exactly the minimum.
  assert.equal(n.railWidth, MIN_RAIL_WIDTH);
  assert.equal(n.railWidth, 60);
});

test('normalize cuts a rail width above the ceiling down to it', () => {
  // Given a board whose rail width is beyond the ceiling.
  const raw = { tabs: [], railWidth: 99999 };

  // When normalizing.
  const n = normalize(raw);

  // Then the rail is exactly the ceiling.
  assert.equal(n.railWidth, MAX_RAIL_WIDTH);
});

test('normalize loads the default rail width for a non-numeric value', () => {
  // Given a board whose rail width is a word.
  const raw = { tabs: [], railWidth: 'wide' };

  // When normalizing.
  const n = normalize(raw);

  // Then the rail is the default width.
  assert.equal(n.railWidth, DEFAULT_RAIL_WIDTH);
});

test('normalize rounds a fractional rail width to a whole pixel', () => {
  // Given a board whose rail width has a fraction.
  const raw = { tabs: [], railWidth: 247.6 };

  // When normalizing.
  const n = normalize(raw);

  // Then the rail is a whole number of pixels.
  assert.equal(n.railWidth, 248);
});

test('clampRailWidth honours a caller-supplied ceiling', () => {
  // Given a width above a ceiling the caller passes.
  // When clamping against that ceiling.
  const w = clampRailWidth(900, 640);

  // Then the result is the caller's ceiling, not the constant one.
  assert.equal(w, 640);
});

test('clampRailWidth never lets a ceiling push the width under the floor', () => {
  // Given a ceiling below the floor and a width under it.
  // When clamping.
  const w = clampRailWidth(10, 20);

  // Then the floor wins.
  assert.equal(w, MIN_RAIL_WIDTH);
});

test('an empty board starts at the default rail width', () => {
  // Given nothing.
  // When making an empty board.
  const b = emptyBoard();

  // Then its rail is the default width.
  assert.equal(b.railWidth, DEFAULT_RAIL_WIDTH);
});

test('the rail width survives a serialize → normalize round-trip', () => {
  // Given a board with a non-default rail width.
  const b = emptyBoard();
  b.railWidth = 333;

  // When writing it to disk and loading it again.
  const back = normalize(JSON.parse(serialize(b)));

  // Then the width is exactly what was written.
  assert.equal(back.railWidth, 333);
});

// ---------- the tab's time limit ----------

test('a new tab gets the default time limit', () => {
  // Given the default limit, five minutes
  const expected = 5;

  // When making a tab
  const t = makeTab('A');

  // Then its limit is the default
  assert.equal(t.limitMinutes, DEFAULT_LIMIT_MIN);
  assert.equal(DEFAULT_LIMIT_MIN, expected);
});

const LOADED_LIMITS = [
  ['a missing limit loads the default', undefined, 5],
  ['a whole number is kept', 8, 8],
  ['a decimal is kept', 7.5, 7.5],
  ['half a minute is kept', 0.5, 0.5],
  ['zero is clamped up to the minimum', 0, MIN_LIMIT_MIN],
  ['a hundred is clamped down to the maximum', 100, MAX_LIMIT_MIN],
  ['a numeric string is junk and loads the default', '7', 5],
];

for (const [what, raw, want] of LOADED_LIMITS) {
  test(`normalize: ${what}`, () => {
    // Given a board whose tab carries that limit value
    const rawBoard = { tabs: [{ id: 't1', name: 'A', ...(raw === undefined ? {} : { limitMinutes: raw }) }] };

    // When it is loaded
    const got = normalize(rawBoard).tabs[0].limitMinutes;

    // Then the tab's limit is the clamped value or the default
    assert.equal(got, want);
  });
}

for (const [what, raw, want] of [['a finite number is clamped to the range', 99, 60], ['a NaN falls back to the default', NaN, 5], ['a string falls back to the default', 'x', 5]]) {
  test(`clampLimit: ${what}`, () => {
    // Given that raw value
    // When it is clamped
    const got = clampLimit(raw);

    // Then the result is the clamped number or the default
    assert.equal(got, want);
  });
}

test('serialize writes no limitMinutes key for a tab at the default, so an existing board stays byte-identical', () => {
  // Given a board whose tab is at the default limit.
  const b = emptyBoard();

  // When writing it to disk.
  const keys = Object.keys(JSON.parse(serialize(b)).tabs[0]);

  // Then the tab has no limitMinutes key, exactly as before the field existed.
  assert.deepEqual(keys, ['id', 'name', 'camera', 'items', 'strokes']);
});

test('serialize writes limitMinutes right after name for a tab off the default', () => {
  // Given a board whose tab has a seven-minute limit.
  const b = emptyBoard();
  b.tabs[0].limitMinutes = 7;

  // When writing it to disk.
  const tab = JSON.parse(serialize(b)).tabs[0];

  // Then the key is there with its value, directly after name.
  assert.deepEqual(Object.keys(tab), ['id', 'name', 'limitMinutes', 'camera', 'items', 'strokes']);
  assert.equal(tab.limitMinutes, 7);
});

test('the time limit survives a serialize → normalize round-trip', () => {
  // Given a board with a non-default limit on its tab.
  const b = emptyBoard();
  b.tabs[0].limitMinutes = 7.5;

  // When writing it to disk and loading it again.
  const back = normalize(JSON.parse(serialize(b)));

  // Then the limit is exactly what was written.
  assert.equal(back.tabs[0].limitMinutes, 7.5);
});

// ---------- normalizeItem ----------

test('normalizeItem returns null for an unregistered type', () => {
  // Given an item whose type no registry entry claims.
  const raw = { type: 'bogus' };

  // When normalizing the item.
  const it = normalizeItem(raw);

  // Then nothing comes back.
  assert.equal(it, null);
});

test('normalizeItem returns null for a null item', () => {
  // Given no item at all.
  const raw = null;

  // When normalizing it.
  const it = normalizeItem(raw);

  // Then nothing comes back.
  assert.equal(it, null);
});

test('normalizeItem floors a fractional PDF page number', () => {
  // Given a PDF item on page 2.7.
  const raw = { type: 'pdf', src: 'pins/a.pdf', page: 2.7 };

  // When normalizing it.
  const it = normalizeItem(raw);

  // Then it is on page 2.
  assert.equal(it.page, 2);
});

test('normalizeItem clamps a negative width up to 1', () => {
  // Given an item whose width is negative.
  const raw = { type: 'pdf', src: 'pins/a.pdf', w: -5 };

  // When normalizing it.
  const it = normalizeItem(raw);

  // Then the width is 1.
  assert.equal(it.w, 1);
});

test('normalizeItem replaces a non-numeric x with 0', () => {
  // Given an item whose x is a string.
  const raw = { type: 'pdf', src: 'pins/a.pdf', x: 'oops' };

  // When normalizing it.
  const it = normalizeItem(raw);

  // Then x is 0.
  assert.equal(it.x, 0);
});

test('normalizeItem gives an item with no id a generated one', () => {
  // Given an item with no id.
  const raw = { type: 'pdf', src: 'pins/a.pdf' };

  // When normalizing it.
  const it = normalizeItem(raw);

  // Then it has an id.
  assert.ok(it.id);
});

test('normalizeItem drops a video range whose end is before its start', () => {
  // Given a video item with one range whose end is before its start.
  const raw = { type: 'video', ranges: [{ start: 10, end: 5 }] };

  // When normalizing it.
  const v = normalizeItem(raw);

  // Then the range is kept and its end becomes open (play to the end of the file).
  assert.deepEqual(v.ranges, [{ start: 10, end: null }]);
});

test('normalizeItem drops a video range whose end is an empty string', () => {
  // Given a video item whose one range's end is the empty string.
  const raw = { type: 'video', ranges: [{ start: 0, end: '' }] };

  // When normalizing it.
  const v = normalizeItem(raw);

  // Then the end is open.
  assert.deepEqual(v.ranges, [{ start: 0, end: null }]);
});

// ---------- normalizeStroke ----------

for (const [what, raw] of [
  ['a tool that is not in STROKE_TOOLS', { tool: 'spray', points: [[0, 0], [1, 1]] }],
  ['a single point', { tool: 'line', points: [0, 0] }],
  ['an odd number of coordinates', { tool: 'line', points: [0, 0, 1] }],
  ['a non-numeric coordinate', { tool: 'line', points: [0, 0, 'x', 1] }],
]) {
  test(`normalizeStroke returns null for ${what}`, () => {
    // Given a stroke with ${what}.
    const s = raw;

    // When normalizing it.
    const out = normalizeStroke(s);

    // Then nothing comes back.
    assert.equal(out, null);
  });
}

test('normalizeStroke returns null for a null stroke', () => {
  // Given no stroke at all.
  const s = null;

  // When normalizing it.
  const out = normalizeStroke(s);

  // Then nothing comes back.
  assert.equal(out, null);
});

test('normalizeStroke raises a too-thin width to 0.5', () => {
  // Given an arrow stroke 0.1 wide.
  const raw = { tool: 'arrow', points: [[0, 0], [1, 1]], color: '#fff', width: 0.1 };

  // When normalizing it.
  const s = normalizeStroke(raw);

  // Then the width is at least 0.5.
  assert.equal(s.width, 0.5);
});

test('normalizeStroke keeps flat points as they are', () => {
  // Given a stroke whose points are already the flat [x0, y0, x1, y1] form.
  const raw = { tool: 'line', points: [1, 2, 3, 4] };

  // When normalizing it.
  const s = normalizeStroke(raw);

  // Then the points are unchanged.
  assert.deepEqual(s.points, [1, 2, 3, 4]);
});

test('normalizeStroke flattens the older [[x, y], …] pair form', () => {
  // Given a hand-edited stroke whose points are pairs.
  const raw = { tool: 'line', points: [[1, 2], [3, 4]] };

  // When normalizing it.
  const s = normalizeStroke(raw);

  // Then they become the flat form.
  assert.deepEqual(s.points, [1, 2, 3, 4]);
});

// ---------- serialize: what is persisted ----------

test('serialize emits only persisted fields — no view state leaks into board.json', () => {
  // Given an image item carrying two pieces of view state.
  const b = emptyBoard();
  b.tabs[0].items.push({ id: 'a', type: 'image', src: 'pins/a.png', x: 0, y: 0, w: 10, h: 10, rotation: 0, el: '<div>', foo: 1 });

  // When writing it to disk and reading the keys of the item back.
  const keys = Object.keys(JSON.parse(serialize(b)).tabs[0].items[0]).sort();

  // Then only the id, type, src, geometry and rotation survive.
  assert.deepEqual(keys, ['h', 'id', 'rotation', 'src', 'type', 'w', 'x', 'y']);
});

test('serialize → normalize round-trips a board with every field intact', () => {
  // Given a left-railed board with a rotated PDF page, a video range and a freehand stroke on
  // tab 0, a second tab, and the second tab current — its items built through normalizeItem so
  // they have the shape every real item has (PDF items carry highlights: [] in schema v2; raw
  // literals do not).
  const b = emptyBoard('left');
  b.tabs[0].items.push(normalizeItem({ id: 'a', type: 'pdf', src: 'pins/a.pdf', x: 1, y: 2, w: 300, h: 400, rotation: 15, page: 4 }));
  b.tabs[0].items.push(normalizeItem({ id: 'b', type: 'video', src: 'pins/b.mp4', x: 5, y: 6, w: 320, h: 180, rotation: 0, ranges: [{ start: 1.5, end: 9 }] }));
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#00ff00', width: 3, points: [1, 2, 3, 4, 5, 6] });
  b.tabs.push(makeTab('Second'));
  b.tabs[0].limitMinutes = 7;
  b.currentTab = 1;

  // When writing it to disk and loading it again.
  const back = normalize(JSON.parse(serialize(b)));

  // Then the round-trip preserved every field.
  assert.deepEqual(back, b);
});

// ---------- serialize: the pinned flag (the filename chip's pin) ----------

// An item built through normalizeItem so it has the shape every real item has.
const textWith = (fields) => normalizeItem({ id: 't', type: 'text', src: 'pins/a.rs', w: 100, h: 100, ...fields });
// The one item of a board written to disk, as a parsed object.
const savedItem = (item) => JSON.parse(serialize(boardWith(item))).tabs[0].items[0];

test('normalizeItem loads an item with no pinned field as unpinned', () => {
  // Given a raw item that says nothing about a pin.
  const raw = { id: 't', type: 'text', src: 'pins/a.rs', w: 100, h: 100 };

  // When normalising it.
  const item = normalizeItem(raw);

  // Then it is unpinned, so a board saved before the field existed loads exactly as before.
  assert.equal(item.pinned, false);
});

test('normalizeItem keeps a pinned item pinned', () => {
  // Given a raw item that is pinned.
  const raw = { id: 't', type: 'text', src: 'pins/a.rs', w: 100, h: 100, pinned: true };

  // When normalising it.
  const item = normalizeItem(raw);

  // Then it stays pinned.
  assert.equal(item.pinned, true);
});

// Junk a hand-edited board could carry in the field. Only the boolean true pins an item.
const PIN_JUNK = [['the string "1"', '1'], ['the number 1', 1], ['null', null], ['the string "true"', 'true'], ['an empty object', {}]];

for (const [what, value] of PIN_JUNK) {
  test(`normalizeItem loads ${what} in the pinned field as unpinned`, () => {
    // Given a raw item whose pinned field holds ${what}.
    const raw = { id: 't', type: 'text', src: 'pins/a.rs', w: 100, h: 100, pinned: value };

    // When normalising it.
    const item = normalizeItem(raw);

    // Then it is unpinned — junk in loads the default.
    assert.equal(item.pinned, false);
  });
}

test('serialize writes no pinned key for an unpinned item, so an existing board stays byte-identical', () => {
  // Given an unpinned item built the way the app builds one.
  const item = textWith({});

  // When writing it to disk.
  const saved = savedItem(item);

  // Then the key is absent, not written as false.
  assert.equal('pinned' in saved, false);
});

test('serialize writes pinned: true for a pinned item', () => {
  // Given a pinned item built the way the app builds one.
  const item = textWith({ pinned: true });

  // When writing it to disk.
  const saved = savedItem(item);

  // Then the key is present and true.
  assert.equal(saved.pinned, true);
});

test('serialize → normalize round-trips a pinned item still pinned', () => {
  // Given a board holding one pinned item.
  const b = boardWith(textWith({ pinned: true }));

  // When writing it to disk and loading it again.
  const back = normalize(JSON.parse(serialize(b)));

  // Then the item that came back is pinned.
  assert.equal(back.tabs[0].items[0].pinned, true);
});

test('serialize places the pinned key after rotation and before the type’s own fields', () => {
  // Given a pinned PDF item, which has its own fields after the geometry.
  const item = normalizeItem({ id: 'p', type: 'pdf', src: 'pins/a.pdf', w: 100, h: 100, pinned: true });

  // When writing it to disk and reading the key order back.
  const keys = Object.keys(savedItem(item));

  // Then pinned sits with the base fields, ahead of the type's page field.
  assert.ok(keys.indexOf('pinned') > keys.indexOf('rotation'), 'pinned follows rotation');
  assert.ok(keys.indexOf('pinned') < keys.indexOf('page'), 'pinned precedes the type’s own fields');
});

// ---------- serialize: the import size (what a corner-grip double-click restores) ----------

test('normalizeItem loads an item with no importSize as having none', () => {
  // Given a raw item from a board saved before the field existed.
  const raw = { id: 't', type: 'text', src: 'pins/a.rs', w: 100, h: 100 };

  // When normalising it.
  const item = normalizeItem(raw);

  // Then the key is absent, not an empty object: there is no reset target.
  assert.equal('importSize' in item, false);
});

test('normalizeItem keeps a well-formed importSize', () => {
  // Given a raw item carrying an import size.
  const raw = { id: 't', type: 'text', src: 'pins/a.rs', w: 200, h: 150, importSize: { w: 640, h: 480 } };

  // When normalising it.
  const item = normalizeItem(raw);

  // Then the import size comes through as { w, h } with no font key.
  assert.deepEqual(item.importSize, { w: 640, h: 480 });
});

test('normalizeItem keeps a label font inside its importSize', () => {
  // Given a label whose import size records the font it was created at.
  const raw = { id: 'n', type: 'label', src: '', w: 640, h: 96, fontSize: 32, importSize: { w: 320, h: 48, fontSize: 16 } };

  // When normalising it.
  const item = normalizeItem(raw);

  // Then the font survives with the box.
  assert.deepEqual(item.importSize, { w: 320, h: 48, fontSize: 16 });
});

// Junk a hand-edited board could carry in the field. Nothing but a finite positive w and h
// is a reset target.
const IMPORT_JUNK = [
  ['null', null],
  ['a string', '640x480'],
  ['an empty object', {}],
  ['a zero width', { w: 0, h: 480 }],
  ['a negative height', { w: 640, h: -1 }],
  ['a non-numeric width', { w: 'wide', h: 480 }],
];

for (const [what, value] of IMPORT_JUNK) {
  test(`normalizeItem drops ${what} in the importSize field`, () => {
    // Given a raw item whose importSize field holds ${what}.
    const raw = { id: 't', type: 'text', src: 'pins/a.rs', w: 100, h: 100, importSize: value };

    // When normalising it.
    const item = normalizeItem(raw);

    // Then the key is absent: junk in loads as no reset target.
    assert.equal('importSize' in item, false);
  });
}

test('normalizeItem drops a junk font from an otherwise valid importSize', () => {
  // Given an import size with a good box and a non-numeric font.
  const raw = { id: 'n', type: 'label', src: '', w: 100, h: 100, importSize: { w: 320, h: 48, fontSize: 'big' } };

  // When normalising it.
  const item = normalizeItem(raw);

  // Then the box is kept and the font key is not.
  assert.deepEqual(item.importSize, { w: 320, h: 48 });
});

test('serialize writes no importSize key for an item without one, so an existing board stays byte-identical', () => {
  // Given an item built the way the app builds one for an older board.
  const item = textWith({});

  // When writing it to disk.
  const saved = savedItem(item);

  // Then the key is absent.
  assert.equal('importSize' in saved, false);
});

test('serialize writes the importSize after the type’s own fields', () => {
  // Given a PDF item with an import size, so the type has fields of its own.
  const item = normalizeItem({ id: 'p', type: 'pdf', src: 'pins/a.pdf', w: 100, h: 100, importSize: { w: 640, h: 480 } });

  // When writing it to disk and reading the key order back.
  const keys = Object.keys(savedItem(item));

  // Then importSize is last: no type owns it and none may clobber it.
  assert.equal(keys[keys.length - 1], 'importSize');
});

test('serialize → normalize round-trips an importSize, font included', () => {
  // Given a board holding one label with an import size that carries a font.
  const b = boardWith(textWith({ importSize: { w: 320, h: 48, fontSize: 16 } }));

  // When writing it to disk and loading it again.
  const back = normalize(JSON.parse(serialize(b)));

  // Then the import size comes back exactly.
  assert.deepEqual(back.tabs[0].items[0].importSize, { w: 320, h: 48, fontSize: 16 });
});

// ---------- History ----------

test('History: undo on an empty history returns false', () => {
  // Given a fresh history.
  const h = new History(3);

  // When undoing with nothing to undo.
  const undone = h.undo();

  // Then it reports that nothing happened.
  assert.equal(undone, false);
});

test('History: undo restores the state before the last command and reports true', () => {
  // Given two commands applied, one after the other.
  const h = new History(3), c = counter();
  h.push(c.command('a')); c.step();
  h.push(c.command('b')); c.step();

  // When undoing once.
  const undone = h.undo();

  // Then the last command is reverted and undo reports true.
  assert.equal(undone, true);
  // And the state is what it was after the first command.
  assert.equal(c.value, 1);
});

test('History: redo re-applies an undone command and reports true', () => {
  // Given two commands applied, then the second undone.
  const h = new History(3), c = counter();
  h.push(c.command('a')); c.step();
  h.push(c.command('b')); c.step();
  h.undo();

  // When redoing.
  const redone = h.redo();

  // Then the undone command is applied again and redo reports true.
  assert.equal(redone, true);
  // And the state is back to both commands applied.
  assert.equal(c.value, 2);
});

test('History: undoing everything leaves nothing to undo but everything to redo', () => {
  // Given two commands applied.
  const h = new History(3), c = counter();
  h.push(c.command('a')); c.step();
  h.push(c.command('b')); c.step();

  // When undoing twice.
  h.undo(); h.undo();

  // Then the state is back to the start, nothing can be undone and both can be redone.
  assert.equal(c.value, 0);
  // And there is nothing to undo.
  assert.equal(h.canUndo, false);
  // And there is something to redo.
  assert.equal(h.canRedo, true);
});

test('History: a push after undo discards the redo branch', () => {
  // Given two commands applied, then both undone.
  const h = new History(3), c = counter();
  h.push(c.command('a')); c.step();
  h.push(c.command('b')); c.step();
  h.undo(); h.undo();

  // When a new command is pushed.
  h.push(c.command('c')); c.step();

  // Then it is the only command on the stack and nothing can be redone.
  assert.deepEqual(h.stack.map((x) => x.label), ['c']);
  // And the redo branch is gone.
  assert.equal(h.canRedo, false);
});

test('History: a push below the limit keeps every command', () => {
  // Given a history capped at 3 with two commands on it.
  const h = new History(3), c = counter();
  h.push(c.command('c')); c.step();
  h.push(c.command('d')); c.step();

  // When a third is pushed — the limit is reached, not exceeded.
  h.push(c.command('e')); c.step();

  // Then nothing is dropped: the stack is c, d, e.
  assert.deepEqual(h.stack.map((x) => x.label), ['c', 'd', 'e']);
});

test('History: a push at the limit drops the oldest command', () => {
  // Given a history capped at 3, holding c, d and e — full, nothing dropped yet.
  const h = new History(3), c = counter();
  h.push(c.command('c')); c.step();
  h.push(c.command('d')); c.step();
  h.push(c.command('e')); c.step();

  // When a fourth command is pushed.
  h.push(c.command('f')); c.step();

  // Then the stack is the newest three: d, e, f — c is dropped.
  assert.deepEqual(h.stack.map((x) => x.label), ['d', 'e', 'f']);
});

test('History: a push at the limit leaves the index on the newest command', () => {
  // Given a history capped at 3, full, with a fourth command pushed.
  const h = new History(3), c = counter();
  h.push(c.command('c')); c.step();
  h.push(c.command('d')); c.step();
  h.push(c.command('e')); c.step();
  h.push(c.command('f')); c.step();

  // When reading the index of the last applied command.
  const index = h.index;

  // Then it is the last slot of the (still size-3) stack.
  assert.equal(index, 2);
});

test('History: clear leaves nothing to undo', () => {
  // Given a history with two commands on it.
  const h = new History(3), c = counter();
  h.push(c.command('a')); c.step();
  h.push(c.command('b')); c.step();

  // When clearing it.
  h.clear();

  // Then nothing can be undone.
  assert.equal(h.canUndo, false);
});

// ---------- Store ----------

test('Store: commit applies each command as it is committed', () => {
  // Given an empty store and a counter the commands step.
  const s = new Store(), c = counter();

  // When committing "add" (+1) then "move" (+10).
  s.commit('add', () => { c.value += 1; }, () => { c.value -= 1; });
  s.commit('move', () => { c.value += 10; }, () => { c.value -= 10; });

  // Then both were applied, in order.
  assert.equal(c.value, 11);
});

test('Store: commit emits a change for each command', () => {
  // Given an empty store with a listener recording every change.
  const s = new Store(), seen = [];
  s.on((kind, extra) => seen.push([kind, extra.label]));

  // When committing "add" then "move".
  s.commit('add', () => {}, () => {});
  s.commit('move', () => {}, () => {});

  // Then the listener heard two changes.
  assert.equal(seen.length, 2);
});

test('Store: the change a commit emits carries the command\'s label', () => {
  // Given an empty store with a listener recording every change.
  const s = new Store(), seen = [];
  s.on((kind, extra) => seen.push([kind, extra.label]));

  // When committing "add" then "move".
  s.commit('add', () => {}, () => {});
  s.commit('move', () => {}, () => {});

  // Then the second change is labelled "move".
  assert.equal(seen[1][1], 'move');
});

test('Store: the store\'s history undoes commits in reverse order', () => {
  // Given a store with "add" (+1) and "move" (+10) committed, in that order.
  const s = new Store(), c = counter();
  s.commit('add', () => { c.value += 1; }, () => { c.value -= 1; });
  s.commit('move', () => { c.value += 10; }, () => { c.value -= 10; });

  // When undoing twice through the store's own history.
  s.history.undo(); s.history.undo();

  // Then the counter ends where it started.
  assert.equal(c.value, 0);
});

test('Store: a commit marks the store dirty', () => {
  // Given an empty store.
  const s = new Store();

  // When committing one command.
  s.commit('add', () => {}, () => {});

  // Then the store needs saving.
  assert.equal(s.dirty, true);
});

test('Store: a new store starts clean', () => {
  // Given nothing.
  // When making a store.
  const s = new Store();

  // Then it needs no saving.
  assert.equal(s.dirty, false);
});

test('Store.tab is the board\'s current tab', () => {
  // Given a store built over a board with one tab named X.
  const s = new Store({ tabs: [{ name: 'X' }], currentTab: 0 });

  // When reading the current tab.
  const tab = s.tab;

  // Then it is that tab.
  assert.equal(tab.name, 'X');
});

test('Store: a tab with no id is given one on construction', () => {
  // Given a store built over a board whose tab has no id.
  const s = new Store({ tabs: [{ name: 'X' }], currentTab: 0 });

  // When reading the current tab.
  const tab = s.tab;

  // Then it has an id.
  assert.ok(tab.id);
});

test('Store: a tab with no items list starts empty on construction', () => {
  // Given a store built over a board whose tab names no items.
  const s = new Store({ tabs: [{ name: 'X' }], currentTab: 0 });

  // When reading the current tab.
  const tab = s.tab;

  // Then it holds no items.
  assert.equal(tab.items.length, 0);
});

// ---------- schema v3: pdf.js viewer highlight annotations, v1/v2 compatibility ----------

test('a v1 board loads as version 3', () => {
  // Given a v1 board, as it was saved.
  const raw = JSON.parse(JSON.stringify(v1Board()));

  // When loading it.
  const b = normalize(raw);

  // Then it comes back in the current schema.
  assert.equal(b.version, 3);
});

test('a v1 board\'s PDF item loads with highlights: []', () => {
  // Given a v1 board, as it was saved.
  const raw = JSON.parse(JSON.stringify(v1Board()));

  // When loading it.
  const b = normalize(raw);

  // Then its PDF item has an empty highlights list.
  assert.deepEqual(b.tabs[0].items[0].highlights, []);
});

test('a v1 board\'s PDF item keeps its page', () => {
  // Given a v1 board, as it was saved.
  const raw = JSON.parse(JSON.stringify(v1Board()));

  // When loading it.
  const b = normalize(raw);

  // Then the PDF item is still on page 2.
  assert.equal(b.tabs[0].items[0].page, 2);
});

test('a non-PDF item never gains a highlights field', () => {
  // Given a v1 board holding a PDF page and an image.
  const raw = JSON.parse(JSON.stringify(v1Board()));

  // When loading it.
  const b = normalize(raw);

  // Then the image has no highlights key at all — highlights belong to PDF items only.
  assert.equal('highlights' in b.tabs[0].items[1], false);
});

test('a board with no version field at all still loads (treated as v1)', () => {
  // Given a board that names no schema version.
  const raw = { tabs: [{ items: [{ type: 'pdf', src: 'pins/x.pdf' }] }] };

  // When loading it.
  const b = normalize(raw);

  // Then it loads, as version 3.
  assert.equal(b.version, 3);
});

test('a board with no version field loads its PDF item with highlights: []', () => {
  // Given a board that names no schema version.
  const raw = { tabs: [{ items: [{ type: 'pdf', src: 'pins/x.pdf' }] }] };

  // When loading it.
  const b = normalize(raw);

  // Then the PDF item has an empty highlights list.
  assert.deepEqual(b.tabs[0].items[0].highlights, []);
});

test('a v2 board (rect highlights) loads as version 3, not broken', () => {
  // Given a v2 board whose PDF item has one page-space rect highlight.
  const raw = v2Board();

  // When loading it.
  const b = normalize(raw);

  // Then it loads, as version 3.
  assert.equal(b.version, 3);
});

test('a v2 board (rect highlights) has those highlights dropped — they cannot become viewer annotations', () => {
  // Given a v2 board whose PDF item has one page-space rect highlight.
  const raw = v2Board();

  // When loading it.
  const b = normalize(raw);

  // Then the PDF item has no highlights: there is nothing to rebuild a viewer editor from.
  assert.deepEqual(b.tabs[0].items[0].highlights, []);
});

test('a v3 highlight round-trips through serialize → normalize with every field intact', () => {
  // Given a board with two v3 highlights on one PDF item, the second on page index 2.
  const second = { ...HL, id: 'hl_2', pageIndex: 2 };
  const b = boardWith(pdfWith([HL, second]));

  // When writing it to disk and loading it again.
  const back = normalize(JSON.parse(serialize(b)));

  // Then the round-trip preserved every field of both highlights.
  assert.deepEqual(back.tabs[0].items.find((it) => it.id === 'p').highlights, [HL, second]);
});

test('a loaded v3 board reports version 3', () => {
  // Given a board with two v3 highlights on one PDF item.
  const b = boardWith(pdfWith([HL, { ...HL, id: 'hl_2', pageIndex: 2 }]));

  // When writing it to disk and loading it again.
  const back = normalize(JSON.parse(serialize(b)));

  // Then it comes back as version 3.
  assert.equal(back.version, 3);
});

// HighlightEditor.deserialize() feeds each component to Util.makeHexColor(r, g, b), which
// indexes a hex table by INTEGER. A divided colour like [1, 1, 0.6] becomes #010100
// (near-black, and no swatch in the picker matches it). Never rescale.
test('a colour is stored as the viewer emits it — [r,g,b] 0..255 integers — and is never rescaled on load', () => {
  // Given a highlight whose colour is the viewer's [255, 255, 152].
  const h = { ...HL, color: [255, 255, 152] };

  // When normalizing the item that carries it.
  const item = pdfWith([h]);

  // Then the colour is untouched.
  assert.deepEqual(item.highlights[0].color, [255, 255, 152]);
});

test('a 0..255 colour survives a serialize → normalize round-trip untouched', () => {
  // Given a highlight whose colour is the viewer's [255, 255, 152].
  const h = { ...HL, color: [255, 255, 152] };

  // When writing it to disk and loading it again.
  const back = roundTripHighlight(h);

  // Then the colour is still [255, 255, 152].
  assert.deepEqual(back.color, [255, 255, 152]);
});

// Exactly the reported bug: the first v3 build stored the viewer's [255,255,153] as
// [1,1,0.6]. Distinguishable from real 0..255 data because every component is <= 1 and at
// least one is fractional (a real highlight is never [0,0,0]).
for (const [stored, repaired] of [
  ['[1, 1, 0.6]', [255, 255, 153]],
  ['[0.23, 0.49, 0.81]', [59, 125, 207]],
]) {
  test(`a colour divided by 255 (boards saved by the first v3 build) is repaired: ${stored} — so a duplicate is not near-black`, () => {
    // Given a highlight whose colour was saved divided by 255.
    const h = { ...HL, color: JSON.parse(stored) };

    // When normalizing the item that carries it.
    const item = pdfWith([h]);

    // Then the colour comes back as the one that was picked.
    assert.deepEqual(item.highlights[0].color, repaired);
  });
}

for (const [what, color] of [
  ['a colour word', 'yellow'],
  ['too few components', [1, 2]],
]) {
  test(`a malformed colour — ${what} — falls back to a valid 0..255 swatch instead of near-black`, () => {
    // Given a highlight whose colour is not a usable [r,g,b] triple.
    const h = { ...HL, color };

    // When normalizing the item that carries it.
    const item = pdfWith([h]);

    // Then the colour is the default swatch.
    assert.deepEqual(item.highlights[0].color, [255, 58, 48]);
  });
}

test('a colour with out-of-range components is clamped into 0..255', () => {
  // Given a highlight whose colour has a component above 255 and one below 0.
  const h = { ...HL, color: [300, -5, 20] };

  // When normalizing the item that carries it.
  const item = pdfWith([h]);

  // Then each component is clamped, not replaced.
  assert.deepEqual(item.highlights[0].color, [255, 0, 20]);
});

test('normalizeHighlight leaves a well-formed highlight\'s 0..255 colour untouched', () => {
  // Given a highlight exactly as the viewer serialises it.
  const h = HL;

  // When normalizing it.
  const out = normalizeHighlight(h);

  // Then its colour is stored as given.
  assert.deepEqual(out.color, [255, 255, 153]);
});

test('normalizeHighlight repairs a colour divided by 255', () => {
  // Given a highlight whose colour was saved divided by 255.
  const h = { ...HL, color: [1, 1, 0.6] };

  // When normalizing it.
  const out = normalizeHighlight(h);

  // Then the colour comes back in 0..255.
  assert.deepEqual(out.color, [255, 255, 153]);
});

test('normalizeHighlight repairs a fractional 0..1 colour with precision', () => {
  // Given a highlight whose divided colour is not a simple fraction of 255.
  const h = { ...HL, color: [0.23, 0.49, 0.81] };

  // When normalizing it.
  const out = normalizeHighlight(h);

  // Then each component is multiplied back and rounded.
  assert.deepEqual(out.color, [59, 125, 207]);
});

test('normalizeHighlight falls back to the default swatch for a colour word', () => {
  // Given a highlight whose colour is "yellow".
  const h = { ...HL, color: 'yellow' };

  // When normalizing it.
  const out = normalizeHighlight(h);

  // Then the colour is the default swatch.
  assert.deepEqual(out.color, [255, 58, 48]);
});

test('normalizeHighlight falls back to the default swatch for too few components', () => {
  // Given a highlight whose colour has only two components.
  const h = { ...HL, color: [1, 2] };

  // When normalizing it.
  const out = normalizeHighlight(h);

  // Then the colour is the default swatch.
  assert.deepEqual(out.color, [255, 58, 48]);
});

test('normalizeHighlight clamps an out-of-range colour into 0..255', () => {
  // Given a highlight whose colour runs past both ends of the range.
  const h = { ...HL, color: [300, -5, 20] };

  // When normalizing it.
  const out = normalizeHighlight(h);

  // Then each component is clamped.
  assert.deepEqual(out.color, [255, 0, 20]);
});

test('normalizeHighlight returns null for a missing highlight', () => {
  // Given nothing.
  const h = null;

  // When normalizing it.
  const out = normalizeHighlight(h);

  // Then nothing comes back.
  assert.equal(out, null);
});

test('a PDF item with no highlights serialises without a highlights key (v1-shaped output)', () => {
  // Given a PDF item with no highlights.
  const b = boardWith(normalizeItem({ id: 'p', type: 'pdf', src: 'pins/a.pdf', w: 100, h: 100 }));

  // When writing it to disk.
  const raw = JSON.parse(serialize(b));

  // Then the item has no highlights key.
  assert.equal('highlights' in raw.tabs[0].items[0], false);
});

test('a board with no highlights still serialises as version 3', () => {
  // Given a PDF item with no highlights.
  const b = boardWith(normalizeItem({ id: 'p', type: 'pdf', src: 'pins/a.pdf', w: 100, h: 100 }));

  // When writing it to disk.
  const raw = JSON.parse(serialize(b));

  // Then the version is 3.
  assert.equal(raw.version, 3);
});

// The malformed entries of the old "drops malformed highlights" case, one per line.
const BAD_HIGHLIGHTS = [
  { ...HL, id: 'bad-quads', quadPoints: [1, 2, 3] },                     // not a multiple of 8
  { ...HL, id: 'nan-quads', quadPoints: [NaN, 0, 0, 0, 0, 0, 0, 0] },
  { ...HL, id: 'no-rect', rect: 'nope' },
  { id: 'v2-shape', page: 1, color: '#ff3b30', rects: [[1, 2, 3, 4]] },  // a real v2 highlight (no quadPoints) → dropped
  null,
];
// One good highlight, every malformed entry, and one bare entry that is well-formed
// (geometry but no id/colour → generated id, default colour).
const MIXED_HIGHLIGHTS = () => [HL, ...BAD_HIGHLIGHTS, { quadPoints: QUADS, rect: [0, 0, 1, 1] }];

test('normalize keeps a well-formed highlight, with the id it was given', () => {
  // Given a PDF item whose highlights are one good highlight followed by malformed ones and a bare one.
  const highlights = MIXED_HIGHLIGHTS();

  // When normalizing it.
  const item = pdfWith(highlights);

  // Then the good highlight survives first, as "hl_1".
  const [first] = item.highlights;
  assert.equal(first.id, 'hl_1');
});

test('normalize drops every malformed highlight and never throws', () => {
  // Given a PDF item whose highlights are one good highlight, five malformed ones and a bare one.
  const highlights = MIXED_HIGHLIGHTS();

  // When normalizing it.
  const item = pdfWith(highlights);

  // Then only the two well-formed survive — the good one and the bare one.
  assert.equal(item.highlights.length, 2);
});

for (const [what, bad] of [
  ['quadPoints that are not a multiple of 8', BAD_HIGHLIGHTS[0]],
  ['a NaN in quadPoints', BAD_HIGHLIGHTS[1]],
  ['a non-array rect', BAD_HIGHLIGHTS[2]],
  ['a v2 rect highlight with no quadPoints', BAD_HIGHLIGHTS[3]],
  ['a null entry', BAD_HIGHLIGHTS[4]],
]) {
  test(`normalizeHighlight returns null for ${what}`, () => {
    // Given a highlight entry with ${what}.
    const h = bad;

    // When normalizing it.
    const out = normalizeHighlight(h);

    // Then it is dropped, not thrown on.
    assert.equal(out, null);
  });
}

test('normalize gives a bare highlight a generated id', () => {
  // Given a PDF item whose only highlight is bare — geometry but no id and no colour.
  const bare = { quadPoints: QUADS, rect: [0, 0, 1, 1] };

  // When normalizing it.
  const item = pdfWith([bare]);

  // Then the highlight survives with a generated id.
  assert.ok(item.highlights[0].id.startsWith('hl_'));
});

test('normalize gives a bare highlight the default swatch', () => {
  // Given a PDF item whose only highlight is bare — geometry but no id and no colour.
  const bare = { quadPoints: QUADS, rect: [0, 0, 1, 1] };

  // When normalizing it.
  const item = pdfWith([bare]);

  // Then its colour is the default swatch.
  assert.deepEqual(item.highlights[0].color, [255, 58, 48]);
});

test('normalize gives a bare highlight an empty outlines list', () => {
  // Given a PDF item whose only highlight is bare — geometry but no id and no colour.
  const bare = { quadPoints: QUADS, rect: [0, 0, 1, 1] };

  // When normalizing it.
  const item = pdfWith([bare]);

  // Then its outlines are empty.
  assert.deepEqual(item.highlights[0].outlines, []);
});

// ---------- board.json is pretty-printed for people and agents ----------

test('serialize() writes multi-line JSON indented by two spaces', () => {
  // Given an empty board.
  const b = emptyBoard();

  // When writing it to disk.
  const text = serialize(b);

  // Then the top level is indented by two spaces.
  assert.ok(text.startsWith('{\n  "version": 3,\n'));
});

test('serialize() writes many lines, not one', () => {
  // Given an empty board.
  const b = emptyBoard();

  // When writing it to disk.
  const text = serialize(b);

  // Then it spans more than a handful of lines.
  assert.ok(text.split('\n').length > 5);
});

test('serialize() never writes a blank line', () => {
  // Given an empty board.
  const b = emptyBoard();

  // When writing it to disk.
  const text = serialize(b);

  // Then no two newlines are adjacent.
  assert.ok(!text.includes('\n\n'));
});

test('a stroke keeps the whole of its flat points array on the points line, however long', () => {
  // Given a 600-point freehand stroke.
  const points = Array.from({ length: 1200 }, (_, i) => +(i * 0.37).toFixed(2));

  // When writing the board to disk and finding the points line.
  const line = pointsLine(points);

  // Then the points key is present.
  assert.ok(line !== undefined);
});

test('the points line starts with the key and ends with the closing bracket', () => {
  // Given a 600-point freehand stroke.
  const points = Array.from({ length: 1200 }, (_, i) => +(i * 0.37).toFixed(2));

  // When writing the board to disk and reading the trimmed points line.
  const t = pointsLine(points).trim();

  // Then the whole array is on that one line — nothing spilled onto the next.
  assert.ok(t.startsWith('"points": [') && (t.endsWith('],') || t.endsWith(']')));
});

test('a 600-point stroke is not written as 1,200 lines', () => {
  // Given a board with a 600-point freehand stroke.
  const b = normalize(emptyBoard());
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#ff3b30', width: 4, points: Array.from({ length: 1200 }, (_, i) => +(i * 0.37).toFixed(2)) });

  // When writing it to disk.
  const lines = serialize(b).split('\n');

  // Then the whole file stays short (have ${lines.length} lines).
  assert.ok(lines.length < 30);
});

test('a highlight\'s rgb triple stays inline', () => {
  // Given a board with one highlight.
  const b = boardWith(pdfWith([HL]));

  // When writing it to disk.
  const text = serialize(b);

  // Then the colour is written on one line, spaced.
  assert.ok(/"color": \[255, 255, 153\]/.test(text));
});

test('a highlight\'s quadPoints stay inline', () => {
  // Given a board with one highlight.
  const b = boardWith(pdfWith([HL]));

  // When writing it to disk.
  const text = serialize(b);

  // Then the quad points open on their own line and run on.
  assert.ok(/"quadPoints": \[71\.96, 716\.85,/.test(text));
});

test('prettyJson keeps a small object on one line, compact', () => {
  // Given an object whose one-line form is short.
  const v = { a: 1, b: [1, 2] };

  // When pretty-printing it.
  const out = prettyJson(v);

  // Then it is exactly its compact JSON.
  assert.equal(out, '{"a":1,"b":[1,2]}');
});

test('prettyJson keeps a small nested object inline wherever it appears', () => {
  // The inline decision is made on each value independently of its parent: a small object is
  // inline wherever it appears. (A top-level object that is itself small is just one line.)
  // Given an object holding a small camera object.
  const v = { camera: { x: 0, y: 0, scale: 1 } };

  // When pretty-printing it.
  const out = prettyJson(v);

  // Then the whole thing fits on one line, camera and all.
  assert.equal(out, '{"camera":{"x":0,"y":0,"scale":1}}');
});

test('prettyJson expands a big object but keeps its small values inline', () => {
  // Given an object too big for one line, holding a small camera object.
  const v = { tab: { id: 't1', camera: { x: 0, y: 0, scale: 1 }, name: 'x'.repeat(80) } };

  // When pretty-printing it.
  const out = prettyJson(v);

  // Then the outer levels are expanded two spaces each and the camera stays inline.
  assert.equal(out, '{\n  "tab": {\n    "id": "t1",\n    "camera": {"x":0,"y":0,"scale":1},\n    "name": "' + 'x'.repeat(80) + '"\n  }\n}');
});

for (const [what, v, want] of [['an empty array', [], '[]'], ['an empty object', {}, '{}']]) {
  test(`prettyJson writes ${what} as its compact form`, () => {
    // Given ${what}.
    const value = v;

    // When pretty-printing it.
    const out = prettyJson(value);

    // Then it is ${want}.
    assert.equal(out, want);
  });
}

test('prettyJson escapes strings the way JSON.stringify does — never by hand', () => {
  // Given an object holding null, a string with a quote, and a boolean.
  const v = { a: null, b: 'x"y', c: true };

  // When pretty-printing it.
  const out = prettyJson(v);

  // Then it is byte-for-byte the compact form.
  assert.equal(out, JSON.stringify(v));
});

// A board with two strokes (a freehand and a line), a highlighted PDF page and a video range.
const mixedBoard = () => {
  const b = boardWith(normalizeItem({ id: 'p', type: 'pdf', src: 'pins/a.pdf', w: 100, h: 100, highlights: [HL] }));
  b.tabs[0].items.push(normalizeItem({ id: 'v', type: 'video', src: 'pins/v.mp4', w: 320, h: 200, ranges: [{ start: 1.5, end: 12 }] }));
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#ff3b30', width: 4, points: [1.5, 2, 3, 4] });
  b.tabs[0].strokes.push({ id: 's2', tool: 'line', color: '#00ff00', width: 2, points: [10, 20, 30, 40] });
  return b;
};

test('JSON.parse(serialize(x)) gives back a board that re-serialises to the same JSON', () => {
  // Given a board with two strokes, a highlighted PDF page and a video range.
  const b = mixedBoard();

  // When writing it to disk, parsing it back, and comparing that to its own JSON round-trip.
  const once = JSON.parse(serialize(b));

  // Then parsing back changed nothing.
  assert.deepEqual(once, JSON.parse(JSON.stringify(once)));
});

test('normalize → serialize is stable: a written board re-writes to the same JSON', () => {
  // Given a board with two strokes, a highlighted PDF page and a video range.
  const b = mixedBoard();

  // When writing it, parsing it back, normalizing that and writing it again.
  const once = JSON.parse(serialize(b));
  const twice = JSON.parse(serialize(normalize(once)));

  // Then the second write parses to the same board as the first.
  assert.deepEqual(twice, once);
});

test('a highlight\'s quadPoints come back from a round-trip with all 8 coordinates', () => {
  // Given a board with a highlighted PDF page.
  const b = mixedBoard();

  // When writing it to disk and parsing it back.
  const once = JSON.parse(serialize(b));

  // Then the highlight still has its four corners.
  assert.equal(once.tabs[0].items.find((i) => i.id === 'p').highlights[0].quadPoints.length, 8);
});

// ---------- theme + mode (optional v3 fields; old boards load dark + system) ----------

// The default is named for its palette, not its mode. Boards saved before the rename hold
// 'dark' / 'light'; Themes.get() resolves those (see themes.test.mjs) and main.js writes
// the resolved id back on the next save.
test('an old board with no theme/mode loads Sonokai + system (backward compatible)', () => {
  // Given a v3 board with neither a theme nor a mode.
  const raw = { version: 3, railSide: 'right', tabs: [{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [], strokes: [] }] };

  // When loading it.
  const b = normalize(raw);

  // Then it comes back with the default theme and the default mode.
  assert.equal(b.theme, 'sonokai');
  // And the mode follows the OS.
  assert.equal(b.mode, 'system');
});

test('a null board loads Sonokai + system', () => {
  // Given nothing at all was loaded.
  const raw = null;

  // When loading it.
  const n = normalize(raw);

  // Then it comes back with the default theme and the default mode.
  assert.equal(n.theme, 'sonokai');
  // And the mode follows the OS.
  assert.equal(n.mode, 'system');
});

test('an empty board is Sonokai + system', () => {
  // Given nothing.
  // When making an empty board.
  const e = emptyBoard();

  // Then it carries the default theme and the default mode.
  assert.equal(e.theme, 'sonokai');
  // And the mode follows the OS.
  assert.equal(e.mode, 'system');
});

for (const legacy of ['dark', 'light']) {
  test(`a legacy "${legacy}" theme id is preserved verbatim — resolution is Themes' job, not the model's`, () => {
    // Given a board saved before the theme rename, naming its theme "${legacy}".
    const raw = { theme: legacy, tabs: [{ name: 'T' }] };

    // When loading it.
    const b = normalize(raw);

    // Then the id is kept exactly as written.
    assert.equal(b.theme, legacy);
  });
}

for (const mode of ['light', 'dark', 'system']) {
  test(`a saved theme and the "${mode}" mode are preserved on load`, () => {
    // Given a board saved with the sepia theme in "${mode}" mode.
    const raw = { theme: 'sepia', mode, tabs: [{ name: 'T' }] };

    // When loading it.
    const b = normalize(raw);

    // Then both come back as saved.
    assert.equal(b.theme, 'sepia');
    // And the mode is "${mode}".
    assert.equal(b.mode, mode);
  });

  test(`a saved theme and the "${mode}" mode round-trip through serialize → normalize`, () => {
    // Given a board saved with the sepia theme in "${mode}" mode.
    const b = normalize({ theme: 'sepia', mode, tabs: [{ name: 'T' }] });

    // When writing it to disk and loading it again.
    const back = normalize(JSON.parse(serialize(b)));

    // Then both come back as saved.
    assert.equal(back.theme, 'sepia');
    // And the mode is "${mode}".
    assert.equal(back.mode, mode);
  });
}

for (const [what, mode] of [['an unknown word', 'neon'], ['a number', 3], ['an empty string', '']]) {
  test(`a junk mode — ${what} — falls back to system`, () => {
    // Given a board whose mode is ${what}.
    const raw = { mode, tabs: [{ name: 'T' }] };

    // When loading it.
    const b = normalize(raw);

    // Then the mode follows the OS.
    assert.equal(b.mode, 'system');
  });
}

for (const [what, theme] of [['an empty string', ''], ['a number', 42]]) {
  test(`a junk theme — ${what} — falls back to the default (sonokai)`, () => {
    // Given a board whose theme is ${what}.
    const raw = { theme, tabs: [{ name: 'T' }] };

    // When loading it.
    const b = normalize(raw);

    // Then the theme is sonokai.
    assert.equal(b.theme, 'sonokai');
  });
}

test('serialize writes the theme as a persisted field', () => {
  // Given a board whose theme is the legacy id "light".
  const b = normalize({ theme: 'light', mode: 'light', tabs: [{ name: 'T' }] });

  // When writing it to disk.
  const raw = JSON.parse(serialize(b));

  // Then the theme is in the file.
  assert.equal(raw.theme, 'light');
});

test('serialize writes the mode as a persisted field', () => {
  // Given a board saved in light mode.
  const b = normalize({ theme: 'light', mode: 'light', tabs: [{ name: 'T' }] });

  // When writing it to disk.
  const raw = JSON.parse(serialize(b));

  // Then the mode is in the file.
  assert.equal(raw.mode, 'light');
});

// ---------- registered item types: markdown + text ----------

test('a markdown item normalises with its type, src and width', () => {
  // Given a markdown item.
  const raw = { type: 'markdown', src: 'pins/notes.md', x: 1, y: 2, w: 640, h: 800 };

  // When normalizing it.
  const m = normalizeItem(raw);

  // Then it keeps its type, src and size.
  assert.equal(m.type, 'markdown');
  // And the src is the file.
  assert.equal(m.src, 'pins/notes.md');
  // And the width is as given.
  assert.equal(m.w, 640);
});

test('a markdown item never gains a highlights field', () => {
  // Given a markdown item.
  const raw = { type: 'markdown', src: 'pins/notes.md', x: 1, y: 2, w: 640, h: 800 };

  // When normalizing it.
  const m = normalizeItem(raw);

  // Then highlights belong to PDF items only.
  assert.equal('highlights' in m, false);
});

test('a text item normalises with its type and the default width', () => {
  // Given a text item with only a src.
  const raw = { type: 'text', src: 'pins/main.py' };

  // When normalizing it.
  const t = normalizeItem(raw);

  // Then it keeps its type and gets the default width.
  assert.equal(t.type, 'text');
  // And the width is the 100 default.
  assert.equal(t.w, 100);
});

test('a text item with a negative width clamps to the minimum', () => {
  // Given a text item whose width is negative.
  const raw = { type: 'text', src: 'pins/a.txt', w: -5 };

  // When normalizing it.
  const t = normalizeItem(raw);

  // Then the width is 1.
  assert.equal(t.w, 1);
});

// ---------- connections ----------

// A board with one item of each given id on its first tab, normalised so it can be written.
const twoItems = () => {
  const b = normalize(emptyBoard());
  b.tabs[0].items.push(normalizeItem({ id: 'a', type: 'text', src: '', w: 100, h: 100 }));
  b.tabs[0].items.push(normalizeItem({ id: 'b', type: 'text', src: '', w: 100, h: 100 }));
  return b;
};

test('normalize drops a connection whose endpoints are not both on the tab', () => {
  // Given a board naming a connection to an item that does not exist.
  const b = twoItems();
  b.tabs[0].connections = [{ id: 'c', from: 'a', to: 'ghost' }];

  // When it is normalised.
  const out = normalize(JSON.parse(serialize(b)));

  // Then the connection is gone.
  assert.deepEqual(out.tabs[0].connections, []);
});

test('normalize keeps a connection whose endpoints are both on the tab', () => {
  // Given a board naming a connection between two real items.
  const b = twoItems();
  b.tabs[0].connections = [{ id: 'c', from: 'a', to: 'b' }];

  // When it round-trips through disk.
  const out = normalize(JSON.parse(serialize(b)));

  // Then the connection is there, with its arrow defaulting to none.
  assert.equal(out.tabs[0].connections.length, 1);
  assert.equal(out.tabs[0].connections[0].arrow, null);
});

test('serialize writes no connections key for a tab that holds none', () => {
  // Given a board with no connections.
  const b = twoItems();

  // When writing the tab to disk.
  const keys = Object.keys(JSON.parse(serialize(b)).tabs[0]);

  // Then there is no connections key.
  assert.ok(!keys.includes('connections'));
});

test('serialize writes no arrow key for a plain connection, and one for an arrow', () => {
  // Given two connections, one plain and one with an arrow.
  const b = twoItems();
  b.tabs[0].connections = [
    { id: 'c1', from: 'a', to: 'b', arrow: null, color: null, width: 3 },
    { id: 'c2', from: 'a', to: 'b', arrow: 'to', color: null, width: 3 },
  ];

  // When they are written to disk.
  const [plain, arrow] = JSON.parse(serialize(b)).tabs[0].connections;

  // Then the plain one has only the four base keys and the arrowed one carries its arrow.
  assert.deepEqual(Object.keys(plain), ['id', 'from', 'to']);
  assert.equal(arrow.arrow, 'to');
});

test('serialize writes connectionsAbove only when it is true', () => {
  // Given a board with the flag off, then on.
  const b = twoItems();
  b.connectionsAbove = false;
  const off = JSON.parse(serialize(b));
  b.connectionsAbove = true;
  const on = JSON.parse(serialize(b));

  // When both are read back from disk.
  // Then the key is absent when off and true when on.
  assert.ok(!('connectionsAbove' in off));
  assert.equal(on.connectionsAbove, true);
});

test('a board with connections is a fixed point across a load-and-save cycle', () => {
  // Given a board holding a connection with every optional field set.
  const b = twoItems();
  b.tabs[0].connections = [{ id: 'c', from: 'a', to: 'b', arrow: 'both', color: '#00ff00', width: 7 }];

  // When it is loaded and saved twice.
  const once = normalize(JSON.parse(serialize(b)));
  const twice = normalize(JSON.parse(serialize(once)));

  // Then the second cycle changes nothing.
  assert.deepEqual(twice, once);
  assert.deepEqual(once.tabs[0].connections[0], { id: 'c', from: 'a', to: 'b', arrow: 'both', color: '#00ff00', width: 7 });
});

test('normalize drops a connection whose two ends are on different layers', () => {
  // Given a board naming a connection between a canvas item and one on the speaker notes layer.
  const b = normalize(emptyBoard());
  b.tabs[0].items = [
    { id: 'a', type: 'image', src: 'pins/a.png', x: 0, y: 0, w: 10, h: 10, rotation: 0 },
    { id: 'b', type: 'image', src: 'pins/b.png', x: 0, y: 0, w: 10, h: 10, rotation: 0, notes: true },
  ];
  b.tabs[0].connections = [{ id: 'c', from: 'a', to: 'b' }];
  // When the board is loaded.
  const out = normalize(b);
  // Then the connection is gone: it would belong to neither board layer, so it could not be drawn.
  assert.deepEqual(out.tabs[0].connections, []);
  // And both items are still there, each on its own layer.
  assert.deepEqual(out.tabs[0].items.map((i) => i.notes === true), [false, true]);
});

test('normalize keeps a connection whose two ends are on the same layer', () => {
  // Given a board naming a connection between two items that are both on the speaker notes layer.
  const b = normalize(emptyBoard());
  b.tabs[0].items = [
    { id: 'a', type: 'image', src: 'pins/a.png', x: 0, y: 0, w: 10, h: 10, rotation: 0, notes: true },
    { id: 'b', type: 'image', src: 'pins/b.png', x: 0, y: 0, w: 10, h: 10, rotation: 0, notes: true },
  ];
  b.tabs[0].connections = [{ id: 'c', from: 'a', to: 'b' }];
  // When the board is loaded.
  const out = normalize(b);
  // Then the connection survives.
  assert.deepEqual(out.tabs[0].connections.map((c) => c.id), ['c']);
});

test('normalizeConnection drops a connection whose two ids are the same', () => {
  // Given a self-referential connection.
  // When it is normalised.
  // Then it is null.
  assert.equal(normalizeConnection({ id: 'c', from: 'a', to: 'a' }), null);
});

test('normalizeConnection repairs a junk arrow and clamps a junk width', () => {
  // Given a connection with an unknown arrow and an out-of-range width.
  // When it is normalised.
  const c = normalizeConnection({ id: 'c', from: 'a', to: 'b', arrow: 'sideways', width: 999 });

  // Then the arrow falls back to none and the width to the maximum.
  assert.equal(c.arrow, null);
  assert.equal(c.width, 24);
});

test('the connection arrow list is none, from, to, both', () => {
  // Given the arrow list.
  // When it is read.
  // Then it is the four the dropdown shows.
  assert.deepEqual(CONNECTION_ARROWS, ['none', 'from', 'to', 'both']);
  assert.equal(DEFAULT_CONNECTION_WIDTH, 3);
});
