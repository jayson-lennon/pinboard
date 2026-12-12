// The shell slice's key bindings, as pure data: tab keys, rename, hide-for-recording, the
// shortcuts popup. Imports nothing, so app/bindings.js can read it from Node for the integrity tests.
//
// New tab has NO key. It was `n`; that key now toggles the speaker notes layer (the notes
// slice). A tab is still made with the rail's + button, and PageDown at the end of the rail.
export const KEY_BINDINGS = [
  { slice: 'shell', keys: ['ctrl+shift+d'], when: 'always', desc: 'Duplicate the current tab (items, strokes and camera; inserted after it)' },
  { slice: 'shell', keys: ['f2'], when: 'always', desc: 'Rename the current tab' },
  { slice: 'shell', keys: ['pageup'], when: 'always', desc: 'Previous tab' },
  { slice: 'shell', keys: ['pagedown'], when: 'always', desc: 'Next tab (adds one after the last tab when it holds content)' },
  { slice: 'shell', keys: ['shift+delete'], when: 'always', desc: 'Delete the current tab (asks for confirmation)' },
  { slice: 'shell', keys: ['h'], when: 'always', desc: 'Hide chrome for recording (rail and toolbar slide to the edges)' },
  // '?' is Shift+/ on every layout the keymap names keys by (physical code), so the binding is
  // bound under that name. One binding, two keys: both toggle the same popup.
  { slice: 'shell', keys: ['shift+/', 'escape'], when: 'always', desc: 'Show keyboard shortcuts (Escape or ? closes)' },
];

// The bindings bound to a live shell. `actions` maps each binding's key to its run.
export const bindBindings = (actions) => KEY_BINDINGS.map((r) => ({ ...r, run: actions[r.keys[0]] }));
