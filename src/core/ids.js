// Ids for everything persisted in board.json. A tiny, dependency-free module on purpose:
// item types need it (a duplicated PDF mints fresh highlight ids) and core/state.js needs
// it, and core/state.js imports the item registry — so uid must not live in state.js or the
// two would form an import cycle. Importing this module costs nothing and pulls nothing in.

let nextId = 1;
export function resetIds(n = 1) { nextId = n; }
export function uid(prefix = 'id') {
  nextId += 1;
  return `${prefix}_${nextId.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
