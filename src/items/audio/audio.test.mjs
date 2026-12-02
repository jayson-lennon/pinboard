// Unit tests for the audio item's pure contract: type, extensions, MIME rule, default size, the
// start/end mark normalisation and serialisation, and the mark-key handler
// with a fake board ctx. `mount` needs a DOM (wavesurfer, an <audio> element); e2e/audio.spec.mjs
// covers it. Every test is one behaviour; nothing here shares state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as audio from './index.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the audio type is named "audio"', () => {
  // Given the audio contract.
  // When reading its name.
  const name = audio.type;

  // Then it is "audio".
  assert.equal(name, 'audio');
});

const EXTENSIONS = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba'];

for (const ext of EXTENSIONS) {
  test(`the audio type lists the .${ext} extension`, () => {
    // Given the audio contract's extension table.
    const exts = audio.extensions;

    // When checking for .${ext}.
    const listed = exts.includes(ext);

    // Then it is there.
    assert.equal(listed, true);
  });
}

test('the audio type does not list .ogv — that is the video\'s Ogg extension', () => {
  // Given the audio contract's extension table.
  const exts = audio.extensions;

  // When checking for .ogv.
  const listed = exts.includes('ogv');

  // Then it is not claimed: the two tables do not overlap.
  assert.equal(listed, false);
});

const CLAIMED = ['audio/mpeg', 'audio/x-wav', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/x-flac', 'audio/webm'];

for (const type of CLAIMED) {
  test(`mime claims a file the browser reports as ${type}`, () => {
    // Given a file reported as ${type} — any audio/* type qualifies, not a whitelist.
    const file = F('clip', type);

    // When asking the audio contract's mime rule.
    const claimed = audio.mime(file);

    // Then it is claimed.
    assert.equal(claimed, true);
  });
}

const REFUSED = ['video/mp4', 'application/pdf', 'text/plain', 'image/png', ''];

for (const type of REFUSED) {
  test(`mime does not claim a file reported as ${type || '(no type)'}`, () => {
    // Given a file reported as ${type || 'nothing'}.
    const file = F('clip', type);

    // When asking the audio contract's mime rule.
    const claimed = audio.mime(file);

    // Then it is not claimed.
    assert.equal(claimed, false);
  });
}

test('mime tolerates a file with no MIME type at all', () => {
  // Given a file object with no `type` property.
  const file = {};

  // When asking the audio contract's mime rule.
  const claimed = audio.mime(file);

  // Then it is not claimed and nothing threw.
  assert.equal(claimed, false);
});

// ---------- size ----------

test('a new audio item is a fixed 640x360, never sized from the file', () => {
  // Given the audio contract.
  // When creating an item's size.
  const size = audio.create();

  // Then it is the fixed landscape size, like a video's.
  assert.deepEqual(size, { w: 640, h: 360 });
});

test('a new audio item starts at 0 with no end mark', () => {
  // Given the audio contract.
  // When reading its defaults.
  const d = audio.defaults();

  // Then start is 0 and end is null.
  assert.deepEqual(d, { start: 0, end: null });
});

// ---------- normalize / serialize ----------

test('normalize keeps a start and an end that are in order', () => {
  // Given an item with marks 5..10.
  // When normalising.
  const out = audio.normalize({ start: 5, end: 10 });

  // Then both are kept.
  assert.equal(out.start, 5);
  assert.equal(out.end, 10);
});

test('normalize keeps a start mark alone', () => {
  // Given an item with a start mark and no end.
  // When normalising.
  const out = audio.normalize({ start: 7.5 });

  // Then start is kept and end is null.
  assert.equal(out.start, 7.5);
  assert.equal(out.end, null);
});

test('normalize clamps a negative start to 0', () => {
  // Given an item with start -3.
  // When normalising.
  const out = audio.normalize({ start: -3 });

  // Then start is 0.
  assert.equal(out.start, 0);
});

test('normalize nulls an end that is not after the start', () => {
  // Given an item with end 4 before start 10.
  // When normalising.
  const out = audio.normalize({ start: 10, end: 4 });

  // Then the end is dropped; the start mark alone survives.
  assert.equal(out.start, 10);
  assert.equal(out.end, null);
});

test('normalize nulls an end equal to the start — a zero-length range is no range', () => {
  // Given an item whose end equals its start.
  // When normalising.
  const out = audio.normalize({ start: 3, end: 3 });

  // Then the end is null.
  assert.equal(out.end, null);
});

test('normalize reads junk as the defaults', () => {
  // Given an item whose marks are strings.
  // When normalising.
  const out = audio.normalize({ start: 'x', end: '' });

  // Then start is 0 and end is null.
  assert.deepEqual(out, { start: 0, end: null });
});

test('normalize keeps a capture url and drops an unticked scripts flag', () => {
  // Given an item fetched from an address with scripts absent.
  // When normalising.
  const out = audio.normalize({ url: 'https://example.com/a.mp3' });

  // Then the url is kept and no scripts field is written.
  assert.deepEqual(out, { start: 0, end: null, url: 'https://example.com/a.mp3' });
});

test('serialize writes start and end, and omits an absent url', () => {
  // Given an item with marks and no address.
  // When serialising.
  const out = audio.serialize({ start: 2, end: null });

  // Then only the marks are written.
  assert.deepEqual(out, { start: 2, end: null });
});

test('copy drops a running capture flag, like every captured type', () => {
  // Given an audio item mid-capture.
  // When copying it.
  const out = audio.copy({ start: 1, end: 2, capturing: true, reloads: 3 });

  // Then the copy has the marks and neither transient flag.
  assert.deepEqual(out, { start: 1, end: 2 });
});

// ---------- the mark-key handler (pure: a fake event, a recording view, a recording report) ----------

// A KeyboardEvent-shaped object: what the handler reads, plus a count of preventDefault calls.
const MARK = (key, shift = false) => ({ key, shiftKey: shift, prevented: 0, preventDefault() { this.prevented++; } });
// The audio view's own mark functions record history and emit, so the handler only toasts.

const fakeView = (playhead) => {
  const calls = [];
  const view = {
    markFromPlayhead(which) { calls.push(['mark', which]); return playhead; },
    clearMarks() { calls.push(['clearMarks']); },
  };
  const report = { toast: (m) => calls.push(['toast', m]) };
  return { view, report, calls };
};

test('Home sets the start mark from the playhead and toasts the time', () => {
  // Given an audio view whose playhead is at 12.345s
  const { view, report, calls } = fakeView(12.345);
  const e = MARK('Home');
  // When the handler is given a Home keypress
  const took = audio.handleMarkKey(e, view, report);
  // Then it took the key, prevented its default, marked the start, and said so
  assert.equal(took, true);
  assert.equal(e.prevented, 1);
  assert.deepEqual(calls, [['mark', 'start'], ['toast', 'start mark: 12.35s']]);
});

test('End sets the end mark from the playhead and toasts the time', () => {
  // Given an audio view whose playhead is at 30s
  const { view, report, calls } = fakeView(30);
  // When the handler is given an End keypress
  const took = audio.handleMarkKey(MARK('End'), view, report);
  // Then it took the key and marked the end
  assert.equal(took, true);
  assert.deepEqual(calls, [['mark', 'end'], ['toast', 'end mark: 30.00s']]);
});

test('Shift+Home clears both marks and says nothing', () => {
  // Given an audio view
  const { view, report, calls } = fakeView(30);
  // When the handler is given Shift+Home
  const took = audio.handleMarkKey(MARK('Home', true), view, report);
  // Then it took the key, cleared, and toasted nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['clearMarks']]);
});

test('a key that is not a mark key is left alone', () => {
  // Given an audio view
  const { view, report, calls } = fakeView(5);
  const e = MARK('a');
  // When the handler is given an unrelated key
  const took = audio.handleMarkKey(e, view, report);
  // Then it did not take it, prevented nothing, and touched nothing
  assert.equal(took, false);
  assert.equal(e.prevented, 0);
  assert.deepEqual(calls, []);
});
