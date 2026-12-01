// The one place a read-only generated document is built for an item: a sandboxed iframe
// (srcdoc) carrying its own stylesheet, plus the shared syntax highlighter.
//
// Shared by the text item (src/items/text.js) and the markdown item (src/items/markdown.js).
//
// WHICH colours a document gets is not decided here. Each theme folder holds its own TextMate
// palette (palette.json, beside theme.css) and that file is the single source of truth: nothing
// in this module maps light or dark to a palette. A frame is rendered for a PAIR of palettes —
// the installed light theme's and the installed dark theme's — so the 3-way mode toggle flips it
// by attribute alone. When a theme is picked whose palette differs from the pair a frame was
// built with, the frame is re-rendered for the new pair (board.setTheme → view.setPalette).
//
// Sandboxing (plan invariant 12): sandbox="allow-same-origin" and NO allow-scripts. The
// frame cannot run script; with markdown-it's html:false the source cannot even contain any.
//
// Grammars are imported statically and inlined. A palette is a JSON file under build/themes/
// fetched the first time a document needs it (ensurePalette) — never the network (invariant 4).

import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import javascript from '@shikijs/langs/javascript';
import typescript from '@shikijs/langs/typescript';
import tsx from '@shikijs/langs/tsx';
import jsx from '@shikijs/langs/jsx';
import css from '@shikijs/langs/css';
import python from '@shikijs/langs/python';
import bash from '@shikijs/langs/bash';
import rust from '@shikijs/langs/rust';
import go from '@shikijs/langs/go';
import c from '@shikijs/langs/c';
import cpp from '@shikijs/langs/cpp';
import java from '@shikijs/langs/java';
import kotlin from '@shikijs/langs/kotlin';
import ruby from '@shikijs/langs/ruby';
import json from '@shikijs/langs/json';
import yaml from '@shikijs/langs/yaml';
import toml from '@shikijs/langs/toml';
import ini from '@shikijs/langs/ini';
import sql from '@shikijs/langs/sql';
import markdown from '@shikijs/langs/markdown';
import docker from '@shikijs/langs/docker';
import make from '@shikijs/langs/make';
import htmlLang from '@shikijs/langs/html';

export const PLAIN = 'text';
// The default palette pair (and the fallback for a theme without one) lives in core/palettes.js
// (pure; the themes slice reads it too). Re-exported here for the item views that import it
// from this module.
import { DEFAULT_PALETTE, paletteNameFor } from '../core/palettes.js';
export { DEFAULT_PALETTE };
// The curated grammars (plan §9). A dropped .html stays a live HTML item; the html grammar
// is only ever used for ```html fences inside markdown.
const LANGS = [javascript, typescript, tsx, jsx, css, python, bash, rust, go, c, cpp, java, kotlin, ruby, json, yaml, toml, ini, sql, markdown, docker, make, htmlLang];

// ---------- TextMate palettes ----------

// Make a palette JSON loadable by Shiki under the given name. Shiki finds a theme by EXACT match
// on its `name`, so the name is what the pair's URLs resolve to (paletteNameFor). Do NOT add a
// `settings` key: a top-level `settings` entry overrides every scoped rule (verified: all tokens
// collapse to the foreground colour). Returns a new object; the file's JSON is never mutated.
// Null for anything that is not a TextMate palette (no tokenColors array).
export function normaliseTheme(json, name) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.tokenColors)) return null;
  return { ...json, name: name || paletteNameFor(null, json) };
}

// The theme's default background / foreground. Shiki reads these from the first GLOBAL rule
// (a tokenColors entry with no scope), falling back to the editor colours.
export function themeColors(json) {
  const s = json?.tokenColors?.find((t) => t && t.settings && !t.scope)?.settings || {};
  const bg = s.background || json?.colors?.['editor.background'] || null;
  const fg = s.foreground || json?.colors?.['editor.foreground'] || null;
  return { bg, fg };
}

// ---------- highlighter singleton (palettes load on demand) ----------

let highlighterPromise = null;
let highlighter = null;
// Keyed by the palette's URL. `loadedJson` holds the theme as loaded (for deriving prose
// colours); `loadedName` holds the name it was loaded under, since Shiki resolves a theme by
// name and the pair handed around the app is URLs.
const loadedJson = new Map();
const loadedName = new Map();

function getHighlighter() {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [], // nothing pre-loaded: a palette enters only when a document needs it
      langs: LANGS,
      engine: createJavaScriptRegexEngine(),
    }).then((hl) => { highlighter = hl; LOADED = new Set(hl.getLoadedLanguages()); return hl; });
  }
  return highlighterPromise;
}

// The last resort: an app-owned palette of plain fg-on-bg with no token rules, used when a
// pair's half could not be loaded AND the mode's default palette could not either (a build/
// with no themes at all, a server that serves nothing). A frame is always built — a document
// degrades to monochrome, never to an exception. It is a URL in the pair like any other, so
// every consumer of a pair stays uniform; ensurePalette recognises it before trying to fetch.
export const PLAIN_PALETTE = Object.freeze({ light: 'plain:light', dark: 'plain:dark' });
const PLAIN_THEMES = {
  'plain:light': { name: 'plain-light', type: 'light', colors: { 'editor.background': '#ffffff', 'editor.foreground': '#000000' }, tokenColors: [] },
  'plain:dark': { name: 'plain-dark', type: 'dark', colors: { 'editor.background': '#000000', 'editor.foreground': '#ffffff' }, tokenColors: [] },
};

// Make sure Shiki holds the palette at `url` (a path under build/themes/, relative to the app
// root, or a plain: URL). Resolves to the url when loaded, or null when it could not be — a
// fetch that fails or a file that is not a TextMate palette — so the caller can fall back; the
// reason is warned, never thrown. Fetched once and cached; a second document naming the same
// palette fetches nothing. opts.fetch lets tests inject a fake; defaults to the global fetch.
export async function ensurePalette(url, { fetch: fetchImpl = globalThis.fetch } = {}) {
  if (typeof url !== 'string' || !url) return null;
  if (loadedJson.has(url)) return url;
  const hl = await getHighlighter();
  let theme;
  if (url in PLAIN_THEMES) {
    theme = PLAIN_THEMES[url];
  } else {
    try {
      const r = await fetchImpl(url, { cache: 'no-store' });
      if (!r.ok) { console.warn(`palettes: ${url} could not be fetched (${r.status})`); return null; }
      theme = normaliseTheme(await r.json(), paletteNameFor(url));
    } catch (e) {
      console.warn(`palettes: ${url} could not be read — ${e.message}`);
      return null;
    }
    if (!theme) { console.warn(`palettes: ${url} is not a TextMate palette (no tokenColors)`); return null; }
  }
  await hl.loadTheme(theme);
  loadedJson.set(url, theme);
  loadedName.set(url, theme.name);
  return url;
}

// The theme JSON for both palettes of a `pair`, as { light, dark } — the shape docColorVars()
// consumes. Either half is null if that palette has not been loaded. Valid after
// readyHighlighter(pair).
export function paletteJson(pair) {
  const one = (url) => loadedJson.get(typeof url === 'string' ? url : '') || null;
  return { light: one(pair?.light), dark: one(pair?.dark) };
}

// Every id Shiki will accept — each grammar's name plus its aliases (`js`, `py`, `ts`, `rs`,
// `bash`, `dockerfile`, …). Taken from the highlighter itself once it is loaded, so it is
// exactly what codeToHtml resolves. (The grammar modules expose their fields through
// getters, not own enumerable properties, so they cannot be read off the import objects.)
let LOADED = new Set();
export function isKnownLang(lang) {
  return typeof lang === 'string' && LOADED.has(lang.toLowerCase());
}

// Load the highlighter and the two palettes `pair` names (URLs), so highlighting can then be
// synchronous (markdown-it's fence callback). A half that fails to load falls back to that
// mode's default palette — the one time a mode is consulted for a colour, and only after the
// theme folder's own palette failed — and, if that fails too, to the app's own plain palette,
// so the resolved pair is never missing a half and a frame is always buildable. The grammars
// are loaded whatever the palettes do, so isKnownLang is valid after this resolves even when
// every palette failed. Resolves to the pair ACTUALLY loaded, so a caller that renders for the
// result never renders for a palette it does not have.
export async function readyHighlighter(pair, opts = {}) {
  const one = async (url, fallback, plain) => (await ensurePalette(url, opts)) || (await ensurePalette(fallback, opts)) || (await ensurePalette(plain, opts));
  const [light, dark] = await Promise.all([
    one(pair?.light, DEFAULT_PALETTE.light, PLAIN_PALETTE.light),
    one(pair?.dark, DEFAULT_PALETTE.dark, PLAIN_PALETTE.dark),
  ]);
  await getHighlighter();
  return { light, dark };
}

// Synchronous highlight — only valid after readyHighlighter(pair) has resolved for THIS pair.
// Throws if the highlighter is not loaded yet or a palette of the pair is not (a programming
// error, not a file error). Shiki resolves themes by NAME, so the pair's URLs are mapped
// through loadedName first; never hand a URL to codeToHtml.
export function highlightDualSync(code, lang, pair) {
  if (!highlighter) throw new Error('highlightDualSync before readyHighlighter()');
  if (!pair?.light || !pair?.dark) throw new Error('highlightDualSync needs a palette pair');
  const names = { light: loadedName.get(pair.light), dark: loadedName.get(pair.dark) };
  if (!names.light || !names.dark) throw new Error(`highlightDualSync: palette not loaded (${!names.light ? pair.light : pair.dark})`);
  const use = isKnownLang(lang) ? lang.toLowerCase() : PLAIN;
  return highlighter.codeToHtml(code ?? '', { lang: use, themes: names });
}

// Highlight `code` once for BOTH palettes in `pair`. The markup carries the light colours as
// plain `color:` and the dark ones as `--shiki-dark` custom properties; the frame's stylesheet
// picks one set by data-mode. An unknown or missing lang renders as plain text.
// Returns the inner HTML (<pre class="shiki …"><code>…</code></pre>), never throws.
// opts.fetch lets tests inject a fake fetch; defaults to the global one.
export async function highlightDual(code, lang, pair, opts = {}) {
  const p = await readyHighlighter(pair, opts);
  return highlightDualSync(code, lang, p);
}

// ---------- colours derived from the palettes (no constants) ----------

// The colour a TextMate palette gives a scope, so a document's prose accents can be taken from
// the same palette as its code rather than hand-picked: link = the palette's blue, muted = its
// comment colour, quote = a soft border. Returns a CSS colour or null when the palette has no
// rule for the scope.
export function tmScopeColor(json, scopeRe) {
  const rule = json?.tokenColors?.find((t) => t?.settings?.foreground && [].concat(t.scope || []).some((s) => scopeRe.test(s)));
  return rule?.settings?.foreground || null;
}

// A slightly stronger / weaker step from a background colour, for borders and tints, so a
// document's rules follow its palette's tone. Pure string math on #rgb / #rrggbb.
export function mixHex(hex, target, amount) {
  const parse = (h) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim());
    if (!m) return null;
    const h6 = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    return [0, 2, 4].map((i) => parseInt(h6.slice(i, i + 2), 16));
  };
  const a = parse(hex), b = parse(target);
  if (!a || !b) return null;
  const out = a.map((v, i) => Math.round(v + (b[i] - v) * amount));
  return '#' + out.map((v) => v.toString(16).padStart(2, '0')).join('');
}

// Per-palette prose accents, derived from that palette: link from its blue scope, muted from
// its comment scope, heading = foreground, quote = a step from the background toward the
// foreground, code-bg = a faint step likewise. Falls back to the palette's own fg/bg when a
// scope is missing, so there is always a value.
export function proseFromTm(json) {
  const { bg, fg } = themeColors(json);
  const link = tmScopeColor(json, /(^|\.)string\.regex|(^|\.)entity\.name\.tag|constant\.character\.escape|\bblue\b/i)
    || tmScopeColor(json, /^support\.function|keyword\.control|variable\.other\.constant|entity\.name\.function/i) || fg;
  const muted = tmScopeColor(json, /comment/) || mixHex(fg, bg, 0.45) || fg;
  return {
    link,
    muted,
    quote: mixHex(bg, fg, 0.22) || bg,
    'code-bg': mixHex(bg, fg, 0.07) || bg,
    heading: fg,
  };
}

// Both palettes for one frame, as CSS variables named so [data-mode] can choose. Computed per
// PAIR from the palettes themselves; nothing here knows which theme file asked for them.
export function docColorVars(pairJson) {
  const L = pairJson.light, D = pairJson.dark;
  if (!L || !D) return '';
  const lc = themeColors(L), dc = themeColors(D);
  const lp = proseFromTm(L), dp = proseFromTm(D);
  const names = ['bg', 'fg', ...Object.keys(lp)];
  const pick = (n) => n === 'bg' ? [lc.bg, dc.bg] : n === 'fg' ? [lc.fg, dc.fg] : [lp[n], dp[n]];
  return names.map((n) => { const [l, d] = pick(n); return `--doc-${n}-light:${l};--doc-${n}-dark:${d};`; }).join('');
}

// ---------- the frame ----------

// The stylesheet every doc frame embeds. One render serves both modes: Shiki's dual-theme
// output writes the LIGHT colour as a plain inline `color:` and the DARK one as a
// `--shiki-dark` custom property (plus `--shiki-dark-bg` on the <pre>); [data-mode="dark"]
// overrides the inline light values — the one place !important is warranted, since an
// attribute selector cannot beat an inline style otherwise.
// `prose` adds the markdown stylesheet; colours arrive as --doc-* variables on <body>, so the
// [data-mode] remap that picks one half of the pair applies to the root AND body — see base.
export function docStyles({ prose = false } = {}) {
  const shiki = `
.shiki { margin: 0; padding: 12px 14px; min-height: 100%; font: 12.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; tab-size: 4; }
.shiki code { display: block; font: inherit; background: none; }
/* Each source line is a .line span AND the newline after it is kept, so a block-level
   span would render two breaks per line. An inline-block is still a box (so a line can
   carry a background or a border) while the kept newline is the one break. */
.shiki .line { display: inline-block; width: 100%; }
[data-mode="dark"] .shiki { background-color: var(--shiki-dark-bg) !important; color: var(--shiki-dark) !important; }
[data-mode="dark"] .shiki span { color: var(--shiki-dark) !important; font-style: var(--shiki-dark-font-style, inherit) !important; font-weight: var(--shiki-dark-font-weight, inherit) !important; text-decoration: var(--shiki-dark-text-decoration, inherit) !important; }`;
  const base = `
html, body { margin: 0; min-height: 100%; }
body { background: var(--doc-bg); color: var(--doc-fg); overflow: auto; -webkit-text-size-adjust: 100%; }
/* the frame carries both palettes (docColorVars) as inline variables on <body>; the remap
   must therefore sit on body as well as the root — a rule on the root alone resolves the
   variables to nothing, which left prose black on a dark board */
[data-mode="light"], [data-mode="light"] body {${MODE_REMAP('light')}}
[data-mode="dark"], [data-mode="dark"] body {${MODE_REMAP('dark')}}
pre { white-space: pre; overflow: visible; }`;
  const wrap = `
.doc-code pre { white-space: pre-wrap; word-break: break-word; }`;
  const proseCss = prose ? `
.doc-prose { max-width: 68ch; margin: 0; padding: 20px 24px 32px; font: 14px/1.65 var(--doc-font, system-ui, sans-serif); }
.doc-prose > :first-child { margin-top: 0; }
.doc-prose h1, .doc-prose h2, .doc-prose h3, .doc-prose h4 { color: var(--doc-heading); line-height: 1.25; margin: 1.4em 0 0.5em; font-weight: 650; }
.doc-prose h1 { font-size: 1.7em; } .doc-prose h2 { font-size: 1.35em; } .doc-prose h3 { font-size: 1.12em; }
.doc-prose p, .doc-prose li { color: var(--doc-fg); }
.doc-prose a { color: var(--doc-link); text-decoration: underline; text-underline-offset: 2px; }
.doc-prose code { font: 0.9em ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--doc-code-bg); padding: 1px 5px; border-radius: 4px; }
.doc-prose pre { margin: 1em 0; border-radius: 6px; overflow-x: auto; }
.doc-prose pre code { background: none; padding: 0; font-size: 0.86em; line-height: 1.5; display: block; }
.doc-prose blockquote { margin: 1em 0; padding: 0 1em; border-left: 3px solid var(--doc-quote); color: var(--doc-muted); }
.doc-prose table { border-collapse: collapse; margin: 1em 0; display: block; overflow-x: auto; }
.doc-prose th, .doc-prose td { border: 1px solid var(--doc-quote); padding: 5px 10px; text-align: left; }
.doc-prose th { background: var(--doc-code-bg); font-weight: 650; }
.doc-prose img { max-width: 100%; }
.doc-prose hr { border: 0; border-top: 1px solid var(--doc-quote); margin: 1.5em 0; }
.doc-prose li + li { margin-top: 0.15em; }
` : '';
  return `<style>${base}${shiki}${wrap}${proseCss}</style>`;
}

const PROSE_NAMES = ['link', 'muted', 'quote', 'code-bg', 'heading'];
// The --doc-x: var(--doc-x-<mode>) remaps for one mode, for every colour a frame carries.
function MODE_REMAP(mode) {
  return ['bg', 'fg', ...PROSE_NAMES].map((k) => `--doc-${k}:var(--doc-${k}-${mode});`).join('');
}

// Build the srcdoc for a doc frame. `bodyHtml` is already-rendered, trusted markup (from
// Shiki or markdown-it with html:false) — never raw file content. `pairJson` is the two
// TextMate palettes the frame is rendered for, as Shiki theme JSON, from which every colour
// is derived; `mode` is which half to show first.
export function buildDoc(bodyHtml, { mode = 'light', pairJson, kind = 'code' } = {}) {
  const m = mode === 'dark' ? 'dark' : 'light';
  const v = docColorVars(pairJson);
  const cls = kind === 'prose' ? 'doc-prose' : 'doc-code';
  return `<!doctype html><html data-mode="${m}"><head><meta charset="utf-8">${docStyles({ prose: kind === 'prose' })}</head><body class="${cls}" style="${v}">${bodyHtml}</body></html>`;
}

// Create the iframe. Returns the element; the caller appends it and keeps a handle to call
// setMode (below). The frame is same-origin so the host can style it; it cannot run script.
export function makeDocFrame(docHtml) {
  const frame = document.createElement('iframe');
  frame.className = 'item-doc-frame';
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('tabindex', '-1');
  frame.setAttribute('scrolling', 'yes');
  frame.srcdoc = docHtml;
  return frame;
}

// Flip a mounted frame between light and dark without touching its content.
export function setDocMode(frame, mode) {
  if (!frame) return;
  const el = frame.contentDocument?.documentElement;
  if (el) el.dataset.mode = mode === 'dark' ? 'dark' : 'light';
}
