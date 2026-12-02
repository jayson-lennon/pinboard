// The rule for an item's control bar (the row at its top-right), apart from the DOM so the
// unit tier can prove it. What the bar holds is the TYPE's declaration (`controls` on its
// contract); whether it is shown is decided here and never by a type:
//
//   nothing applies to this item          → unused (never drawn)
//   a status control is showing           → visible, whatever the mode — a capture in
//                                           flight must be seen the moment it starts
//   otherwise                             → visible only while the item is interacted
//                                           (double-click, or the interact modifier held
//                                           over it)
//
// The pin is deliberately not a term. The pin keeps the file NAME shown after INTERACT; the
// controls stay on demand, so a pinned item during a recording shows its chip and nothing
// else. The board passes `interact` in, so the rule is a pure function of the item and one
// fact, and never reads the DOM.
import { byName } from '../items/index.js';

export function controlBarState(item, { interact = false } = {}) {
  const controls = item && byName(item.type)?.controls;
  const shown = (controls || []).filter((c) => (c.when ? c.when(item) : true));
  if (!shown.length) return { visible: false, unused: true, capturing: false };
  // The one thing that shows the bar outside INTERACT: a status the type is reporting.
  const capturing = shown.some((c) => c.kind === 'status');
  if (capturing) return { visible: true, unused: false, capturing: true };
  return { visible: !!interact, unused: false, capturing: false };
}
