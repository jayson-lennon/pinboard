// The shortcuts popup's pure half: how assembled key rows are grouped for display. The DOM
// (Help, render) is screen-only and proved in e2e/help.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sections, MOUSE_GESTURES } from './help.js';

const row = (slice, keys, when = 'always', desc = `${slice} ${keys}`) => ({ slice, keys, when, desc });

test('always rows are grouped by slice into titled sections in display order, empty ones dropped', () => {
  // Given rows from app, shell and draw
  const rows = [row('draw', ['v']), row('app', ['ctrl+z']), row('shell', ['n'])];
  // When they are grouped
  const out = sections(rows);
  // Then the sections are General, Tabs, Draw tools in that order, and no other section appears
  assert.deepEqual(out.map((s) => s.title), ['General', 'Tabs', 'Draw tools']);
});

test('a section keeps its rows in the order they were attached', () => {
  // Given two shell rows attached n before h
  const rows = [row('shell', ['n']), row('shell', ['h'])];
  // When they are grouped
  const out = sections(rows);
  // Then the Tabs section lists n first and h second
  assert.deepEqual(out[0].rows.map((r) => r.keys), [['n'], ['h']]);
});

test('selected rows go under one "Selected items" section after the slice sections', () => {
  // Given the board's manipulation rows and an always row
  const rows = [row('board', ['delete'], 'selected'), row('board', ['t'], 'always'), row('shell', ['n'])];
  // When they are grouped
  const out = sections(rows);
  // Then the board's t sits under Items, Delete sits under Selected items, and Selected items comes last
  assert.deepEqual(out.map((s) => s.title), ['Tabs', 'Items', 'Selected items']);
  assert.deepEqual(out.find((s) => s.title === 'Selected items').rows.map((r) => r.keys), [['delete']]);
  assert.equal(out.find((s) => s.title === 'Selected items').rows[0].items, true);
});

test('type-scoped rows get one section per type, titled by the type, after Selected items', () => {
  // Given the pdf's and the video's rows in attach order, plus a board selected row
  const rows = [row('pdf', ['ctrl+pagedown'], 'pdf'), row('video', ['home'], 'video'), row('board', ['delete'], 'selected')];
  // When they are grouped
  const out = sections(rows);
  // Then Selected items comes first, then the type sections in attach order — each holding only its own rows
  assert.deepEqual(out.map((s) => s.title), ['Selected items', 'PDF', 'Video']);
  assert.deepEqual(out.find((s) => s.title === 'Video').rows.map((r) => r.keys), [['home']]);
});

test('two types binding the same key each list it under their own section', () => {
  // Given home bound by video and by audio
  const rows = [row('video', ['home'], 'video'), row('audio', ['home'], 'audio')];
  // When they are grouped
  const out = sections(rows);
  // Then Video and Audio each list Home once
  assert.deepEqual(out.map((s) => s.title), ['Video', 'Audio']);
  for (const s of out) assert.deepEqual(s.rows.map((r) => r.keys), [['home']]);
});

test('a type the popup has never heard of is appended, titled by its capitalised name', () => {
  // Given a row scoped to an unknown type
  const rows = [row('html', ['x'], 'html')];
  // When they are grouped
  const out = sections(rows);
  // Then it is the final section, titled Html
  assert.deepEqual(out.map((s) => s.title), ['Html']);
});

test('a type row is not marked as a selection row', () => {
  // Given a type-scoped row
  const rows = [row('video', ['home'], 'video')];
  // When it is grouped
  const out = sections(rows);
  // Then it carries no selection marker — its section title says when it fires
  assert.equal(out[0].rows[0].items, false);
});

test('a section entry carries the row\'s keys and description untouched', () => {
  // Given a row with two keys and a description
  const rows = [row('shell', ['shift+/', 'escape'], 'always', 'Show keyboard shortcuts')];
  // When it is grouped
  const out = sections(rows);
  // Then the entry holds the same keys and description
  assert.deepEqual(out[0].rows[0], { keys: ['shift+/', 'escape'], desc: 'Show keyboard shortcuts', items: false });
});

test('the mouse gestures line names pan, zoom, interact and the Alt hold', () => {
  // Given the footer text
  // When it is read
  // Then it mentions each gesture the README sentence documents
  for (const word of ['pan', 'zoom', 'double-click', 'Alt']) assert.ok(MOUSE_GESTURES.includes(word), `footer lacks "${word}"`);
});
