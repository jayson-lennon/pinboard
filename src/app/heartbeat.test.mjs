// Unit tests for the heartbeat: the online/offline edges, the cadence on each side, and the
// in-flight lock. fetch and the timers are injected, so nothing here waits on a real clock —
// every assertion is a call count or the delay of a scheduled timer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installHeartbeat, FOLDER_HEADER } from './heartbeat.js';

// A heartbeat whose fetch is scripted by the test. `fetchFn` defaults to answering ok.
// `timers` records every setTimer call as { fn, ms }; the install-time probe has already
// run and resolved by the time the rig returns, so `fetches` holds that first probe.
// `answers` holds the folder each successful probe reported to onAnswer.
async function rig(fetchFn = async () => ({ ok: true, headers: { get: () => null } })) {
  const timers = [];
  const fetches = [];
  const edges = { offline: 0, online: 0 };
  const answers = [];
  const api = installHeartbeat({
    fetchFn: async (url, init) => { fetches.push({ url, init }); return fetchFn(url, init); },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    onOffline: () => { edges.offline++; },
    onOnline: () => { edges.online++; },
    onAnswer: (folder) => { answers.push(folder); },
  });
  // Let the install-time probe settle.
  await Promise.resolve();
  await Promise.resolve();
  return { api, timers, fetches, edges, answers };
}

// The delay of the last scheduled timer: the cadence the heartbeat will keep from here.
const nextDelay = (r) => r.timers.at(-1).ms;

test('a probe that is answered ok keeps the heartbeat online and schedules the next in 5 s', async () => {
  // Given a heartbeat whose server answers
  const r = await rig();

  // When the install-time probe settles
  // Then it was a HEAD on ping, no offline edge fired, and the healthy cadence is 5 s
  assert.equal(r.fetches.length, 1);
  assert.equal(r.fetches[0].url, 'ping');
  assert.equal(r.fetches[0].init.method, 'HEAD');
  assert.equal(r.edges.offline, 0);
  assert.equal(r.api.state(), 'online');
  assert.equal(nextDelay(r), 5000);
});

test('a probe that throws flips the heartbeat offline and schedules the next in 2 s', async () => {
  // Given a heartbeat whose server refuses the connection
  const r = await rig(async () => { throw new Error('refused'); });

  // When the install-time probe is refused
  // Then one offline edge fired, the state is offline, and the cadence is 2 s
  assert.equal(r.edges.offline, 1);
  assert.equal(r.api.state(), 'offline');
  assert.equal(nextDelay(r), 2000);
});

test('a probe answered ok after an outage flips the heartbeat back online at the 5 s cadence', async () => {
  // Given an offline heartbeat (its install probe was refused)
  let refuse = true;
  const r = await rig(async () => { if (refuse) throw new Error('refused'); return { ok: true }; });
  assert.equal(r.api.state(), 'offline');

  // When the server answers again
  refuse = false;
  await r.api.beat();

  // Then one online edge fired, the state is online, and the cadence is 5 s
  assert.equal(r.edges.online, 1);
  assert.equal(r.api.state(), 'online');
  assert.equal(nextDelay(r), 5000);
});

test('a probe already in flight makes a second beat a no-op', async () => {
  // Given a heartbeat whose probe never resolves
  let release;
  const r = await rig(() => new Promise((res) => { release = res; }));
  // Let the install probe start (it is now hanging).
  await Promise.resolve();
  await Promise.resolve();
  const before = r.fetches.length;

  // When beat() is called while the probe is in flight
  await r.api.beat();

  // Then no second request was issued
  assert.equal(r.fetches.length, before);
  release({ ok: true });
  await Promise.resolve();
  await Promise.resolve();
});

test('a probe answered with a non-2xx counts as offline', async () => {
  // Given an online heartbeat whose server answers 500
  const r = await rig(async () => ({ ok: false }));

  // When the install-time probe settles
  // Then the heartbeat is offline: a server answering wrongly is not answering
  assert.equal(r.edges.offline, 1);
  assert.equal(r.api.state(), 'offline');
  assert.equal(nextDelay(r), 2000);
});

test('a probe that never answers is aborted and counts as offline', async () => {
  // Given a heartbeat whose fetch honours the abort signal and otherwise hangs
  const r = await rig((_url, { signal }) => new Promise((_res, rej) => {
    signal.addEventListener('abort', () => rej(new Error('aborted')));
  }));
  // The install probe is in flight; the abort timer is the LAST timer set so far
  // (the reschedule has not happened yet). Fire it.
  const abort = r.timers.at(-1);
  assert.equal(abort.ms, 2000, 'the abort timer is the probe timeout');

  // When the probe timeout fires
  abort.fn();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  // Then the heartbeat is offline and keeps the 2 s cadence
  assert.equal(r.edges.offline, 1);
  assert.equal(r.api.state(), 'offline');
  assert.equal(nextDelay(r), 2000);
});

test('two failed probes in a row fire the offline edge once', async () => {
  // Given an offline heartbeat
  const r = await rig(async () => { throw new Error('refused'); });
  assert.equal(r.edges.offline, 1);

  // When the next probe is refused too
  await r.api.beat();

  // Then the edge did not fire a second time
  assert.equal(r.edges.offline, 1);
  assert.equal(r.api.state(), 'offline');
});

test('stop() cancels the next probe and a later beat() restarts the cycle', async () => {
  // Given an online heartbeat with a probe scheduled
  const cleared = [];
  const timers = [];
  const api = installHeartbeat({
    fetchFn: async () => ({ ok: true }),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: (h) => { cleared.push(h); },
  });
  await Promise.resolve();
  await Promise.resolve();

  // When the heartbeat is stopped
  api.stop();

  // Then the scheduled probe was cleared (after the install probe cleared its own abort
  // timer), and a manual beat() schedules a fresh one
  assert.deepEqual(cleared, [1, 2], 'the abort timer, then the reschedule timer');
  await api.beat();
  assert.equal(timers.at(-1).ms, 5000);
});

test('every answered probe reports the folder the server serves', async () => {
  // Given a server answering every probe with its folder header.
  let folder = 'a';
  const r = await rig(async () => ({ ok: true, headers: { get: (name) => (name === FOLDER_HEADER ? folder : null) } }));

  // When the server is swapped to another folder and the next probe answers.
  folder = 'b';
  await r.api.beat();

  // Then onAnswer saw the first folder, then the other — on every answer, not only an edge.
  assert.deepEqual(r.answers, ['a', 'b']);
});

test('a probe answered without a folder header reports null', async () => {
  // Given a server whose probe carries no folder header.
  const r = await rig(async () => ({ ok: true, headers: { get: () => null } }));

  // When the install-time probe settles.
  // Then onAnswer heard null, which the guard ignores rather than reading as a mismatch.
  assert.deepEqual(r.answers, [null]);
});
