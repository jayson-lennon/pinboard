// Keyboard event → binding resolution. Pure functions; no DOM access at import time.

// Normalize a KeyboardEvent-like object to our key notation: lowercase key name,
// modifiers first in alphabetical order. Returns null for events we ignore
// (pure modifier presses, or typing inside a text field).
export function eventToKey(e) {
  if (e.ctrlKey && e.altKey && e.shiftKey) return null; // never used; avoids intercepting WM shortcuts
  const mod = [];
  if (e.ctrlKey) mod.push('ctrl');
  if (e.altKey) mod.push('alt');
  if (e.metaKey) mod.push('meta');
  if (e.shiftKey) mod.push('shift');

  // Physical key for non-printables so Shift+[ -> '{' layout issues don't matter.
  const code = typeof e.code === 'string' ? e.code : '';
  const key = typeof e.key === 'string' ? e.key : '';
  let name;
  if (code.startsWith('Key') && code.length === 4) name = code.slice(3).toLowerCase();
  else if (code.startsWith('Digit') && code.length === 6) name = code.slice(5);
  else if (/^(F\d{1,2})$/.test(code)) name = code.toLowerCase();
  else if (code === 'BracketLeft') name = '[';
  else if (code === 'BracketRight') name = ']';
  else if (code === 'Semicolon') name = ';';
  else if (code === 'Quote') name = "'";
  else if (code === 'Comma') name = ',';
  else if (code === 'Period') name = '.';
  else if (code === 'Slash') name = '/';
  else if (code === 'Backslash') name = '\\';
  else if (code === 'Minus') name = '-';
  else if (code === 'Equal') name = '=';
  else if (code === 'ArrowLeft') name = 'arrowleft';
  else if (code === 'ArrowRight') name = 'arrowright';
  else if (code === 'ArrowUp') name = 'arrowup';
  else if (code === 'ArrowDown') name = 'arrowdown';
  else if (code === 'PageUp') name = 'pageup';
  else if (code === 'PageDown') name = 'pagedown';
  else if (code === 'Home') name = 'home';
  else if (code === 'End') name = 'end';
  else if (code === 'Insert') name = 'insert';
  else if (code === 'Delete') name = 'delete';
  else if (code === 'Backspace') name = 'backspace';
  else if (code === 'Escape') name = 'escape';
  else if (code === 'Space') name = 'space';
  else if (code === 'Enter' || code === 'NumpadEnter') name = 'enter';
  else if (code === 'Tab') name = 'tab';
  else if (key.length === 1) name = key.toLowerCase();
  else return null;

  // A bare modifier press is not a binding.
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return null;

  // Shift alone is only a constraint, never part of a letter binding: Shift+A is 'a'.
  // (With Ctrl/Alt/Meta held, Shift stays — Ctrl+Shift+Z is Redo, not Undo.)
  const hasOtherMod = mod.includes('ctrl') || mod.includes('alt') || mod.includes('meta');
  if (!hasOtherMod && mod.includes('shift') && name.length === 1 && /[a-z0-9]/.test(name)) {
    mod.splice(mod.indexOf('shift'), 1);
  }
  return [...mod, name].join('+');
}

// True when the event target is a text-entry field and keystrokes must pass through.
export function isTextInput(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable === true;
}

// ---------- scopes ----------
// A binding's `when` names the scope it fires in. Four kinds of value:
//   'canvas'          fires only while NO item is interacted — the bare board
//   'always'          fires in every scope (app-wide chords: undo, ?, tabs, tools)
//   'selected'        fires whenever the selection is non-empty, whatever is interacted
//                     (the board's manipulation verbs: delete, nudge, reorder, spotlight)
//   <item type name>  fires only while an item of that type is interacted — a type's
//                     content keys (a video's marks, a PDF's pages). Two types may bind the
//                     same key because each lives in its own scope.
// Selection is the meta-level state (positioning, deletion); interact is the content state.
// A key is resolved against the ONE active scope, so a type's key never reaches a handler
// while nothing of that type is interacted — there is nothing to toast about.
export const SCOPES = Object.freeze(['canvas', 'always', 'selected']);

// Is this a scope value a binding may declare? One of the three fixed names, or any other
// lowercase word — an item type name. The registry is not consulted here (core knows no
// types by name); app's binding tests check that a type scope is a registered type.
export function isScope(v) {
  return typeof v === 'string' && /^[a-z][a-z0-9]*$/.test(v);
}

// The scope a key press is resolved against. `interactedType` is the type name of the
// interacted item (persistently or by the interact modifier held over it) or null;
// `hasSelection` is whether anything is selected. Pure: the rule lives here, the sources
// are read by the caller.
export function activeScope(interactedType, hasSelection) {
  return interactedType || (hasSelection ? 'selected' : 'canvas');
}

// Does a binding with scope `when` fire under `scope`? 'always' fires under every scope; a
// 'selected' binding fires whenever anything is selected, so it is active under 'selected' and
// under any type scope (an interacted item is always also selected); every other binding only
// under its own scope.
export function scopeMatches(when, scope) {
  if (when === 'always') return true;
  if (when === 'selected') return scope === 'selected' || !SCOPES.includes(scope);
  return when === scope;
}

// Find the binding entry whose keys include `key` and whose scope matches `scope`.
export function lookup(bindings, key, scope = 'canvas') {
  if (!key) return null;
  return bindings.find((b) => b.keys.includes(key) && scopeMatches(b.when, scope)) || null;
}

// Pretty-print a key name for humans: ctrl+shift+z → Ctrl+Shift+Z, arrowleft → ←.
// The one spelling the shortcuts popup puts on screen, so a key is never spelled two ways.
export function prettyKey(k) {
  const arrows = { arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', pageup: 'Page Up', pagedown: 'Page Down' };
  return k.split('+').map((p) => {
    if (arrows[p]) return arrows[p];
    if (p.length === 1) return p.toUpperCase();
    return p.charAt(0).toUpperCase() + p.slice(1);
  }).join('+');
}
