// The host's cell replay: a consumer may ask for a cell before its owner has activated — the
// board mounts a board restored from board.json during its own activate, and the import slice
// registers its lookups after it — and must be answered when the owner arrives, the way
// onTheme replays the current theme to a late subscriber.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Host } from './host.js';

const store = { emit() {} };

test('a registered cell is returned at once, with no waiter involved', () => {
  // Given a host whose cell is already registered
  const host = new Host(store);
  const lookup = () => 'now';
  host.registerCell('subs', lookup);

  // When the cell is read with a ready callback
  const got = host.cell('subs', () => assert.fail('the cell was there; the waiter must not be kept'));

  // Then the value is the registered one
  assert.equal(got, lookup);
});

test('a cell asked for before its owner activates is delivered when the owner registers it', () => {
  // Given a host with no such cell yet, and a consumer waiting on it
  const host = new Host(store);
  const answers = [];
  host.cell('subs', (value) => answers.push(value));

  // When the owner registers the cell
  const lookup = () => 'late';
  host.registerCell('subs', lookup);

  // Then the waiting consumer received the value
  assert.deepEqual(answers, [lookup]);
});

test('a cell read without a ready callback keeps nothing for later', () => {
  // Given a host with no such cell
  const host = new Host(store);

  // When the cell is read plainly, as every earlier caller does, and the owner then registers
  const got = host.cell('subs');
  host.registerCell('subs', () => {});

  // Then the read was undefined, and registering answered no one
  assert.equal(got, undefined);
  assert.equal(host._cellWaiters.size, 0);
});

test('each consumer waiting on a cell is called exactly once', () => {
  // Given two consumers waiting on the same not-yet-registered cell
  const host = new Host(store);
  let a = 0;
  let b = 0;
  host.cell('subs', () => { a += 1; });
  host.cell('subs', () => { b += 1; });

  // When the owner registers the cell
  host.registerCell('subs', () => {});

  // Then each was answered once, and the waiters are gone
  assert.deepEqual({ a, b }, { a: 1, b: 1 });
  host.registerCell('other', () => {});
  assert.deepEqual({ a, b }, { a: 1, b: 1 });
});

test('a page is the leader until the sync slice says it is not', () => {
  // Given a host nobody has told a role
  const host = new Host(store);

  // When its leadership is read
  // Then it is the leader — a page alone on a board must behave as an editor from the first paint
  assert.equal(host.leader, true);
});

test('leadership is published to every subscriber and replayed to a late one', () => {
  // Given a host with one subscriber, which the replay has already called once
  const host = new Host(store);
  const heard = [];
  host.onLeader((isLeader) => heard.push(isLeader));

  // When the page is made a follower
  host.setLeader(false);

  // Then the subscriber heard the change, after the replay
  assert.deepEqual(heard, [true, false]);
  // And a late subscriber is told the current value at once
  const late = [];
  host.onLeader((isLeader) => late.push(isLeader));
  assert.deepEqual(late, [false]);
  assert.equal(host.leader, false);
});

test('the hold is lifted and re-armed by the socket alone, and listeners run only as it lifts', () => {
  // Given a page whose role has been named once, with a listener counting the lifts.
  const host = new Host(store);
  let lifts = 0;
  host.onRoleKnown(() => { lifts += 1; });
  host.setRoleKnown();
  assert.equal(lifts, 1);
  assert.equal(host.roleKnown, true);

  // When its socket drops and it is named again, twice over.
  host.setRoleKnown(false);
  host.setRoleKnown();
  host.setRoleKnown(false);
  host.setRoleKnown();

  // Then each return lifted it once — three lifts in all — and a drop alone ran nothing.
  assert.equal(lifts, 3);
  assert.equal(host.roleKnown, true);
});
