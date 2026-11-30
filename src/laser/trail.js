// The laser trail's geometry and drawing. Pure of DOM: the caller owns the canvas and hands
// in a 2D context; everything here is testable in Node with a recording stub.
//
// A point is { x, y, t }: screen CSS px and performance.now() at the time it was seen.
// The trail is a comet: every point fades by age (LIFETIME_MS) AND by its rank in the chain,
// so the tail is thin and transparent behind a bright head.

export const MAX_POINTS = 24;
export const LIFETIME_MS = 400;

// Append a point as the head; drop the oldest past the cap. Mutates and returns `points`.
export function push(points, x, y, now, maxPoints = MAX_POINTS) {
  points.push({ x, y, t: now });
  if (points.length > maxPoints) points.splice(0, points.length - maxPoints);
  return points;
}

// The points younger than `lifetime` at `now`, oldest first. Returns a new array.
export function prune(points, now, lifetime = LIFETIME_MS) {
  return points.filter((p) => now - p.t < lifetime);
}

// The radius of the trail at a point, from its rank in the chain: tailR behind, headR at the head.
export const radiusAt = (i, count, headR, tailR) => (count <= 1 ? headR : tailR + (headR - tailR) * (i / (count - 1)));

// The unit normal to the trail's direction at point i: the perpendicular of the segment
// through the neighbouring points (previous→next), or the one segment available at either
// end. A zero-length segment (the mouse did not move) falls back to `fallback`.
function normalAt(live, i, fallback) {
  const a = live[Math.max(0, i - 1)];
  const b = live[Math.min(live.length - 1, i + 1)];
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!len) return fallback;
  return { x: -dy / len, y: dx / len };
}

// Draw the trail as ONE filled polygon: the centreline offset by each point's radius on
// either side, up one side and back the other, so the trail is a single tapered ribbon. It is
// filled with a gradient along the centreline that fades from head to tail. Nothing is drawn
// for points past the lifetime. No per-point circles: a chain of circles looks blotchy where
// the mouse moves slowly, and a single polygon does not. The head keeps a small white core
// so the pointer's tip stays legible on any background.
export function draw(g, points, { color, now, w, h, lifetime = LIFETIME_MS, headR = 8, tailR = 2 }) {
  g.clearRect(0, 0, w, h);
  const live = prune(points, now, lifetime);
  if (!live.length) return 0;
  const n = live.length;
  // A single point: a dot, not a degenerate polygon.
  if (n === 1) {
    g.globalAlpha = 1 - (now - live[0].t) / lifetime;
    g.fillStyle = color;
    g.beginPath(); g.arc(live[0].x, live[0].y, headR, 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
    return 1;
  }
  const tail = live[0], head = live[n - 1];
  const left = [], right = [];
  let normal = normalAt(live, 0, { x: 0, y: 1 });
  for (let i = 0; i < n; i++) {
    normal = normalAt(live, i, normal);
    const r = radiusAt(i, n, headR, tailR);
    left.push({ x: live[i].x + normal.x * r, y: live[i].y + normal.y * r });
    right.push({ x: live[i].x - normal.x * r, y: live[i].y - normal.y * r });
  }
  // The fade: the ribbon is coloured along its length, opaque at the head, transparent at the tail.
  const grad = g.createLinearGradient(tail.x, tail.y, head.x, head.y);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, color);
  g.globalAlpha = 1;
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < n; i++) g.lineTo(left[i].x, left[i].y);
  for (let i = n - 1; i >= 0; i--) g.lineTo(right[i].x, right[i].y);
  g.closePath();
  g.fill();
  // The head: the cursor dot. A filled circle at headR with a soft glow behind it and a white
  // core, so the pointer's tip reads on any background. These are the only circles the trail
  // draws — all of them at the head, none along the tail.
  const glow = g.createRadialGradient(head.x, head.y, 0, head.x, head.y, 18);
  glow.addColorStop(0, color);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  g.globalAlpha = 0.5;
  g.fillStyle = glow;
  g.beginPath(); g.arc(head.x, head.y, 18, 0, Math.PI * 2); g.fill();
  g.globalAlpha = 1;
  g.fillStyle = color;
  g.beginPath(); g.arc(head.x, head.y, headR, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#ffffff';
  g.beginPath(); g.arc(head.x, head.y, 3, 0, Math.PI * 2); g.fill();
  return n;
}
