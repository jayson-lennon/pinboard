// Extension → Shiki grammar id, and the file-name rules for text-like files. Pure: no DOM.
//
// Shared by the text item (its whole extension table) and the markdown item (the grammar a
// ``` fence names). It lives beside common.js because it is vocabulary two item types read,
// not behaviour either owns.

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
// Files recognised by NAME, not extension (they have none that helps). import asks
// isTextFile() so a dropped `Dockerfile` is a text item, not ignored.
const NAME_LANG = { dockerfile: 'docker', makefile: 'make', gnumakefile: 'make' };

// Plain-text extensions: rendered as-is, no highlighting. (A `.md` dropped on the board is
// a MARKDOWN item, never a text item — it only appears above as a fence language.)
const PLAIN_EXT = ['txt', 'text', 'log'];

// The Shiki grammar id for a path, or null for plain text. Pure.
export function langForPath(src) {
  if (!src) return null;
  const name = src.split('/').pop().toLowerCase();
  if (NAME_LANG[name]) return NAME_LANG[name];
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return EXT_LANG[ext] || null;
}

// Does this file name make a TEXT item? Everything with a known grammar plus the plain
// extensions. The text type's extension table is derived from this so the two never diverge.
export function isTextFile(name) {
  const n = (name || '').toLowerCase();
  if (PLAIN_EXT.includes(n.split('.').pop() || '')) return true;
  return langForPath(n) !== null;
}

export function textExtensions() {
  return [...new Set([...PLAIN_EXT, ...Object.keys(EXT_LANG)])];
}
