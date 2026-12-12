// The notes slice's key bindings, as pure data. Imports nothing, so app/bindings.js can read
// it from Node for the integrity tests.
//
// `n` used to make a new tab. New tab has no key now: the rail's + button and PageDown at the
// end of the rail still make one, so one key is given to the presenter aid instead.
export const KEY_BINDINGS = [
  { slice: 'notes', keys: ['n'], when: 'always', desc: 'Toggle the speaker notes layer (the layer above the canvas, with an orange overlay)' },
];

// The same bindings bound to a live controller: the layer toggle.
export const bindBindings = (toggle) => KEY_BINDINGS.map((r) => ({ ...r, run: () => toggle() }));
