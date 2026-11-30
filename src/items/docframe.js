// The one place a read-only generated document is built for an item: a sandboxed iframe
// (srcdoc) carrying its own stylesheet, plus the shared syntax highlighter.
//
// Shared by the text item (src/items/text.js) and the markdown item (src/items/markdown.js).
//
// WHICH colours a document gets is not decided here. Each app theme file declares its own
// TextMate palette in its header (`tm=sonokai`, `tm=monokai`, …) and that declaration is the
// single source of truth: nothing in this module maps light or dark to a palette. A frame is
// rendered for a PAIR of palettes — the one the installed light theme names and the one the
// installed dark theme names — so the 3-way mode toggle flips it by attribute alone. When a
// theme is picked whose `tm=` differs from the pair a frame was built with, the frame is
// re-rendered for the new pair (board.setTheme → view.setPalette).
//
// Sandboxing (plan invariant 12): sandbox="allow-same-origin" and NO allow-scripts. The
// frame cannot run script; with markdown-it's html:false the source cannot even contain any.
//
// Grammars are imported statically and inlined. TextMate palettes are lazy: each lives in its
// own esbuild chunk (src/tm-registry.generated.js) and is fetched only when a theme file names
// it, from build/ — never the network (invariant 4).

import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { loadPublishedTm, PUBLISHED_TM_IDS } from '../core/tm-registry.generated.js';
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

export const PLAIN = 'text';
// The fallback palette when a theme file's `tm=` names nothing that is bundled. A per-mode
// default is the ONE place a mode is consulted, and only after the file's own declaration
// failed to resolve; the warning below makes that visible rather than silent.
export const FALLBACK_TM = { light: 'one-light', dark: 'sonokai' };
// The pair a frame is built for before the theme files have been read, and the fallback for a
// board that has none. Equals FALLBACK_TM by construction — a theme-less app still has colours.
export const DEFAULT_PALETTE = { light: FALLBACK_TM.light, dark: FALLBACK_TM.dark };

// The curated grammars (plan §9). A dropped .html stays a live HTML item; the html grammar
// is only ever used for ```html fences inside markdown.
const LANGS = [javascript, typescript, tsx, jsx, css, python, bash, rust, go, c, cpp, java, kotlin, ruby, json, yaml, toml, ini, sql, markdown, docker, make, htmlLang];

// ---------- TextMate palette registry ----------

// Make the vendored VS Code theme loadable by Shiki under a stable, lower-cased id. Shiki
// finds a theme by EXACT match on its `name`, and the vendored file says "Sonokai". The ONLY
// change needed is the lower-cased name. Do NOT add a `settings` key: this file's
// tokenColors[0] is already the global background/foreground rule, and a top-level `settings`
// entry overrides every scoped rule (verified: all tokens collapse to the foreground colour).
// Returns a new object; the vendored file is never edited.
export function normaliseTheme(json, name = 'sonokai') {
  if (!json || typeof json !== 'object' || !Array.isArray(json.tokenColors)) return null;
  return { ...json, name };
}

// Every palette id a `tm=` may legally name: all of @shikijs/themes plus the vendored Sonokai.
export function tmIds() {
  return [...PUBLISHED_TM_IDS, 'sonokai'].sort();
}

export function isTm(id) {
  return typeof id === 'string' && (id === 'sonokai' || PUBLISHED_TM_IDS.includes(id));
}

// Resolve a theme file's `tm=` to an id Shiki can load: the named palette when it is bundled,
// else the fallback for the theme file's mode (the only time mode is consulted). A theme file
// whose `tm=` is unknown is reported, never silently recoloured without a trace.
export function resolveTm(tm, mode = 'dark') {
  if (isTm(tm)) return tm;
  if (tm) console.warn(`themes: tm=${tm} is not a bundled TextMate theme; using ${FALLBACK_TM[mode === 'light' ? 'light' : 'dark']}`);
  return mode === 'light' ? FALLBACK_TM.light : FALLBACK_TM.dark;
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
const loadedTm = new Set();      // palette ids Shiki already holds
const loadedJson = new Map();    // palette id -> its theme JSON, for deriving prose colours

function getHighlighter() {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [], // nothing pre-loaded: a palette enters only when a theme file names it
      langs: LANGS,
      engine: createJavaScriptRegexEngine(),
    }).then((hl) => { highlighter = hl; LOADED = new Set(hl.getLoadedLanguages()); return hl; });
  }
  return highlighterPromise;
}

// Make sure Shiki holds the palette `id`. Resolves to the id actually loaded, or null when the
// palette could not be fetched (a missing chunk) so the caller can fall back.
async function ensureTm(id) {
  const hl = await getHighlighter();
  if (loadedTm.has(id)) return id;
  const json = id === 'sonokai' ? normaliseTheme(sonokaiJson) : await loadPublishedTm(id);
  if (!json) return null;
  await hl.loadTheme(json);
  loadedTm.add(id);
  loadedJson.set(id, json);
  return id;
}

// The theme JSON for both palettes of a `pair`, as { light, dark } — the shape docColorVars()
// consumes. Either half is null if that palette has not been loaded. Valid after
// readyHighlighter(pair).
export function paletteJson(pair) {
  const one = (id) => loadedJson.get(typeof id === 'string' ? id : '') || null;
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

// Load the highlighter and the two palettes `pair` names, so highlighting can then be
// synchronous (markdown-it's fence callback). Resolves once both are loaded.
export async function readyHighlighter(pair) {
  const [light, dark] = await Promise.all([ensureTm(pair.light), ensureTm(pair.dark)]);
  return { light: light || FALLBACK_TM.light, dark: dark || FALLBACK_TM.dark };
}

// Synchronous highlight — only valid after readyHighlighter(pair) has resolved for THIS pair.
// Throws if the highlighter is not loaded yet (a programming error, not a file error).
export function highlightDualSync(code, lang, pair) {
  if (!highlighter) throw new Error('highlightDualSync before readyHighlighter()');
  if (!pair?.light || !pair?.dark) throw new Error('highlightDualSync needs a palette pair');
  const use = isKnownLang(lang) ? lang.toLowerCase() : PLAIN;
  return highlighter.codeToHtml(code ?? '', { lang: use, themes: { light: pair.light, dark: pair.dark } });
}

// Highlight `code` once for BOTH palettes in `pair`. The markup carries the light colours as
// plain `color:` and the dark ones as `--shiki-dark` custom properties; the frame's stylesheet
// picks one set by data-mode. An unknown or missing lang renders as plain text.
// Returns the inner HTML (<pre class="shiki …"><code>…</code></pre>), never throws.
export async function highlightDual(code, lang, pair) {
  const p = await readyHighlighter(pair);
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
/* the frame carries both palettes (docColorVars); the mode picks one */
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
