// The import slice's key bindings, as pure data. Imports nothing, so app/bindings.js can read
// it from Node for the integrity tests.
export const KEY_BINDINGS = [
  { slice: 'import', keys: ['i'], when: 'always', desc: 'Add file… (opens a file picker; files are copied into media/)' },
];

// The bindings bound to a live import slice.
export const bindBindings = (openPicker) => KEY_BINDINGS.map((r) => ({ ...r, run: () => openPicker() }));
