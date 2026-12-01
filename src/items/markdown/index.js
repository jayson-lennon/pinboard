// Markdown item: a .md file rendered (not edited) in a sandboxed iframe by markdown-it.
// Fenced code blocks are syntax-highlighted with the same highlighter as text items; links
// open in a new tab. One render carries both light and dark colours (docframe.js).
//
// The contract half is pure and safe to import in Node. `mount` is the only DOM-touching export.
import MarkdownIt from 'markdown-it';
import { fetchText, placeholder } from '../common.js';
import { langForPath } from '../lang.js';
import { buildDoc, highlightDualSync, readyHighlighter, isKnownLang, makeDocFrame, setDocMode, DEFAULT_PALETTE, paletteJson } from '../docframe.js';

export const type = 'markdown';
export const extensions = ['md', 'markdown'];
export const keys = [];

export const mime = () => false;

// A markdown item carries no fields beyond the shared geometry.
export const normalize = () => ({});
export const serialize = () => ({});

export const initialSize = () => ({ w: 640, h: 800 });

// A new item of this type from an imported file: a fixed size. The model's normalize fills
// in every other default, so import never learns them.
export const create = () => initialSize();

// The grammar a markdown fence's info string names: its first word, lower-cased. Fence
// words are Shiki ids or aliases (```python, ```py, ```ts, ```bash, ```json), so they are
// looked up in the highlighter's own id set; the extension table is the fallback for words
// that are really file names (```Dockerfile). Returns a Shiki id or null → plain fence.
export function fenceLang(info) {
  const word = (info || '').trim().split(/\s+/)[0].toLowerCase();
  if (!word) return null;
  if (isKnownLang(word)) return word;
  return langForPath(word);
}

let md = null;
// The pair the fences were last coloured for; a new pair gets a fresh renderer so the
// highlight closure always uses the palettes the current theme files name.
let mdPair = null;
function renderer(pair) {
  if (md && samePair(pair, mdPair)) return md;
  md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: false });
  // Synchronous: the highlighter is awaited BEFORE md.render() (see render()), so by the
  // time a fence is reached the instance exists. Unknown languages return '' and fall
  // through to markdown-it's own escaped <pre><code class="language-xxx">.
  md.options.highlight = (src, lang) => {
    const id = fenceLang(lang);
    return id ? highlightDualSync(src, id, pair) : '';
  };
  // Every link opens in a new tab, never inside the sandboxed frame.
  md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
    tokens[idx].attrSet('target', '_blank');
    tokens[idx].attrSet('rel', 'noopener');
    return self.renderToken(tokens, idx, options);
  };
  mdPair = pair;
  return md;
}
const samePair = (a, b) => a?.light === b?.light && a?.dark === b?.dark;

// markdown → HTML for the frame body. Exported for tests (no DOM). `opts.fetch` lets a test
// serve the palettes; the browser path uses the global fetch.
export async function renderMarkdown(src, pair = DEFAULT_PALETTE, opts = {}) {
  const loaded = await readyHighlighter(pair, opts);
  return renderer(loaded).render(src || '');
}

export async function mount(item, ctx) {
  if (!item.src) return { el: placeholder(item, 'Markdown'), destroy() {} };
  const text = await fetchText(item.src);
  if (text === null) return { el: placeholder(item, 'Markdown', 'Not a text file'), destroy() {} };
  // The palette pair comes from the board (the installed light and dark themes' palette.json).
  // The pair the frame is built for is the one actually loaded: a palette that failed fell
  // back to its mode's default, and the document's colours must follow that, not the url asked for.
  const pair = ctx?.board?.palette || DEFAULT_PALETTE;
  const loaded = await readyHighlighter(pair);
  const body = await renderMarkdown(text, loaded);
  const mode = ctx?.board?.themeMode || 'dark';
  const frame = makeDocFrame(buildDoc(body, { mode, pairJson: paletteJson(loaded), kind: 'prose' }));
  return {
    el: frame,
    kind: 'markdown',
    setInteract(on) { frame.tabIndex = on ? 0 : -1; },
    setMode(m) { setDocMode(frame, m); },
    // Marks the view as built for a specific pair: the board re-mounts it when that changes.
    setPalette() {},
    destroy() { frame.srcdoc = ''; },
  };
}
