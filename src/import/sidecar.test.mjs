// Unit tests for the drop partition: which dropped files are items, which are a type's
// sidecar, and which video each sidecar pairs with. Pure — no DOM, no uploader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partitionDrop, stemOf } from './sidecar.js';

const f = (name) => ({ name, type: '' });
// The plan as one readable line: `item b.mkv`, `sidecar a.srt→b.mkv`, `lone x.vtt`.
const plan = (files) => partitionDrop(files.map(f)).map((e) => (e.kind === 'sidecar' ? `${e.kind} ${e.file.name}→${e.video.file.name}` : `${e.kind} ${e.file.name}`));

test('a video and a same-stem subtitle file pair, and the sidecar precedes its video', () => {
  // Given a drop of a video and a subtitle file with the same stem.
  // When the drop is partitioned.
  const out = plan(['movie.mkv', 'movie.srt']);

  // Then the sidecar is paired with the video, and comes first so it lands in pins/ before the video mounts.
  assert.deepEqual(out, ['sidecar movie.srt→movie.mkv', 'item movie.mkv']);
});

test('pairing is case-insensitive on both sides', () => {
  // Given `Movie.mkv` and `movie.SRT`.
  // When the drop is partitioned.
  const out = plan(['Movie.mkv', 'movie.SRT']);

  // Then they pair.
  assert.deepEqual(out, ['sidecar movie.SRT→Movie.mkv', 'item Movie.mkv']);
});

test('a language-tagged subtitle file does not pair with the untagged video', () => {
  // Given `movie.mkv` and `movie.en.srt`.
  // When the drop is partitioned.
  const out = plan(['movie.mkv', 'movie.en.srt']);

  // Then the subtitle file is lone: `movie.en` is not `movie`.
  assert.deepEqual(out, ['item movie.mkv', 'lone movie.en.srt']);
});

test('a subtitle file whose stem matches no video in the drop is lone', () => {
  // Given a video and an unrelated subtitle file.
  // When the drop is partitioned.
  const out = plan(['movie.mkv', 'other.vtt']);

  // Then the subtitle file is lone, and the video imports on its own.
  assert.deepEqual(out, ['item movie.mkv', 'lone other.vtt']);
});

test('a subtitle file is never an item, whatever its extension', () => {
  // Given a drop of only a subtitle file.
  // When the drop is partitioned.
  const out = plan(['movie.srt']);

  // Then it is lone, and there is no item for it.
  assert.deepEqual(out, ['lone movie.srt']);
});

test('two videos of one stem in the drop leave the sidecar lone rather than guessing', () => {
  // Given `movie.mkv`, `movie.mp4`, and `movie.srt` in one drop.
  // When the drop is partitioned.
  const out = plan(['movie.mkv', 'movie.mp4', 'movie.srt']);

  // Then no pairing is made: the server is asked by stem and will refuse with "several".
  assert.deepEqual(out, ['item movie.mkv', 'item movie.mp4', 'lone movie.srt']);
});

test('two sidecars of one stem in the drop leave both lone rather than choosing', () => {
  // Given `movie.srt` and `movie.vtt` with `movie.mkv`.
  // When the drop is partitioned.
  const out = plan(['movie.srt', 'movie.vtt', 'movie.mkv']);

  // Then neither is paired: the first to reach the server would be written and the other refused by name, which is a guess.
  assert.deepEqual(out, ['item movie.mkv', 'lone movie.srt', 'lone movie.vtt']);
});

test('a non-video item with the same stem does not take a sidecar', () => {
  // Given `movie.md` and `movie.srt`.
  // When the drop is partitioned.
  const out = plan(['movie.md', 'movie.srt']);

  // Then the subtitle file is lone: a sidecar pairs only with an item of the type that declared it.
  assert.deepEqual(out, ['item movie.md', 'lone movie.srt']);
});

test('two videos each take their own sidecar, in drop order', () => {
  // Given two video/sidecar pairs.
  // When the drop is partitioned.
  const out = plan(['a.mkv', 'b.mp4', 'a.srt', 'b.vtt']);

  // Then each sidecar precedes its own video, and the items keep their drop order.
  assert.deepEqual(out, ['sidecar a.srt→a.mkv', 'item a.mkv', 'sidecar b.vtt→b.mp4', 'item b.mp4']);
});

test('a file no type wants is dropped from the plan, as before', () => {
  // Given a drop with an unrecognised file among real ones.
  // When the drop is partitioned.
  const out = plan(['movie.mkv', 'thing.zzz', 'movie.srt']);

  // Then the unrecognised file is not in the plan at all.
  assert.deepEqual(out, ['sidecar movie.srt→movie.mkv', 'item movie.mkv']);
});

test('stemOf: the name up to the last dot, lowercased', () => {
  // Given names.
  // When reading their stems.
  // Then it is the part before the last dot, lowercased, or null with no extension.
  assert.equal(stemOf('Movie.MKV'), 'movie');
  assert.equal(stemOf('a.b.srt'), 'a.b');
  assert.equal(stemOf('noext'), null);
  assert.equal(stemOf('.srt'), null);
});
