// Unit tests for the text / markdown item machinery: the extension table, the language
// map, UTF-8 decoding, the highlighter's dual-theme output, and markdown rendering.
// Nothing here touches the DOM. import.js pulls in items/pdf.js, which reads
// document.baseURI at module scope (for its viewer URL), so `document` is stubbed for the
// instant that import takes — typeForFile itself is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.document ??= { baseURI: 'http://localhost/' };
const { typeForFile } = await import('../src/import.js');
delete globalThis.document;

import { langForPath, isTextFile, initialSize } from '../src/items/text.js';
import { fenceLang, renderMarkdown } from '../src/items/markdown.js';
import { decodeText, fetchText, TYPE_LABEL } from '../src/items/common.js';
import { normaliseTheme, themeColors, highlightDual, isKnownLang, readyHighlighter, buildDoc, docStyles, docColorVars, paletteJson, proseFromTm, mixHex, tmScopeColor, resolveTm, isTm, tmIds, DEFAULT_PALETTE, FALLBACK_TM } from '../src/items/docframe.js';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const F = (name, type = '') => ({ name, type });

// ---------- typeForFile: which dropped files become what ----------

test('typeForFile: new document types are recognised', () => {
  for (const n of ['notes.md', 'README.MD', 'notes.markdown']) assert.equal(typeForFile(F(n)), 'markdown', n);
  for (const n of ['a.txt', 'notes.txt', 'debug.log', 'a.text']) assert.equal(typeForFile(F(n)), 'text', n);
  for (const n of ['main.py', 'app.js', 'index.ts', 'Comp.tsx', 'Card.jsx', 'style.css', 'run.sh', 'lib.rs', 'main.go', 'a.c', 'a.h', 'a.cc', 'a.cpp', 'a.hpp', 'A.java', 'B.kt', 'c.rb', 'd.json', 'e.jsonc', 'f.yml', 'g.yaml', 'h.toml', 'i.ini', 'j.cfg', 'k.conf', 'q.sql', 'Dockerfile', 'Makefile', 'makefile', 'GNUmakefile']) {
    assert.equal(typeForFile(F(n)), 'text', n);
  }
  assert.equal(typeForFile(F('Dockerfile.prod')), null, 'a dotted name is not recognised (no special cases)');
});

test('typeForFile: .html stays a live HTML item; existing types unchanged', () => {
  assert.equal(typeForFile(F('page.html')), 'html');
  assert.equal(typeForFile(F('page.htm')), 'html');
  assert.equal(typeForFile(F('doc.pdf')), 'pdf');
  assert.equal(typeForFile(F('pic.png')), 'image');
  assert.equal(typeForFile(F('clip.mp4')), 'video');
});

test('typeForFile: unknown files are ignored, even with a text/plain MIME type', () => {
  for (const n of ['a.unknown', 'archive.zip', 'binary.bin', 'data.csv']) assert.equal(typeForFile(F(n, 'text/plain')), null, n);
  // A text/plain MIME with a known CODE extension is a text item; with no extension → ignored.
  assert.equal(typeForFile(F('x.py', 'text/plain')), 'text');
  assert.equal(typeForFile(F('README', 'text/plain')), null);
  // Case-insensitive extensions.
  assert.equal(typeForFile(F('MAIN.PY')), 'text');
});

test('typeForFile: a dropped .md is a markdown item, never a text item (table order)', () => {
  assert.equal(typeForFile(F('x.md')), 'markdown');
  assert.equal(typeForFile(F('x.markdown')), 'markdown');
});

// ---------- langForPath ----------

test('langForPath maps the curated extensions and names to Shiki ids', () => {
  const expect = {
    'a.js': 'javascript', 'a.mjs': 'javascript', 'a.cjs': 'javascript', 'a.ts': 'typescript', 'a.tsx': 'tsx', 'a.jsx': 'jsx',
    'a.css': 'css', 'a.py': 'python', 'a.sh': 'bash', 'a.bash': 'bash', 'a.zsh': 'bash', 'a.rs': 'rust', 'a.go': 'go',
    'a.c': 'c', 'a.h': 'c', 'a.cc': 'cpp', 'a.cpp': 'cpp', 'a.hxx': 'cpp', 'a.hpp': 'cpp', 'a.java': 'java', 'a.kt': 'kotlin',
    'a.kts': 'kotlin', 'a.rb': 'ruby', 'a.json': 'json', 'a.jsonc': 'json', 'a.yml': 'yaml', 'a.yaml': 'yaml', 'a.toml': 'toml',
    'a.ini': 'ini', 'a.cfg': 'ini', 'a.conf': 'ini', 'a.sql': 'sql', 'a.md': 'markdown', 'media/Dockerfile': 'docker',
    'Dockerfile': 'docker', 'Makefile': 'make', 'makefile': 'make', 'GNUmakefile': 'make', 'a.dockerfile': 'docker',
  };
  for (const [p, lang] of Object.entries(expect)) assert.equal(langForPath(p), lang, p);
  assert.equal(langForPath('Dockerfile.prod'), null, 'dotted names are not special-cased');
  assert.equal(langForPath('a.txt'), null, 'plain text has no grammar');
  assert.equal(langForPath('a.unknown'), null);
  assert.equal(langForPath(''), null);
  assert.equal(langForPath(null), null);
});

test('isTextFile agrees with typeForFile for every text extension', () => {
  assert.ok(isTextFile('a.txt'));
  assert.ok(isTextFile('Dockerfile'));
  assert.ok(isTextFile('a.py'));
  assert.ok(!isTextFile('a.zip'));
  // .md is a text file by grammar, but typeForFile routes it to markdown first — both facts hold.
  assert.ok(isTextFile('a.md'));
  assert.equal(typeForFile(F('a.md')), 'markdown');
  assert.deepEqual(initialSize(), { w: 720, h: 540 });
});

test('fenceLang resolves info strings through the same table, plain for unknown', async () => {
  await readyHighlighter(DEFAULT_PALETTE); // fenceLang consults the highlighter's id set
  assert.equal(fenceLang('python'), 'python');
  assert.equal(fenceLang('js title=x.js'), 'js', 'first word only, as a Shiki alias (codeToHtml accepts it)');
  assert.equal(fenceLang('TS'), 'ts', 'lower-cased (Shiki alias)');
  assert.equal(fenceLang('dockerfile'), 'dockerfile', 'a Shiki alias in its own right');
  assert.equal(fenceLang('json'), 'json');
  assert.equal(fenceLang('brainfuck'), null, 'no grammar → plain');
  assert.equal(fenceLang(''), null);
  assert.equal(fenceLang(undefined), null);
});

// ---------- decodeText / fetchText (invariant 11) ----------

test('decodeText: valid UTF-8 decodes, BOM is stripped, invalid bytes → null', () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(decodeText(enc('hello é 日本')), 'hello é 日本');
  assert.equal(decodeText(enc('\ufeffhello')), 'hello', 'leading BOM stripped');
  assert.equal(decodeText(enc('a\ufeffb')), 'a\ufeffb', 'only a LEADING BOM is stripped');
  const latin1 = readFileSync(join(fixtures, 'latin1.txt'));
  assert.equal(decodeText(latin1), null, 'the latin1 fixture is not valid UTF-8');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0xfd])), null);
  assert.equal(decodeText('a string'), null, 'not bytes');
  assert.equal(decodeText(null), null);
  assert.equal(decodeText(new ArrayBuffer(0)), '', 'empty is valid');
});

test('fetchText: null on missing src, non-OK response, network error, or invalid UTF-8', async () => {
  assert.equal(await fetchText(''), null);
  assert.equal(await fetchText(null), null);
  const realFetch = globalThis.fetch;
  const resp = (ok, body) => async () => ({ ok, arrayBuffer: async () => body });
  try {
    globalThis.fetch = resp(false, new ArrayBuffer(0));
    assert.equal(await fetchText('media/missing.txt'), null, '404 → null');
    globalThis.fetch = async () => { throw new Error('network'); };
    assert.equal(await fetchText('media/x.txt'), null, 'network error → null');
    globalThis.fetch = resp(true, readFileSync(join(fixtures, 'latin1.txt')));
    assert.equal(await fetchText('media/latin1.txt'), null, 'invalid UTF-8 → null');
    globalThis.fetch = resp(true, new TextEncoder().encode('\ufeffok').buffer);
    assert.equal(await fetchText('media/ok.txt'), 'ok', 'valid file decodes with BOM stripped');
    // The request URL is percent-encoded per segment.
    let seen = '';
    globalThis.fetch = async (u) => { seen = u; return { ok: true, arrayBuffer: async () => new TextEncoder().encode('x').buffer }; };
    await fetchText('media/a b/c#d.txt');
    assert.equal(seen, 'media/a%20b/c%23d.txt');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('TYPE_LABEL names the new types', () => {
  assert.equal(TYPE_LABEL.text, 'Text');
  assert.equal(TYPE_LABEL.markdown, 'Markdown');
});

// ---------- normaliseTheme + the highlighter ----------

test('normaliseTheme lower-cases the name and leaves tokenColors alone (no settings key)', () => {
  const json = JSON.parse(readFileSync(new URL('../themes/sonokai-default.json', import.meta.url), 'utf8'));
  const t = normaliseTheme(json);
  assert.equal(t.name, 'sonokai');
  assert.equal(t.type, 'dark');
  assert.equal(t.tokenColors, json.tokenColors, 'token rules are passed through untouched');
  assert.equal('settings' in t, false, 'no top-level settings: it would collapse every token to the foreground');
  assert.notEqual(t, json, 'a new object; the vendored file is never mutated');
  assert.equal(json.name, 'Sonokai', 'original untouched');
  assert.equal(normaliseTheme(null), null);
  assert.equal(normaliseTheme({ colors: {} }), null, 'no tokenColors → not a theme');
});

test('themeColors reads bg/fg from the global rule, falling back to editor colours', () => {
  const c = themeColors(normaliseTheme(JSON.parse(readFileSync(new URL('../themes/sonokai-default.json', import.meta.url), 'utf8'))));
  assert.deepEqual(c, { bg: '#2c2e34', fg: '#e2e2e3' });
  assert.deepEqual(themeColors({ tokenColors: [], colors: { 'editor.background': '#000', 'editor.foreground': '#fff' } }), { bg: '#000', fg: '#fff' });
  assert.deepEqual(themeColors({}), { bg: null, fg: null });
});

test('isKnownLang: the curated set and Shiki aliases, nothing more (after the highlighter loads)', async () => {
  await readyHighlighter(DEFAULT_PALETTE);
  for (const l of ['javascript', 'js', 'mjs', 'cjs', 'typescript', 'ts', 'python', 'py', 'bash', 'sh', 'shell', 'rust', 'rs', 'json', 'yaml', 'yml', 'docker', 'dockerfile', 'make', 'makefile', 'html', 'Dockerfile']) assert.ok(isKnownLang(l), l);
  assert.ok(!isKnownLang('brainfuck'));
  assert.ok(!isKnownLang(''));
  assert.ok(!isKnownLang(null));
  assert.ok(!isKnownLang(42));
});

test('highlightDual emits BOTH themes: light as inline color, dark as --shiki-dark; Sonokai colours are real', async () => {
  const html = await highlightDual('const a = 1;', 'javascript', DEFAULT_PALETTE);
  assert.match(html, /^<pre class="shiki shiki-themes one-light sonokai"/);
  assert.match(html, /--shiki-dark-bg:#2c2e34/, 'dark background is Sonokai');
  assert.match(html, /color:#383A42/, 'light foreground is one-light');
  // The Sonokai keyword colour for `const` — proves the vendored theme binds its scopes.
  assert.match(html, /--shiki-dark:#76CCE0/, '`const` is Sonokai blue');
  // Light value is a plain color, NOT a --shiki-light variable (Shiki emits none).
  assert.doesNotMatch(html, /--shiki-light:/);
});

test('THE POINT: the palette pair decides the colours — nothing is keyed on mode', async () => {
  // Same code, same "dark" slot, a DIFFERENT tm= in the theme file: the dark colours change.
  const sonokai = await highlightDual('const a = 1;', 'javascript', { light: 'one-light', dark: 'sonokai' });
  const monokai = await highlightDual('const a = 1;', 'javascript', { light: 'one-light', dark: 'monokai' });
  assert.match(monokai, /shiki-themes one-light monokai"/, 'the named palette is the one used');
  assert.match(monokai, /--shiki-dark-bg:#272822/, 'Monokai background, not Sonokai\'s');
  assert.doesNotMatch(monokai, /--shiki-dark-bg:#2c2e34/, 'Sonokai\'s background is gone');
  assert.notEqual(sonokai, monokai);
  // And the LIGHT slot is just as swappable — a theme file may name any palette for either.
  const latte = await highlightDual('const a = 1;', 'javascript', { light: 'catppuccin-latte', dark: 'sonokai' });
  assert.match(latte, /shiki-themes catppuccin-latte sonokai"/);
  assert.match(latte, /--shiki-dark-bg:#2c2e34/, 'the dark half is untouched by the light swap');
});

test('an unknown tm= resolves to the per-mode fallback and says so (the only time mode is consulted)', () => {
  const quiet = (fn) => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };
  assert.equal(resolveTm('monokai', 'dark'), 'monokai', 'a bundled tm= is honoured as named');
  assert.equal(resolveTm('sonokai', 'light'), 'sonokai', 'even "against" the mode — the file decides, not the mode');
  assert.equal(quiet(() => resolveTm('no-such-theme', 'light')), FALLBACK_TM.light);
  assert.equal(quiet(() => resolveTm('no-such-theme', 'dark')), FALLBACK_TM.dark);
  assert.equal(resolveTm(undefined, 'dark'), FALLBACK_TM.dark, 'no tm= at all → fallback, no warning');
  assert.ok(isTm('monokai') && isTm('sonokai') && !isTm('Monokai') && !isTm('nope') && !isTm(null), 'lookup is exact and case-sensitive');
  assert.ok(tmIds().length >= 65 && tmIds().includes('sonokai') && tmIds().includes('one-light'), `registry exposes every published palette + sonokai (${tmIds().length})`);
});

test('highlightDual: unknown or missing lang falls back to plain text, escaping markup', async () => {
  for (const lang of ['brainfuck', '', null, undefined]) {
    const html = await highlightDual('<b> & "x"</b>', lang, DEFAULT_PALETTE);
    // Plain mode uses Shiki's own escaper (hex entities); either way no live markup survives.
    assert.doesNotMatch(html, /<b>|<\/b>|<\/code><\/pre>[^<]*<[^/]/, String(lang));
    assert.match(html, /&#x3C;b>|&lt;b>/, '< is escaped');
    assert.match(html, /&#x26;|&amp;/, '& is escaped');
    assert.doesNotMatch(html, /<b>/, 'no live tag survives');
  }
  assert.doesNotMatch(await highlightDual('', 'python', DEFAULT_PALETTE), /<span style=/, 'empty input: no coloured tokens');
});

// ---------- buildDoc / docStyles ----------

test('buildDoc produces a sandbox-ready srcdoc carrying both palettes and the mode', async () => {
  await readyHighlighter(DEFAULT_PALETTE);
  const pj = paletteJson(DEFAULT_PALETTE);
  const doc = buildDoc('<pre class="shiki"></pre>', { mode: 'dark', pairJson: pj });
  assert.match(doc, /^<!doctype html><html data-mode="dark"><head><meta charset="utf-8"><style>/);
  assert.match(doc, /<body class="doc-code" style="/);
  assert.match(doc, /--doc-bg-light:#FAFAFA;--doc-bg-dark:#2c2e34;/, 'both backgrounds, from the palettes');
  assert.match(doc, /--doc-fg-light:#383A42;--doc-fg-dark:#e2e2e3;/, 'both foregrounds, from the palettes');
  assert.match(doc, /\[data-mode="dark"\]\s+\{--doc-bg:var\(--doc-bg-dark\);--doc-fg:var\(--doc-fg-dark\);/);
  assert.doesNotMatch(doc, /<script/, 'the document carries no script');
  assert.equal(buildDoc('x', { mode: 'neon', pairJson: pj }).includes('data-mode="light"'), true, 'unknown mode → light');
  const prose = buildDoc('<p>x</p>', { mode: 'light', kind: 'prose', pairJson: pj });
  assert.match(prose, /<body class="doc-prose"/);
  assert.match(prose, /\.doc-prose h1, \.doc-prose h2/);
  assert.doesNotMatch(buildDoc('x', { kind: 'code', pairJson: pj }), /doc-prose h1/, 'code frames carry no prose rules');
  assert.equal(docColorVars({ light: null, dark: null }), '', 'no palettes loaded → no colour variables (never a crash)');
});

test('every colour a frame carries is derived from its palettes — swap the palette, the frame changes', async () => {
  await readyHighlighter({ light: 'one-light', dark: 'sonokai' });
  await readyHighlighter({ light: 'catppuccin-latte', dark: 'monokai' });
  const a = docColorVars(paletteJson({ light: 'one-light', dark: 'sonokai' }));
  const b = docColorVars(paletteJson({ light: 'catppuccin-latte', dark: 'monokai' }));
  assert.notEqual(a, b, 'a different pair yields different variables');
  assert.match(a, /--doc-bg-dark:#2c2e34;/);            // sonokai
  assert.match(b, /--doc-bg-dark:#272822;/);            // monokai
  assert.match(b, /--doc-bg-light:#eff1f5;/i, 'catppuccin-latte background for the light half');
  // Every name the stylesheet remaps is present, for both halves, in both pairs.
  const names = [...docStyles({ prose: true }).matchAll(/--doc-([a-z-]+):var\(--doc-\1-(light|dark)\);/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(names)].sort(), ['bg', 'code-bg', 'fg', 'heading', 'link', 'muted', 'quote']);
  for (const n of names) for (const v of [a, b]) assert.match(v, new RegExp(`--doc-${n}-light:`), `${n} light`) ?? assert.match(v, new RegExp(`--doc-${n}-dark:`), `${n} dark`);
  // Not a single hard-coded colour: every value traces to a palette (fg/bg or a scope in it).
  const sonokai = paletteJson({ light: 'one-light', dark: 'sonokai' }).dark;
  const prose = proseFromTm(sonokai);
  assert.equal(prose.heading, themeColors(sonokai).fg, 'heading = the palette foreground');
  assert.equal(prose.muted, tmScopeColor(sonokai, /comment/), 'muted = the palette comment colour');
  assert.equal(prose['code-bg'], mixHex(themeColors(sonokai).bg, themeColors(sonokai).fg, 0.07), 'code-bg = a step from bg toward fg');
});

test('mixHex blends #rgb / #rrggbb and rejects junk', () => {
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixHex('#000', '#fff', 0.25), '#404040');
  assert.equal(mixHex('#2c2e34', '#e2e2e3', 0), '#2c2e34', 'amount 0 = unchanged');
  assert.equal(mixHex('#2c2e34', '#e2e2e3', 1), '#e2e2e3', 'amount 1 = target');
  assert.equal(mixHex('nope', '#fff', 0.5), null);
  assert.equal(mixHex('#fff', null, 0.5), null);
});

test('docStyles: dark mode overrides inline light colours with !important (the one justified use)', () => {
  const css = docStyles();
  assert.match(css, /\[data-mode="dark"\] \.shiki span \{ color: var\(--shiki-dark\) !important;/);
  assert.match(css, /\[data-mode="dark"\] \.shiki \{ background-color: var\(--shiki-dark-bg\) !important;/);
  assert.equal((css.match(/!important/g) || []).length, 6, '!important only where it must beat inline styles');
});

// ---------- markdown rendering ----------

test('renderMarkdown: headings, lists, tables, fences; raw HTML is escaped (invariant 12)', async () => {
  const src = readFileSync(join(fixtures, 'notes.md'), 'utf8');
  const html = await renderMarkdown(src, DEFAULT_PALETTE);
  assert.match(html, /<h1>Release notes<\/h1>/);
  assert.match(html, /<h2>Changes<\/h2>/);
  assert.match(html, /<strong>markdown item<\/strong>/);
  assert.match(html, /<em>emphasis<\/em>/);
  assert.match(html, /<ul>\s*<li>Markdown, text and code files/);
  assert.match(html, /<table>\s*<thead>\s*<tr>\s*<th>Item<\/th>/);
  assert.match(html, /<td>720<\/td>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<code>code<\/code>/, 'inline code');
});

test('renderMarkdown: links open in a new tab with rel=noopener', async () => {
  const html = await renderMarkdown('[a](https://example.com) and [b](relative.md)', DEFAULT_PALETTE);
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener">a<\/a>/);
  assert.match(html, /<a href="relative\.md" target="_blank" rel="noopener">b<\/a>/);
});

test('renderMarkdown: a known fence is highlighted by Shiki; an unknown fence is escaped plain', async () => {
  const html = await renderMarkdown(readFileSync(join(fixtures, 'notes.md'), 'utf8'), DEFAULT_PALETTE);
  const fences = html.match(/<pre[\s\S]*?<\/pre>/g) || [];
  assert.equal(fences.length, 2);
  assert.match(fences[0], /<pre class="shiki shiki-themes one-light sonokai"/, 'python fence is highlighted');
  assert.match(fences[0], /--shiki-dark:/, 'and carries the dark palette');
  assert.doesNotMatch(fences[1], /class="shiki/, 'brainfuck fence is not highlighted');
  assert.match(fences[1], /<pre><code class="language-brainfuck">/, 'it falls through to markdown-it\'s plain fence');
});

test('renderMarkdown: <script> and onerror never survive into the output', async () => {
  const html = await renderMarkdown(readFileSync(join(fixtures, 'script.md'), 'utf8'), DEFAULT_PALETTE);
  assert.doesNotMatch(html, /<script/);
  assert.doesNotMatch(html, /<img /);
  assert.doesNotMatch(html, /onerror="/);
  assert.match(html, /&lt;script&gt;window\.__pwned = 1; alert\('x'\);&lt;\/script&gt;/);
  assert.match(html, /<p>Normal text after the script tag\.<\/p>/);
  assert.equal(await renderMarkdown('', DEFAULT_PALETTE), '');
});

test('renderMarkdown: fences follow the palette pair, so a theme file\'s tm= reaches markdown code too', async () => {
  const src = '```python\nconst = 1\n```\n';
  const a = await renderMarkdown(src, { light: 'one-light', dark: 'sonokai' });
  const b = await renderMarkdown(src, { light: 'one-light', dark: 'monokai' });
  assert.match(a, /shiki-themes one-light sonokai"/);
  assert.match(b, /shiki-themes one-light monokai"/, 'the fence re-colours for the new pair');
});
