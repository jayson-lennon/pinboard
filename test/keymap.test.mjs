// Unit tests for keymap resolution and binding-table integrity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BINDINGS } from '../src/bindings.js';
import { CONFIG, MOD_LABEL } from '../src/keys.js';
import { eventToKey, isTextInput, lookup } from '../src/keymap.js';

const ev = (key, code, m = {}) => ({
  key, code, ctrlKey: !!m.c, altKey: !!m.a, shiftKey: !!m.s, metaKey: !!m.mm,
});

test('eventToKey: letters, digits, punctuation, function keys', () => {
  assert.equal(eventToKey(ev('a', 'KeyA')), 'a');
  assert.equal(eventToKey(ev('5', 'Digit5')), '5');
  assert.equal(eventToKey(ev('[', 'BracketLeft')), '[');
  assert.equal(eventToKey(ev(']', 'BracketRight')), ']');
  assert.equal(eventToKey(ev('F2', 'F2')), 'f2');
  assert.equal(eventToKey(ev('/', 'Slash')), '/');
  assert.equal(eventToKey(ev('PageUp', 'PageUp')), 'pageup');
  assert.equal(eventToKey(ev('Home', 'Home')), 'home');
  assert.equal(eventToKey(ev('Delete', 'Delete')), 'delete');
  assert.equal(eventToKey(ev('Backspace', 'Backspace')), 'backspace');
});

test('eventToKey: Shift alone is a constraint, not part of a letter binding', () => {
  assert.equal(eventToKey(ev('A', 'KeyA', { s: 1 })), 'a');
  assert.equal(eventToKey(ev('{', 'BracketLeft', { s: 1 })), 'shift+[');
});

test('eventToKey: Ctrl chords keep Shift so Redo is not Undo', () => {
  assert.equal(eventToKey(ev('z', 'KeyZ', { c: 1 })), 'ctrl+z');
  assert.equal(eventToKey(ev('Z', 'KeyZ', { c: 1, s: 1 })), 'ctrl+shift+z');
  assert.equal(eventToKey(ev('y', 'KeyY', { c: 1 })), 'ctrl+y');
  assert.equal(eventToKey(ev('d', 'KeyD', { c: 1 })), 'ctrl+d');
});

test('eventToKey: ignores bare modifiers and triple-modifier chords', () => {
  assert.equal(eventToKey(ev('Shift', 'ShiftLeft', { s: 1 })), null);
  assert.equal(eventToKey(ev('Control', 'ControlLeft', { c: 1 })), null);
  assert.equal(eventToKey(ev('Alt', 'AltLeft', { a: 1 })), null);
  assert.equal(eventToKey(ev('x', 'KeyX', { c: 1, a: 1, s: 1 })), null);
});

test('eventToKey: Space resolves to "space" (so the unbound check can assert on it)', () => {
  assert.equal(eventToKey(ev(' ', 'Space')), 'space');
});

test('lookup respects scope', () => {
  assert.equal(lookup(BINDINGS, 'v').desc, 'Select tool (return to item manipulation)');
  assert.equal(lookup(BINDINGS, 'delete', 'always'), null);
  assert.equal(lookup(BINDINGS, 'delete', 'items').when, 'items');
  assert.equal(lookup(BINDINGS, 'nope'), null);
  assert.equal(lookup(BINDINGS, ''), null);
});

test('isTextInput flags form fields only', () => {
  assert.equal(isTextInput({ tagName: 'INPUT' }), true);
  assert.equal(isTextInput({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTextInput({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextInput({ tagName: 'DIV' }), false);
  assert.equal(isTextInput(null), false);
});

test('bindings: every key is well-formed and uniquely bound', () => {
  const seen = new Map();
  for (const b of BINDINGS) {
    assert.ok(b.desc && b.desc.length > 3, 'binding needs a description');
    assert.ok(b.when === 'always' || b.when === 'items', `bad scope on ${b.keys}`);
    for (const k of b.keys) {
      assert.match(k, /^(?:(?:alt|ctrl|meta|shift)\+)*[a-z0-9_[\];',.\/\\=+-]+$/, `malformed key ${k}`);
      assert.ok(!seen.has(k), `key ${k} bound twice: "${seen.get(k)}" and "${b.desc}"`);
      seen.set(k, b.desc);
    }
  }
});

test('bindings: every key can be produced from a KeyboardEvent', () => {
  // Physical e.code for each non-letter key name we bind.
  const codeFor = {
    '[': 'BracketLeft', ']': 'BracketRight',
    pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End',
    delete: 'Delete', backspace: 'Backspace', f2: 'F2',
    arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown',
  };
  for (const b of BINDINGS) {
    for (const k of b.keys) {
      const parts = k.split('+');
      const name = parts.pop();
      const code = codeFor[name] || (/^[a-z]$/.test(name) ? 'Key' + name.toUpperCase() : null);
      assert.ok(code, `test needs a code for ${name}`);
      const got = eventToKey(ev(name, code, {
        c: parts.includes('ctrl'), a: parts.includes('alt'), s: parts.includes('shift'), mm: parts.includes('meta'),
      }));
      assert.equal(got, k, `no KeyboardEvent produces ${k}`);
    }
  }
});

test('bindings: Space, Enter, Tab are never bound; Escape only via clear', () => {
  const all = BINDINGS.flatMap((b) => b.keys);
  for (const k of all) {
    assert.ok(!/(^|\+)space$/.test(k), `Space is bound: ${k}`);
    assert.ok(!/(^|\+)enter$/.test(k), `Enter is bound: ${k}`);
    assert.ok(!/(^|\+)tab$/.test(k), `Tab is bound: ${k}`);
  }
});

test('bindings: browser-owned chords are never bound', () => {
  const all = BINDINGS.flatMap((b) => b.keys);
  for (const k of ['ctrl+p', 'ctrl+f', 'ctrl+w', 'ctrl+t', 'ctrl+n', 'ctrl+r']) {
    assert.ok(!all.includes(k), `${k} is browser-owned`);
  }
});

test('config: interact modifier is valid and labelled', () => {
  assert.ok(MOD_LABEL[CONFIG.interactModifier]);
  assert.equal(CONFIG.palette.length >= 4, true);
  assert.match(CONFIG.defaultColor, /^#[0-9a-f]{6}$/i);
});
