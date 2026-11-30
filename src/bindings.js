// Every key binding in pinboard. Single source of truth; README's keybind table
// is cross-checked against this list by scripts/check_keybinds.mjs.
//
// Key names are lowercase. Modifiers come first in alphabetical order (alt, ctrl,
// meta, shift) joined with '+'. `when` scopes a binding: 'always' | 'items'.
//
// Deliberately NOT bound: Space (anywhere), Escape (only clears selection/mode),
// Enter, Tab, and browser-owned Ctrl+P / Ctrl+F / Ctrl+W / Ctrl+T.

export const BINDINGS = [
  // Tools
  { keys: ['v'], desc: 'Select tool (return to item manipulation)', when: 'always' },
  { keys: ['p'], desc: 'Freehand pen tool', when: 'always' },
  { keys: ['l'], desc: 'Line tool', when: 'always' },
  { keys: ['a'], desc: 'Arrow tool', when: 'always' },
  { keys: ['r'], desc: 'Rectangle tool', when: 'always' },
  { keys: ['o'], desc: 'Ellipse tool', when: 'always' },
  { keys: ['e'], desc: 'Eraser tool (click a stroke to delete it)', when: 'always' },

  // Tabs
  { keys: ['n'], desc: 'New tab (inserted after the current tab)', when: 'always' },
  { keys: ['ctrl+shift+d'], desc: 'Duplicate the current tab (items, strokes and camera; inserted after it)', when: 'always' },
  { keys: ['f2'], desc: 'Rename the current tab', when: 'always' },
  { keys: ['pageup'], desc: 'Previous tab', when: 'always' },
  { keys: ['pagedown'], desc: 'Next tab', when: 'always' },
  { keys: ['shift+delete'], desc: 'Delete the current tab (asks for confirmation)', when: 'always' },

  // Items
  { keys: ['i'], desc: 'Add file… (opens a file picker; files are copied into media/)', when: 'always' },
  { keys: ['delete'], desc: 'Delete the selected item(s)', when: 'items' },
  { keys: ['backspace'], desc: 'Delete the selected item(s)', when: 'items' },
  { keys: ['ctrl+d'], desc: 'Duplicate the selected item(s)', when: 'items' },
  { keys: ['arrowleft'], desc: 'Nudge the selected item(s) left by 1px (Shift: 10px)', when: 'items' },
  { keys: ['arrowright'], desc: 'Nudge the selected item(s) right by 1px (Shift: 10px)', when: 'items' },
  { keys: ['arrowup'], desc: 'Nudge the selected item(s) up by 1px (Shift: 10px)', when: 'items' },
  { keys: ['arrowdown'], desc: 'Nudge the selected item(s) down by 1px (Shift: 10px)', when: 'items' },
  { keys: ['['], desc: 'Send the selected item(s) backward one level', when: 'items' },
  { keys: [']'], desc: 'Bring the selected item(s) forward one level', when: 'items' },

  // PDF page (while a PDF item is selected)
  { keys: ['ctrl+pageup'], desc: 'Previous page of the selected PDF', when: 'items' },
  { keys: ['ctrl+pagedown'], desc: 'Next page of the selected PDF', when: 'items' },

  // Video marks (while a video item is selected)
  { keys: ['home'], desc: 'Set the video start mark to the current playhead', when: 'items' },
  { keys: ['end'], desc: 'Set the video end mark to the current playhead', when: 'items' },
  { keys: ['shift+home'], desc: 'Clear the video start/end marks', when: 'items' },

  // History / app
  { keys: ['ctrl+z'], desc: 'Undo', when: 'always' },
  { keys: ['ctrl+shift+z'], desc: 'Redo', when: 'always' },
  { keys: ['ctrl+y'], desc: 'Redo', when: 'always' },
  // H is ONE binding with two jobs (so the README and the key-map stay in exact agreement):
  // with text selected inside an interacted PDF it makes a highlight; otherwise it toggles
  // hide-for-recording. See main.js ALWAYS_KEYS.h.
  { keys: ['h'], desc: 'Highlight selected PDF text (while a PDF is in INTERACT); otherwise hide chrome for recording (rail, status, toolbar slide to the edges)', when: 'always' },
];
