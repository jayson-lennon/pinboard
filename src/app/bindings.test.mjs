// The binding table's integrity, against the ASSEMBLED bindings (app/bindings.js). Each test is
// one rule from AGENTS.md's invariants: well-formed keys, no double binds, every key
// reachable from a real KeyboardEvent, Space/Enter/Tab never bound, browser chords left
// alone. These tests are what make a new key binding safe to add in any slice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BINDINGS } from './bindings.js';
import { SCOPES, activeScope, eventToKey, isScope, lookup, scopeMatches } from '../core/keymap.js';
import { types } from '../items/index.js';

const ev = (key, code, m = {}) => ({
  key, code, ctrlKey: !!m.c, altKey: !!m.a, shiftKey: !!m.s, metaKey: !!m.mm,
});
// Physical e.code for each non-letter key name we bind.
const codeFor = {
  '[': 'BracketLeft', ']': 'BracketRight', '/': 'Slash',
  '0': 'Digit0',
  pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End',
  delete: 'Delete', backspace: 'Backspace', f2: 'F2', escape: 'Escape',
  arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown',
};
const everyKey = () => BINDINGS.flatMap((b) => b.keys.map((k) => ({ k, desc: b.desc })));

test('every binding has a description', () => {
  // Given the assembled table
  // When each binding is read
  // Then every binding carries a description longer than three characters
  for (const b of BINDINGS) assert.ok(b.desc && b.desc.length > 3, `binding ${b.keys} needs a description`);
});

test('every binding is in a known scope', () => {
  // Given the assembled table and the registry's type list
  const typeNames = types().map((t) => t.type);
  // When each binding's scope is read
  // Then it is canvas, always, selected, or a registered item type's name
  for (const b of BINDINGS) {
    assert.ok(isScope(b.when), `malformed scope on ${b.keys}: ${b.when}`);
    assert.ok(SCOPES.includes(b.when) || typeNames.includes(b.when), `unknown scope on ${b.keys}: ${b.when}`);
  }
});

test('every key name is well-formed', () => {
  // Given the assembled table
  // When each key is matched against the key grammar
  // Then it is an optional alphabetical modifier prefix plus a key name
  for (const { k } of everyKey()) assert.match(k, /^(?:(?:alt|ctrl|meta|shift)\+)*[a-z0-9_[\];',.\/\\=+-]+$/, `malformed key ${k}`);
});

test('no key is bound twice in the same scope', () => {
  // Given the assembled table
  // When (key, scope) pairs are collected
  // Then each pair appears once — the same key in two type scopes is legal
  const seen = new Map();
  for (const b of BINDINGS) for (const k of b.keys) {
    const pair = `${k}@${b.when}`;
    assert.ok(!seen.has(pair), `${pair} bound twice: "${seen.get(pair)}" and "${b.desc}"`);
    seen.set(pair, b.desc);
  }
});

test('a key that fires under a type scope is bound by at most one binding there', () => {
  // Given the assembled table and every registered type's scope
  // When each type scope is resolved the way a key press is
  // Then every key bound in it resolves to exactly one binding
  const bindings = BINDINGS;
  for (const t of types()) for (const b of bindings) {
    if (!b.keys.length) continue;
    for (const k of b.keys) {
      const hits = bindings.filter((r) => r.keys.includes(k) && scopeMatches(r.when, t.type));
      assert.ok(hits.length <= 1, `key ${k} fires ${hits.length} times in the ${t.type} scope`);
    }
  }
});

test('every bound key can be produced from a KeyboardEvent', () => {
  // Given the assembled table
  // When each key is round-tripped through eventToKey with its physical code
  // Then the resolved name is the bound name
  for (const { k } of everyKey()) {
    const parts = k.split('+');
    const name = parts.pop();
    const code = codeFor[name] || (/^[a-z]$/.test(name) ? 'Key' + name.toUpperCase() : null);
    assert.ok(code, `test needs a code for ${name}`);
    assert.equal(eventToKey(ev(name, code, { c: parts.includes('ctrl'), a: parts.includes('alt'), s: parts.includes('shift'), mm: parts.includes('meta') })), k, `no KeyboardEvent produces ${k}`);
  }
});

test('Space is never bound', () => {
  // Given the assembled table
  // When every key is read
  // Then none is Space, alone or in a chord
  for (const { k } of everyKey()) assert.ok(!/(^|\+)space$/.test(k), `Space is bound: ${k}`);
});

test('Enter is never bound', () => {
  // Given the assembled table
  // When every key is read
  // Then none is Enter, alone or in a chord
  for (const { k } of everyKey()) assert.ok(!/(^|\+)enter$/.test(k), `Enter is bound: ${k}`);
});

test('Tab is never bound', () => {
  // Given the assembled table
  // When every key is read
  // Then none is Tab, alone or in a chord
  for (const { k } of everyKey()) assert.ok(!/(^|\+)tab$/.test(k), `Tab is bound: ${k}`);
});

test('no browser-owned chord is bound', () => {
  // Given the assembled table
  // When the browser's own shortcuts are checked
  // Then none of them is bound
  const all = everyKey().map((x) => x.k);
  for (const k of ['ctrl+p', 'ctrl+f', 'ctrl+w', 'ctrl+t', 'ctrl+n', 'ctrl+r']) assert.ok(!all.includes(k), `${k} is browser-owned`);
});

test('an always-scoped tool key is found in the canvas scope', () => {
  // Given the assembled table
  // When "v" is looked up with nothing interacted
  // Then the select tool is found
  assert.equal(lookup(BINDINGS, 'v').desc, 'Select tool (return to item manipulation)');
});

test('a selected-scoped key is hidden on the canvas', () => {
  // Given the assembled table
  // When "delete" is looked up with nothing selected or interacted
  // Then it is not found
  assert.equal(lookup(BINDINGS, 'delete', 'canvas'), null);
});

test('a selected-scoped key is found in the selected scope', () => {
  // Given the assembled table
  // When "delete" is looked up with something selected
  // Then it is found with its scope
  assert.equal(lookup(BINDINGS, 'delete', 'selected').when, 'selected');
});

test('a selected-scoped key still fires while an item is interacted', () => {
  // Given the assembled table
  // When "delete" is looked up while a video is interacted
  // Then it is found — Delete must still delete an interacted item
  assert.equal(lookup(BINDINGS, 'delete', 'video').when, 'selected');
});

test('the video mark keys are found only in the video scope', () => {
  // Given the assembled table
  // When "home" is looked up in the canvas, selected, and video scopes
  // Then only the video scope finds a binding, and it is the video's
  assert.equal(lookup(BINDINGS, 'home', 'canvas'), null);
  assert.equal(lookup(BINDINGS, 'home', 'selected'), null);
  const binding = lookup(BINDINGS, 'home', 'video');
  assert.equal(binding?.slice, 'video');
  assert.equal(binding?.when, 'video');
});

test('the PDF page keys are found only in the pdf scope', () => {
  // Given the assembled table
  // When "ctrl+pagedown" is looked up with nothing interacted and with a PDF interacted
  // Then nothing is found on the canvas and the pdf's binding is found in its scope
  assert.equal(lookup(BINDINGS, 'ctrl+pagedown', 'canvas'), null);
  assert.equal(lookup(BINDINGS, 'ctrl+pagedown', 'pdf')?.when, 'pdf');
});

test('the scope is resolved from the interacted item, never from the selection', () => {
  // Given a selection and nothing interacted, then an interacted audio item with no selection
  // When the active scope is resolved
  // Then it is selected in the first case and audio in the second
  assert.equal(activeScope(null, true), 'selected');
  assert.equal(activeScope('audio', false), 'audio');
});

test('an unbound key is not found', () => {
  // Given the assembled table
  // When an unbound name is looked up
  // Then it is not found
  assert.equal(lookup(BINDINGS, 'nope'), null);
});

test('the shortcuts popup is bound to Shift+/ (the ? key) in the always scope, by the shell', () => {
  // Given the assembled table
  // When "shift+/" is looked up in the canvas scope
  // Then the binding is the shell's and is always in scope
  const binding = lookup(BINDINGS, 'shift+/', 'canvas');
  assert.equal(binding?.slice, 'shell');
  assert.equal(binding?.when, 'always');
});
