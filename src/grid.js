// The board grid: a 45°-rotated LATTICE (two families of lines, "/" and "\", crossing at
// 90°), 60 board px between adjacent parallel lines, drawn as a CSS background tile.
//
// Why a canvas tile and not a CSS gradient: a `repeating-linear-gradient(45deg, …)` tiles
// its pattern into a square the line cannot connect across, so the "line" came out as
// dashes at 100% and specks when zoomed out (DIVERGENCES D-17). And any single pre-drawn
// tile cannot keep a hairline at every zoom — magnified 3× it is thick and soft, shrunk
// to 0.25× it is sub-pixel mush. So the tile is REDRAWN at the current camera scale:
// spacing scales with the board, the line stays ~1 device pixel.
//
// The one rule that makes it seamless: the tile is EXACTLY one period of both families,
// in WHOLE device pixels. A 45° line with perpendicular spacing D repeats with period
// D·√2 along each axis, so the tile side (device px) is round(D·√2·dpr). The actual
// spacing is then DERIVED from that snapped side (not the other way round): if the
// period were off by a fraction of a pixel, every line would meet its neighbour slightly
// wrong and the error would pile up into one brighter line, a blob, or a band per tile.
// (The stroke's own pixel-grid phase comes from the +0.5 offset at draw time, so the
// period need not be even; rounding to the nearest whole pixel keeps the realised spacing
// within half a device pixel of the requested one.)

export const GRID_PITCH = 60; // board px between adjacent parallel lines at 100%
export const GRID_MIN_SPACING = 8; // CSS px; below this the lattice bottoms out (denser is mush)

// CSS px between adjacent parallel lines for a camera scale. Shrinks with zoom until the
// floor; the floor keeps the lattice readable when zoomed far out.
export function gridSpacing(scale) {
  return Math.max(GRID_PITCH * scale, GRID_MIN_SPACING);
}

// The snapped tile geometry for a spacing, in device pixels. Pure arithmetic.
export function gridTileGeometry(spacingCss, dpr) {
  let side = Math.round(spacingCss * Math.SQRT2 * dpr);
  if (side < 4) side = 4;
  return { side, spacingCss: side / (dpr * Math.SQRT2), cssSize: side / dpr };
}

// Draw the tile and return { image, size } for a CSS background. `color` is the line
// colour; the background colour itself comes from the element's background-color.
export function makeGridTile(spacingCss, dpr, color) {
  const { side, cssSize } = gridTileGeometry(spacingCss, dpr);
  const c = document.createElement('canvas');
  c.width = c.height = side;
  const g = c.getContext('2d');
  g.strokeStyle = color;
  g.lineWidth = 1;
  // Both families through (k·side, 0), drawn well past the tile and clipped by the
  // canvas so each edge meets its neighbour exactly. 0.5px offset → crisp 1px stroke.
  for (let k = -2; k <= 2; k++) {
    const x0 = k * side + 0.5;
    g.beginPath(); g.moveTo(x0 - side, -side); g.lineTo(x0 + 2 * side, 2 * side); g.stroke();
    g.beginPath(); g.moveTo(x0 + 2 * side, -side); g.lineTo(x0 - side, 2 * side); g.stroke();
  }
  return { image: `url(${c.toDataURL()})`, size: `${cssSize}px ${cssSize}px` };
}
