// Pure subtitle maths for the video item: the caption box's default, its clamps, and the
// geometry of the picture inside a stretched box. No DOM, no state — `core/state.js` imports
// the type, and the type's normaliser reads DEFAULT_SUB_BOX from here, so this must import in
// Node. The cue parser (parseSubs) is added here too, beside the geometry it lays out.

// Where a video's captions sit when the user has not moved them: the box's bottom edge 10%
// above the picture's bottom edge, 80% of the picture wide, horizontally centred.
//
// The anchor is the box's horizontal CENTRE and its BOTTOM, both as fractions of the picture.
// Bottom-anchored, so a caption that wraps to two lines grows upward and its last line stays
// where the first line of a one-line cue would be — the way every player places subtitles.
export const DEFAULT_SUB_BOX = Object.freeze({ x: 0.5, y: 0.9, w: 0.8 });

// The narrowest the box can be dragged, as a fraction of the picture's width. Below this a
// cue would be one word per line.
export const MIN_SUB_WIDTH = 0.1;

// A number in 0..1 for a coordinate, or `fallback` for anything that is not a finite number.
const unit = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback; };

// The caption box off a raw record: { x, y, w } with every member clamped into range, or null
// when there is no usable box at all. Like the thumbnail sheet's fields, a box is read whole:
// one member that is junk makes the whole thing absent, so the default is used rather than a
// box that is half where the user left it.
export function subBoxOf(v) {
  if (!v || typeof v !== 'object') return null;
  const has = (k) => v[k] != null && Number.isFinite(Number(v[k]));
  if (!has('x') || !has('y') || !has('w')) return null;
  return {
    x: unit(v.x, DEFAULT_SUB_BOX.x),
    y: unit(v.y, DEFAULT_SUB_BOX.y),
    w: Math.min(1, Math.max(MIN_SUB_WIDTH, Number(v.w))),
  };
}

// Whether a box is the default one, member for member — the test for writing no key.
export function isDefaultSubBox(box) {
  return !!box && box.x === DEFAULT_SUB_BOX.x && box.y === DEFAULT_SUB_BOX.y && box.w === DEFAULT_SUB_BOX.w;
}

// Move the box so its bottom-centre anchor sits at (x, y) in picture fractions, clamped so
// the box stays inside the picture: the anchor cannot pass half the box's width from either
// side edge, nor its bottom below the bottom edge.
export function moveBox(box, x, y) {
  const half = box.w / 2;
  return {
    x: Math.min(1 - half, Math.max(half, x)),
    y: unit(y, box.y),
    w: box.w,
  };
}

// Scale the box about its anchor by `factor`, keeping the anchor where it is: width and text
// size change together, so the same cue wraps at the same words at every size. Width is
// clamped to MIN_SUB_WIDTH..1, and the anchor is pulled inward ONLY when the wider box would
// spill past an edge. The spill is judged against the box's EDGES with a tolerance, because
// the width is a product and a centred box's half-width can carry float error — without it a
// size drag would nudge the position by 5e-17, and the anchor would not be "kept".
export function scaleBox(box, factor) {
  const w = Math.min(1, Math.max(MIN_SUB_WIDTH, box.w * factor));
  const half = w / 2;
  const eps = 1e-9;
  const x = box.x - half < -eps ? half : (box.x + half > 1 + eps ? 1 - half : box.x);
  return { x, y: box.y, w };
}

// The picture's rectangle inside an item box, for `object-fit: contain`: the video's own
// width and height fitted inside the box's, centred. All the caller needs are the fitted
// size and the offsets of the picture's top-left corner inside the box, in the box's own
// (layout) pixels. Dimensions that are unknown (0) give the whole box: until the video's
// metadata is read there is no better answer, and the captions are not shown before it.
export function pictureFit(boxW, boxH, videoW, videoH) {
  if (!(videoW > 0) || !(videoH > 0) || !(boxW > 0) || !(boxH > 0)) {
    return { x: 0, y: 0, w: Math.max(0, boxW), h: Math.max(0, boxH) };
  }
  const k = Math.min(boxW / videoW, boxH / videoH);
  const w = videoW * k, h = videoH * k;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

// The caption font in px for a box over a picture `picH` tall. The font is the box's width
// fraction times a constant times the picture's HEIGHT — not its width — so the text scales
// with how large the picture actually is on screen, and a portrait file, which is tall, gets
// larger text than a landscape one of the same box. At the default box (0.8 wide) over a
// 360px-tall picture this is 0.8 × 0.08125 × 360 ≈ 23px, a comfortable reading size.
export const SUB_FONT_PER_WIDTH = 0.08125;
export function subFontPx(box, picH) {
  return box.w * SUB_FONT_PER_WIDTH * picH;
}

// ---------- cues ----------

// `HH:MM:SS.mmm` or `MM:SS.mmm` — `,` or `.` before the milliseconds — as seconds, or NaN
// for anything that is not a timestamp. Both formats write the same shape here.
function stamp(s) {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*$/.exec(s);
  if (!m) return NaN;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

// `start --> end` with an optional run of cue settings after the end (WebVTT), as
// { start, end } in seconds, or null when either stamp is unreadable or the cue ends before
// it begins. Everything after the end stamp is ignored: position and alignment are the
// user's box on the board, never the file's.
function timing(line) {
  const m = /^\s*(\S+)\s*-->\s*(\S+)/.exec(line);
  if (!m) return null;
  const start = stamp(m[1]), end = stamp(m[2]);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}

// WebVTT's inline markup off a line: tags gone, the text inside them kept. An ampersand
// entity is decoded, since WebVTT writes `&amp;` for a literal one.
function plainVtt(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}

// A WebVTT file: it opens with the `WEBVTT` signature, optionally followed by a header line
// of its own, and cues may carry identifiers and settings; NOTE and STYLE/REGION blocks are
// skipped. SubRip (or anything without the signature) is read with its own rules: a cue is
// an index line, the timing, then text, and inline tags are kept as written — a SubRip
// `<i>` is the file's own emphasis, shown literally rather than guessed at.
//
// Resolves an array of { start, end, text } sorted by start, text being the cue's lines
// joined with newlines. A cue whose timing cannot be read is dropped and never throws: a
// view must render whatever it can of a bad file.
export function parseSubs(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const vtt = /^WEBVTT\b/.test(src);
  const body = vtt ? src.replace(/^WEBVTT[^\n]*\n?/, '') : src;
  const cues = [];
  for (const block of body.split(/\n{2,}/)) {
    const lines = block.split('\n').map((l) => l.trim()).filter((l) => l.length);
    if (!lines.length) continue;
    if (vtt && /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const when = timing(lines[at]);
    if (!when) continue;
    const body_ = lines.slice(at + 1).join('\n');
    if (!body_) continue;
    cues.push({ start: when.start, end: when.end, text: vtt ? plainVtt(body_) : body_ });
  }
  return cues.sort((a, b) => a.start - b.start);
}

// The cue on screen at `t` seconds, or null between cues. A cue shows from its start
// inclusive to its end exclusive, so two abutting cues never both show.
export function activeCue(cues, t) {
  for (const c of cues) { if (t >= c.start && t < c.end) return c; }
  return null;
}
