// The rules for an item's command bar (the chrome above its top edge, apart from the DOM so
// the unit tier can prove them). Two questions, both answered from the item's own fields and
// never from its type:
//
//   controlBarState — has the item anything to offer in its control bar (the row at its
//                     top-right), and is a status forcing it on?
//   chipLabel       — what the filename chip (its twin at the top-left) says: an address
//                     above the file's name, when the item remembers one.
//
// THE CONTROL BAR. What the bar holds is the TYPE's declaration (`controls` on its
// contract); the board never decides it and neither does a type:
//
//   nothing applies to this item          → unused (never drawn)
//   a status control is showing           → capturing (drawn whatever the mode — a capture
//                                           in flight must be seen the moment it starts)
//   otherwise                             → neither: the bar is drawn by the stylesheet's
//                                           own rule (modifier held board-wide, item
//                                           interacted) and nothing here
//
// Visibility itself is NOT decided here: it is one stylesheet rule over three independent
// conditions (the interact modifier held, which lights every bar; this item interacted;
// this item pinned) plus the capturing flag, so an Alt transition never needs a per-item
// recomputation. The pin is deliberately not a term. The pin keeps the file NAME shown
// after INTERACT; the controls stay on demand, so a pinned item during a recording shows
// its chip and nothing else. Pure on the item; never reads the DOM.
//
// THE CHIP. Only an item made from a file has a chip: a link's src is its URL, and its last
// path segment would read like a file name. The name row is the file's name without its
// folder (`lib.rs`, never `media/lib.rs`). The address row is the item's `url`, verbatim —
// scheme included, nothing stripped or prettified — and exists only when the item has one:
// a dropped file never did, and a board whose `url` was lost must not grow an empty row.
// `url` is read strictly because `capturing` and hand-edited boards put fields on the live
// item without normalising: junk is "no address", never text on screen.
import { byName, isFileSrc } from '../items/index.js';

export function controlBarState(item) {
  const controls = item && byName(item.type)?.controls;
  const shown = (controls || []).filter((c) => (c.when ? c.when(item) : c));
  if (!shown.length) return { unused: true, capturing: false };
  // The one thing that shows the bar outside INTERACT and outside an Alt-hold: a status
  // the type is reporting.
  const capturing = shown.some((c) => c.kind === 'status');
  return { unused: false, capturing };
}

// What the filename chip says: the web address the item came from (its `url`, verbatim)
// above the file's name, as two strings that may each be empty. The chip is drawn for an
// item whose src names a file; the name is empty when it names none, and the address is
// empty when the item does not remember one. The board is type-blind, so this reads two of
// the item's fields — `src` and `url` — and nothing about what kind of item it is.
export function chipLabel(item) {
  if (!isFileSrc(item?.src)) return { url: '', name: '' };
  const url = typeof item.url === 'string' && item.url ? item.url : '';
  return { url, name: item.src.split('/').pop() };
}
