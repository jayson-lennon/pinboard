// Unit tests for the selection-handle layout: the handle list in paint order, the
// screen-pixel sizes as board units, and the low-zoom clamp.
// No DOM, no state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlesFor, boardDiameter, isRotate, ZOOM_CLAMP_FRACTION,
  ROTATE_CAP_FACTOR, CORNERS } from './handles.js';
import { CONFIG } from '../core/keys.js';

const ITEM = { id: 'a', x: 0, y: 0, w: 400, h: 300, rotation: 0 };
const names = (list) => list.map((h) => h.name);

// ---------- the list ----------

test('a plain item has the four rotation zones first, then the four resize grips', () => {
  // Given an item with no edge grip
  // When its handles are listed
  const list = handlesFor(ITEM);
  // Then the rotation zones come first (they paint under) in corner order, then the grips
  assert.deepEqual(names(list), ['rotate-nw', 'rotate-ne', 'rotate-sw', 'rotate-se', 'nw', 'ne', 'sw', 'se']);
});

test('every rotation zone is kind rotate and every grip is kind resize', () => {
  // Given a plain item's handles
  const list = handlesFor(ITEM);
  // When each entry is read
  // Then the first four are rotate and the last four are resize
  assert.deepEqual(list.map((h) => h.kind), ['rotate', 'rotate', 'rotate', 'rotate', 'resize', 'resize', 'resize', 'resize']);
});

test('each entry names the corner it sits on', () => {
  // Given a plain item's handles
  const list = handlesFor(ITEM);
  // When each entry is read
  // Then its corner is the one in its name
  for (const h of list) assert.equal(h.corner, h.name.replace('rotate-', ''));
});

test('an item with an edge grip gets e last, after the corner grips', () => {
  // Given an item whose view wants an edge grip
  // When its handles are listed
  const list = handlesFor(ITEM, { edge: true });
  // Then e is the final entry and is a resize handle
  const last = list[list.length - 1];
  assert.equal(last.name, 'e');
  assert.equal(last.kind, 'resize');
  assert.equal(last.edge, true);
  assert.equal(list.length, 9);
});

test('the edge grip is the same size as the corner grips', () => {
  // Given an item with an edge grip
  const list = handlesFor(ITEM, { edge: true });
  // When the edge grip and a corner grip are compared
  // Then they share a size: one rule for every resize handle
  assert.equal(list.find((h) => h.name === 'e').size, list.find((h) => h.name === 'se').size);
});

// ---------- sizes: screen pixels, as board units ----------

test('at 100% zoom a handle is its configured screen size in board units', () => {
  // Given a 400x300 item at scale 1
  const list = handlesFor(ITEM, { scale: 1 });
  // When the sizes are read
  // Then the grip is CONFIG.handleResize and the zone is CONFIG.handleRotate
  assert.equal(list.find((h) => h.name === 'se').size, CONFIG.handleResize);
  assert.equal(list.find((h) => h.name === 'rotate-se').size, CONFIG.handleRotate);
});

test('at 200% zoom a handle is half the board units, so it stays the same size on screen', () => {
  // Given the item viewed at scale 2
  const list = handlesFor(ITEM, { scale: 2 });
  // When the sizes are read
  // Then each is its screen size divided by the scale
  assert.equal(list.find((h) => h.name === 'se').size, CONFIG.handleResize / 2);
  assert.equal(list.find((h) => h.name === 'rotate-se').size, CONFIG.handleRotate / 2);
});

test('boardDiameter at scale 1 is the screen diameter', () => {
  // Given any diameter
  // When converted at scale 1
  const d = boardDiameter(28, ITEM, 1);
  // Then it is unchanged
  assert.equal(d, 28);
});

// ---------- the clamp ----------

test('at 25% zoom both handles are clamped: the grip by the shorter edge, the zone by the longer', () => {
  // Given a 400x300 item viewed at scale 0.25: 144 screen px would be 576 board px
  const list = handlesFor(ITEM, { scale: 0.25 });
  // When the two sizes are read
  const r = list.find((h) => h.name === 'rotate-se').size;
  const g = list.find((h) => h.name === 'se').size;
  // Then both are clamped: the grip at 0.4x the 300px edge (128 unclamped would exceed
  // 120), the zone at 2.25x that by the 400px edge (576 would exceed 360)
  assert.equal(g, ZOOM_CLAMP_FRACTION * 300);
  assert.equal(r, ZOOM_CLAMP_FRACTION * ROTATE_CAP_FACTOR * 400);
});

test('the clamp keeps a live ring between the grip and the zone on a short item', () => {
  // Given a label-like item, 34px tall on screen, where the grip fully clamps
  const label = { ...ITEM, w: 320, h: 34 };
  // When its handles are listed at any zoom
  for (const scale of [1, 0.5, 0.25]) {
    const list = handlesFor(label, { scale });
    const r = list.find((h) => h.name === 'rotate-se').size;
    const g = list.find((h) => h.name === 'se').size;
    // Then the zone is strictly larger than the grip, so a ring between them stays live
    assert.ok(r > g, `scale ${scale}: rotate ${r} <= resize ${g}`);
  }
});

test('a grip is clamped by the shorter edge and a zone by the longer, each to its own fraction', () => {
  // Given a tall, narrow item at a very low zoom, so both caps bind
  const narrow = { ...ITEM, w: 100, h: 900 };
  // When the sizes are computed
  const list = handlesFor(narrow, { scale: 0.05 });
  // Then the grip is capped at 0.4x the 100px edge and the zone at 2.25x that — by the 900
  for (const h of list) {
    const cap = h.kind === 'rotate' ? ZOOM_CLAMP_FRACTION * ROTATE_CAP_FACTOR * 900 : ZOOM_CLAMP_FRACTION * 100;
    assert.ok(h.size <= cap + 1e-9, `${h.name} ${h.size} > ${cap}`);
  }
  assert.equal(list.find((h) => h.name === 'se').size, ZOOM_CLAMP_FRACTION * 100);
  assert.equal(list.find((h) => h.name === 'rotate-se').size, ZOOM_CLAMP_FRACTION * ROTATE_CAP_FACTOR * 900);
});

test('a short, wide item — a link card — keeps a full rotation ring: its zone is capped by its width, not its height', () => {
  // Given a link card, 480 wide and 40 tall at zoom 1, where the old shorter-edge cap gave
  // the zone 36px and left a 10px ring
  const link = { ...ITEM, w: 480, h: 40 };
  // When its handles are listed
  const list = handlesFor(link, { scale: 1 });
  // Then the zone is its full 144px screen size, unclamped, and the ring is wide
  const zone = list.find((h) => h.name === 'rotate-se').size, grip = list.find((h) => h.name === 'se').size;
  assert.equal(zone, 144);
  assert.ok((zone - grip) / 2 >= 50, `ring ${(zone - grip) / 2}`);
});

test('at high zoom nothing clamps: the screen size divided by the scale is the size', () => {
  // Given the item at scale 4
  const list = handlesFor(ITEM, { scale: 4 });
  // When the zone's size is read
  // Then it is the unclamped value (14 board px is well under the 120px cap)
  assert.equal(list.find((h) => h.name === 'rotate-se').size, CONFIG.handleRotate / 4);
});

test('a non-positive scale is treated as 1 rather than dividing by zero', () => {
  // Given a scale of 0
  // When a diameter is converted
  // Then it does not throw and matches scale 1
  assert.equal(boardDiameter(28, ITEM, 0), boardDiameter(28, ITEM, 1));
});

// ---------- isRotate ----------

test('isRotate is true for a rotation zone and false for a grip', () => {
  // Given the handle names
  // When each is tested
  // Then only the rotate- prefixed ones are rotation
  for (const c of CORNERS) assert.equal(isRotate(`rotate-${c}`), true);
  for (const c of [...CORNERS, 'e']) assert.equal(isRotate(c), false);
  assert.equal(isRotate(null), false);
});

// ---------- the debug tint ----------
// The flag is a CONFIG const read at boot, so what a test can prove cheaply is that the
// stylesheet keys the tint off the flag the boot sets, for BOTH kinds of handle. This is a
// read of the slice's own stylesheet: a fact about the selector, not a pixel.

test('with the debug flag on, the stylesheet tints both the resize grip and the rotation zone', async () => {
  // Given the board's stylesheet
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('./board.css', import.meta.url), 'utf8');
  // When the debug rules are looked for
  // Then each handle kind has one, keyed on the flag the boot writes to <html>
  // The tint is on the hit surface (::before), which carries the clip: tinting .handle itself
  // would colour the whole square box, not the shape a press can land on.
  assert.match(css, /html\[data-debug-handles="1"\] \.handle\[data-kind="resize"\]::before\s*\{[^}]*background:/);
  assert.match(css, /html\[data-debug-handles="1"\] \.handle\[data-kind="rotate"\]::before\s*\{[^}]*background:/);
});

// ---------- the shape lives in one place ----------
// The user may want squares later. That is only cheap if the shape is one rule keyed on
// data-kind/data-corner, not a polygon per handle — so these pin the structure, not pixels.

test('no stylesheet rule names a corner handle, and no resize grip is clipped: the shape is keyed on data-corner alone', async () => {
  // Given the board's stylesheet
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('./board.css', import.meta.url), 'utf8');
  // When the selectors are scanned for a corner named by handle, and the resize hit surface for a clip
  const cornerNamed = css.match(/\[data-handle="(nw|ne|sw|se|rotate-(nw|ne|sw|se))"\]/g) ?? [];
  const resizeClipped = css.match(/\.handle\[data-kind="resize"\][^{]*::before\s*\{[^}]*clip-path:/g) ?? [];
  // Then there are none: a corner is data-corner, and a resize grip's hit area is the whole circle
  assert.deepEqual(cornerNamed, []);
  assert.deepEqual(resizeClipped, []);
});

test('the rotation zone is one clip rule with one two-value line per corner', async () => {
  // Given the board's stylesheet
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('./board.css', import.meta.url), 'utf8');
  // When the clip rules on a rotation zone and the per-corner variable lines are counted
  const clipRules = css.match(/\.handle\[data-kind="rotate"\]::before\s*\{\s*clip-path:/g) ?? [];
  const cornerLines = css.match(/\.handle\[data-corner="(nw|ne|sw|se)"\]::before\s*\{\s*--ox:/g) ?? [];
  // Then exactly one rule carries the clip, and each of the four corners names its notch corner once
  assert.equal(clipRules.length, 1);
  assert.deepEqual(cornerLines.map((l) => l.match(/data-corner="(\w+)"/)[1]).sort(), ['ne', 'nw', 'se', 'sw']);
});

test('handlesFor names the corner on every corner handle and on no edge grip', () => {
  // Given an item large enough that no clamp applies
  const list = handlesFor(ITEM, { edge: true });
  // When the corner handles and the edge grip are split apart
  const cornerHandles = list.filter((h) => !h.edge), edge = list.filter((h) => h.edge);
  // Then every corner handle carries one of the four corners, and the edge grip carries none
  assert.ok(cornerHandles.length >= 8);
  for (const h of cornerHandles) assert.match(h.corner, /^(nw|ne|sw|se)$/);
  for (const h of edge) assert.equal(h.corner, undefined);
});

test('the rotate cursor is an OPEN dark arc and a filled head with a white outline behind, never a filled disc or a fat halo', async () => {
  // Given the rotation zone's cursor rule, decoded from its data URL
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('./board.css', import.meta.url), 'utf8');
  const url = /\.handle\[data-kind="rotate"\]::before \{\s*cursor: url\("(data:image\/svg\+xml,[^"]*)"\) 12 12, grab;/.exec(css)?.[1];
  const svg = decodeURIComponent(url ?? '');
  // When the arc's fill and the two ways of making it read on a dark board are looked for
  const arcOpen = /M18\.5 12a6\.5 6\.5 0 1 1-2\.77-5\.33' fill='none' stroke='#111'/.test(svg);
  const outlineBehind = svg.indexOf("stroke='#fff'") < svg.indexOf("stroke='#111'");
  // Then the arc is unfilled (a filled open arc closes into a black pie), the white pass is
  // drawn before the dark one, and no stroke is the old 4.2px halo
  assert.ok(url, 'the cursor is an inline SVG with a grab fallback');
  assert.ok(arcOpen, 'the arc is fill=none and stroked dark');
  assert.ok(outlineBehind, 'the white outline is drawn before the dark shape');
  assert.ok(!/stroke-width='4\.2'/.test(svg), 'no 4.2px halo under a 2.2px line');
});
