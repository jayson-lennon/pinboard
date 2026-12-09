// Connections on the model: add, remove, and a style change. Pure over the tab — no DOM;
// the view re-renders itself from the model afterwards. Each change is ONE history entry, so
// an undo restores exactly what the gesture changed. Item deletion is not here: the board
// folds core/links.detachItems into its own `delete` entry so a line to nothing cannot
// outlive the item and one undo reverses both.
import { CONNECTION_ARROWS, DEFAULT_CONNECTION_WIDTH, normalizeConnection } from '../core/state.js';

// Add one connection between two items on the current tab. Both ids must name items on the
// tab (the caller has already checked they differ); the record is normalised, so a junk
// field is repaired rather than stored. ONE history entry: undo removes it, redo puts it
// back at the end.
export function add(store, from, to) {
  const tab = store.tab;
  if (from === to) return null;
  const ids = new Set(tab.items.map((i) => i.id));
  if (!ids.has(from) || !ids.has(to)) return null;
  const connection = normalizeConnection({ from, to });
  if (!connection) return null;
  tab.connections.push(connection);
  store.history.push({
    label: 'connect',
    undo: () => { const i = tab.connections.indexOf(connection); if (i >= 0) tab.connections.splice(i, 1); },
    redo: () => { tab.connections.push(connection); },
  });
  return connection;
}

// Remove one connection by id. ONE history entry: undo re-inserts it at its old index,
// redo takes it out again.
export function remove(store, id) {
  const list = store.tab.connections;
  const index = list.findIndex((c) => c.id === id);
  if (index < 0) return false;
  const [connection] = list.splice(index, 1);
  store.history.push({
    label: 'disconnect',
    undo: () => { list.splice(Math.min(index, list.length), 0, connection); },
    redo: () => { const i = list.indexOf(connection); if (i >= 0) list.splice(i, 1); },
  });
  return true;
}

// Apply one control change to a connection as a single history entry. `field` is 'arrow',
// 'color' or 'width'; `value` is the new value, or null for the default (the field is then
// deleted, so a connection back at its default writes no key). One entry per user gesture.
export function style(store, id, field, value) {
  const connection = store.tab.connections.find((c) => c.id === id);
  if (!connection) return false;
  if (!['arrow', 'color', 'width'].includes(field)) return false;
  if (field === 'arrow') {
    if (value != null && !CONNECTION_ARROWS.includes(value)) return false;
    if (value === 'none') value = null;
  }
  if (field === 'width' && value != null) {
    const n = Number(value);
    if (!Number.isFinite(n)) return false;
    value = Math.max(1, Math.min(24, n));
    if (value === DEFAULT_CONNECTION_WIDTH) value = null;
  }
  if (field === 'color' && value != null && !/^#[0-9a-f]{6}$/i.test(value)) return false;
  const before = connection[field] ?? null;
  const after = value ?? null;
  if (before === after) return false;
  const height = field === 'width' ? (v) => v ?? DEFAULT_CONNECTION_WIDTH : (v) => v;
  const apply = (v) => {
    const set = height(v ?? null);
    if (set == null || set === DEFAULT_CONNECTION_WIDTH) delete connection[field];
    else connection[field] = set;
  };
  store.history.push({ label: 'connection', undo: () => apply(before), redo: () => apply(after) });
  apply(after);
  return true;
}
