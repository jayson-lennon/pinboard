// Unit tests for the video item's pure contract: type, extensions, MIME rule, default size, the
// start/end mark normalisation and serialisation, the key rows, and what those key actions do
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

// ---------- key rows ----------

test('the video type binds exactly home, end and shift+home, all in the items scope', () => {
  // Given the video contract's key rows.
  const rows = video.keys;

  // When listing their keys and scopes.
  const keys = rows.map((r) => r.keys[0]);
  const scopes = rows.map((r) => r.when);

  // Then there are exactly three rows, in this order, each bound to one key in the items scope.
  assert.deepEqual(keys, ['home', 'end', 'shift+home']);
  assert.deepEqual(scopes, ['items', 'items', 'items']);
});

test('the video mark keys carry their README descriptions', () => {
  // Given the video contract's key rows.
  const [home, end, clear] = video.keys;

  // When reading their descriptions.
  const descs = [home.desc, end.desc, clear.desc];

  // Then they match the README table (check_keybinds enforces this).
  assert.deepEqual(descs, [
    'Set the video start mark to the current playhead',
    'Set the video end mark to the current playhead',
    'Clear the video start/end marks',
  ]);
});

// ---------- key actions (a plain fake ctx: { selectedItem(), view(id), emit(), toast() }) ----------

// A fake board ctx plus a recording fake view. Nothing here touches the DOM: the key actions
// only need `mark()` to answer with a playhead time, and record what the board is asked to do.
const fakeCtx = (item, playhead) => {
  const calls = [];
  const view = {
    mark(which) { calls.push(['mark', which]); return playhead; },
    clearMarks() { calls.push(['clearMarks']); },
  };
  const ctx = {
    selectedItem: () => item,
    view: (id) => { calls.push(['view', id]); return view; },
    emit: (evt) => calls.push(['emit', evt]),
    toast: (msg) => calls.push(['toast', msg]),
  };
  return { ctx, calls };
};

test('home sets the START mark of the selected video from the playhead', () => {
  // Given a selected video whose playhead is at 12.345s, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 12.345);

  // When running the home action.
  video.keys[0].run(ctx);

  // Then the view is asked to set the start mark.
  assert.deepEqual(calls[0], ['view', 'it_1']);
  assert.deepEqual(calls[1], ['mark', 'start']);
});

test('home announces the new start mark time, rounded to two decimals', () => {
  // Given a selected video whose playhead is at 12.345s, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 12.345);

  // When running the home action.
  video.keys[0].run(ctx);

  // Then the toast reads "start mark: 12.35s".
  assert.deepEqual(calls.filter((c) => c[0] === 'toast'), [['toast', 'start mark: 12.35s']]);
});

test('home emits a change so the board saves the new start mark', () => {
  // Given a selected video at any playhead, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 12.345);

  // When running the home action.
  video.keys[0].run(ctx);

  // Then exactly one "change" event is emitted.
  assert.deepEqual(calls.filter((c) => c[0] === 'emit'), [['emit', 'change']]);
});

test('end sets the END mark of the selected video from the playhead', () => {
  // Given a selected video whose playhead is at 30s, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 30);

  // When running the end action.
  video.keys[1].run(ctx);

  // Then the view is asked to set the end mark, and a change is emitted.
  assert.deepEqual(calls.filter((c) => c[0] !== 'view'), [['mark', 'end'], ['emit', 'change'], ['toast', 'end mark: 30.00s']]);
});

test('shift+home clears both marks of the selected video', () => {
  // Given a selected video, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 30);

  // When running the shift+home action.
  video.keys[2].run(ctx);

  // Then the view is asked to clear its marks.
  assert.deepEqual(calls.filter((c) => c[0] === 'clearMarks'), [['clearMarks']]);
});

test('shift+home emits a change so the board saves the cleared marks', () => {
  // Given a selected video, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 30);

  // When running the shift+home action.
  video.keys[2].run(ctx);

  // Then exactly one "change" event is emitted.
  assert.deepEqual(calls.filter((c) => c[0] === 'emit'), [['emit', 'change']]);
});

test('shift+home toasts nothing — clearing is silent', () => {
  // Given a selected video, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'video' }, 30);

  // When running the shift+home action.
  video.keys[2].run(ctx);

  // Then no toast is shown.
  assert.deepEqual(calls.filter((c) => c[0] === 'toast'), []);
});

test('home with nothing selected tells the user to select a video first', () => {
  // Given no selection, and a recording ctx.
  const { ctx, calls } = fakeCtx(null, 12.345);

  // When running the home action.
  video.keys[0].run(ctx);

  // Then the toast says so.
  assert.deepEqual(calls.filter((c) => c[0] === 'toast'), [['toast', 'Select a video item first']]);
});

test('home with nothing selected does not emit a change', () => {
  // Given no selection, and a recording ctx.
  const { ctx, calls } = fakeCtx(null, 12.345);

  // When running the home action.
  video.keys[0].run(ctx);

  // Then nothing is emitted — there is nothing to save.
  assert.deepEqual(calls.filter((c) => c[0] === 'emit'), []);
});

test('home when the selected item is not a video tells the user to select a video first', () => {
  // Given a selected PDF, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'pdf' }, 12.345);

  // When running the home action.
  video.keys[0].run(ctx);

  // Then the toast says so.
  assert.deepEqual(calls.filter((c) => c[0] === 'toast'), [['toast', 'Select a video item first']]);
});

test('home when the selected item is not a video never asks a view to set a mark', () => {
  // Given a selected PDF, and a recording ctx.
  const { ctx, calls } = fakeCtx({ id: 'it_1', type: 'pdf' }, 12.345);

  // When running the home action.
  video.keys[0].run(ctx);

  // Then no view is looked up and no mark is set.
  assert.deepEqual(calls.filter((c) => c[0] === 'view' || c[0] === 'mark'), []);
});
