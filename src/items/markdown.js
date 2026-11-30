// Markdown item: a .md file rendered (not edited) in a sandboxed iframe by markdown-it.
// Fenced code blocks are syntax-highlighted with the same highlighter as text items; links
// open in a new tab. One render carries both light and dark colours (docframe.js).
import MarkdownIt from 'markdown-it';
import { fetchText, placeholder } from './common.js';
import { buildDoc, highlightDualSync, readyHighlighter, isKnownLang, makeDocFrame, setDocMode, proseColors } from './docframe.js';
import { langForPath } from './text.js';

export function initialSize() { return { w: 640, h: 800 }; }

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
function renderer() {
  if (md) return md;
  md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: false });
  // Synchronous: the highlighter is awaited BEFORE md.render() (see render()), so by the
  // time a fence is reached the instance exists. Unknown languages return '' and fall
  // through to markdown-it's own escaped <pre><code class="language-xxx">.
  md.options.highlight = (src, lang) => {
    const id = fenceLang(lang);
    return id ? highlightDualSync(src, id) : '';
  };
  // Every link opens in a new tab, never inside the sandboxed frame.
  md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
    tokens[idx].attrSet('target', '_blank');
    tokens[idx].attrSet('rel', 'noopener');
    return self.renderToken(tokens, idx, options);
  };
  return md;
}

// Pure-ish: markdown → HTML for the frame body. Exported for tests (no DOM).
export async function renderMarkdown(src) {
  await readyHighlighter();
  return renderer().render(src || '');
}

export async function mount(item, ctx) {
  if (!item.src) return { el: placeholder(item, 'Markdown'), destroy() {} };
  const text = await fetchText(item.src);
  if (text === null) return { el: placeholder(item, 'Markdown', 'Not a text file'), destroy() {} };
  const body = await renderMarkdown(text);
  const mode = ctx?.board?.themeMode || 'dark';
  const frame = makeDocFrame(buildDoc(body, { mode, kind: 'prose', extra: proseColors() }));
  return {
    el: frame,
    kind: 'markdown',
    setInteract(on) { frame.tabIndex = on ? 0 : -1; },
    setMode(m) { setDocMode(frame, m); },
    destroy() { frame.srcdoc = ''; },
  };
}
