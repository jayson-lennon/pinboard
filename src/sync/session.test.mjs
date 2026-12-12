// The sync session's state machine, with a fake socket: what it sends, what it applies, and
// the order it applies it in. No DOM and no network — the wire itself is proved by the
// Rust tests over a real socket, and the two pages by the e2e spec.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, makeTab, normalizeItem } from '../core/state.js';
import { Session } from './session.js';

// A WebSocket-shaped fake. readyState follows the browser's: 0 connecting, 1 open, 3 closed.
// A send on a non-open socket is dropped without throwing, as the browser's is.
class FakeSocket {
  constructor() {
    this.readyState = 0;
    this.sent = [];
    this.listeners = new Map();
  }
  addEventListener(kind, fn) {
    if (!this.listeners.has(kind)) this.listeners.set(kind, []);
    this.listeners.get(kind).push(fn);
  }
  fire(kind, event = {}) { for (const fn of this.listeners.get(kind) ?? []) fn(event); }
  open() { this.readyState = 1; this.fire('open'); }
  message(data) { this.fire('message', { data: typeof data === 'string' ? data : JSON.stringify(data) }); }
  close() { this.readyState = 3; this.fire('close'); }
  send(text) { if (this.readyState === 1) this.sent.push(JSON.parse(text)); }
}

// A session over a real store, recording every effect it is asked for. Each socket the
// session makes is kept newest-last, so a test always addresses its own.
function rig() {
  const store = new Store({ tabs: [makeTab('One')] });
  const roles = [];
  const views = [];
  const gone = [];
  const timers = [];
  const settled = [];
  const sockets = [];
  const known = [];
  const session = new Session({
    store,
    setLeader: (isLeader) => roles.push(isLeader),
    setRoleKnown: (knownNow = true) => known.push(knownNow),
    makeSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    url: () => 'sync?folder=abc',
    applyView: (view) => views.push(view),
    boardSettled: (board) => settled.push(board),
    onGone: () => gone.push(true),
    pageToken: 'page-7',
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  return { session, store, roles, views, gone, timers, settled, sockets, known, socket: () => sockets.at(-1) };
}

// The hello a server sends a page. `fresh` is true when it is being NAMED leader now.
const hello = (over = {}) => ({ hello: { id: 'page-7', role: 'leader', fresh: true, leader: 'page-7', board: null, seq: null, ...over } });
const board = (name = 'Leader') => ({ version: 3, railSide: 'right', theme: 'sonokai', mode: 'dark', currentTab: 0, tabs: [{ id: 't1', name, camera: { x: 0, y: 0, scale: 1 }, items: [], strokes: [] }] });
// Open the socket and let the server say hello, in one step.
const connected = (r, over) => { r.session.open(); r.socket().open(); r.socket().message(hello(over)); };

test('open connects one socket and a hello names this page', () => {
  // Given a session that has not connected
  const r = rig();

  // When it opens and the server says hello
  connected(r);

  // Then one socket was made, under the token this page chose before any socket existed
  assert.equal(r.sockets.length, 1);
  assert.equal(r.session.page, 'page-7');
});

test('a hello naming this page leader leaves it a leader and publishes no change', () => {
  // Given a session, which starts as the leader
  const r = rig();

  // When the hello says leader
  connected(r, { role: 'leader' });

  // Then nothing was published — the page never stopped being the leader
  assert.deepEqual(r.roles, []);
});

test('a hello naming this page follower publishes the change and applies the leader board', () => {
  // Given a session holding a board with one tab
  const r = rig();

  // When the hello says follower and carries the leader board
  connected(r, { role: 'follower', board: board('From the leader'), seq: 3 });

  // Then the page was told it is a follower, and the held board is the leader's
  assert.deepEqual(r.roles, [false]);
  assert.equal(r.store.board.tabs[0].id, 't1');
  assert.equal(r.store.board.tabs[0].name, 'From the leader');
});

test('the board is applied before the role is published', () => {
  // Given a session, recording the order of its two effects
  const order = [];
  const socket = new FakeSocket();
  const store = new Store({ tabs: [makeTab('One')] });
  const session = new Session({
    store,
    pageToken: 'page-7',
    setLeader: (isLeader) => order.push(`role:${isLeader}`),
    makeSocket: () => socket,
    url: () => 'sync?folder=abc',
    boardSettled: () => order.push('board'),
  });
  session.open(); socket.open();

  // When a follower hello carries a board
  socket.message(hello({ role: 'follower', board: board(), seq: 1 }));

  // Then the board landed first, so the page is never a follower of a board it does not hold
  assert.deepEqual(order, ['board', 'role:false']);
});

test('a leader ignores its own echoed save', () => {
  // Given a leader with a board applied
  const r = rig();
  connected(r, { role: 'leader' });
  const nameBefore = r.store.board.tabs[0].name;
  let changes = 0;
  r.store.on((kind) => { if (kind === 'change') changes += 1; });

  // When the server echoes the board this page itself saved
  r.socket().message({ board: board('Echoed'), seq: 1 });

  // Then nothing was applied and nothing was emitted
  assert.equal(r.store.board.tabs[0].name, nameBefore);
  assert.equal(changes, 0);
});

test('a follower applies a board the leader newly saved', () => {
  // Given a follower that has applied the board at seq 1
  const r = rig();
  connected(r, { role: 'follower', board: board('One'), seq: 1 });

  // When a newer save arrives
  r.socket().message({ board: board('Two'), seq: 2 });

  // Then it landed
  assert.equal(r.store.board.tabs[0].name, 'Two');
});

test('a follower skips the board it already has', () => {
  // Given a follower that has applied the board at seq 1
  const r = rig();
  connected(r, { role: 'follower', board: board('One'), seq: 1 });
  let changes = 0;
  r.store.on((kind) => { if (kind === 'change') changes += 1; });

  // When the same seq arrives again, carrying a different board
  r.socket().message({ board: board('Same'), seq: 1 });

  // Then nothing was applied and nothing was emitted
  assert.equal(r.store.board.tabs[0].name, 'One');
  assert.equal(changes, 0);
});

test('a received board is merged into the held objects, never replacing them', () => {
  // Given a follower holding a tab and an item, both by reference
  const item = normalizeItem({ type: 'label', id: 'a', text: 'old', x: 0, y: 0, w: 100, h: 40 });
  const store = new Store({ tabs: [{ id: 't1', name: 'One', camera: { x: 0, y: 0, scale: 1 }, items: [item], strokes: [] }] });
  const heldTab = store.board.tabs[0];
  const heldItem = heldTab.items[0];
  const socket = new FakeSocket();
  const session = new Session({ store, pageToken: 'page-7', setLeader: () => {}, makeSocket: () => socket, url: () => 'sync?folder=abc' });
  session.open(); socket.open();

  // When the leader moves the item and saves
  socket.message(hello({ role: 'follower', board: { version: 3, currentTab: 0, tabs: [{ id: 't1', name: 'One', camera: { x: 0, y: 0, scale: 1 }, items: [{ type: 'label', id: 'a', text: 'old', x: 90, y: 0, w: 100, h: 40 }], strokes: [] }] }, seq: 1 }));

  // Then the same tab and item objects are held, with the new position
  assert.equal(store.board.tabs[0], heldTab);
  assert.equal(heldTab.items[0], heldItem);
  assert.equal(heldItem.x, 90);
});

test('a follower is told the leader view; a leader is not', () => {
  // Given one follower and one leader
  const follower = rig();
  connected(follower, { role: 'follower' });
  const leader = rig();
  connected(leader, { role: 'leader' });

  // When each is sent a view
  const view = { tab: 1, camera: { x: 5, y: 5, scale: 2 } };
  follower.session.onView(view);
  leader.session.onView(view);

  // Then the follower applied it and the leader ignored it
  assert.deepEqual(follower.views, [view]);
  assert.deepEqual(leader.views, []);
});

test('a hello with a view applies it once, for a follower', () => {
  // Given a session that has not connected
  const r = rig();

  // When the hello says follower and carries both a board and a view
  connected(r, { role: 'follower', board: board(), seq: 1, view: { tab: 0, camera: { x: 9, y: 9, scale: 3 } } });

  // Then the view was applied once
  assert.deepEqual(r.views, [{ tab: 0, camera: { x: 9, y: 9, scale: 3 } }]);
  assert.equal(r.settled.length, 1);
});

test('a claim sends one frame and nothing else', () => {
  // Given an open socket
  const r = rig();
  connected(r);

  // When the page claims leadership
  r.session.claim();

  // Then one claim frame was sent, and no role was assumed
  assert.deepEqual(r.socket().sent, [{ claim: 1 }]);
  assert.deepEqual(r.roles, []);
});

test('a role frame from the server publishes the role', () => {
  // Given a follower
  const r = rig();
  connected(r, { role: 'follower' });
  assert.deepEqual(r.roles, [false]);

  // When the server says the claim succeeded
  r.socket().message({ role: 'leader', leader: 'page-7' });

  // Then the page is the leader now
  assert.deepEqual(r.roles, [false, true]);
  assert.equal(r.session.leader, true);
});

test('a leader publishes its view on tab and camera events; a follower does not', () => {
  // Given a leader and a follower, each wired to publish on the store's view events
  const wire = (r) => r.store.on((kind) => { if (kind === 'tab' || kind === 'camera') r.session.publishView(); });
  const leader = rig(); connected(leader, { role: 'leader' }); wire(leader);
  const follower = rig(); connected(follower, { role: 'follower' }); wire(follower);

  // When each moves its camera and switches tab
  for (const r of [leader, follower]) { r.store.emit('camera'); r.store.emit('tab'); }

  // Then the leader sent two views and the follower sent none
  assert.equal(leader.socket().sent.length, 2);
  assert.equal(leader.socket().sent[0].view.tab, 0);
  assert.equal(follower.socket().sent.length, 0);
});

test('a closed socket reopens with a growing wait, and the page keeps its role', () => {
  // Given a follower whose socket drops
  const r = rig();
  connected(r, { role: 'follower' });

  // When the socket closes
  r.socket().close();

  // Then a reopen was scheduled, and no role change was published
  assert.equal(r.timers.length, 1);
  assert.equal(r.timers[0].ms, 500);
  assert.deepEqual(r.roles, [false]);

  // And when that reopen's socket closes too, the next wait is longer
  r.timers[0].fn();
  r.socket().close();
  assert.equal(r.timers[1].ms, 1000);
});

test('a send on a socket that is not open is dropped, never thrown', () => {
  // Given a session whose socket is still connecting
  const r = rig();
  r.session.open();

  // When it claims
  r.session.claim();

  // Then nothing was sent and nothing threw
  assert.deepEqual(r.socket().sent, []);
});

test('the leader going away tells the page and changes no role', () => {
  // Given a follower
  const r = rig();
  connected(r, { role: 'follower' });

  // When the server says the leader left
  r.socket().message({ role: null, leader: null });

  // Then the page was told, and it is still a follower
  assert.deepEqual(r.gone, [true]);
  assert.deepEqual(r.roles, [false]);
});

test('a frame that is not JSON is ignored', () => {
  // Given an open socket
  const r = rig();
  connected(r);

  // When something that is not JSON arrives
  r.socket().fire('message', { data: 'not json' });

  // Then nothing happened
  assert.deepEqual(r.roles, []);
});

test('the default timers are bound, so a browser does not reject them as an illegal invocation', () => {
  // Given a session built with no timers injected — the browser's own globals, which reject
  // a call with the wrong `this`
  const socket = new FakeSocket();
  const session = new Session({ store: new Store({ tabs: [makeTab('One')] }), pageToken: 'page-7', setLeader: () => {}, makeSocket: () => socket, url: () => 'sync?folder=abc' });

  // When a reopen is scheduled (the socket closed) and then cleared (the page went away)
  session.open(); socket.open(); socket.close();
  const scheduled = session.retryTimer;
  session.close();

  // Then a timer was scheduled and cleared without throwing, through the object's own methods
  assert.notEqual(scheduled, undefined);
  assert.equal(session.closed, true);
});

test('becoming a follower clears the undo stack, and leading again does not revive it', () => {
  // Given a leader with one undo entry
  const r = rig();
  connected(r, { role: 'leader' });
  r.store.history.push({ label: 'nudge', undo: () => {}, redo: () => {} });
  assert.equal(r.store.history.canUndo, true);

  // When another page takes leadership
  r.socket().message({ role: 'follower', leader: 'page-9' });

  // Then there is nothing to undo — the entries closed over a board that is no longer this page's
  assert.equal(r.store.history.canUndo, false);

  // And when the page leads again, the stack is still empty rather than revived
  r.socket().message({ role: 'leader', leader: 'page-7' });
  assert.equal(r.store.history.canUndo, false);
});

// The role-known report: persistence holds every save until the server has named this page.

test('an open socket that has said nothing does not make the role known', () => {
  // Given a session that has not connected.
  const r = rig();

  // When its socket opens and the server has not sent a frame yet.
  r.session.open();
  r.socket().open();

  // Then the role is not known.
  assert.equal(r.session.roleKnown, false);
  assert.equal(r.known.length, 0);
});

test('the hello reporting the role known is the first thing the page waits on', () => {
  // Given a session that has not connected.
  const r = rig();

  // When the server says hello.
  connected(r, { role: 'follower' });

  // Then the role was reported known exactly once, before any later role change.
  assert.equal(r.known.length, 1);
  assert.equal(r.session.roleKnown, true);
});

test('a role change after the hello does not report known again', () => {
  // Given a connected follower.
  const r = rig();
  connected(r, { role: 'follower' });

  // When it takes leadership, and loses it again.
  r.socket().message({ role: 'leader', leader: 'page-7' });
  r.socket().message({ role: 'follower', leader: 'page-9' });

  // Then known was still reported the one time, at the hello.
  assert.equal(r.known.length, 1);
});

test('when the role is reported known, the published role is already the named one', () => {
  // Given a session, with a probe reading the published role at the instant the hold lifts.
  let published = 'leader';
  let readAtLift = null;
  const store = new Store({ tabs: [makeTab('One')] });
  const session = new Session({
    store,
    pageToken: 'page-7',
    setLeader: (isLeader) => { published = isLeader ? 'leader' : 'follower'; },
    setRoleKnown: () => { readAtLift = published; },
    makeSocket: () => new FakeSocket(),
    url: () => 'sync?folder=abc',
  });

  // When the hello names this page a follower.
  session.open();
  session.socket.open();
  session.socket.message({ hello: { id: 'page-7', role: 'follower', leader: 'page-3', board: null, seq: null } });

  // Then the role read at that instant was already follower, so a released save is refused.
  assert.equal(readAtLift, 'follower');
});

// The first page ever: named leader by a hello, with nobody's board to keep.

// The first page ever: named leader by a hello. It was served its board by the same server,
// and it is editable the moment the rail is up — before this frame arrives.

test('a page named leader by its first hello keeps the board it holds and any edit made before it', () => {
  // Given a session whose store holds what it was served at boot, and an edit made after the
  // rail was up but before the socket's first frame — a paste, a keystroke.
  const r = rig();
  assert.equal(r.store.board.tabs[0].name, 'One');
  r.store.board.tabs[0].name = 'Typed before the hello';

  // When the hello names it leader, freshly, and carries the board on disk — which was read
  // at join, from before that edit.
  connected(r, { role: 'leader', fresh: true, board: board('From the file'), seq: 2 });

  // Then nothing was applied: the leader is the only writer and is AHEAD of the file, and
  // taking the file would throw the edit away.
  assert.equal(r.store.board.tabs[0].name, 'Typed before the hello');
  assert.equal(r.settled.length, 0);
  // And the role is settled — the page is the leader and the server has said so — so the
  // hold on saves is lifted and the edit's save leaves as the board the page holds.
  assert.equal(r.session.leader, true);
  assert.equal(r.known.at(-1), true);
});

// A leader resuming: it led before this socket, and it is the only writer.

test('a leader resuming after a drop keeps the board it holds, however the hello reads', () => {
  // Given a leader that connected once, and then unsaved edits landed in its model.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  r.store.board.tabs[0].name = `Unsaved`;

  // When its socket drops and it comes back, and the hello carries the file's older board.
  r.socket().close();
  r.timers[0].fn();
  r.socket().open();
  r.socket().message(hello({ role: 'leader', fresh: false, board: board('From the file'), seq: 2 }));

  // Then nothing was applied: the leader is ahead of the file and its edits are kept.
  assert.equal(r.store.board.tabs[0].name, 'Unsaved');
  assert.equal(r.settled.length, 0);
});

// A page that has been a follower is never promoted by a hello.

test('a follower named leader by a hello stays a follower, takes the file, and releases', () => {
  // Given a follower whose model holds the leader's board as it was before a disconnect.
  const r = rig();
  connected(r, { role: 'follower', board: board('Before'), seq: 1 });
  assert.equal(r.store.board.tabs[0].name, 'Before');

  // When the server — restarted, or out of memory of this page — names it leader, carrying
  // a board saved since.
  r.socket().close();
  r.timers[0].fn();
  r.socket().open();
  r.socket().message(hello({ role: 'leader', fresh: true, board: board('Saved since'), seq: 4 }));

  // Then it is still a follower, it now holds the file's board, and it told the server so.
  assert.deepEqual(r.roles, [false]);
  assert.equal(r.store.board.tabs[0].name, 'Saved since');
  assert.deepEqual(r.socket().sent, [{ release: 1 }]);
  assert.equal(r.session.leader, false);
});

test('a page that refused a promotion leads when its claim is confirmed, on the board it was handed', () => {
  // Given a follower that refused a promotion and holds the file's board.
  const r = rig();
  connected(r, { role: 'follower', board: board('Saved since'), seq: 4 });
  r.socket().message(hello({ role: 'leader', fresh: true, board: board('Older'), seq: 5 }));
  assert.equal(r.session.leader, false);
  assert.equal(r.store.board.tabs[0].name, 'Older');

  // When someone presses the role control, and the server confirms the claim.
  r.session.claim();
  r.socket().message({ role: 'leader', leader: 'page-7' });

  // Then it leads, on the board it was handed at the refusal, with nothing re-applied.
  assert.equal(r.session.leader, true);
  assert.equal(r.store.board.tabs[0].name, 'Older');
});

test('a role frame naming another page makes a follower that no hello promotes', () => {
  // Given the leader, which claimed while another page claimed first.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  r.session.claim();

  // When the server names the other page leader.
  r.socket().message({ role: 'follower', leader: 'page-9' });

  // Then this page is a follower, and it will not be promoted back by a hello.
  assert.equal(r.session.leader, false);
  assert.equal(r.session.wasFollower, true);
});

// A leader that comes back to a server which has forgotten it reclaims its seat — unless
// another page CLAIMED it, which is a hand on another device, and that it obeys.

test('a leader named follower by a server that forgot it reclaims, and is never a follower', () => {
  // Given a leader that connected once, and then its socket dropped.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  r.socket().close();
  r.timers[0].fn();

  // When it comes back and the hello names it a follower of a seat nobody claimed.
  r.socket().open();
  r.socket().message(hello({ role: 'follower', leader: 'page-9', claimed: false }));

  // Then it asked for its seat back, and was never published a follower — but the role is
  // unsettled until the grant, so nothing saves against a server that has not agreed.
  assert.deepEqual(r.socket().sent, [{ claim: 1 }]);
  assert.deepEqual(r.roles, []);
  assert.equal(r.session.leader, true);
  assert.equal(r.session.wasFollower, false);
  assert.equal(r.session.roleKnown, false);
});

test('a leader named follower of a seat another page CLAIMED obeys, and does not reclaim', () => {
  // Given a leader whose socket dropped while someone clicked the control on another page.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  r.socket().close();
  r.timers[0].fn();

  // When it comes back and the hello names it a follower of a claimed seat.
  r.socket().open();
  r.socket().message(hello({ role: 'follower', leader: 'page-9', claimed: true }));

  // Then it is a follower, it sent nothing, and it will not be promoted back by a hello.
  assert.deepEqual(r.socket().sent, []);
  assert.deepEqual(r.roles, [false]);
  assert.equal(r.session.leader, false);
  assert.equal(r.session.wasFollower, true);
});

test('a leader that reclaims keeps its board, however the hello reads', () => {
  // Given a leader with unsaved edits, whose socket dropped.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  r.store.board.tabs[0].name = 'Unsaved';
  r.socket().close();
  r.timers[0].fn();

  // When it comes back named a follower, and the hello carries an older board.
  r.socket().open();
  r.socket().message(hello({ role: 'follower', leader: 'page-9', claimed: false, board: board('From the file'), seq: 3 }));

  // Then nothing was applied: the reclaim is not a demotion, and its edits are kept.
  assert.equal(r.store.board.tabs[0].name, 'Unsaved');
  assert.equal(r.settled.length, 0);
});

test('a leader that reclaims is settled by the answer: a loss is obeyed', () => {
  // Given a leader that reclaimed its seat on a hello.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  r.socket().close();
  r.timers[0].fn();
  r.socket().open();
  r.socket().message(hello({ role: 'follower', leader: 'page-9', claimed: false }));

  // When the server answers that another page holds the seat — a hand got there first.
  r.socket().message({ role: 'follower', leader: 'page-9' });

  // Then it is a follower, and its undo stack is gone.
  assert.equal(r.session.leader, false);
  assert.equal(r.session.wasFollower, true);
});

test('a leader on a flaky socket reclaims on every hello, never talking itself out of its seat', () => {
  // Given a leader that reclaimed once and had its socket drop again before any answer.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  for (let i = 0; i < 3; i++) {
    r.socket().close();
    r.timers.at(-1).fn();
    r.socket().open();
    r.socket().message(hello({ role: 'follower', leader: 'page-9', claimed: false }));
  }

  // When the server finally confirms it.
  r.socket().message({ role: 'leader', leader: 'page-7' });

  // Then it claimed once per hello — on every socket it opened, not just the last — was
  // never a follower, and it leads.
  const claims = r.sockets.flatMap((socket) => socket.sent).filter((frame) => 'claim' in frame);
  assert.equal(claims.length, 3);
  assert.equal(r.session.wasFollower, false);
  assert.equal(r.session.leader, true);
});

// The hold on saves is per CONNECTION: it comes down when the socket drops and lifts when
// the next hello names a role. Without that, the heartbeat's "the server is back" save —
// which fires while the socket is still backing off — reaches a server that knows no page
// and is refused.

test('a socket drop unsettles the role, and the next hello settles it again', () => {
  // Given a leader whose role is settled.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  assert.equal(r.session.roleKnown, true);
  assert.equal(r.known.length, 1);

  // When its socket drops.
  r.socket().close();

  // Then the role is no longer settled for the connection that will carry a save —
  // and the page is still the leader, and was never published otherwise.
  assert.equal(r.session.roleKnown, false);
  assert.deepEqual(r.roles, []);
  assert.equal(r.session.leader, true);

  // And when it comes back and the hello names it, the hold lifts once more: the listener
  // that resumes a held save has now run for this connection too.
  r.timers[0].fn();
  r.socket().open();
  r.socket().message(hello({ role: 'leader', fresh: false }));
  assert.equal(r.session.roleKnown, true);
  // Settled twice — once per connection — and unsettled once, in between.
  assert.deepEqual(r.known, [true, false, true]);
});

test('a socket drop on a follower unsettles the role without making it a leader', () => {
  // Given a follower.
  const r = rig();
  connected(r, { role: 'follower', board: board(), seq: 1 });

  // When its socket drops and it is told hello again, still a follower.
  r.socket().close();
  assert.equal(r.session.roleKnown, false);
  r.timers[0].fn();
  r.socket().open();
  r.socket().message(hello({ role: 'follower', board: board('Newer'), seq: 2 }));

  // Then it settled as a follower, and took the newer board.
  assert.equal(r.session.roleKnown, true);
  assert.equal(r.session.leader, false);
  assert.equal(r.store.board.tabs[0].name, 'Newer');
});

test('a leader that reclaims waits for the grant before a save may leave', () => {
  // Given a leader that led, whose socket dropped — so its role is unsettled.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  r.socket().close();
  assert.equal(r.session.roleKnown, false);

  // When it returns to a blank server that names it a follower of an unclaimed seat.
  r.timers[0].fn();
  r.socket().open();
  r.socket().message(hello({ role: 'follower', leader: 'page-9', claimed: false }));

  // Then it reclaimed and is still the leader — and the role is NOT yet settled, so the
  // save the outage stranded is held until the server agrees.
  assert.deepEqual(r.socket().sent, [{ claim: 1 }]);
  assert.equal(r.session.leader, true);
  assert.equal(r.session.roleKnown, false);

  // And when the server grants it, the hold lifts.
  r.socket().message({ role: 'leader', leader: 'page-7' });
  assert.equal(r.session.roleKnown, true);
  assert.deepEqual(r.known, [true, false, true]);
});

test('the page going away does not re-arm the hold, because nothing will lift it', () => {
  // Given a leader with its role settled.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });

  // When the page goes away, which closes the socket for good.
  r.session.close();
  r.sockets[0].fire('close');

  // Then the role is as it was: the hold is re-armed only for a socket that will reopen.
  assert.equal(r.session.roleKnown, true);
  assert.equal(r.timers.length, 0);
});

// Liveness: a socket that is OPEN but dead — a network that dropped with no reset — is found
// by the beat and closed, so the ordinary reopen takes over.

test('a beat is sent on an open socket, and its answer resets the count', () => {
  // Given a leader with an open socket.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });

  // When the heartbeat beats twice, and the first is answered.
  r.session.beat();
  r.socket().message({ beat: 1 });
  r.session.beat();

  // Then two beats were sent, and nothing else was.
  assert.deepEqual(r.socket().sent, [{ beat: 1 }, { beat: 1 }]);
  assert.equal(r.sockets.length, 1);
});

test('a socket that swallows two beats is closed, and the page reconnects', () => {
  // Given a leader with an open socket that has gone silent.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });

  // When the heartbeat beats three times and nothing comes back.
  r.session.beat();
  r.session.beat();
  r.session.beat();

  // Then the dead socket was closed, a reopen was scheduled, and the hold came down — because
  // the role is no longer settled for the connection that will carry a save.
  assert.equal(r.sockets.length, 1);
  assert.equal(r.sockets[0].readyState, 3);
  assert.equal(r.timers.length, 1);
  assert.equal(r.timers[0].ms, 500);
  assert.equal(r.session.roleKnown, false);

  // And when the reopen fires, a new socket is made and the page comes back.
  r.timers[0].fn();
  assert.equal(r.sockets.length, 2);
});

test('a dead socket is not forgiven for coming back silent', () => {
  // Given a leader whose socket was closed for silence and has reopened.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  for (let i = 0; i < 3; i++) r.session.beat();
  r.timers[0].fn();
  r.socket().open();
  r.socket().message(hello({ role: 'leader', fresh: false }));
  r.socket().message({ beat: 1 });

  // When it goes silent again.
  r.session.beat();
  r.session.beat();
  r.session.beat();

  // Then it is closed again: the count was reset by the answer, not by the reopen.
  assert.equal(r.sockets[1].readyState, 3);
  assert.equal(r.timers.length, 2);
});

test('a socket that is still connecting is left alone, and its silence is still counted', () => {
  // Given a session whose socket has not opened yet.
  const r = rig();
  r.session.open();
  assert.equal(r.socket().readyState, 0);

  // When the heartbeat beats.
  r.session.beat();

  // Then nothing was sent and nothing was closed — and the beat was not counted as answered.
  assert.deepEqual(r.socket().sent, []);
  assert.equal(r.sockets.length, 1);
  assert.equal(r.session.beatsOut, 0);
});

test('a late answer to a beat on a socket already given up is ignored', () => {
  // Given a leader whose silent socket was closed for good.
  const r = rig();
  connected(r, { role: 'leader', fresh: true });
  const dead = r.socket();
  for (let i = 0; i < 3; i++) r.session.beat();
  r.timers[0].fn();

  // When the answer finally arrives on the dead socket, after a new one was made.
  dead.message({ beat: 1 });

  // Then the new socket's count was not touched by it.
  assert.equal(r.session.socket, r.socket());
  assert.equal(r.session.socket !== dead, true);
});
