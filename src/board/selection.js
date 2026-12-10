// The board's selection is a Set of item ids, and Shift-click is the one gesture that grows
// it. The rule is a single line — an item in the set comes out, an item not in it goes in —
// so one gesture both builds a group and edits it, and a user never has to start over to
// drop one member.
//
// Pure: no DOM, no board, no store. The caller owns the `Set` it passes in; a new Set comes
// back so a stale reference can never be mutated by accident.

export function toggleSelection(selected, id) {
  const out = new Set(selected);
  if (out.has(id)) out.delete(id); else out.add(id);
  return out;
}
