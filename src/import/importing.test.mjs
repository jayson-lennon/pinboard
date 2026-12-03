// Unit tests for the import slice's per-file seam: what the unit tier can see without a
// browser — that every counted import releases its count however it ends, that a failure is
// a toast naming the file, and that an unrecognised file never ticks the counter at all.
//
// importOne takes its dependencies — the same seam startCapture uses — so these run in Node
// with plain fakes and no document. The drag, the picker and the paste are the e2e tier's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importOne } from './index.js';

// A recognised file: the audio type claims .wav by extension, and its create() needs no
// browser when the uploader is a fake (the src is never decoded here).
const WAV = { name: 'beep.wav', type: 'audio/wav' };

// The rig: a counting indicator, a collecting toast, a collecting add, and an uploader.
function rig(put) {
  let count = 0;
  const toasts = [];
  const added = [];
  const importing = {
    begin: () => { count++; let done = false; return () => { if (!done) { done = true; count--; } }; },
  };
  const deps = {
    upload: put,
    importing,
    toast: (t) => toasts.push(t),
    add: (item, at) => added.push({ item, at }),
    at: { x: 10, y: 20 },
  };
  return { deps, toasts, added, count: () => count };
}

test('a successful import is counted for exactly the duration of the upload and places the item at `at`', async () => {
  // Given an uploader that resolves while the indicator is read.
  let seenDuring;
  const r = rig(async () => { seenDuring = r.count(); return 'media/beep.wav'; });

  // When one file is imported.
  await importOne(WAV, r.deps);

  // Then the count was one during the upload and is zero after, and the item landed at `at`.
  assert.equal(seenDuring, 1);
  assert.equal(r.count(), 0);
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].item.src, 'media/beep.wav');
  assert.deepEqual(r.added[0].at, { x: 10, y: 20 });
  assert.deepEqual(r.toasts, []);
});

test('a rejected upload decrements the counter AND toasts the file name with the reason', async () => {
  // Given an uploader the server refuses.
  const r = rig(async () => { throw new Error('import failed (500)'); });

  // When one file is imported.
  await importOne(WAV, r.deps);

  // Then exactly one toast carries the file name and the server's reason, nothing is
  // placed, and the count is back to zero.
  assert.deepEqual(r.toasts, ["Couldn't import `beep.wav`: import failed (500)"]);
  assert.equal(r.added.length, 0);
  assert.equal(r.count(), 0);
});

test('a file no type wants never begins an import and places nothing', async () => {
  // Given a file with an extension the registry does not claim.
  let puts = 0;
  let begins = 0;
  const r = rig(async () => { puts++; return 'x'; });
  r.deps.importing = { begin: () => { begins++; return () => {}; } };

  // When it is imported.
  await importOne({ name: 'thing.zzz', type: '' }, r.deps);

  // Then neither the indicator nor the uploader was touched, and nothing is placed.
  assert.equal(begins, 0);
  assert.equal(puts, 0);
  assert.equal(r.added.length, 0);
});

test('the counter is held through the type\'s create() and released once the item is placed', async () => {
  // Given an uploader that succeeds and a counter we can read during the import.
  let countAtPlace;
  const r = rig(async () => 'media/beep.wav');
  r.deps.add = (item, at) => { countAtPlace = r.count(); r.added.push({ item, at }); };

  // When one file is imported.
  await importOne(WAV, r.deps);

  // Then the item is placed while the count is still one — the upload and the sizing are
  // one counted import — and the count is zero once the whole import has finished.
  assert.equal(countAtPlace, 1);
  assert.equal(r.added.length, 1);
  assert.equal(r.count(), 0);
  assert.deepEqual(r.toasts, []);
});
