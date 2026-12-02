// Link item: a web URL, shown as the URL and opened in a new browser tab.
//
// A link is never made from a file — it is made from clipboard text that is exactly one
// http(s) URL, which the import slice asks the registry about through `fromText`. The view is
// an ordinary <a>: the board's shield covers it in BOARD mode and drops in INTERACT, exactly
// as for a link inside a PDF, so opening it needs no key row and no button of its own.
//
// A new link's box is the size of its address, not a fixed card: as wide as the text on one
// line, no wider than MAX_WIDTH, never narrower than MIN_WIDTH, and exactly as tall as the
// text needs at that width — so a long address wraps instead of running off, and the height
// follows. After that it is a box like any other item.
//
// The contract half is pure and safe to import in Node. `create` and `mount` touch the DOM
// only when CALLED (they measure text); importing this module touches nothing.
import { placeholder, withCaptureFields, CAPTURE_CONTROLS } from '../common.js';

export const type = 'link';
export const extensions = [];
export const keys = [];

export const mime = () => false;

// A link's own fields are only the capture field: the address is `src`, and `url` is the
// same address kept for the re-download once the item has become a captured page.
const fields = withCaptureFields();
export const normalize = fields.normalize;
export const serialize = fields.serialize;
export const copy = fields.copy;
export const controls = CAPTURE_CONTROLS;

// The box a new link is given before its address is measured — a link whose text cannot be
// measured (no DOM) keeps it.
export const initialSize = () => ({ w: 480, h: 160 });

// A link card is never wider than this (a longer address wraps) and never narrower (so the
// icon, a few characters, and the corner grips always have room).
export const MAX_WIDTH = 480;
export const MIN_WIDTH = 160;
// The card's padding (12px a side) and the icon plus its trailing space, which the text
// measurement does not include.
const PAD_X = 24;
const ICON = '🌐';

// The width a link card should have for an address whose text is `textWidth` px on one line:
// the text plus the icon and the padding, kept between MIN_WIDTH and MAX_WIDTH. Pure.
export function fitWidth(textWidth) {
  const w = PAD_X + iconWidth() + textWidth;
  return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w)));
}

// The icon's own advance. Measured once with the card's font; without a DOM (Node) a
// reasonable fixed value, so fitWidth stays usable in tests.
let iconW = null;
function iconWidth() {
  if (iconW !== null) return iconW;
  iconW = 16;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas').getContext('2d');
    if (c) { c.font = '13px ' + getComputedStyle(document.documentElement).getPropertyValue('--font'); const m = c.measureText(ICON + ' '); if (m.width) iconW = m.width; }
  }
  return iconW;
}

// The URL when `text` is exactly one http(s) URL and nothing else, else null. Only http and
// https are links: a file:// URL is really a path and a mailto: cannot open in a tab, so they
// are left to the browser like any other text.
export function fromText(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  return /^https?:\/\/\S+$/i.test(t) ? t : null;
}

// A new item of this type from its address: the box is the address's own size (see the
// header). Measured on a REAL card — the same icon, the same indented anchor — laid out
// off-screen, in two passes: at its natural one-line width to read how wide the address is,
// then at the clamped width to read how tall the wrapped text is. The measurer is removed.
export async function create(src) {
  if (typeof document === 'undefined') return initialSize();
  const view = mount({ src: src || '' });
  const card = view.el;
  card.classList.add('item-link-measure');
  document.body.appendChild(card);
  const w = fitWidth(Math.ceil(card.scrollWidth) - PAD_X);
  card.style.width = w + 'px';
  const h = Math.ceil(card.scrollHeight);
  view.destroy();
  card.remove();
  return { w, h: h > 0 ? h : initialSize().h };
}

export function mount(item) {
  if (!item.src) return { el: placeholder(item, 'Link'), destroy() {} };
  const el = document.createElement('div');
  el.className = 'item-link';
  const icon = document.createElement('span');
  icon.className = 'item-link-icon';
  icon.textContent = ICON;
  const a = document.createElement('a');
  a.className = 'item-link-url';
  a.href = item.src;
  a.textContent = item.src;
  a.target = '_blank';
  a.rel = 'noopener';
  el.append(icon, a);
  return {
    el,
    destroy() { a.removeAttribute('href'); },
  };
}
