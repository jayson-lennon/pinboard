// The pair of TextMate palettes a document frame is built for before any theme has been read,
// and the fallback for a theme that ships no palette of its own. Each half is a URL under
// build/, relative to the app root — a theme's palette.json is a file in its folder, fetched
// at runtime; nothing about a palette is compiled into the bundle. Pure: this module reads
// nothing and fetches nothing, so both the themes slice and the items' doc frames can import it.
//
// The paths name the default light and dark themes' palettes (themes/one-light, themes/sonokai),
// which every build ships.

export const DEFAULT_PALETTE = Object.freeze({
  light: 'themes/one-light/palette.json',
  dark: 'themes/sonokai/palette.json',
});

// The Shiki theme name a palette at `url` is loaded under. Shiki finds a theme by EXACT name, so
// two palettes that both call themselves "Dark" would collide if the JSON's own name were used;
// a theme folder's id is unique by construction (it is the folder's name), so that is the name.
// Falls back to the JSON's own name, lower-cased, for a palette outside a theme folder, and to a
// constant when there is neither — never an empty string, which Shiki would reject.
export function paletteNameFor(url, json) {
  const m = /themes\/([^/]+)\/palette\.json$/.exec(String(url || ''));
  if (m) return m[1].toLowerCase();
  const own = typeof json?.name === 'string' ? json.name.trim().toLowerCase() : '';
  return own || 'palette';
}
