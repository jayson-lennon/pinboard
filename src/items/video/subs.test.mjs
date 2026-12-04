// Unit tests for the video item's pure subtitle helpers: the caption box's default, clamps and
// drags; the picture's rectangle inside a stretched box; the font; and the cue parser for
// SubRip and WebVTT. No DOM — these import in Node beside the type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SUB_BOX, MIN_SUB_WIDTH, SUB_FONT_PER_WIDTH,
  subBoxOf, isDefaultSubBox, moveBox, scaleBox, pictureFit, subFontPx,
  parseSubs, activeCue,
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

  // Then every member is pulled into range.
  assert.deepEqual(box, { x: 1, y: 0, w: 1 });
});

test('subBoxOf widens a box narrower than the minimum', () => {
  // Given a box saved too narrow to be dragged.
  const raw = { x: 0.5, y: 0.9, w: 0.01 };

  // When it is read.
  const box = subBoxOf(raw);

  // Then its width is the minimum.
  assert.equal(box.w, MIN_SUB_WIDTH);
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
  assert.deepEqual(box, { x: 0.6, y: 1, w: 0.8 });
});

test('moveBox keeps a box dragged past the LEFT edge inside the picture', () => {
  // Given the default box.
  // When it is dragged far past the left edge and above the top.
  const box = moveBox(DEFAULT_SUB_BOX, -2, -1);

  // Then the anchor is clamped to half the box's width, and the bottom on the top edge.
  assert.deepEqual(box, { x: 0.4, y: 0, w: 0.8 });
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
