// A zoom glide: the pure maths behind one eased mouse-wheel zoom. The board owns the
// animation loop; this module owns everything that can be computed without a DOM, a clock
// or a frame — which is what makes it testable in Node.
//
// A glide is one "leg": a camera state it starts from, a camera state it ends at, the
// screen point (the anchor) that stays fixed over the board, and a clock. The glide
// interpolates log(scale) with an ease-out cubic so the perceived zoom speed is even at
// every zoom level; x and y are DERIVED from the scale and the anchor, never blended, so
// the board point under the cursor is the same on every frame as it was at the start.
//
// A notch that arrives mid-glide EXTENDS the glide rather than restarting it: the new leg
// starts from what is on screen (the live camera) and ends where every factor so far
// would have landed (the old target with the new factor applied), so no motion is lost
// and nothing jumps.

import { clampScale } from './state.js';

// Where a zoom by `factor` around screen point (sx, sy) takes the camera `from`, computed
// exactly as Camera.zoomAt computes it — same clamp, same anchor maths — but without
// mutating anything. A glide's target is always this.
export function zoomTarget(from, sx, sy, factor) {
  const next = clampScale(from.scale * factor);
  const f = next / from.scale;
  return { x: sx - (sx - from.x) * f, y: sy - (sy - from.y) * f, scale: next };
}

// Start a glide from the camera `cam` (anything with x, y, scale). Returns null when the
// glide would not move: a non-positive duration, or a factor the clamp turned into no
// change at all (zooming in at MAX_SCALE). The caller applies those at once.
export function createGlide(cam, sx, sy, factor, now, duration) {
  if (duration <= 0) return null;
  const from = { x: cam.x, y: cam.y, scale: cam.scale };
  const target = zoomTarget(from, sx, sy, factor);
  if (target.scale === from.scale) return null;
  return { from, target, sx, sy, start: now, duration };
}

// Extend a running glide `g` by a new notch, where `live` is the camera's CURRENT value
// (the last frame actually shown). The new leg starts at `live` — never at the glide's
// sample, and never at the old target — so the next frame is one frame of motion from
// what is on screen rather than a jump. The new target applies the factor to the OLD
// target, so the end is the product of every factor: where N instant notches would land.
// The clock restarts at `now`; the new notch's anchor governs the new leg.
export function extendGlide(g, live, sx, sy, factor, now, duration) {
  if (duration <= 0) return null;
  const from = { x: live.x, y: live.y, scale: live.scale };
  const target = zoomTarget(g.target, sx, sy, factor);
  if (target.scale === from.scale) return null;
  return { from, target, sx, sy, start: now, duration };
}

// The camera state a glide shows at `now`. Exactly `target` once the duration has passed,
// exactly `from` before it begins, and in between an eased point between the two in
// log-scale with the anchor's board point held fixed.
export function sampleGlide(g, now) {
  const t = (now - g.start) / g.duration;
  if (t >= 1) return { ...g.target };
  if (t <= 0) return { ...g.from };
  const e = 1 - (1 - t) ** 3;
  const scale = Math.exp(Math.log(g.from.scale) + (Math.log(g.target.scale) - Math.log(g.from.scale)) * e);
  // The board point under the anchor at `from` — the point that must stay put.
  const bx = (g.sx - g.from.x) / g.from.scale;
  const by = (g.sy - g.from.y) / g.from.scale;
  return { x: g.sx - bx * scale, y: g.sy - by * scale, scale };
}

export function glideDone(g, now) {
  return now - g.start >= g.duration;
}
