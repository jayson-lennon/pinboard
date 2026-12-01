// Unit tests for the pure key-name resolver and the key config. Nothing here reads the
// binding table: core is below every slice, and the table is assembled by app from the
// slices' rows. The binding-integrity tests live in src/app/bindings.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG, MOD_LABEL } from './keys.js';
import { eventToKey, isTextInput, lookup, prettyKey } from './keymap.js';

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
  { keys: ['v'], when: 'always', desc: 'Select' },
  { keys: ['delete'], when: 'items', desc: 'Delete item' },
];

test('an always-scoped key is found without a scope', () => {
  // Given a key bound in the always scope
  // When it is looked up with no scope given
  // Then it is found
  assert.equal(lookup(TABLE, 'v').desc, 'Select');
});

test('an items-scoped key is not found in the always scope', () => {
  // Given a key bound in the items scope
  // When it is looked up in the always scope
  // Then it is not found
  assert.equal(lookup(TABLE, 'delete', 'always'), null);
});

test('an items-scoped key is found in the items scope', () => {
  // Given a key bound in the items scope
  // When it is looked up in the items scope
  // Then it is found
  assert.equal(lookup(TABLE, 'delete', 'items').when, 'items');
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

// One test per (bound name → on-screen spelling). Shared by README and the shortcuts popup.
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
