// Highlight geometry for PDF items. Pure functions, no DOM, so the math is unit-tested
// in Node. A highlight is stored on the PDF item as page-space rectangles:
//
//   item.highlights = [{ id, page, color, rects: [[x, y, w, h], ...] }]
//
// "Page space" is pdf.js's viewport at scale 1 (CSS px of the unscaled page, origin at
// the top-left corner of the page). Storing page units rather than item pixels is the
// whole point: a highlight stays on its words when the item is resized, moved, rotated,
// or the board is zoomed, because the view multiplies by the CURRENT scale on render.

// One screen rect (CSS px, as from Range.getClientRects) → page units.
//   scale   page units per CSS px at the current render = pageWidth / renderedCSSWidth
export function rectToPage(rect, scale) {
  if (!(scale > 0)) return null;
  const w = rect.width / scale, h = rect.height / scale;
  if (!(w > 0) || !(h > 0)) return null;
  return [rect.left / scale, rect.top / scale, w, h];
}

// Convert every client rect of a DOM Selection/Range to page units.
//   clientRects  array-like of { left, top, width, height } in SCREEN coordinates
//   origin       { x, y } screen coordinates of the page's top-left corner
//   scale        page units per CSS px
// Returns page-space rects (already relative to the page), narrow slivers discarded.
export function rectsFromSelection(clientRects, origin, scale) {
  const out = [];
  for (const r of Array.from(clientRects || [])) {
    const local = { left: r.left - origin.x, top: r.top - origin.y, width: r.width, height: r.height };
    const p = rectToPage(local, scale);
    if (p) out.push(p);
  }
  return mergeLines(discardNarrow(out, MIN_WIDTH));
}

export const MIN_WIDTH = 2; // page units; narrower rects are caret/kerning slivers

export function discardNarrow(rects, minWidth = MIN_WIDTH) {
  return rects.filter((r) => r[2] >= minWidth);
}

// Merge rects that sit on the same text line (vertical overlap) into one box per line.
// A drag across a line produces one rect per text run; one box per line reads as a
// continuous highlighter stroke instead of a row of separate blocks.
export function mergeLines(rects, tolerance = 0.5) {
  const sorted = [...rects].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const lines = [];
  for (const r of sorted) {
    const last = lines[lines.length - 1];
    if (last && verticalOverlap(last, r) >= tolerance) {
      // Same line: extend the box horizontally.
      last[0] = Math.min(last[0], r[0]);
      const right = Math.max(last[0] + last[2], r[0] + r[2]);
      last[2] = right - last[0];
      const bottom = Math.max(last[1] + last[3], r[1] + r[3]);
      last[1] = Math.min(last[1], r[1]);
      last[3] = bottom - last[1];
    } else {
      lines.push([...r]);
    }
  }
  return lines;
}

// Fraction of the shorter height by which two rects overlap vertically (0..1).
function verticalOverlap(a, b) {
  const top = Math.max(a[1], b[1]);
  const bottom = Math.min(a[1] + a[3], b[1] + b[3]);
  const overlap = bottom - top;
  if (overlap <= 0) return 0;
  return overlap / Math.min(a[3], b[3]);
}

// Round rects to 2 decimals so serialised highlights are stable and diff-friendly.
export function roundRects(rects, digits = 2) {
  const k = 10 ** digits;
  return rects.map((r) => r.map((v) => Math.round(v * k) / k));
}

// Page units → screen/CSS px for rendering. Inverse of rectToPage.
export function rectToCss(rect, scale, origin = { x: 0, y: 0 }) {
  return { x: origin.x + rect[0] * scale, y: origin.y + rect[1] * scale, w: rect[2] * scale, h: rect[3] * scale };
}

// Is a point (in page units) inside any rect of the highlight? Used for click-to-delete.
export function hitTest(rects, px, py, pad = 0) {
  return rects.some((r) => px >= r[0] - pad && px <= r[0] + r[2] + pad && py >= r[1] - pad && py <= r[1] + r[3] + pad);
}

// The highlight under a click, if any. `point` is in page units.
export function highlightAt(highlights, page, px, py, pad) {
  // Later highlights are drawn on top, so test from the end.
  for (let i = highlights.length - 1; i >= 0; i -= 1) {
    const h = highlights[i];
    if (h.page === page && hitTest(h.rects, px, py, pad)) return h;
  }
  return null;
}

// Snap selection rects to their LINE boxes so a highlight covers the whole line, like a
// real highlighter, instead of a thin band on the glyphs. Each rect keeps its own
// horizontal extent (partial lines stay partial) but takes the vertical extent of the
// line it sits on. With line heights = the line pitch, consecutive highlighted lines
// form one continuous band with no gaps between them.
//   rects      page-space selection rects (from rectsFromSelection)
//   lineBoxes  page-space [x, y, w, h] of every text line on the page, h = line pitch
// A rect is assigned to the line whose vertical band overlaps it the most.
export function expandToLineBoxes(rects, lineBoxes) {
  if (!lineBoxes?.length) return rects.map((r) => [...r]);
  const out = [];
  for (const r of rects) {
    const top = r[1], bottom = r[1] + r[3];
    let best = null, bestOverlap = 0;
    for (const lb of lineBoxes) {
      const lt = lb[1], lbBottom = lb[1] + lb[3];
      const overlap = Math.min(bottom, lbBottom) - Math.max(top, lt);
      if (overlap > bestOverlap) { bestOverlap = overlap; best = lb; }
    }
    if (!best) { out.push([...r]); continue; }
    // Keep the glyph box's horizontal extent; vertical = the line box, but never let the
    // highlight start below the glyph's top (ascenders live above it).
    out.push([r[0], best[1], r[2], best[3]]);
  }
  return mergeLines(out);
}

// Page-space line boxes from the text layer's spans. Each span's own box is the ink box;
// a line's full height is the pitch to the next line (last line: its ink height + the
// average gap). Pure over arrays so it is testable; the view feeds it span rects.
export function lineBoxesFromSpans(spans) {
  const sorted = [...spans].sort((a, b) => a[1] - b[1]);
  const lines = [];
  for (const sp of sorted) {
    const last = lines[lines.length - 1];
    // Same line: vertical overlap with the line built so far.
    if (last && Math.min(last[1] + last[3], sp[1] + sp[3]) - Math.max(last[1], sp[1]) > 0) {
      const x0 = Math.min(last[0], sp[0]); const x1 = Math.max(last[0] + last[2], sp[0] + sp[2]);
      last[0] = x0; last[2] = x1 - x0;
      last[1] = Math.min(last[1], sp[1]); last[3] = Math.max(last[1] + last[3], sp[1] + sp[3]) - last[1];
    } else lines.push([...sp]);
  }
  // Height = pitch to the next line's top, so consecutive highlighted lines meet with no
  // gap. But a line followed by a BLANK line (paragraph break) must not paint the blank
  // line: cap the box at 1.45× the ink height (an 11px line → ~16px, enough for a 14px
  // pitch, not for a 40px paragraph gap). The last line gets the average pitch, capped.
  const pitches = [];
  for (let i = 1; i < lines.length; i++) pitches.push(lines[i][1] - lines[i - 1][1]);
  const pitch = pitches.length ? pitches.reduce((a, b) => a + b, 0) / pitches.length : lines[0]?.[3] || 0;
  const cap = (l) => Math.round(l[3] * 1.45 * 100) / 100;
  return lines.map((l, i) => {
    const want = i < lines.length - 1 ? lines[i + 1][1] - l[1] : Math.max(pitch, l[3]);
    return [l[0], l[1], l[2], Math.min(want, cap(l))];
  });
}

// A new highlight record. `id` is supplied by the caller (state.js uid) to keep this
// module free of imports and randomness.
export function makeHighlight({ id, page, color, rects }) {
  return { id, page, color, rects: roundRects(rects) };
}

// Deep copy with fresh ids (for duplicating a tab or item). `nextId()` returns an id.
export function cloneHighlights(highlights, nextId) {
  return (highlights || []).map((h) => ({ id: nextId(), page: h.page, color: h.color, rects: h.rects.map((r) => [...r]) }));
}
