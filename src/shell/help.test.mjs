// The shortcuts popup's pure half: how assembled key rows are grouped for display. The DOM
// (Help, render) is screen-only and proved in e2e/help.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sections, MOUSE_GESTURES } from './help.js';

const row = (slice, keys, when = 'always', desc = `${slice} ${keys}`) => ({ slice, keys, when, desc });

test('rows are grouped by slice into titled sections in display order, empty ones dropped', () => {
  // Given rows from app, pdf and shell, in an order that is not the display order
  const rows = [row('pdf', ['ctrl+pagedown'], 'items'), row('app', ['ctrl+z']), row('shell', ['n'])];
  // When they are grouped
  const out = sections(rows);
  // Then the sections are General, Tabs, PDF in that order, and no other section appears
  assert.deepEqual(out.map((s) => s.title), ['General', 'Tabs', 'PDF']);
});

test('a section keeps its rows in the order they were attached', () => {
  // Given two shell rows attached n before h
  const rows = [row('shell', ['n']), row('shell', ['h'])];
  // When they are grouped
  const out = sections(rows);
  // Then the Tabs section lists n first and h second
  assert.deepEqual(out[0].rows.map((r) => r.keys), [['n'], ['h']]);
});

test('a row whose scope is "items" carries the selection marker and an always row does not', () => {
  // Given a board delete row (items scope) and a draw v row (always)
  const rows = [row('board', ['delete'], 'items'), row('draw', ['v'])];
  // When they are grouped
  const out = sections(rows);
  // Then the delete row is marked and the v row is not
  assert.equal(out.find((s) => s.title === 'Items').rows[0].items, true);
  assert.equal(out.find((s) => s.title === 'Draw tools').rows[0].items, false);
});

test('a slice with no known title is appended last, titled by its capitalised name', () => {
  // Given rows from pdf and a type the popup has never heard of
  const rows = [row('html', ['x']), row('pdf', ['home'], 'items')];
  // When they are grouped
  const out = sections(rows);
  // Then PDF comes first and Html is the final section
  assert.deepEqual(out.map((s) => s.title), ['PDF', 'Html']);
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
