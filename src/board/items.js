// Item operations on the model: add, delete, duplicate, nudge, reorder. Pure with respect
// to the DOM — they take the store (and the board's selection) and return what happened;
// the board re-renders from the store afterwards. Each op records one history entry
// ({ label, undo(), redo() } closures over the model — never DOM).
import { uid } from '../core/state.js';
import { layerOf } from '../core/layers.js';
import { detachItems, reattach } from '../core/links.js';
import { freshCopy } from '../items/index.js';

export function add(store, item) {
  item.id = item.id || uid('it');
  store.tab.items.push(item);
  store.history.push({
    label: 'add item',
    undo: () => { const i = store.tab.items.indexOf(item); if (i >= 0) store.tab.items.splice(i, 1); },
    redo: () => { store.tab.items.push(item); },
  });
  return item;
}

export function remove(store, ids) {
  const items = store.tab.items;
  const removed = items.filter((i) => ids.has(i.id));
  if (!removed.length) return [];
  // Any connection attached to a removed item goes in the SAME entry: a line to nothing must
  // not outlive the item it names, and one undo must reverse the whole gesture.
  const links = detachItems(store.tab, ids);
  store.history.push({
    label: 'delete',
    undo: () => { items.push(...removed); reattach(store.tab, links); },
    redo: () => { for (const r of removed) { const i = items.indexOf(r); if (i >= 0) items.splice(i, 1); } detachItems(store.tab, ids); },
  });
  for (const r of removed) { const i = items.indexOf(r); if (i >= 0) items.splice(i, 1); }
  return removed;
}

export function duplicate(store, ids) {
  const items = store.tab.items;
  const copies = [];
  for (const id of ids) {
    const it = items.find((i) => i.id === id);
    if (!it) continue;
    const c = freshCopy(it);
    c.x = it.x + 24; c.y = it.y + 24;
    items.push(c); copies.push(c);
  }
  if (!copies.length) return [];
  store.history.push({
    label: 'duplicate',
    undo: () => { for (const c of copies) { const i = items.indexOf(c); if (i >= 0) items.splice(i, 1); } },
    redo: () => { items.push(...copies); },
  });
  return copies;
}

export function nudge(store, ids, dx, dy) {
  const moved = store.tab.items.filter((i) => ids.has(i.id));
  if (!moved.length) return [];
  const before = moved.map((i) => ({ i, x: i.x, y: i.y }));
  for (const it of moved) { it.x += dx; it.y += dy; }
  store.history.push({
    label: 'nudge',
    undo: () => { for (const b of before) { b.i.x = b.x; b.i.y = b.y; } },
    redo: () => { for (const b of before) { b.i.x = b.x + dx; b.i.y = b.y + dy; } },
  });
  return moved;
}

// Move every selected item one z-level in `dir` (+1 forward, -1 backward), preserving the
// members' relative order, as ONE history entry. Each member swaps with its neighbour in
// the direction of travel, but never crosses another member — a selected item blocks the one
// behind it, so a contiguous block keeps its internal order instead of reversing.
//
// The members are visited topmost-first when moving forward and bottommost-first when
// moving backward: a member that has already moved must not be met again as its neighbour's
// blocker, which would spend the gesture pushing the same item twice.
export function reorder(store, ids, dir) {
  const items = store.tab.items;
  const selected = new Set(ids);
  const chosen = items
    .map((it, i) => ({ id: it.id, i }))
    .filter(({ id }) => selected.has(id));
  if (!chosen.length) return false;
  const step = dir > 0 ? 1 : -1;
  const order = step > 0 ? chosen.reverse() : chosen;
  const before = items.slice();
  let moved = false;
  for (const { id } of order) {
    const i = items.findIndex((x) => x.id === id);
    // The partner is the NEAREST item on the SAME layer in the step's direction. Only the
    // showing layer can be acted on, and an item's place in its own layer is the only order
    // that decides what covers what there — swapping with an item on the other layer would
    // move nothing the user can change — and would still push a history entry for a dead
    // keypress. Paint order is therefore an order within a layer, never across both.
    const layer = layerOf(items[i]);
    let j = i + step;
    while (j >= 0 && j < items.length && layerOf(items[j]) !== layer) j += step;
    if (i < 0 || j < 0 || j >= items.length) continue;
    if (selected.has(items[j].id)) continue;
    // Lift the item out and set it down at the partner's index. One formula for both
    // directions: everything between the two shifts one slot toward where it came from, so
    // the item ends up on the partner's far side and nothing else moves. (With an adjacent
    // partner this is exactly the old plain swap, which is what the tests above pin.)
    const [lifted] = items.splice(i, 1);
    items.splice(j, 0, lifted);
    moved = true;
  }
  if (!moved) return false;
  const after = items.slice();
  store.history.push({
    label: 'z-order',
    undo: () => { items.splice(0, items.length, ...before); },
    redo: () => { items.splice(0, items.length, ...after); },
  });
  return true;
}
