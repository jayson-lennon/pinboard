// Shared helpers for item views. Every view returns { el, destroy } where `el` is
// the content element. A view must never throw because of a bad file — it renders
// a placeholder instead (Decision Rules).

export const TYPE_LABEL = { pdf: 'PDF', image: 'Image', video: 'Video', audio: 'Audio', html: 'HTML', markdown: 'Markdown', text: 'Text', link: 'Link', label: 'Label', card: 'Card' };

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

// The key that finishes a text edit session and hands the keyboard back to the board.
// A label's and a card row's editor are both terminated by it, so the predicate lives here
// rather than in either type. Ctrl only: `Meta+Enter` is not the same gesture, and a plain
// `Enter` is a newline. Pure, so the unit tier drives it.
export function isSubmitKey(e) {
  if (!e || e.key !== 'Enter') return false;
  return e.ctrlKey === true && e.metaKey !== true;
}

// Does this item's `src` name a file in the project rather than an address? Every imported
// file is copied into pins/ and referenced by a relative path; a link item's `src` is the
// URL itself. The board asks this before it names a file (the filename chip), so a link
// never grows a chip that reads like a file name. The scheme test is the same line
// pinsUrl draws between a pins path and a URL.
export function isFileSrc(src) {
  if (!src || typeof src !== 'string') return false;
  return !/^(https?:|data:|blob:)/i.test(src);
}

// Resolve a pins path relative to the app root, percent-encoding each segment.
export function pinsUrl(src) {
  if (!src) return '';
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  return src.split('/').map(encodeURIComponent).join('/');
}

// Fire-and-forget existence check; calls cb(false) on 404 / network error.
export function fileExists(src, cb) {
  if (!src) { cb(false); return; }
  fetch(pinsUrl(src), { method: 'HEAD', cache: 'no-store' })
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
    const r = await fetch(pinsUrl(src), { cache: 'no-store' });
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
    img.src = pinsUrl(src);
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

// The three values a PDF's colour choice takes. `inherit` means "whatever the board's theme
// mode is"; `light` and `dark` force that mode for the one PDF. The order is the cycle's:
// the toolbar's mode button goes light → dark → system, so from inherit one click gives the
// light page (the fix for an image-heavy PDF on a dark board), the next dark, the next back.
export const COLORS = Object.freeze(['inherit', 'light', 'dark']);

// ---------- the item control bar ----------
// The row above an item at its top-right is a generic surface: the board draws it, and what
// it holds is declared HERE, on the type's contract, as data — so the board never names a
// type and never builds a type's DOM. A control is one of four kinds, each a plain object:
//
//   action   { verb, glyph, label, title, when }   a 16px glyph button; `verb` names a host
//                                                   cell the board calls with the item
//   checkbox { field, label, title, when, disabled } a checkbox over an item field; absent
//                                                   means unticked (the field is deleted)
//   status   { id, when }                           the spinner: shown by its `when` alone
//   cycle    { field, values, glyphs, label, title } a glyph button that advances `field`
//                                                   one step through `values`
//
// `when(it)` (optional) says whether the control applies to this item at all — a re-download
// needs an address. `label`/`title` are strings or functions of the item. Everything here is
// pure: predicates and strings, no DOM.

// What a type that can be captured from a web address offers: a spinner while its capture
// runs, and — on an item that remembers its address — a re-download button and the
// `scripts` checkbox for the next capture. While a capture runs both controls stay in
// place but are disabled: the bar keeps its shape through the spin, and the user's scripts
// choice stays readable rather than vanishing and reappearing.
export const CAPTURE_CONTROLS = Object.freeze([
  { kind: 'action', id: 'redo', verb: 'capture', glyph: '\u{21BB}\u{FE0E}', label: 'Download again from the web address', title: 'Download again', when: (it) => !!it.url, disabled: (it) => it.capturing === true },
  { kind: 'checkbox', id: 'scripts', field: 'scripts', label: 'scripts', title: 'Keep the page\'s scripts in the capture (otherwise they are blocked and stripped)', when: (it) => !!it.url, disabled: (it) => it.capturing === true },
  { kind: 'status', id: 'capture', when: (it) => it.capturing === true },
]);
