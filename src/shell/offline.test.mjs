// Unit tests for the server-offline overlay: what the unit tier can see without a browser —
// the text, the 'offline' cell, and that show/hide are idempotent and leave nothing behind.
// The pixel facts (it covers the viewport, nothing below takes a click) are the e2e tier's.
//
// Offline touches `document`, so each test installs a minimal fake (an #app that collects its
// children, elements that know their own class, attributes, text and parent) and restores
// the real global after. The host is duck-typed — a real Host would be a shell→app import,
// which the architecture checker rejects even in a test file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Offline, OFFLINE_TEXT } from './offline.js';

// A fake element: enough of the DOM surface Offline uses (className, setAttribute,
// textContent, appendChild, remove), with a `removed` flag so a test can see hide() worked.
function fakeEl() {
  return {
    className: '', attrs: {}, textContent: '', children: [], parent: null, removed: 0,
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { c.parent = this; this.children.push(c); },
    remove() { this.removed++; if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this.parent = null; },
  };
}

// An Offline over a fake #app and a duck-typed host. Returns the overlay, the app (whose
// children are the backdrops in the DOM), the cells, and a restore() for the global.
function rig() {
  const saved = globalThis.document;
  const app = fakeEl();
  globalThis.document = { getElementById: (id) => (id === 'app' ? app : null), createElement: fakeEl };
  const cells = new Map();
  const host = { registerCell: (k, v) => cells.set(k, v), cell: (k) => cells.get(k) };
  const offline = new Offline(host);
  return { offline, app, cells, restore: () => { globalThis.document = saved; } };
}

const backdrops = (app) => app.children.filter((c) => c.className === 'offline-backdrop');

test('show() puts one backdrop carrying the exact text on #app and the offline cell reads true', () => {
  // Given an overlay that is down
  const r = rig();

  // When the overlay is shown
  r.offline.show();

  // Then exactly one .offline-backdrop is on #app, its alert panel holds the text, and the
  // cell the key dispatcher reads is true
  const [bd] = backdrops(r.app);
  assert.equal(backdrops(r.app).length, 1);
  assert.equal(bd.children.length, 1);
  assert.equal(bd.children[0].className, 'offline-panel');
  assert.equal(bd.children[0].attrs.role, 'alert');
  assert.equal(bd.children[0].textContent, OFFLINE_TEXT);
  assert.equal(OFFLINE_TEXT, 'Server offline. Restart pinboard server');
  assert.equal(r.cells.get('offline').get(), true);
  r.restore();
});

test('show() twice leaves one backdrop, not two', () => {
  // Given the overlay shown
  const r = rig();
  r.offline.show();

  // When show() is called again
  r.offline.show();

  // Then there is still exactly one backdrop
  assert.equal(backdrops(r.app).length, 1);
  r.restore();
});

test('hide() removes the backdrop and the offline cell reads false', () => {
  // Given the overlay shown
  const r = rig();
  r.offline.show();
  const [bd] = backdrops(r.app);

  // When the overlay is hidden
  r.offline.hide();

  // Then the backdrop is off #app (removed outright, not hidden) and the cell is false
  assert.equal(backdrops(r.app).length, 0);
  assert.equal(bd.removed, 1);
  assert.equal(r.cells.get('offline').get(), false);
  r.restore();
});

test('hide() on an overlay that was never shown does nothing and throws nothing', () => {
  // Given an overlay that is down
  const r = rig();

  // When hide() is called
  r.offline.hide();

  // Then #app is untouched and the cell reads false
  assert.equal(r.app.children.length, 0);
  assert.equal(r.cells.get('offline').get(), false);
  r.restore();
});
