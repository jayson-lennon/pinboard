// Unit tests for the video item's pure subtitle helpers: the caption box's default, clamps and
// drags; the picture's rectangle inside a stretched box; the font; and the cue parser for
// SubRip and WebVTT. No DOM — these import in Node beside the type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SUB_BOX, MIN_SUB_WIDTH, SUB_FONT_PER_WIDTH, SUB_HEIGHT_PER_WIDTH,
  subBoxOf, isDefaultSubBox, moveBox, scaleBox, pictureFit, subFontPx, deltaFrac, boxHeight,
  parseSubs, activeCue, ROLL_SEAM, rollingOf, rollingAt,
} from './subs.js';

// ---------- the box off a raw record ----------

test('subBoxOf reads a complete box with every member in range', () => {
  // Given a saved box.
  const raw = { x: 0.3, y: 0.5, w: 0.4 };

  // When it is read.
  const box = subBoxOf(raw);

  // Then it is the box as saved.
  assert.deepEqual(box, { x: 0.3, y: 0.5, w: 0.4 });
});

for (const [label, raw] of [['null', null], ['a string', 'box'], ['a box missing its width', { x: 0.3, y: 0.5 }], ['a box whose x is NaN', { x: NaN, y: 0.5, w: 0.4 }]]) {
  test(`subBoxOf answers null for ${label}`, () => {
    // Given a value that is not a usable box.
    // When it is read.
    const box = subBoxOf(raw);

    // Then there is no box — never a half-read one.
    assert.equal(box, null);
  });
}

test('subBoxOf clamps a box saved out of range', () => {
  // Given a box whose centre is past the right edge, bottom above the top, and too wide.
  const raw = { x: 1.4, y: -0.2, w: 1.5 };

  // When it is read.
  const box = subBoxOf(raw);

  // Then every member is pulled into range. The bottom is lifted to the box's height — a
  // picture-wide box is about a quarter of the picture tall — rather than left at the top
  // edge, where the whole box would hang above the picture.
  assert.equal(box.x, 1);
  assert.equal(box.w, 1);
  assert.ok(Math.abs(box.y - boxHeight(box)) < 1e-12, `y ${box.y}`);
});

test('subBoxOf widens a box narrower than the minimum', () => {
  // Given a box saved too narrow to be dragged.
  const raw = { x: 0.5, y: 0.9, w: 0.01 };

  // When it is read.
  const box = subBoxOf(raw);

  // Then its width is the minimum.
  assert.equal(box.w, MIN_SUB_WIDTH);
});

test('subBoxOf raises a box saved with its bottom at the picture\'s top so its top is on the edge', () => {
  // Given a box saved by hand with its bottom on the picture's top edge — where the caption
  // would hang entirely above the picture and be clipped away on load.
  const raw = { x: 0.5, y: 0, w: 0.8 };

  // When it is read.
  const box = subBoxOf(raw);

  // Then its bottom is lifted to the box's height, so the whole box is on the picture.
  assert.equal(box.w, 0.8);
  assert.ok(Math.abs(box.y - boxHeight(box)) < 1e-12, `y ${box.y}`);
});

test('boxHeight is the box width times a height that fits a two-line cue', () => {
  // Given the default box, 0.8 wide, whose font over a 360px picture is about 23px.
  // When its height is read as a fraction of the picture, and in pixels.
  const h = boxHeight(DEFAULT_SUB_BOX);
  const px = h * 360;

  // Then it holds two lines at 1.3 plus the 0.3em padding — about 68px — and scales with width.
  assert.equal(SUB_HEIGHT_PER_WIDTH, SUB_FONT_PER_WIDTH * (2 * 1.3 + 0.3));
  assert.ok(px > 66 && px < 70, `px ${px}`);
  assert.ok(Math.abs(boxHeight({ w: 0.4 }) - h / 2) < 1e-12);
});

test('isDefaultSubBox is true only for the default, member for member', () => {
  // Given the default box, and the same box moved a hair.
  const moved = { ...DEFAULT_SUB_BOX, y: DEFAULT_SUB_BOX.y - 0.001 };

  // When each is compared to the default.
  // Then only the untouched one is the default.
  assert.equal(isDefaultSubBox(DEFAULT_SUB_BOX), true);
  assert.equal(isDefaultSubBox(moved), false);
  assert.equal(isDefaultSubBox(null), false);
});

// ---------- moveBox / scaleBox ----------

test('moveBox puts the anchor where the pointer is, keeping the width', () => {
  // Given a box 0.4 wide, so its anchor can reach a quarter of the way across.
  const box = { x: 0.5, y: 0.9, w: 0.4 };

  // When it is moved so its bottom-centre sits at (0.25, 0.6).
  const moved = moveBox(box, 0.25, 0.6);

  // Then the anchor is there and the width is unchanged.
  assert.deepEqual(moved, { x: 0.25, y: 0.6, w: 0.4 });
});

test('moveBox keeps a box dragged past the edge inside the picture', () => {
  // Given the default box, 0.8 wide, so its anchor can travel only 0.4..0.6.
  // When it is dragged far past the right edge and below the bottom.
  const box = moveBox(DEFAULT_SUB_BOX, 2, 1.5);

  // Then the anchor is clamped so the box still fits: 1 − 0.4 across, and the bottom on the edge.
  assert.equal(box.x, 0.6);
  assert.equal(box.y, 1);
  assert.equal(box.w, 0.8);
});

test('moveBox keeps a box dragged far above the picture entirely on it', () => {
  // Given the default box, which is `h` tall — its top reaches `h` above its bottom anchor.
  // When it is dragged far past the top edge: the bottom anchor asked to go above the picture.
  const h = boxHeight(DEFAULT_SUB_BOX);
  const box = moveBox(DEFAULT_SUB_BOX, -2, -1);

  // Then the anchor stops one box-height below the top, so the box's TOP is on the top edge
  // and nothing is left above the picture to be clipped away.
  assert.equal(box.x, 0.4);
  assert.equal(box.y, h);
  assert.equal(box.w, 0.8);
  assert.ok(Math.abs(box.y - h) < 1e-12 && box.y > 0.18 && box.y < 0.2, `y ${box.y}`);
});

test('moveBox keeps the top of a box on the picture at every height it can be dragged to', () => {
  // Given the default box dragged to a series of heights, each above the last.
  // When each is clamped.
  const tops = [0.5, 0.3, 0.15, 0.05, 0, -1].map((y) => moveBox(DEFAULT_SUB_BOX, 0.5, y).y - boxHeight(DEFAULT_SUB_BOX));

  // Then the box's top is never above the picture's top edge.
  assert.ok(tops.every((t) => t >= -1e-12), `tops ${tops.join(', ')}`);
});

test('moveBox ignores a y that is not a number, keeping the old one', () => {
  // Given the default box.
  // When it is moved to a y that is NaN.
  const box = moveBox(DEFAULT_SUB_BOX, 0.5, NaN);

  // Then the old y is kept.
  assert.equal(box.y, DEFAULT_SUB_BOX.y);
});

test('scaleBox scales the width about the anchor and keeps the anchor', () => {
  // Given a box at (0.3, 0.5) 0.4 wide.
  const box = { x: 0.3, y: 0.5, w: 0.4 };

  // When it is scaled by 1.5.
  const scaled = scaleBox(box, 1.5);

  // Then it is 0.6 wide, and its anchor has not moved. The width is a product, so it is
  // compared with a tolerance rather than for an exact float.
  assert.equal(scaled.x, 0.3);
  assert.equal(scaled.y, 0.5);
  assert.ok(Math.abs(scaled.w - 0.6) < 1e-9, `got ${scaled.w}`);
});

test('scaleBox clamps the width at the picture', () => {
  // Given the default box.
  // When it is scaled by 10.
  const scaled = scaleBox(DEFAULT_SUB_BOX, 10);

  // Then it is exactly the picture wide, and centred.
  assert.deepEqual(scaled, { x: 0.5, y: DEFAULT_SUB_BOX.y, w: 1 });
});

test('scaleBox clamps the width at the minimum', () => {
  // Given the default box.
  // When it is scaled by 0.01.
  const scaled = scaleBox(DEFAULT_SUB_BOX, 0.01);

  // Then it is the minimum wide, and its anchor has not moved.
  assert.deepEqual(scaled, { x: 0.5, y: DEFAULT_SUB_BOX.y, w: MIN_SUB_WIDTH });
});

test('scaleBox pulls a box near the top down when a taller one would rise above it', () => {
  // Given a narrow box, 0.2 wide, with its bottom at 0.15 — its top is well inside a picture
  // while it is this small.
  const box = { x: 0.5, y: 0.15, w: 0.2 };

  // When it is scaled by 4 — 0.8 wide, and as tall as the default box.
  const scaled = scaleBox(box, 4);

  // Then the bottom is pulled down to the new height, so the top is on the picture's top edge.
  assert.equal(scaled.w, 0.8);
  assert.ok(Math.abs(scaled.y - boxHeight(scaled)) < 1e-9, `y ${scaled.y}`);
  assert.equal(scaled.x, 0.5);
});

test('scaleBox leaves the bottom alone when a taller box still fits below the top', () => {
  // Given the default box, whose bottom sits at 0.9.
  // When it is scaled up to the whole picture wide.
  const scaled = scaleBox(DEFAULT_SUB_BOX, 1.25);

  // Then the bottom has not moved: only a box that would spill is pulled.
  assert.equal(scaled.w, 1);
  assert.equal(scaled.y, DEFAULT_SUB_BOX.y);
});

test('scaleBox pulls an off-centre box inward when a wider one would spill', () => {
  // Given a box hugging the left edge: 0.4 wide with its anchor at 0.2.
  const box = { x: 0.2, y: 0.5, w: 0.4 };

  // When it is scaled by 2 — 0.8 wide, which at x 0.2 would hang 0.2 past the left edge.
  const scaled = scaleBox(box, 2);

  // Then the anchor is pulled to half the new width so the box just fits.
  assert.deepEqual(scaled, { x: 0.4, y: 0.5, w: 0.8 });
});

// ---------- pictureFit ----------

test('pictureFit gives the whole box to a picture with the box\'s own aspect', () => {
  // Given a 640×360 box and a 16:9 picture.
  // When the picture is fitted.
  const fit = pictureFit(640, 360, 1280, 720);

  // Then it fills the box exactly, with no offset.
  assert.deepEqual(fit, { x: 0, y: 0, w: 640, h: 360 });
});

test('pictureFit letterboxes a picture inside a box stretched wide', () => {
  // Given a box stretched to 1000×360 by Ctrl-drag, and a 16:9 picture.
  // When the picture is fitted.
  const fit = pictureFit(1000, 360, 1280, 720);

  // Then it is 640×360, centred, with 180px bars on each side.
  assert.deepEqual(fit, { x: 180, y: 0, w: 640, h: 360 });
});

test('pictureFit pillarboxes a picture inside a box stretched tall', () => {
  // Given a box stretched to 640×800, and a 16:9 picture.
  // When the picture is fitted.
  const fit = pictureFit(640, 800, 1280, 720);

  // Then it is 640×360, centred, with 220px bars above and below.
  assert.deepEqual(fit, { x: 0, y: 220, w: 640, h: 360 });
});

test('pictureFit gives the whole box when the picture\'s dimensions are unknown', () => {
  // Given a box whose video has not reported its size yet.
  // When the picture is fitted.
  const fit = pictureFit(640, 360, 0, 0);

  // Then the whole box is the picture, until the metadata arrives.
  assert.deepEqual(fit, { x: 0, y: 0, w: 640, h: 360 });
});

test('pictureFit answers zeros for a box with no size', () => {
  // Given a box that has not been laid out.
  // When the picture is fitted.
  const fit = pictureFit(0, 0, 1280, 720);

  // Then there is no rectangle.
  assert.deepEqual(fit, { x: 0, y: 0, w: 0, h: 0 });
});

// ---------- the font ----------

test('subFontPx is the box width times the constant times the picture height', () => {
  // Given the default box over a 360px-tall picture.
  // When the font is computed.
  const px = subFontPx(DEFAULT_SUB_BOX, 360);

  // Then it is 0.8 × 0.08125 × 360.
  assert.ok(Math.abs(px - DEFAULT_SUB_BOX.w * SUB_FONT_PER_WIDTH * 360) < 1e-9);
  // And it is a readable size, about 23px.
  assert.ok(px > 20 && px < 26, `got ${px}`);
});

test('subFontPx grows with the picture height and the box width', () => {
  // Given the default box over two pictures of different heights.
  const small = subFontPx(DEFAULT_SUB_BOX, 360);
  const tall = subFontPx(DEFAULT_SUB_BOX, 720);
  const wide = subFontPx({ ...DEFAULT_SUB_BOX, w: 1 }, 360);

  // When they are compared.
  // Then a taller picture and a wider box both give larger text.
  assert.ok(tall > small);
  assert.ok(wide > small);
});

// ---------- deltaFrac: a screen travel as a picture travel ----------

// A 640×360 picture, the six-seconds fixture at its natural size.
const PIC = { picW: 640, picH: 360 };
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

test('deltaFrac on an upright picture at 1x divides the travel by the picture\'s size', () => {
  // Given a pointer that travelled 160px right and 36px up over an unturned, unzoomed picture.
  // When the travel is converted.
  const d = deltaFrac(160, -36, { ...PIC, rotation: 0, zoom: 1 });

  // Then it is the travel as fractions of the picture, with no axis mixed into the other.
  assert.ok(near(d.dx, 0.25), `dx ${d.dx}`);
  assert.ok(near(d.dy, -0.1), `dy ${d.dy}`);
});

test('deltaFrac on a picture turned 90 degrees reads a downward drag as travel along the box', () => {
  // Given a picture the board has turned 90 degrees clockwise: its own x axis now runs DOWN
  // the screen and its own y axis runs LEFT. A pointer dragged 80px straight down has travelled
  // along the picture's width.
  // When the travel is converted.
  const d = deltaFrac(0, 80, { ...PIC, rotation: 90, zoom: 1 });

  // Then it is +dx — the picture's width — and no dy, so a turned caption box is dragged the
  // way the pointer goes rather than at right angles to it.
  assert.ok(near(d.dx, 80 / 640, 1e-9), `dx ${d.dx}`);
  assert.ok(near(d.dy, 0, 1e-9), `dy ${d.dy}`);
});

test('deltaFrac on a picture turned 30 degrees keeps a straight-up drag going straight up', () => {
  // Given a picture turned 30 degrees, and a pointer dragged 80px straight up the screen.
  // When the travel is converted back into the picture's own axes.
  const d = deltaFrac(0, -80, { ...PIC, rotation: 30, zoom: 1 });

  // Then the picture's travel, turned FORWARD again by the board's own maths, is the screen
  // travel it started as — the conversion is the board's exact inverse, so the caption follows
  // the pointer instead of sliding off sideways.
  const a = 30 * Math.PI / 180;
  const localX = d.dx * PIC.picW, localY = d.dy * PIC.picH;
  const screenX = localX * Math.cos(a) - localY * Math.sin(a);
  const screenY = localX * Math.sin(a) + localY * Math.cos(a);
  assert.ok(near(screenX, 0, 1e-9), `screen x ${screenX}`);
  assert.ok(near(screenY, -80, 1e-9), `screen y ${screenY}`);
});

test('deltaFrac at 2x zoom counts a screen travel at half its picture size', () => {
  // Given a picture zoomed to twice its size, so 80 screen pixels are 40 of the picture's.
  // When a pointer dragged 80px right is converted.
  const d = deltaFrac(80, 0, { ...PIC, rotation: 0, zoom: 2 });

  // Then it is 40 picture pixels: a quarter of the way along a 160px picture-wide travel.
  assert.ok(near(d.dx, 40 / 640, 1e-9), `dx ${d.dx}`);
  assert.ok(near(d.dy, 0, 1e-9), `dy ${d.dy}`);
});

test('deltaFrac answers zero for a picture with no size, rather than infinity', () => {
  // Given a picture whose size is not known yet, as before the video's metadata loads.
  // When a travel is converted.
  const d = deltaFrac(100, 100, { picW: 0, picH: 0 });

  // Then both fractions are zero, and never NaN or Infinity.
  assert.deepEqual(d, { dx: 0, dy: 0 });
});

test('deltaFrac treats a zoom that is not a positive number as 1', () => {
  // Given no zoom passed at all.
  // When a travel is converted.
  const d = deltaFrac(64, 36, { ...PIC, zoom: undefined });

  // Then the travel is taken at face value.
  assert.ok(near(d.dx, 0.1), `dx ${d.dx}`);
  assert.ok(near(d.dy, 0.1), `dy ${d.dy}`);
});

// ---------- parseSubs: SubRip ----------

const SRT = [
  '1',
  '00:00:00,500 --> 00:00:02,000',
  'Hello there.',
  '',
  '2',
  '00:00:03,000 --> 00:00:04,500',
  'Second line.',
  '',
].join('\n');

test('parseSubs reads a SubRip file', () => {
  // Given a two-cue SubRip file.
  // When it is parsed.
  const cues = parseSubs(SRT);

  // Then each cue is its timing and text, in order.
  assert.deepEqual(cues, [
    { start: 0.5, end: 2, text: 'Hello there.' },
    { start: 3, end: 4.5, text: 'Second line.' },
  ]);
});

test('parseSubs reads a file with CRLF line endings and a byte-order mark', () => {
  // Given the same file saved by a Windows editor.
  const text = '\uFEFF' + SRT.replace(/\n/g, '\r\n');

  // When it is parsed.
  const cues = parseSubs(text);

  // Then the cues are read as they would be from a clean file.
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Hello there.');
});

test('parseSubs joins a multi-line cue with newlines', () => {
  // Given a cue laid over two lines.
  const text = '1\n00:00:01,000 --> 00:00:02,000\nFirst line of the cue,\nsecond line.\n';

  // When it is parsed.
  const cues = parseSubs(text);

  // Then the cue's text carries both lines.
  assert.equal(cues[0].text, 'First line of the cue,\nsecond line.');
});

test('parseSubs keeps SubRip inline tags as written', () => {
  // Given a cue carrying SubRip's own emphasis markup.
  const text = '1\n00:00:01,000 --> 00:00:02,000\n<i>Quietly.</i>\n';

  // When it is parsed.
  const cues = parseSubs(text);

  // Then the tags are kept literally — the file's emphasis is not guessed at.
  assert.equal(cues[0].text, '<i>Quietly.</i>');
});

test('parseSubs drops a cue whose timing cannot be read, keeping the rest', () => {
  // Given a file with one broken cue between two good ones.
  const text = [
    '1', '00:00:01,000 --> 00:00:02,000', 'First.', '',
    '2', 'this is not a timing line', 'Broken.', '',
    '3', '00:00:05,000 --> 00:00:06,000', 'Last.', '',
  ].join('\n');

  // When it is parsed.
  const cues = parseSubs(text);

  // Then the two readable cues are there and the broken one is gone — never a throw.
  assert.deepEqual(cues.map((c) => c.text), ['First.', 'Last.']);
});

test('parseSubs drops a cue that ends before it begins', () => {
  // Given a cue whose stamps are reversed.
  const text = '1\n00:00:05,000 --> 00:00:01,000\nBackwards.\n';

  // When it is parsed.
  const cues = parseSubs(text);

  // Then there is no such cue.
  assert.deepEqual(cues, []);
});

test('parseSubs drops a timing line with no text under it', () => {
  // Given a cue with a timing line and nothing else.
  const text = '1\n00:00:01,000 --> 00:00:02,000\n\n';

  // When it is parsed.
  const cues = parseSubs(text);

  // Then there is no empty cue to show.
  assert.deepEqual(cues, []);
});

test('parseSubs answers nothing for junk', () => {
  // Given text that is no subtitle file.
  // When it is parsed.
  const cues = parseSubs('this is just some words\nand more words\n');

  // Then there are no cues, and nothing threw.
  assert.deepEqual(cues, []);
});

for (const [label, text] of [['an empty string', ''], ['whitespace', '  \n\n  '], ['null', null], ['undefined', undefined], ['a number', 42]]) {
  test(`parseSubs answers nothing for ${label}`, () => {
    // Given a value that is not text.
    // When it is parsed.
    const cues = parseSubs(text);

    // Then there are no cues.
    assert.deepEqual(cues, []);
  });
}

test('parseSubs orders cues by their start time', () => {
  // Given a file whose cues are out of order.
  const text = [
    '1', '00:00:05,000 --> 00:00:06,000', 'Later.', '',
    '2', '00:00:01,000 --> 00:00:02,000', 'Earlier.', '',
  ].join('\n');

  // When it is parsed.
  const cues = parseSubs(text);

  // Then they are in start order, so a time lookup can walk them once.
  assert.deepEqual(cues.map((c) => c.text), ['Earlier.', 'Later.']);
});

// ---------- parseSubs: WebVTT ----------

test('parseSubs reads a WebVTT file with short stamps, settings and markup', () => {
  // Given a WebVTT file: the signature, a header line, MM:SS.mmm stamps, cue settings after
  // the end, a voice tag, an italic tag, and an ampersand entity.
  const text = [
    'WEBVTT - made by hand',
    'Kind: captions',
    '',
    'fred',
    '00:00.500 --> 00:02.000 align:start position:10%',
    '<v Fred>Hello <i>there</i>.</v>',
    '',
    '00:03.000 --> 00:04.500',
    'Second &amp; last.',
    '',
  ].join('\n');

  // When it is parsed.
  const cues = parseSubs(text);

  // Then the cues are read, the tags are stripped, the entity is decoded, and the settings
  // are dropped: the box is the user's, never the file's.
  assert.deepEqual(cues, [
    { start: 0.5, end: 2, text: 'Hello there.' },
    { start: 3, end: 4.5, text: 'Second & last.' },
  ]);
});

test('parseSubs skips a NOTE block in a WebVTT file', () => {
  // Given a WebVTT file with a NOTE block holding a timing-looking line.
  const text = [
    'WEBVTT', '',
    'NOTE',
    '00:00:01.000 --> 00:00:02.000',
    'This is a comment, not a cue.',
    '',
    '00:00:03.000 --> 00:00:04.000',
    'Real cue.',
    '',
  ].join('\n');

  // When it is parsed.
  const cues = parseSubs(text);

  // Then only the real cue is there.
  assert.deepEqual(cues.map((c) => c.text), ['Real cue.']);
});

test('parseSubs reads a WebVTT file with no header line and no identifiers', () => {
  // Given the smallest WebVTT file.
  const text = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHi.\n';

  // When it is parsed.
  const cues = parseSubs(text);

  // Then its one cue is read.
  assert.deepEqual(cues, [{ start: 0, end: 1, text: 'Hi.' }]);
});

test('parseSubs reads a WebVTT file that uses full HH:MM:SS.mmm stamps', () => {
  // Given a WebVTT cue with hour components and a period before the milliseconds.
  const text = 'WEBVTT\n\n00:01:30.250 --> 00:01:31.000\nNinety seconds in.\n';

  // When it is parsed.
  const cues = parseSubs(text);

  // Then the stamps are read to the millisecond.
  assert.deepEqual(cues, [{ start: 90.25, end: 91, text: 'Ninety seconds in.' }]);
});

test('parseSubs reads a file with no WEBVTT signature as SubRip', () => {
  // Given a SubRip file — no signature — with a period before the milliseconds, which
  // WebVTT writes and SubRip tools also accept.
  const text = '1\n00:00:01.000 --> 00:00:02.000\nDot separated.\n';

  // When it is parsed.
  const cues = parseSubs(text);

  // Then it is read by the SubRip rules, index line and all.
  assert.deepEqual(cues, [{ start: 1, end: 2, text: 'Dot separated.' }]);
});

// ---------- activeCue ----------

const CUES = [
  { start: 0.5, end: 2, text: 'A' },
  { start: 2, end: 3, text: 'B' },
];

test('activeCue finds the cue whose window holds the time', () => {
  // Given two abutting cues and a time inside the first.
  // When the active cue is looked up.
  const cue = activeCue(CUES, 1.0);

  // Then it is the first.
  assert.equal(cue?.text, 'A');
});

test('activeCue shows a cue from its start, inclusive', () => {
  // Given the first cue starting at 0.5.
  // When the time is exactly its start.
  const cue = activeCue(CUES, 0.5);

  // Then it is showing.
  assert.equal(cue?.text, 'A');
});

test('activeCue hides a cue at its end, so abutting cues never both show', () => {
  // Given two cues that abut at 2.0.
  // When the time is exactly 2.0.
  const cue = activeCue(CUES, 2.0);

  // Then it is the second cue alone, never the first.
  assert.equal(cue?.text, 'B');
});

test('activeCue answers null between cues and before the first', () => {
  // Given the cues, and times outside every window.
  // When the active cue is looked up.
  // Then there is none.
  assert.equal(activeCue(CUES, 0.1), null);
  assert.equal(activeCue(CUES, 3.5), null);
  assert.equal(activeCue([], 1), null);
});

// ---------- the rolling window ----------

// The rolling format's shape, as Google writes it: a long cue holding the window, a 10 ms cue
// repeating the line that carries over, then the next long cue sharing that line. Then a
// fresh sentence after a seam with no repeat cue at all.
const ROLLING = [
  '1',
  '00:00:00,000 --> 00:00:02,000',
  'first line here',
  'second line here',
  '',
  '2',
  '00:00:02,000 --> 00:00:02,010',
  'second line here',
  '',
  '3',
  '00:00:02,010 --> 00:00:04,000',
  'second line here',
  'third line here',
  '',
  '4',
  '00:00:04,010 --> 00:00:06,000',
  'a brand new sentence',
  '',
].join('\n');
const rollCues = () => parseSubs(ROLLING);

test('rollingOf answers null for an ordinary file, where no cue repeats the one before', () => {
  // Given two cues that share no line.
  // When the file is asked whether it rolls.
  const rolling = rollingOf(CUES);

  // Then it is not a rolling file.
  assert.equal(rolling, null);
});

test('rollingOf answers the distinct lines in first-appearance order, each under one id', () => {
  // Given a rolling file whose second and third cues carry a line over.
  // When its lines are read.
  const lines = rollingOf(rollCues());

  // Then each line appears once, in the order it first arrives.
  assert.deepEqual(lines.map((l) => l.text), ['first line here', 'second line here', 'third line here', 'a brand new sentence']);
  assert.deepEqual(lines.map((l) => l.id), [0, 1, 2, 3]);
});

test('rollingAt shows a cue\'s own two lines, the older on top', () => {
  // Given the third cue's window, read inside that cue.
  const lines = rollingOf(rollCues());

  // When the window is read inside the cue.
  const w = rollingAt(lines, rollCues(), 3);

  // Then it is that cue's two lines in order.
  assert.deepEqual(w.lines.map((l) => l.text), ['second line here', 'third line here']);
});

test('rollingAt holds the previous window across a 10 ms repeat cue', () => {
  // Given the repeat cue between the first and third cues.
  const lines = rollingOf(rollCues());

  // When the window is read inside the repeat cue.
  const w = rollingAt(lines, rollCues(), 2.005);

  // Then the carried line is shown once, with the line above it — the first cue's window, not a one-line flash.
  assert.deepEqual(w.lines.map((l) => l.text), ['first line here', 'second line here']);
});

test('rollingAt pads a cue with one line of its own using the line before it', () => {
  // Given the fourth cue, a fresh sentence with no carried line.
  const lines = rollingOf(rollCues());

  // When the window is read inside it.
  const w = rollingAt(lines, rollCues(), 5);

  // Then the window is two lines: what was on screen above, the new line below.
  assert.deepEqual(w.lines.map((l) => l.text), ['third line here', 'a brand new sentence']);
});

test('rollingAt holds the window across a seam where no repeat cue was written', () => {
  // Given the 10 ms gap between cue 3's end and the next cue's start, with nothing in it.
  const lines = rollingOf(rollCues());

  // When the window is read at the seam's far edge.
  const w = rollingAt(lines, rollCues(), 4.005);

  // Then the caption is still showing, never blank: it is the window that was on screen.
  assert.deepEqual(w.lines.map((l) => l.text), ['second line here', 'third line here']);
});

test('rollingAt answers null in a real pause', () => {
  // Given the file, and a time well past its last cue.
  const lines = rollingOf(rollCues());

  // When the window is read in the gap that follows.
  const w = rollingAt(lines, rollCues(), 7);

  // Then nothing is on screen.
  assert.equal(w, null);
});

test('rollingAt answers a one-line window only for a file\'s first line', () => {
  // Given a file whose first cue holds one line, as the sample's does.
  const cues = parseSubs('1\n00:00:00,000 --> 00:00:02,000\nonly one line yet\n\n2\n00:00:02,000 --> 00:00:04,000\nonly one line yet\nand another\n');
  const lines = rollingOf(cues);

  // When the window is read inside the first cue.
  const w = rollingAt(lines, cues, 1);

  // Then it is that one line alone — there is nothing before it to pad with.
  assert.deepEqual(w.lines.map((l) => l.text), ['only one line yet']);
});

test('rollingAt holds the previous window across a seam no longer than ROLL_SEAM', () => {
  // Given two cues with a gap of exactly the seam, and no cue in it.
  const cues = [
    { start: 1, end: 2, text: 'a\nb' },
    { start: 2 + ROLL_SEAM, end: 4, text: 'b\nc' },
  ];
  const lines = rollingOf(cues);

  // When the window is read just inside the gap's end.
  const w = rollingAt(lines, cues, 2 + ROLL_SEAM - 1e-6);

  // Then the window is still the earlier cue's.
  assert.deepEqual(w.lines.map((l) => l.text), ['a', 'b']);
});

test('rollingAt answers null across a gap longer than ROLL_SEAM', () => {
  // Given two cues with a real pause between them.
  const cues = [
    { start: 1, end: 2, text: 'a\nb' },
    { start: 5, end: 6, text: 'b\nc' },
  ];
  const lines = rollingOf(cues);

  // When the window is read in the pause.
  const w = rollingAt(lines, cues, 3);

  // Then nothing is on screen.
  assert.equal(w, null);
});
