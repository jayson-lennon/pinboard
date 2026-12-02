// Unit tests for the pure key-name resolver and the key config. Nothing here reads the
// binding table: core is below every slice, and the table is assembled by app from the
// slices' bindings. The binding-integrity tests live in src/app/bindings.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG, MOD_LABEL } from './keys.js';
import { SCOPES, activeScope, eventToKey, isTextInput, lookup, prettyKey, scopeMatches } from './keymap.js';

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

// ---------- lookup (against a local table: core never reads app's) ----------
// The table is about the board. There is no type scope and no canvas scope: an interacted
// item owns the keyboard and the app never consults the table for it.

const TABLE = [
  { keys: ['v'], when: 'always', desc: 'Select tool' },
  { keys: ['delete'], when: 'selected', desc: 'Delete item' },
];

test('an always binding is found with nothing selected', () => {
  // Given a table with an always binding
  // When looking it up under the always scope
  // Then it is found
  assert.equal(lookup(TABLE, 'v', 'always').desc, 'Select tool');
});

test('an always binding is found with something selected', () => {
  // Given a table with an always binding
  // When looking it up under the selected scope
  // Then it is found too
  assert.equal(lookup(TABLE, 'v', 'selected').desc, 'Select tool');
});

test('a selected binding is not found with nothing selected', () => {
  // Given a table with a selected binding
  // When looking it up under the always scope
  // Then nothing is found
  assert.equal(lookup(TABLE, 'delete', 'always'), null);
});

test('a selected binding is found with something selected', () => {
  // Given a table with a selected binding
  // When looking it up under the selected scope
  // Then it is found
  assert.equal(lookup(TABLE, 'delete', 'selected').when, 'selected');
});

test('an unbound key is found in no scope', () => {
  // Given a table without the key
  // When looking up the key under each scope
  // Then nothing is found
  assert.equal(lookup(TABLE, 'nope', 'always'), null);
  assert.equal(lookup(TABLE, 'nope', 'selected'), null);
});

test('an empty key is never found', () => {
  // Given any table
  // When looking up an empty key
  // Then nothing is found
  assert.equal(lookup(TABLE, ''), null);
});

test('the default scope is always', () => {
  // Given a table with an always binding and a selected binding
  // When looking up each with no scope argument
  // Then the always binding is found and the selected one is not
  assert.equal(lookup(TABLE, 'v').desc, 'Select tool');
  assert.equal(lookup(TABLE, 'delete'), null);
});

// ---------- activeScope: the one question the board asks with nothing interacted ----------

test('the active scope is selected while anything is selected', () => {
  // Given a non-empty selection
  // When resolving the active scope
  // Then it is selected
  assert.equal(activeScope(true), 'selected');
});

test('the active scope is always with nothing selected', () => {
  // Given an empty selection
  // When resolving the active scope
  // Then it is always
  assert.equal(activeScope(false), 'always');
});

test('the scope vocabulary is exactly always and selected', () => {
  // Given the exported scope list
  // When it is compared to the two board scopes
  // Then it holds nothing else — no canvas, no item type
  assert.deepEqual([...SCOPES], ['always', 'selected']);
});

test('SCOPES holds exactly the two board scopes', () => {
  // Given the exported scope list
  // When it is read
  // Then it is always and selected, and no type name or canvas is in it
  assert.deepEqual([...SCOPES], ['always', 'selected']);
});

// ---------- isTextInput ----------
// The DOM's own rule for "the user is typing": a key or paste addressed to a field is the
// field's. It is not about item types — the tab-rename field is not an item.

test('a textarea is a text input', () => {
  // Given a textarea target
  // When it is tested
  // Then it is a text input
  assert.equal(isTextInput({ tagName: 'TEXTAREA' }), true);
});

test('an input is a text input', () => {
  // Given an input target
  // When it is tested
  // Then it is a text input
  assert.equal(isTextInput({ tagName: 'INPUT' }), true);
});

test('a contentEditable element is a text input', () => {
  // Given a contentEditable target
  // When it is tested
  // Then it is a text input
  assert.equal(isTextInput({ tagName: 'DIV', isContentEditable: true }), true);
});

test('a plain element is not a text input', () => {
  // Given a div with no contentEditable
  // When it is tested
  // Then it is not a text input
  assert.equal(isTextInput({ tagName: 'DIV' }), false);
});

test('a null or non-element target is not a text input', () => {
  // Given null, a string and the window
  // When each is tested
  // Then none is a text input
  assert.equal(isTextInput(null), false);
  assert.equal(isTextInput('x'), false);
  assert.equal(isTextInput({}), false);
});

// ---------- scopeMatches ----------

test('an always binding fires under both scopes', () => {
  // Given an always binding
  // When tested under each scope
  // Then it matches both
  assert.equal(scopeMatches('always', 'always'), true);
  assert.equal(scopeMatches('always', 'selected'), true);
});

test('a selected binding fires only under the selected scope', () => {
  // Given a selected binding
  // When tested under each scope
  // Then it matches selected and not always
  assert.equal(scopeMatches('selected', 'selected'), true);
  assert.equal(scopeMatches('selected', 'always'), false);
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
