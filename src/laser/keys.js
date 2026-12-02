// The laser slice's key bindings, as pure data. This is the single source for the binding
// integrity tests (app/bindings.js reads it from Node) AND for the bindings index.js attaches at activate time,
// which binds each binding's run to the live Laser. Imports nothing, so it is safe in Node.
export const KEY_BINDINGS = [
  { slice: 'laser', keys: ['k'], when: 'always', desc: 'Toggle the laser pointer (a trailing cursor; clicks pass through)' },
];

// The same bindings bound to a toggle function.
export const bindBindings = (toggle) => KEY_BINDINGS.map((r) => ({ ...r, run: () => toggle() }));
