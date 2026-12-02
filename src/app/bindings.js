// The assembled binding table. Two sources, one shape:
//   - every slice's PURE key table (<slice>/keys.js, and each item type's `keys` export),
//     read statically here so the integrity tests can run in Node;
//   - the bindings slices attach at activate time through host.attachBindings, which carry the
//     live `run` callbacks. Runtime dispatch uses those (see lookup below).
// This is the composition root's one chance to name its slices; nothing else in app does.
import { KEY_ROWS as shellBindings } from '../shell/keys.js';
import { KEY_ROWS as boardBindings } from '../board/keys.js';
import { KEY_ROWS as drawBindings } from '../draw/keys.js';
import { KEY_ROWS as laserBindings } from '../laser/keys.js';
import { KEY_ROWS as importBindings } from '../import/keys.js';
import { types } from '../items/index.js';

// app's own bindings: undo/redo, save. Their run is bound in main.js (they need the store
// and the saver, which exist only at runtime).
export const APP_BINDINGS = [
  { slice: 'app', keys: ['ctrl+z'], when: 'always', desc: 'Undo' },
  { slice: 'app', keys: ['ctrl+shift+z'], when: 'always', desc: 'Redo' },
  { slice: 'app', keys: ['ctrl+y'], when: 'always', desc: 'Redo' },
];

// The static table: every binding every slice declares, without run callbacks. This is what
// the integrity tests in bindings.test.mjs validate. Item types contribute their bindings
// through the registry.
export const BINDINGS = [
  ...APP_BINDINGS,
  ...shellBindings,
  ...boardBindings,
  ...drawBindings,
  ...laserBindings,
  ...importBindings,
  ...types().flatMap((t) => t.keys.map((k) => ({ slice: t.type, keys: k.keys, when: k.when, desc: k.desc }))),
];

