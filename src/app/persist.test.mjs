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
function rig({ folder = () => 'folder-abc', stale = () => false, fetchOk = true, reply = null, leader = () => true, page = () => null, roleKnown = () => true } = {}) {
  const timers = [];
  const fetches = [];
  const beacons = [];
  const roleListeners = [];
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
    leader,
    page,
    roleKnown,
    onRoleKnown: (fn) => { roleListeners.push(fn); return () => {}; },
  });
  return { store, host, api, timers, fetches, beacons, docListeners, winListeners, roleListeners, restore: () => { globalThis.document = globals.document; globalThis.window = globals.window; } };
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

// The leadership gate. `leader` is injected as the other dependencies are; a follower's store
// is still marked dirty by the boards it receives, so what is proved is that none of that
// reaches a save and the page does not keep a stale dirty flag.

test('a follower schedules no save on a change', () => {
  // Given a page that is a follower.
  const r = rig({ leader: () => false });

  // When the store emits a change and the debounce fires.
  r.host.emit('change');
  for (const t of r.timers) t.fn();

  // Then no save was sent.
  assert.equal(r.fetches.length, 0);
  assert.equal(r.beacons.length, 0);
});

test('a follower leaves the board clean, so taking leadership does not write a stale board', () => {
  // Given a follower whose store is dirty from a board it received.
  const r = rig({ leader: () => false });
  r.store.dirty = true;

  // When a change is emitted and the debounce fires.
  r.host.emit('change');
  for (const t of r.timers) t.fn();

  // Then the board is no longer dirty.
  assert.equal(r.store.dirty, false);
});

test('a follower sends no beacon when the tab hides', () => {
  // Given a follower with a dirty board.
  const r = rig({ leader: () => false });
  r.store.dirty = true;

  // When the page is hidden.
  r.docListeners.visibilitychange();
  r.winListeners.pagehide();

  // Then nothing was sent.
  assert.equal(r.beacons.length, 0);
  assert.equal(r.fetches.length, 0);
});

test('a leader saves as before, and names its page on the save', () => {
  // Given a leader whose sync session has told it its page id.
  const r = rig({ leader: () => true, page: () => 42 });

  // When the store emits a change and the debounce fires.
  r.host.emit('change');
  for (const t of r.timers) t.fn();

  // Then one save was sent, carrying the folder and the page.
  assert.equal(r.fetches.length, 1);
  assert.equal(r.fetches[0].url, 'save?folder=folder-abc&page=42');
});

// The role hold. A page boots believing it leads, so its boot save is scheduled before the
// socket has said otherwise; what is proved is that nothing leaves until the role is named.

test('a save scheduled before the role is known is held, and resumed on the debounce once it is', () => {
  // Given a page whose role the server has not named, with a change on the store.
  let known = false;
  const r = rig({ roleKnown: () => known });
  r.host.emit('change');

  // When the debounce fires before the role is known.
  for (const t of r.timers) t.fn();

  // Then no save left, and the board is still dirty.
  assert.equal(r.fetches.length, 0);
  assert.equal(r.store.dirty, true);

  // And when the role is named as leader, the save is resumed on the debounce, not sent at once.
  known = true;
  const before = r.timers.length;
  for (const fn of r.roleListeners) fn();
  assert.equal(r.fetches.length, 0);
  assert.equal(r.timers.length, before + 1);

  r.restore();
});

test('a held save is dropped, not sent, when the role named is follower', async () => {
  // Given a page whose role the server has not named, with a change on the store.
  let known = false;
  const r = rig({ roleKnown: () => known, leader: () => known ? false : true });
  r.host.emit('change');
  for (const t of r.timers) t.fn();
  assert.equal(r.fetches.length, 0);

  // When the role is named as follower.
  known = true;
  for (const fn of r.roleListeners) fn();
  await Promise.resolve();

  // Then nothing was sent, and the board is left clean.
  assert.equal(r.fetches.length, 0);
  assert.equal(r.store.dirty, false);

  r.restore();
});

test('a page hidden before the role is known sends no beacon', () => {
  // Given a page whose role the server has not named, with a dirty board.
  const r = rig({ roleKnown: () => false });
  r.store.dirty = true;

  // When the page is hidden.
  r.docListeners.visibilitychange();
  r.winListeners.pagehide();

  // Then no beacon left, so the board is still there to save once the role arrives.
  assert.equal(r.beacons.length, 0);
  assert.equal(r.store.dirty, true);

  r.restore();
});

test('a save held while the role is unsettled resumes on the debounce once a hello names it', async () => {
  // Given a page whose socket dropped — its role unsettled for the new connection — with a
  // change on the store, and the heartbeat asking for a save because the server is back.
  let known = true;
  const r = rig({ roleKnown: () => known });
  known = false;
  r.host.emit('change');
  r.api.saveNow();
  for (const t of r.timers) t.fn();
  assert.equal(r.fetches.length, 0);
  assert.equal(r.store.dirty, true);

  // When the socket reconnects and its hello names this page's role.
  known = true;
  const before = r.timers.length;
  for (const fn of r.roleListeners) fn();
  await Promise.resolve();

  // Then nothing went out at once, and the save was resumed on the debounce: one more timer.
  assert.equal(r.fetches.length, 0);
  assert.equal(r.timers.length, before + 1);
  assert.equal(r.timers.at(-1).ms, 1000);

  // And when it fires, the board lands.
  await r.timers.at(-1).fn();
  assert.equal(r.fetches.length, 1);
  assert.equal(r.store.dirty, false);

  r.restore();
});
