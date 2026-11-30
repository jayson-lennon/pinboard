// Unit tests for highlight geometry (pure, no DOM) and the model's highlights field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cloneHighlights, discardNarrow, expandToLineBoxes, highlightAt, hitTest, lineBoxesFromSpans, makeHighlight, mergeLines, rectToCss, rectToPage, rectsFromSelection,
} from '../src/items/highlights.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('rectToPage divides by the render scale', () => {
  // A 100×20 CSS px box drawn at scale 2 (2 CSS px per page unit) is 50×10 page units.
  assert.deepEqual(rectToPage({ left: 40, top: 60, width: 100, height: 20 }, 2), [20, 30, 50, 10]);
});

test('rectToPage rejects zero/negative scale and empty rects', () => {
  assert.equal(rectToPage({ left: 0, top: 0, width: 10, height: 10 }, 0), null);
  assert.equal(rectToPage({ left: 0, top: 0, width: 10, height: 10 }, -1), null);
  assert.equal(rectToPage({ left: 0, top: 0, width: 0, height: 10 }, 1), null);
  assert.equal(rectToPage({ left: 0, top: 0, width: 10, height: NaN }, 1), null);
});

test('page units round-trip through any scale (the reason highlights are stored in page space)', () => {
  // Select at scale 1.5, store, then render at scale 0.8 (the item was resized): the
  // box lands on the same words in page space.
  const screen = { left: 300, top: 120, width: 150, height: 18 };
  const pageRect = rectToPage(screen, 1.5);
  const back = rectToCss(pageRect, 1.5);
  assert.ok(near(back.x, 300) && near(back.y, 120) && near(back.w, 150) && near(back.h, 18));
  const smaller = rectToCss(pageRect, 0.8);
  assert.ok(near(smaller.w, 150 * (0.8 / 1.5)) && near(smaller.h, 18 * (0.8 / 1.5)));
});

test('rectsFromSelection shifts by the page origin and converts to page units', () => {
  const origin = { x: 100, y: 200 };
  const rects = rectsFromSelection([{ left: 120, top: 230, width: 40, height: 10 }], origin, 2);
  assert.deepEqual(rects, [[10, 15, 20, 5]]);
});

test('rectsFromSelection discards rects narrower than 2 page units', () => {
  const rects = rectsFromSelection([
    { left: 10, top: 10, width: 20, height: 10 },  // kept
    { left: 40, top: 10, width: 1.5, height: 10 }, // sliver: dropped
    { left: 60, top: 10, width: 0, height: 10 },   // empty: dropped
  ], { x: 0, y: 0 }, 1);
  assert.deepEqual(rects, [[10, 10, 20, 10]]);
});

test('discardNarrow keeps rects at exactly the minimum', () => {
  assert.deepEqual(discardNarrow([[0, 0, 2, 5], [0, 0, 1.99, 5]], 2), [[0, 0, 2, 5]]);
});

test('mergeLines joins runs on the same line into one box', () => {
  // Three word-runs across one line, slightly different heights/baselines.
  const merged = mergeLines([
    [0, 100, 40, 12],
    [42, 100, 30, 12],
    [74, 101, 25, 11],
  ]);
  assert.equal(merged.length, 1);
  const [x, y, w, h] = merged[0];
  assert.equal(x, 0);
  assert.ok(near(w, 99));          // 74 + 25
  assert.equal(y, 100);
  assert.ok(near(h, 12));          // bottom 112 - top 100
});

test('mergeLines keeps separate lines separate', () => {
  const merged = mergeLines([
    [0, 100, 40, 12],
    [0, 140, 40, 12],
    [10, 180, 40, 12],
  ]);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged.map((r) => r[1]), [100, 140, 180]);
});

test('mergeLines returns copies, never mutates its input', () => {
  const input = [[0, 0, 10, 10], [12, 0, 10, 10]];
  const snapshot = JSON.stringify(input);
  mergeLines(input);
  assert.equal(JSON.stringify(input), snapshot);
});

test('hitTest is inclusive of edges and honours padding', () => {
  const rects = [[10, 10, 20, 10]];
  assert.equal(hitTest(rects, 15, 15), true);
  assert.equal(hitTest(rects, 10, 10), true);   // top-left corner
  assert.equal(hitTest(rects, 30, 20), true);   // bottom-right corner
  assert.equal(hitTest(rects, 31, 15), false);
  assert.equal(hitTest(rects, 33, 15, 4), true); // within 4 units of the edge
});

test('highlightAt matches by page and prefers the topmost (last) highlight', () => {
  const a = makeHighlight({ id: 'a', page: 1, color: '#f00', rects: [[0, 0, 100, 20]] });
  const b = makeHighlight({ id: 'b', page: 1, color: '#0f0', rects: [[50, 0, 100, 20]] });
  const onPage2 = makeHighlight({ id: 'c', page: 2, color: '#00f', rects: [[0, 0, 100, 20]] });
  const list = [a, b, onPage2];
  assert.equal(highlightAt(list, 1, 75, 10)?.id, 'b'); // overlapping: last drawn wins
  assert.equal(highlightAt(list, 1, 10, 10)?.id, 'a');
  assert.equal(highlightAt(list, 2, 10, 10)?.id, 'c');
  assert.equal(highlightAt(list, 1, 500, 500), null);
  assert.equal(highlightAt(list, 3, 10, 10), null);
});

test('makeHighlight rounds rect coordinates to 2 decimals', () => {
  // 1.005 is 1.00499… in binary floating point, so it rounds DOWN to 1 — the expected
  // value reflects what the number actually is, not its decimal spelling.
  const h = makeHighlight({ id: 'h', page: 3, color: '#ff0', rects: [[0.123456, 1.005, 9.999, 2.5]] });
  assert.deepEqual(h, { id: 'h', page: 3, color: '#ff0', rects: [[0.12, 1, 10, 2.5]] });
});

test('cloneHighlights deep-copies rects and assigns fresh ids', () => {
  let n = 0;
  const src = [makeHighlight({ id: 'x', page: 1, color: '#fff', rects: [[1, 2, 3, 4]] })];
  const copy = cloneHighlights(src, () => `n${++n}`);
  assert.equal(copy[0].id, 'n1');
  assert.equal(copy[0].rects[0][0], 1);
  copy[0].rects[0][0] = 999;
  assert.equal(src[0].rects[0][0], 1, 'source must not share arrays with the clone');
  assert.deepEqual(cloneHighlights(undefined, () => 'z'), []);
});

// ---- line boxes (highlights cover the whole line, no gaps between lines) ----
test('lineBoxesFromSpans gives each line the pitch to the next line as its height', () => {
  // 11px ink on a 14px pitch, three lines.
  const spans = [[72, 100, 300, 11], [72, 114, 290, 11], [72, 128, 280, 11]];
  const boxes = lineBoxesFromSpans(spans);
  assert.deepStrictEqual(boxes, [[72, 100, 300, 14], [72, 114, 290, 14], [72, 128, 280, 14]]);
});
test('lineBoxesFromSpans joins spans on the same line horizontally', () => {
  const boxes = lineBoxesFromSpans([[72, 100, 150, 11], [222, 100, 150, 11], [72, 114, 200, 11]]);
  assert.deepStrictEqual(boxes.slice(0, 1), [[72, 100, 300, 14]]);
});
test('expandToLineBoxes keeps the horizontal extent and takes the line height', () => {
  const boxes = [[72, 100, 300, 14], [72, 114, 290, 14], [72, 128, 280, 14]];
  // A partial run on line 2 (ink box) → same x/w, line 2's y/h.
  assert.deepStrictEqual(expandToLineBoxes([[120, 115, 100, 11]], boxes), [[120, 114, 100, 14]]);
});
test('expandToLineBoxes makes consecutive highlighted lines a continuous band', () => {
  const boxes = [[72, 100, 300, 14], [72, 114, 290, 14], [72, 128, 280, 14]];
  const out = expandToLineBoxes([[80, 101, 200, 11], [72, 115, 290, 11], [72, 129, 100, 11]], boxes);
  assert.deepStrictEqual(out, [[80, 100, 200, 14], [72, 114, 290, 14], [72, 128, 100, 14]]);
  // No vertical gap between neighbours: each bottom meets the next top.
  for (let i = 1; i < out.length; i++) assert.strictEqual(out[i - 1][1] + out[i - 1][3], out[i][1]);
});
test('expandToLineBoxes assigns a rect to the line it overlaps most', () => {
  const boxes = [[72, 100, 300, 14], [72, 114, 290, 14]];
  // A rect straddling the boundary but mostly on line 1 → line 1.
  assert.deepStrictEqual(expandToLineBoxes([[72, 108, 50, 8]], boxes), [[72, 100, 50, 14]]);
});
test('expandToLineBoxes is a no-op copy without line boxes', () => {
  assert.deepStrictEqual(expandToLineBoxes([[1, 2, 3, 4]], []), [[1, 2, 3, 4]]);
});
test('lineBoxesFromSpans does not paint the blank line after a paragraph break', () => {
  // Two sentences a paragraph apart (pitch 40) on 11px ink: the first box is capped at
  // 1.45× the ink (~16), not 40 — a highlighter must not paint the empty line below.
  const boxes = lineBoxesFromSpans([[72, 100, 300, 11], [72, 140, 200, 11]]);
  assert.strictEqual(boxes[0][3], 15.95);
  assert.strictEqual(boxes[1][3], 15.95);
});
test('lineBoxesFromSpans still closes the gap on a normal 14px pitch', () => {
  const boxes = lineBoxesFromSpans([[72, 100, 300, 11], [72, 114, 290, 11]]);
  assert.strictEqual(boxes[0][3], 14); // pitch (<= 1.45 × 11 = 15.95)
});
