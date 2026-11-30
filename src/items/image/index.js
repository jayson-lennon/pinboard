// Image item. Keeps natural aspect ratio available so resize can lock to it.
//
// The contract half (type, extensions, mime, initialSize, normalize, serialize) is pure and
// safe to import in Node. `mount` is the only export that touches the DOM.
import { loadImage, mediaUrl, placeholder } from '../common.js';

export const type = 'image';
export const extensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp'];
export const keys = [];

export const mime = (file) => !!file?.type?.startsWith('image/');

// An image carries no fields beyond the shared geometry.
export const normalize = () => ({});
export const serialize = () => ({});

// Initial size for a dropped image: fit inside a 640×480 box.
export function initialSize(naturalWidth, naturalHeight) {
  const w = naturalWidth || 640, h = naturalHeight || 480;
  const k = Math.min(1, 640 / w, 480 / h);
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

// The box an image should have: its current width, and the height that gives the file's
// aspect. Returns null when the box already matches within one pixel of height, or when the
// aspect is not a finite positive number (a zero-width or zero-height file). Unrounded on
// purpose: a rounded height would leave a sub-pixel sliver under the image's `fill`.
export function fitToAspect(w, h, aspect) {
  if (!(Number.isFinite(aspect) && aspect > 0) || !(w > 0)) return null;
  const want = w / aspect;
  return Math.abs(want - h) < 1 ? null : { w, h: want };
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
    // The box the file's own shape calls for, or null when the stored one already matches.
    // Reported, not applied: the board owns the model and decides what a `fit` means — the
    // view never writes to the item it was handed.
    fit: fitToAspect(item.w, item.h, aspect),
    destroy() { img.removeAttribute('src'); },
  };
}
