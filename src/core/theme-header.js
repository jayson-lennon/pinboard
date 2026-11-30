// Theme discovery: the one place a theme's metadata is read.
//
// A theme is a CSS file in build/themes/. Its metadata lives in the file's leading block comment
// so a theme really is one file — nothing else to keep in sync:
//
//   /* theme name=Dark mode=dark tm=sonokai */
//
//   name  the label shown in the toolbar picker
//   mode  light | dark  (which half of the 3-way toggle offers it)
//   tm    the TextMate theme id its item content uses for syntax colours
//
// This module is pure (no fs, no DOM) and is shared by BOTH the app and the build: src/themes.js
// parses each file the server lists at startup (so a dropped-in theme needs no rebuild), and
// scripts/build.mjs uses the same parser to validate themes/ before copying it to build/.

// The tokens every theme must define. A theme that misses one is not a theme — the app never
// mixes variables across themes (plan invariant 10), so the set is all-or-nothing.
export const THEME_VARS = [
  '--bg', '--bg-grid', '--bg-panel', '--bg-panel-2', '--fg', '--fg-dim', '--accent', '--amber',
  '--border', '--shadow', '--on-accent', '--on-amber', '--item-bg',
];

// The values a theme's `mode=` header attribute may take. (Distinct from the toolbar's
// 3-way toggle — src/themes.js MODES — which adds 'system'.)
export const THEME_MODES = ['light', 'dark'];

// -> { name, mode, tm } | null
export function parseThemeHeader(css) {
  if (typeof css !== 'string') return null;
  // Only the file's FIRST comment counts, and it must be the very first thing in the file.
  // A "theme" comment further down is just a comment.
  const m = /^\s*\/\*\s*theme\b([\s\S]*?)\*\//.exec(css);
  if (!m) return null;
  const attrs = {};
  for (const a of m[1].matchAll(/([a-z][a-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g)) {
    attrs[a[1].toLowerCase()] = (a[2] ?? a[3] ?? a[4] ?? '').trim();
  }
  // An UNQUOTED value ends at the first space, so `name=One Light mode=light` would read as
  // "One". That is almost always a mistake, so surface it instead of silently shortening the
  // picker's label: a bare word after an attribute that is not itself `key=` is a stray.
  const stray = /(?:^|\s)(?!theme\b)[a-z][a-z0-9_-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"']+)(\s+(?![a-z][a-z0-9_-]*\s*=)[^\s"']+)/i.exec(m[1]);
  if (stray) {
    throw new Error(`theme header: stray "${stray[1].trim()}" after an unquoted value — a value with spaces must be quoted (name="One Light")`);
  }
  const name = attrs.name;
  const mode = attrs.mode;
  const tm = attrs.tm;
  if (!name || !THEME_MODES.includes(mode) || !tm) return null;
  return { name, mode, tm };
}

// -> the custom-property names the stylesheet defines anywhere in it, e.g. ['--bg', …].
// Used to check invariant 10 (every theme defines the complete variable set) in the unit
// tests and at build time. Duplicates are collapsed; order of first appearance is kept.
export function themeVars(css) {
  if (typeof css !== 'string') return [];
  const seen = new Set();
  for (const m of css.matchAll(/(^|[;{\s])(--[a-z0-9-]+)\s*:/gi)) seen.add(m[2]);
  return [...seen];
}

// Every THEME_VARS token that `css` fails to define. Empty array when the theme is complete.
export function missingThemeVars(css) {
  const have = new Set(themeVars(css));
  return THEME_VARS.filter((v) => !have.has(v));
}

// The id a theme file contributes: its basename without the .css extension.
export function themeIdFromFile(file) {
  return file.replace(/\.css$/i, '').toLowerCase();
}
