// Unit tests for the import slice's per-file seam: what the unit tier can see without a
// browser — that every counted import releases its count however it ends, that a failure is
// a toast naming the file, and that an unrecognised file never ticks the counter at all.
//
// importOne takes its dependencies — the same seam startCapture uses — so these run in Node
// with plain fakes and no document. The drag, the picker and the paste are the e2e tier's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importOne, importLoneSidecar } from './index.js';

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
  const r = rig(async () => { seenDuring = r.count(); return 'pins/beep.wav'; });

  // When one file is imported.
  await importOne(WAV, r.deps);

  // Then the count was one during the upload and is zero after, and the item landed at `at`.
  assert.equal(seenDuring, 1);
  assert.equal(r.count(), 0);
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].item.src, 'pins/beep.wav');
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
  const r = rig(async () => 'pins/beep.wav');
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

// ---------- a subtitle file dropped with its video ----------

const SRT = { name: 'clip.srt', type: '' };

// An uploader for a video that replies with a pins path and nothing else; the test reads
// the order of events through `log`.
function videoRig(log) {
  const r = rig(async () => { log.push('upload clip.mp4'); return 'pins/clip.mp4'; });
  r.deps.add = (item, at) => { log.push(`add ${item.type} ${item.src}`); r.added.push({ item, at }); };
  r.deps.putSidecar = async (file, video) => { log.push(`sidecar ${file.name} ${video}`); return { path: 'pins/clip.mp4.srt' }; };
  return r;
}

test('a paired sidecar is written between the video\'s upload and the item\'s placement', async () => {
  // Given a video import with a paired sidecar.
  const log = [];
  const r = videoRig(log);

  // When the video is imported with the sidecar.
  await importOne({ name: 'clip.mp4', type: '' }, { ...r.deps, sidecar: SRT });

  // Then the sidecar was sent after the upload named the video, and before the item was placed —
  // so the view that mounts on the placement finds the file on its first ask.
  assert.deepEqual(log, ['upload clip.mp4', 'sidecar clip.srt pins/clip.mp4', 'add video pins/clip.mp4']);
});

test('a sidecar names the video the upload replied with, not the dropped file', async () => {
  // Given a de-duplicated re-drop: the uploader replies with a path the dropped name does not predict.
  const seen = [];
  const r = rig(async () => 'pins/clip (1).mp4');
  r.deps.putSidecar = async (file, video) => { seen.push(video); return { path: 'pins/clip (1).mp4.srt' }; };

  // When the video is imported with a sidecar.
  await importOne({ name: 'clip.mp4', type: '' }, { ...r.deps, sidecar: SRT });

  // Then the sidecar was sent for the path on disk, where the view will look for it.
  assert.deepEqual(seen, ['pins/clip (1).mp4']);
});

test('a refused sidecar is a toast naming the file and the reason, and the video still imports', async () => {
  // Given a server that refuses the sidecar.
  const log = [];
  const r = videoRig(log);
  r.deps.putSidecar = async () => { throw new Error('several videos with that name'); };

  // When the video is imported with the sidecar.
  await importOne({ name: 'clip.mp4', type: '' }, { ...r.deps, sidecar: SRT });

  // Then the toast names the subtitle file and the server's reason, and the video was placed.
  assert.deepEqual(r.toasts, ["Couldn't add subtitles `clip.srt`: several videos with that name"]);
  assert.equal(r.added.length, 1);
  assert.equal(r.count(), 0);
});

test('a dropped sidecar never writes the item\'s caption setting', async () => {
  // Given a video import with a paired sidecar.
  const r = videoRig([]);

  // When the video is imported with the sidecar.
  await importOne({ name: 'clip.mp4', type: '' }, { ...r.deps, sidecar: SRT });

  // Then the placed item has no `subs` key: whether captions show is the user's setting.
  assert.equal('subs' in r.added[0].item, false);
});

test('a failed sidecar upload releases the importing count exactly once', async () => {
  // Given a sidecar upload that throws.
  const r = videoRig([]);
  r.deps.putSidecar = async () => { throw new Error('boom'); };

  // When the video is imported with the sidecar.
  await importOne({ name: 'clip.mp4', type: '' }, { ...r.deps, sidecar: SRT });

  // Then the count is back to zero: one import, one count, released once.
  assert.equal(r.count(), 0);
});

// ---------- a subtitle file dropped on its own ----------

test('a lone sidecar is sent with no video named, and the board is told which video it landed beside', async () => {
  // Given a server that finds the video by stem.
  const sent = [];
  const landed = [];
  const r = rig(async () => 'unused');
  r.deps.putSidecar = async (file, video) => { sent.push(video); return { path: 'pins/clip.mkv.srt' }; };

  // When the subtitle file is dropped alone.
  await importLoneSidecar({ name: 'clip.srt', type: '' }, { importing: r.deps.importing, toast: r.deps.toast, putSidecar: r.deps.putSidecar, landed: (src) => landed.push(src) });

  // Then the server was asked with no video, nothing was placed, and the board was told the video's path —
  // the sidecar's own name without the `.srt` the server appended.
  assert.deepEqual(sent, [null]);
  assert.equal(r.added.length, 0);
  assert.deepEqual(landed, ['pins/clip.mkv']);
  assert.equal(r.count(), 0);
});

test('a lone sidecar the server cannot place is a toast with the reason, and the board is told nothing', async () => {
  // Given a server that finds no video with that stem.
  const landed = [];
  const r = rig(async () => 'unused');
  r.deps.putSidecar = async () => { throw new Error('no video with that name'); };

  // When the subtitle file is dropped alone.
  await importLoneSidecar({ name: 'clip.srt', type: '' }, { importing: r.deps.importing, toast: r.deps.toast, putSidecar: r.deps.putSidecar, landed: (src) => landed.push(src) });

  // Then the toast names the file and the reason, nothing was placed, and the count is released.
  assert.deepEqual(r.toasts, ["Couldn't add subtitles `clip.srt`: no video with that name"]);
  assert.deepEqual(landed, []);
  assert.equal(r.count(), 0);
});
