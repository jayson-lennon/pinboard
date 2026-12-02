// Unit tests for the video item's pure contract: type, extensions, MIME rule, default size, the
// start/end mark normalisation and serialisation, and the mark-key handler
// with a fake board ctx. `mount` needs a DOM (a <video> element); the visual driver covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as video from './index.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the video type is named "video"', () => {
  // Given the video contract.
  // When reading its name.
  const name = video.type;

  // Then it is "video".
  assert.equal(name, 'video');
});

const EXTENSIONS = ['mp4', 'webm', 'mov', 'm4v', 'ogv'];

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

test('a new video is sized 640×360', () => {
  // Given the video contract.
  // When asking for the initial size of a video item.
  const size = video.initialSize();

  // Then it is 16:9 at 640×360 (import/ never sizes a video from the file).
  assert.deepEqual(size, { w: 640, h: 360 });
});

// ---------- normalize ----------

test('normalize starts a video with no start mark at 0', () => {
  // Given a video item with no start field.
  const raw = {};

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then start is 0.
  assert.equal(out.start, 0);
});

test('normalize clamps a negative start mark to 0', () => {
  // Given a video item whose start is -3.
  const raw = { start: -3 };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then start is 0.
  assert.equal(out.start, 0);
});

test('normalize leaves end null when the video has no end mark', () => {
  // Given a video item with a start but no end field.
  const raw = { start: 1 };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then end is null, meaning "play to the end of the file".
  assert.equal(out.end, null);
});

test('normalize treats an empty-string end mark as no end mark', () => {
  // Given a video item whose end is the empty string (what an emptied input yields).
  const raw = { start: 1, end: '' };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then end is null.
  assert.equal(out.end, null);
});

test('normalize drops an end mark that is before the start mark', () => {
  // Given a video item marked from 2s to 0.5s.
  const raw = { start: 2, end: 0.5 };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then end is null — an end before the start is not a range.
  assert.equal(out.end, null);
});

test('normalize keeps an end mark that is after the start mark', () => {
  // Given a video item marked from 2s to 4.5s.
  const raw = { start: 2, end: 4.5 };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then both marks survive unchanged.
  assert.deepEqual(out, { start: 2, end: 4.5 });
});

test('normalize judges the end mark against the CLAMPED start, so a negative start with a small end keeps the end', () => {
  // Given a video item whose start is -2 and end is 0.5: the end is below the raw start, but
  // above the start once it is clamped to 0.
  const raw = { start: -2, end: 0.5 };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then start is clamped to 0 and end survives as 0.5.
  assert.deepEqual(out, { start: 0, end: 0.5 });
});

test('normalize turns a NaN start mark into 0', () => {
  // Given a video item whose start is NaN.
  const raw = { start: NaN };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then start is 0.
  assert.equal(out.start, 0);
});

test('normalize clamps a negative end mark to 0', () => {
  // Given a video item with start 0 and a negative end.
  const raw = { start: 0, end: -2 };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then end is 0 — never a negative time.
  assert.equal(out.end, 0);
});

test('normalize drops a negative end mark when the start is later than 0', () => {
  // Given a video item with start 1 and a negative end: once clamped to 0 the end is before
  // the start, so the range rule applies after the clamp.
  const raw = { start: 1, end: -2 };

  // When normalising its marks.
  const out = video.normalize(raw);

  // Then end is null.
  assert.equal(out.end, null);
});

// ---------- serialize ----------

test('serialize writes the start and end marks as they are', () => {
  // Given a video item marked from 1.5s to 4.25s.
  const item = { start: 1.5, end: 4.25 };

  // When serialising its marks.
  const out = video.serialize(item);

  // Then both are written unchanged.
  assert.deepEqual(out, { start: 1.5, end: 4.25 });
});

test('serialize writes start 0 and end null for a video with no marks', () => {
  // Given a video item with neither mark set.
  const item = {};

  // When serialising its marks.
  const out = video.serialize(item);

  // Then the defaults are written explicitly, in the key order start, end.
  assert.deepEqual(out, { start: 0, end: null });
});

// ---------- the mark-key handler (pure: a fake event, a recording view, a recording report) ----------

// A KeyboardEvent-shaped object: what the handler reads, plus a count of preventDefault calls.
const MARK = (key, shift = false) => ({ key, shiftKey: shift, prevented: 0, preventDefault() { this.prevented++; } });

const fakeView = (playhead) => {
  const calls = [];
  const view = {
    mark(which) { calls.push(['mark', which]); return playhead; },
    clearMarks() { calls.push(['clearMarks']); },
  };
  const report = { changed: () => calls.push(['changed']), toast: (m) => calls.push(['toast', m]) };
  return { view, report, calls };
};

test('Home sets the start mark from the playhead, reports the change, and toasts the time', () => {
  // Given a video view whose playhead is at 12.345s
  const { view, report, calls } = fakeView(12.345);
  const e = MARK('Home');
  // When the handler is given a Home keypress
  const took = video.handleMarkKey(e, view, report);
  // Then it took the key, prevented its default, marked the start, changed, and said so
  assert.equal(took, true);
  assert.equal(e.prevented, 1);
  assert.deepEqual(calls, [['mark', 'start'], ['changed'], ['toast', 'start mark: 12.35s']]);
});

test('End sets the end mark from the playhead and toasts the time', () => {
  // Given a video view whose playhead is at 30s
  const { view, report, calls } = fakeView(30);
  // When the handler is given an End keypress
  const took = video.handleMarkKey(MARK('End'), view, report);
  // Then it took the key and marked the end
  assert.equal(took, true);
  assert.deepEqual(calls, [['mark', 'end'], ['changed'], ['toast', 'end mark: 30.00s']]);
});

test('Shift+Home clears both marks, reports the change, and says nothing', () => {
  // Given a video view
  const { view, report, calls } = fakeView(30);
  // When the handler is given Shift+Home
  const took = video.handleMarkKey(MARK('Home', true), view, report);
  // Then it took the key, cleared, changed, and toasted nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['clearMarks'], ['changed']]);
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
