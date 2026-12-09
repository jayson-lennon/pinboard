// The connections slice's key bindings, as pure data. Imports nothing, so app/bindings.js
// can read it from Node for the integrity tests.
//
// Delete is NOT here: the board already binds delete/backspace in the 'selected' scope and
// the host refuses a second binding for a key. The board's own handler asks this slice
// first (see board.js), so one Delete removes the selected line or the selected items.
export const KEY_BINDINGS = [
  // The connect TOOL is bound by the draw slice, which owns setTool and the tool keys (its
  // TOOLS table carries the connect tool). This slice binds only the paint-order toggle.
  { slice: 'connections', keys: ['g'], when: 'always', desc: 'Toggle connections above strokes instead of below items' },
];

// The binding bound to a live Connections controller: the paint-order toggle.
export const bindBindings = (toggleOrder) => KEY_BINDINGS.map((r) => ({ ...r, run: () => toggleOrder() }));
