// The rule for an item's control bar (the row at its top-right), apart from the DOM so the
// unit tier can prove it. What the bar holds is the TYPE's declaration (`controls` on its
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
import { byName } from '../items/index.js';

export function controlBarState(item) {
  const controls = item && byName(item.type)?.controls;
  const shown = (controls || []).filter((c) => (c.when ? c.when(item) : true));
  if (!shown.length) return { unused: true, capturing: false };
  // The one thing that shows the bar outside INTERACT and outside an Alt-hold: a status
  // the type is reporting.
  const capturing = shown.some((c) => c.kind === 'status');
  return { unused: false, capturing };
}
