// Unit tests for the pure board model: normalization, serialization, history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History, ITEM_TYPES, Store, clampScale, emptyBoard, makeTab, normalize, normalizeItem, normalizeStroke, serialize, prettyJson } from '../src/state.js';

test('emptyBoard has one tab and a default rail side', () => {
  const b = emptyBoard();
  assert.equal(b.tabs.length, 1);
  assert.equal(b.railSide, 'right');
  assert.equal(b.currentTab, 0);
  assert.deepEqual(b.tabs[0].camera, { x: 0, y: 0, scale: 1 });
  assert.equal(emptyBoard('left').railSide, 'left');
});

test('clampScale bounds zoom', () => {
  assert.equal(clampScale(0.0001), 0.05);
  assert.equal(clampScale(100), 32);
  assert.equal(clampScale(2), 2);
  assert.equal(clampScale(NaN), 1);
  assert.equal(clampScale(undefined), 1);
});

test('normalize tolerates junk and missing fields', () => {
  const n = normalize(null);
  assert.equal(n.tabs.length, 1);
  const n2 = normalize({ tabs: [], currentTab: 7, railSide: 'sideways' });
  assert.equal(n2.tabs.length, 1);
  assert.equal(n2.currentTab, 0);
  assert.equal(n2.railSide, 'right');
});

test('normalizeItem validates type and clamps numbers', () => {
  assert.equal(normalizeItem({ type: 'bogus' }), null);
  assert.equal(normalizeItem(null), null);
  const it = normalizeItem({ type: 'pdf', src: 'media/a.pdf', page: 2.7, w: -5, x: 'oops' });
  assert.equal(it.page, 2);
  assert.equal(it.w, 1);
  assert.equal(it.x, 0);
  assert.ok(it.id);
});

test('normalizeItem video marks: end before start is dropped', () => {
  const v = normalizeItem({ type: 'video', start: 10, end: 5 });
  assert.equal(v.start, 10);
  assert.equal(v.end, null);
  const v2 = normalizeItem({ type: 'video', start: 0, end: '' });
  assert.equal(v2.end, null);
});

test('normalizeStroke rejects unknown tools and <2 points', () => {
  assert.equal(normalizeStroke({ tool: 'spray', points: [[0, 0], [1, 1]] }), null);
  assert.equal(normalizeStroke({ tool: 'line', points: [0, 0] }), null);
  assert.equal(normalizeStroke({ tool: 'line', points: [0, 0, 1] }), null);   // odd length
  assert.equal(normalizeStroke({ tool: 'line', points: [0, 0, 'x', 1] }), null);
  assert.equal(normalizeStroke(null), null);
  const s = normalizeStroke({ tool: 'arrow', points: [[0, 0], [1, 1]], color: '#fff', width: 0.1 });
  assert.equal(s.width, 0.5);
});

test('normalizeStroke accepts both flat and pair-form points', () => {
  const a = normalizeStroke({ tool: 'line', points: [1, 2, 3, 4] });
  const b = normalizeStroke({ tool: 'line', points: [[1, 2], [3, 4]] });
  assert.deepEqual(a.points, [1, 2, 3, 4]);
  assert.deepEqual(b.points, [1, 2, 3, 4]);
});

test('serialize → normalize round-trips every field', () => {
  const b = emptyBoard('left');
  // Build items through normalizeItem so the fixture has the shape every real item has
  // (PDF items carry highlights: [] in schema v2; raw literals do not).
  b.tabs[0].items.push(normalizeItem({ id: 'a', type: 'pdf', src: 'media/a.pdf', x: 1, y: 2, w: 300, h: 400, rotation: 15, page: 4 }));
  b.tabs[0].items.push(normalizeItem({ id: 'b', type: 'video', src: 'media/b.mp4', x: 5, y: 6, w: 320, h: 180, rotation: 0, start: 1.5, end: 9 }));
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#00ff00', width: 3, points: [1, 2, 3, 4, 5, 6] });
  b.tabs.push(makeTab('Second'));
  b.currentTab = 1;
  const back = normalize(JSON.parse(serialize(b)));
  assert.deepEqual(back, b);
});

test('serialize emits only persisted fields (no view state leaks)', () => {
  const b = emptyBoard();
  b.tabs[0].items.push({ id: 'a', type: 'image', src: 'media/a.png', x: 0, y: 0, w: 10, h: 10, rotation: 0, el: '<div>', foo: 1 });
  const o = JSON.parse(serialize(b));
  assert.deepEqual(Object.keys(o.tabs[0].items[0]).sort(), ['h', 'id', 'rotation', 'src', 'type', 'w', 'x', 'y']);
});

test('History: undo/redo ordering, branch discard, limits', () => {
  const h = new History(3);
  let v = 0;
  const cmd = (n) => ({ label: n, undo: () => { v -= 1; }, redo: () => { v += 1; } });
  assert.equal(h.undo(), false);
  h.push(cmd('a')); v = 1;
  h.push(cmd('b')); v = 2;
  assert.equal(h.undo(), true); assert.equal(v, 1);
  assert.equal(h.redo(), true); assert.equal(v, 2);
  h.undo(); h.undo(); assert.equal(v, 0);
  assert.equal(h.canUndo, false);
  assert.equal(h.canRedo, true);
  h.push(cmd('c')); v = 1;              // branching discards 'b'; stack is ['c']
  assert.equal(h.canRedo, false);
  h.push(cmd('d')); v = 2; h.push(cmd('e')); v = 3;
  assert.deepEqual(h.stack.map((c) => c.label), ['c', 'd', 'e']);  // at limit, nothing dropped yet
  h.push(cmd('f')); v = 4;
  assert.deepEqual(h.stack.map((c) => c.label), ['d', 'e', 'f']);  // limit 3 drops 'c'
  assert.equal(h.index, 2);
  h.clear();
  assert.equal(h.canUndo, false);
});

test('Store: commit applies, records, emits, and history undoes in reverse', () => {
  const s = new Store();
  const seen = [];
  s.on((kind, extra) => seen.push([kind, extra.label]));
  let n = 0;
  s.commit('add', () => { n += 1; }, () => { n -= 1; });
  s.commit('move', () => { n += 10; }, () => { n -= 10; });
  assert.equal(n, 11);
  assert.equal(seen.length, 2);
  assert.equal(seen[1][1], 'move');
  s.history.undo(); assert.equal(n, 1);
  s.history.undo(); assert.equal(n, 0);
  assert.equal(s.dirty, true);
});

test('Store.tab returns the current tab and normalizes on construction', () => {
  const s = new Store({ tabs: [{ name: 'X' }], currentTab: 0 });
  assert.equal(s.tab.name, 'X');
  assert.ok(s.tab.id);
  assert.equal(s.tab.items.length, 0);
});

// ---------- schema v3: pdf.js viewer highlight annotations, v1/v2 compatibility ----------

// A highlight as the pdf.js viewer's HighlightEditor.serialize() emits it (page space).
const QUADS = [71.96, 716.85, 428.51, 716.85, 71.96, 696.51, 428.51, 696.51];
const HL = {
  id: 'hl_1', annotationType: 9, pageIndex: 0, rotation: 0,
  rect: [71.3, 695.7, 429.1, 717.7], color: [255, 255, 153], opacity: 1, thickness: 12,
  quadPoints: QUADS, outlines: [[0, 1, 1, 1, 1, 0, 0, 0]], deleted: false,
};

test('a v1 board (no highlights) loads with highlights: [] on PDF items and version 3', () => {
  const v1 = {
    version: 1, railSide: 'right', currentTab: 0,
    tabs: [{ id: 't1', name: 'Tab 1', camera: { x: 0, y: 0, scale: 1 },
      items: [
        { id: 'p', type: 'pdf', src: 'media/a.pdf', x: 0, y: 0, w: 612, h: 792, rotation: 0, page: 2 },
        { id: 'i', type: 'image', src: 'media/b.png', x: 10, y: 10, w: 100, h: 100, rotation: 0 },
      ], strokes: [] }],
  };
  const b = normalize(JSON.parse(JSON.stringify(v1)));
  assert.equal(b.version, 3);
  assert.deepEqual(b.tabs[0].items[0].highlights, []);
  assert.equal(b.tabs[0].items[0].page, 2);
  assert.equal('highlights' in b.tabs[0].items[1], false, 'non-PDF items never gain a highlights field');
});

test('a board with no version field at all still loads (treated as v1)', () => {
  const b = normalize({ tabs: [{ items: [{ type: 'pdf', src: 'media/x.pdf' }] }] });
  assert.equal(b.version, 3);
  assert.deepEqual(b.tabs[0].items[0].highlights, []);
});

test('a v2 board (rect highlights) loads as version 3 with those highlights dropped, not broken (D-22)', () => {
  const v2 = {
    version: 2, railSide: 'right', currentTab: 0,
    tabs: [{ id: 't1', name: 'Tab 1', camera: { x: 0, y: 0, scale: 1 },
      items: [{ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100, page: 1,
        highlights: [{ id: 'h1', page: 1, color: '#ff3b30', rects: [[10, 20, 30, 12]] }] }], strokes: [] }],
  };
  const b = normalize(v2);
  assert.equal(b.version, 3);
  assert.deepEqual(b.tabs[0].items[0].highlights, [], 'v2 rects cannot become viewer annotations');
});

test('v3 highlights round-trip through serialize → normalize with every field intact', () => {
  const b = normalize(emptyBoard());
  b.tabs[0].items.push(normalizeItem({ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100, page: 1, highlights: [HL, { ...HL, id: 'hl_2', pageIndex: 2 }] }));
  const back = normalize(JSON.parse(serialize(b)));
  assert.equal(back.version, 3);
  const pdf = back.tabs[0].items.find((it) => it.id === 'p');
  assert.equal(pdf.highlights.length, 2);
  assert.deepEqual(pdf.highlights[0], HL);
  assert.equal(pdf.highlights[1].pageIndex, 2);
});

test('a colour is stored as the viewer emits it — [r,g,b] 0..255 integers — and round-trips untouched', () => {
  // HighlightEditor.deserialize() feeds each component to Util.makeHexColor(r, g, b), which
  // indexes a hex table by INTEGER. A divided colour like [1, 1, 0.6] becomes #010100
  // (near-black, and no swatch in the picker matches it). Never rescale.
  const [item] = [normalizeItem({ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100, highlights: [{ ...HL, color: [255, 255, 152] }] })];
  assert.deepEqual(item.highlights[0].color, [255, 255, 152]);
  const back = normalize(JSON.parse(serialize(normalize({ ...emptyBoard(), tabs: [{ ...emptyBoard().tabs[0], items: [item] }] }))));
  assert.deepEqual(back.tabs[0].items[0].highlights[0].color, [255, 255, 152]);
});

test('a colour divided by 255 (boards saved by the first v3 build) is repaired, so a duplicate is not near-black', () => {
  // Exactly the reported bug: the first v3 build stored the viewer's [255,255,153] as
  // [1,1,0.6]. Distinguishable from real 0..255 data because every component is <= 1 and at
  // least one is fractional (a real highlight is never [0,0,0]).
  const [item] = [normalizeItem({ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100, highlights: [{ ...HL, id: 'a', color: [1, 1, 0.6] }, { ...HL, id: 'b', color: [0.23, 0.49, 0.81] }] })];
  assert.deepEqual(item.highlights[0].color, [255, 255, 153]);
  assert.deepEqual(item.highlights[1].color, [59, 125, 207]);
});

test('a malformed colour falls back to a valid 0..255 swatch instead of near-black', () => {
  const [item] = [normalizeItem({ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100, highlights: [{ ...HL, color: 'yellow' }, { ...HL, id: 'b', color: [1, 2] }, { ...HL, id: 'c', color: [300, -5, 20] }] })];
  assert.deepEqual(item.highlights[0].color, [255, 58, 48]);
  assert.deepEqual(item.highlights[1].color, [255, 58, 48]);
  assert.deepEqual(item.highlights[2].color, [255, 0, 20]);
});

test('a PDF item with no highlights serialises without a highlights key (v1-shaped output)', () => {
  const b = normalize(emptyBoard());
  b.tabs[0].items.push(normalizeItem({ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100 }));
  const raw = JSON.parse(serialize(b));
  assert.equal('highlights' in raw.tabs[0].items[0], false);
  assert.equal(raw.version, 3);
});

test('normalize drops malformed highlights but keeps the good ones and never throws', () => {
  const [item] = [normalizeItem({
    id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100,
    highlights: [
      HL,                                                        // good
      { ...HL, id: 'bad-quads', quadPoints: [1, 2, 3] },        // not a multiple of 8
      { ...HL, id: 'nan-quads', quadPoints: [NaN, 0, 0, 0, 0, 0, 0, 0] },
      { ...HL, id: 'no-rect', rect: 'nope' },
      { id: 'v2-shape', page: 1, color: '#ff3b30', rects: [[1, 2, 3, 4]] }, // a real v2 highlight (no quadPoints) → dropped (D-22)
      null,
      { quadPoints: QUADS, rect: [0, 0, 1, 1] },                // no id/colour → generated id, default colour
    ],
  })];
  const ids = item.highlights.map((h) => h.id);
  assert.equal(ids[0], 'hl_1');
  assert.equal(ids.length, 2, 'only the two well-formed survive');
  assert.ok(ids[1].startsWith('hl_'), 'a highlight without an id gets a generated one');
  assert.deepEqual(item.highlights[1].color, [255, 58, 48]);
  assert.deepEqual(item.highlights[1].outlines, []);
});

// ---------- board.json is pretty-printed for people and agents ----------

test('serialize() writes multi-line, 2-space-indented JSON', () => {
  const text = serialize(emptyBoard());
  assert.ok(text.startsWith('{\n  "version": 3,\n'), 'top level is indented by two spaces');
  assert.ok(text.split('\n').length > 5, 'not one line');
  assert.ok(!text.includes('\n\n'), 'no blank lines');
});

test('a stroke keeps its flat points array on ONE line, however long', () => {
  const b = normalize(emptyBoard());
  const points = Array.from({ length: 1200 }, (_, i) => +(i * 0.37).toFixed(2)); // a 600-point freehand
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#ff3b30', width: 4, points });
  const text = serialize(b);
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes('"points": ['));
  assert.ok(at >= 0, 'points key present');
  assert.ok(lines[at].trim().startsWith('"points": [') && lines[at].trim().endsWith('],') || lines[at].trim().endsWith(']'), 'the whole array is on the points line');
  assert.ok(lines.length < 30, 'a 600-point stroke is not 1,200 lines (have ' + lines.length + ')');
});

test('a highlight quadPoints and rgb triple stay inline', () => {
  const b = normalize(emptyBoard());
  b.tabs[0].items.push(normalizeItem({ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100, highlights: [HL] }));
  const text = serialize(b);
  assert.ok(/"color": \[255, 255, 153\]/.test(text), 'rgb triple inline');
  assert.ok(/"quadPoints": \[71\.96, 716\.85,/.test(text), 'quadPoints inline');
});

test('small objects stay on one line; big ones are expanded', () => {
  assert.equal(prettyJson({ a: 1, b: [1, 2] }), '{"a":1,"b":[1,2]}');
  // The inline decision is made on each value independently of its parent: a small object is
  // inline wherever it appears. (A top-level object that is itself small is just one line.)
  assert.equal(prettyJson({ camera: { x: 0, y: 0, scale: 1 } }), '{"camera":{"x":0,"y":0,"scale":1}}');
  const big = { tab: { id: 't1', camera: { x: 0, y: 0, scale: 1 }, name: 'x'.repeat(80) } };
  assert.equal(prettyJson(big), '{\n  "tab": {\n    "id": "t1",\n    "camera": {"x":0,"y":0,"scale":1},\n    "name": "' + 'x'.repeat(80) + '"\n  }\n}');
  assert.equal(prettyJson([]), '[]');
  assert.equal(prettyJson({}), '{}');
  // strings are escaped by JSON.stringify (the compact form), never by hand
  assert.equal(prettyJson({ a: null, b: 'x"y', c: true }), JSON.stringify({ a: null, b: 'x"y', c: true }));
});

test('serialize() round-trips exactly: JSON.parse gives back the identical board', () => {
  const b = normalize(emptyBoard());
  b.tabs[0].strokes.push({ id: 's', tool: 'freehand', color: '#ff3b30', width: 4, points: [1.5, 2, 3, 4] });
  b.tabs[0].strokes.push({ id: 's2', tool: 'line', color: '#00ff00', width: 2, points: [10, 20, 30, 40] });
  b.tabs[0].items.push(normalizeItem({ id: 'p', type: 'pdf', src: 'media/a.pdf', w: 100, h: 100, highlights: [HL] }));
  b.tabs[0].items.push(normalizeItem({ id: 'v', type: 'video', src: 'media/v.mp4', w: 320, h: 200, start: 1.5, end: 12 }));
  const once = JSON.parse(serialize(b));
  assert.deepEqual(once, JSON.parse(JSON.stringify(once)), 'the parsed board re-serialises to the same JSON');
  assert.deepEqual(once, JSON.parse(serialize(normalize(once))), 'normalize → serialize is stable');
  assert.equal(once.tabs[0].items.find((i) => i.id === 'p').highlights[0].quadPoints.length, 8);
});

// ---------- theme + mode (optional v3 fields; old boards load dark + system) ----------

test('an old board with no theme/mode loads Sonokai + system (backward compatible)', () => {
  // The default is named for its palette, not its mode. Boards saved before the rename hold
  // 'dark' / 'light'; Themes.get() resolves those (see themes.test.mjs) and main.js writes
  // the resolved id back on the next save.
  const b = normalize({ version: 3, railSide: 'right', tabs: [{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items: [], strokes: [] }] });
  assert.equal(b.theme, 'sonokai');
  assert.equal(b.mode, 'system');
  const n = normalize(null);
  assert.equal(n.theme, 'sonokai');
  assert.equal(n.mode, 'system');
  // a legacy id is preserved verbatim by the model (resolution is Themes' job, not the model's)
  assert.equal(normalize({ theme: 'dark', tabs: [{ name: 'T' }] }).theme, 'dark');
  assert.equal(normalize({ theme: 'light', tabs: [{ name: 'T' }] }).theme, 'light');
  const e = emptyBoard();
  assert.equal(e.theme, 'sonokai');
  assert.equal(e.mode, 'system');
});

test('a saved theme and mode are preserved; each valid mode round-trips', () => {
  for (const mode of ['light', 'dark', 'system']) {
    const b = normalize({ theme: 'sepia', mode, tabs: [{ name: 'T' }] });
    assert.equal(b.theme, 'sepia', mode);
    assert.equal(b.mode, mode, mode);
    const back = normalize(JSON.parse(serialize(b)));
    assert.equal(back.theme, 'sepia');
    assert.equal(back.mode, mode);
  }
});

test('a junk mode falls back to system; an empty/non-string theme falls back to the default (sonokai)', () => {
  assert.equal(normalize({ mode: 'neon', tabs: [{ name: 'T' }] }).mode, 'system');
  assert.equal(normalize({ mode: 3, tabs: [{ name: 'T' }] }).mode, 'system');
  assert.equal(normalize({ mode: '', tabs: [{ name: 'T' }] }).mode, 'system');
  assert.equal(normalize({ theme: '', tabs: [{ name: 'T' }] }).theme, 'sonokai');
  assert.equal(normalize({ theme: 42, tabs: [{ name: 'T' }] }).theme, 'sonokai');
});

test('serialize writes theme and mode as persisted fields', () => {
  const raw = JSON.parse(serialize(normalize({ theme: 'light', mode: 'light', tabs: [{ name: 'T' }] })));
  assert.equal(raw.theme, 'light');
  assert.equal(raw.mode, 'light');
});

// ---------- new item types: markdown + text ----------

test('ITEM_TYPES includes markdown and text; both normalise as plain src + geometry items', () => {
  assert.ok(ITEM_TYPES.includes('markdown'));
  assert.ok(ITEM_TYPES.includes('text'));
  const m = normalizeItem({ type: 'markdown', src: 'media/notes.md', x: 1, y: 2, w: 640, h: 800 });
  assert.equal(m.type, 'markdown');
  assert.equal(m.src, 'media/notes.md');
  assert.equal(m.w, 640);
  assert.equal('highlights' in m, false);
  const t = normalizeItem({ type: 'text', src: 'media/main.py' });
  assert.equal(t.type, 'text');
  assert.equal(t.w, 100);
  // a raw literal without w/h still normalises (and clamps to the minimum)
  assert.equal(normalizeItem({ type: 'text', src: 'media/a.txt', w: -5 }).w, 1);
});
