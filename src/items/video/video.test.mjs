// Unit tests for the video item's pure contract: type, extensions, MIME rule, default size, the
// start/end mark normalisation and serialisation, and the mark-key handler
// with a fake board ctx. `mount` needs a DOM (a <video> element); the visual driver covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as video from './index.js';
import { boxHeight } from './subs.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the video type is named "video"', () => {
  // Given the video contract.
  // When reading its name.
  const name = video.type;

  // Then it is "video".
  assert.equal(name, 'video');
});

const EXTENSIONS = ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'];

for (const ext of EXTENSIONS) {
  test(`the video type lists the .${ext} extension`, () => {
    // Given the video contract's extension table.
    const exts = video.extensions;

    // When checking for .${ext}.
    const listed = exts.includes(ext);

    // Then it is there.
    assert.equal(listed, true);
  });
}

test('the video type declares .srt and .vtt as its sidecars, not its extensions', () => {
  // Given the video contract.
  // When reading its sidecar table.
  // Then it is exactly the two subtitle formats the server reads, and neither is an extension.
  assert.deepEqual(video.sidecars, ['srt', 'vtt']);
  assert.equal(video.extensions.includes('srt'), false);
});

test('mime claims a file the browser reports as video/mp4', () => {
  // Given a file reported as video/mp4.
  const file = F('clip', 'video/mp4');

  // When asking the video contract's mime rule.
  const claimed = video.mime(file);

  // Then it is claimed.
  assert.equal(claimed, true);
});

test('mime claims a file the browser reports as video/x-matroska', () => {
  // Given a file reported as video/x-matroska — any video/* type qualifies, not a whitelist.
  const file = F('clip', 'video/x-matroska');

  // When asking the video contract's mime rule.
  const claimed = video.mime(file);

  // Then it is claimed.
  assert.equal(claimed, true);
});

test('mime does not claim a PDF', () => {
  // Given a file reported as application/pdf.
  const file = F('doc', 'application/pdf');

  // When asking the video contract's mime rule.
  const claimed = video.mime(file);

  // Then it is not claimed.
  assert.equal(claimed, false);
});

test('mime tolerates a file with no MIME type', () => {
  // Given a file object with no `type` at all.
  const file = {};

  // When asking the video contract's mime rule.
  const claimed = video.mime(file);

  // Then it claims nothing rather than throwing.
  assert.equal(claimed, false);
});

// ---------- size / defaults ----------

test('a video whose dimensions are unknown gets the 16:9 default', () => {
  // Given a file whose pixel dimensions could not be read.
  // When asking for the initial size.
  const size = video.initialSize(0, 0);

  // Then it is 640×360 — the fallback, never an error.
  assert.deepEqual(size, { w: 640, h: 360 });
});

// ---------- import size: the file's own aspect, the longer side at most 1280 ----------

test('a landscape 1080p file imports at 1280×720', () => {
  // Given a 1920×1080 file.
  // When it is sized for import.
  const size = video.initialSize(1920, 1080);

  // Then the longer side is capped at 1280 and the aspect is kept.
  assert.deepEqual(size, { w: 1280, h: 720 });
});

test('a portrait 1080p file imports at 720×1280', () => {
  // Given a 1080×1920 file.
  // When it is sized for import.
  const size = video.initialSize(1080, 1920);

  // Then it is taller than wide, the longer side capped at 1280 — no bars.
  assert.deepEqual(size, { w: 720, h: 1280 });
});

test('a 4K file imports at 1280×720', () => {
  // Given a 3840×2160 file.
  // When it is sized for import.
  const size = video.initialSize(3840, 2160);

  // Then it is scaled down to the cap.
  assert.deepEqual(size, { w: 1280, h: 720 });
});

test('a small file is never upscaled', () => {
  // Given a 640×480 file, under the cap on both sides.
  // When it is sized for import.
  const size = video.initialSize(640, 480);

  // Then it imports at its own pixels.
  assert.deepEqual(size, { w: 640, h: 480 });
});

test('a file at exactly the cap imports unchanged', () => {
  // Given a 1000×1000 file.
  // When it is sized for import.
  const size = video.initialSize(1000, 1000);

  // Then it is 1000×1000.
  assert.deepEqual(size, { w: 1000, h: 1000 });
});

test('a file with one unreadable dimension gets the default', () => {
  // Given a NaN width and a real height.
  // When it is sized for import.
  const size = video.initialSize(NaN, 5);

  // Then the default: one bad dimension makes the aspect unknowable.
  assert.deepEqual(size, { w: 640, h: 360 });
});

// ---------- normalize / serialize: the ranges are the only home of the marks ----------

test('normalize reads a video with no ranges field as having no ranges', () => {
  // Given a video item with no ranges field.
  const raw = {};

  // When normalising.
  const out = video.normalize(raw);

  // Then it has an empty ranges array, with no frame rate stored and the volume at full.
  assert.deepEqual(out, { ranges: [], volume: 1, fps: null });
});

test('normalize does NOT read the old start and end fields — a clean break, no migration', () => {
  // Given a video item saved before ranges existed, marked 2..4.5 the old way.
  const raw = { start: 2, end: 4.5 };

  // When normalising.
  const out = video.normalize(raw);

  // Then it loads with NO ranges and neither old key: the marks are dropped on load.
  assert.deepEqual(out, { ranges: [], volume: 1, fps: null });
});

test('normalize keeps the ranges through the shared range normaliser, in stored order', () => {
  // Given a video item with two ranges, out of time order, one open.
  const raw = { ranges: [{ start: 6 }, { start: 1, end: 2 }] };

  // When normalising.
  const out = video.normalize(raw);

  // Then both are kept, in the record's order, the open one open.
  assert.deepEqual(out.ranges, [{ start: 6, end: null }, { start: 1, end: 2 }]);
});

test('normalize drops junk ranges and keeps the readable ones', () => {
  // Given a video item whose ranges hold junk among a readable one.
  const raw = { ranges: [{ start: -1 }, 'nope', { start: 3, end: 9 }] };

  // When normalising.
  const out = video.normalize(raw);

  // Then only the readable range survives, and nothing threw.
  assert.deepEqual(out.ranges, [{ start: 3, end: 9 }]);
});

test('serialize writes the ranges when there is at least one', () => {
  // Given a video item with one closed range.
  const item = { ranges: [{ start: 1.5, end: 4.25 }] };

  // When serialising.
  const out = video.serialize(item);

  // Then the ranges are written, and no fps key when there is none.
  assert.deepEqual(out, { ranges: [{ start: 1.5, end: 4.25 }] });
});

test('serialize writes no ranges key for a video with none, so the board round-trips byte-identically', () => {
  // Given a video item with no ranges.
  const item = { ranges: [] };

  // When serialising.
  const out = video.serialize(item);

  // Then nothing is written for them.
  assert.deepEqual(out, {});
});

test('serialize never writes the old start and end keys', () => {
  // Given a video item that somehow still carries the old keys beside its ranges.
  const item = { start: 2, end: 4, ranges: [{ start: 1, end: 2 }] };

  // When serialising.
  const out = video.serialize(item);

  // Then neither old key is written: the first save after load drops them.
  assert.deepEqual(out, { ranges: [{ start: 1, end: 2 }] });
  assert.equal('start' in out, false);
  assert.equal('end' in out, false);
});

// ---------- volume: a saved level and a mute flag, written only when non-default ----------

test('normalize keeps a stored volume', () => {
  // Given a video item saved at 35% volume
  // When it is normalised
  // Then the volume is 0.35
  assert.equal(video.normalize({ volume: 0.35 }).volume, 0.35);
});

test('normalize clamps a volume above 1 down to 1', () => {
  // Given a video item saved at 1.5 — a hand-edited board that meant "loud"
  // When it is normalised
  // Then the volume is 1, the nearer end
  assert.equal(video.normalize({ volume: 1.5 }).volume, 1);
});

test('normalize reads a non-numeric volume as full', () => {
  // Given a video item saved with the volume "loud"
  // When it is normalised
  // Then the volume is 1
  assert.equal(video.normalize({ volume: 'loud' }).volume, 1);
});

test('normalize keeps a stored volume of zero — a silent clip is not an absent one', () => {
  // Given a video item saved at volume 0
  // When it is normalised
  // Then the volume is 0
  assert.equal(video.normalize({ volume: 0 }).volume, 0);
});

test('normalize keeps mute on only for a literal true', () => {
  // Given a video item saved with muted "true", a string
  // When it is normalised
  // Then no muted flag is written
  assert.equal('muted' in video.normalize({ muted: 'true' }), false);
});

test('serialize writes no volume or muted key at the defaults, so an old board round-trips byte-identically', () => {
  // Given a video item at full volume with mute off
  // When it is serialised
  // Then neither key appears, and no ranges key either: a video with none writes nothing
  assert.deepEqual(video.serialize(video.normalize({})), {});
});

test('serialize writes the volume when it is not full', () => {
  // Given a video item at 35%
  // When it is serialised
  // Then the volume key is written
  assert.equal(video.serialize({ ranges: [], volume: 0.35 }).volume, 0.35);
});

test('serialize writes a volume of zero', () => {
  // Given a video item at volume 0
  // When it is serialised
  // Then the volume key is written as 0
  assert.equal(video.serialize({ ranges: [], volume: 0 }).volume, 0);
});

test('serialize writes mute only when on', () => {
  // Given a video item that is muted
  // When it is serialised
  // Then the muted key is written as true
  assert.equal(video.serialize({ ranges: [], muted: true }).muted, true);
});

// ---------- subtitles: the caption toggle and the caption box ----------

test('normalize reads a video with no subtitle fields as captions off, with no keys written', () => {
  // Given a video saved before subtitles existed.
  const raw = { ranges: [] };

  // When it is normalised and serialised back.
  const out = video.serialize(video.normalize(raw));

  // Then no subtitle key appears, and no ranges key: an old board round-trips byte-identically.
  assert.deepEqual(out, {});
});

test('normalize keeps captions on only for a literal true', () => {
  // Given a video saved with subs: true.
  const raw = { subs: true };

  // When it is normalised.
  const out = video.normalize(raw);

  // Then captions are on, and they serialise back as true.
  assert.equal(out.subs, true);
  assert.equal(video.serialize(out).subs, true);
});

for (const [label, value] of [['false', false], ['the string "yes"', 'yes'], ['the number 1', 1], ['null', null]]) {
  test(`normalize reads subs saved as ${label} as captions off, writing no key`, () => {
    // Given a video saved with a subs value that is not the literal true.
    const raw = { subs: value };

    // When it is normalised and serialised back.
    const out = video.serialize(video.normalize(raw));

    // Then there is no subs key: anything but true is off.
    assert.equal('subs' in out, false);
  });
}

test('a non-default caption box round-trips unchanged', () => {
  // Given a video whose captions were moved and resized.
  const raw = { subBox: { x: 0.3, y: 0.5, w: 0.4 } };

  // When it is normalised and serialised back.
  const out = video.serialize(video.normalize(raw));

  // Then the box is written as it was saved.
  assert.deepEqual(out.subBox, { x: 0.3, y: 0.5, w: 0.4 });
});

test('the default caption box is not written', () => {
  // Given a video whose box sits exactly at the default position.
  const item = { subBox: { x: 0.5, y: 0.9, w: 0.8 } };

  // When it is serialised.
  const out = video.serialize(item);

  // Then there is no subBox key: absent means the default.
  assert.equal('subBox' in out, false);
});

test('a box with a member that is not a number loads as no box at all', () => {
  // Given a video saved with a box whose y is NaN.
  const raw = { subBox: { x: 0.3, y: NaN, w: 0.4 } };

  // When it is normalised.
  const out = video.normalize(raw);

  // Then there is no box — the default position is used, never a half-read one.
  assert.equal('subBox' in out, false);
});

test('a box with a missing member loads as no box at all', () => {
  // Given a video saved with a box that has no width.
  const raw = { subBox: { x: 0.3, y: 0.5 } };

  // When it is normalised.
  const out = video.normalize(raw);

  // Then there is no box.
  assert.equal('subBox' in out, false);
});

test('a box member out of range is clamped, not refused', () => {
  // Given a box saved by hand with its centre past the right edge, its bottom above the top,
  // and a width wider than the picture.
  const raw = { subBox: { x: 1.4, y: -0.2, w: 1.5 } };

  // When it is normalised.
  const out = video.normalize(raw);

  // Then every member is pulled into range: x and y into 0..1, the width to at most 1. The
  // bottom is lifted to the box's own height rather than left on the top edge, so a box saved
  // above the picture does not load with its caption clipped away.
  assert.equal(out.subBox.x, 1);
  assert.equal(out.subBox.w, 1);
  assert.ok(Math.abs(out.subBox.y - boxHeight(out.subBox)) < 1e-12, `y ${out.subBox.y}`);
});

test('a box narrower than the minimum is widened to it', () => {
  // Given a box saved with a width below the narrowest a drag allows.
  const raw = { subBox: { x: 0.5, y: 0.9, w: 0.01 } };

  // When it is normalised.
  const out = video.normalize(raw);

  // Then the width is the minimum, not the unusable saved value.
  assert.equal(out.subBox.w, 0.1);
});

// ---------- the mark-key handler (pure: a fake event, a recording view, a recording report) ----------

// A KeyboardEvent-shaped object: what the handler reads, plus a count of preventDefault calls.
const MARK = (key, shift = false) => ({ key, shiftKey: shift, prevented: 0, preventDefault() { this.prevented++; } });

// The view's range functions as the handler sees them. `ranges` is the model the fake
// mutates, so a test can set up open and closed ranges; each call is recorded.
const fakeView = (playhead, ranges = []) => {
  const calls = [];
  const model = { ranges };
  const view = {
    openRange() { calls.push(['openRange']); model.ranges = [...model.ranges, { start: playhead, end: null }]; return playhead; },
    closeNewest() {
      calls.push(['closeNewest']);
      const i = model.ranges.findLastIndex((r) => r.end == null);
      if (i < 0 || !(playhead > model.ranges[i].start)) return null;
      model.ranges[i] = { start: model.ranges[i].start, end: playhead };
      return playhead;
    },
    clearRanges() { calls.push(['clearRanges']); const had = model.ranges.length > 0; model.ranges = []; return had; },
    removeAt() { calls.push(['removeAt']); if (!model.ranges.length) return -1; model.ranges = model.ranges.slice(1); return 0; },
    step(dir) { calls.push(['step', dir]); },
  };
  const report = { changed: () => calls.push(['changed']), toast: (m) => calls.push(['toast', m]) };
  return { view, report, calls, model };
};

test('Home opens a new range at the playhead, reports the change, and toasts the time', () => {
  // Given a video view whose playhead is at 12.345s
  const { view, report, calls, model } = fakeView(12.345);
  const e = MARK('Home');
  // When the handler is given a Home keypress
  const took = video.handleMarkKey(e, view, report);
  // Then it took the key, prevented its default, opened a range there, changed, and said so
  assert.equal(took, true);
  assert.equal(e.prevented, 1);
  assert.deepEqual(calls, [['openRange'], ['changed'], ['toast', 'range opened: 12.35s']]);
  assert.deepEqual(model.ranges, [{ start: 12.345, end: null }]);
});

test('Home beside an existing range adds one and changes nothing else', () => {
  // Given a video view with one closed range 1..2, the playhead at 5
  const { view, report, model } = fakeView(5, [{ start: 1, end: 2 }]);
  // When Home is pressed
  video.handleMarkKey(MARK('Home'), view, report);
  // Then the old range is untouched and the new one is open at 5
  assert.deepEqual(model.ranges, [{ start: 1, end: 2 }, { start: 5, end: null }]);
});

test('End closes the newest open range at the playhead and toasts the time', () => {
  // Given a video view with an open range at 8, the playhead at 30s
  const { view, report, calls, model } = fakeView(30, [{ start: 8, end: null }]);
  // When the handler is given an End keypress
  const took = video.handleMarkKey(MARK('End'), view, report);
  // Then it took the key, closed that range at 30, changed, and said so
  assert.equal(took, true);
  assert.deepEqual(calls, [['closeNewest'], ['changed'], ['toast', 'end mark: 30.00s']]);
  assert.deepEqual(model.ranges, [{ start: 8, end: 30 }]);
});

test('End with no open range is taken but changes nothing and says nothing', () => {
  // Given a video view whose every range is closed
  const { view, report, calls, model } = fakeView(30, [{ start: 1, end: 2 }]);
  // When the handler is given an End keypress
  const took = video.handleMarkKey(MARK('End'), view, report);
  // Then it took the key — the key is the item's — but recorded no change and toasted nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['closeNewest']]);
  assert.deepEqual(model.ranges, [{ start: 1, end: 2 }]);
});

test('Shift+Home clears every range, reports the change, and says nothing', () => {
  // Given a video view with two ranges
  const { view, report, calls, model } = fakeView(30, [{ start: 1, end: 2 }, { start: 8, end: null }]);
  // When the handler is given Shift+Home
  const took = video.handleMarkKey(MARK('Home', true), view, report);
  // Then it took the key, cleared all, changed, and toasted nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['clearRanges'], ['changed']]);
  assert.deepEqual(model.ranges, []);
});

test('Shift+Home with no ranges is taken but reports no change', () => {
  // Given a video view with no ranges
  const { view, report, calls } = fakeView(30, []);
  // When the handler is given Shift+Home
  const took = video.handleMarkKey(MARK('Home', true), view, report);
  // Then it took the key and changed nothing — no history entry for an empty gesture
  assert.equal(took, true);
  assert.deepEqual(calls, [['clearRanges']]);
});

test('Shift+End removes the range at the playhead and reports the change', () => {
  // Given a video view with a range at the playhead
  const { view, report, calls } = fakeView(1.5, [{ start: 1, end: 2 }]);
  // When the handler is given Shift+End
  const took = video.handleMarkKey(MARK('End', true), view, report);
  // Then it took the key, removed the range there, changed, and toasted nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['removeAt'], ['changed']]);
});

test('Shift+End with no range at the playhead is taken but reports no change', () => {
  // Given a video view with no ranges
  const { view, report, calls } = fakeView(30, []);
  // When the handler is given Shift+End
  const took = video.handleMarkKey(MARK('End', true), view, report);
  // Then it took the key and changed nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['removeAt']]);
});

test('a key that is not a mark key is left alone', () => {
  // Given a video view
  const { view, report, calls } = fakeView(5);
  const e = MARK('a');
  // When the handler is given an unrelated key
  const took = video.handleMarkKey(e, view, report);
  // Then it did not take it, prevented nothing, and touched nothing
  assert.equal(took, false);
  assert.equal(e.prevented, 0);
  assert.deepEqual(calls, []);
});

test(', steps one frame back and reports nothing', () => {
  // Given a video view
  const { view, report, calls } = fakeView(5);
  const e = MARK(',');
  // When the handler is given a comma keypress
  const took = video.handleMarkKey(e, view, report);
  // Then it took the key, stepped back, and neither changed nor announced anything
  assert.equal(took, true);
  assert.equal(e.prevented, 1);
  assert.deepEqual(calls, [['step', -1]]);
});

test('. steps one frame forward and reports nothing', () => {
  // Given a video view
  const { view, report, calls } = fakeView(5);
  // When the handler is given a period keypress
  const took = video.handleMarkKey(MARK('.'), view, report);
  // Then it took the key and stepped forward
  assert.equal(took, true);
  assert.deepEqual(calls, [['step', 1]]);
});

// ---------- the frame step: one frame is 1/fps, a thirtieth when the rate is unknown ----------

test('frameStep is one over the rate when the rate is known', () => {
  // Given a 25 fps video
  // When one frame is measured
  // Then it is a 25th of a second
  assert.equal(video.frameStep(25), 0.04);
});

test('frameStep is a thirtieth when the rate is unknown', () => {
  // Given a video with no stored rate
  // When one frame is measured
  // Then it is a 30th of a second
  assert.equal(video.frameStep(null), 1 / 30);
});

test('frameStep is a thirtieth for a rate that is not a positive number', () => {
  // Given a stored rate of zero
  // When one frame is measured
  // Then it is a 30th of a second: junk is no rate
  assert.equal(video.frameStep(0), 1 / 30);
});

// ---------- the stored frame rate ----------

test('normalize keeps a stored frame rate', () => {
  // Given a video saved with fps 29.97
  // When it is normalised
  // Then the rate is kept
  assert.equal(video.normalize({ fps: 29.97 }).fps, 29.97);
});

test('normalize reads junk as no frame rate', () => {
  // Given a video saved with fps "abc"
  // When it is normalised
  // Then there is no rate
  assert.equal(video.normalize({ fps: 'abc' }).fps, null);
});

test('normalize reads a missing frame rate as null', () => {
  // Given a video saved before rates were stored
  // When it is normalised
  // Then there is no rate
  assert.equal(video.normalize({}).fps, null);
});

test('serialize writes the frame rate when it is known', () => {
  // Given a video with a 30 fps rate
  // When it is serialised
  // Then the rate is written
  assert.equal(video.serialize({ ranges: [], fps: 30 }).fps, 30);
});

test('serialize writes no fps key for an unknown rate, so an older board round-trips byte-identically', () => {
  // Given a video saved before frame rates were stored
  // When it is serialised
  // Then there is no fps key at all — never a "fps": null line
  assert.equal('fps' in video.serialize({ ranges: [] }), false);
});

// ---------- the thumbnail sheet's contract ----------

const SHEET = { strip: 'pins/c.mp4-strip.jpg', stripCols: 10, stripRows: 2, stripSecs: 0.5, stripCount: 12, stripW: 160, stripH: 90 };

test('normalize keeps a complete thumbnail sheet', () => {
  // Given a video item with all six sheet fields, sane
  // When normalising
  const out = video.normalize({ start: 1, ...SHEET });
  // Then every field is kept, exactly
  assert.equal(out.strip, SHEET.strip);
  assert.equal(out.stripCols, 10);
  assert.equal(out.stripRows, 2);
  assert.equal(out.stripSecs, 0.5);
  assert.equal(out.stripCount, 12);
  assert.equal(out.stripH, 90);
});

test('normalize drops the whole sheet when its path is empty', () => {
  // Given a sheet whose path is the empty string
  // When normalising
  const out = video.normalize({ ...SHEET, strip: '' });
  // Then no sheet field survives: a half-described sheet is no sheet
  assert.equal('strip' in out, false);
  assert.equal('stripCols' in out, false);
  assert.equal('stripH' in out, false);
});

test('normalize drops the whole sheet when a count is zero', () => {
  // Given a sheet whose column count is zero
  // When normalising
  const out = video.normalize({ ...SHEET, stripCols: 0 });
  // Then no sheet field survives
  assert.equal('strip' in out, false);
});

test('normalize drops the whole sheet when an interval is NaN', () => {
  // Given a sheet whose interval is not a number
  // When normalising
  const out = video.normalize({ ...SHEET, stripSecs: NaN });
  // Then no sheet field survives
  assert.equal('strip' in out, false);
});

test('serialize writes the six sheet fields, in order, only when there is a sheet', () => {
  // Given a video item with a sheet
  // When serialising
  const out = video.serialize({ type: 'video', src: 'pins/c.mp4', ranges: [], ...SHEET });
  // Then the six follow the marks, in the order the item stores them
  assert.deepEqual(Object.keys(out).filter((k) => k.startsWith('strip')), ['strip', 'stripCols', 'stripRows', 'stripSecs', 'stripCount', 'stripW', 'stripH']);
});

test('serialize writes no sheet field for a video without one', () => {
  // Given a video item with no sheet
  // When serialising
  const out = video.serialize({ type: 'video', src: 'pins/c.mp4', ranges: [] });
  // Then no strip key appears — a board saved before sheets existed round-trips byte-identically
  assert.deepEqual(Object.keys(out).filter((k) => k.startsWith('strip')), []);
});

// ---------- the hover card's maths ----------

test('thumbIndex picks the bucket a position falls in', () => {
  // Given 120 thumbs five seconds apart
  // When asking which one shows 300 seconds
  // Then it is the sixtieth
  assert.equal(video.thumbIndex(300, 5, 120), 60);
});

test('thumbIndex clamps a position past the last thumb', () => {
  // Given 120 thumbs five seconds apart
  // When asking about a position beyond them all
  // Then it is the last one, never off the sheet
  assert.equal(video.thumbIndex(999, 5, 120), 119);
});

test('thumbIndex answers the first thumb for the start', () => {
  // Given 120 thumbs five seconds apart
  // When asking about zero
  // Then it is the first
  assert.equal(video.thumbIndex(0, 5, 120), 0);
});

test('cardLeft keeps the card inside the item at its left edge', () => {
  // Given the cursor at the item's left edge
  // When the card is placed
  // Then its left is the item's left, not half outside it
  assert.equal(video.cardLeft(0, 0, 640, 160), 0);
});

test('cardLeft keeps the card inside the item at its right edge', () => {
  // Given the cursor at the item's right edge
  // When the card is placed
  // Then its right edge is the item's right edge
  assert.equal(video.cardLeft(640, 0, 640, 160), 480);
});

test('cardLeft centres the card on a cursor in the middle', () => {
  // Given the cursor at the item's centre
  // When the card is placed
  // Then the card is centred on it
  assert.equal(video.cardLeft(320, 0, 640, 160), 240);
});
