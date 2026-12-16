// Upload a dropped file into pins/, de-duplicated by content hash. Pure I/O: no board
// knowledge, no item types.

// SHA-256 of the file's bytes as a lowercase hex string (WebCrypto).
export async function sha256(file) {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// What an import reply carries: the `pins/` path, the frame rate the server measured when
// the file is a video ffprobe could read (null otherwise, and for every non-video), and where
// that video's thumbnail sheet stands — `null` for every non-video, since only a video has one.
export const imported = (reply) => ({ path: reply.path, fps: reply.fps ?? null, strip: reply.strip ?? null });

// Store the file under pins/ unless identical bytes are already there. De-dupe is
// best-effort: any failure in hashing or the lookup falls through to a plain upload.
export async function upload(file) {
  let existing = null;
  try {
    const hash = await sha256(file);
    const r = await fetch(`import?hash=${hash}`); // GET: lookup only, no body
    // 200 {"path": "pins/…", "fps": …} on a hit; 200 {"path": null} on a miss (not an error).
    if (r.ok) { const hit = imported(await r.json()); if (hit.path) existing = hit; }
  } catch { /* fall through to upload */ }
  if (existing) return existing;
  const r = await fetch(`import?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
  if (!r.ok) throw new Error(`import failed (${r.status})`);
  return imported(await r.json()); // { path: "pins/<name>", fps }
}

// Write a dropped subtitle file as a video's sidecar: under the exact `<video>.srt` name
// in pins/, replacing whatever sat there — never as an item, and never under its own name.
// `video` is the video's pins path; `null` when the drop did not say which video, and the
// server finds the ONE video with the file's stem. Resolves `{ path }`, the sidecar's pins
// path. Rejects with the server's reason when there is no such video or several —
// "no video with that name", "several videos with that name" — so a toast can say why
// nothing was written. The de-dupe lookup is skipped: a sidecar's bytes are the user's
// choice and replace the file that is there, whatever it held.
//
// `deps` is { fetch } so the unit tests drive the request with a fake.
export async function uploadSidecar(file, video, { deps = {} } = {}) {
  const f = deps.fetch || fetch;
  const q = video ? `sidecar=${encodeURIComponent(video)}` : 'sidecar=';
  const r = await f(`import?${q}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
  if (!r.ok) {
    let reason = `import failed (${r.status})`;
    try { reason = (await r.json()).error || reason; } catch { /* not JSON: the status says it */ }
    throw new Error(reason);
  }
  return imported(await r.json());
}

// Copy a LOCAL file into pins/ by its path. The browser cannot read an arbitrary path, so the
// server does the copy; a missing file, a directory, or a relative path is a non-OK reply.
export async function importByPath(path) {
  const r = await fetch(`import?path=${encodeURIComponent(path)}`, { method: 'POST' });
  if (!r.ok) throw new Error(`import by path failed (${r.status})`);
  return imported(await r.json());
}

// How often the page asks the server whether a background job has finished — a capture, or a
// video's thumbnail sheet. A capture takes seconds to a minute and the server holds no long
// connection, so the client polls; a second is fine-grained enough that a 3-second capture
// still feels immediate, and a sheet render is faster than that.
export const POLL_MS = 1000;

// Download a remote image into pins/. Only an http(s) URL that replies with an image is
// accepted; anything else is a non-OK reply. An image has no frame rate; `fps` is null.
export async function importByUrl(url) {
  const r = await fetch(`import?url=${encodeURIComponent(url)}`, { method: 'POST' });
  if (!r.ok) throw new Error(`import by url failed (${r.status})`);
  return imported(await r.json());
}

// Ask the server where a video's thumbnail sheet stands, by `pins/` path, until it is settled.
// Resolves the sheet's geometry once it is `done`, and null when there is `none` — no ffmpeg,
// or a render that failed — so the caller stops asking. `running` waits one poll and asks
// again. The sheet is looked up by path and never by a job id, so a reload or a second drop
// of the same file learns it exactly as the first drop would.
//
// `deps` is { fetch, setTimeout } so the unit tests drive the poll without a clock.
export async function lookupStrip(path, { deps = {} } = {}) {
  const f = deps.fetch || fetch;
  const wait = deps.setTimeout || ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (;;) {
    const r = await f(`import?strip=${encodeURIComponent(path)}`);
    if (!r.ok) return null; // a refused lookup is no sheet; never a loop on an error
    const { strip } = await r.json();
    if (strip?.status === 'done') return strip;
    if (strip?.status !== 'running') return null;
    await wait(POLL_MS);
  }
}

// Ask the server where a video's subtitles stand, by `pins/` path, until they are settled.
// The FIRST ask is what starts an extraction of the file's embedded track, so a video mounted
// with no sidecar yet is not a miss — it is `running`. Resolves `{ status, path }` once the
// sidecar is `done`, and null when there is `none` — no track, no ffmpeg, an image track, or
// an extraction that failed — so the caller stops asking. `running` waits one poll and asks
// again. Looked up by path, never by a job id, for the sheet's reason: a reload and a second
// drop learn it exactly as the first drop would.
//
// `deps` is { fetch, setTimeout } so the unit tests drive the poll without a clock.
export async function lookupSubs(path, { deps = {} } = {}) {
  const f = deps.fetch || fetch;
  const wait = deps.setTimeout || ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (;;) {
    const r = await f(`import?subs=${encodeURIComponent(path)}`);
    if (!r.ok) return null; // a refused lookup is no sidecar; never a loop on an error
    const { subs } = await r.json();
    if (subs?.status === 'done') return subs;
    if (subs?.status !== 'running') return null;
    await wait(POLL_MS);
  }
}

// Fetch a web address through the server's capture job: the server decides what the URL is
// (a page to capture, a file to download) and this resolves once the file is in pins/.
// `name` is the exact pins/ file to write — a re-download passes the item's current file so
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
