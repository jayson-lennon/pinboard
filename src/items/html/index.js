// HTML item: a local HTML file rendered live in an iframe, scripts enabled.
// The iframe is always shielded by the board (shield is a sibling the board adds).
//
// The contract half is pure and safe to import in Node. `mount` is the only DOM-touching export.
import { mediaUrl, placeholder, withCaptureFields, CAPTURE_CONTROLS } from '../common.js';

export const type = 'html';
export const extensions = ['html', 'htm'];
export const keys = [];

export const mime = (file) => file?.type === 'text/html';

// An HTML item's own fields are only the capture field: `url` is set when the page was
// captured from that address (a dropped file has none, and so no re-download button).
const fields = withCaptureFields();
export const normalize = fields.normalize;
export const serialize = fields.serialize;
export const copy = fields.copy;
export const controls = CAPTURE_CONTROLS;

export const initialSize = () => ({ w: 960, h: 640 });

// A new item of this type from an imported file: a fixed size. The model's normalize fills
// in every other default, so import never learns them.
export const create = () => initialSize();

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
    // Keys land inside the frame: an interacted html item owns the keyboard, and the page
    // in the frame is what should receive it.
    focus() { frame.focus({ preventScroll: true }); },
    // Keys land in the frame's document; the board listens there for the modifier key too.
    keyDocument() { return frame.contentDocument ?? null; },
    // The same file, fetched again: a re-download overwrote it in media/ and the frame would
    // otherwise keep showing the page it loaded. Navigating to the same URL re-reads it (the
    // server answers media/ with no-cache, so the browser revalidates rather than reuse).
    reload() { frame.src = mediaUrl(item.src); },
    destroy() { frame.removeAttribute('src'); frame.src = 'about:blank'; },
  };
}
