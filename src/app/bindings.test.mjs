// The binding table's integrity, against the ASSEMBLED rows (app/bindings.js). Each test is
// one rule from AGENTS.md's invariants: well-formed keys, no double binds, every key
// reachable from a real KeyboardEvent, Space/Enter/Tab never bound, browser chords left
// alone. These tests are what make a new key row safe to add in any slice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BINDINGS } from './bindings.js';
import { eventToKey, lookup } from '../core/keymap.js';
import { parseReadme } from '../../scripts/check_keybinds.mjs';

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
  // When each row is read
  // Then every row carries a description longer than three characters
  for (const b of BINDINGS) assert.ok(b.desc && b.desc.length > 3, `binding ${b.keys} needs a description`);
});

test('every binding is in a known scope', () => {
  // Given the assembled table
  // When each row's scope is read
  // Then it is "always" or "items"
  for (const b of BINDINGS) assert.ok(b.when === 'always' || b.when === 'items', `bad scope on ${b.keys}`);
});

test('every key name is well-formed', () => {
  // Given the assembled table
  // When each key is matched against the key grammar
  // Then it is an optional alphabetical modifier prefix plus a key name
  for (const { k } of everyKey()) assert.match(k, /^(?:(?:alt|ctrl|meta|shift)\+)*[a-z0-9_[\];',.\/\\=+-]+$/, `malformed key ${k}`);
});

test('no key is bound twice', () => {
  // Given the assembled table
  // When keys are collected
  // Then each appears once
  const seen = new Map();
  for (const { k, desc } of everyKey()) {
    assert.ok(!seen.has(k), `key ${k} bound twice: "${seen.get(k)}" and "${desc}"`);
    seen.set(k, desc);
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

test('an always-scoped tool key is found without a scope', () => {
  // Given the assembled table
  // When "v" is looked up with no scope
  // Then the select tool is found
  assert.equal(lookup(BINDINGS, 'v').desc, 'Select tool (return to item manipulation)');
});

test('an items-scoped key is hidden in the always scope', () => {
  // Given the assembled table
  // When "delete" is looked up in the always scope
  // Then it is not found
  assert.equal(lookup(BINDINGS, 'delete', 'always'), null);
});

test('an items-scoped key is found in the items scope', () => {
  // Given the assembled table
  // When "delete" is looked up in the items scope
  // Then it is found with its scope
  assert.equal(lookup(BINDINGS, 'delete', 'items').when, 'items');
});

test('an unbound key is not found', () => {
  // Given the assembled table
  // When an unbound name is looked up
  // Then it is not found
  assert.equal(lookup(BINDINGS, 'nope'), null);
});

// The README parser separates alternatives only on a whitespace-surrounded slash, because a
// key may itself be '/' (Shift+/ is ?). Each row below is one README table line.
const README_LINE = (cell) => parseReadme(`## Keyboard shortcuts\n| Key | Action |\n|---|---|\n| \`${cell}\` | Show help |\n`).keys;

test('a README cell whose key is a slash keeps the slash in the key', () => {
  // Given the cell `Shift+/ / Escape`
  // When the README is parsed
  // Then exactly two keys are found and the first still carries its slash
  const keys = [...README_LINE('Shift+/ / Escape').keys()];
  assert.deepEqual(keys, ['Shift+/', 'Escape']);
});

test('a README cell still splits on the alternatives separator', () => {
  // Given the cell `Delete / Backspace`
  // When the README is parsed
  // Then both alternatives are separate keys
  const keys = [...README_LINE('Delete / Backspace').keys()];
  assert.deepEqual(keys, ['Delete', 'Backspace']);
});

test('a README cell with a single key parses as one key', () => {
  // Given the cell `Ctrl+Z`
  // When the README is parsed
  // Then exactly one key is found
  const keys = [...README_LINE('Ctrl+Z').keys()];
  assert.deepEqual(keys, ['Ctrl+Z']);
});

test('the shortcuts popup is bound to Shift+/ (the ? key) in the always scope, by the shell', () => {
  // Given the assembled table
  // When "shift+/" is looked up in the always scope
  // Then the row is the shell's and is always in scope
  const row = lookup(BINDINGS, 'shift+/', 'always');
  assert.equal(row?.slice, 'shell');
  assert.equal(row?.when, 'always');
});
