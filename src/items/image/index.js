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

// A new item of this type from an imported file: the image is loaded once to read its
// natural size. A file that fails to load gets the fallback size, not an error.
export async function create(src) {
  const img = await loadImage(src);
  return initialSize(img?.naturalWidth, img?.naturalHeight);
}

export async function mount(item) {
  const natural = await loadImage(item.src);
  if (!natural) return { el: placeholder(item, 'Image', 'File not found in media/'), destroy() {} };
  const img = document.createElement('img');
  img.className = 'item-image';
  img.src = mediaUrl(item.src);
  img.draggable = false;
  img.alt = item.src;
  return {
    el: img,
    aspect: natural.naturalWidth / natural.naturalHeight,
    naturalWidth: natural.naturalWidth,
    naturalHeight: natural.naturalHeight,
    destroy() { img.removeAttribute('src'); },
  };
}
