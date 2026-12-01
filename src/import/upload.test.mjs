// Unit tests for importByJob: the client half of a capture job. A fake fetch answers the
// start and a scripted sequence of polls; a fake setTimeout resolves at once, so the poll
// loop runs without a clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importByJob } from './upload.js';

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
