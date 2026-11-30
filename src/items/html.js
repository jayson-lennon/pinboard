// HTML item: a local HTML file rendered live in an iframe, scripts enabled.
// The iframe is always shielded by the board (shield is a sibling in board.js).
import { mediaUrl, placeholder } from './common.js';

export function mount(item) {
  if (!item.src) return { el: placeholder(item, 'HTML'), destroy() {} };
  const frame = document.createElement('iframe');
  frame.className = 'item-html';
  frame.src = mediaUrl(item.src);
  // Same-origin + scripts are both required for a SingleFile capture to run. Note:
  // with both flags a page can technically escape its sandbox; pinboard only loads
  // files the user placed in media/, so this is accepted (see DIVERGENCES.md).
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
  frame.setAttribute('tabindex', '-1');
  return {
    el: frame,
    kind: 'html',
    setInteract(on) { frame.tabIndex = on ? 0 : -1; },
    destroy() { frame.removeAttribute('src'); frame.src = 'about:blank'; },
  };
}
