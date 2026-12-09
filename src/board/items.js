// Item operations on the model: add, delete, duplicate, nudge, reorder. Pure with respect
// to the DOM — they take the store (and the board's selection) and return what happened;
// the board re-renders from the store afterwards. Each op records one history entry
// ({ label, undo(), redo() } closures over the model — never DOM).
import { uid } from '../core/state.js';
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

export function reorder(store, id, dir) {
  const items = store.tab.items;
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return false;
  const j = i + dir;
  if (j < 0 || j >= items.length) return false;
  [items[i], items[j]] = [items[j], items[i]];
  store.history.push({ label: 'z-order', undo: () => { [items[i], items[j]] = [items[j], items[i]]; }, redo: () => { [items[i], items[j]] = [items[j], items[i]]; } });
  return true;
}
