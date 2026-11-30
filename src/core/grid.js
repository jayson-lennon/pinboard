// The board grid: a LATTICE of two line families crossing at 90°, 60 board px apart
// (perpendicular), rotated `CONFIG.gridAngle` degrees from horizontal (45 = the symmetric
// diamond; 35 / 55 lean either way by 10°).
//
// Why a canvas and not a CSS background tile: a lattice is periodic only along its OWN
// basis directions. A rectangular tile repeats a rotated lattice seamlessly only when
// the rotation maps a lattice vector exactly onto the x or y axis — true at 0°, 45°, 90°
// and a few Pythagorean angles (30°), and at NO other angle (tan θ is irrational), so no
// tile of any size is seamless at 35° or 55°. (A CSS gradient tile fared worse still:
// DIVERGENCES D-17.) So the grid is simply DRAWN — a viewport-sized canvas behind the item
// layer, ~90 hairlines for a 1080p viewport at 60 px, well under a millisecond.
//
// No jitter, by construction: the board's CONTENT keeps its exact fractional camera
// transform, but the grid's phase is snapped to whole device pixels, so a line lands on
// the pixel grid at every camera offset and never shimmers as it anti-aliases differently
// frame to frame. The grid therefore steps in 1px increments relative to the content
// while panning — imperceptible at hairline width, and the same trick every polished
// infinite-canvas app uses for its dot grid.

export const GRID_PITCH = 60; // board px between adjacent parallel lines at 100%
export const GRID_MIN_SPACING = 8; // CSS px; below this the lattice bottoms out (denser is mush)

// Valid grid angles. A lattice is symmetric under 90° rotations, so only [0, 90) is
// meaningful; the endpoints are excluded because a 0°/90° grid is a different, unrotated
// grid and would make the "rotation" config a lie.
export const GRID_ANGLE_MIN = 1;
export const GRID_ANGLE_MAX = 89;

// Normalise a configured angle into [min, max]. Anything non-finite falls back to 45.
export function gridAngle(raw) {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : 45;
  const wrapped = ((n % 90) + 90) % 90; // 90 → 0 → clamped to min; -10 → 80
  return Math.min(GRID_ANGLE_MAX, Math.max(GRID_ANGLE_MIN, wrapped));
}

// CSS px between adjacent parallel lines for a camera scale. Shrinks with zoom until the
// floor; the floor keeps the lattice readable when zoomed far out.
export function gridSpacing(scale) {
  return Math.max(GRID_PITCH * scale, GRID_MIN_SPACING);
}

// The grid's phase for a camera translate, in device pixels and snapped to whole pixels.
// `snap = Math.round`, applied per axis, so lines are crisp at every camera offset.
export function gridPhase(cameraX, cameraY, dpr) {
  return { x: Math.round(cameraX * dpr), y: Math.round(cameraY * dpr) };
}

// Draw the lattice into a 2D context of `w × h` DEVICE pixels. Pure of DOM: the caller
// owns the canvas. Lines are drawn across a generous margin so edges are always covered.
export function drawGrid(g, w, h, { angleDeg, spacingCss, dpr, phaseX, phaseY, color }) {
  g.clearRect(0, 0, w, h);
  g.strokeStyle = color;
  g.lineWidth = 1;
  const th = (angleDeg * Math.PI) / 180;
  const D = spacingCss * dpr; // perpendicular spacing, device px
  const R = Math.hypot(w, h) + D * 2; // long enough to cross the viewport from any line
  // Two families: directions θ and θ+90°. A family with unit direction u and unit normal n
  // is the set of lines {p : p·n = k·D + phase}. Enumerate k over the viewport's projection
  // onto n and stroke each line through its closest point to the origin, ±R along u.
  const corners = [[0, 0], [w, 0], [0, h], [w, h]];
  for (const dir of [th, th + Math.PI / 2]) {
    const ux = Math.cos(dir), uy = Math.sin(dir), nx = -uy, ny = ux;
    // shift the whole family by the (snapped) camera phase projected onto the normal
    const shift = phaseX * nx + phaseY * ny;
    const proj = corners.map(([x, y]) => x * nx + y * ny - shift);
    const kmin = Math.floor(Math.min(...proj) / D) - 1, kmax = Math.ceil(Math.max(...proj) / D) + 1;
    g.beginPath();
    for (let k = kmin; k <= kmax; k++) {
      const d = k * D + shift; // this line's offset from the origin along n
      const px = d * nx, py = d * ny; // its closest point to the origin
      g.moveTo(px - ux * R, py - uy * R);
      g.lineTo(px + ux * R, py + uy * R);
    }
    g.stroke();
  }
}

// Owns the canvas element and redraws it from the camera. One instance per board.
export class GridLayer {
  constructor(host, getColor) {
    this.host = host; // the element the canvas is positioned behind (the board)
    this.getColor = getColor; // () => line colour, read lazily so CSS vars apply
    this.el = document.createElement('canvas');
    this.el.className = 'grid-canvas';
    this.el.setAttribute('aria-hidden', 'true');
    host.prepend(this.el);
    this.g = this.el.getContext('2d');
    this.camera = { x: 0, y: 0, scale: 1 };
    this.angle = 45;
    this._raf = 0;
    this._lastKey = '';
    this.resize();
  }

  // Match the canvas backing store to the host's size × dpr. Call on window resize.
  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.host.getBoundingClientRect();
    this.dpr = dpr; this.w = Math.max(1, Math.round(r.width * dpr)); this.h = Math.max(1, Math.round(r.height * dpr));
    this.el.width = this.w; this.el.height = this.h;
    this.el.style.width = `${r.width}px`; this.el.style.height = `${r.height}px`;
    this._lastKey = ''; // force a redraw
    this.draw();
  }

  setCamera(camera) {
    this.camera = { x: camera.x, y: camera.y, scale: camera.scale };
    this.schedule();
  }

  setAngle(deg) {
    const a = gridAngle(deg);
    if (a === this.angle) return;
    this.angle = a;
    this.schedule();
  }

  schedule() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
  }

  // Force a redraw even though camera/angle/dpr are unchanged — for when only the COLOUR
  // changed (a theme switch). draw() keys its cache on geometry alone, so the key is cleared.
  redraw() {
    this._lastKey = '';
    this.draw();
  }

  // Redraw only when something that changes the picture changed (camera, angle, dpr).
  draw() {
    const { x, y, scale } = this.camera;
    const spacing = gridSpacing(scale);
    const ph = gridPhase(x, y, this.dpr);
    const key = `${this.angle}|${spacing}|${ph.x}|${ph.y}|${this.dpr}|${this.w}x${this.h}`;
    if (key === this._lastKey) return;
    this._lastKey = key;
    drawGrid(this.g, this.w, this.h, {
      angleDeg: this.angle, spacingCss: spacing, dpr: this.dpr, phaseX: ph.x, phaseY: ph.y,
      color: this.getColor() || '#282c35',
    });
  }

  destroy() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this.el.remove();
  }
}
