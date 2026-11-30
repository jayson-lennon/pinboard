// Link item: a web URL, shown as the URL and opened in a new browser tab.
//
// A link is never made from a file — it is made from clipboard text that is exactly one
// http(s) URL, which the import slice asks the registry about through `fromText`. The view is
// an ordinary <a>: the board's shield covers it in BOARD mode and drops in INTERACT, exactly
// as for a link inside a PDF, so opening it needs no key row and no button of its own.
//
// The contract half is pure and safe to import in Node. `mount` is the only DOM-touching export.
import { placeholder } from '../common.js';

export const type = 'link';
export const extensions = [];
export const keys = [];

export const mime = () => false;

// A link carries no fields beyond the shared geometry: the URL is `src`.
export const normalize = () => ({});
export const serialize = () => ({});

export const initialSize = () => ({ w: 480, h: 160 });

// No `create`: the link type is never created from a file.

// The URL when `text` is exactly one http(s) URL and nothing else, else null. Only http and
// https are links: a file:// URL is really a path and a mailto: cannot open in a tab, so they
// are left to the browser like any other text.
export function fromText(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  return /^https?:\/\/\S+$/i.test(t) ? t : null;
}

export function mount(item) {
  if (!item.src) return { el: placeholder(item, 'Link'), destroy() {} };
  const el = document.createElement('div');
  el.className = 'item-link';
  const a = document.createElement('a');
  a.className = 'item-link-url';
  a.href = item.src;
  a.textContent = item.src;
  a.target = '_blank';
  a.rel = 'noopener';
  el.appendChild(a);
  return {
    el,
    destroy() { a.removeAttribute('href'); },
  };
}
