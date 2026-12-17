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

// The caption font in px for a box over a picture `picH` tall. The font is the box's width
// fraction times a constant times the picture's HEIGHT — not its width — so the text scales
// with how large the picture actually is on screen, and a portrait file, which is tall, gets
// larger text than a landscape one of the same box. At the default box (0.8 wide) over a
// 360px-tall picture this is 0.8 × 0.08125 × 360 ≈ 23px, a comfortable reading size.
export const SUB_FONT_PER_WIDTH = 0.08125;

// A number in 0..1 for a coordinate, or `fallback` for anything that is not a finite number.
const unit = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback; };

// The caption box's height as a fraction of the picture's HEIGHT, from its width the same way
// the font is (box.w × SUB_FONT_PER_WIDTH × picH). The box is a two-line cue: its CSS is
// line-height 1.3 with 0.15em of padding above and below, so two lines are 2 × 1.3 + 0.3
// font-sizes tall. (The 1px frame is left out: it is under a pixel of the picture's height.)
// The box is bottom-anchored, so this is how far its top reaches ABOVE its `y` — the number
// the clamps need to keep the whole box on the picture.
export const SUB_HEIGHT_PER_WIDTH = SUB_FONT_PER_WIDTH * (2 * 1.3 + 0.3);
export function boxHeight(box) {
  return box.w * SUB_HEIGHT_PER_WIDTH;
}

// The caption box off a raw record: { x, y, w } with every member clamped into range, or null
// when there is no usable box at all. Like the thumbnail sheet's fields, a box is read whole:
// one member that is junk makes the whole thing absent, so the default is used rather than a
// box that is half where the user left it. `y` is floored at the box's height, like moveBox,
// so a box saved with its bottom at the picture's top — where the caption would hang above
// the picture and be clipped away — loads with its top on the top edge instead.
export function subBoxOf(v) {
  if (!v || typeof v !== 'object') return null;
  const has = (k) => v[k] != null && Number.isFinite(Number(v[k]));
  if (!has('x') || !has('y') || !has('w')) return null;
  const w = Math.min(1, Math.max(MIN_SUB_WIDTH, Number(v.w)));
  return {
    x: unit(v.x, DEFAULT_SUB_BOX.x),
    y: Math.max(boxHeight({ w }), unit(v.y, DEFAULT_SUB_BOX.y)),
    w,
  };
}

// Whether a box is the default one, member for member — the test for writing no key.
export function isDefaultSubBox(box) {
  return !!box && box.x === DEFAULT_SUB_BOX.x && box.y === DEFAULT_SUB_BOX.y && box.w === DEFAULT_SUB_BOX.w;
}

// Move the box so its bottom-centre anchor sits at (x, y) in picture fractions, clamped so
// the WHOLE box stays inside the picture: the anchor cannot pass half the box's width from
// either side edge, its bottom cannot go below the bottom edge, and its bottom cannot rise
// above the top edge by more than the box is tall — so the top of the box never leaves the
// picture. (A box above the picture would be clipped away by the caption layer's overflow,
// frame and grips with it, leaving nothing on screen to drag back.)
export function moveBox(box, x, y) {
  const half = box.w / 2, h = boxHeight(box);
  return {
    x: Math.min(1 - half, Math.max(half, x)),
    y: Math.min(1, Math.max(h, unit(y, box.y))),
    w: box.w,
  };
}

// Scale the box about its anchor by `factor`, keeping the anchor where it is: width and text
// size change together, so the same cue wraps at the same words at every size. Width is
// clamped to MIN_SUB_WIDTH..1, and the anchor is pulled inward ONLY when the wider box would
// spill past an edge — horizontally past a side, vertically when a taller box would carry its
// top above the picture. The spill is judged against the box's EDGES with a tolerance,
// because the width is a product and a centred box's half-width can carry float error —
// without it a size drag would nudge the position by 5e-17, and the anchor would not be "kept".
export function scaleBox(box, factor) {
  const w = Math.min(1, Math.max(MIN_SUB_WIDTH, box.w * factor));
  const half = w / 2;
  const eps = 1e-9;
  const x = box.x - half < -eps ? half : (box.x + half > 1 + eps ? 1 - half : box.x);
  return { x, y: Math.max(boxHeight({ w }) - eps, box.y), w };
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

// The caption font in px for a box over a picture `picH` tall.
export function subFontPx(box, picH) {
  return box.w * SUB_FONT_PER_WIDTH * picH;
}


// A pointer's travel in SCREEN pixels as a travel in PICTURE fractions — the one conversion
// both caption drags use. The board rotates an item by `rotation` degrees and scales the whole
// layer by the camera's zoom (board.js: `rotate(${item.rotation}deg)` on the wrapper,
// `scale(${camera.scale})` on the layer), so a screen delta is un-rotated and un-scaled before
// it is measured against the picture's LAYOUT size. The inverse of the board's own
// screenCorners, with the same angle and the same screen-y-down convention.
//
// Deliberately a DELTA and never a position: a delta needs no client rect. The rect of a
// turned element is its axis-aligned screen box — for a 640×360 picture turned 30° it is
// ~734×632 — and dividing by that squashes and mixes the two axes, so a drag straight up
// moves the caption sideways.
export function deltaFrac(dxScreen, dyScreen, { rotation = 0, zoom = 1, picW = 0, picH = 0 } = {}) {
  const a = (Number(rotation) || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const z = Number(zoom) > 0 ? Number(zoom) : 1;
  const dx = (dxScreen * c + dyScreen * s) / z;
  const dy = (dyScreen * c - dxScreen * s) / z;
  return { dx: picW > 0 ? dx / picW : 0, dy: picH > 0 ? dy / picH : 0 };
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

// ---------- the rolling window ----------

// A gap at most this long between two cues is a SEAM, not a pause: the rolling format writes
// its carried line as a 10 ms cue, and where nothing carries over it writes no repeat cue at
// all, leaving 10 ms uncovered between two long cues. Either way the speaker has not stopped,
// so the window holds across it. A longer gap is a real pause, and the caption is empty.
export const ROLL_SEAM = 0.02;

// The file's lines in the order they first appear, as `{ id, text }` — or null when the file
// is ORDINARY, meaning no cue repeats a line of the cue before it. The id is the line's index
// in this order, so a line carried from one cue to the next is one object under one id, never
// two equal strings that a view would have to tell apart.
//
// This is the whole decision about what a rolling file is. A single repeat anywhere makes the
// file rolling; a file whose cues each bring only new lines is left to the ordinary view, which
// shows one cue at a time exactly as before.
export function rollingOf(cues) {
  if (!cues.some((c, i) => i > 0 && c.text.split('\n').some((l) => cues[i - 1].text.split('\n').includes(l)))) return null;
  const lines = [];
  const byText = new Map();
  for (const c of cues) {
    for (const text of c.text.split('\n')) {
      if (!byText.has(text)) { const line = { id: lines.length, text }; byText.set(text, line); lines.push(line); }
    }
  }
  return lines;
}

// The two-line window on screen at `t` seconds, or null in a real pause. A rolling file's cues
// each hold the window at one moment: its lines are the cue's, newest last. Across a seam the
// PREVIOUS cue's window is held, so the caption never blanks between two long cues; the 10 ms
// repeat cues are simply never landed on as anything but themselves, their text being the
// window's first line already. Resolves `{ lines: [older, newer] }`, each a member of the
// array rollingOf answered, or null when nothing is on screen.
export function rollingAt(lines, cues, t) {
  const cue = activeCue(cues, t);
  if (cue) return windowOf(cue, lines);
  const before = cues.filter((c) => c.end <= t && t - c.end <= ROLL_SEAM).pop();
  return before ? windowOf(before, lines) : null;
}

// A cue's window: its lines in cue order, looked up by text in the file's line list, cut to the
// newest two. A cue that repeats its predecessor's lines shows those same line objects, which
// is what makes a carried line stay put on screen rather than appear twice. A cue with one
// line of its own — the rolling format's 10 ms repeat, or the file's very first cue — is padded
// with the line before it in the file's order, so the window is two lines whenever two exist:
// a one-line flash in the middle of a sentence is what the window exists to prevent.
function windowOf(cue, lines) {
  const texts = cue.text.split('\n');
  const found = texts.map((text) => lines.find((l) => l.text === text)).filter(Boolean);
  // Dedupe in cue order, keeping the last occurrence, so a cue that lists a line twice shows it
  // once at its newest place.
  const seen = new Set();
  const uniq = found.reverse().filter((l) => !seen.has(l.id) && seen.add(l.id)).reverse();
  const last = uniq[uniq.length - 1];
  const newest = uniq.slice(-2);
  return { lines: newest.length === 2 || !last || last.id === 0 ? newest : [lines[last.id - 1], last] };
}
