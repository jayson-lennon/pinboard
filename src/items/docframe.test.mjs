// Unit tests for the doc frame builder: palette loading (a theme folder's palette.json, fetched
// by url), the dual-theme highlighter, the colours derived from a palette pair, and the sandboxed
// srcdoc. Nothing here touches the DOM — makeDocFrame / setDocMode need one and are covered by the
// e2e tier.
//
// The contract under test (docframe.js header): WHICH colours a document gets is decided by the
// theme folders' palette.json files, never by light/dark mode. A frame is built for a PAIR of
// palettes and the mode only picks which half of that pair is shown.
//
// Palettes are fetched by url under build/; here a fetch that serves the shipped theme folders
// from disk stands in for the server, so every test runs against the real palette files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normaliseTheme, themeColors, highlightDual, highlightDualSync, isKnownLang, readyHighlighter, ensurePalette, buildDoc, docStyles, docColorVars, paletteJson, proseFromTm, mixHex, tmScopeColor, DEFAULT_PALETTE } from './docframe.js';

// The url a shipped theme's palette is served at, and a fetch that serves the shipped folders.
const url = (id) => `themes/${id}/palette.json`;
const paletteFile = (id) => fileURLToPath(new URL(`../../themes/${id}/palette.json`, import.meta.url));
const sonokaiJson = () => JSON.parse(readFileSync(paletteFile('sonokai'), 'utf8'));
// A fetch over the shipped palette files: answers a palette's url with its file, 404s the rest,
// and records every request so a test can prove what was and was not fetched.
const fileFetch = (log = []) => async (u) => {
  log.push(u);
  const m = /^themes\/([a-z0-9-]+)\/palette\.json$/.exec(u);
  if (!m || !existsSync(paletteFile(m[1]))) return { ok: false, status: 404 };
  return { ok: true, json: async () => JSON.parse(readFileSync(paletteFile(m[1]), 'utf8')) };
};
// The options every call that may fetch a palette takes.
const IO = (log) => ({ fetch: fileFetch(log) });

const PAIR = { light: url('one-light'), dark: url('sonokai') };        // the default pair
const OTHER_DARK = { light: url('one-light'), dark: url('github-dark') };  // same light half, other dark half
const OTHER_LIGHT = { light: url('catppuccin-latte'), dark: url('sonokai') }; // other light half, same dark half
const CODE = 'const a = 1;';

// Run fn() with console.warn captured instead of printed. Returns { value, warned } and restores
// the real console.warn even when fn throws.
const captureWarn = async (fn) => {
  const warned = [];
  const real = console.warn;
  console.warn = (m) => warned.push(String(m));
  try { return { value: await fn(), warned }; } finally { console.warn = real; }
};

// ---------- the default pair: DEFAULT_PALETTE ----------

test('the default pair is the two shipped default palettes, by url', () => {
  // Given the module's DEFAULT_PALETTE.
  // When comparing it to the palettes the default light and dark themes ship.
  const want = { light: 'themes/one-light/palette.json', dark: 'themes/sonokai/palette.json' };

  // Then it is exactly that — a frame built before any theme is read, and a theme without a
  // palette, both take their colours from the themes the app ships.
  assert.deepEqual(DEFAULT_PALETTE, want);
});

test('the default pair is frozen, so nothing can re-point the fallback at runtime', () => {
  // Given the module's DEFAULT_PALETTE.

  // When asking whether it is frozen.
  const frozen = Object.isFrozen(DEFAULT_PALETTE);

  // Then it is — a theme with no palette must always fall back to a shipped palette, never to a
  // value some other slice has quietly replaced.
  assert.equal(frozen, true);
});

// ---------- normaliseTheme / themeColors ----------

test('normaliseTheme loads a palette under the name it is given and passes its token rules through untouched', () => {
  // Given the shipped Sonokai palette file, which calls itself "Sonokai".
  const json = sonokaiJson();

  // When normalising it for Shiki under its folder's id.
  const t = normaliseTheme(json, 'sonokai');

  // Then it is the same theme under the name Shiki will find, and the file is never mutated.
  assert.equal(t.name, 'sonokai');
  assert.equal(t.type, 'dark');
  assert.equal(t.tokenColors, json.tokenColors, 'token rules are passed through untouched');
  assert.notEqual(t, json, 'a new object; the palette file is never mutated');
  assert.equal(json.name, 'Sonokai', 'original untouched');
});

test('normaliseTheme falls back to the palette\'s own name, lower-cased, when no name is given', () => {
  // Given a palette JSON that names itself "Some Palette".
  const json = { name: 'Some Palette', tokenColors: [] };

  // When normalising it without a name.
  const t = normaliseTheme(json);

  // Then the name is the palette's own, lower-cased — never empty, which Shiki would reject.
  assert.equal(t.name, 'some palette');
});

test('normaliseTheme adds no top-level settings key, which would collapse every token to the foreground', () => {
  // Given the vendored Sonokai file, whose first token rule is already the global bg/fg.
  const json = sonokaiJson();

  // When normalising it.
  const t = normaliseTheme(json);

  // Then there is no `settings` key — Shiki would let it override every scoped rule.
  assert.equal('settings' in t, false, 'no top-level settings: it would collapse every token to the foreground');
});

test('normaliseTheme returns null for anything that is not a theme', () => {
  // Given inputs that carry no TextMate token rules.
  // When normalising them.
  const out = [null, { colors: {} }].map(normaliseTheme);

  // Then each is rejected rather than turned into an empty theme.
  assert.equal(out[0], null, 'null is not a theme');
  assert.equal(out[1], null, 'no tokenColors → not a theme');
});

test('themeColors reads the background and foreground from the global rule', () => {
  // Given the normalised Sonokai theme, whose first token rule has no scope.
  const theme = normaliseTheme(sonokaiJson(), 'sonokai');

  // When reading its default colours.
  const c = themeColors(theme);

  // Then they are the global rule's own values.
  assert.deepEqual(c, { bg: '#2c2e34', fg: '#e2e2e3' });
});

test('themeColors falls back to the editor colours when there is no global rule', () => {
  // Given a theme with no global rule but with editor colours.
  const theme = { tokenColors: [], colors: { 'editor.background': '#000', 'editor.foreground': '#fff' } };

  // When reading its default colours.
  const c = themeColors(theme);

  // Then the editor colours are used.
  assert.deepEqual(c, { bg: '#000', fg: '#fff' });
});

test('themeColors reports no colours for a theme that has none', () => {
  // Given a theme with neither a global rule nor editor colours.
  // When reading its default colours.
  const c = themeColors({});

  // Then both are null, so a caller can fall back — never a crash.
  assert.deepEqual(c, { bg: null, fg: null });
});

// ---------- the highlighter: readyHighlighter / isKnownLang ----------

test('isKnownLang accepts the curated grammars and their aliases, and nothing more', async () => {
  // Given a loaded highlighter and the language ids a dropped file may carry.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const known = ['javascript', 'js', 'mjs', 'cjs', 'typescript', 'ts', 'python', 'py', 'bash', 'sh', 'shell', 'rust', 'rs', 'json', 'yaml', 'yml', 'docker', 'dockerfile', 'make', 'makefile', 'html', 'Dockerfile'];

  // When asking which of them Shiki can highlight.
  const knownLangs = known.filter(isKnownLang);

  // Then every one is known — the list is taken from the highlighter, so it is exactly what renders.
  assert.deepEqual(knownLangs, known);
});

const UNKNOWN_LANGS = [
  ['brainfuck', 'a language Shiki does not bundle'],
  ['', 'an empty string'],
  [null, 'null'],
  [42, 'a number'],
];

for (const [lang, what] of UNKNOWN_LANGS) {
  test(`isKnownLang rejects ${what}`, async () => {
    // Given a loaded highlighter.
    await readyHighlighter(DEFAULT_PALETTE, IO());

    // When asking about the lang ${JSON.stringify(lang)}.
    const known = isKnownLang(lang);

    // Then it is not a language anything can be highlighted as.
    assert.equal(known, false);
  });
}

// ---------- the highlighter: highlightDual ----------

test('highlightDual emits BOTH themes: light as inline color, dark as --shiki-dark', async () => {
  // Given a line of JavaScript and the default palette pair.
  // When highlighting it for both palettes.
  const html = await highlightDual(CODE, 'javascript', DEFAULT_PALETTE, IO());

  // Then the one markup carries both halves, named after the palettes it was built for.
  assert.match(html, /^<pre class="shiki shiki-themes one-light sonokai"/);
  assert.match(html, /--shiki-dark-bg:#2c2e34/, 'dark background is Sonokai');
  assert.match(html, /color:#383A42/, 'light foreground is one-light');
  assert.doesNotMatch(html, /--shiki-light:/, 'Shiki emits no --shiki-light colour variable; the light value is the plain color');
});

test('highlightDual colours a keyword with the scope colour the vendored theme gives it', async () => {
  // Given a line of JavaScript and the default palette pair.
  // When highlighting it for both palettes.
  const html = await highlightDual(CODE, 'javascript', DEFAULT_PALETTE, IO());

  // Then `const` carries Sonokai's blue on the dark side — proof the vendored theme binds its scopes.
  assert.match(html, /--shiki-dark:#76CCE0/, '`const` is Sonokai blue');
});

test('the dark half of the pair decides the dark colours: a different theme folder\'s palette changes them', async () => {
  // Given the same code in the same "dark" slot, for two dark theme folders with different palettes.
  const sonokai = await highlightDual(CODE, 'javascript', PAIR, IO());
  const github = await highlightDual(CODE, 'javascript', OTHER_DARK, IO());
  const githubBg = themeColors(JSON.parse(readFileSync(paletteFile('github-dark'), 'utf8'))).bg;

  // When comparing the two renders.
  const differs = sonokai !== github;

  // Then the dark colours follow the folder's palette, not the mode.
  assert.equal(differs, true, 'a different palette.json yields different markup');
  assert.match(github, /shiki-themes one-light github-dark"/, 'the folder\'s palette is the one used');
  assert.ok(github.includes(`--shiki-dark-bg:${githubBg}`), `GitHub Dark's background ${githubBg}, not Sonokai's`);
  assert.doesNotMatch(github, /--shiki-dark-bg:#2c2e34/, 'Sonokai\'s background is gone');
});

test('the light half of the pair decides the light colours: a different theme folder\'s palette changes them', async () => {
  // Given the same code with the dark half held fixed, for two light theme folders with different palettes.
  const oneLight = await highlightDual(CODE, 'javascript', PAIR, IO());
  const latte = await highlightDual(CODE, 'javascript', OTHER_LIGHT, IO());

  // When comparing the two renders.
  const differs = oneLight !== latte;

  // Then the light colours follow the named palette, and the dark half is untouched by the swap.
  assert.equal(differs, true, 'swapping the light palette yields different markup');
  assert.match(latte, /shiki-themes catppuccin-latte sonokai"/);
  assert.match(latte, /--shiki-dark-bg:#2c2e34/, 'the dark half is untouched by the light swap');
});

test('highlightDual renders an unknown lang as plain text with its markup escaped', async () => {
  // Given source holding live HTML and a lang Shiki does not know.
  const langs = ['brainfuck', '', null, undefined];
  await readyHighlighter(DEFAULT_PALETTE, IO());

  // When highlighting it for each such lang.
  const htmls = await Promise.all(langs.map((lang) => highlightDual('<b> & "x"</b>', lang, DEFAULT_PALETTE, IO())));

  // Then nothing survives as a live tag — Shiki's own escaper turns the markup into entities.
  for (const [i, html] of htmls.entries()) {
    assert.doesNotMatch(html, /<b>|<\/b>|<\/code><\/pre>[^<]*<[^/]/, String(langs[i]));
    assert.match(html, /&#x3C;b>|&lt;b>/, '< is escaped');
    assert.match(html, /&#x26;|&amp;/, '& is escaped');
  }
});

test('highlightDual emits no coloured token for empty input', async () => {
  // Given an empty source and a known lang.
  await readyHighlighter(DEFAULT_PALETTE, IO());

  // When highlighting it.
  const html = await highlightDual('', 'python', DEFAULT_PALETTE, IO());

  // Then there is no coloured span at all.
  assert.doesNotMatch(html, /<span style=/, 'empty input: no coloured tokens');
});

test('highlightDualSync returns the same markup as highlightDual once the pair is loaded', async () => {
  // Given a pair that has been made ready.
  await readyHighlighter(DEFAULT_PALETTE, IO());

  // When highlighting the same code through the synchronous path.
  const sync = highlightDualSync(CODE, 'javascript', DEFAULT_PALETTE);

  // Then it is what the async path produced for that pair.
  assert.equal(sync, await highlightDual(CODE, 'javascript', DEFAULT_PALETTE, IO()));
});

test('highlightDualSync throws when called before the highlighter is ready', async () => {
  // Given a fresh Node process, which imports the module but never readies the highlighter.
  const script = `const m = await import(${JSON.stringify(fileURLToPath(new URL('./docframe.js', import.meta.url)))});
try { m.highlightDualSync('x', 'javascript', { light: 'themes/one-light/palette.json', dark: 'themes/sonokai/palette.json' }); process.exit(0); } catch (e) { process.stderr.write(e.message); process.exit(3); }`;

  // When running it.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });

  // Then it refuses rather than silently rendering nothing.
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /highlightDualSync before readyHighlighter\(\)/);
});

// ---------- the highlighter: ensurePalette ----------

test('ensurePalette loads a palette by url, under the name of its theme folder', async () => {
  // Given the url of a shipped palette whose JSON calls itself "Sonokai", and a fetch serving it.
  const u = url('sonokai');

  // When ensuring it is loaded.
  const loaded = await ensurePalette(u, IO());

  // Then it resolves to the url, and Shiki holds it under the FOLDER's name — so two themes
  // whose palettes share a name cannot collide, and the pair stays a pair of urls.
  assert.equal(loaded, u);
  assert.equal(paletteJson({ light: null, dark: u }).dark?.name, 'sonokai');
});

test('ensurePalette resolves null and warns, naming the url, when the palette cannot be fetched', async () => {
  // Given a url no server answers.
  const log = [];

  // When ensuring it is loaded, with console.warn captured.
  const { value, warned } = await captureWarn(() => ensurePalette('themes/ghost/palette.json', IO(log)));

  // Then it resolves null rather than throwing, and the warning names the url and the status.
  assert.equal(value, null);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /palettes: themes\/ghost\/palette\.json could not be fetched \(404\)/);
});

test('ensurePalette resolves null and warns when the file is not a TextMate palette', async () => {
  // Given a palette.json that parses but has no tokenColors array.
  const fetchImpl = async () => ({ ok: true, json: async () => ({ name: 'Junk', colors: {} }) });

  // When ensuring it is loaded, with console.warn captured.
  const { value, warned } = await captureWarn(() => ensurePalette('themes/junk/palette.json', { fetch: fetchImpl }));

  // Then it resolves null, and the warning says what the file lacks.
  assert.equal(value, null);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /themes\/junk\/palette\.json is not a TextMate palette/);
});

test('ensurePalette resolves null and warns when the file is not JSON at all', async () => {
  // Given a palette.json that does not parse.
  const fetchImpl = async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token < in JSON'); } });

  // When ensuring it is loaded, with console.warn captured.
  const { value, warned } = await captureWarn(() => ensurePalette('themes/junk/palette.json', { fetch: fetchImpl }));

  // Then it resolves null, and the warning carries the parser's reason.
  assert.equal(value, null);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /themes\/junk\/palette\.json could not be read — .*JSON/);
});

test('ensurePalette is cached: a palette already loaded is never fetched again', async () => {
  // Given a log of every request, and a palette loaded twice through this fetch.
  const log = [];
  await ensurePalette(url('sonokai'), IO(log));
  await ensurePalette(url('sonokai'), IO(log));

  // When counting how often this fetch was asked for it.
  const fetches = log.filter((u) => u === url('sonokai')).length;

  // Then at most once — zero if an earlier test already loaded it, never a second time.
  assert.ok(fetches <= 1, `fetched ${fetches} times`);
});

test(`readyHighlighter falls back to the mode's default palette for a half that fails, and resolves the pair actually loaded`, async () => {
  // Given a pair whose dark half is a url nothing serves.
  const pair = { light: url('one-light'), dark: 'themes/ghost/palette.json' };

  // When readying the highlighter for it, with console.warn captured.
  const { value, warned } = await captureWarn(() => readyHighlighter(pair, IO()));

  // Then the dark half is the default dark palette instead, the light half is the one asked for,
  // and the failure was warned once.
  assert.deepEqual(value, { light: url('one-light'), dark: url('sonokai') });
  assert.equal(warned.length, 1);
  assert.match(warned[0], /themes\/ghost\/palette\.json/);
});

test('readyHighlighter keeps a good half and replaces only the failed one', async () => {
  // Given a pair whose light half fails but whose dark half is a real palette.
  const pair = { light: 'themes/ghost/palette.json', dark: url('github-dark') };

  // When readying the highlighter for it, with console.warn captured.
  const { value, warned } = await captureWarn(() => readyHighlighter(pair, IO()));

  // Then only the light half was replaced — by the default light palette — and github-dark stayed.
  assert.deepEqual(value, { light: url('one-light'), dark: url('github-dark') });
  assert.equal(warned.length, 1);
});

test('highlightDualSync throws, naming the url, when a palette of the pair was never loaded', async () => {
  // Given a pair whose dark palette was never ensured.
  const pair = { light: url('one-light'), dark: 'themes/never/palette.json' };

  // When the highlighter is ready for the light half alone and the pair is rendered synchronously.
  await ensurePalette(url('one-light'), IO());
  let threw = null;
  try { highlightDualSync(CODE, 'javascript', pair); } catch (e) { threw = e.message; }

  // Then it refuses rather than handing Shiki an unknown theme name, and the error names the url.
  assert.match(threw, /palette not loaded \(themes\/never\/palette\.json\)/);
});

// ---------- colours derived from the palettes ----------

test('proseFromTm derives the prose accents of a palette from that palette: heading, muted, code-bg', async () => {
  // Given the Sonokai palette, loaded.
  await readyHighlighter(PAIR, IO());
  const sonokai = paletteJson(PAIR).dark;

  // When deriving its prose accents.
  const prose = proseFromTm(sonokai);

  // Then every value traces to the palette — its foreground, its comment scope, a step between the two.
  assert.equal(prose.heading, themeColors(sonokai).fg, 'heading = the palette foreground');
  assert.equal(prose.muted, tmScopeColor(sonokai, /comment/), 'muted = the palette comment colour');
  assert.equal(prose['code-bg'], mixHex(themeColors(sonokai).bg, themeColors(sonokai).fg, 0.07), 'code-bg = a step from bg toward fg');
});

test('tmScopeColor returns the colour a palette gives a scope', () => {
  // Given the vendored Sonokai theme.
  const theme = normaliseTheme(sonokaiJson(), 'sonokai');

  // When looking up its comment scope.
  const color = tmScopeColor(theme, /comment/);

  // Then it is the comment rule's foreground.
  assert.equal(color, '#7f8490');
});

test('tmScopeColor returns null when the palette has no rule for the scope', () => {
  // Given the vendored Sonokai theme, and no theme at all.
  // When looking up a scope neither has a rule for.
  const found = [tmScopeColor(normaliseTheme(sonokaiJson(), 'sonokai'), /no-such-scope/), tmScopeColor(null, /comment/)];

  // Then there is no colour to use.
  assert.deepEqual(found, [null, null]);
});

const MIXES = [
  ['#000000', '#ffffff', 0.5, '#808080', 'a half-way blend'],
  ['#000', '#fff', 0.25, '#404040', 'a #rgb shorthand, a quarter of the way'],
  ['#2c2e34', '#e2e2e3', 0, '#2c2e34', 'amount 0 = unchanged'],
  ['#2c2e34', '#e2e2e3', 1, '#e2e2e3', 'amount 1 = target'],
];

for (const [from, to, amount, want, what] of MIXES) {
  test(`mixHex blends two hex colours: ${what}`, () => {
    // Given ${from}, ${to} and an amount of ${amount}.
    // When mixing.
    const out = mixHex(from, to, amount);

    // Then the result is ${want}.
    assert.equal(out, want);
  });
}

test('mixHex returns null for input that is not a hex colour', () => {
  // Given pairs where one side is junk.
  // When mixing them.
  const out = [mixHex('nope', '#fff', 0.5), mixHex('#fff', null, 0.5)];

  // Then each yields no colour rather than a wrong one.
  assert.deepEqual(out, [null, null]);
});

test('docColorVars derives every colour a frame carries from its palette pair — swap the pair, the variables change', async () => {
  // Given the default pair and a different one, both loaded.
  await readyHighlighter(PAIR, IO());
  await readyHighlighter({ light: OTHER_LIGHT.light, dark: OTHER_DARK.dark }, IO());
  const a = docColorVars(paletteJson(PAIR));
  const b = docColorVars(paletteJson({ light: OTHER_LIGHT.light, dark: OTHER_DARK.dark }));

  // When comparing the two variable strings.
  const differs = a !== b;

  // Then each pair yields its own colours — the background of each half is the palette's own.
  assert.equal(differs, true, 'a different pair yields different variables');
  assert.match(a, /--doc-bg-dark:#2c2e34;/);
  assert.match(b, /--doc-bg-dark:#24292e;/i, 'github-dark background for the dark half');
  assert.match(b, /--doc-bg-light:#eff1f5;/i, 'catppuccin-latte background for the light half');
});

test('docColorVars names all seven colours, for both halves, whichever pair is loaded', async () => {
  // Given the names the stylesheet remaps, and the variables of two different pairs.
  await readyHighlighter(PAIR, IO());
  await readyHighlighter({ light: OTHER_LIGHT.light, dark: OTHER_DARK.dark }, IO());
  const names = [...new Set([...docStyles({ prose: true }).matchAll(/--doc-([a-z-]+):var\(--doc-\1-(light|dark)\);/g)].map((m) => m[1]))].sort();
  const vars = [PAIR, { light: OTHER_LIGHT.light, dark: OTHER_DARK.dark }].map((p) => docColorVars(paletteJson(p)));

  // When checking each variable string for every name in both halves.
  const missing = vars.flatMap((v) => names.filter((n) => !v.includes(`--doc-${n}-light:`) || !v.includes(`--doc-${n}-dark:`)));

  // Then the names are the seven the stylesheet uses, and none is missing from any pair.
  assert.deepEqual(names, ['bg', 'code-bg', 'fg', 'heading', 'link', 'muted', 'quote']);
  assert.deepEqual(missing, []);
});

test('docColorVars is empty when no palette is loaded', () => {
  // Given a pair whose two halves are both absent — the state before any theme file is read.
  // When deriving the colour variables.
  const vars = docColorVars({ light: null, dark: null });

  // Then there are none — never a crash.
  assert.equal(vars, '', 'no palettes loaded → no colour variables (never a crash)');
});

// ---------- the frame: docStyles ----------

test('docStyles lets dark mode override the inline light colours with !important, exactly where it must', () => {
  // Given the stylesheet every doc frame embeds.
  // When reading its dark-mode rules.
  const css = docStyles();

  // Then the two overrides that must beat inline styles are present, and nothing else is forced.
  assert.match(css, /\[data-mode="dark"\] \.shiki span \{ color: var\(--shiki-dark\) !important;/);
  assert.match(css, /\[data-mode="dark"\] \.shiki \{ background-color: var\(--shiki-dark-bg\) !important;/);
  assert.equal((css.match(/!important/g) || []).length, 6, '!important only where it must beat inline styles');
});

test('docStyles keeps each highlighted line as an inline-block, never a block, so a line is followed by one break and not two', () => {
  // Given the stylesheet every doc frame embeds. The highlighter writes one .line span per
  // source line and keeps the newline after each one.
  // When reading the rule for a line.
  const css = docStyles();
  const rule = /\.shiki \.line \{([^}]*)\}/.exec(css)?.[1] || '';

  // Then the line is a box that does not itself break, so the kept newline is the only break.
  assert.match(rule, /display:\s*inline-block/, 'a line is an inline-block');
  assert.doesNotMatch(rule, /display:\s*block/, 'a block line plus the kept newline is the doubled gap');
});

// ---------- the frame: buildDoc ----------

test('buildDoc produces a sandbox-ready srcdoc carrying both palettes and the mode', async () => {
  // Given a rendered code block and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame for dark mode.
  const doc = buildDoc('<pre class="shiki"></pre>', { mode: 'dark', pairJson });

  // Then the document is complete and script-free: doctype, mode, a code body, and every colour from both palettes.
  assert.match(doc, /^<!doctype html><html data-mode="dark"><head><meta charset="utf-8"><style>/);
  assert.match(doc, /<body class="doc-code" style="/);
  assert.match(doc, /--doc-bg-light:#FAFAFA;--doc-bg-dark:#2c2e34;/, 'both backgrounds, from the palettes');
  assert.match(doc, /--doc-fg-light:#383A42;--doc-fg-dark:#e2e2e3;/, 'both foregrounds, from the palettes');
  assert.match(doc, /\[data-mode="dark"\], \[data-mode="dark"\] body \{--doc-bg:var\(--doc-bg-dark\);--doc-fg:var\(--doc-fg-dark\);/, 'the dark remap targets root AND body: the variables live on body');
  assert.doesNotMatch(doc, /<script/, 'the document carries no script');
});

test('the mode remap applies to both the frame root and its body, for every colour, in each mode', () => {
  // Given the stylesheet every frame embeds, and the seven colour names a frame carries.
  const css = docStyles({ prose: true });
  const names = ['bg', 'fg', 'link', 'muted', 'quote', 'code-bg', 'heading'];

  // When reading each mode's remap rule: its selector list and its declarations.
  const ruleFor = (mode) => {
    const m = new RegExp(`(^|\\n)(\\[data-mode="${mode}"\\][^\\{]*)\\{([^}]*)\\}`).exec(css);
    return m ? { selectors: m[2].split(',').map((s) => s.trim()), decls: m[3] } : null;
  };
  const light = ruleFor('light');
  const dark = ruleFor('dark');

  // Then each mode's rule names exactly the root and body, and remaps every colour to that mode's half.
  for (const [mode, rule] of [['light', light], ['dark', dark]]) {
    assert.deepEqual(rule?.selectors, [`[data-mode="${mode}"]`, `[data-mode="${mode}"] body`], `${mode}: the remap sits on root AND body, where the palette variables live`);
    for (const n of names) assert.ok(rule.decls.includes(`--doc-${n}:var(--doc-${n}-${mode});`), `${mode}: --doc-${n} is remapped`);
  }
  // And no rule remaps to the OTHER mode's half from inside a rule (light never reads -dark, dark never reads -light).
  assert.doesNotMatch(light.decls, /-dark\)/);
  assert.doesNotMatch(dark.decls, /-light\)/);
});

test('buildDoc defaults to light mode when no mode is given', async () => {
  // Given a rendered code block and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame without a mode.
  const doc = buildDoc('x', { pairJson });

  // Then it opens in light mode, as a code frame.
  assert.match(doc, /<html data-mode="light">/);
  assert.match(doc, /<body class="doc-code" style="/);
});

test('buildDoc treats an unknown mode as light', async () => {
  // Given a rendered code block, the default pair, and a mode that is neither light nor dark.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame for that mode.
  const doc = buildDoc('x', { mode: 'neon', pairJson });

  // Then the frame opens in light mode.
  assert.match(doc, /<html data-mode="light">/);
});

test('buildDoc gives a prose frame the doc-prose body class and its stylesheet rules', async () => {
  // Given rendered markdown and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame as a prose frame.
  const doc = buildDoc('<p>x</p>', { mode: 'light', kind: 'prose', pairJson });

  // Then the body is a prose body and carries the heading rules.
  assert.match(doc, /<body class="doc-prose"/);
  assert.match(doc, /\.doc-prose h1, \.doc-prose h2/);
});

test('buildDoc gives a code frame none of the prose rules', async () => {
  // Given a rendered code block and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame as a code frame.
  const doc = buildDoc('x', { kind: 'code', pairJson });

  // Then the prose heading rules are absent.
  assert.doesNotMatch(doc, /doc-prose h1/, 'code frames carry no prose rules');
});

test('buildDoc embeds no script, whatever its kind', async () => {
  // Given a code body and a prose body, and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const pairJson = paletteJson(DEFAULT_PALETTE);
  const bodies = [['x', 'code'], ['<p>x</p>', 'prose']];

  // When building a frame for each.
  const docs = bodies.map(([body, kind]) => buildDoc(body, { kind, pairJson }));

  // Then neither document carries a script tag — the sandbox has no allow-scripts to run it in.
  assert.deepEqual(docs.map((d) => /<script/.test(d)), [false, false]);
});

test('buildDoc leaves the body HTML in place, as given', async () => {
  // Given a rendered block of trusted markup and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE, IO());
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame around it.
  const doc = buildDoc('<pre class="shiki"></pre>', { pairJson });

  // Then that markup is the body, byte for byte.
  assert.match(doc, /<body class="doc-code" style="[^"]*"><pre class="shiki"><\/pre><\/body><\/html>$/);
});
