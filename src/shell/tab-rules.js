// The shell's tab rules, pure: the arithmetic behind the tab rail's actions. Tabs (tabs.js)
// owns the DOM; every index and name it computes comes from here so it is testable in Node.
// Imports nothing but core.
import { makeTab, DEFAULT_LIMIT_MIN, clampLimit } from '../core/state.js';

// The index a new tab goes to: right after the current one.
export const insertIndex = (board) => board.currentTab + 1;

// The name a new tab gets: "Tab <count + 1>", where count is how many exist right now.
export const nextTabName = (board) => `Tab ${board.tabs.length + 1}`;

// Insert a new tab after the current one. Mutates and returns the board.
export function insertTab(board) {
  board.tabs.splice(insertIndex(board), 0, makeTab(nextTabName(board)));
  return board;
}

// A tab is empty exactly when it holds no items and no strokes.
export const isEmptyTab = (tab) => (tab?.items?.length ?? 0) === 0 && (tab?.strokes?.length ?? 0) === 0;

// What PageDown does from the current tab:
//   'next'   — enter the tab after it, empty or not;
//   'insert' — at the end of the rail with content here: create a tab after it and enter it;
//   'none'   — at the end with an empty tab: change nothing.
// An insert only ever happens at the end, so the rail can never grow two empty tabs in a row.
export function pageDownAction(board) {
  const i = board.currentTab;
  if (i + 1 < board.tabs.length) return 'next';
  return isEmptyTab(board.tabs[i]) ? 'none' : 'insert';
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

// ---------- tab timer ----------

// The timer colour a tab bar shows, as a CSS data-timer value. Three discrete steps — the user
// wants the stage decipherable at a glance from across the room, not a blend — keyed on the
// fraction of the tab's limit that has elapsed: 'green' under 70%, 'yellow' from there to the
// limit, 'red' at and past it. Past the limit the stage stays 'red'; the timer itself keeps
// counting so the overrun still reads as time. A junk limit falls back to the default rather
// than dividing by zero.
//
// The three tokens are NAMES FOR THE STAGES, not hues: each theme maps --timer-green /
// --timer-yellow / --timer-red to a colourblind-safe trio (blue / olive / crimson), so a
// status never depends on red-green discrimination. The data-* values stay 'green'/'yellow'/
// 'red' because they are the semantic order of the stages, not the colours painted.
export function timerColor(elapsedMs, limitMinutes) {
  const limit = Number.isFinite(limitMinutes) && limitMinutes > 0 ? limitMinutes : DEFAULT_LIMIT_MIN;
  const f = elapsedMs / (limit * 60_000);
  if (f < 0.7) return 'green';
  if (f < 1) return 'yellow';
  return 'red';
}

// Elapsed milliseconds as HH:MM:SS, always. The user chose the fixed-width form over M:SS so
// the column of timers never shifts width as it runs. Hours are not capped: a tab left running
// overnight shows its real count rather than wrapping.
export function formatElapsed(elapsedMs) {
  // Floor AFTER dividing: flooring milliseconds first and then dividing would leave the
  // fractional second in (`999ms → 0.999 → "00:00:0.999"`).
  const total = Math.max(0, Math.floor((Number.isFinite(elapsedMs) ? elapsedMs : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

// A limit in minutes as HH:MM:SS, rounding to the nearest second: 0.5 minutes is 00:00:30.
export function formatLimit(limitMinutes) {
  const limit = Number.isFinite(limitMinutes) && limitMinutes > 0 ? limitMinutes : DEFAULT_LIMIT_MIN;
  return formatElapsed(Math.round(limit * 60_000));
}

// The timer row's text: the elapsed time over the limit, so the presenter reads both at once.
export function timerText(elapsedMs, limitMinutes) {
  return `${formatElapsed(elapsedMs)} / ${formatLimit(limitMinutes)}`;
}

// The limit editor's input as a number of minutes, or null when it is not one. The text is
// parsed with Number(), so every form JavaScript reads as a number counts — `0.5`, `.5`,
// `1e-1` — and anything it does not is NaN, which is null here. Two things Number() accepts
// are turned away by hand: an empty string (Number('') is 0) and a negative (the clamp would
// silently raise it to the floor instead of treating it as a typo). The result is clamped to
// the model's range so a typo of 500 cannot produce an hour-plus beat. Null means "leave the
// limit alone", which is what an empty or junk entry does.
export function parseLimit(text) {
  const s = String(text ?? '').trim();
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return clampLimit(n);
}
