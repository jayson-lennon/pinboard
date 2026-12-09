// The pure link/unlink rule used by both the connections slice and the board's item
// deletion. Deleting an item must take every connection attached to it in the SAME undo
// entry, so the two removals are one command. This module names neither slice: it mutates
// the tab's arrays and returns the undo/redo closures, so the board can fold it into its own
// entry without importing the connections slice.
//
// It lives in core because both callers are slices and the host is their only edge.

// The connections attached to any of `ids`, as [{ connection, index }] in array order.
export function attached(connections, ids) {
  const set = ids instanceof Set ? ids : new Set(ids);
  const out = [];
  connections.forEach((c, index) => { if (set.has(c.from) || set.has(c.to)) out.push({ connection: c, index }); });
  return out;
}

// Remove every connection attached to an item in `ids`, returning { connection, index }
// pairs in array order. The caller owns the history entry; this only mutates the array.
// Removed highest-index-first so earlier removals never shift a later one.
export function detachItems(tab, ids) {
  const hit = attached(tab.connections ?? [], ids).sort((a, b) => b.index - a.index);
  const removed = [];
  for (const { connection } of hit) {
    // The index is recorded against the array as it is NOW; with removals descending it is
    // the index the undo re-inserts at once the earlier ones are back.
    const at = tab.connections.indexOf(connection);
    if (at < 0) continue;
    tab.connections.splice(at, 1);
    removed.unshift({ connection, index: at });
  }
  return removed;
}

// Put back what detachItems removed, ascending so each lands where it was taken from.
export function reattach(tab, removed) {
  for (const { connection, index } of removed) {
    tab.connections.splice(Math.min(index, tab.connections.length), 0, connection);
  }
}
