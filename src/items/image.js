// Image item. Keeps natural aspect ratio available so resize can lock to it.
import { loadImage, mediaUrl, placeholder } from './common.js';

export async function mount(item) {
  const natural = await loadImage(item.src);
  if (!natural) return { el: placeholder(item, 'Image', 'File not found in media/') };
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

// Initial size for a dropped image: fit inside a 640×480 box.
export function initialSize(naturalWidth, naturalHeight) {
  const w = naturalWidth || 640, h = naturalHeight || 480;
  const k = Math.min(1, 640 / w, 480 / h);
  return { w: Math.round(w * k), h: Math.round(h * k) };
}
