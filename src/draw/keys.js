// The draw slice's key rows, as pure data. This is the single source for the binding
// integrity tests (app/bindings.js reads it from Node) AND for the rows index.js attaches at activate time,
// which binds each row's run to the live DrawLayer. Imports only from this slice.
import { TOOLS } from './tools.js';

const KEY_DESC = {
  v: 'Select tool (return to item manipulation)',
  p: 'Freehand pen tool',
  l: 'Line tool',
  a: 'Arrow tool',
  r: 'Rectangle tool',
  o: 'Ellipse tool',
  e: 'Eraser tool (click or drag across strokes to delete them)',
};

// Every tool's key row: { keys, desc, when }. No run callback.
export const KEY_ROWS = TOOLS.map((t) => ({ slice: 'draw', keys: [t.key], when: 'always', desc: KEY_DESC[t.key] }));

// The same rows bound to a tool-switch function.
export const bindRows = (setTool) => KEY_ROWS.map((r) => ({ ...r, run: () => setTool(TOOLS.find((t) => t.key === r.keys[0]).name) }));
