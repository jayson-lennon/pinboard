// The shell's tab rules, pure: the arithmetic behind the tab rail's actions. Tabs (tabs.js)
// owns the DOM; every index and name it computes comes from here so it is testable in Node.
// Imports nothing but core.
import { makeTab } from '../core/state.js';

// The index a new tab goes to: right after the current one.
export const insertIndex = (board) => board.currentTab + 1;

// The name a new tab gets: "Tab <count + 1>", where count is how many exist right now.
export const nextTabName = (board) => `Tab ${board.tabs.length + 1}`;

// Insert a new tab after the current one. Mutates and returns the board.
export function insertTab(board) {
  board.tabs.splice(insertIndex(board), 0, makeTab(nextTabName(board)));
  return board;
}

// Where a tab dropped onto tab `i` lands: its top half means before it, its bottom half
// after. The dragged tab is removed first, which shifts every later index down by one —
// hence the correction. Returns `from` unchanged for a no-op drop.
export function dropIndex(from, i, before) {
  let to = i + (before ? 0 : 1);
  if (from < to) to -= 1;
  return to;
}

// Move tab `from` to index `to`, keeping the CURRENT tab current. Mutates and returns the board.
export function moveTab(board, from, to) {
  const current = board.tabs[board.currentTab];
  const [t] = board.tabs.splice(from, 1);
  board.tabs.splice(to, 0, t);
  board.currentTab = board.tabs.indexOf(current);
  return board;
}

// "<name> (copy)" when free; otherwise "<name> (copy) 2", "<name> (copy) 3"… — the
// number is appended to the whole base, so the second copy of A is "A (copy) 2".
export function uniqueTabName(board, base) {
  const names = new Set(board.tabs.map((t) => t.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}
