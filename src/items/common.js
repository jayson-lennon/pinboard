// Shared helpers for item views. Every view returns { el, destroy } where `el` is
// the content element. A view must never throw because of a bad file — it renders
// a placeholder instead (Decision Rules).

export const TYPE_LABEL = { pdf: 'PDF', image: 'Image', video: 'Video', html: 'HTML' };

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

// Decode an image with a promise that resolves to the <img> or null.
export function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = mediaUrl(src);
  });
}
