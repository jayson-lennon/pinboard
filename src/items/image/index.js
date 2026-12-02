// Image item. Reports its file's natural aspect so a proportional resize can lock to it
// (and a Ctrl-then-release drag can put a stretched box back to the file's shape). The box
// itself is whatever the user last sized it to; it is never corrected on mount, so a
// deliberate stretch survives a reload.
//
// The contract half (type, extensions, mime, initialSize, normalize, serialize) is pure and
// safe to import in Node. `mount` is the only export that touches the DOM.
import { loadImage, mediaUrl, placeholder, withCaptureFields, CAPTURE_CONTROLS } from '../common.js';

export const type = 'image';
export const extensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp'];
export const keys = [];

export const mime = (file) => !!file?.type?.startsWith('image/');

// An image's own fields are only the capture field (`url`, when it was fetched from that
// address by a pasted link or a re-download).
const fields = withCaptureFields();
export const normalize = fields.normalize;
export const serialize = fields.serialize;
export const copy = fields.copy;
export const controls = CAPTURE_CONTROLS;

// Initial size for a dropped image: fit inside a 640×480 box.
export function initialSize(naturalWidth, naturalHeight) {
  const w = naturalWidth || 640, h = naturalHeight || 480;
  const k = Math.min(1, 640 / w, 480 / h);
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

// A new item of this type from an imported file: the image is loaded once to read its
// natural size. A file that fails to load gets the fallback size, not an error.
export async function create(src) {
  const img = await loadImage(src);
  return initialSize(img?.naturalWidth, img?.naturalHeight);
}

// The first <img src="…"> address in pasted HTML that is an http(s) URL, or null. A web "copy
// image" puts the picture on the clipboard as HTML with no file bytes, so the server has to
// fetch it; a data: URL or a relative path is not something to download, and an <img> that
// carries one is skipped in favour of a later <img> that carries a real address.
export function fromHtml(html) {
  const re = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  for (const m of (typeof html === 'string' ? html : '').matchAll(re)) {
    const src = m[1].trim();
    if (/^https?:\/\/\S+$/i.test(src)) return src;
  }
  return null;
}

export async function mount(item) {
  const natural = await loadImage(item.src);
  if (!natural) return { el: placeholder(item, 'Image', 'File not found in media/'), destroy() {} };
  const img = document.createElement('img');
  img.className = 'item-image';
  img.src = mediaUrl(item.src);
  img.draggable = false;
  img.alt = item.src;
  const aspect = natural.naturalWidth / natural.naturalHeight;
  return {
    el: img,
    aspect,
    naturalWidth: natural.naturalWidth,
    naturalHeight: natural.naturalHeight,
    destroy() { img.removeAttribute('src'); },
  };
}
