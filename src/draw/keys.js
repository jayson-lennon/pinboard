// The draw slice's key bindings, as pure data. This is the single source for the binding
// integrity tests (app/bindings.js reads it from Node) AND for the bindings index.js attaches at activate time,
// which binds each binding's run to the live DrawLayer. Imports only from this slice.
import { TOOLS } from './tools.js';

const KEY_DESC = {
  v: 'Select tool (return to item manipulation)',
  p: 'Freehand pen tool',
  l: 'Line tool',
  a: 'Arrow tool',
  r: 'Rectangle tool',
  o: 'Ellipse tool',
  e: 'Eraser tool (click or drag across strokes to delete them)',
  c: 'Connect tool: press one item and release on another to link them',
};

// Every tool's key binding: { keys, desc, when }. No run callback.
export const KEY_BINDINGS = TOOLS.map((t) => ({ slice: 'draw', keys: [t.key], when: 'always', desc: KEY_DESC[t.key] }));

// The same bindings bound to a tool-switch function.
export const bindBindings = (setTool) => KEY_BINDINGS.map((r) => ({ ...r, run: () => setTool(TOOLS.find((t) => t.key === r.keys[0]).name) }));
