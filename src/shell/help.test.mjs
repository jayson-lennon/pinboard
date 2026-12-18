// The shortcuts popup's pure half: how assembled key bindings are grouped for display. The DOM
// (Help, render) is screen-only and proved in e2e/help.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sections, MOUSE_GESTURES } from './help.js';
import { CONFIG, MOD_LABEL } from '../core/keys.js';

const binding = (slice, keys, when = 'always', desc = `${slice} ${keys}`) => ({ slice, keys, when, desc });

test('always bindings are grouped by slice into titled sections in display order, empty ones dropped', () => {
  // Given bindings from app, shell and draw
  const bindings = [binding('draw', ['v']), binding('app', ['ctrl+z']), binding('shell', ['n'])];
  // When they are grouped
  const out = sections(bindings);
  // Then the sections are General, Tabs, Draw tools in that order, and no other section appears
  assert.deepEqual(out.map((s) => s.title), ['General', 'Tabs', 'Draw tools']);
});

test('a section keeps its bindings in the order they were attached', () => {
  // Given two shell bindings attached n before h
  const bindings = [binding('shell', ['n']), binding('shell', ['h'])];
  // When they are grouped
  const out = sections(bindings);
  // Then the Tabs section lists n first and h second
  assert.deepEqual(out[0].bindings.map((r) => r.keys), [['n'], ['h']]);
});

test('selected bindings go under one "Selected items" section after the slice sections', () => {
  // Given the board's manipulation bindings and an always binding
  const bindings = [binding('board', ['delete'], 'selected'), binding('board', ['t'], 'always'), binding('shell', ['n'])];
  // When they are grouped
  const out = sections(bindings);
  // Then the board's t sits under Items, Delete sits under Selected items, and Selected items comes last
  assert.deepEqual(out.map((s) => s.title), ['Tabs', 'Items', 'Selected items']);
  assert.deepEqual(out.find((s) => s.title === 'Selected items').bindings.map((r) => r.keys), [['delete']]);
  assert.equal(out.find((s) => s.title === 'Selected items').bindings[0].items, true);
});

test('a binding with an unknown scope is grouped under its slice, never as its own section', () => {
  // Given a binding whose scope is not selected — whatever else it is
  const bindings = [binding('video', ['home'], 'video')];
  // When they are grouped
  const out = sections(bindings);
  // Then it sits under its slice's section, titled from the slice name: the popup has no
  // per-type grouping, because the key table never names a type
  assert.deepEqual(out.map((s) => s.title), ['Video']);
  assert.equal(out[0].bindings[0].items, false);
});

test('the notes slice has its own titled section, between Connections and Add', () => {
  // Given the notes binding beside the connections and import bindings
  const bindings = [binding('connections', ['g']), binding('notes', ['n']), binding('import', ['f3'])];
  // When they are grouped
  const out = sections(bindings);
  // Then the notes key sits under a section titled for what it is — Speaker notes, not a
  // heading made from the directory name — in its place in the display order
  assert.deepEqual(out.map((s) => s.title), ['Connections', 'Speaker notes', 'Add']);
  assert.deepEqual(out[1].bindings[0].keys, ['n']);
});

test('a section entry carries the binding\'s keys and description untouched', () => {
  // Given a binding with two keys and a description
  const bindings = [binding('shell', ['shift+/', 'escape'], 'always', 'Show keyboard shortcuts')];
  // When it is grouped
  const out = sections(bindings);
  // Then the entry holds the same keys and description
  assert.deepEqual(out[0].bindings[0], { keys: ['shift+/', 'escape'], desc: 'Show keyboard shortcuts', items: false });
});

test('the mouse gestures line names pan, zoom, interact, the modifier hold and Shift-click', () => {
  // Given the footer text
  // When it is read
  // Then it mentions each gesture the README sentence documents
  for (const word of ['pan', 'zoom', 'double-click', 'Shift-click']) assert.ok(MOUSE_GESTURES.includes(word), `footer lacks "${word}"`);
  // And the interact hold is named by the configured modifier's label
  assert.ok(MOUSE_GESTURES.includes(`hold ${MOD_LABEL[CONFIG.interactModifier]} =`), `footer lacks the ${MOD_LABEL[CONFIG.interactModifier]} hold`);
});

test('the mouse gestures line says how a follower takes leadership', () => {
  // Given the footer text
  // When it is read
  // Then it names the role control and what a click on a follower does
  for (const word of ['Leader | Follower', 'take leadership']) assert.ok(MOUSE_GESTURES.includes(word), `footer lacks "${word}"`);
});
