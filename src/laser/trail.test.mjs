// The trail geometry, in Node with a recording 2D-context stub. One behaviour per test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { push, prune, draw, MAX_POINTS, LIFETIME_MS } from './trail.js';
import { KEY_ROWS } from './keys.js';

// Records every arc() so a test can read radii, and nothing else matters.
const stubContext = () => {
  const arcs = [];
  const g = {
    arcs,
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt',
    clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    arc(_x, _y, r) { arcs.push(r); },
    createRadialGradient() { return { addColorStop() {} }; },
  };
  return g;
};
const pts = (n, t0 = 0, step = 10) => {
  const out = [];
  for (let i = 0; i < n; i++) push(out, i * 10, i * 5, t0 + i * step);
  return out;
};

test('a pushed point becomes the head of the trail', () => {
  // Given a trail of three points
  const points = pts(3);
  // When a fourth is pushed
  push(points, 400, 200, 99);
  // Then it is the last point and the trail holds four
  assert.equal(points.length, 4);
  assert.deepEqual({ x: points[3].x, y: points[3].y, t: points[3].t }, { x: 400, y: 200, t: 99 });
});

test('points beyond the cap are dropped oldest-first', () => {
  // Given a trail at the cap
  const points = pts(MAX_POINTS);
  const second = points[1];
  // When one more point is pushed
  push(points, -1, -1, 999);
  // Then the trail is still at the cap and the old second point is now first
  assert.equal(points.length, MAX_POINTS);
  assert.equal(points[0], second);
  assert.equal(points[points.length - 1].t, 999);
});

test('points older than the lifetime are pruned', () => {
  // Given a point at t=0 and one at t=300
  const points = [{ x: 0, y: 0, t: 0 }, { x: 1, y: 1, t: 300 }];
  // When pruned at now=500 with a 400 ms lifetime
  const live = prune(points, 500, LIFETIME_MS);
  // Then only the t=300 point remains
  assert.equal(live.length, 1);
  assert.equal(live[0].t, 300);
});

test('draw skips a point that is past its lifetime', () => {
  // Given one point at t=0 and a recording context
  const g = stubContext();
  // When drawn at now=1000
  draw(g, [{ x: 5, y: 5, t: 0 }], { color: '#f00', now: 1000, w: 100, h: 100 });
  // Then nothing was drawn for it (no arcs at all: no head either)
  assert.equal(g.arcs.length, 0);
});

test('draw makes the head larger than the tail', () => {
  // Given two fresh points and a recording context
  const g = stubContext();
  const points = [{ x: 0, y: 0, t: 0 }, { x: 10, y: 0, t: 0 }];
  // When drawn at now=0
  draw(g, points, { color: '#f00', now: 0, w: 100, h: 100 });
  // Then the last trail arc (the head) has a larger radius than the first (the tail)
  // (arcs: tail, head, head-glow(18), head-core(3) — compare the trail's own two)
  assert.ok(g.arcs[1] > g.arcs[0], `head ${g.arcs[1]} should exceed tail ${g.arcs[0]}`);
});

test('the laser key row is pure and well-formed', () => {
  // Given the laser slice's key rows, imported in Node
  // When they are read
  const [row] = KEY_ROWS;
  // Then there is one row bound to k, always in scope, with a description
  assert.equal(KEY_ROWS.length, 1);
  assert.deepEqual(row.keys, ['k']);
  assert.equal(row.when, 'always');
  assert.ok(row.desc.length > 3);
  assert.equal(row.slice, 'laser');
});
