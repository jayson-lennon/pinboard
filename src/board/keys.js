// The board slice's key bindings, as pure data: the item verbs. Imports nothing, so
// app/bindings.js can read it from Node for the integrity tests. (The item TYPES add their
// own bindings through the registry at activate time — see index.js.)
export const KEY_BINDINGS = [
  { slice: 'board', keys: ['delete', 'backspace'], when: 'selected', desc: 'Delete the selected item(s)' },
  { slice: 'board', keys: ['ctrl+d'], when: 'selected', desc: 'Duplicate the selected item(s)' },
  { slice: 'board', keys: ['arrowleft'], when: 'selected', desc: 'Nudge the selected item(s) left by 1px (Shift: 10px)' },
  { slice: 'board', keys: ['arrowright'], when: 'selected', desc: 'Nudge the selected item(s) right by 1px (Shift: 10px)' },
  { slice: 'board', keys: ['arrowup'], when: 'selected', desc: 'Nudge the selected item(s) up by 1px (Shift: 10px)' },
  { slice: 'board', keys: ['arrowdown'], when: 'selected', desc: 'Nudge the selected item(s) down by 1px (Shift: 10px)' },
  { slice: 'board', keys: ['['], when: 'selected', desc: 'Send the selected item(s) backward one level' },
  { slice: 'board', keys: [']'], when: 'selected', desc: 'Bring the selected item(s) forward one level' },
  { slice: 'board', keys: ['s'], when: 'selected', desc: 'Spotlight the selected item(s): dim everything else (toggle)' },
  { slice: 'board', keys: ['t'], when: 'always', desc: 'Add a label at the centre of the view (and start editing it)' },
  { slice: 'board', keys: ['0'], when: 'always', desc: 'Recenter the view on everything on the tab (keep the zoom)' },
];

// The bindings bound to a live board. `actions` maps each binding (by its keys joined with a
// comma) to its run.
export const bindBindings = (actions) => KEY_BINDINGS.map((r) => ({ ...r, run: actions[r.keys.join(',')] }));
