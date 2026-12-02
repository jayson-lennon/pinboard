// Unit tests for the pure key-name resolver and the key config. Nothing here reads the
// binding table: core is below every slice, and the table is assembled by app from the
// slices' bindings. The binding-integrity tests live in src/app/bindings.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG, MOD_LABEL } from './keys.js';
import { activeScope, eventToKey, isTextInput, lookup, prettyKey, scopeMatches } from './keymap.js';

const ev = (key, code, m = {}) => ({
  key, code, ctrlKey: !!m.c, altKey: !!m.a, shiftKey: !!m.s, metaKey: !!m.mm,
});

// ---------- eventToKey ----------

test('a letter key resolves to its lower-case name', () => {
  // Given the A key
  // When it is resolved
  // Then the name is "a"
  assert.equal(eventToKey(ev('a', 'KeyA')), 'a');
});

test('a digit key resolves to the digit', () => {
  // Given the 5 key
  // When it is resolved
  // Then the name is "5"
  assert.equal(eventToKey(ev('5', 'Digit5')), '5');
});

test('an opening bracket resolves to "["', () => {
  // Given the [ key
  // When it is resolved
  // Then the name is "["
  assert.equal(eventToKey(ev('[', 'BracketLeft')), '[');
});

test('a closing bracket resolves to "]"', () => {
  // Given the ] key
  // When it is resolved
  // Then the name is "]"
  assert.equal(eventToKey(ev(']', 'BracketRight')), ']');
});

test('F2 resolves to "f2"', () => {
  // Given F2
  // When it is resolved
  // Then the name is "f2"
  assert.equal(eventToKey(ev('F2', 'F2')), 'f2');
});

test('a slash resolves to "/"', () => {
  // Given the / key
  // When it is resolved
  // Then the name is "/"
  assert.equal(eventToKey(ev('/', 'Slash')), '/');
});

test('? resolves to "shift+/" — Shift stays on a non-letter key', () => {
  // Given the / key pressed with Shift held (the ? key)
  // When it is resolved
  // Then the name keeps its shift modifier, unlike a letter where Shift is only a constraint
  assert.equal(eventToKey(ev('?', 'Slash', { s: true })), 'shift+/');
});

test('PageUp resolves to "pageup"', () => {
  // Given PageUp
  // When it is resolved
  // Then the name is "pageup"
  assert.equal(eventToKey(ev('PageUp', 'PageUp')), 'pageup');
});

test('Home resolves to "home"', () => {
  // Given Home
  // When it is resolved
  // Then the name is "home"
  assert.equal(eventToKey(ev('Home', 'Home')), 'home');
});

test('Delete resolves to "delete"', () => {
  // Given Delete
  // When it is resolved
  // Then the name is "delete"
  assert.equal(eventToKey(ev('Delete', 'Delete')), 'delete');
});

test('Backspace resolves to "backspace"', () => {
  // Given Backspace
  // When it is resolved
  // Then the name is "backspace"
  assert.equal(eventToKey(ev('Backspace', 'Backspace')), 'backspace');
});

test('Shift plus a letter is the plain letter', () => {
  // Given Shift held with the A key (so e.key is "A")
  // When it is resolved
  // Then Shift is dropped and the name is "a" — Shift is a constraint, not part of a letter binding
  assert.equal(eventToKey(ev('A', 'KeyA', { s: 1 })), 'a');
});

test('Shift plus a shifted punctuation key keeps the shift prefix', () => {
  // Given Shift held with the [ key (so e.key is "{")
  // When it is resolved
  // Then the name is "shift+[" — the physical key is what matters
  assert.equal(eventToKey(ev('{', 'BracketLeft', { s: 1 })), 'shift+[');
});

test('Ctrl plus a letter is "ctrl+<letter>"', () => {
  // Given Ctrl held with Z
  // When it is resolved
  // Then the name is "ctrl+z"
  assert.equal(eventToKey(ev('z', 'KeyZ', { c: 1 })), 'ctrl+z');
});

test('Ctrl+Shift+Z is kept distinct from Ctrl+Z so Redo is not Undo', () => {
  // Given Ctrl and Shift held with Z
  // When it is resolved
  // Then the name is "ctrl+shift+z"
  assert.equal(eventToKey(ev('Z', 'KeyZ', { c: 1, s: 1 })), 'ctrl+shift+z');
});

test('Ctrl+Y resolves to "ctrl+y"', () => {
  // Given Ctrl held with Y
  // When it is resolved
  // Then the name is "ctrl+y"
  assert.equal(eventToKey(ev('y', 'KeyY', { c: 1 })), 'ctrl+y');
});

test('Ctrl+D resolves to "ctrl+d"', () => {
  // Given Ctrl held with D
  // When it is resolved
  // Then the name is "ctrl+d"
  assert.equal(eventToKey(ev('d', 'KeyD', { c: 1 })), 'ctrl+d');
});

test('a bare Shift resolves to nothing', () => {
  // Given only Shift held
  // When it is resolved
  // Then there is no binding name
  assert.equal(eventToKey(ev('Shift', 'ShiftLeft', { s: 1 })), null);
});

test('a bare Ctrl resolves to nothing', () => {
  // Given only Ctrl held
  // When it is resolved
  // Then there is no binding name
  assert.equal(eventToKey(ev('Control', 'ControlLeft', { c: 1 })), null);
});

test('a bare Alt resolves to nothing', () => {
  // Given only Alt held
  // When it is resolved
  // Then there is no binding name
  assert.equal(eventToKey(ev('Alt', 'AltLeft', { a: 1 })), null);
});

test('a three-modifier chord resolves to nothing', () => {
  // Given Ctrl, Alt and Shift held with X
  // When it is resolved
  // Then there is no binding name
  assert.equal(eventToKey(ev('x', 'KeyX', { c: 1, a: 1, s: 1 })), null);
});

test('Space resolves to "space" so the unbound check can assert on it', () => {
  // Given the Space key
  // When it is resolved
  // Then the name is "space"
  assert.equal(eventToKey(ev(' ', 'Space')), 'space');
});

// ---------- isTextInput ----------

test('an INPUT element is a text input', () => {
  // Given an INPUT element
  // When it is checked
  // Then it is a text input
  assert.equal(isTextInput({ tagName: 'INPUT' }), true);
});

test('a TEXTAREA element is a text input', () => {
  // Given a TEXTAREA element
  // When it is checked
  // Then it is a text input
  assert.equal(isTextInput({ tagName: 'TEXTAREA' }), true);
});

test('a contentEditable element is a text input', () => {
  // Given a contentEditable DIV
  // When it is checked
  // Then it is a text input
  assert.equal(isTextInput({ tagName: 'DIV', isContentEditable: true }), true);
});

test('a plain DIV is not a text input', () => {
  // Given a DIV that is not editable
  // When it is checked
  // Then it is not a text input
  assert.equal(isTextInput({ tagName: 'DIV' }), false);
});

test('no element is not a text input', () => {
  // Given null
  // When it is checked
  // Then it is not a text input
  assert.equal(isTextInput(null), false);
});

// ---------- lookup (against a local table: core never reads app's) ----------

const TABLE = [
  { keys: ['v'], when: 'always', desc: 'Select tool' },
  { keys: ['delete'], when: 'selected', desc: 'Delete item' },
  { keys: ['home'], when: 'video', desc: 'Video start mark' },
  { keys: ['home'], when: 'audio', desc: 'Audio start mark' },
  { keys: ['escape'], when: 'canvas', desc: 'Canvas only' },
];

test('an always-scoped key is found in the canvas scope', () => {
  // Given a key bound in the always scope
  // When it is looked up with no scope given
  // Then it is found
  assert.equal(lookup(TABLE, 'v').desc, 'Select tool');
});

test('an always-scoped key is found while a video is interacted', () => {
  // Given a key bound in the always scope
  // When it is looked up in the video scope
  // Then it is found
  assert.equal(lookup(TABLE, 'v', 'video').desc, 'Select tool');
});

test('a selected-scoped key is not found on the canvas with nothing selected', () => {
  // Given a key bound in the selected scope
  // When it is looked up in the canvas scope
  // Then it is not found
  assert.equal(lookup(TABLE, 'delete', 'canvas'), null);
});

test('a selected-scoped key is found in the selected scope', () => {
  // Given a key bound in the selected scope
  // When it is looked up in the selected scope
  // Then it is found
  assert.equal(lookup(TABLE, 'delete', 'selected').when, 'selected');
});

test('a selected-scoped key is found while an item is interacted', () => {
  // Given a key bound in the selected scope
  // When it is looked up while a video is interacted
  // Then it is found — an interacted item is also selected, and Delete must still delete it
  assert.equal(lookup(TABLE, 'delete', 'video').when, 'selected');
});

test('the same key in two type scopes resolves to the binding of the active scope', () => {
  // Given home bound in the video scope and in the audio scope
  // When it is looked up in each
  // Then each finds its own binding
  assert.equal(lookup(TABLE, 'home', 'video').when, 'video');
  assert.equal(lookup(TABLE, 'home', 'audio').when, 'audio');
});

test('a type-scoped key is not found on the canvas or in the selected scope', () => {
  // Given home bound only as a video and an audio binding
  // When it is looked up with nothing interacted
  // Then no binding is found, so no run ever executes
  assert.equal(lookup(TABLE, 'home', 'canvas'), null);
  assert.equal(lookup(TABLE, 'home', 'selected'), null);
});

test('a type-scoped key is not found while another type is interacted', () => {
  // Given home bound in the video scope
  // When it is looked up while an audio item is interacted
  // Then only the audio binding is found
  assert.equal(lookup(TABLE, 'home', 'pdf'), null);
});

test('a canvas-scoped key is not found while an item is interacted', () => {
  // Given a key bound only in the canvas scope
  // When it is looked up while a video is interacted
  // Then it is not found
  assert.equal(lookup(TABLE, 'escape', 'video'), null);
});

test('an unbound key is not found', () => {
  // Given a key that is not bound
  // When it is looked up
  // Then it is not found
  assert.equal(lookup(TABLE, 'nope'), null);
});

test('an empty key name is not found', () => {
  // Given an empty string
  // When it is looked up
  // Then it is not found
  assert.equal(lookup(TABLE, ''), null);
});

// ---------- activeScope: the one rule that decides what a key press means ----------

test('the scope is the interacted item\'s type when something is interacted', () => {
  // Given an audio item interacted
  // When the scope is resolved
  // Then it is audio
  assert.equal(activeScope('audio', true), 'audio');
});

test('the scope is selected when nothing is interacted but something is selected', () => {
  // Given nothing interacted and a selection
  // When the scope is resolved
  // Then it is selected
  assert.equal(activeScope(null, true), 'selected');
});

test('the scope is canvas when nothing is interacted and nothing is selected', () => {
  // Given nothing interacted and no selection
  // When the scope is resolved
  // Then it is canvas
  assert.equal(activeScope(null, false), 'canvas');
});

test('an interacted item decides the scope even with no selection', () => {
  // Given a video interacted by the modifier hold (which does not select)
  // When the scope is resolved with no selection
  // Then it is video
  assert.equal(activeScope('video', false), 'video');
});

// ---------- scopeMatches ----------

test('always matches every scope and selected matches selection-bearing scopes only', () => {
  // Given the four scope kinds
  // When each is tested against each active scope
  // Then always matches all; selected matches selected and every type; a type matches itself; canvas matches canvas
  for (const s of ['canvas', 'selected', 'video']) assert.equal(scopeMatches('always', s), true, `always vs ${s}`);
  assert.equal(scopeMatches('selected', 'canvas'), false);
  assert.equal(scopeMatches('selected', 'selected'), true);
  assert.equal(scopeMatches('selected', 'video'), true);
  assert.equal(scopeMatches('video', 'video'), true);
  assert.equal(scopeMatches('video', 'audio'), false);
  assert.equal(scopeMatches('canvas', 'canvas'), true);
  assert.equal(scopeMatches('canvas', 'video'), false);
});

// ---------- config ----------

test('the configured interact modifier has a label', () => {
  // Given the configured interact modifier
  // When its label is read
  // Then one exists
  assert.ok(MOD_LABEL[CONFIG.interactModifier]);
});

test('the palette offers at least four colours', () => {
  // Given the configured palette
  // When its size is read
  // Then it is at least 4
  assert.equal(CONFIG.palette.length >= 4, true);
});

// White and black are not swatches: a white stroke vanishes on a light board's panels and the
// dark theme's background is #1b1d22, so a swatch of either disappears on one mode. The custom
// picker beside the swatches still reaches both.
for (const [color, why] of [
  ['#ffffff', 'white'],
  ['#1b1d22', 'the dark theme background'],
]) {
  test(`the palette offers no ${why} swatch`, () => {
    // Given the configured palette
    // When it is searched for the colour
    // Then it is absent
    assert.equal(CONFIG.palette.includes(color), false);
  });
}

test('the default colour is a six-digit hex string', () => {
  // Given the configured default colour
  // When it is matched against the hex form
  // Then it matches
  assert.match(CONFIG.defaultColor, /^#[0-9a-f]{6}$/i);
});

// One test per (bound name → on-screen spelling). The shortcuts popup puts these on screen.
const PRETTY = [
  { k: 'shift+/', want: 'Shift+/' },
  { k: 'escape', want: 'Escape' },
  { k: 'ctrl+shift+z', want: 'Ctrl+Shift+Z' },
  { k: 'arrowleft', want: '←' },
  { k: 'pageup', want: 'Page Up' },
];
for (const { k, want } of PRETTY) {
  test(`prettyKey spells ${k} as ${want}`, () => {
    // Given a bound key name
    // When it is pretty-printed
    // Then it reads the way a human would type it
    assert.equal(prettyKey(k), want);
  });
}
