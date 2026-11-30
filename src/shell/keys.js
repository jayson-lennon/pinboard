// The shell slice's key rows, as pure data: tab keys, rename, hide-for-recording. Imports
// nothing, so app/bindings.js can read it from Node for the README check.
export const KEY_ROWS = [
  { slice: 'shell', keys: ['n'], when: 'always', desc: 'New tab (inserted after the current tab)' },
  { slice: 'shell', keys: ['ctrl+shift+d'], when: 'always', desc: 'Duplicate the current tab (items, strokes and camera; inserted after it)' },
  { slice: 'shell', keys: ['f2'], when: 'always', desc: 'Rename the current tab' },
  { slice: 'shell', keys: ['pageup'], when: 'always', desc: 'Previous tab' },
  { slice: 'shell', keys: ['pagedown'], when: 'always', desc: 'Next tab' },
  { slice: 'shell', keys: ['shift+delete'], when: 'always', desc: 'Delete the current tab (asks for confirmation)' },
  { slice: 'shell', keys: ['h'], when: 'always', desc: 'Hide chrome for recording (rail, status, toolbar slide to the edges)' },
];

// The rows bound to a live shell. `actions` maps each row's key to its run.
export const bindRows = (actions) => KEY_ROWS.map((r) => ({ ...r, run: actions[r.keys[0]] }));
