// Unit tests for the importing indicator: the count, the text, the idempotent done(), and
// the 'importing' cell — what the unit tier can see without a browser. The pixel facts
// (it sits above the toasts, the spinner turns, nothing takes a click) are the e2e tier's.
//
// Importing touches `document`, so each test installs a minimal fake (an #importing element
// that knows its class, text and attributes) and restores the real global after. The host is
// duck-typed — a real Host would be a shell→app import, which the architecture checker
// rejects even in a test file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Importing, IMPORTING_ONE, importingText } from './importing.js';

// A fake element with the surface Importing uses: a class set, textContent, setAttribute.
function fakeEl() {
  const el = {
    classes: new Set(), textContent: '', attrs: {},
    classList: { toggle: (c, on) => (on ? el.classes.add(c) : el.classes.delete(c)) },
    setAttribute(k, v) { el.attrs[k] = v; },
  };
  return el;
}

// An Importing over a fake #importing and a duck-typed host.
function rig() {
  const saved = globalThis.document;
  const el = fakeEl();
  globalThis.document = { getElementById: (id) => (id === 'importing' ? el : null) };
  const cells = new Map();
  const host = { registerCell: (k, v) => cells.set(k, v), cell: (k) => cells.get(k) };
  const importing = new Importing(host);
  return { importing, el, cells, restore: () => { globalThis.document = saved; } };
}

test('a fresh indicator is hidden, empty, and aria-hidden', () => {
  // Given an indicator nothing has begun.
  const r = rig();

  // When constructed.
  // Then it carries no .on, no text, and is aria-hidden.
  assert.equal(r.el.classes.has('on'), false);
  assert.equal(r.el.textContent, '');
  assert.equal(r.el.attrs['aria-hidden'], 'true');
  r.restore();
});

test('begin() shows the indicator with the singular text and the cell exposes begin', () => {
  // Given a hidden indicator.
  const r = rig();

  // When one import begins through the cell.
  const done = r.cells.get('importing').begin();

  // Then it is on, reads the singular, and is no longer aria-hidden.
  assert.equal(r.el.classes.has('on'), true);
  assert.equal(r.el.textContent, 'Importing 1 item…');
  assert.equal(r.el.attrs['aria-hidden'], 'false');
  assert.equal(typeof done, 'function');
  r.restore();
});

test('two imports in flight read the plural count', () => {
  // Given one import in flight.
  const r = rig();
  r.cells.get('importing').begin();

  // When a second begins.
  r.cells.get('importing').begin();

  // Then the text is the plural with the count.
  assert.equal(r.el.textContent, 'Importing 2 items…');
  r.restore();
});

test('the count ticks down as an import finishes', () => {
  // Given two imports in flight.
  const r = rig();
  const first = r.cells.get('importing').begin();
  r.cells.get('importing').begin();

  // When one of them finishes.
  first();

  // Then the indicator is still on and reads the singular.
  assert.equal(r.el.classes.has('on'), true);
  assert.equal(r.el.textContent, 'Importing 1 item…');
  r.restore();
});

test('the indicator hides when the last import finishes', () => {
  // Given one import in flight.
  const r = rig();
  const done = r.cells.get('importing').begin();

  // When it finishes.
  done();

  // Then the indicator is hidden and empty.
  assert.equal(r.el.classes.has('on'), false);
  assert.equal(r.el.textContent, '');
  r.restore();
});

test('done() is idempotent: calling it twice decrements once', () => {
  // Given one import in flight.
  const r = rig();
  const done = r.cells.get('importing').begin();

  // When done is called twice.
  done();
  done();

  // Then the count is zero, not below, and a second begin reads one.
  assert.equal(r.el.classes.has('on'), false);
  r.cells.get('importing').begin();
  assert.equal(r.el.textContent, 'Importing 1 item…');
  r.restore();
});

test('importingText reads the singular for one and the plural otherwise', () => {
  // Given the counts one, two and five.
  // When formatting each.
  // Then one is the singular and the rest carry the count.
  assert.equal(importingText(1), IMPORTING_ONE);
  assert.equal(importingText(2), 'Importing 2 items…');
  assert.equal(importingText(5), 'Importing 5 items…');
});
