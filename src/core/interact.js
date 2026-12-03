// Interact, as one value per item.
//
// An item is in one of three states, and the state is the WHOLE of what any surface may
// know about it: NONE (not interacted), INTERACT (Alt held over the item), or
// INTERACT_STICKY (double-clicked). The two interacted variants differ in exactly one
// way — whether releasing Alt drops them — and isInteracted() is the one place that OR is
// written. Nothing downstream asks "how was this entered"; it asks isInteracted().
//
// "Sticky" is the user's word for "do not drop interact when Alt is released". It is not
// keyboard focus: focus is a separate thing the board does with document.activeElement.
//
// Pure: no DOM, no board. The unit tier drives next() over every cell.

export const Interact = Object.freeze({
  NONE: 'NONE',
  INTERACT: 'INTERACT',
  STICKY: 'INTERACT_STICKY',
});

// The one predicate. True for both interacted variants, false for NONE.
export const isInteracted = (state) => state === Interact.INTERACT || state === Interact.STICKY;

// The only other helper, for the gestures whose rule genuinely differs by variant.
export const isSticky = (state) => state === Interact.STICKY;

// The gestures that change an item's interact state. Each is one user gesture; the table
// below is the complete rule for what it does to the item it lands on.
export const GESTURES = Object.freeze([
  'dblclick',       // the item was double-clicked
  'alt-over',       // Alt is held and the pointer is over the item
  'alt-up',         // Alt was released
  'pointer-leave',  // the pointer left the item (Alt may or may not be held)
  'escape',         // Escape, which the item did not handle
  'clear',          // click on empty board, or a tab switch
]);

// Pure. The item's state after `gesture`. "Unchanged" returns the state given, so a caller
// never has to special-case a no-op: it always calls setInteract(next(prev, g)).
//
//   dblclick        NONE → STICKY   INTERACT → STICKY   STICKY → NONE   (a second double-click toggles off)
//   alt-over        NONE → INTERACT  otherwise unchanged (a sticky item is already interacted)
//   alt-up          INTERACT → NONE  otherwise unchanged (sticky means "do not drop on Alt-up")
//   pointer-leave   INTERACT → NONE  otherwise unchanged
//   escape          any interacted → NONE
//   clear           any interacted → NONE
//
// A plain click is deliberately NOT a gesture: it selects, it never enters or leaves
// interact. Leaving is Alt-up, Escape, or clicking away.
export function next(state, gesture) {
  const s = state ?? Interact.NONE;
  switch (gesture) {
    case 'dblclick':
      return s === Interact.STICKY ? Interact.NONE : Interact.STICKY;
    case 'alt-over':
      return s === Interact.NONE ? Interact.INTERACT : s;
    case 'alt-up':
    case 'pointer-leave':
      return s === Interact.INTERACT ? Interact.NONE : s;
    case 'escape':
    case 'clear':
      return isInteracted(s) ? Interact.NONE : s;
    default:
      return s;
  }
}
