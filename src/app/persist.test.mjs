// Unit tests for the persistence module: debounce, dirty tracking, flush on hide, and the
// listener-order guarantee board relies on. Timers, fetch and the beacon are injected so
// nothing here waits on a real clock or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installPersistence } from './persist.js';
import { Store, makeTab } from '../core/state.js';
import { Host } from './host.js';

// A persistence instance with every side effect captured. Returns the module plus the
// handles a test reads: fired timers, fetch calls, beacon calls, the event listeners.
// The folder the save names defaults to a fixed token; a test that cares passes its own.
function rig({ folder = () => 'folder-abc', stale = () => false, fetchOk = true, reply = null } = {}) {
  const timers = [];
  const fetches = [];
  const beacons = [];
  const docListeners = {};
  const winListeners = {};
  const globals = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { addEventListener: (t, fn) => { docListeners[t] = fn; }, visibilityState: 'visible' };
  globalThis.window = { addEventListener: (t, fn) => { winListeners[t] = fn; } };
  const store = new Store({ tabs: [makeTab('T')] });
  const host = new Host(store);
  const api = installPersistence(host, {
    fetchFn: async (url, init) => {
      fetches.push({ url, body: init.body });
      return { ok: fetchOk, json: async () => (fetchOk ? null : reply) };
    },
    beacon: (url, body) => { beacons.push({ url, body }); return true; },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    folder,
    stale,
  });
  return { store, host, api, timers, fetches, beacons, docListeners, winListeners, restore: () => { globalThis.document = globals.document; globalThis.window = globals.window; } };
}

test('a change on the store schedules exactly one save 1000 ms out', () => {
  // Given installed persistence over a store.
  const r = rig();

  // When the store emits a change.
  r.host.emit('change');

  // Then one timer is pending, at the debounce interval.
  assert.equal(r.timers.length, 1);
  assert.equal(r.timers[0].ms, 1000);
  r.restore();
});

test('a camera move on the store marks the board dirty', () => {
  // Given installed persistence over a clean store.
  const r = rig();
  r.store.dirty = false;

  // When the store emits a camera move.
  r.host.emit('camera');

  // Then the store is dirty — a pan must reach disk.
  assert.equal(r.store.dirty, true);
  r.restore();
});

test('firing the save posts the serialised board to /save and clears dirty', async () => {
  // Given a pending save.
  const r = rig();
  r.host.emit('change');
  r.store.dirty = true;

  // When the debounce fires.
  await r.timers[0].fn();

  // Then one POST went to /save carrying the board JSON and the folder, and dirty is cleared.
  assert.equal(r.fetches.length, 1);
  assert.equal(r.fetches[0].url, 'save?folder=folder-abc');
  assert.match(r.fetches[0].body, /"tabs"/);
  assert.equal(r.store.dirty, false);
  r.restore();
});

test('a failed save leaves the board dirty so the next change retries', async () => {
  // Given a store whose save will fail.
  const store = new Store({ tabs: [makeTab('T')] });
  const host = new Host(store);
  const timers = [];
  globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
  globalThis.window = { addEventListener() {} };
  installPersistence(host, {
    fetchFn: async () => { throw new Error('offline'); },
    setTimer: (fn) => { timers.push(fn); return 1; }, clearTimer: () => {},
  });

  // When the save fires.
  host.emit('change');
  await timers[0]();

  // Then the board is still dirty.
  assert.equal(store.dirty, true);
  delete globalThis.document; delete globalThis.window;
});

test('hiding the page while dirty flushes the board through sendBeacon', () => {
  // Given installed persistence and a dirty board.
  const r = rig();
  r.store.dirty = true;

  // When the document becomes hidden.
  globalThis.document.visibilityState = 'hidden';
  r.docListeners.visibilitychange();

  // Then the whole board was handed to the beacon, once, naming the folder in its URL.
  assert.equal(r.beacons.length, 1);
  assert.equal(r.beacons[0].url, 'save?folder=folder-abc');
  assert.match(r.beacons[0].body, /"tabs"/);
  r.restore();
});

test('hiding the page while clean sends nothing', () => {
  // Given installed persistence and a clean board.
  const r = rig();
  r.store.dirty = false;

  // When the document becomes hidden.
  globalThis.document.visibilityState = 'hidden';
  r.docListeners.visibilitychange();

  // Then the beacon is not used.
  assert.equal(r.beacons.length, 0);
  r.restore();
});

test('a pagehide while dirty flushes the board through sendBeacon', () => {
  // Given installed persistence and a dirty board.
  const r = rig();
  r.store.dirty = true;

  // When the page is being unloaded.
  r.winListeners.pagehide();

  // Then the board was handed to the beacon.
  assert.equal(r.beacons.length, 1);
  r.restore();
});

test('a refused save keeps the board dirty and hands the served folder to the guard', async () => {
  // Given a page whose save the server refuses because it serves another folder.
  const refused = [];
  const store = new Store({ tabs: [makeTab('T')] });
  const host = new Host(store);
  const timers = [];
  globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
  globalThis.window = { addEventListener() {} };
  installPersistence(host, {
    fetchFn: async () => ({ ok: false, json: async () => ({ error: 'another project folder is being served', folder: 'other' }) }),
    setTimer: (fn) => { timers.push(fn); return 1; }, clearTimer: () => {},
    folder: () => 'mine',
    onRefused: (folder) => { refused.push(folder); },
  });

  // When the save fires and the server answers 409 naming its own folder.
  host.emit('change');
  await timers[0]();

  // Then the board stays dirty, and the guard was told the folder actually served.
  assert.equal(store.dirty, true);
  assert.deepEqual(refused, ['other']);
  delete globalThis.document; delete globalThis.window;
});

test('a stale page schedules no save and beacons nothing', async () => {
  // Given a page whose server has moved to another folder.
  const r = rig({ stale: () => true });
  r.store.dirty = true;

  // When the page hides.
  globalThis.document.visibilityState = 'hidden';
  r.docListeners.visibilitychange();

  // Then no timer was scheduled and no beacon was sent: the reload owns what happens next.
  assert.equal(r.timers.length, 0);
  assert.equal(r.beacons.length, 0);
  r.restore();
});

test('a page that has not learned its folder sends an empty folder, never an untagged save', async () => {
  // Given a page whose first ping has not answered yet.
  const r = rig({ folder: () => null });
  r.store.dirty = true;

  // When the page hides.
  globalThis.document.visibilityState = 'hidden';
  r.docListeners.visibilitychange();

  // Then the beacon still names a folder key, empty — the server refuses it and writes nothing.
  assert.equal(r.beacons.length, 1);
  assert.equal(r.beacons[0].url, 'save?folder=');
  r.restore();
});
