// Board layers as VALUES (core/layers.js): what a layer is, the two there are, and the pure
// questions the model and the views ask of one. No DOM — the tier that can observe a model
// fact for free. The marker's on-disk form (last key, junk on the canvas, byte-identical
// round-trip) is pinned beside the model, in layers-model.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANVAS, NOTES, LAYERS, layerOf, layerOfConnection, onLayer, onLayers, connectionsOn } from './layers.js';

const IMAGE = (id, extra = {}) => ({ id, type: 'image', src: '', x: 0, y: 0, w: 10, h: 10, rotation: 0, ...extra });

// ---------- what a layer is ----------

test('there are exactly two layers, the canvas beneath the speaker notes layer', () => {
  // Given the layer list the vocabulary exports.
  // When it is read.
  // Then it is the canvas first and the speaker notes layer above it, and nothing else.
  assert.deepEqual(LAYERS.map((l) => l.id), ['canvas', 'notes']);
  assert.equal(LAYERS[0], CANVAS);
  assert.equal(LAYERS[1], NOTES);
});

test('a layer value cannot be edited at run time', () => {
  // Given every layer value.
  for (const layer of [...LAYERS, CANVAS, NOTES]) {
    // When its frozenness is asked.
    // Then it is frozen — a layer is a constant, not a bag of state anyone may write to.
    assert.equal(Object.isFrozen(layer), true, layer.id);
  }
});

test('the canvas is stored as the absence of a marker and the speaker notes layer as notes true', () => {
  // Given both layer values.
  // When each one's marker is read.
  // Then the canvas carries none, and the speaker notes layer's is the boolean true — the one
  // value the model reads strictly, so nothing else can put a record on that layer by accident.
  assert.equal(CANVAS.notes, false);
  assert.equal(NOTES.notes, true);
});

// ---------- placing a record on a layer ----------

test('onLayer puts a record on the speaker notes layer with a copy, leaving the original alone', () => {
  // Given a plain item record.
  const item = IMAGE('a');
  // When it is placed on the speaker notes layer.
  const out = onLayer(NOTES, item);
  // Then the copy is a different object that carries the marker, and the original is untouched.
  assert.notEqual(out, item);
  assert.equal(layerOf(out), NOTES);
  assert.equal(item.notes, undefined);
});

test('onLayer puts a record on the canvas by leaving it exactly as it is', () => {
  // Given a record on the speaker notes layer.
  const on = onLayer(NOTES, IMAGE('a'));
  // When it is placed on the canvas.
  const out = onLayer(CANVAS, on);
  // Then the copy carries no marker at all, and the original still does.
  assert.equal('notes' in out, false);
  assert.equal(layerOf(out), CANVAS);
  assert.equal(layerOf(on), NOTES);
});

test('onLayer leaves a canvas record that is already on the canvas as the same object', () => {
  // Given a record with no marker.
  const item = IMAGE('a');
  // When it is placed on the canvas.
  const out = onLayer(CANVAS, item);
  // Then it is the very same object: creating on the canvas copies nothing.
  assert.equal(out, item);
});

test('layerOf answers the canvas for a canvas record, for junk, and for nothing', () => {
  // Given a canvas record, one flagged with junk, and no record at all.
  const records = [IMAGE('a'), IMAGE('b', { notes: 'yes' }), IMAGE('c', { notes: 1 }), null, undefined];
  // When each is asked which layer it is on.
  // Then each is on the canvas.
  for (const r of records) assert.equal(layerOf(r), CANVAS);
});

test('onLayers splits the records of a tab into each layer\'s own', () => {
  // Given a tab's items with two on the canvas and two on the speaker notes layer.
  const items = [IMAGE('a'), IMAGE('b', { notes: true }), IMAGE('c'), IMAGE('d', { notes: true })];
  // When each layer is asked for its own.
  // Then each answers its own records, in their shared order.
  assert.deepEqual(onLayers(CANVAS, items).map((i) => i.id), ['a', 'c']);
  assert.deepEqual(onLayers(NOTES, items).map((i) => i.id), ['b', 'd']);
});

test('a connection is on the layer of the items it joins', () => {
  // Given two canvas items and a line between them, and the same for the speaker notes layer.
  const items = [IMAGE('c1'), IMAGE('c2'), IMAGE('n1', { notes: true }), IMAGE('n2', { notes: true })];
  const c = { id: 'cc', from: 'c1', to: 'c2' }, n = { id: 'nn', from: 'n1', to: 'n2' };
  // When each layer is asked for its own lines.
  // Then each answers only its own.
  assert.deepEqual(connectionsOn(CANVAS, [c, n], items), [c]);
  assert.deepEqual(connectionsOn(NOTES, [c, n], items), [n]);
});

test('a connection that straddles the layers belongs to neither', () => {
  // Given a line from a canvas item to a notes item.
  const items = [IMAGE('c1'), IMAGE('n1', { notes: true })];
  const bad = { id: 'x', from: 'c1', to: 'n2' };
  // When each layer is asked for its lines.
  // Then neither answers it: a line is on a layer only when BOTH its ends are.
  assert.deepEqual(connectionsOn(CANVAS, [bad], items), []);
  assert.deepEqual(connectionsOn(NOTES, [bad], items), []);
});

test('a connection is on the layer of the items it joins — read off THEM, never off itself', () => {
  // Given one line between two canvas items and one between two notes items.
  const items = [IMAGE('c1'), IMAGE('c2'), IMAGE('n1', { notes: true }), IMAGE('n2', { notes: true })];
  const c = { id: 'cc', from: 'c1', to: 'c2' }, n = { id: 'nn', from: 'n1', to: 'n2' };
  // When each line is asked which layer it is on.
  // Then each answers its endpoints' layer — and neither record carries a marker of its own.
  assert.equal(layerOfConnection(c, items), CANVAS);
  assert.equal(layerOfConnection(n, items), NOTES);
  assert.equal('notes' in n, false);
});

test('a connection with one end missing, or on the other layer, is on NO layer', () => {
  // Given a line whose far end is not on the tab, and one that straddles the layers.
  const items = [IMAGE('c1'), IMAGE('n1', { notes: true })];
  // When each is asked which layer it is on.
  // Then each answers null — not the canvas: "nowhere" must not read as "the default layer".
  assert.equal(layerOfConnection({ from: 'c1', to: 'gone' }, items), null);
  assert.equal(layerOfConnection({ from: 'c1', to: 'n1' }, items), null);
  // And so does no connection at all.
  assert.equal(layerOfConnection(null, items), null);
});

test('a connection answers the same layer whether asked before or after its items are moved', () => {
  // A guard against the trap this function exists for: the layer is not cached on the line.
  // Given a line between two canvas items.
  const items = [IMAGE('c1'), IMAGE('c2')];
  const c = { from: 'c1', to: 'c2' };
  // When it is asked, then its items are moved to the speaker notes layer and it is asked again.
  const before = layerOfConnection(c, items);
  const moved = items.map((it) => ({ ...it, notes: true }));
  // Then the answer follows the items: it was the canvas and is now the speaker notes layer.
  assert.equal(before, CANVAS);
  assert.equal(layerOfConnection(c, moved), NOTES);
});
