// Unit tests for themes: the header parser, the theme-file invariants, discovery from
// the server's folder listing, and the Themes registry's mode resolution (pure parts only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEME_MODES, THEME_VARS, missingThemeVars, parseThemeHeader, themeIdFromFile, themeVars } from '../src/core/theme-header.js';
import { DEFAULT_THEME, MODES, Themes } from '../src/themes.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const themesDir = join(root, 'themes');
const themeFiles = readdirSync(themesDir).filter((f) => f.endsWith('.css')).sort();
const cssOf = (file) => readFileSync(join(themesDir, file), 'utf8');

// ---------- parseThemeHeader ----------

test('parseThemeHeader reads name/mode/tm from the leading comment', () => {
  assert.deepEqual(parseThemeHeader('/* theme name=Dark mode=dark tm=sonokai */\n[data-theme=dark]{--bg:#000}'), { name: 'Dark', mode: 'dark', tm: 'sonokai' });
  assert.deepEqual(parseThemeHeader('  /* theme name="My Theme" mode=\'light\' tm=one-light */'), { name: 'My Theme', mode: 'light', tm: 'one-light' });
  assert.deepEqual(parseThemeHeader('/*\n  theme name=Sepia mode=light tm=one-light\n*/'), { name: 'Sepia', mode: 'light', tm: 'one-light' });
});

test('parseThemeHeader rejects: no header, header not first, missing keys, bad mode, non-string', () => {
  assert.equal(parseThemeHeader('[data-theme=x]{--bg:#000}'), null);
  assert.equal(parseThemeHeader('/* a plain comment */\n/* theme name=X mode=dark tm=y */'), null, 'only the first comment counts');
  assert.equal(parseThemeHeader('/* theme mode=dark tm=y */'), null, 'no name');
  assert.equal(parseThemeHeader('/* theme name=X tm=y */'), null, 'no mode');
  assert.equal(parseThemeHeader('/* theme name=X mode=dark */'), null, 'no tm');
  assert.equal(parseThemeHeader('/* theme name=X mode=neon tm=y */'), null, 'mode must be light|dark');
  assert.equal(parseThemeHeader('/* theme name=X mode=DARK tm=y */'), null, 'mode is lowercase');
  assert.equal(parseThemeHeader(null), null);
  assert.equal(parseThemeHeader(42), null);
});

test('parseThemeHeader refuses an unquoted multi-word value instead of silently truncating it', () => {
  // name=One Light mode=light would otherwise read as "One" — a shortened picker label with
  // no sign anything went wrong. The build runs this too, so a theme file fails fast.
  assert.throws(() => parseThemeHeader('/* theme name=One Light mode=light tm=one-light */'), /stray "Light"/);
  assert.throws(() => parseThemeHeader('/* theme name=GitHub Dark mode=dark tm=github-dark */'), /stray "Dark"/);
  // quoted forms are fine, and a single-word value never trips it
  assert.deepEqual(parseThemeHeader('/* theme name="One Light" mode=light tm=one-light */'), { name: 'One Light', mode: 'light', tm: 'one-light' });
  assert.deepEqual(parseThemeHeader("/* theme name='One Light' mode=light tm=one-light */"), { name: 'One Light', mode: 'light', tm: 'one-light' });
  assert.deepEqual(parseThemeHeader('/* theme name=Sonokai mode=dark tm=sonokai */'), { name: 'Sonokai', mode: 'dark', tm: 'sonokai' });
});

test('themeIdFromFile strips .css and lower-cases', () => {
  assert.equal(themeIdFromFile('dark.css'), 'dark');
  assert.equal(themeIdFromFile('Solarized.CSS'), 'solarized');
  assert.equal(themeIdFromFile('no-ext'), 'no-ext');
});

// ---------- invariant 10: every theme defines the complete variable set ----------

test('themeVars finds custom properties and missingThemeVars reports gaps', () => {
  assert.deepEqual(themeVars(':root{--a:1;--b:2}'), ['--a', '--b']);
  assert.deepEqual(themeVars('[data-theme="x"] {\n  --bg: #000;\n}'), ['--bg']);
  assert.deepEqual(themeVars('--fg: red'), ['--fg'], 'property at the very start of the file');
  assert.deepEqual(themeVars(''), []);
  assert.deepEqual(themeVars(null), []);
  assert.deepEqual(missingThemeVars(`{${THEME_VARS.map((v) => `${v}:0`).join(';')}}`), []);
  assert.deepEqual(missingThemeVars('{--bg:0}'), THEME_VARS.filter((v) => v !== '--bg'));
});

test('at least one light and one dark theme ship', () => {
  const modes = themeFiles.map((f) => parseThemeHeader(cssOf(f)).mode);
  assert.ok(modes.includes('dark'), 'a dark theme ships');
  assert.ok(modes.includes('light'), 'a light theme ships');
});

test('every themes/*.css has a valid header and defines ALL theme variables (invariant 10)', () => {
  assert.ok(themeFiles.length >= 2, 'the shipped themes are present');
  for (const file of themeFiles) {
    const css = cssOf(file);
    const meta = parseThemeHeader(css);
    assert.ok(meta, `${file}: has a leading "/* theme name=… mode=… tm=… */" header`);
    assert.deepEqual(missingThemeVars(css), [], `${file}: defines every one of ${THEME_VARS.join(', ')}`);
    // The variables must be scoped to the theme's own [data-theme=<id>] block, never :root —
    // otherwise two themes would fight over the same selector.
    const id = themeIdFromFile(file);
    assert.ok(css.includes(`[data-theme="${id}"]`), `${file}: scopes its variables under [data-theme="${id}"]`);
    assert.ok(!/(^|\n)\s*:root\s*\{/.test(css), `${file}: never defines variables on :root`);
  }
});

test('THEME_VARS is the complete set styles.css reads as a theme colour', () => {
  // Every var(--x) that styles.css uses for colour must be a theme variable or a geometry
  // variable. Catches a new chrome colour being added without a theme var to back it.
  const styles = readFileSync(join(root, 'src/styles.css'), 'utf8');
  const geometry = new Set(['--edge', '--rail-w', '--rail-h', '--font', '--rail-left', '--rail-right', '--rail-sign', '--stroke']);
  const used = new Set([...styles.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  const unbacked = [...used].filter((v) => !geometry.has(v) && !THEME_VARS.includes(v));
  assert.deepEqual(unbacked, [], 'every colour var(--x) in styles.css is one of THEME_VARS');
});

test('the :root fallback block in styles.css equals themes/sonokai.css (the default dark theme) value for value', () => {
  const styles = readFileSync(join(root, 'src/styles.css'), 'utf8');
  const rootBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(styles)?.[1] || '';
  const dark = cssOf('sonokai.css');
  const val = (css, v) => new RegExp(`${v}\\s*:\\s*([^;]+);`).exec(css)?.[1]?.trim().toLowerCase();
  for (const v of THEME_VARS) {
    assert.ok(val(rootBlock, v) !== undefined, `styles.css :root defines ${v} (the pre-theme fallback)`);
    assert.equal(val(rootBlock, v), val(dark, v), `${v}: :root fallback matches sonokai.css`);
  }
});

test('no generated manifest is shipped: themes/ holds only css files (and vendored assets)', () => {
  assert.ok(!themeFiles.some((f) => f === 'index.json'), 'no index.json — discovery is the server listing build/themes/');
});

// ---------- Themes.discover(): the server lists the folder, the app reads the headers ----------

// A fake fetch serving a virtual build/themes/ out of a plain object.
function fakeFs(files) {
  const calls = [];
  const f = async (url, init) => {
    calls.push([url, init?.cache]);
    if (url === 'themes') return { ok: true, json: async () => ({ files: Object.keys(files).sort() }) };
    const name = decodeURIComponent(url.replace(/^themes\//, ''));
    if (!(name in files)) return { ok: false, text: async () => { throw new Error('404'); } };
    return { ok: true, text: async () => files[name] };
  };
  f.calls = calls;
  return f;
}
const GOOD = (id, mode = 'dark') => `/* theme name="${id}" mode=${mode} tm=sonokai */\n[data-theme=${id.toLowerCase()}]{${THEME_VARS.map((v) => `${v}:#123456`).join(';')}}`;
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test('discover() reads every file the server lists, taking name/mode/tm from each header', async () => {
  const files = { 'dark.css': GOOD('Dark'), 'light.css': GOOD('Light', 'light'), 'sepia.css': GOOD('Sepia', 'light') };
  const records = await Themes.discover({ fetch: fakeFs(files) });
  assert.deepEqual(records.map((r) => r.id), ['dark', 'light', 'sepia']);
  assert.deepEqual(records[2], { id: 'sepia', file: 'sepia.css', name: 'Sepia', mode: 'light', tm: 'sonokai' });
});

test('discover(): a theme dropped into the folder just appears — nothing else to update', async () => {
  const before = await Themes.discover({ fetch: fakeFs({ 'dark.css': GOOD('Dark'), 'light.css': GOOD('Light', 'light') }) });
  const after = await Themes.discover({ fetch: fakeFs({ 'dark.css': GOOD('Dark'), 'light.css': GOOD('Light', 'light'), 'solarized.css': GOOD('Solarized') }) });
  assert.deepEqual(before.map((r) => r.id), ['dark', 'light']);
  assert.deepEqual(after.map((r) => r.id), ['dark', 'light', 'solarized'], 'the new file is discovered on the next call, no rebuild');
  assert.equal(new Themes(after).get('solarized').name, 'Solarized');
});

test('discover() skips a broken theme file with a warning and keeps the rest (never throws for a bad file)', async () => {
  const files = { 'dark.css': GOOD('Dark'), 'broken.css': '[data-theme=broken]{--bg:#000}', 'incomplete.css': '/* theme name=Incomplete mode=dark tm=sonokai */\n[data-theme=incomplete]{--bg:#000}', 'light.css': GOOD('Light', 'light') };
  const warnings = [];
  const w = console.warn; console.warn = (m) => warnings.push(m);
  try {
    const records = await Themes.discover({ fetch: fakeFs(files) });
    assert.deepEqual(records.map((r) => r.id), ['dark', 'light'], 'the two good themes survive');
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /themes\/broken\.css: skipped .* header/);
    assert.match(warnings[1], /themes\/incomplete\.css: skipped .* --bg-grid/);
  } finally { console.warn = w; }
});

test('discover() ignores non-css entries and a file the server lists but cannot serve', async () => {
  const f = async (url) => {
    if (url === 'themes') return { ok: true, json: async () => ({ files: ['dark.css', 'readme.txt', 'sonokai-default.json', 'ghost.css'] }) };
    if (url === 'themes/dark.css') return { ok: true, text: async () => GOOD('Dark') };
    return { ok: false, status: 404, text: async () => { throw new Error('404'); } };
  };
  const records = await quiet(() => Themes.discover({ fetch: f }));
  assert.deepEqual(records.map((r) => r.id), ['dark']);
});

test('discover() degrades to [] when the server is unreachable, answers non-OK, or has no themes', async () => {
  const down = async () => { throw new Error('ECONNREFUSED'); };
  assert.deepEqual(await quiet(() => Themes.discover({ fetch: down })), []);
  const empty = async () => ({ ok: true, json: async () => ({ files: [] }) });
  assert.deepEqual(await Themes.discover({ fetch: empty }), []);
  const notOk = async () => ({ ok: false, json: async () => ({ files: ['x.css'] }) });
  assert.deepEqual(await Themes.discover({ fetch: notOk }), []);
});

test('discover() asks the server for the listing fresh (cache:no-store) so a dropped-in file is seen at once', async () => {
  const f = fakeFs({ 'dark.css': GOOD('Dark') });
  await Themes.discover({ fetch: f });
  assert.deepEqual(f.calls[0], ['themes', 'no-store']);
  assert.equal(f.calls[1][0], 'themes/dark.css');
});

// ---------- Themes registry: resolve() with a fake matchMedia ----------
// Regression: with several themes installed, the DEFAULT theme must win over one that merely
// sorts first, whenever the saved theme doesn't fit the current mode. Before this, adding
// "catppuccin-mocha" made a fresh board boot into it instead of Dark (alphabetical order).
test('resolve(): the default theme beats an alphabetically-earlier one when the saved theme does not fit the mode', () => {
  const many = [
    { id: 'catppuccin-mocha', name: 'Catppuccin Mocha', mode: 'dark', file: 'a.css', tm: 'x' },
    { id: 'sonokai', name: 'Sonokai', mode: 'dark', file: 'sonokai.css', tm: 'x' },
    { id: 'github-dark', name: 'GitHub Dark', mode: 'dark', file: 'g.css', tm: 'x' },
    { id: 'catppuccin-latte', name: 'Catppuccin Latte', mode: 'light', file: 'b.css', tm: 'x' },
    { id: 'one-light', name: 'One Light', mode: 'light', file: 'one-light.css', tm: 'x' },
  ];
  // OS is LIGHT, saved theme is the dark default: it doesn't fit, so the LIGHT default wins
  // over the alphabetically-earlier 'catppuccin-latte'. (The other half of the regression.)
  const lightOs = new Themes(many, { matchMedia: () => fakeMM(false) });
  assert.equal(lightOs.resolve('system', 'sonokai').id, 'one-light', 'light OS: the light default, not catppuccin-latte');
  // OS is DARK, saved theme 'one-light' doesn't fit: the default 'sonokai' fits, so it wins
  // over the alphabetically-earlier 'catppuccin-mocha'. This is the regression.
  const darkOs = new Themes(many, { matchMedia: () => fakeMM(true) });
  assert.equal(darkOs.resolve('system', 'one-light').id, 'sonokai', 'dark OS: the default, not catppuccin-mocha');
  // Explicit dark mode with a missing saved theme: still the default.
  assert.equal(darkOs.resolve('dark', 'nope').id, 'sonokai');
  // A saved theme that DOES fit always wins, default or not.
  assert.equal(darkOs.resolve('dark', 'github-dark').id, 'github-dark');
  // Without the default installed, the first of the mode is the fallback (unchanged behaviour).
  const noDefault = new Themes(many.filter((t) => t.id !== 'sonokai'), { matchMedia: () => fakeMM(true) });
  assert.equal(noDefault.resolve('system', 'one-light').id, 'catppuccin-mocha');
});


const RECORDS = [
  { id: 'dark', name: 'Dark', mode: 'dark', file: 'dark.css', tm: 'sonokai' },
  { id: 'light', name: 'Light', mode: 'light', file: 'light.css', tm: 'one-light' },
  { id: 'paper', name: 'Paper', mode: 'light', file: 'paper.css', tm: 'one-light' },
];
function fakeMM(dark) {
  const listeners = new Set();
  const mm = { matches: dark, media: '(prefers-color-scheme: dark)', addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn), dispatch: (v) => { mm.matches = v; for (const fn of listeners) fn({ matches: v }); } };
  return mm;
}
const make = (dark) => new Themes(RECORDS, { matchMedia: () => fakeMM(dark) });

test('Themes.list/get/ofMode/fallback read the registry', () => {
  const t = make(false);
  assert.deepEqual(t.list().map((x) => x.id), ['dark', 'light', 'paper']);
  assert.equal(t.get('light').name, 'Light');
  assert.equal(t.get('nope'), null);
  assert.deepEqual(t.ofMode('light').map((x) => x.id), ['light', 'paper']);
  assert.deepEqual(t.ofMode('dark').map((x) => x.id), ['dark']);
  assert.equal(t.fallback().id, 'dark');
  assert.equal(new Themes([]).fallback(), null);
  assert.equal(new Themes().fallback(), null, 'no argument at all is an empty registry');
  // junk entries are dropped, not thrown on
  assert.equal(new Themes([null, { name: 'x' }, RECORDS[0]]).list().length, 1);
});

test('resolve: an explicit mode keeps the saved theme when it fits, else the first of that mode', () => {
  const t = make(false);
  assert.equal(t.resolve('dark', 'dark').id, 'dark');
  assert.equal(t.resolve('light', 'paper').id, 'paper', 'a saved light theme is kept in light mode');
  assert.equal(t.resolve('light', 'dark').id, 'light', 'a saved theme of the other mode is not used');
  assert.equal(t.resolve('light', 'gone').id, 'light', 'a missing saved theme falls to the first of the mode');
  assert.equal(t.resolve('light', null).id, 'light');
  assert.equal(t.resolve('dark').id, 'dark');
});

test('resolve: system follows prefers-color-scheme and keeps the saved theme of that scheme', () => {
  const light = make(false);
  assert.equal(light.resolve('system', null).id, 'light');
  assert.equal(light.resolve('system', 'paper').id, 'paper');
  assert.equal(light.resolve('system', 'dark').id, 'light', 'saved dark theme but OS is light → light');
  const dark = make(true);
  assert.equal(dark.resolve('system', null).id, 'dark');
  assert.equal(dark.resolve('system', 'paper').id, 'dark');
  // an unknown mode string is treated as system
  assert.equal(dark.resolve('neon', null).id, 'dark');
});

test('resolve: with no theme of the needed mode, the fallback theme is used (never themeless)', () => {
  const only = new Themes([RECORDS[0]], { matchMedia: () => fakeMM(false) }); // dark only, OS light
  assert.equal(only.resolve('light', null).id, 'dark');
  assert.equal(only.resolve('system', null).id, 'dark');
});

test('Themes.normalizeMode maps anything unknown to system; MODES is light|dark|system', () => {
  assert.deepEqual(MODES, ['light', 'dark', 'system'], 'the toggle cycles these three');
  assert.deepEqual(THEME_MODES, ['light', 'dark'], "a theme file's mode= is one of these two (never 'system')");
  for (const m of MODES) assert.equal(Themes.normalizeMode(m), m);
  assert.equal(Themes.normalizeMode('neon'), 'system');
  assert.equal(Themes.normalizeMode(undefined), 'system');
});

test('the default themes are named for their palettes: sonokai.css and one-light.css, id == tm', () => {
  // The theme a mode defaults to must be installed, under its palette's name, and declare
  // that same palette — so "Dark" is Sonokai and "Light" is One Light, by name.
  for (const [mode, id] of Object.entries(DEFAULT_THEME)) {
    const file = `${id}.css`;
    assert.ok(themeFiles.includes(file), `${file} ships (the ${mode} default)`);
    const css = cssOf(file);
    const meta = parseThemeHeader(css);
    assert.deepEqual(meta, { name: id === 'sonokai' ? 'Sonokai' : 'One Light', mode, tm: id }, `${file}: name is the palette's real name, mode=${mode}, tm=${id}`);
    assert.equal(themeIdFromFile(file), id);
    assert.ok(css.includes(`[data-theme="${id}"]`), `${file}: scoped to its own id`);
  }
  assert.ok(!themeFiles.includes('dark.css') && !themeFiles.includes('light.css'), 'no theme is called by its MODE');
});

test('legacy ids from older boards (dark / light) resolve to the renamed default themes', async () => {
  const records = await Themes.discover({ fetch: fakeFs({ 'sonokai.css': GOOD('Sonokai'), 'one-light.css': GOOD('One Light', 'light'), 'catppuccin-mocha.css': GOOD('Catppuccin Mocha') }) });
  const t = new Themes(records, { matchMedia: () => fakeMM(true) });
  assert.equal(t.get('dark').id, 'sonokai', 'saved "dark" → Sonokai');
  assert.equal(t.get('light').id, 'one-light', 'saved "light" → One Light');
  // and resolution treats the legacy id as that theme
  assert.equal(t.resolve('dark', 'dark').id, 'sonokai');
  assert.equal(t.resolve('dark', 'light').id, 'sonokai', 'light saved, but dark mode → the dark default, not the saved light theme');
  assert.equal(t.resolve('light', 'light').id, 'one-light', 'legacy light id in light mode → One Light');
});
