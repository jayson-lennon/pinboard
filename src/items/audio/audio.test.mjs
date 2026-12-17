// Unit tests for the audio item's pure contract: type, extensions, MIME rule, default size, the
// start/end mark normalisation and serialisation, and the mark-key handler
// with a fake board ctx. `mount` needs a DOM (wavesurfer, an <audio> element); e2e/audio.spec.mjs
// covers it. Every test is one behaviour; nothing here shares state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('a new audio item is a fixed 500x80 strip, never sized from the file', () => {
  // Given the audio contract.
  // When creating an item's size.
  const size = audio.create();

  // Then it is the fixed landscape size, like a video's.
  assert.deepEqual(size, { w: 500, h: 80 });
});

test('a new audio item has no ranges', () => {
  // Given the audio contract.
  // When reading its defaults.
  const d = audio.defaults();

  // Then its ranges are empty.
  assert.deepEqual(d, { ranges: [] });
});

// ---------- normalize / serialize ----------

test('normalize reads an audio item with no ranges field as having no ranges', () => {
  // Given an audio item with no ranges field.
  // When normalising.
  const out = audio.normalize({});

  // Then it has an empty ranges array and an absent volume reads as full.
  assert.deepEqual(out, { ranges: [], volume: 1 });
});

test('normalize does NOT read the old start and end fields — a clean break, no migration', () => {
  // Given an audio item saved before ranges existed, marked 5..10 the old way.
  const raw = { start: 5, end: 10 };

  // When normalising.
  const out = audio.normalize(raw);

  // Then it loads with NO ranges and neither old key: the marks are dropped on load.
  assert.deepEqual(out, { ranges: [], volume: 1 });
});

test('normalize keeps the ranges through the shared range normaliser, in stored order', () => {
  // Given an audio item with two ranges, out of time order, one open.
  const raw = { ranges: [{ start: 7.5 }, { start: 5, end: 10 }] };

  // When normalising.
  const out = audio.normalize(raw);

  // Then both are kept, in the record's order, the open one open.
  assert.deepEqual(out.ranges, [{ start: 7.5, end: null }, { start: 5, end: 10 }]);
});

test('normalize reads junk ranges as the defaults', () => {
  // Given an audio item whose ranges field is junk, and whose volume is junk too.
  // When normalising.
  const out = audio.normalize({ ranges: 'nope', volume: 'loud' });

  // Then there are no ranges and the volume is full.
  assert.deepEqual(out, { ranges: [], volume: 1 });
});

test('normalize keeps a capture url and drops an unticked scripts flag', () => {
  // Given an item fetched from an address with scripts absent.
  // When normalising.
  const out = audio.normalize({ url: 'https://example.com/a.mp3' });

  // Then the url is kept and no scripts field is written.
  assert.deepEqual(out, { ranges: [], volume: 1, url: 'https://example.com/a.mp3' });
});

test('serialize writes the ranges when there is at least one, and omits an absent url', () => {
  // Given an item with one range and no address.
  // When serialising.
  const out = audio.serialize({ ranges: [{ start: 2, end: null }] });

  // Then only the ranges are written.
  assert.deepEqual(out, { ranges: [{ start: 2, end: null }] });
});

test('serialize writes no ranges key for an item with none, so the board round-trips byte-identically', () => {
  // Given an audio item with no ranges.
  // When serialising.
  const out = audio.serialize({ ranges: [] });

  // Then nothing is written.
  assert.deepEqual(out, {});
});

test('serialize never writes the old start and end keys', () => {
  // Given an audio item that somehow still carries the old keys beside its ranges.
  const item = { start: 2, end: 4, ranges: [{ start: 1, end: 2 }] };

  // When serialising.
  const out = audio.serialize(item);

  // Then neither old key is written: the first save after load drops them.
  assert.deepEqual(out, { ranges: [{ start: 1, end: 2 }] });
});

test('copy drops a running capture flag, like every captured type', () => {
  // Given an audio item mid-capture.
  // When copying it.
  const out = audio.copy({ ranges: [{ start: 1, end: 2 }], capturing: true, reloads: 3 });

  // Then the copy has the ranges and neither transient flag.
  assert.deepEqual(out, { ranges: [{ start: 1, end: 2 }] });
});

// ---------- volume: a saved level and a mute flag, written only when non-default ----------

test('normalize keeps a stored volume', () => {
  // Given an audio item saved at 35% volume
  // When it is normalised
  // Then the volume is 0.35
  assert.equal(audio.normalize({ volume: 0.35 }).volume, 0.35);
});

test('normalize clamps a volume above 1 down to 1', () => {
  // Given an audio item saved at 1.5 — a hand-edited board that meant "loud"
  // When it is normalised
  // Then the volume is 1, the nearer end
  assert.equal(audio.normalize({ volume: 1.5 }).volume, 1);
});

test('normalize reads a non-numeric volume as full', () => {
  // Given an audio item saved with the volume "loud"
  // When it is normalised
  // Then the volume is 1
  assert.equal(audio.normalize({ volume: 'loud' }).volume, 1);
});

test('normalize keeps a stored volume of zero — a silent clip is not an absent one', () => {
  // Given an audio item saved at volume 0
  // When it is normalised
  // Then the volume is 0
  assert.equal(audio.normalize({ volume: 0 }).volume, 0);
});

test('normalize keeps mute on only for a literal true', () => {
  // Given an audio item saved with muted "true", a string
  // When it is normalised
  // Then no muted flag is written
  assert.equal('muted' in audio.normalize({ muted: 'true' }), false);
});

test('serialize writes no volume or muted key at the defaults, so an old board round-trips byte-identically', () => {
  // Given an audio item at full volume with mute off
  // When it is serialised
  // Then neither key appears, and no ranges key either: an item with none writes nothing
  assert.deepEqual(audio.serialize(audio.normalize({})), {});
});

test('serialize writes the volume when it is not full', () => {
  // Given an audio item at 35%
  // When it is serialised
  // Then the volume key is written
  assert.equal(audio.serialize({ ranges: [], volume: 0.35 }).volume, 0.35);
});

test('serialize writes a volume of zero', () => {
  // Given an audio item at volume 0
  // When it is serialised
  // Then the volume key is written as 0
  assert.equal(audio.serialize({ ranges: [], volume: 0 }).volume, 0);
});

test('serialize writes mute only when on', () => {
  // Given an audio item that is muted
  // When it is serialised
  // Then the muted key is written as true
  assert.equal(audio.serialize({ ranges: [], muted: true }).muted, true);
});

// ---------- the range-key handler (pure: a fake event, a recording view) ----------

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
    clearRanges() { calls.push(['clearRanges']); model.ranges = []; return model.ranges.length > 0; },
    removeAt() { calls.push(['removeAt']); if (!model.ranges.length) return -1; model.ranges = model.ranges.slice(1); return 0; },
  };
  const report = { toast: (m) => calls.push(['toast', m]) };
  return { view, report, calls, model };
};

test('Home opens a new range at the playhead and toasts the time', () => {
  // Given an audio view whose playhead is at 12.345s
  const { view, report, calls, model } = fakeView(12.345);
  const e = MARK('Home');
  // When the handler is given a Home keypress
  const took = audio.handleMarkKey(e, view, report);
  // Then it took the key, prevented its default, opened a range there, and said so
  assert.equal(took, true);
  assert.equal(e.prevented, 1);
  assert.deepEqual(calls, [['openRange'], ['toast', 'range opened: 12.35s']]);
  assert.deepEqual(model.ranges, [{ start: 12.345, end: null }]);
});

test('Home beside an existing range adds one and changes nothing else', () => {
  // Given an audio view with one closed range 1..2, the playhead at 5
  const { view, report, model } = fakeView(5, [{ start: 1, end: 2 }]);
  // When Home is pressed
  audio.handleMarkKey(MARK('Home'), view, report);
  // Then the old range is untouched and the new one is open at 5
  assert.deepEqual(model.ranges, [{ start: 1, end: 2 }, { start: 5, end: null }]);
});

test('End closes the newest open range at the playhead and toasts the time', () => {
  // Given an audio view with an open range at 8, the playhead at 30s
  const { view, report, calls, model } = fakeView(30, [{ start: 8, end: null }]);
  // When the handler is given an End keypress
  const took = audio.handleMarkKey(MARK('End'), view, report);
  // Then it took the key, closed that range at 30, and said so
  assert.equal(took, true);
  assert.deepEqual(calls, [['closeNewest'], ['toast', 'end mark: 30.00s']]);
  assert.deepEqual(model.ranges, [{ start: 8, end: 30 }]);
});

test('End with no open range is taken but changes nothing and says nothing', () => {
  // Given an audio view whose every range is closed
  const { view, report, calls, model } = fakeView(30, [{ start: 1, end: 2 }]);
  // When the handler is given an End keypress
  const took = audio.handleMarkKey(MARK('End'), view, report);
  // Then it took the key — the key is the item's — but nothing changed and nothing was said
  assert.equal(took, true);
  assert.deepEqual(calls, [['closeNewest']]);
  assert.deepEqual(model.ranges, [{ start: 1, end: 2 }]);
});

test('Shift+Home clears every range and says nothing', () => {
  // Given an audio view with two ranges
  const { view, report, calls, model } = fakeView(30, [{ start: 1, end: 2 }, { start: 8, end: null }]);
  // When the handler is given Shift+Home
  const took = audio.handleMarkKey(MARK('Home', true), view, report);
  // Then it took the key, cleared all, and toasted nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['clearRanges']]);
  assert.deepEqual(model.ranges, []);
});

test('Shift+End removes the range at the playhead and says nothing', () => {
  // Given an audio view with a range at the playhead
  const { view, report, calls, model } = fakeView(1.5, [{ start: 1, end: 2 }]);
  // When the handler is given Shift+End
  const took = audio.handleMarkKey(MARK('End', true), view, report);
  // Then it took the key, removed the range there, and toasted nothing
  assert.equal(took, true);
  assert.deepEqual(calls, [['removeAt']]);
  assert.deepEqual(model.ranges, []);
});

test('a key that is not a range key is left alone', () => {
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
