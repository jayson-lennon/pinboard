// Upload a dropped file into media/, de-duplicated by content hash. Pure I/O: no board
// knowledge, no item types.

// SHA-256 of the file's bytes as a lowercase hex string (WebCrypto).
export async function sha256(file) {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// What an import reply carries: the `media/` path, and the frame rate the server measured
// when the file is a video ffprobe could read (null otherwise, and for every non-video).
export const imported = (reply) => ({ path: reply.path, fps: reply.fps ?? null });

// Store the file under media/ unless identical bytes are already there. De-dupe is
// best-effort: any failure in hashing or the lookup falls through to a plain upload.
export async function upload(file) {
  let existing = null;
  try {
    const hash = await sha256(file);
    const r = await fetch(`import?hash=${hash}`); // GET: lookup only, no body
    // 200 {"path": "media/…", "fps": …} on a hit; 200 {"path": null} on a miss (not an error).
    if (r.ok) { const hit = imported(await r.json()); if (hit.path) existing = hit; }
  } catch { /* fall through to upload */ }
  if (existing) return existing;
  const r = await fetch(`import?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
  if (!r.ok) throw new Error(`import failed (${r.status})`);
  return imported(await r.json()); // { path: "media/<name>", fps }
}

// Copy a LOCAL file into media/ by its path. The browser cannot read an arbitrary path, so the
// server does the copy; a missing file, a directory, or a relative path is a non-OK reply.
export async function importByPath(path) {
  const r = await fetch(`import?path=${encodeURIComponent(path)}`, { method: 'POST' });
  if (!r.ok) throw new Error(`import by path failed (${r.status})`);
  return imported(await r.json());
}

// Download a remote image into media/. Only an http(s) URL that replies with an image is
// accepted; anything else is a non-OK reply. An image has no frame rate; `fps` is null.
export async function importByUrl(url) {
  const r = await fetch(`import?url=${encodeURIComponent(url)}`, { method: 'POST' });
  if (!r.ok) throw new Error(`import by url failed (${r.status})`);
  return imported(await r.json());
}

// How often the page asks the server whether a capture job has finished. A capture takes
// seconds to a minute and the stdlib server holds no long connection, so the client polls;
// a second is fine-grained enough that a 3-second capture still feels immediate.
export const POLL_MS = 1000;

// Fetch a web address through the server's capture job: the server decides what the URL is
// (a page to capture, a file to download) and this resolves once the file is in media/.
// `name` is the exact media/ file to write — a re-download passes the item's current file so
// the server overwrites it where it stands. Resolves { path, kind, type }; rejects with the
// server's reason when the job fails, and with the HTTP status when the start is refused.
//
// `deps` is { fetch, setTimeout } so the unit tests drive the poll without a clock.
export async function importByJob(url, { name, scripts, deps = {} } = {}) {
  const f = deps.fetch || fetch;
  const wait = deps.setTimeout || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let q = `import?url=${encodeURIComponent(url)}&job=1`;
  if (name) q += `&name=${encodeURIComponent(name)}`;
  if (scripts) q += '&scripts=1';
  const r = await f(q, { method: 'POST' });
  if (!r.ok) throw new Error(`import failed (${r.status})`);
  const { job } = await r.json();
  for (;;) {
    const p = await f(`import?job=${encodeURIComponent(job)}`);
    if (p.status === 404) throw new Error('capture job was lost');
    if (!p.ok) throw new Error(`import failed (${p.status})`);
    const reply = await p.json();
    if (reply.status === 'done') return { path: reply.path, kind: reply.kind, type: reply.type };
    if (reply.status === 'error') throw new Error(reply.error || 'capture failed');
    await wait(POLL_MS);
  }
}
