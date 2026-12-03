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

// True when a key or paste event is addressed to a text field: the user is typing, and the
// event belongs to the field. This is the DOM's own notion (what holds focus), not a special
// case about item types — the tab-rename field is not an item and still must keep its keys.
export function isTextInput(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable === true;
}

// ---------- scopes ----------
// The key table is about the BOARD. An item that is interacted owns the keyboard outright —
// the app's capture-phase listener lets every key through to it and consults no binding —
// so the table never names an item type and never needs a scope per type. What is left is
// the one question the board asks with nothing interacted: is anything selected?
//   'selected'  fires while the selection is non-empty (delete, duplicate, nudge, reorder,
//               spotlight — the verbs that act on items as positioned things)
//   'always'    fires whatever is selected (undo/redo, ?, tabs, tools, theme)
export const SCOPES = Object.freeze(['always', 'selected']);

// The scope a key press is resolved against, with nothing interacted: 'selected' while
// anything is selected, else 'always'. Pure: the rule lives here, the selection is read by
// the caller.
export function activeScope(hasSelection) {
  return hasSelection ? 'selected' : 'always';
}

// Does a binding with scope `when` fire under `scope`? 'always' fires under both; a
// 'selected' binding only while something is selected.
export function scopeMatches(when, scope) {
  return when === 'always' || when === scope;
}

// Find the binding whose keys include `key` and whose scope matches `scope`.
export function lookup(bindings, key, scope = 'always') {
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
