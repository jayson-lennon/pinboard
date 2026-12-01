// Unit tests for the capture flow (capture.js): an item placed from a web address is fetched
// through the server's job and rewritten in place. Fakes stand in for the job, the type's
// create, and the host's emit/toast/warn; no DOM, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItem } from '../core/state.js';
import { startCapture, hostOf, fileOf } from './capture.js';

// A link item as the import slice places one.
const link = (src = 'https://example.com/page') => normalizeItem({ type: 'link', src, x: 120, y: 80, w: 300, h: 60, rotation: 0 });

// The flow's dependencies, recorded.
function rig(job) {
  const log = { emits: 0, toasts: [], warns: [], jobArgs: [], created: [] };
  const deps = {
    job: async (url, opts) => { log.jobArgs.push({ url, opts }); return job(url, opts); },
    create: async (type, src) => { log.created.push({ type, src }); return type === 'pdf' ? { w: 612, h: 792 } : { w: 960, h: 640 }; },
    emit: () => { log.emits++; },
    toast: (m) => log.toasts.push(m),
    warn: (e) => log.warns.push(e),
  };
  return { deps, log };
}

test('a page capture turns the link into an html item showing the file', async () => {
  // Given a link placed on the board, and a server that captured the page
  const it = link();
  const { deps, log } = rig(async () => ({ path: 'media/Page.html', kind: 'page', type: 'text/html' }));
  // When the capture runs
  const ok = await startCapture(it, 'https://example.com/page', deps);
  // Then the item is an html item whose src is the file, at its type's size
  assert.equal(ok, true);
  assert.equal(it.type, 'html');
  assert.equal(it.src, 'media/Page.html');
  assert.deepEqual({ w: it.w, h: it.h }, { w: 960, h: 640 });
  // And the size came from the type's create, by name
  assert.deepEqual(log.created, [{ type: 'html', src: 'media/Page.html' }]);
});

test('a capture keeps the id and the corner and remembers the address', async () => {
  // Given a link at a corner
  const it = link();
  const { id, x, y } = it;
  const { deps } = rig(async () => ({ path: 'media/Page.html', kind: 'page', type: 'text/html' }));
  // When the capture runs
  await startCapture(it, 'https://example.com/page', deps);
  // Then the id and corner are untouched, and the url is kept for a re-download
  assert.equal(it.id, id);
  assert.equal(it.x, x);
  assert.equal(it.y, y);
  assert.equal(it.url, 'https://example.com/page');
});

test('while the job runs the item is marked capturing and the board is told', async () => {
  // Given a job that has not answered yet
  let release;
  const { deps, log } = rig(() => new Promise((r) => { release = r; }));
  const it = link();
  // When the capture starts
  const p = startCapture(it, 'https://example.com/page', deps);
  // Then the item is capturing and one change was emitted before any answer
  assert.equal(it.capturing, true);
  assert.equal(log.emits, 1);
  release({ path: 'media/Page.html', kind: 'page', type: 'text/html' });
  await p;
  // And the flag is gone once it is done
  assert.equal(it.capturing, false);
});

test('a second capture on the same item while one runs does nothing', async () => {
  // Given a capture in flight
  let release;
  const { deps, log } = rig(() => new Promise((r) => { release = r; }));
  const it = link();
  const first = startCapture(it, 'https://example.com/page', deps);
  // When a second capture is asked for the same item
  const second = await startCapture(it, 'https://example.com/page', deps);
  // Then it is refused, and only one job was ever started
  assert.equal(second, false);
  assert.equal(log.jobArgs.length, 1);
  release({ path: 'media/Page.html', kind: 'page', type: 'text/html' });
  await first;
});

test('a failed capture leaves the link, toasts the host, and warns once', async () => {
  // Given a link, and a server whose job fails
  const it = link();
  const { deps, log } = rig(async () => { throw new Error('single-file is not installed'); });
  // When the capture runs
  const ok = await startCapture(it, 'https://example.com/page', deps);
  // Then the item is still a link, not capturing, and nothing was converted
  assert.equal(ok, false);
  assert.equal(it.type, 'link');
  assert.equal(it.src, 'https://example.com/page');
  assert.equal(it.capturing, false);
  assert.equal(it.url, undefined);
  // And the failure is one toast naming the host and one warn carrying the reason
  assert.deepEqual(log.toasts, ['Could not capture example.com']);
  assert.equal(log.warns.length, 1);
  assert.match(String(log.warns[0]?.message || log.warns[0]), /not installed/);
});

test('a file reply turns the link into that file type at its create size', async () => {
  // Given a link, and a server that found a PDF at the address
  const it = link('https://example.com/doc');
  const { deps } = rig(async () => ({ path: 'media/doc.pdf', kind: 'file', type: 'application/pdf' }));
  // When the capture runs
  await startCapture(it, 'https://example.com/doc', deps);
  // Then the item is a pdf item, sized by the pdf type's create
  assert.equal(it.type, 'pdf');
  assert.equal(it.src, 'media/doc.pdf');
  assert.deepEqual({ w: it.w, h: it.h }, { w: 612, h: 792 });
});

test('a file type the registry does not know is a failed capture', async () => {
  // Given a server that reports a content type no item type handles
  const it = link();
  const { deps, log } = rig(async () => ({ path: 'media/x.xyz', kind: 'file', type: 'chemical/x-pdb' }));
  // When the capture runs
  const ok = await startCapture(it, 'https://example.com/x', deps);
  // Then the link stays and the toast names the host
  assert.equal(ok, false);
  assert.equal(it.type, 'link');
  assert.deepEqual(log.toasts, ['Could not capture example.com']);
});

test('a re-download names the item file so the server overwrites it', async () => {
  // Given an html item that already has its file
  const it = normalizeItem({ type: 'html', src: 'media/Page.html', url: 'https://example.com/page', x: 0, y: 0, w: 960, h: 640, rotation: 0 });
  const { deps, log } = rig(async () => ({ path: 'media/Page.html', kind: 'page', type: 'text/html' }));
  // When the capture runs
  await startCapture(it, 'https://example.com/page', deps);
  // Then the job was asked to write that exact file
  assert.deepEqual(log.jobArgs, [{ url: 'https://example.com/page', opts: { name: 'Page.html', scripts: false } }]);
  // And the item is unchanged in shape
  assert.equal(it.src, 'media/Page.html');
  assert.equal(it.type, 'html');
});

test('a first capture names no file, so the server picks the name', async () => {
  // Given a link with no file yet
  const { deps, log } = rig(async () => ({ path: 'media/Page.html', kind: 'page', type: 'text/html' }));
  // When the capture runs
  await startCapture(link(), 'https://example.com/page', deps);
  // Then the job was asked with no name
  assert.deepEqual(log.jobArgs[0].opts, { name: undefined, scripts: false });
});

test('a create that fails still converts, at the type default size', async () => {
  // Given a type whose create throws (a file it cannot read)
  const it = link();
  const { deps } = rig(async () => ({ path: 'media/Page.html', kind: 'page', type: 'text/html' }));
  deps.create = async () => { throw new Error('cannot read'); };
  // When the capture runs
  await startCapture(it, 'https://example.com/page', deps);
  // Then the item is converted anyway, at the html type's default
  assert.equal(it.type, 'html');
  assert.deepEqual({ w: it.w, h: it.h }, { w: 960, h: 640 });
});

test('hostOf is the host of the address, or the string itself', () => {
  // Given addresses
  // When the host is read
  // Then it is host[:port], and junk comes back as given
  assert.equal(hostOf('https://example.com/a?b=1'), 'example.com');
  assert.equal(hostOf('http://127.0.0.1:8766/page'), '127.0.0.1:8766');
  assert.equal(hostOf('not a url'), 'not a url');
});

test('fileOf is the media/ file name, and nothing for a URL src', () => {
  // Given items
  // When the file name is read
  // Then a media path yields its name and a URL yields none
  assert.equal(fileOf({ src: 'media/Page.html' }), 'Page.html');
  assert.equal(fileOf({ src: 'https://example.com/page' }), undefined);
  assert.equal(fileOf({ src: '' }), undefined);
});

test('a ticked scripts box is sent with the capture and survives the conversion', async () => {
  // Given a link whose scripts box was ticked before its capture
  const it = link();
  it.scripts = true;
  const { deps, log } = rig(async () => ({ path: 'media/Page.html', kind: 'page', type: 'text/html' }));
  // When the capture runs
  await startCapture(it, 'https://example.com/page', deps);
  // Then the job was asked to keep scripts, and the html item still carries the tick
  assert.equal(log.jobArgs[0].opts.scripts, true);
  assert.equal(it.type, 'html');
  assert.equal(it.scripts, true);
});

test('an unticked scripts box sends no flag', async () => {
  // Given a link with the box unticked (the default: no field at all)
  const { deps, log } = rig(async () => ({ path: 'media/Page.html', kind: 'page', type: 'text/html' }));
  // When the capture runs
  await startCapture(link(), 'https://example.com/page', deps);
  // Then the job is told scripts: false, and nothing is written to the item
  assert.equal(log.jobArgs[0].opts.scripts, false);
  assert.equal('scripts' in link(), false);
});
