// The assembled binding table. Two sources, one shape:
//   - every slice's PURE key table (<slice>/keys.js, and each item type's `keys` export),
//     read statically here so the README check and the integrity tests can run in Node;
//   - the rows slices attach at activate time through host.attachRows, which carry the
//     live `run` callbacks. Runtime dispatch uses those (see lookup below).
// This is the composition root's one chance to name its slices; nothing else in app does.
import { KEY_ROWS as shellRows } from '../shell/keys.js';
import { KEY_ROWS as boardRows } from '../board/keys.js';
import { KEY_ROWS as drawRows } from '../draw/keys.js';
import { KEY_ROWS as laserRows } from '../laser/keys.js';
import { KEY_ROWS as importRows } from '../import/keys.js';
import { types } from '../items/index.js';

// app's own rows: undo/redo, save. Their run is bound in main.js (they need the store
// and the saver, which exist only at runtime).
export const APP_ROWS = [
  { slice: 'app', keys: ['ctrl+z'], when: 'always', desc: 'Undo' },
  { slice: 'app', keys: ['ctrl+shift+z'], when: 'always', desc: 'Redo' },
  { slice: 'app', keys: ['ctrl+y'], when: 'always', desc: 'Redo' },
];

// The static table: every row every slice declares, without run callbacks. This is what
// scripts/check_keybinds.mjs cross-references against README and what the integrity tests
// in bindings.test.mjs validate. Item types contribute their rows through the registry.
export const BINDINGS = [
  ...APP_ROWS,
  ...shellRows,
  ...boardRows,
  ...drawRows,
  ...laserRows,
  ...importRows,
  ...types().flatMap((t) => t.keys.map((k) => ({ slice: t.type, keys: k.keys, when: k.when, desc: k.desc }))),
];

