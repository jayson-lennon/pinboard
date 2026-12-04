// Unit tests for importByJob: the client half of a capture job. A fake fetch answers the
// start and a scripted sequence of polls; a fake setTimeout resolves at once, so the poll
// loop runs without a clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imported, importByJob, importByPath, lookupStrip, lookupSubs, upload } from './upload.js';

const ok = (body) => ({ ok: true, status: 200, json: async () => body });

// A fetch that answers the POST with a job id and then each GET from `polls` in turn.
function fakeFetch(polls, calls = []) {
  return async (url, init) => {
    calls.push({ url, method: init?.method || 'GET' });
    if (init?.method === 'POST') return ok({ job: 'abc' });
    const next = polls.shift();
    if (next instanceof Error) throw next;
    return next;
  };
}

const deps = { setTimeout: () => Promise.resolve() };

test('a job that is done on the first poll resolves with the file', async () => {
  // Given a server that answers done at once
  const calls = [];
  const fetch = fakeFetch([ok({ status: 'done', path: 'media/P.html', kind: 'page', type: 'text/html' })], calls);
  // When the address is imported by job
  const r = await importByJob('https://example.com/p', { deps: { ...deps, fetch } });
  // Then the file is what the server named, and one poll was enough
  assert.deepEqual(r, { path: 'media/P.html', kind: 'page', type: 'text/html' });
  assert.equal(calls.filter((c) => c.method === 'GET').length, 1);
});

test('a running job is polled until it is done', async () => {
  // Given a server that says running twice, then done
  const fetch = fakeFetch([
    ok({ status: 'running' }),
    ok({ status: 'running' }),
    ok({ status: 'done', path: 'media/i.png', kind: 'file', type: 'image/png' }),
  ]);
  // When the address is imported by job
  const r = await importByJob('https://example.com/i.png', { deps: { ...deps, fetch } });
  // Then it resolves once done, with the file's kind and type
  assert.deepEqual(r, { path: 'media/i.png', kind: 'file', type: 'image/png' });
});

test('an error reply rejects with the server reason', async () => {
  // Given a server whose job failed
  const fetch = fakeFetch([ok({ status: 'error', error: 'single-file is not installed' })]);
  // When the address is imported by job
  // Then it rejects with that reason
  await assert.rejects(importByJob('https://example.com/x', { deps: { ...deps, fetch } }), /single-file is not installed/);
});

test('a job the server no longer knows is rejected, not polled forever', async () => {
  // Given a server that answers 404 on the poll (a restart lost the job)
  const fetch = fakeFetch([{ ok: false, status: 404 }]);
  // When the address is imported by job
  // Then it rejects at once
  await assert.rejects(importByJob('https://example.com/x', { deps: { ...deps, fetch } }), /lost/);
});

test('a refused start rejects with the status', async () => {
  // Given a server that refuses the URL (400: unsupported scheme)
  const fetch = async () => ({ ok: false, status: 400 });
  // When the address is imported by job
  // Then it rejects with the status and never polls
  await assert.rejects(importByJob('ftp://x', { deps: { ...deps, fetch } }), /400/);
});

test('the start posts the url and the job flag, and passes the name to overwrite', async () => {
  // Given a re-download that names the file to overwrite
  const calls = [];
  const fetch = fakeFetch([ok({ status: 'done', path: 'media/P.html', kind: 'page', type: 'text/html' })], calls);
  // When the address is imported by job with a name
  await importByJob('https://example.com/p?a=1', { name: 'P.html', deps: { ...deps, fetch } });
  // Then the POST carries the url, the job flag and the name
  const post = calls.find((c) => c.method === 'POST');
  assert.match(post.url, /^import\?url=https%3A%2F%2Fexample\.com%2Fp%3Fa%3D1&job=1&name=P\.html$/);
});

test('a first capture sends no name, so the server picks the file name', async () => {
  // Given a paste, which has no file yet
  const calls = [];
  const fetch = fakeFetch([ok({ status: 'done', path: 'media/P.html', kind: 'page', type: 'text/html' })], calls);
  // When the address is imported by job without a name
  await importByJob('https://example.com/p', { deps: { ...deps, fetch } });
  // Then the POST carries no name
  assert.equal(calls.find((c) => c.method === 'POST').url.includes('name='), false);
});

test('importByJob asks for scripts when told to', async () => {
  // Given a job that finishes at once
  const calls = [];
  const fetch = async (q) => { calls.push(q); return { ok: true, status: 200, json: async () => (calls.length === 1 ? { job: 'j' } : { status: 'done', path: 'media/p.html', kind: 'page', type: 'text/html' }) }; };
  // When a capture is started with scripts, and one without
  await importByJob('https://e/p', { scripts: true, deps: { fetch } });
  await importByJob('https://e/p', { deps: { fetch } });
  // Then only the first start carries the flag
  assert.match(calls[0], /&scripts=1$/);
  assert.doesNotMatch(calls[2], /scripts/);
});

// ---------- the import reply's shape: { path, fps } ----------

// Swap `fetchFn` in for the global for the duration of `run`, restoring it after: the three
// import functions read the global, and no test may leave a stub behind for the next one.
function withFetch(fetchFn, run) {
  const real = globalThis.fetch;
  globalThis.fetch = fetchFn;
  return run().finally(() => { globalThis.fetch = real; });
}

test('imported reads the path and the frame rate from a reply that has both', () => {
  // Given a reply for a video the server could probe
  // When it is read
  const r = imported({ path: 'media/clip.mp4', bytes: 7, fps: 29.97 });
  // Then both come through, and there is no sheet on a reply that names none
  assert.deepEqual(r, { path: 'media/clip.mp4', fps: 29.97, strip: null });
});

test('imported reads a missing frame rate as null', () => {
  // Given a reply with no fps (a non-video, or a video ffprobe could not read)
  // When it is read
  const r = imported({ path: 'media/song.mp3', bytes: 3 });
  // Then there is no rate and no sheet
  assert.deepEqual(r, { path: 'media/song.mp3', fps: null, strip: null });
});

test('imported carries the sheet the reply names, running or done', () => {
  // Given a reply for a video whose sheet render has just been started
  // When it is read
  const r = imported({ path: 'media/clip.mp4', strip: { status: 'running' } });
  // Then the sheet's status comes through untouched
  assert.deepEqual(r.strip, { status: 'running' });
});

test('lookupStrip resolves the geometry once the sheet is done', async () => {
  // Given a server that says running once, then done with the geometry
  const calls = [];
  let waits = 0;
  const fetch = async (url) => { calls.push(url); return ok({ strip: calls.length === 1 ? { status: 'running' } : { status: 'done', path: 'media/c.mp4-strip.jpg', cols: 10, rows: 2, interval: 500, count: 12, w: 160, h: 90 } }); };
  // When the sheet is looked up by media path
  const g = await lookupStrip('media/c.mp4', { deps: { fetch, setTimeout: () => { waits++; return Promise.resolve(); } } });
  // Then it resolves the geometry, after exactly one wait and by the media path
  assert.deepEqual(g, { status: 'done', path: 'media/c.mp4-strip.jpg', cols: 10, rows: 2, interval: 500, count: 12, w: 160, h: 90 });
  assert.equal(waits, 1);
  assert.deepEqual(calls, ['import?strip=media%2Fc.mp4', 'import?strip=media%2Fc.mp4']);
});

test('lookupStrip resolves null, with one request, when there is no sheet', async () => {
  // Given a server that says none — no ffmpeg, or a render that failed
  const calls = [];
  const fetch = async (url) => { calls.push(url); return ok({ strip: { status: 'none' } }); };
  // When the sheet is looked up
  const g = await lookupStrip('media/c.mp4', { deps: { fetch, setTimeout: () => { assert.fail('no wait for a none'); } } });
  // Then it is null, and the client stops asking
  assert.equal(g, null);
  assert.equal(calls.length, 1);
});

test('lookupStrip does not wait when the sheet is already done', async () => {
  // Given a server that answers done at once
  const fetch = async () => ok({ strip: { status: 'done', path: 'media/c.mp4-strip.jpg', cols: 10, rows: 1, interval: 500, count: 4, w: 160, h: 90 } });
  // When the sheet is looked up
  const g = await lookupStrip('media/c.mp4', { deps: { fetch, setTimeout: () => { assert.fail('no wait for a done'); } } });
  // Then it resolves the geometry without a single wait
  assert.equal(g.path, 'media/c.mp4-strip.jpg');
});

test('lookupStrip resolves null when the lookup itself is refused', async () => {
  // Given a server that refuses the lookup outright
  const fetch = async () => ({ ok: false, status: 500 });
  // When the sheet is looked up
  const g = await lookupStrip('media/c.mp4', { deps: { fetch, setTimeout: () => { assert.fail('no wait on an error'); } } });
  // Then it is null — a refused lookup is no sheet, never a loop on an error
  assert.equal(g, null);
});

test('lookupSubs resolves the sidecar path once the extraction is done', async () => {
  // Given a server that says running once — the first ask started the extraction — then done
  const calls = [];
  let waits = 0;
  const fetch = async (url) => { calls.push(url); return ok({ subs: calls.length === 1 ? { status: 'running' } : { status: 'done', path: 'media/c.mp4.srt' } }); };
  // When the subtitles are looked up by media path
  const s = await lookupSubs('media/c.mp4', { deps: { fetch, setTimeout: () => { waits++; return Promise.resolve(); } } });
  // Then it resolves the sidecar's path, after exactly one wait and by the media path
  assert.deepEqual(s, { status: 'done', path: 'media/c.mp4.srt' });
  assert.equal(waits, 1);
  assert.deepEqual(calls, ['import?subs=media%2Fc.mp4', 'import?subs=media%2Fc.mp4']);
});

test('lookupSubs resolves null, with one request, when there are no subtitles', async () => {
  // Given a server that says none — no track, no ffmpeg, or an extraction that failed
  const calls = [];
  const fetch = async (url) => { calls.push(url); return ok({ subs: { status: 'none' } }); };
  // When the subtitles are looked up
  const s = await lookupSubs('media/c.mp4', { deps: { fetch, setTimeout: () => { assert.fail('no wait for a none'); } } });
  // Then it is null, and the client stops asking
  assert.equal(s, null);
  assert.equal(calls.length, 1);
});

test('lookupSubs does not wait when the sidecar is already there', async () => {
  // Given a server that answers done at once — a sidecar already on disk
  const fetch = async () => ok({ subs: { status: 'done', path: 'media/c.mp4.vtt' } });
  // When the subtitles are looked up
  const s = await lookupSubs('media/c.mp4', { deps: { fetch, setTimeout: () => { assert.fail('no wait for a done'); } } });
  // Then it resolves the path without a single wait, under whatever name the sidecar has
  assert.equal(s.path, 'media/c.mp4.vtt');
});

test('lookupSubs resolves null when the lookup itself is refused', async () => {
  // Given a server that refuses the lookup outright
  const fetch = async () => ({ ok: false, status: 500 });
  // When the subtitles are looked up
  const s = await lookupSubs('media/c.mp4', { deps: { fetch, setTimeout: () => { assert.fail('no wait on an error'); } } });
  // Then it is null — a refused lookup is no sidecar, never a loop on an error
  assert.equal(s, null);
});

const emptyVideo = { name: 'clip.mp4', arrayBuffer: async () => new ArrayBuffer(0) };

test('upload answers a miss then an upload with the path and the rate', async () => {
  // Given a server that misses the hash lookup and then answers the upload with a rate
  const replies = [ok({ path: null }), ok({ path: 'media/clip.mp4', bytes: 7, fps: 25 })];
  // When a video file is uploaded
  const r = await withFetch(async () => replies.shift(), () => upload(emptyVideo));
  // Then the result is the uploaded path with its rate
  assert.deepEqual(r, { path: 'media/clip.mp4', fps: 25, strip: null });
});

test('upload answers a de-dupe hit with the lookup reply, rate included', async () => {
  // Given a server whose hash lookup hits: the same bytes are already in media/
  const calls = [];
  const fetchFn = async (url, init) => { calls.push(init?.method || 'GET'); return ok({ path: 'media/clip.mp4', fps: 29.97 }); };
  // When the same file is uploaded again
  const r = await withFetch(fetchFn, () => upload(emptyVideo));
  // Then no bytes were posted, and the hit carried the rate
  assert.deepEqual(r, { path: 'media/clip.mp4', fps: 29.97, strip: null });
  assert.deepEqual(calls, ['GET']);
});

test('importByPath returns the copied path and its rate', async () => {
  // Given a server that copied a video in by its path and probed it
  // When the path is imported
  const r = await withFetch(async () => ok({ path: 'media/clip.webm', bytes: 9, fps: 24 }), () => importByPath('/tmp/clip.webm'));
  // Then the result carries both
  assert.deepEqual(r, { path: 'media/clip.webm', fps: 24, strip: null });
});
