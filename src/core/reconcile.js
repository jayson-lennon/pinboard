// Bringing a live model up to date with a board that arrived from elsewhere.
//
// The board slice, the draw slice, every undo entry and the camera all hold references to
// the model's own objects — an item, a tab, its strokes array. Replacing the board with the
// new one (store.board = normalize(arrived)) would leave every one of those pointing at data
// nothing shows any more. So a received board is merged INTO the objects already held: an
// object that is still there keeps its identity and has its fields rewritten, one that is
// new is built, one that is gone is dropped. Arrays are reconciled by position, so a tab
// inserted ahead of another moves that other without replacing it.
//
// Pure: no DOM, no events, no store. The caller emits once the model is up to date.
//
import { normalize } from './state.js';

// What is merged is what `normalize` would produce from the same input, so a follower's
// model is the leader's board read through the same rules the leader loaded it with — a
// junk field falls back the same way on both, and an unknown item type is dropped on both.

// Rewrite `target` in place so it holds exactly the fields of `source`, and nothing else.
// Own enumerable fields only: a field a view hung on the object (an underscored transient,
// such as an item's `_stripJob`) is not model state and is left alone.
function rewrite(target, source) {
  for (const key of Object.keys(target)) {
    if (!(key in source) && !key.startsWith('_')) delete target[key];
  }
  Object.assign(target, source);
}

// Merge `next` into `current`, keeping every object in `current` that is still present.
// `keyOf` names an element (its id), and `merge` merges one element into the object kept.
// Returns the reconciled array: the SAME array object as `current`, reordered in place.
function reconcileArray(current, next, keyOf, merge) {
  const byKey = new Map();
  for (const item of current) {
    const key = keyOf(item);
    if (key != null) byKey.set(key, item);
  }
  const out = next.map((incoming) => {
    const existing = byKey.get(keyOf(incoming));
    return existing ? merge(existing, incoming) : incoming;
  });
  current.length = 0;
  current.push(...out);
  return current;
}

function mergeHighlight(target, source) {
  rewrite(target, source);
  return target;
}

function mergeItem(target, source) {
  // Highlights are their own keyed list inside an item: the pdf viewer holds annotation
  // objects by their id, so a highlight that survived is merged rather than swapped.
  const highlights = Array.isArray(target.highlights) && Array.isArray(source.highlights)
    ? reconcileArray(target.highlights, source.highlights, (h) => h.id, mergeHighlight)
    : source.highlights;
  rewrite(target, source);
  if (highlights) target.highlights = highlights;
  return target;
}

function mergeStroke(target, source) {
  // The points array is the one field a view mutates in place while a stroke is drawn; a
  // follower never draws, so it is simply replaced.
  rewrite(target, source);
  return target;
}

function mergeConnection(target, source) {
  rewrite(target, source);
  return target;
}

function mergeTab(target, source) {
  // Order matters: the nested lists are merged against the OLD item objects before the
  // tab's own fields are rewritten, because `source.items` is a fresh array and the merge
  // must pair each of its entries with the object already held under that id.
  const items = reconcileArray(target.items, source.items, (it) => it.id, mergeItem);
  const strokes = reconcileArray(target.strokes, source.strokes, (s) => s.id, mergeStroke);
  const connections = reconcileArray(target.connections ?? [], source.connections ?? [], (c) => c.id, mergeConnection);
  const camera = target.camera && typeof target.camera === 'object' ? Object.assign(target.camera, source.camera) : source.camera;
  rewrite(target, source);
  target.items = items;
  target.strokes = strokes;
  target.connections = connections;
  target.camera = camera;
  return target;
}

// Merge `arrived` — a board as it came off the wire, anything `normalize` accepts — into
// `board`, the live model. Returns `board`, the same object, holding the arrived content.
//
// `board` itself is rewritten in place; its `tabs` array is the same array, reconciled.
// Every tab object, item, stroke, connection, highlight and camera that survives keeps its
// identity, so anything holding a reference sees the new content.
export function reconcile(board, arrived) {
  const next = normalize(arrived);
  const tabs = reconcileArray(board.tabs, next.tabs, (t) => t.id, mergeTab);
  rewrite(board, next);
  board.tabs = tabs;
  return board;
}
