// Themes: discovers installed themes, applies one, and resolves the 3-way mode toggle.
//
// A theme is a CSS file in build/themes/ — and that is the whole of it. The server lists the
// folder (GET /themes) and Themes.discover() reads each file's leading comment for its
// name/mode/tm (src/theme-header.js, the same parser the build validates with). There is no
// manifest: dropping a new .css file into the folder and reloading is enough. Applying a
// theme sets data-theme="<id>" on <html> and loads its stylesheet through ONE
// <link id="theme-css">, so switching themes swaps a single href and never stacks stylesheets.
//
// Mode is 'light' | 'dark' | 'system'. 'system' follows prefers-color-scheme LIVE: a
// matchMedia listener re-resolves when the OS flips. The listener is only registered while
// the mode is 'system', so an explicit light/dark choice never changes under the user.
//
// Theme and mode persist in board.json (state.js), never localStorage (invariant 1). Nothing
// here touches the DOM at import time, so the registry and resolve() are unit-testable in Node.

import { missingThemeVars, parseThemeHeader, themeIdFromFile } from '../core/theme-header.js';

export const MODES = ['light', 'dark', 'system'];
// The default theme for each mode, by id. These are the themes the shipped set is built around
// (Sonokai for dark, One Light for light); a project without them falls back to the first
// theme of the mode. Explicit ids rather than a magic name, so a theme file may be called
// anything and the picker shows its real name.
export const DEFAULT_THEME = { dark: 'sonokai', light: 'one-light' };
// Ids older boards may have saved, from when the default themes were files called dark.css and
// light.css. They resolve to the renamed themes so an existing board.json keeps its look.
const LEGACY_IDS = { dark: 'sonokai', light: 'one-light' };
const DARK_QUERY = '(prefers-color-scheme: dark)';

export class Themes {
  // themes: an iterable of theme records { id, file, name, mode, tm }
  // opts.matchMedia: a () => MediaQueryList factory. Defaults to window.matchMedia; tests pass a fake.
  constructor(themes = [], { matchMedia } = {}) {
    this.themes = new Map();
    for (const t of themes) {
      if (t && typeof t.id === 'string' && t.file) this.themes.set(t.id, { ...t });
    }
    this._mm = matchMedia || (() => globalThis.matchMedia?.(DARK_QUERY) || null);
    this._listener = null;
    this.onChange = null; // (theme, mode) => void — fired after the DOM reflects a new theme
    this.current = null;  // id of the theme currently applied
    this.mode = 'system';
  }

  // Discover the installed themes from the server's listing of build/themes/. Reads each CSS
  // file and takes its metadata from the header. A file with no valid header, or one that does
  // not define the full variable set, is skipped with a console warning rather than taking the
  // app down — the same never-throw-for-a-bad-file rule the item views follow.
  // opts.fetch lets tests inject a fake; defaults to the global fetch.
  static async discover({ fetch: fetchImpl = globalThis.fetch } = {}) {
    const records = [];
    let files;
    try {
      const r = await fetchImpl('themes', { cache: 'no-store' });
      files = r.ok ? (await r.json()).files || [] : [];
    } catch {
      files = []; // no server / offline: the app starts with no themes and falls back to the :root block
    }
    for (const file of files) {
      if (typeof file !== 'string' || !file.toLowerCase().endsWith('.css')) continue;
      const id = themeIdFromFile(file);
      try {
        const css = await (await fetchImpl(`themes/${encodeURIComponent(file)}`, { cache: 'no-store' })).text();
        const meta = parseThemeHeader(css);
        if (!meta) { console.warn(`themes/${file}: skipped — missing or malformed header`); continue; }
        const missing = missingThemeVars(css);
        if (missing.length) { console.warn(`themes/${file}: skipped — does not define ${missing.join(', ')}`); continue; }
        records.push({ id, file, ...meta });
      } catch (e) {
        console.warn(`themes/${file}: skipped — ${e.message}`);
      }
    }
    return records;
  }

  list() { return [...this.themes.values()]; }

  // The theme record for an id. An id saved by an older build (dark / light) resolves to the
  // theme it was renamed to, provided that theme is installed.
  get(id) {
    if (typeof id !== 'string') return null;
    return this.themes.get(id) || this.themes.get(LEGACY_IDS[id.toLowerCase()]) || null;
  }

  ofMode(mode) { return this.list().filter((t) => t.mode === mode); }

  // The fallback theme when nothing else fits: the dark default if installed, else the first one.
  fallback() { return this.get(DEFAULT_THEME.dark) || this.list()[0] || null; }

  systemMode() { return this._mm()?.matches ? 'dark' : 'light'; }

  // Pure. Which theme does `mode` put on screen, given the user's saved theme `preferred`?
  //   explicit light/dark → the saved theme if it is of that mode, else the first theme of that mode
  //   system             → the same rule for the OS's current scheme
  //   nothing fits       → the fallback theme, so the app is never themeless
  // Returns the theme record (not just an id) or null when no themes are installed at all.
  resolve(mode = 'system', preferred = null) {
    const want = mode === 'light' || mode === 'dark' ? mode : this.systemMode();
    const pref = preferred && this.get(preferred);
    if (pref && pref.mode === want) return pref;
    // The saved theme doesn't fit this mode (e.g. a saved dark theme under a light OS). Prefer
    // that mode's DEFAULT theme (DEFAULT_THEME, by id) before falling
    // back to whichever theme of the mode happens to sort first. Otherwise merely installing
    // another theme would silently change the look (adding "catppuccin-latte" made a light
    // board boot into it instead of Light).
    const def = this.get(DEFAULT_THEME[want]);
    if (def && def.mode === want) return def;
    return this.ofMode(want)[0] || this.fallback();
  }

  // Normalise a stored mode value to one of MODES (unknown/missing → 'system').
  static normalizeMode(v) { return MODES.includes(v) ? v : 'system'; }

  // Apply theme `id` to the document. Sets data-theme, points the single <link id="theme-css">
  // at themes/<file>, and awaits the stylesheet's load so callers can redraw theme-coloured
  // canvases (the grid) once the variables are live. A theme whose file fails to load falls
  // back to the fallback theme, so a missing file degrades to a known look rather than none.
  // Resolves to the theme record actually applied.
  async apply(id, { force = false } = {}) {
    let theme = this.get(id);
    if (!theme) theme = this.fallback();
    if (!theme) return null;
    if (!force && theme.id === this.current) return theme;
    const ok = await loadStylesheet(`themes/${theme.file}`);
    if (!ok && theme.id !== this.fallback()?.id) {
      console.warn(`themes: "${theme.file}" failed to load; falling back to ${this.fallback().id}`);
      theme = this.fallback();
      await loadStylesheet(`themes/${theme.file}`);
    }
    document.documentElement.dataset.theme = theme.id;
    this.current = theme.id;
    this.onChange?.(theme, this.mode);
    return theme;
  }

  // The whole mode/theme step in one call — what main.js uses on boot and on every toggle.
  // Resolves the theme for `mode` (keeping `preferred` when it fits), applies it, and arms or
  // disarms the prefers-color-scheme listener so 'system' tracks the OS live.
  async setMode(mode, preferred = null) {
    this.mode = Themes.normalizeMode(mode);
    this._armSystem();
    return this.apply(this.resolve(this.mode, preferred)?.id, { force: true });
  }

  // Register the OS-scheme listener only while mode === 'system'. When the OS flips, apply
  // the theme for the new scheme and let onChange tell the app to redraw + persist.
  _armSystem() {
    const want = this.mode === 'system';
    if (want && !this._listener) {
      const mm = this._mm();
      if (!mm) return;
      this._listener = () => {
        const next = this.resolve('system', this.current);
        if (next && next.id !== this.current) this.apply(next.id);
      };
      mm.addEventListener?.('change', this._listener);
    } else if (!want && this._listener) {
      this._mm()?.removeEventListener?.('change', this._listener);
      this._listener = null;
    }
  }
}

// Point the single <link id="theme-css"> at `href` and resolve true once it has loaded
// (or was already loaded), false on error. The link is created on first use and reused after.
function loadStylesheet(href) {
  let link = document.getElementById('theme-css');
  if (!link) {
    link = document.createElement('link');
    link.id = 'theme-css';
    link.rel = 'stylesheet';
    document.head.appendChild(link);
  }
  const abs = new URL(href, document.baseURI).href;
  if (link.dataset.loaded === abs) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok) => { link.removeEventListener('load', onLoad); link.removeEventListener('error', onError); link.dataset.loaded = ok ? abs : ''; resolve(ok); };
    const onLoad = () => done(true);
    const onError = () => done(false);
    link.addEventListener('load', onLoad);
    link.addEventListener('error', onError);
    link.href = href;
  });
}
