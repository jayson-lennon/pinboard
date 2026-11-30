// Import files: POST each to /import (copied into media/), then describe the item to create.
import { pageSize } from './items/pdf.js';
import { initialSize } from './items/image.js';
import { loadImage } from './items/common.js';
import { isTextFile, textExtensions } from './items/text.js';

// Extension → item type. Order matters where tables overlap: `.md` is in both the markdown
// and the text (fence-language) tables, and the FIRST match wins, so markdown comes first.
const EXT = {
  pdf: ['pdf'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp'],
  video: ['mp4', 'webm', 'mov', 'm4v', 'ogv'],
  html: ['html', 'htm'],
  markdown: ['md', 'markdown'],
  // Every code / JSON / config extension that has a grammar, plus plain .txt/.log/.text.
  text: textExtensions(),
};

export function typeForFile(file) {
  const name = file.name || '';
  const ext = (name.split('.').pop() || '').toLowerCase();
  // Files with no useful extension: known by name (Dockerfile, Makefile).
  if (!name.includes('.') && isTextFile(name)) return 'text';
  for (const [type, exts] of Object.entries(EXT)) if (exts.includes(ext)) return type;
  if (file.type === 'application/pdf') return 'pdf';
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (file.type === 'text/html') return 'html';
  // A browser-reported "text/plain" with an unknown extension is NOT imported: it could
  // be anything, and an unknown file should be ignored rather than guessed at.
  return null;
}

// SHA-256 of the file's bytes as a lowercase hex string (WebCrypto).
async function sha256(file) {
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

// Returns an array of item records (without x/y) for the files that imported OK.
export async function importFiles(files) {
  const out = [];
  for (const file of files) {
    const type = typeForFile(file);
    if (!type) continue;
    let src;
    try { src = await upload(file); } catch { continue; }
    let size = { w: 480, h: 320 };
    if (type === 'pdf') { const p = await pageSize(src); size = { w: p.w, h: p.h }; }
    else if (type === 'image') {
      const img = await loadImage(src);
      size = initialSize(img?.naturalWidth, img?.naturalHeight);
    } else if (type === 'video') size = { w: 640, h: 360 };
    else if (type === 'html') size = { w: 960, h: 640 };
    else if (type === 'markdown') size = { w: 640, h: 800 };
    else if (type === 'text') size = { w: 720, h: 540 };
    const item = { id: undefined, type, src, x: 0, y: 0, w: size.w, h: size.h, rotation: 0 };
    if (type === 'pdf') item.page = 1;
    if (type === 'video') { item.start = 0; item.end = null; }
    out.push(item);
  }
  return out;
}
