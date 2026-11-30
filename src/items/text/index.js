// Text item: a read-only source / plain-text file, rendered in a sandboxed iframe.
// Code, JSON and config files are syntax-highlighted with TextMate grammars (Shiki); `.txt`
// and unknown text extensions render plain. Everything goes through docframe.js — one
// render carries both light and dark colours, so a theme switch flips an attribute.
//
// The contract half is pure and safe to import in Node. `mount` is the only DOM-touching export.
import { fetchText, placeholder } from '../common.js';
import { isTextFile, langForPath, textExtensions } from '../lang.js';
import { buildDoc, highlightDual, makeDocFrame, setDocMode, DEFAULT_PALETTE, paletteJson } from '../docframe.js';

export const type = 'text';
// Every code / JSON / config extension that has a grammar, plus plain .txt/.log/.text.
// Derived from the shared language table so the two never diverge.
export const extensions = textExtensions();
export const keys = [];

export const mime = () => false;
// Files with no useful extension are known by name (Dockerfile, Makefile).
export const matchesName = (name) => isTextFile(name);

// A text item carries no fields beyond the shared geometry.
export const normalize = () => ({});
export const serialize = () => ({});

export const initialSize = () => ({ w: 720, h: 540 });

// A new item of this type from an imported file: a fixed size. The model's normalize fills
// in every other default, so import never learns them.
export const create = () => initialSize();

export async function mount(item, ctx) {
  if (!item.src) return { el: placeholder(item, 'Text'), destroy() {} };
  const text = await fetchText(item.src);
  if (text === null) return { el: placeholder(item, 'Text', 'Not a text file'), destroy() {} };
  // The palette pair (which TextMate themes to colour for) comes from the board, which takes
  // it from the installed theme files' tm= headers. Never chosen here.
  const pair = ctx?.board?.palette || DEFAULT_PALETTE;
  const html = await highlightDual(text, langForPath(item.src), pair);
  const mode = ctx?.board?.themeMode || 'dark';
  const frame = makeDocFrame(buildDoc(html, { mode, pairJson: paletteJson(pair), kind: 'code' }));
  return {
    el: frame,
    kind: 'text',
    setInteract(on) { frame.tabIndex = on ? 0 : -1; },
    setMode(m) { setDocMode(frame, m); },
    // Presence of this method tells the board the view is built for a specific pair and
    // must be re-mounted when the pair changes (the board does the re-mount itself).
    setPalette() {},
    destroy() { frame.srcdoc = ''; },
  };
}
