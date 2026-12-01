// Shared helpers for item views. Every view returns { el, destroy } where `el` is
// the content element. A view must never throw because of a bad file — it renders
// a placeholder instead (Decision Rules).

export const TYPE_LABEL = { pdf: 'PDF', image: 'Image', video: 'Video', html: 'HTML', markdown: 'Markdown', text: 'Text', link: 'Link', note: 'Note' };

export function placeholder(item, title, hint = '') {
  const el = document.createElement('div');
  el.className = 'item-placeholder';
  const t = document.createElement('strong');
  t.textContent = title || TYPE_LABEL[item.type] || 'Item';
  const f = document.createElement('span');
  f.className = 'ph-file';
  f.textContent = item.src || '(no file)';
  el.append(t, f);
  if (hint) {
    const h = document.createElement('span');
    h.className = 'ph-hint';
    h.textContent = hint;
    el.appendChild(h);
  }
  const open = document.createElement('a');
  open.className = 'ph-open';
  open.href = item.src || '#';
  open.target = '_blank';
  open.rel = 'noopener';
  open.textContent = 'Open externally';
  open.addEventListener('click', (e) => e.stopPropagation());
  el.appendChild(open);
  return el;
}

// Does this item's `src` name a file in the project rather than an address? Every imported
// file is copied into media/ and referenced by a relative path; a link item's `src` is the
// URL itself. The board asks this before it names a file (the filename chip), so a link
// never grows a chip that reads like a file name. The scheme test is the same line
// mediaUrl draws between a media path and a URL.
export function isFileSrc(src) {
  if (!src || typeof src !== 'string') return false;
  return !/^(https?:|data:|blob:)/i.test(src);
}

// Resolve a media path relative to the app root, percent-encoding each segment.
export function mediaUrl(src) {
  if (!src) return '';
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  return src.split('/').map(encodeURIComponent).join('/');
}

// Fire-and-forget existence check; calls cb(false) on 404 / network error.
export function fileExists(src, cb) {
  if (!src) { cb(false); return; }
  fetch(mediaUrl(src), { method: 'HEAD', cache: 'no-store' })
    .then((r) => cb(r.ok))
    .catch(() => cb(false));
}

// Decode raw bytes as UTF-8 text, or null when they are not valid UTF-8. The decoder is
// `fatal`, so a Latin-1 file (or any binary) is REJECTED instead of silently becoming
// U+FFFD replacement characters. A leading byte-order mark is stripped. Pure: no I/O.
export function decodeText(bytes) {
  if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) return null;
  try {
    let text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return text;
  } catch {
    return null;
  }
}

// Read a media file as text. Resolves to its contents (UTF-8, BOM stripped) or null when
// the file is missing, unreadable, or not valid UTF-8 — the caller renders a placeholder.
export async function fetchText(src) {
  if (!src) return null;
  try {
    const r = await fetch(mediaUrl(src), { cache: 'no-store' });
    if (!r.ok) return null;
    return decodeText(await r.arrayBuffer());
  } catch {
    return null;
  }
}

// Decode an image with a promise that resolves to the <img> or null.
export function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = mediaUrl(src);
  });
}

// ---------- captured-from-a-URL items ----------
// A type whose items can be fetched from a web address — the link (while the capture runs,
// and when it fails), and every file type a capture can turn into — composes these into its
// contract. The field is persisted; `capturing` is not (the model's serialize emits only
// the fields a type names, so a transient flag is dropped on its own).
export const CAPTURE_FIELDS = {
  // The web address the item came from, kept so the chip row can offer a re-download.
  // Read strictly: junk loads as "no address", which hides the button rather than firing a
  // capture at a garbage URL.
  normalize: (it) => (typeof it?.url === 'string' && it.url ? { url: it.url } : {}),
  // Written only when set, so a board saved before the field existed stays byte-identical.
  serialize: (it) => (it.url ? { url: it.url } : {}),
  // The item's own choice to keep the page's scripts in its capture. Absent means blocked,
  // the default, so only a ticked box is written. A setting, not content: ticking it is not
  // an undo step.
  normalizeScripts: (it) => (it?.scripts === true ? { scripts: true } : {}),
  serializeScripts: (it) => (it.scripts === true ? { scripts: true } : {}),
  // A duplicate has no running capture of its own: the job belongs to the original. Nor a
  // reload history: its view mounts fresh, so the count would only read as "stale".
  copy: (item) => { const c = { ...item }; delete c.capturing; delete c.reloads; return c; },
};

// Compose a type's own field functions with the capture field: the type's keys first (the
// on-disk order a board already has), then `url`. `own` may omit any of the three.
export function withCaptureFields(own = {}) {
  const ownNormalize = own.normalize || (() => ({}));
  const ownSerialize = own.serialize || (() => ({}));
  const ownCopy = own.copy || ((item) => item);
  return {
    normalize: (it, hl) => ({ ...ownNormalize(it, hl), ...CAPTURE_FIELDS.normalize(it), ...CAPTURE_FIELDS.normalizeScripts(it) }),
    serialize: (it) => ({ ...ownSerialize(it), ...CAPTURE_FIELDS.serialize(it), ...CAPTURE_FIELDS.serializeScripts(it) }),
    copy: (item) => CAPTURE_FIELDS.copy(ownCopy(item)),
  };
}

// What a type offers in the capture bar (the row above the item, at its top-right), declared
// on the contract so the board never names a type: a spinner while the item's capture runs,
// and — on an item that remembers its address — a re-download button and the `scripts`
// checkbox for it. Each is a predicate over the item; the board applies them.
export const CAPTURE_CHIP = { capture: { spinner: (it) => it.capturing === true, redo: (it) => !!it.url } };
