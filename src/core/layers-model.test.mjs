// The speaker notes layer's marker on the pure model: every item and stroke is on exactly one
// of a tab's two layers (core/layers.js), that the marker is written only when set, and that a board
// with nothing on the speaker notes layer is byte-identical to one saved before the layer
// existed. No DOM, no board — the tier that can observe a model fact for free.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History, makeTab, normalize, normalizeItem, normalizeStroke, serialize } from './state.js';
import { CANVAS, NOTES, layerOf, onLayer } from './layers.js';
import { freshCopy, types } from '../items/index.js';

// An image item on the canvas, as the app writes it.
const IMAGE = { id: 'a', type: 'image', src: 'pins/checker.png', x: 10, y: 20, w: 320, h: 240, rotation: 0 };
// A freehand stroke on the canvas, as the draw slice commits it.
const STROKE = { id: 's', tool: 'freehand', color: '#ff3b30', width: 4, points: [0, 0, 10, 10, 20, 5] };

// ---------- the flag ----------

test('onLayer puts a record on a layer by giving it that layer\'s marker', () => {
  // Given a plain item record.
  const item = { ...IMAGE };
  // When it is placed on the speaker notes layer.
  const out = onLayer(NOTES, item);
  // Then the copy carries the flag, and the original is untouched.
  assert.equal(layerOf(out), NOTES);
  assert.equal(out.notes, true);
  assert.equal(item.notes, undefined);
});

test('onLayer returns a record already on the layer as itself', () => {
  // Given a record that is already on the speaker notes layer.
  const on = onLayer(NOTES, { ...IMAGE });
  // When it is placed on the layer again.
  const out = onLayer(NOTES, on);
  // Then it is the very same object, with no second flag.
  assert.equal(out, on);
  assert.deepEqual(Object.keys(out).filter((k) => k === 'notes'), ['notes']);
});

test('layerOf answers the canvas for a canvas record, for junk, and for nothing', () => {
  // Given a canvas record, one flagged with junk, and no record at all.
  const junk = { ...IMAGE, notes: 'yes' };
  // When each is asked which layer it is on.
  const answers = [IMAGE, junk, { ...IMAGE, notes: 1 }, null, undefined].map((r) => layerOf(r) === CANVAS);
  // Then each is on the canvas.
  assert.deepEqual(answers, [true, true, true, true, true]);
});

// ---------- load: strict read, last key ----------

test('normalizeItem keeps an item on the speaker notes layer, with the flag as its last key', () => {
  // Given an item record that says it is on the speaker notes layer.
  const raw = { ...IMAGE, notes: true };
  // When it is loaded.
  const item = normalizeItem(raw);
  // Then it is on that layer, and the flag is written after every other field.
  assert.equal(layerOf(item), NOTES);
  assert.equal(Object.keys(item).at(-1), 'notes');
});

test('normalizeItem loads an item with a junk layer flag on the canvas', () => {
  // Given item records whose layer flag is a string, a 1 and false.
  const junk = [{ ...IMAGE, notes: 'true' }, { ...IMAGE, notes: 1 }, { ...IMAGE, notes: false }];
  // When each is loaded.
  const out = junk.map((r) => normalizeItem(r));
  // Then none is on the speaker notes layer, and none carries the key at all.
  for (const it of out) { assert.equal(layerOf(it), CANVAS); assert.equal('notes' in it, false); }
});

test('normalizeStroke keeps a stroke on the speaker notes layer, with the flag as its last key', () => {
  // Given a stroke that says it is on the speaker notes layer.
  const raw = { ...STROKE, notes: true };
  // When it is loaded.
  const stroke = normalizeStroke(raw);
  // Then it is on that layer, and the flag is written after every other field.
  assert.equal(layerOf(stroke), NOTES);
  assert.equal(Object.keys(stroke).at(-1), 'notes');
});

test('normalizeStroke loads a stroke with a junk layer flag on the canvas', () => {
  // Given strokes whose layer flag is a string and a 1.
  const junk = [{ ...STROKE, notes: 'true' }, { ...STROKE, notes: 1 }];
  // When each is loaded.
  const out = junk.map((r) => normalizeStroke(r));
  // Then none is on the speaker notes layer, and none carries the key at all.
  for (const s of out) { assert.equal(layerOf(s), CANVAS); assert.equal('notes' in s, false); }
});

test('normalize keeps each layer\'s content on its own layer and drops nothing else', () => {
  // Given a tab holding a canvas image, a notes image, a canvas stroke and a notes stroke.
  const b = normalize({ tabs: [{ name: 'T', items: [{ ...IMAGE }, { ...IMAGE, id: 'b', notes: true }], strokes: [STROKE, { ...STROKE, id: 't', notes: true }] }] });
  // When the tab is read back.
  const t = b.tabs[0];
  // Then all four are there: two on the canvas and two on the speaker notes layer.
  assert.equal(t.items.length, 2);
  assert.equal(t.strokes.length, 2);
  assert.deepEqual(t.items.map(layerOf), [CANVAS, NOTES]);
  assert.deepEqual(t.strokes.map(layerOf), [CANVAS, NOTES]);
});

// ---------- save: written only when set, byte-identical otherwise ----------

test('serialize writes the layer flag on an item and on a stroke, each as the last key', () => {
  // Given a board holding a notes image and a notes stroke.
  const b = normalize({ tabs: [{ name: 'T', items: [{ ...IMAGE, notes: true }], strokes: [{ ...STROKE, notes: true }] }] });
  // When it is written out and read back as plain data.
  const tab = JSON.parse(serialize(b)).tabs[0];
  // Then both carry the flag, as the final key of each record.
  assert.deepEqual(Object.keys(tab.items[0]).at(-1), 'notes');
  assert.deepEqual(Object.keys(tab.strokes[0]).at(-1), 'notes');
  assert.equal(tab.items[0].notes, true);
  assert.equal(tab.strokes[0].notes, true);
});

test('a canvas item and a canvas stroke write no layer key at all', () => {
  // Given a board whose every item and stroke is on the canvas.
  const b = normalize({ tabs: [{ name: 'T', items: [IMAGE], strokes: [STROKE] }] });
  // When it is written out.
  const text = serialize(b);
  // Then the word notes appears nowhere in it.
  assert.equal(/notes/.test(text), false);
});

test('a flagged record round-trips byte-identically through load and save', () => {
  // Given a board with content on both layers, written out once.
  const b = normalize({ tabs: [{ name: 'T', items: [{ ...IMAGE }, { ...IMAGE, id: 'b', notes: true }], strokes: [STROKE, { ...STROKE, id: 't', notes: true }] }] });
  const once = serialize(b);
  // When that text is loaded and written back.
  const twice = serialize(normalize(JSON.parse(once)));
  // Then every byte matches.
  assert.equal(twice, once);
});

test('the layer flag survives a tab duplicate through freshCopy', () => {
  // Given an image on the speaker notes layer and one on the canvas.
  const on = normalizeItem({ ...IMAGE, notes: true });
  const off = normalizeItem(IMAGE);
  // When each is copied, the way a tab duplicate copies it.
  const c1 = freshCopy(structuredClone(on));
  const c2 = freshCopy(structuredClone(off));
  // Then the copy is on its original's layer, with a new id.
  assert.equal(layerOf(c1), NOTES);
  assert.equal(layerOf(c2), CANVAS);
  assert.notEqual(c1.id, on.id);
});

// ---------- every type can be on the layer ----------

test('every registered item type carries the layer flag through load and save', () => {
  // Given one minimal record of each registered type, flagged for the notes layer.
  const records = types().map((t) => ({ id: `x_${t.type}`, type: t.type, src: '', notes: true }));
  // When each is loaded and written back.
  const out = records.map((r) => JSON.parse(serialize(normalize({ tabs: [{ items: [r] }] }))).tabs[0].items[0]);
  // Then every one is still on the speaker notes layer — no type's own fields clobber it.
  assert.equal(out.length, types().length);
  for (const it of out) assert.equal(layerOf(it), NOTES, it.type);
});

// ---------- history: undo and redo keep the layer ----------

test('undo and redo of an add put a notes item back on the notes layer', () => {
  // Given a tab and a history, with a notes item added through one entry.
  const tab = makeTab('T');
  const history = new History();
  const item = normalizeItem({ ...IMAGE, notes: true });
  history.push({ label: 'add item', undo: () => tab.items.splice(tab.items.indexOf(item), 1), redo: () => tab.items.push(item) });
  tab.items.push(item);
  // When the add is undone, then redone.
  history.undo();
  const afterUndo = tab.items.length;
  history.redo();
  // Then the item was gone and is back — on the speaker notes layer it was created on.
  assert.equal(afterUndo, 0);
  assert.equal(tab.items.length, 1);
  assert.equal(layerOf(tab.items[0]), NOTES);
});

test('undo and redo of a move leave a notes stroke on the notes layer', () => {
  // Given a notes stroke moved by one entry.
  const tab = makeTab('T');
  const history = new History();
  const stroke = normalizeStroke({ ...STROKE, notes: true });
  tab.strokes.push(stroke);
  const pts = stroke.points;
  const moved = pts.map((v, i) => v + (i % 2 === 0 ? 100 : 50));
  history.push({ label: 'move stroke', undo: () => { stroke.points = pts; }, redo: () => { stroke.points = moved; } });
  history.redo();
  // When the move is undone, then redone.
  history.undo();
  history.redo();
  // Then the stroke still carries its layer: history entries hold the same object.
  assert.equal(layerOf(stroke), NOTES);
  assert.deepEqual(stroke.points, moved);
});

// ---------- the old note type: no alias ----------

test('a board that says note loads without those items and keeps its other content', () => {
  // Given a board from before the rename: two note items, an image and a stroke.
  const old = {
    version: 3, railSide: 'right', railWidth: 200, theme: 'sonokai', mode: 'system', currentTab: 0,
    tabs: [{
      id: 't1', name: 'Show', camera: { x: 0, y: 0, scale: 1 },
      items: [
        { id: 'n1', type: 'note', src: '', x: 10, y: 10, w: 320, h: 48, rotation: 0, text: 'one', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
        { id: 'n2', type: 'note', src: '', x: 10, y: 100, w: 320, h: 48, rotation: 0, text: 'two', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
        IMAGE,
      ],
      strokes: [STROKE],
    }],
  };
  // When it is loaded.
  const out = normalize(old);
  // Then the notes are gone, and the image, the stroke and the tab are all still there.
  assert.deepEqual(out.tabs[0].items.map((i) => i.id), ['a']);
  assert.deepEqual(out.tabs[0].strokes.map((s) => s.id), ['s']);
  assert.equal(out.tabs[0].name, 'Show');
  // And the saved board no longer names the old type.
  assert.equal(/"note"/.test(serialize(out)), false);
});

test('the registry has no note type, so nothing can make one again', () => {
  // Given the type list the registry hands the model.
  // When it is searched for the old type id.
  const found = types().find((t) => t.type === 'note');
  // Then it is not there, and loading a record of that type yields nothing.
  assert.equal(found, undefined);
  assert.equal(normalizeItem({ id: 'n', type: 'note', src: '' }), null);
});
