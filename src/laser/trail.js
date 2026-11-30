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

// Draw the trail. `g` is a 2D context already scaled so 1 unit = 1 CSS px; `w`/`h` are its
// CSS size for the clear. Nothing is drawn for a point past its lifetime.
export function draw(g, points, { color, now, w, h, lifetime = LIFETIME_MS, headR = 8, tailR = 2 }) {
  g.clearRect(0, 0, w, h);
  const live = prune(points, now, lifetime);
  if (!live.length) return 0;
  g.lineCap = 'round';
  for (let i = 0; i < live.length; i++) {
    const p = live[i];
    const age = (now - p.t) / lifetime;         // 0 fresh … 1 gone
    const k = (i + 1) / live.length;             // 0 oldest … 1 head
    const alpha = (1 - age) * k;
    const r = tailR + (headR - tailR) * k;
    if (i > 0) {
      const q = live[i - 1];
      g.globalAlpha = alpha * 0.6;
      g.strokeStyle = color;
      g.lineWidth = r * 1.2;
      g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(p.x, p.y); g.stroke();
    }
    g.globalAlpha = alpha;
    g.fillStyle = color;
    g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill();
  }
  // The head: a soft glow and a white core, so the dot reads on any background.
  const head = live[live.length - 1];
  const glow = g.createRadialGradient(head.x, head.y, 0, head.x, head.y, 18);
  glow.addColorStop(0, color);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  g.globalAlpha = 0.5;
  g.fillStyle = glow;
  g.beginPath(); g.arc(head.x, head.y, 18, 0, Math.PI * 2); g.fill();
  g.globalAlpha = 1;
  g.fillStyle = '#ffffff';
  g.beginPath(); g.arc(head.x, head.y, 3, 0, Math.PI * 2); g.fill();
  g.globalAlpha = 1;
  return live.length;
}
