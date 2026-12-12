// The board's layers: the vocabulary every slice speaks about them.
//
// A LAYER is one sheet of the board. Every tab has the same two — the canvas, which is the
// recorded board, and the speaker notes layer above it — and every item, stroke and
// connection is on exactly one of them. A layer is its own thing: it has its own element on
// screen, its own stack of content, and it is shown or hidden as a whole. Nothing moves
// between layers after it is created.
//
// Here a layer is a pure VALUE — an id, a name, and the saved marker that puts a record on
// it. The element each layer owns is built from that value (layer-stack.js); what a layer
// means to the user is elsewhere (the notes slice for the speaker notes layer).
//
// Two facts are kept apart on purpose, because blending them is what once let a layer's
// content vanish on a toggle:
//   - WHICH layer a record is on is model state. It is the `notes: true` marker, saved last
//     and only when set, so a board with nothing on the speaker notes layer is byte for byte
//     what it was before the layer existed.
//   - WHICH layer is showing is screen state. It lives in exactly one place, the layer
//     stack, and is read from there by whoever gates input or creation. No slice keeps a
//     copy, and no view consults it to decide what to paint: every layer paints its own
//     content whatever is showing.

// The two layers, bottom to top. The order is the order they stack on screen.
export const CANVAS = Object.freeze({ id: 'canvas', name: 'Canvas', notes: false });
export const NOTES = Object.freeze({ id: 'notes', name: 'Speaker notes', notes: true });
export const LAYERS = Object.freeze([CANVAS, NOTES]);

// The layer a record (an item or a stroke) is on. Read strictly — only the boolean true
// counts — so junk in a hand-edited board (a string, a 1) loads on the canvas rather than
// hiding content a recording needs.
export function layerOf(record) {
  return record?.notes === true ? NOTES : CANVAS;
}

// The same record, on the given layer. The one way anything is PUT on a layer: at creation,
// by whichever route created it. The canvas is the absence of the marker, so a canvas record
// carries no field at all; a record already on the layer comes back as itself.
export function onLayer(layer, record) {
  if (!record) return record;
  if (layerOf(record) === layer) return record;
  return layer.notes ? { ...record, notes: true } : withoutNotes(record);
}

// A copy of the record with no layer marker: the canvas form. The original is never
// written to — a record that several views hold must not change under them.
function withoutNotes(record) {
  if (!('notes' in record)) return record;
  const copy = { ...record };
  delete copy.notes;
  return copy;
}

// The records of one layer, in their own order. What a hit-test, a sweep or a view is fed
// when it asks for a layer's content — never the whole tab with a flag beside it.
export function onLayers(layer, records) {
  return records.filter((r) => layerOf(r) === layer);
}

// The layer a CONNECTION is on. A connection stores no marker of its own: it has no
// content, no box, nothing a user would call "on a layer" — what puts it there is the two
// items it joins. So its layer is DERIVED, from them, and this is the only place it is: a
// caller that reached for layerOf() on a connection record would read a marker that is not
// there and be told, silently, that every line is on the canvas.
//
// Both ends must be on the same layer (the model drops one that straddles). An end that is
// missing, or a record that is not a connection, answers null: it is on no layer, and a
// caller must be able to tell that from "the canvas".
export function layerOfConnection(connection, items) {
  if (!connection || typeof connection.from !== 'string' || typeof connection.to !== 'string') return null;
  let from = null, to = null;
  for (const it of items) {
    if (it.id === connection.from) from = it;
    if (it.id === connection.to) to = it;
    if (from && to) break;
  }
  if (!from || !to) return null;
  const layer = layerOf(from);
  return layerOf(to) === layer ? layer : null;
}

// The connections of one layer: those whose two items are both on it. A connection belongs
// to one layer alone, so one that straddles is on neither.
export function connectionsOn(layer, connections, items) {
  const ids = new Set(onLayers(layer, items).map((it) => it.id));
  return connections.filter((c) => ids.has(c.from) && ids.has(c.to));
}
