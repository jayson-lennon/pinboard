// The scrub queue: every rule of "latest wins, depth one" pinned against a counted seek and a
// captured tick. No clock: the test fires the tick itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeScrubQueue, SCRUB_TICK_MS } from './scrub.js';

// A queue whose seek is counted, whose tick is captured for the test to fire, and whose
// timers are recorded so a test can assert the tick was cleared.
function harness() {
  const seeks = [];
  let tick = null;
  const cleared = [];
  const q = makeScrubQueue({
    seek: (t) => seeks.push(t),
    setInterval: (fn, ms) => { tick = { fn, ms }; return 'timer'; },
    clearInterval: (id) => cleared.push(id),
  });
  return { q, seeks, fire: () => tick.fn(), cleared, get ticked() { return !!tick; } };
}

test('the tick is fifty milliseconds — at most twenty seeks a second', () => {
  // Given a queue
  // When its tick length is read
  // Then it is fifty milliseconds
  assert.equal(SCRUB_TICK_MS, 50);
});

test('a press seeks at once, so the first frame answers the press', () => {
  // Given a queue
  const h = harness();
  // When a scrub starts at 5
  h.q.start(5);
  // Then exactly one seek was issued, to 5
  assert.deepEqual(h.seeks, [5]);
});

test('a move never seeks — it only names the target', () => {
  // Given a scrub in progress, its first seek issued
  const h = harness();
  h.q.start(0);
  // When the pointer moves thirty times and no tick fires
  for (let i = 1; i <= 30; i++) h.q.move(i);
  // Then there is still only the one seek
  assert.deepEqual(h.seeks, [0]);
});

test('one tick after many moves seeks once, to the latest position', () => {
  // Given a scrub whose first seek has completed, and thirty moves since
  const h = harness();
  h.q.start(0);
  h.q.settled();
  for (let i = 1; i <= 30; i++) h.q.move(i);
  // When the tick fires
  h.fire();
  // Then one seek, to the last position — latest wins
  assert.deepEqual(h.seeks, [0, 30]);
});

test('a tick during an in-flight seek issues nothing — no seek stacks', () => {
  // Given a scrub whose first seek has not completed, and a newer target
  const h = harness();
  h.q.start(0);
  h.q.move(9);
  // When the tick fires
  h.fire();
  // Then no second seek was issued: the decoder is busy
  assert.deepEqual(h.seeks, [0]);
});

test('the moment a seek completes, the freshest target is taken at once', () => {
  // Given a scrub with a seek in flight and a newer target the tick already marked pending
  const h = harness();
  h.q.start(0);
  h.q.move(9);
  h.fire();
  // When the element reports the seek complete
  h.q.settled();
  // Then the next seek is issued immediately, to the freshest target — no idle gap
  assert.deepEqual(h.seeks, [0, 9]);
});

test('a seek that completes with nothing newer pending issues nothing', () => {
  // Given a scrub whose seek is in flight and whose target has not moved
  const h = harness();
  h.q.start(4);
  // When the seek completes
  h.q.settled();
  // Then nothing is re-issued
  assert.deepEqual(h.seeks, [4]);
});

test('release lands exactly on the final position and stops the tick', () => {
  // Given a scrub with a seek in flight and the pointer at 7
  const h = harness();
  h.q.start(0);
  h.q.move(7);
  // When the gesture is released
  h.q.release();
  // Then one exact seek to 7 was issued and the tick was cleared
  assert.equal(h.seeks.at(-1), 7);
  assert.deepEqual(h.cleared, ['timer']);
  assert.equal(h.q.target, null);
});

test('release is idempotent — a second call seeks nothing', () => {
  // Given a scrub that was already released
  const h = harness();
  h.q.start(0);
  h.q.release();
  const n = h.seeks.length;
  // When release is called again
  h.q.release();
  // Then no seek was issued
  assert.equal(h.seeks.length, n);
});

test('a tick that fires after release seeks nothing', () => {
  // Given a scrub that was released while its tick callback is still referenced
  const h = harness();
  h.q.start(0);
  h.q.release();
  const n = h.seeks.length;
  // When the stale tick fires
  h.fire();
  // Then nothing is issued: the target is gone
  assert.equal(h.seeks.length, n);
});

test('a new press after release starts clean and seeks its own position', () => {
  // Given a released scrub
  const h = harness();
  h.q.start(0);
  h.q.release();
  // When a new scrub starts at 3
  h.q.start(3);
  // Then it seeks 3 at once
  assert.equal(h.seeks.at(-1), 3);
  assert.equal(h.q.target, 3);
});
