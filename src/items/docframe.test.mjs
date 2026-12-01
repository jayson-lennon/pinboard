// Unit tests for the doc frame builder: the palette registry (tm= resolution), the dual-theme
// highlighter, the colours derived from a palette pair, and the sandboxed srcdoc. Nothing here
// touches the DOM — makeDocFrame / setDocMode need one and are covered by the e2e tier.
//
// The contract under test (docframe.js header): WHICH colours a document gets is decided by the
// theme files' `tm=` declarations, never by light/dark mode. A frame is built for a PAIR of
// palettes and the mode only picks which half of that pair is shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normaliseTheme, themeColors, highlightDual, highlightDualSync, isKnownLang, readyHighlighter, buildDoc, docStyles, docColorVars, paletteJson, proseFromTm, mixHex, tmScopeColor, resolveTm, isTm, tmIds, DEFAULT_PALETTE, FALLBACK_TM } from './docframe.js';

// The vendored VS Code theme, as docframe.js imports it.
const SONOKAI = '../../themes/sonokai-default.json';
const sonokaiJson = () => JSON.parse(readFileSync(new URL(SONOKAI, import.meta.url), 'utf8'));

const PAIR = { light: 'one-light', dark: 'sonokai' };        // the default pair
const OTHER_DARK = { light: 'one-light', dark: 'monokai' };  // same light half, other dark half
const OTHER_LIGHT = { light: 'catppuccin-latte', dark: 'sonokai' }; // other light half, same dark half
const CODE = 'const a = 1;';

// Run fn() with console.warn captured instead of printed. Returns { value, warned } and restores
// the real console.warn even when fn throws.
const captureWarn = (fn) => {
  const warned = [];
  const real = console.warn;
  console.warn = (m) => warned.push(String(m));
  try { return { value: fn(), warned }; } finally { console.warn = real; }
};

// ---------- the palette registry: tmIds / isTm / resolveTm ----------

test('tmIds lists every published palette plus the vendored Sonokai', () => {
  // Given the palette registry.
  // When listing every id a tm= may legally name.
  const ids = tmIds();

  // Then it holds the whole @shikijs/themes catalogue and Sonokai alongside it.
  assert.ok(ids.length >= 65, `registry exposes every published palette + sonokai (${ids.length})`);
  assert.ok(ids.includes('sonokai'));
  assert.ok(ids.includes('one-light'));
});

test('isTm accepts the bundled palette ids', () => {
  // Given the palette registry.
  // When asking about two ids that are bundled.
  const known = ['monokai', 'sonokai'].map(isTm);

  // Then each is a theme.
  assert.deepEqual(known, [true, true]);
});

test('isTm is exact and case-sensitive: a misspelled or non-string id is not a theme', () => {
  // Given the palette registry.
  // When asking about an id with the wrong case, an id that is not bundled, and a non-string.
  const unknown = ['Monokai', 'nope', null].map(isTm);

  // Then none is a theme — lookup is exact and case-sensitive.
  assert.deepEqual(unknown, [false, false, false]);
});

const HONOURED = [
  ['monokai', 'dark', 'monokai', 'a bundled tm= is honoured as named'],
  ['sonokai', 'light', 'sonokai', 'even "against" the mode — the file decides, not the mode'],
];

for (const [tm, mode, want] of HONOURED) {
  test(`resolveTm honours a bundled tm=${tm} for a ${mode} theme file`, () => {
    // Given a theme file in ${mode} mode whose header names tm=${tm}.
    // When resolving its tm=.
    const id = resolveTm(tm, mode);

    // Then the named palette is used — ${why}.
    assert.equal(id, want);
  });
}

test('resolveTm falls back to the per-mode default for a tm= that is not bundled, and warns', () => {
  // Given theme files whose tm= names nothing that is bundled, in each mode.
  // When resolving them, with the warning captured rather than printed.
  const { value: resolved, warned } = captureWarn(() => [resolveTm('no-such-theme', 'light'), resolveTm('no-such-theme', 'dark')]);

  // Then each gets its own mode's fallback — the only time mode is consulted — and says so.
  assert.equal(resolved[0], FALLBACK_TM.light);
  assert.equal(resolved[1], FALLBACK_TM.dark);
  assert.equal(warned.length, 2, 'each unknown tm= is reported, never silently recoloured');
});

test('resolveTm falls back silently for a theme file with no tm= at all', () => {
  // Given a dark theme file whose header carries no tm=.
  // When resolving it, with any warning captured.
  const { value: id, warned } = captureWarn(() => resolveTm(undefined, 'dark'));

  // Then it gets the dark fallback — no tm= is not an error, so nothing is reported.
  assert.equal(id, FALLBACK_TM.dark, 'no tm= at all → fallback, no warning');
  assert.deepEqual(warned, []);
});

test('the fallback pair is the pair a frame is built with before any theme file is read', () => {
  // Given the module's two constants.
  // When comparing them.
  const same = DEFAULT_PALETTE.light === FALLBACK_TM.light && DEFAULT_PALETTE.dark === FALLBACK_TM.dark;

  // Then DEFAULT_PALETTE equals FALLBACK_TM by construction — a theme-less app still has colours.
  assert.equal(same, true);
  assert.deepEqual(DEFAULT_PALETTE, { light: 'one-light', dark: 'sonokai' });
});

// ---------- normaliseTheme / themeColors ----------

test('normaliseTheme renames the vendored theme to a lower-cased id and passes its token rules through untouched', () => {
  // Given the vendored Sonokai file, which calls itself "Sonokai".
  const json = sonokaiJson();

  // When normalising it for Shiki.
  const t = normaliseTheme(json);

  // Then it is the same theme under the id Shiki will find, and the file is never mutated.
  assert.equal(t.name, 'sonokai');
  assert.equal(t.type, 'dark');
  assert.equal(t.tokenColors, json.tokenColors, 'token rules are passed through untouched');
  assert.notEqual(t, json, 'a new object; the vendored file is never mutated');
  assert.equal(json.name, 'Sonokai', 'original untouched');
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
  const theme = normaliseTheme(sonokaiJson());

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
  await readyHighlighter(DEFAULT_PALETTE);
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
    await readyHighlighter(DEFAULT_PALETTE);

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
  const html = await highlightDual(CODE, 'javascript', DEFAULT_PALETTE);

  // Then the one markup carries both halves, named after the palettes it was built for.
  assert.match(html, /^<pre class="shiki shiki-themes one-light sonokai"/);
  assert.match(html, /--shiki-dark-bg:#2c2e34/, 'dark background is Sonokai');
  assert.match(html, /color:#383A42/, 'light foreground is one-light');
  assert.doesNotMatch(html, /--shiki-light:/, 'Shiki emits no --shiki-light colour variable; the light value is the plain color');
});

test('highlightDual colours a keyword with the scope colour the vendored theme gives it', async () => {
  // Given a line of JavaScript and the default palette pair.
  // When highlighting it for both palettes.
  const html = await highlightDual(CODE, 'javascript', DEFAULT_PALETTE);

  // Then `const` carries Sonokai's blue on the dark side — proof the vendored theme binds its scopes.
  assert.match(html, /--shiki-dark:#76CCE0/, '`const` is Sonokai blue');
});

test('the dark half of the pair decides the dark colours: a different tm= in the theme file changes them', async () => {
  // Given the same code in the same "dark" slot, for two theme files that name different palettes.
  const sonokai = await highlightDual(CODE, 'javascript', PAIR);
  const monokai = await highlightDual(CODE, 'javascript', OTHER_DARK);

  // When comparing the two renders.
  const differs = sonokai !== monokai;

  // Then the dark colours follow the named palette, not the mode.
  assert.equal(differs, true, 'a different tm= yields different markup');
  assert.match(monokai, /shiki-themes one-light monokai"/, 'the named palette is the one used');
  assert.match(monokai, /--shiki-dark-bg:#272822/, 'Monokai background, not Sonokai\'s');
  assert.doesNotMatch(monokai, /--shiki-dark-bg:#2c2e34/, 'Sonokai\'s background is gone');
});

test('the light half of the pair decides the light colours: a different tm= in the theme file changes them', async () => {
  // Given the same code with the dark half held fixed, for two theme files that name different light palettes.
  const oneLight = await highlightDual(CODE, 'javascript', PAIR);
  const latte = await highlightDual(CODE, 'javascript', OTHER_LIGHT);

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
  await readyHighlighter(DEFAULT_PALETTE);

  // When highlighting it for each such lang.
  const htmls = await Promise.all(langs.map((lang) => highlightDual('<b> & "x"</b>', lang, DEFAULT_PALETTE)));

  // Then nothing survives as a live tag — Shiki's own escaper turns the markup into entities.
  for (const [i, html] of htmls.entries()) {
    assert.doesNotMatch(html, /<b>|<\/b>|<\/code><\/pre>[^<]*<[^/]/, String(langs[i]));
    assert.match(html, /&#x3C;b>|&lt;b>/, '< is escaped');
    assert.match(html, /&#x26;|&amp;/, '& is escaped');
  }
});

test('highlightDual emits no coloured token for empty input', async () => {
  // Given an empty source and a known lang.
  await readyHighlighter(DEFAULT_PALETTE);

  // When highlighting it.
  const html = await highlightDual('', 'python', DEFAULT_PALETTE);

  // Then there is no coloured span at all.
  assert.doesNotMatch(html, /<span style=/, 'empty input: no coloured tokens');
});

test('highlightDualSync returns the same markup as highlightDual once the pair is loaded', async () => {
  // Given a pair that has been made ready.
  await readyHighlighter(DEFAULT_PALETTE);

  // When highlighting the same code through the synchronous path.
  const sync = highlightDualSync(CODE, 'javascript', DEFAULT_PALETTE);

  // Then it is what the async path produced for that pair.
  assert.equal(sync, await highlightDual(CODE, 'javascript', DEFAULT_PALETTE));
});

test('highlightDualSync throws when called before the highlighter is ready', async () => {
  // Given a fresh Node process, which imports the module but never readies the highlighter.
  const script = `const m = await import(${JSON.stringify(fileURLToPath(new URL('./docframe.js', import.meta.url)))});
try { m.highlightDualSync('x', 'javascript', { light: 'one-light', dark: 'sonokai' }); process.exit(0); } catch (e) { process.stderr.write(e.message); process.exit(3); }`;

  // When running it.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });

  // Then it refuses rather than silently rendering nothing.
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /highlightDualSync before readyHighlighter\(\)/);
});

// ---------- colours derived from the palettes ----------

test('proseFromTm derives the prose accents of a palette from that palette: heading, muted, code-bg', async () => {
  // Given the Sonokai palette, loaded.
  await readyHighlighter(PAIR);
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
  const theme = normaliseTheme(sonokaiJson());

  // When looking up its comment scope.
  const color = tmScopeColor(theme, /comment/);

  // Then it is the comment rule's foreground.
  assert.equal(color, '#7f8490');
});

test('tmScopeColor returns null when the palette has no rule for the scope', () => {
  // Given the vendored Sonokai theme, and no theme at all.
  // When looking up a scope neither has a rule for.
  const found = [tmScopeColor(normaliseTheme(sonokaiJson()), /no-such-scope/), tmScopeColor(null, /comment/)];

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
  await readyHighlighter(PAIR);
  await readyHighlighter({ light: OTHER_LIGHT.light, dark: OTHER_DARK.dark });
  const a = docColorVars(paletteJson(PAIR));
  const b = docColorVars(paletteJson({ light: OTHER_LIGHT.light, dark: OTHER_DARK.dark }));

  // When comparing the two variable strings.
  const differs = a !== b;

  // Then each pair yields its own colours — the background of each half is the palette's own.
  assert.equal(differs, true, 'a different pair yields different variables');
  assert.match(a, /--doc-bg-dark:#2c2e34;/);
  assert.match(b, /--doc-bg-dark:#272822;/);
  assert.match(b, /--doc-bg-light:#eff1f5;/i, 'catppuccin-latte background for the light half');
});

test('docColorVars names all seven colours, for both halves, whichever pair is loaded', async () => {
  // Given the names the stylesheet remaps, and the variables of two different pairs.
  await readyHighlighter(PAIR);
  await readyHighlighter({ light: OTHER_LIGHT.light, dark: OTHER_DARK.dark });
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
  await readyHighlighter(DEFAULT_PALETTE);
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
  await readyHighlighter(DEFAULT_PALETTE);
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame without a mode.
  const doc = buildDoc('x', { pairJson });

  // Then it opens in light mode, as a code frame.
  assert.match(doc, /<html data-mode="light">/);
  assert.match(doc, /<body class="doc-code" style="/);
});

test('buildDoc treats an unknown mode as light', async () => {
  // Given a rendered code block, the default pair, and a mode that is neither light nor dark.
  await readyHighlighter(DEFAULT_PALETTE);
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame for that mode.
  const doc = buildDoc('x', { mode: 'neon', pairJson });

  // Then the frame opens in light mode.
  assert.match(doc, /<html data-mode="light">/);
});

test('buildDoc gives a prose frame the doc-prose body class and its stylesheet rules', async () => {
  // Given rendered markdown and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE);
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame as a prose frame.
  const doc = buildDoc('<p>x</p>', { mode: 'light', kind: 'prose', pairJson });

  // Then the body is a prose body and carries the heading rules.
  assert.match(doc, /<body class="doc-prose"/);
  assert.match(doc, /\.doc-prose h1, \.doc-prose h2/);
});

test('buildDoc gives a code frame none of the prose rules', async () => {
  // Given a rendered code block and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE);
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame as a code frame.
  const doc = buildDoc('x', { kind: 'code', pairJson });

  // Then the prose heading rules are absent.
  assert.doesNotMatch(doc, /doc-prose h1/, 'code frames carry no prose rules');
});

test('buildDoc embeds no script, whatever its kind', async () => {
  // Given a code body and a prose body, and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE);
  const pairJson = paletteJson(DEFAULT_PALETTE);
  const bodies = [['x', 'code'], ['<p>x</p>', 'prose']];

  // When building a frame for each.
  const docs = bodies.map(([body, kind]) => buildDoc(body, { kind, pairJson }));

  // Then neither document carries a script tag — the sandbox has no allow-scripts to run it in.
  assert.deepEqual(docs.map((d) => /<script/.test(d)), [false, false]);
});

test('buildDoc leaves the body HTML in place, as given', async () => {
  // Given a rendered block of trusted markup and the default pair, loaded.
  await readyHighlighter(DEFAULT_PALETTE);
  const pairJson = paletteJson(DEFAULT_PALETTE);

  // When building the frame around it.
  const doc = buildDoc('<pre class="shiki"></pre>', { pairJson });

  // Then that markup is the body, byte for byte.
  assert.match(doc, /<body class="doc-code" style="[^"]*"><pre class="shiki"><\/pre><\/body><\/html>$/);
});
