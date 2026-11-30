// Upload a dropped file into media/, de-duplicated by content hash. Pure I/O: no board
// knowledge, no item types.

// SHA-256 of the file's bytes as a lowercase hex string (WebCrypto).
export async function sha256(file) {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Store the file under media/ unless identical bytes are already there. De-dupe is
// best-effort: any failure in hashing or the lookup falls through to a plain upload.
export async function upload(file) {
  let existing = null;
  try {
    const hash = await sha256(file);
    const r = await fetch(`import?hash=${hash}`); // GET: lookup only, no body
    // 200 {"path": "media/…"} on a hit; 200 {"path": null} on a miss (not an error).
    if (r.ok) existing = (await r.json()).path || null;
  } catch { /* fall through to upload */ }
  if (existing) return existing;
  const r = await fetch(`import?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
  if (!r.ok) throw new Error(`import failed (${r.status})`);
  return (await r.json()).path; // "media/<name>"
}

// Copy a LOCAL file into media/ by its path. The browser cannot read an arbitrary path, so the
// server does the copy; a missing file, a directory, or a relative path is a non-OK reply.
export async function importByPath(path) {
  const r = await fetch(`import?path=${encodeURIComponent(path)}`, { method: 'POST' });
  if (!r.ok) throw new Error(`import by path failed (${r.status})`);
  return (await r.json()).path;
}

// Download a remote image into media/. Only an http(s) URL that replies with an image is
// accepted; anything else is a non-OK reply.
export async function importByUrl(url) {
  const r = await fetch(`import?url=${encodeURIComponent(url)}`, { method: 'POST' });
  if (!r.ok) throw new Error(`import by url failed (${r.status})`);
  return (await r.json()).path;
}
