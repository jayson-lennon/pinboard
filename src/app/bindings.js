// The assembled binding table. Two sources, one shape:
//   - every slice's PURE key table (<slice>/keys.js), read statically here so the integrity
//     tests can run in Node;
//   - the bindings slices attach at activate time through host.attachBindings, which carry the
//     live `run` callbacks. Runtime dispatch uses those (see lookup below).
// Item types contribute nothing: an interacted item owns the keyboard and handles its own keys
// on its own element, so the table never names a type.
// This is the composition root's one chance to name its slices; nothing else in app does.
import { KEY_BINDINGS as shellBindings } from '../shell/keys.js';
import { KEY_BINDINGS as boardBindings } from '../board/keys.js';
import { KEY_BINDINGS as drawBindings } from '../draw/keys.js';
import { KEY_BINDINGS as connectionBindings } from '../connections/keys.js';
import { KEY_BINDINGS as laserBindings } from '../laser/keys.js';
import { KEY_BINDINGS as notesBindings } from '../notes/keys.js';
import { KEY_BINDINGS as importBindings } from '../import/keys.js';

// app's own bindings: undo/redo, save. Their run is bound in main.js (they need the store
// and the saver, which exist only at runtime).
export const APP_BINDINGS = [
  { slice: 'app', keys: ['ctrl+z'], when: 'always', desc: 'Undo' },
  { slice: 'app', keys: ['ctrl+shift+z'], when: 'always', desc: 'Redo' },
  { slice: 'app', keys: ['ctrl+y'], when: 'always', desc: 'Redo' },
];

// The static table: every binding every slice declares, without run callbacks. This is what
// the integrity tests in bindings.test.mjs validate.
export const BINDINGS = [
  ...APP_BINDINGS,
  ...shellBindings,
  ...boardBindings,
  ...drawBindings,
  ...connectionBindings,
  ...laserBindings,
  ...notesBindings,
  ...importBindings,
];

