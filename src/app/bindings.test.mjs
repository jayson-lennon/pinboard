// The binding table's integrity, against the ASSEMBLED bindings (app/bindings.js). Each test is
// one rule from AGENTS.md's invariants: well-formed keys, no double binds, every key
// reachable from a real KeyboardEvent, Space/Enter/Tab never bound, browser chords left
// alone. These tests are what make a new key binding safe to add in any slice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BINDINGS } from './bindings.js';
import { Host } from './host.js';
import { Store } from '../core/state.js';
import { SCOPES, activeScope, eventToKey, lookup } from '../core/keymap.js';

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

test('every binding is in a board scope', () => {
  // Given the assembled table
  // When each binding's scope is read
  // Then it is always or selected — the table is about the board and names no item type
  for (const b of BINDINGS) assert.ok(SCOPES.includes(b.when), `unknown scope on ${b.keys}: ${b.when}`);
});

test('every key name is well-formed', () => {
  // Given the assembled table
  // When each key is matched against the key grammar
  // Then it is an optional alphabetical modifier prefix plus a key name
  for (const { k } of everyKey()) assert.match(k, /^(?:(?:alt|ctrl|meta|shift)\+)*[a-z0-9_[\];',.\/\\=+-]+$/, `malformed key ${k}`);
});

test('no key is bound twice', () => {
  // Given the assembled table
  // When every key is collected
  // Then each appears once — items own their own keys, so the table never needs two meanings
  const seen = new Map();
  for (const b of BINDINGS) for (const k of b.keys) {
    assert.ok(!seen.has(k), `${k} bound twice: "${seen.get(k)}" and "${b.desc}"`);
    seen.set(k, b.desc);
  }
});

test('the host refuses a second binding for a key', () => {
  // Given a host with one binding for a key
  const host = new Host(new Store());
  host.attachBindings([{ slice: 'a', keys: ['f9'], when: 'always', desc: 'first' }]);
  // When another slice binds the same key in the other scope
  // Then the host throws — one key, one binding, whatever the scope
  assert.throws(() => host.attachBindings([{ slice: 'b', keys: ['f9'], when: 'selected', desc: 'second' }]), /"f9" is bound by both "a" and "b"/);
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

test('an always-scoped tool key is found with nothing selected', () => {
  // Given the assembled table
  // When "v" is looked up with nothing selected
  // Then the select tool is found
  assert.equal(lookup(BINDINGS, 'v').desc, 'Select tool (return to item manipulation)');
});

test('a selected-scoped key is not found with nothing selected', () => {
  // Given the assembled table
  // When "delete" is looked up with nothing selected
  // Then it is not found
  assert.equal(lookup(BINDINGS, 'delete', 'always'), null);
});

test('a selected-scoped key is found in the selected scope', () => {
  // Given the assembled table
  // When "delete" is looked up with something selected
  // Then it is found with its scope
  assert.equal(lookup(BINDINGS, 'delete', 'selected').when, 'selected');
});

test('no item content key is in the table', () => {
  // Given the assembled table
  // When the mark keys and the PDF page keys are looked up in every board scope
  // Then none is found — a player's keys are the player's own, handled on its element
  for (const k of ['home', 'end', 'shift+home', 'ctrl+pageup', 'ctrl+pagedown']) {
    assert.equal(lookup(BINDINGS, k, 'always'), null, k);
    assert.equal(lookup(BINDINGS, k, 'selected'), null, k);
  }
});

test('the scope is resolved from the selection alone', () => {
  // Given a selection, then none
  // When the active scope is resolved
  // Then it is selected, then always
  assert.equal(activeScope(true), 'selected');
  assert.equal(activeScope(false), 'always');
});

test('an unbound key is not found', () => {
  // Given the assembled table
  // When an unbound name is looked up
  // Then it is not found
  assert.equal(lookup(BINDINGS, 'nope'), null);
});

test('n toggles the speaker notes layer: bound once, by the notes slice, and new tab has no key', () => {
  // Given the assembled table
  // When every binding keyed n is collected, and every shell binding's description is read
  const keyed = BINDINGS.filter((b) => b.keys.includes('n'));
  const shellDescs = BINDINGS.filter((b) => b.slice === 'shell').map((b) => b.desc);
  // Then exactly one binding owns n, it is the notes slice's, and no shell binding makes a tab
  assert.equal(keyed.length, 1);
  assert.equal(keyed[0].slice, 'notes');
  assert.equal(keyed[0].when, 'always');
  assert.ok(!shellDescs.some((d) => /new tab/i.test(d)), 'new tab has no key: the rail button and PageDown make one');
});

test('the shortcuts popup is bound to Shift+/ (the ? key) in the always scope, by the shell', () => {
  // Given the assembled table
  // When "shift+/" is looked up with nothing selected
  // Then the binding is the shell's and is always in scope
  const binding = lookup(BINDINGS, 'shift+/');
  assert.equal(binding?.slice, 'shell');
  assert.equal(binding?.when, 'always');
});
