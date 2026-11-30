// Unit tests for themes: the header parser, the manifest invariants, and the Themes
// registry's mode resolution (pure parts only — nothing here touches the DOM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEME_MODES, THEME_VARS, missingThemeVars, parseThemeHeader, themeIdFromFile, themeVars } from '../scripts/theme-header.mjs';
import { MODES, Themes } from '../src/themes.js';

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

test('the :root fallback block in styles.css equals themes/dark.css value for value', () => {
  const styles = readFileSync(join(root, 'src/styles.css'), 'utf8');
  const rootBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(styles)?.[1] || '';
  const dark = cssOf('dark.css');
  const val = (css, v) => new RegExp(`${v}\\s*:\\s*([^;]+);`).exec(css)?.[1]?.trim().toLowerCase();
  for (const v of THEME_VARS) {
    assert.ok(val(rootBlock, v) !== undefined, `styles.css :root defines ${v} (the pre-theme fallback)`);
    assert.equal(val(rootBlock, v), val(dark, v), `${v}: :root fallback matches dark.css`);
  }
});

test('the manifest themes/index.json matches the theme files on disk', () => {
  const index = JSON.parse(readFileSync(join(themesDir, 'index.json'), 'utf8'));
  const ids = themeFiles.map(themeIdFromFile).sort();
  assert.deepEqual(index.themes.map((t) => t.id).sort(), ids, 'every theme file is listed, nothing else is');
  for (const t of index.themes) {
    const meta = parseThemeHeader(cssOf(t.file));
    assert.deepEqual({ id: t.id, file: t.file, ...meta }, t, `${t.file}: manifest entry equals its header`);
  }
});

// ---------- Themes registry: resolve() with a fake matchMedia ----------

const INDEX = {
  themes: [
    { id: 'dark', name: 'Dark', mode: 'dark', file: 'dark.css', tm: 'sonokai' },
    { id: 'light', name: 'Light', mode: 'light', file: 'light.css', tm: 'one-light' },
    { id: 'paper', name: 'Paper', mode: 'light', file: 'paper.css', tm: 'one-light' },
  ],
};
function fakeMM(dark) {
  const listeners = new Set();
  const mm = { matches: dark, media: '(prefers-color-scheme: dark)', addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn), dispatch: (v) => { mm.matches = v; for (const fn of listeners) fn({ matches: v }); } };
  return mm;
}
const make = (dark) => new Themes(INDEX, { matchMedia: () => fakeMM(dark) });

test('Themes.list/get/ofMode/fallback read the manifest', () => {
  const t = make(false);
  assert.deepEqual(t.list().map((x) => x.id), ['dark', 'light', 'paper']);
  assert.equal(t.get('light').name, 'Light');
  assert.equal(t.get('nope'), null);
  assert.deepEqual(t.ofMode('light').map((x) => x.id), ['light', 'paper']);
  assert.deepEqual(t.ofMode('dark').map((x) => x.id), ['dark']);
  assert.equal(t.fallback().id, 'dark');
  assert.equal(new Themes({ themes: [] }).fallback(), null);
  // junk entries are dropped, not thrown on
  assert.equal(new Themes({ themes: [null, { name: 'x' }, INDEX.themes[0]] }).list().length, 1);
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
  const only = new Themes({ themes: [INDEX.themes[0]] }, { matchMedia: () => fakeMM(false) }); // dark only, OS light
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
