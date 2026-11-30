// The one place a read-only generated document is built for an item: a sandboxed iframe
// (srcdoc) carrying its own stylesheet, plus the shared syntax highlighter.
//
// Shared by the text item (src/items/text.js) and the markdown item (src/items/markdown.js).
// Both render ONCE into an iframe whose document carries data-mode="light|dark"; the page's
// stylesheet picks light or dark from the SAME markup, so a theme switch flips one attribute
// and never re-highlights or re-renders (see makeDocFrame / setMode).
//
// Sandboxing (plan invariant 12): sandbox="allow-same-origin" and NO allow-scripts. The
// frame cannot run script; with markdown-it's html:false the source cannot even contain any.
//
// Shiki is bundled by esbuild — every grammar and both themes are imported statically, the
// regex engine is the pure-JS one (no WASM), so nothing is fetched at runtime (invariant 4).

import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import oneLight from '@shikijs/themes/one-light';
// The vendored VS Code theme (sainnhe/sonokai-vscode, MIT; see themes/SONOKAI-LICENSE).
// @shikijs/themes does not ship Sonokai. Imported as a module so esbuild inlines it.
import sonokaiJson from '../../themes/sonokai-default.json' with { type: 'json' };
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

export const LIGHT_TM = 'one-light';
export const DARK_TM = 'sonokai';
export const PLAIN = 'text';

// The curated grammars (plan §9). A dropped .html stays a live HTML item; the html grammar
// is only ever used for ```html fences inside markdown.
const LANGS = [javascript, typescript, tsx, jsx, css, python, bash, rust, go, c, cpp, java, kotlin, ruby, json, yaml, toml, ini, sql, markdown, docker, make, htmlLang];

// ---------- theme normalisation (pure; Node-testable) ----------

// Make a VS Code theme JSON loadable by Shiki under a stable, lower-cased id.
//
// Shiki finds a theme by EXACT match on its `name`, and the vendored file says "Sonokai".
// The ONLY change needed is the lower-cased name. Do NOT add a `settings` key: this file's
// tokenColors[0] is already the global background/foreground rule, and a top-level
// `settings` entry overrides every scoped rule (verified: all tokens collapse to the
// foreground colour). Returns a new object; the vendored file is never edited.
export function normaliseTheme(json, name = 'sonokai') {
  if (!json || typeof json !== 'object' || !Array.isArray(json.tokenColors)) return null;
  return { ...json, name };
}

// The theme's default background / foreground. Shiki reads these from the first GLOBAL rule
// (a tokenColors entry with no scope), falling back to the editor colours.
export function themeColors(json) {
  const s = json?.tokenColors?.find((t) => t && t.settings && !t.scope)?.settings || {};
  const bg = s.background || json?.colors?.['editor.background'] || null;
  const fg = s.foreground || json?.colors?.['editor.foreground'] || null;
  return { bg, fg };
}

// Both palettes for one frame: the light and dark TextMate themes' bg/fg as CSS variables,
// named so [data-mode] can choose. Computed once; the frame's <body> carries them inline.
export const DOC_COLORS = (() => {
  const light = themeColors(oneLight);
  const dark = themeColors(normaliseTheme(sonokaiJson));
  const vars = { bg: { light: light.bg, dark: dark.bg }, fg: { light: light.fg, dark: dark.fg } };
  return Object.entries(vars).map(([k, { light: l, dark: d }]) => `--doc-${k}-light:${l};--doc-${k}-dark:${d};`).join('');
})();

// Prose (markdown) accents per mode, taken from the same TextMate palettes as the code
// tokens so a document reads as one piece: link = the theme's blue, muted = its comment
// colour, quote/border = a soft step from the background, inline-code bg a faint tint.
// Returns the --doc-<name>-light / --doc-<name>-dark pairs as one inline-style string;
// docStyles() remaps --doc-<name> from the pair by [data-mode], as it does for bg/fg.
const PROSE_NAMES = ['link', 'muted', 'quote', 'code-bg', 'heading'];
const PROSE = {
  light: { link: '#4078f2', muted: '#a0a1a7', quote: '#d0d3d9', 'code-bg': 'rgba(0, 60, 120, 0.06)', heading: '#383a42' },
  dark: { link: '#76cce0', muted: '#7f8490', quote: '#3a3d45', 'code-bg': 'rgba(255, 255, 255, 0.06)', heading: '#e2e2e3' },
};
export function proseColors() {
  return PROSE_NAMES.map((k) => `--doc-${k}-light:${PROSE.light[k]};--doc-${k}-dark:${PROSE.dark[k]};`).join('');
}
// The --doc-x: var(--doc-x-<mode>) remaps for one mode, for every colour a frame carries.
function MODE_REMAP(mode) {
  return ['bg', 'fg', ...PROSE_NAMES].map((k) => `--doc-${k}:var(--doc-${k}-${mode});`).join('');
}

// ---------- highlighter singleton ----------

let highlighterPromise = null;
let highlighter = null;
export function getHighlighter() {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [oneLight, normaliseTheme(sonokaiJson)],
      langs: LANGS,
      engine: createJavaScriptRegexEngine(),
    }).then((hl) => { highlighter = hl; LOADED = new Set(hl.getLoadedLanguages()); return hl; });
  }
  return highlighterPromise;
}

// Every id Shiki will accept — each grammar's name plus its aliases (`js`, `py`, `ts`, `rs`,
// `bash`, `dockerfile`, …). Taken from the highlighter itself once it is loaded, so it is
// exactly what codeToHtml resolves. (The grammar modules expose their fields through
// getters, not own enumerable properties, so they cannot be read off the import objects.)
let LOADED = new Set();
export function isKnownLang(lang) {
  return typeof lang === 'string' && LOADED.has(lang.toLowerCase());
}

// Resolve once the highlighter is loaded. Callers that need a SYNCHRONOUS highlight
// (markdown-it's fence callback) await this first; see highlightDualSync.
export async function readyHighlighter() { await getHighlighter(); }

// Synchronous highlight — only valid after readyHighlighter() has resolved. Throws if the
// highlighter is not loaded yet (a programming error, not a file error).
export function highlightDualSync(code, lang) {
  if (!highlighter) throw new Error('highlightDualSync before readyHighlighter()');
  const use = isKnownLang(lang) ? lang.toLowerCase() : PLAIN;
  return highlighter.codeToHtml(code ?? '', { lang: use, themes: { light: LIGHT_TM, dark: DARK_TM } });
}

// Highlight `code` once for BOTH themes. The markup carries the light colours as plain
// `color:` and the dark ones as `--shiki-dark` custom properties; the frame's stylesheet
// picks one set by data-mode. An unknown or missing lang renders as plain text.
// Returns the inner HTML (<pre class="shiki …"><code>…</code></pre>), never throws.
export async function highlightDual(code, lang) {
  await readyHighlighter();
  return highlightDualSync(code, lang);
}

// ---------- the frame ----------

// The stylesheet every doc frame embeds. One render serves both modes: Shiki's dual-theme
// output writes the LIGHT colour as a plain inline `color:` and the DARK one as a
// `--shiki-dark` custom property (plus `--shiki-dark-bg` on the <pre>); [data-mode="dark"]
// overrides the inline light values — the one place !important is warranted, since an
// attribute selector cannot beat an inline style otherwise.
// `prose` adds the markdown stylesheet; colours arrive as --doc-* variables on <body>.
export function docStyles({ prose = false } = {}) {
  const shiki = `
.shiki { margin: 0; padding: 12px 14px; min-height: 100%; font: 12.5px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; tab-size: 4; }
.shiki code { display: block; font: inherit; background: none; }
.shiki .line { display: block; }
[data-mode="dark"] .shiki { background-color: var(--shiki-dark-bg) !important; color: var(--shiki-dark) !important; }
[data-mode="dark"] .shiki span { color: var(--shiki-dark) !important; font-style: var(--shiki-dark-font-style, inherit) !important; font-weight: var(--shiki-dark-font-weight, inherit) !important; text-decoration: var(--shiki-dark-text-decoration, inherit) !important; }`;
  const base = `
html, body { margin: 0; min-height: 100%; }
body { background: var(--doc-bg); color: var(--doc-fg); overflow: auto; -webkit-text-size-adjust: 100%; }
/* the frame carries both palettes (DOC_COLORS / proseColors); the mode picks one */
[data-mode="light"] {${MODE_REMAP('light')}}
[data-mode="dark"]  {${MODE_REMAP('dark')}}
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

// Build the srcdoc for a doc frame. `bodyHtml` is already-rendered, trusted markup (from
// Shiki or markdown-it with html:false) — never raw file content. `extra` is an optional
// inline-style string of further --doc-x-light/-dark pairs (markdown: proseColors()).
export function buildDoc(bodyHtml, { mode = 'light', extra = '', kind = 'code' } = {}) {
  const m = mode === 'dark' ? 'dark' : 'light';
  const v = DOC_COLORS + (typeof extra === 'string' ? extra : '');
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

// Which mode a theme id resolves to. The app's theme files declare mode= in their header;
// docframe only needs the resulting light/dark, which main.js passes down through the board.
export function docModeOf(themeId, index) {
  return index?.themes?.find((t) => t.id === themeId)?.mode || 'dark';
}
