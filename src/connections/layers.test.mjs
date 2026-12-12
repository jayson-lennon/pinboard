// The partition of a tab's connections between its two board layers. Pure over the model:
// which lines belong to the canvas and which to the speaker notes layer, with nothing on
// both and nothing left over. No DOM — the tier that can observe a model fact for free.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANVAS, NOTES, layerOf } from '../core/layers.js';
import { connectionsAmong } from './geometry.js';

// A board holding two canvas items (a, b), two notes items (x, y) and the four connections
// the pairs allow.
const board = () => ({
  items: [
    { id: 'a' }, { id: 'b' },
    { id: 'x', notes: true }, { id: 'y', notes: true },
  ],
  connections: [
    { id: 'ab', from: 'a', to: 'b' },
    { id: 'ax', from: 'a', to: 'x' },
    { id: 'xy', from: 'x', to: 'y' },
    { id: 'dead', from: 'a', to: 'gone' },
  ],
});
const ofLayer = (b, layer) => connectionsAmong(b.connections, b.items.filter((it) => layerOf(it) === layer));
const ids = (list) => list.map((c) => c.id);

test('a layer holds the connections whose two items are both on it', () => {
  // Given a board with items and connections on both layers.
  const b = board();

  // When each layer's connections are taken.
  const canvas = ofLayer(b, CANVAS), notes = ofLayer(b, NOTES);

  // Then the canvas holds the canvas pair and the notes layer the notes pair, and neither
  // holds a line with one end on the other layer.
  assert.deepEqual(ids(canvas), ['ab']);
  assert.deepEqual(ids(notes), ['xy']);
});

test('the two layers never share a connection, and a straddling one is on neither', () => {
  // Given a board with a connection between an item on each layer.
  const b = board();

  // When both layers' connections are taken and compared.
  const canvas = ofLayer(b, CANVAS), notes = ofLayer(b, NOTES);

  // Then no connection is on both, and the straddling line is on neither.
  const shared = canvas.filter((c) => notes.includes(c));
  assert.deepEqual(shared, []);
  assert.equal([...canvas, ...notes].some((c) => c.id === 'ax'), false);
});

test('a layer with no items has no connections, whatever the tab holds', () => {
  // Given a board whose connections all name items on the other layer.
  const b = { items: [{ id: 'x', notes: true }, { id: 'y', notes: true }], connections: [{ id: 'xy', from: 'x', to: 'y' }] };

  // When the canvas layer's connections are taken.
  const canvas = ofLayer(b, CANVAS);

  // Then it holds none.
  assert.deepEqual(canvas, []);
});
