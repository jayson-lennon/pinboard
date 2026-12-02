// The laser slice's key rows, as pure data. This is the single source for the binding
// integrity tests (app/bindings.js reads it from Node) AND for the rows index.js attaches at activate time,
// which binds each row's run to the live Laser. Imports nothing, so it is safe in Node.
export const KEY_ROWS = [
  { slice: 'laser', keys: ['k'], when: 'always', desc: 'Toggle the laser pointer (a trailing cursor; clicks pass through)' },
];

// The same rows bound to a toggle function.
export const bindRows = (toggle) => KEY_ROWS.map((r) => ({ ...r, run: () => toggle() }));
