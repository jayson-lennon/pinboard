// Unit tests for the audio item's pure contract: type, extensions, MIME rule, default size, the
// start/end mark normalisation and serialisation, the key rows, and what those key actions do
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

// ---------- key rows ----------

test('the audio type binds exactly home, end and shift+home, all in the audio scope', () => {
  // Given the audio contract's key rows.
  const rows = audio.keys;

  // When listing their keys and scopes.
  const keys = rows.map((r) => r.keys[0]);
  const scopes = rows.map((r) => r.when);

  // Then there are exactly three rows, in this order, each bound to one key in the audio scope.
  assert.deepEqual(keys, ['home', 'end', 'shift+home']);
  assert.deepEqual(scopes, ['audio', 'audio', 'audio']);
});

// ---------- key actions (a plain fake ctx: { interactedItem(), view(id), emit(), toast() }) ----------

const fakeCtx = (item, playhead) => {
  const calls = [];
  const view = {
    markFromPlayhead(which) { calls.push(['mark', which]); return playhead; },
    clearMarks() { calls.push(['clearMarks']); },
  };
  const ctx = {
    interactedItem: () => item,
    view: (id) => { calls.push(['view', id]); return view; },
    emit: (evt) => calls.push(['emit', evt]),
    toast: (msg) => calls.push(['toast', msg]),
  };
  return { ctx, calls };
};

test('home asks the interacted audio view to set the start mark from the playhead', () => {
  // Given an interacted audio item whose playhead is at 12.345s, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'audio' }, 12.345);

  // When running the home action.
  audio.keys[0].run(ctx);

  // Then the view is asked to mark the start.
  assert.deepEqual(calls.filter((c) => c[0] !== 'toast'), [['view', 'it_1'], ['mark', 'start'], ['emit', 'change']]);
});

test('home announces the new start mark time, rounded to two decimals', () => {
  // Given an interacted audio item whose playhead is at 12.345s, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'audio' }, 12.345);

  // When running the home action.
  audio.keys[0].run(ctx);

  // Then the toast reads "start mark: 12.35s".
  assert.deepEqual(calls.filter((c) => c[0] === 'toast'), [['toast', 'start mark: 12.35s']]);
});

test('end asks the interacted audio view to set the end mark', () => {
  // Given an interacted audio item whose playhead is at 30s, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'audio' }, 30);

  // When running the end action.
  audio.keys[1].run(ctx);

  // Then the view is asked to mark the end, and a change is emitted.
  assert.deepEqual(calls.filter((c) => c[0] !== 'toast'), [['view', 'it_1'], ['mark', 'end'], ['emit', 'change']]);
});

test('shift+home asks the interacted audio view to clear its marks', () => {
  // Given an interacted audio item, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'audio' }, 30);

  // When running the shift+home action.
  audio.keys[2].run(ctx);

  // Then the view is asked to clear, and a change is emitted; nothing is said.
  assert.deepEqual(calls.filter((c) => c[0] !== 'view'), [['clearMarks'], ['emit', 'change']]);
});

test('a mark key with nothing interacted does nothing — no toast, no emit, no view', () => {
  // Given nothing interacted (the key would never resolve to this row; the run is still total).
  const { ctx, calls } = fakeCtx(null, 12.345);

  // When running each mark action.
  audio.keys[0].run(ctx);
  audio.keys[1].run(ctx);
  audio.keys[2].run(ctx);

  // Then nothing at all happens.
  assert.deepEqual(calls, []);
});

test('a mark key when the interacted item is not audio does nothing', () => {
  // Given an interacted video (the video scope would own the key; the run is still total).
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 12.345);

  // When running the home action.
  audio.keys[0].run(ctx);

  // Then nothing at all happens.
  assert.deepEqual(calls, []);
});

// ---------- purity at import ----------

test('audio/index.js imports in Node with no DOM (wavesurfer is reached only from mount)', () => {
  // Given a Node process with no `document`.
  // When importing audio/index.js.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(fileURLToPath(new URL('./index.js', import.meta.url)))})`], { encoding: 'utf8' });

  // Then the import succeeds.
  assert.equal(r.status, 0, r.stderr);
});
