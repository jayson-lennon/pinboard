// Text item: a read-only source / plain-text file, rendered in a sandboxed iframe.
// Code, JSON and config files are syntax-highlighted with TextMate grammars (Shiki); `.txt`
// and unknown text extensions render plain. Everything goes through docframe.js — one
// render carries both light and dark colours, so a theme switch flips an attribute.
import { fetchText, placeholder } from './common.js';
import { buildDoc, highlightDual, makeDocFrame, setDocMode, DEFAULT_PALETTE, paletteJson } from './docframe.js';

// Curated languages (plan §9): extension → Shiki grammar id. Adding a language is one
// import in docframe.js plus one row here. Anything not listed renders as plain text.
const EXT_LANG = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'tsx', jsx: 'jsx',
  css: 'css',
  py: 'python',
  sh: 'bash', bash: 'bash', zsh: 'bash',
  rs: 'rust', go: 'go',
  c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hxx: 'cpp',
  java: 'java', kt: 'kotlin', kts: 'kotlin', rb: 'ruby',
  json: 'json', jsonc: 'json',
  yml: 'yaml', yaml: 'yaml',
  toml: 'toml',
  ini: 'ini', cfg: 'ini', conf: 'ini',
  sql: 'sql',
  md: 'markdown', markdown: 'markdown',
  dockerfile: 'docker',
  makefile: 'make',
};
// Files recognised by NAME, not extension (they have none that helps). import.js consults
// this through isTextFile() so a dropped `Dockerfile` is a text item, not ignored.
const NAME_LANG = { dockerfile: 'docker', makefile: 'make', gnumakefile: 'make' };

// The Shiki grammar id for a path, or null for plain text. Pure.
export function langForPath(src) {
  if (!src) return null;
  const name = src.split('/').pop().toLowerCase();
  if (NAME_LANG[name]) return NAME_LANG[name];
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return EXT_LANG[ext] || null;
}

// Plain-text extensions: rendered as-is, no highlighting. (A `.md` dropped on the board is
// a MARKDOWN item, never a text item — it only appears above as a fence language.)
const PLAIN_EXT = ['txt', 'text', 'log'];

// Does this file name make a TEXT item? Everything with a known grammar plus the plain
// extensions. import.js's extension table is derived from this so the two never diverge.
export function isTextFile(name) {
  const n = (name || '').toLowerCase();
  if (PLAIN_EXT.includes(n.split('.').pop() || '')) return true;
  return langForPath(n) !== null;
}
export function textExtensions() {
  return [...new Set([...PLAIN_EXT, ...Object.keys(EXT_LANG)])];
}

export function initialSize() { return { w: 720, h: 540 }; }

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
    // Presence of this method tells board.setTheme the view is built for a specific pair and
    // must be re-mounted when the pair changes (the board does the re-mount itself).
    setPalette() {},
    destroy() { frame.srcdoc = ''; },
  };
}
