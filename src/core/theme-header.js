// Theme discovery: the one place a theme's metadata is read.
//
// A theme is a folder in build/themes/ holding theme.css and, beside it, the TextMate palette
// its item content is coloured with (palette.json). The CSS file's leading block comment carries
// the metadata, so the folder is the whole theme — nothing else to keep in sync:
//
//   /* theme name=Dark mode=dark */
//
//   name  the label shown in the toolbar picker
//   mode  light | dark  (which half of the 3-way toggle offers it)
//   tm    optional, ignored: the palette id older theme files named. Parsed and returned so an
//         old file still reads, but the palette a theme uses is its folder's palette.json.
//
// A loose .css file in build/themes/ (the shape themes had before they were folders) is still a
// theme; it simply has no palette and its documents take the mode's default.
//
// This module is pure (no fs, no DOM) and is shared by BOTH the app and the build: src/themes.js
// parses each file the server lists at startup (so a dropped-in theme needs no rebuild), and
// scripts/build.mjs uses the same parser to validate themes/ before copying it to build/.

// The tokens every SHIPPED theme must define — the build refuses an incomplete one. A theme
// that misses one of the required core below is not a theme; the optional tail is enforced on
// the themes that ship but forgiven on a theme an end user drops in (see OPTIONAL_THEME_VARS).
export const THEME_VARS = [
  '--bg', '--bg-grid', '--bg-panel', '--bg-panel-2', '--fg', '--fg-dim', '--accent', '--amber',
  '--border', '--shadow', '--on-accent', '--on-amber', '--item-bg',
  // The tab timer's three stages. Each theme tunes its own so the hue reads on its panel tone.
  '--timer-green', '--timer-yellow', '--timer-red',
  // The players' range palette, by index mod 6: six hues far enough apart that overlapping
  // ranges read as two colours where they cross.
  '--range-1', '--range-2', '--range-3', '--range-4', '--range-5', '--range-6',
];

// The subset of THEME_VARS that a theme file may OMIT and still load. These were added after
// themes shipped, and an end user's theme folder holds files written before they existed;
// the :root block in core/base.css backstops every one of them, so a theme that omits them
// is complete in effect. The build still demands them of the themes that ship with the app.
export const OPTIONAL_THEME_VARS = ['--timer-green', '--timer-yellow', '--timer-red', '--range-1', '--range-2', '--range-3', '--range-4', '--range-5', '--range-6'];

// The values a theme's `mode=` header attribute may take. (Distinct from the toolbar's
// 3-way toggle — src/themes.js MODES — which adds 'system'.)
export const THEME_MODES = ['light', 'dark'];

// -> { name, mode, tm? } | null   (tm only when the header carries one)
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
  if (!name || !THEME_MODES.includes(mode)) return null;
  // A palette id in the header is read but not required: the palette is palette.json now.
  return attrs.tm ? { name, mode, tm: attrs.tm } : { name, mode };
}

// -> the custom-property names the stylesheet defines anywhere in it, e.g. ['--bg', …].
// Used to check that every theme defines the complete variable set, in the unit
// tests and at build time. Duplicates are collapsed; order of first appearance is kept.
export function themeVars(css) {
  if (typeof css !== 'string') return [];
  const seen = new Set();
  for (const m of css.matchAll(/(^|[;{\s])(--[a-z0-9-]+)\s*:/gi)) seen.add(m[2]);
  return [...seen];
}

// Every theme variable `css` fails to define. With `strict` (the build, over the themes that
// ship) the set is THEME_VARS; otherwise the optional tail is forgiven, so a dropped-in theme
// written before a variable existed still loads on its :root fallback. Empty when complete.
export function missingThemeVars(css, { strict = false } = {}) {
  const have = new Set(themeVars(css));
  const required = strict ? THEME_VARS : THEME_VARS.filter((v) => !OPTIONAL_THEME_VARS.includes(v));
  return required.filter((v) => !have.has(v));
}

// The id a loose theme file contributes: its basename without the .css extension. A theme
// FOLDER's id is its directory name, which the server reports — never derived from a path here
// (this function would turn "sepia/theme.css" into "sepia/theme").
export function themeIdFromFile(file) {
  return file.replace(/\.css$/i, '').toLowerCase();
}
