// The shortcuts popup's pure half: how assembled key bindings are grouped for display. The DOM
// (Help, render) is screen-only and proved in e2e/help.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sections, MOUSE_GESTURES } from './help.js';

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

test('type-scoped bindings get one section per type, titled by the type, after Selected items', () => {
  // Given the pdf's and the video's bindings in attach order, plus a board selected binding
  const bindings = [binding('pdf', ['ctrl+pagedown'], 'pdf'), binding('video', ['home'], 'video'), binding('board', ['delete'], 'selected')];
  // When they are grouped
  const out = sections(bindings);
  // Then Selected items comes first, then the type sections in attach order — each holding only its own bindings
  assert.deepEqual(out.map((s) => s.title), ['Selected items', 'PDF', 'Video']);
  assert.deepEqual(out.find((s) => s.title === 'Video').bindings.map((r) => r.keys), [['home']]);
});

test('two types binding the same key each list it under their own section', () => {
  // Given home bound by video and by audio
  const bindings = [binding('video', ['home'], 'video'), binding('audio', ['home'], 'audio')];
  // When they are grouped
  const out = sections(bindings);
  // Then Video and Audio each list Home once
  assert.deepEqual(out.map((s) => s.title), ['Video', 'Audio']);
  for (const s of out) assert.deepEqual(s.bindings.map((r) => r.keys), [['home']]);
});

test('a type the popup has never heard of is appended, titled by its capitalised name', () => {
  // Given a binding scoped to an unknown type
  const bindings = [binding('html', ['x'], 'html')];
  // When they are grouped
  const out = sections(bindings);
  // Then it is the final section, titled Html
  assert.deepEqual(out.map((s) => s.title), ['Html']);
});

test('a type binding is not marked as a selection binding', () => {
  // Given a type-scoped binding
  const bindings = [binding('video', ['home'], 'video')];
  // When it is grouped
  const out = sections(bindings);
  // Then it carries no selection marker — its section title says when it fires
  assert.equal(out[0].bindings[0].items, false);
});

test('a section entry carries the binding\'s keys and description untouched', () => {
  // Given a binding with two keys and a description
  const bindings = [binding('shell', ['shift+/', 'escape'], 'always', 'Show keyboard shortcuts')];
  // When it is grouped
  const out = sections(bindings);
  // Then the entry holds the same keys and description
  assert.deepEqual(out[0].bindings[0], { keys: ['shift+/', 'escape'], desc: 'Show keyboard shortcuts', items: false });
});

test('the mouse gestures line names pan, zoom, interact and the Alt hold', () => {
  // Given the footer text
  // When it is read
  // Then it mentions each gesture the README sentence documents
  for (const word of ['pan', 'zoom', 'double-click', 'Alt']) assert.ok(MOUSE_GESTURES.includes(word), `footer lacks "${word}"`);
});
