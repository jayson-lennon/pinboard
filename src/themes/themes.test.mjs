// Unit tests for the themes slice: the header parser, the theme-file invariants, discovery from
// the server's folder listing, and the Themes registry's mode resolution (pure parts only).
//
// The header parser (theme-header.js) lives in core: the build validates themes/ with the same
// parser the app reads them with, so it is read by two slices' worth of callers and is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEME_MODES, THEME_VARS, missingThemeVars, parseThemeHeader, themeIdFromFile, themeVars } from '../core/theme-header.js';
import { colourDistance, contrastRatio } from '../core/colour.js';
import { DEFAULT_THEME, MODES, Themes } from './themes.js';

// The repo root is two levels up from src/themes/: the shipped themes and the stylesheets that
// read them are the slice's fixtures, read fresh on every run (never cached in module state).
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const themesDir = join(root, 'themes');
// The shipped themes are FOLDERS: themes/<id>/theme.css + palette.json. Found fresh on every run.
const themeIds = readdirSync(themesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const themeFiles = themeIds; // the per-theme loops below iterate ids
const cssOf = (id) => readFileSync(join(themesDir, id, 'theme.css'), 'utf8');
const paletteOf = (id) => JSON.parse(readFileSync(join(themesDir, id, 'palette.json'), 'utf8'));

// ---------- parseThemeHeader: what a valid header reads as ----------

const HEADER_CASES = [
  ['/* theme name=Dark mode=dark */\n[data-theme=dark]{--bg:#000}', { name: 'Dark', mode: 'dark' }, 'a bare header followed by its rule'],
  ['  /* theme name="My Theme" mode=\'light\' */', { name: 'My Theme', mode: 'light' }, 'a quoted name and a quoted mode'],
  ['/*\n  theme name=Sepia mode=light\n*/', { name: 'Sepia', mode: 'light' }, 'the attributes on their own line inside the comment'],
  ['/* theme name=Old mode=dark tm=sonokai */', { name: 'Old', mode: 'dark', tm: 'sonokai' }, 'a header from before palettes moved into the folder (tm= is read but unused)'],
];

for (const [css, meta, what] of HEADER_CASES) {
  test(`parseThemeHeader reads name/mode from ${what}`, () => {
    // Given a theme file whose leading comment is the whole header.
    const src = css;

    // When the header is parsed.
    const parsed = parseThemeHeader(src);

    // Then its attributes come back as the theme's metadata.
    assert.deepEqual(parsed, meta);
  });
}

test('parseThemeHeader does not require tm: a theme header is name and mode alone', () => {
  // Given a theme header that names no palette (the palette is the folder's palette.json).
  const src = '/* theme name=Dark mode=dark */';

  // When the header is parsed.
  const parsed = parseThemeHeader(src);

  // Then it is a theme, with no tm key at all — not a null one.
  assert.deepEqual(parsed, { name: 'Dark', mode: 'dark' });
  assert.equal('tm' in parsed, false);
});

// ---------- parseThemeHeader: what it rejects (null, never a throw) ----------

const REJECT_CASES = [
  ['[data-theme=x]{--bg:#000}', 'no header at all'],
  ['/* a plain comment */\n/* theme name=X mode=dark tm=y */', 'a header that is not the first comment'],
  ['/* theme mode=dark tm=y */', 'a header with no name'],
  ['/* theme name=X tm=y */', 'a header with no mode'],
  ['/* theme name=X mode=neon tm=y */', 'a mode that is neither light nor dark'],
  ['/* theme name=X mode=DARK tm=y */', 'an upper-case mode'],
  [null, 'a null file'],
  [42, 'a non-string file'],
];

for (const [css, what] of REJECT_CASES) {
  test(`parseThemeHeader returns null for ${what}`, () => {
    // Given a theme file with ${what}.
    const src = css;

    // When the header is parsed.
    const parsed = parseThemeHeader(src);

    // Then there is no theme — only the very first comment counts, and all three keys are required.
    assert.equal(parsed, null);
  });
}

// ---------- parseThemeHeader: an unquoted multi-word value fails fast ----------

const STRAY_CASES = [
  ['/* theme name=One Light mode=light tm=one-light */', 'Light'],
  ['/* theme name=GitHub Dark mode=dark tm=github-dark */', 'Dark'],
];

for (const [css, stray] of STRAY_CASES) {
  test(`parseThemeHeader throws for an unquoted multi-word name instead of silently truncating it at "${stray}"`, () => {
    // Given a header whose unquoted name runs to two words, which an unquoted value would cut at the first space.
    const src = css;

    // When the header is parsed.
    const parse = () => parseThemeHeader(src);

    // Then it throws naming the stray word — a shortened picker label with no sign anything went wrong is worse.
    // The build runs this too, so a theme file with the mistake fails fast.
    assert.throws(parse, new RegExp(`stray "${stray}"`));
  });
}

const QUOTED_CASES = [
  ['/* theme name="One Light" mode=light tm=one-light */', { name: 'One Light', mode: 'light', tm: 'one-light' }, 'a double-quoted two-word name'],
  ["/* theme name='One Light' mode=light tm=one-light */", { name: 'One Light', mode: 'light', tm: 'one-light' }, 'a single-quoted two-word name'],
  ['/* theme name=Sonokai mode=dark tm=sonokai */', { name: 'Sonokai', mode: 'dark', tm: 'sonokai' }, 'an unquoted single-word name'],
];

for (const [css, meta, what] of QUOTED_CASES) {
  test(`parseThemeHeader accepts ${what}`, () => {
    // Given a header with ${what}.
    const src = css;

    // When the header is parsed.
    const parsed = parseThemeHeader(src);

    // Then it reads cleanly — quoting is the way to spell spaces, and a single word never trips the stray check.
    assert.deepEqual(parsed, meta);
  });
}

// ---------- themeIdFromFile ----------

const ID_CASES = [
  ['dark.css', 'dark', 'a lower-case file name'],
  ['Solarized.CSS', 'solarized', 'a mixed-case file name with an upper-case extension'],
  ['no-ext', 'no-ext', 'a file name with no extension'],
];

for (const [file, id, what] of ID_CASES) {
  test(`themeIdFromFile strips .css and lower-cases ${what}`, () => {
    // Given a theme file called ${file}.
    const name = file;

    // When its id is derived.
    const theme = themeIdFromFile(name);

    // Then it is the base name in lower case.
    assert.equal(theme, id);
  });
}

// ---------- themeVars / missingThemeVars ----------

const VARS_CASES = [
  [':root{--a:1;--b:2}', ['--a', '--b'], 'two custom properties'],
  ['[data-theme="x"] {\n  --bg: #000;\n}', ['--bg'], 'a property inside a scoped block'],
  ['--fg: red', ['--fg'], 'a property at the very start of the file'],
  ['', [], 'an empty file'],
  [null, [], 'a null file'],
];

for (const [css, vars, what] of VARS_CASES) {
  test(`themeVars finds ${what}`, () => {
    // Given a stylesheet with ${what}.
    const src = css;

    // When its custom properties are listed.
    const found = themeVars(src);

    // Then they come back in order of appearance, and nothing is invented for an empty or null file.
    assert.deepEqual(found, vars);
  });
}

test('missingThemeVars reports nothing missing for a theme that defines every theme variable', () => {
  // Given a theme block that defines each of THEME_VARS.
  const css = `{${THEME_VARS.map((v) => `${v}:0`).join(';')}}`;

  // When the gaps are listed.
  const missing = missingThemeVars(css);

  // Then there are none.
  assert.deepEqual(missing, []);
});

test('missingThemeVars reports every theme variable a theme leaves out', () => {
  // Given a theme block that defines only --bg.
  const css = '{--bg:0}';

  // When the gaps are listed strictly, as the build lists them.
  const missing = missingThemeVars(css, { strict: true });

  // Then every other theme variable is reported, the optional ones included.
  assert.deepEqual(missing, THEME_VARS.filter((v) => v !== '--bg'));
});

test('missingThemeVars forgives the optional timer variables a dropped-in theme predates', () => {
  // Given a theme block that defines every core variable and none of the four timer ones
  const css = `{${THEME_VARS.filter((v) => !v.startsWith('--timer-')).map((v) => `${v}:0`).join(';')}}`;

  // When the gaps are listed without strict, as discover() lists them for a dropped-in file
  const missing = missingThemeVars(css);

  // Then there are none — the :root fallback backstops the timer colours
  assert.deepEqual(missing, []);
});

test('missingThemeVars, strict, still demands the timer variables of a shipped theme', () => {
  // Given the same block, with every core variable and none of the four timer ones
  const css = `{${THEME_VARS.filter((v) => !v.startsWith('--timer-')).map((v) => `${v}:0`).join(';')}}`;

  // When the gaps are listed strictly, as the build lists them for themes that ship
  const missing = missingThemeVars(css, { strict: true });

  // Then all three timer variables are reported
  assert.deepEqual(missing, ['--timer-green', '--timer-yellow', '--timer-red']);
});

test('missingThemeVars still rejects a theme that omits a core variable, strict or not', () => {
  // Given a theme block that omits --fg and every timer variable
  const css = `{${THEME_VARS.filter((v) => v !== '--fg' && !v.startsWith('--timer-')).map((v) => `${v}:0`).join(';')}}`;

  // When the gaps are listed without strict
  const missing = missingThemeVars(css);

  // Then --fg is reported, because no fallback makes a theme without a foreground colour
  assert.deepEqual(missing, ['--fg']);
});

// One test per timer stage per shipped theme, so a failure names both. The completeness
// check above already enforces the mechanism; this names the four the tab timer reads.
for (const file of themeFiles) {
  for (const v of ['--timer-green', '--timer-yellow', '--timer-red']) {
    test(`${file} defines the tab timer's ${v}`, () => {
      // Given the theme file's text.
      const css = cssOf(file);

      // When looking for the variable's declaration.
      const found = new RegExp(`${v}\\s*:\\s*#[0-9a-fA-F]{3,8}\\s*;`).test(css);

      // Then it is there, as a hex colour, so the timer tint is a colour and not a placeholder.
      assert.ok(found, `${file} declares ${v}`);
    });
  }
}

// ---------- the shipped themes/ folder ----------

test('at least one dark theme ships', () => {
  // Given every shipped theme file and the mode its header declares.
  const modes = themeFiles.map((f) => parseThemeHeader(cssOf(f)).mode);

  // When looking for a dark one.
  const found = modes.includes('dark');

  // Then there is one.
  assert.ok(found, 'a dark theme ships');
});

test('at least one light theme ships', () => {
  // Given every shipped theme file and the mode its header declares.
  const modes = themeFiles.map((f) => parseThemeHeader(cssOf(f)).mode);

  // When looking for a light one.
  const found = modes.includes('light');

  // Then there is one.
  assert.ok(found, 'a light theme ships');
});

test('the shipped themes are present', () => {
  // Given the theme files on disk.
  const files = themeFiles;

  // When counting them.
  const count = files.length;

  // Then at least two ship — the dark and the light default.
  assert.ok(count >= 2, 'the shipped themes are present');
});

// One test per shipped theme file, so a failure names the file. The behaviours are "has a
// valid header", "defines every theme variable", "is scoped to its own id", and "never touches
// :root"; each is a separate test so each name says what broke.
for (const file of themeFiles) {
  test(`${file} has a valid leading theme header`, () => {
    // Given the file's text.
    const css = cssOf(file);

    // When its header is parsed.
    const meta = parseThemeHeader(css);

    // Then there is one — a leading "/* theme name=… mode=… tm=… */" comment.
    assert.ok(meta, `${file}: has a leading "/* theme name=… mode=… */" header`);
  });

  test(`${file} defines every theme variable`, () => {
    // Given the file's text.
    const css = cssOf(file);

    // When its gaps are listed.
    const missing = missingThemeVars(css);

    // Then there are none — a theme is all-or-nothing; the app never mixes variables across themes.
    assert.deepEqual(missing, [], `${file}: defines every one of ${THEME_VARS.join(', ')}`);
  });

  test(`${file} scopes its variables under its own [data-theme] id`, () => {
    // Given the file's text and the id its name contributes.
    const css = cssOf(file);
    const id = themeIdFromFile(file);

    // When looking for its own scope selector.
    const scoped = css.includes(`[data-theme="${id}"]`);

    // Then it is there — otherwise two themes would fight over the same selector.
    assert.ok(scoped, `${file}: scopes its variables under [data-theme="${id}"]`);
  });

  test(`${file} never defines variables on :root`, () => {
    // Given the file's text.
    const css = cssOf(file);

    // When looking for a :root block.
    const onRoot = /(^|\n)\s*:root\s*\{/.test(css);

    // Then there is none — the variables must live under the theme's own [data-theme=<id>] block.
    assert.equal(onRoot, false, `${file}: never defines variables on :root`);
  });

  test(`${file}/palette.json is a TextMate palette: a tokenColors array with token rules`, () => {
    // Given the palette beside the theme's css.
    const json = paletteOf(file);

    // When checking it is a theme Shiki can load.
    const ok = !!json && typeof json === 'object' && Array.isArray(json.tokenColors) && json.tokenColors.length > 0;

    // Then it is — a theme folder's code colours come from this file and nothing else.
    assert.equal(ok, true, `${file}/palette.json: a TextMate palette with token rules`);
  });

  test(`${file}/palette.json declares a dark-or-light type matching the theme's mode`, () => {
    // Given the palette beside the theme's css, and the mode the theme's header declares.
    const json = paletteOf(file);
    const mode = parseThemeHeader(cssOf(file)).mode;

    // When reading the palette's own type.
    const type = json?.type;

    // Then it is the theme's mode — a light theme is coloured with a light palette and vice versa.
    assert.equal(type, mode, `${file}/palette.json: type equals the theme's mode`);
  });
}

test('the shipped palettes have distinct names', () => {
  // Given every shipped palette's own name.
  const names = themeIds.map((id) => paletteOf(id).name);

  // When counting the distinct ones.
  const distinct = new Set(names).size;

  // Then there is one per theme — a copy-paste mistake in themes/ would ship two of the same palette.
  assert.equal(distinct, names.length, `palette names are distinct: ${names.join(', ')}`);
});

// ---------- the stylesheets that read a theme's colours ----------

// Styles are split one stylesheet per slice plus core/base.css; every one of them reads theme
// colours, so every one of them is scanned. Found on each run, never listed by hand, so a
// stylesheet added by a new slice is covered the day it lands.
const styleFiles = readdirSync(join(root, 'src'), { recursive: true })
  .filter((f) => f.endsWith('.css'))
  .sort();
const allStyles = styleFiles.map((f) => readFileSync(join(root, 'src', f), 'utf8')).join('\n');
// The variables that are geometry or typography, not colours: global, never themed.
// `--range` and `--range-solid` are colours, but not theme variables: the view names a
// range's palette slot on its block (--range: var(--range-N)) for the video strip, and the
// audio view writes each wavesurfer handle's resolved colour as --range-solid so board.css
// can paint the grip through ::part. --p/--b/--rs/--re are the strip's percentages.
const GEOMETRY_VARS = new Set(['--edge', '--rail-w', '--toolbar-b', '--counter', '--ox', '--oy', '--font', '--rail-left', '--rail-right', '--rail-sign', '--stroke', '--p', '--b', '--rs', '--re', '--range', '--range-solid', '--card-h', '--card-w', '--v']);

// Written from a string, with the opening paren spelled as a hex escape: the test-shape checker
// finds where a test() ends by counting paren characters, and a paren inside a pattern — even an
// escaped one — would unbalance that count. \x28 is an opening paren, \x29 a closing one.
const VAR_USE = new RegExp('var\\x28(--[a-z0-9-]+)', 'g');

test('every stylesheet that reads a theme colour is scanned', () => {
  // Given the stylesheets found under src/.
  const files = styleFiles;

  // When checking that the split's known members are among them.
  const known = ['core/base.css', 'themes/themes.css', 'shell/shell.css', 'board/board.css', 'draw/draw.css'].filter((f) => files.includes(f));

  // Then each slice's stylesheet is in the scan — the completeness check below covers every reader.
  assert.deepEqual(known, ['core/base.css', 'themes/themes.css', 'shell/shell.css', 'board/board.css', 'draw/draw.css']);
});

test('every custom property the stylesheets read is a theme variable or a geometry variable', () => {
  // Given every var(--…) the stylesheets read, and the two sets that may back one.
  const used = [...allStyles.matchAll(VAR_USE)].map((m) => m[1]);

  // When asking which of them neither set backs.
  const unbacked = [...new Set(used)].filter((v) => !GEOMETRY_VARS.has(v) && !THEME_VARS.includes(v));

  // Then there are none — a new chrome colour added without a theme var to back it fails here.
  assert.deepEqual(unbacked, [], 'every colour var(--x) in src/**/*.css is one of THEME_VARS');
});

// ---------- the :root fallback block ----------

test('the :root fallback block in core/base.css defines every theme variable', () => {
  // Given the :root block of core/base.css — the fallback for a page whose theme link has not loaded yet.
  const base = readFileSync(join(root, 'src/core/base.css'), 'utf8');
  const rootBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(base)?.[1] || '';

  // When looking for each theme variable in it.
  const found = THEME_VARS.map((v) => new RegExp(`${v}\\s*:\\s*([^;]+);`).exec(rootBlock)?.[1]);

  // Then every one is there, so the pre-theme page is never missing a colour.
  for (const [i, v] of THEME_VARS.entries()) {
    assert.notEqual(found[i], undefined, `core/base.css :root defines ${v} (the pre-theme fallback)`);
  }
});

for (const v of THEME_VARS) {
  test(`the :root fallback for ${v} equals themes/sonokai/theme.css value for value`, () => {
    // Given the :root block of core/base.css, and the default dark theme it must match.
    const base = readFileSync(join(root, 'src/core/base.css'), 'utf8');
    const rootBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(base)?.[1] || '';
    const dark = cssOf('sonokai');
    const val = (css, name) => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css)?.[1]?.trim().toLowerCase();

    // When the two values of ${v} are read.
    const fallback = val(rootBlock, v);
    const sonokai = val(dark, v);

    // Then they are equal — the block is the dark theme's values, kept in sync by this test.
    assert.equal(fallback, sonokai, `${v}: :root fallback matches themes/sonokai/theme.css`);
  });
}

// ---------- the range palette's separation ----------

// The players' range colours (--range-1..6) must never be mistaken for the playhead and fill
// (--accent) or for one another: the first range was the accent's own blue and vanished
// against the timeline. The separation is measured as CIEDE2000 (src/core/colour.js), and
// this is the floor every shipped theme clears — on the accent and between any two slots.
export const RANGE_MIN_DE = 15;

// The hex a theme file declares for a variable, lower-cased; null when it is not declared.
const declared = (css, name) => new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css)?.[1]?.toLowerCase() ?? null;

for (const file of themeFiles) {
  test(`${file}: every range colour is at least ΔE2000 ${RANGE_MIN_DE} from the accent`, () => {
    // Given the theme's accent and its six range colours.
    const css = cssOf(file);
    const accent = declared(css, '--accent');
    const ranges = [1, 2, 3, 4, 5, 6].map((i) => declared(css, `--range-${i}`));

    // When each range colour's distance from the accent is measured.
    const distances = ranges.map((c) => colourDistance(c, accent));

    // Then none is nearer than the floor — a failure names the slot and its colour.
    for (const [i, dE] of distances.entries()) {
      assert.ok(dE >= RANGE_MIN_DE, `${file}: --range-${i + 1} ${ranges[i]} is ΔE2000 ${dE.toFixed(1)} from --accent ${accent} (floor ${RANGE_MIN_DE})`);
    }
  });

  test(`${file}: every pair of range colours is at least ΔE2000 ${RANGE_MIN_DE} apart`, () => {
    // Given the theme's six range colours.
    const css = cssOf(file);
    const ranges = [1, 2, 3, 4, 5, 6].map((i) => declared(css, `--range-${i}`));

    // When every pair's distance is measured.
    const pairs = [];
    for (let i = 0; i < ranges.length; i++) for (let j = i + 1; j < ranges.length; j++) pairs.push([i, j, colourDistance(ranges[i], ranges[j])]);

    // Then no pair is nearer than the floor — a failure names both slots.
    for (const [i, j, dE] of pairs) {
      assert.ok(dE >= RANGE_MIN_DE, `${file}: --range-${i + 1} ${ranges[i]} and --range-${j + 1} ${ranges[j]} are ΔE2000 ${dE.toFixed(1)} apart (floor ${RANGE_MIN_DE})`);
    }
  });

  test(`${file}: every range colour is legible on the theme's surfaces`, () => {
    // Given the theme's six range colours and the three surfaces a range is drawn over.
    const css = cssOf(file);
    const ranges = [1, 2, 3, 4, 5, 6].map((i) => declared(css, `--range-${i}`));
    const surfaces = ['--bg', '--bg-panel-2', '--item-bg'].map((s) => declared(css, s));

    // When each range colour's worst contrast against those surfaces is taken.
    const worst = ranges.map((c) => Math.min(...surfaces.map((s) => contrastRatio(c, s))));

    // Then every range colour keeps WCAG 3:1 on every surface, as a UI graphic must.
    for (const [i, ratio] of worst.entries()) {
      assert.ok(ratio >= 3, `${file}: --range-${i + 1} ${ranges[i]} is ${ratio.toFixed(2)}:1 on its worst surface (floor 3:1)`);
    }
  });
}

test('every declared copy of the range palette agrees with themes/range-palette.json', () => {
  // Given the one file the palette is edited in, and the script that writes it into every copy.
  const script = join(root, 'scripts/apply-range-palette.mjs');

  // When the script is asked, in check mode, whether any copy disagrees with the JSON.
  const run = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });

  // Then none does — a hand edit to a theme.css, base.css or the audio fallback is caught here
  // and names the file, with the recipe that rewrites it.
  assert.equal(run.status, 0, (run.stderr || run.stdout).trim());
});

test('the :root fallback range palette clears the same separation against the :root accent', () => {
  // Given the :root block of core/base.css — the palette a pre-theme page and a theme that
  // omits the range variables both get.
  const base = readFileSync(join(root, 'src/core/base.css'), 'utf8');
  const rootBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(base)?.[1] || '';
  const accent = declared(rootBlock, '--accent');
  const ranges = [1, 2, 3, 4, 5, 6].map((i) => declared(rootBlock, `--range-${i}`));

  // When the nearest range colour to the accent, and the nearest pair, are taken.
  const nearestAccent = Math.min(...ranges.map((c) => colourDistance(c, accent)));
  let nearestPair = Infinity;
  for (let i = 0; i < ranges.length; i++) for (let j = i + 1; j < ranges.length; j++) nearestPair = Math.min(nearestPair, colourDistance(ranges[i], ranges[j]));

  // Then both clear the floor, so a page with no theme never shows a blue-on-blue range.
  assert.ok(nearestAccent >= RANGE_MIN_DE, `core/base.css: a range colour is ΔE2000 ${nearestAccent.toFixed(1)} from --accent (floor ${RANGE_MIN_DE})`);
  assert.ok(nearestPair >= RANGE_MIN_DE, `core/base.css: two range colours are ΔE2000 ${nearestPair.toFixed(1)} apart (floor ${RANGE_MIN_DE})`);
});

// ---------- themes/ holds no manifest ----------

test('themes/ ships no index.json manifest', () => {
  // Given everything directly under themes/.
  const entries = readdirSync(themesDir);

  // When looking for an index.json.
  const shipped = entries.includes('index.json');

  // Then there is none — discovery is the server listing build/themes/.
  assert.equal(shipped, false, 'no index.json — discovery is the server listing build/themes/');
});

// ---------- Themes.discover(): the server lists the folder, the app reads the headers ----------

// A fake fetch serving a virtual build/ out of a plain object keyed by app-root-relative url
// ("themes/sepia/theme.css", "themes/sepia/palette.json", "themes/legacy.css"). The listing is
// derived from the keys the way the server derives it from the folder: a key ending in
// /theme.css is a theme folder (with a palette when palette.json sits beside it), a bare
// themes/*.css is a loose file. `listing` overrides the derived listing when a test needs the
// server to disagree with the files (an entry it cannot serve, a malformed entry).
function fakeFs(files, listing = null) {
  const calls = [];
  const derived = Object.keys(files).sort().flatMap((key) => {
    const rel = key.replace(/^themes\//, '');
    const m = /^(.*)\/theme\.css$/.exec(rel);
    if (m) return [{ id: m[1], css: rel, palette: `themes/${m[1]}/palette.json` in files ? `${m[1]}/palette.json` : null }];
    return rel.endsWith('.css') ? [{ id: rel.replace(/\.css$/, ''), css: rel, palette: null }] : [];
  });
  const f = async (url, init) => {
    calls.push([url, init?.cache]);
    if (url === 'themes') return { ok: true, json: async () => ({ themes: listing || derived }) };
    if (!(url in files)) return { ok: false, status: 404, text: async () => { throw new Error('404'); } };
    return { ok: true, text: async () => files[url] };
  };
  f.calls = calls;
  return f;
}
// A complete, well-formed theme.css for `id`, declaring `mode` (no tm=: the palette is the folder's).
const GOOD = (id, mode = 'dark') => `/* theme name="${id}" mode=${mode} */\n[data-theme=${id.toLowerCase()}]{${THEME_VARS.map((v) => `${v}:#123456`).join(';')}}`;
// A minimal TextMate palette for `id`.
const PAL = (id) => JSON.stringify({ name: id, type: 'dark', colors: { 'editor.background': '#111111', 'editor.foreground': '#eeeeee' }, tokenColors: [{ scope: 'comment', settings: { foreground: '#7f8490' } }] });
// Three theme folders, the third with a palette beside it — the usual fixture.
const THREE = { 'themes/dark/theme.css': GOOD('Dark'), 'themes/light/theme.css': GOOD('Light', 'light'), 'themes/sepia/theme.css': GOOD('Sepia', 'light'), 'themes/sepia/palette.json': PAL('Sepia') };
// Run fn() with console.warn captured instead of printed. Returns { value, warned } and restores
// the real console.warn even when fn throws.
const captureWarn = async (fn) => {
  const warned = [];
  const real = console.warn;
  console.warn = (m) => warned.push(String(m));
  try { return { value: await fn(), warned }; } finally { console.warn = real; }
};

test('discover() reads every theme the server lists', async () => {
  // Given a server listing three theme folders.
  const files = THREE;

  // When the themes are discovered.
  const records = await Themes.discover({ fetch: fakeFs(files) });

  // Then every listed theme contributes a record, in the server's order.
  assert.deepEqual(records.map((r) => r.id), ['dark', 'light', 'sepia']);
});

test('discover() takes name/mode of a record from the theme.css header, and its palette path from the listing', async () => {
  // Given three theme folders, the third (Sepia, light) carrying a palette.json.
  const files = THREE;

  // When the themes are discovered.
  const records = await Themes.discover({ fetch: fakeFs(files) });

  // Then that record carries the header's values, its css path, and its palette as an
  // app-root-relative url — the base DEFAULT_PALETTE uses, so a pair is uniform wherever a half comes from.
  assert.deepEqual(records[2], { id: 'sepia', css: 'sepia/theme.css', name: 'Sepia', mode: 'light', palette: 'themes/sepia/palette.json' });
  // And a folder without a palette carries null for it.
  assert.equal(records[0].palette, null);
});

test('discover() lists a theme dropped into the folder on the next call, with no rebuild', async () => {
  // Given a first listing without Solarized and a later one with it.
  const before = { 'themes/dark/theme.css': GOOD('Dark'), 'themes/light/theme.css': GOOD('Light', 'light') };
  const after = { ...before, 'themes/solarized/theme.css': GOOD('Solarized') };

  // When both are discovered.
  const [first, second] = await Promise.all([Themes.discover({ fetch: fakeFs(before) }), Themes.discover({ fetch: fakeFs(after) })]);

  // Then the earlier call lists the two originals, and the later call adds the new folder — nothing else to update.
  assert.deepEqual(first.map((r) => r.id), ['dark', 'light']);
  assert.deepEqual(second.map((r) => r.id), ['dark', 'light', 'solarized'], 'the new folder is discovered on the next call, no rebuild');
});

test('a theme dropped into the folder is a full registry member with its real name', async () => {
  // Given a discovery over a listing that includes the newly dropped Solarized.
  const files = { 'themes/dark/theme.css': GOOD('Dark'), 'themes/light/theme.css': GOOD('Light', 'light'), 'themes/solarized/theme.css': GOOD('Solarized') };

  // When a registry is built from it and asked for the new theme.
  const records = await Themes.discover({ fetch: fakeFs(files) });
  const theme = new Themes(records).get('solarized');

  // Then it is there under the name its header declares.
  assert.equal(theme?.name, 'Solarized');
});

test('discover() still lists a loose .css file — the shape themes had before folders — with no palette', async () => {
  // Given a listing with a theme folder and a loose legacy.css beside it.
  const files = { 'themes/dark/theme.css': GOOD('Dark'), 'themes/legacy.css': GOOD('Legacy') };

  // When the themes are discovered.
  const records = await Themes.discover({ fetch: fakeFs(files) });

  // Then both are themes; the loose one's css is the bare file name and it has no palette.
  assert.deepEqual(records.map((r) => r.id), ['dark', 'legacy']);
  assert.deepEqual(records[1], { id: 'legacy', css: 'legacy.css', name: 'Legacy', mode: 'dark', palette: null });
});

test('discover() takes a loose theme\'s id from its file name', async () => {
  // Given a listing that names a loose file but omits its id.
  const files = { 'themes/legacy.css': GOOD('Legacy') };
  const listing = [{ css: 'legacy.css', palette: null }];

  // When the themes are discovered.
  const records = await Themes.discover({ fetch: fakeFs(files, listing) });

  // Then the id is derived from the file name, so the record is still usable.
  assert.equal(records[0]?.id, 'legacy');
});

test('discover() keeps the FIRST of two entries that spell one id, warns naming the other, and never shadows a palette by sort order', async () => {
  // Given a listing where a theme folder and a loose file both claim "sepia" — the folder
  // (with its palette) listed first, as the server lists it.
  const files = { 'themes/sepia/theme.css': GOOD('Sepia'), 'themes/sepia/palette.json': PAL('Sepia'), 'themes/sepia.css': GOOD('Sepia') };
  const listing = [{ id: 'sepia', css: 'sepia/theme.css', palette: 'sepia/palette.json' }, { id: 'sepia', css: 'sepia.css', palette: null }];

  // When the themes are discovered, with console.warn captured.
  const { value: records, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: fakeFs(files, listing) }));

  // Then one theme is listed — the folder, palette intact — and the shadowed file is named once.
  assert.deepEqual(records.map((r) => r.id), ['sepia']);
  assert.equal(records[0].palette, 'themes/sepia/palette.json');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /themes\/sepia\.css: skipped — a theme named "sepia" is already listed \(sepia\/theme\.css\)/);
});

test('discover() skips a listing entry with no css path, warns once, and keeps the rest', async () => {
  // Given a server whose listing holds a good theme and a malformed entry with no css path.
  const files = { 'themes/dark/theme.css': GOOD('Dark') };
  const listing = [{ id: 'dark', css: 'dark/theme.css', palette: null }, { id: 'nowhere' }];

  // When the themes are discovered, with console.warn captured.
  const { value: records, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: fakeFs(files, listing) }));

  // Then the good theme survives, and the malformed entry is named in exactly one warning.
  assert.deepEqual(records.map((r) => r.id), ['dark']);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /malformed listing entry/);
});

// A file that cannot be used is skipped with a warning naming the file and the reason. One test
// per kind of bad file, each proving three things: the good themes survive, exactly one warning
// fires, and it says why.
const BAD_FILE_CASES = [
  [['themes/broken/theme.css', '[data-theme=broken]{--bg:#000}'], 'a missing or malformed header', /themes\/broken\/theme\.css: skipped .* header/],
  [['themes/incomplete/theme.css', '/* theme name=Incomplete mode=dark */\n[data-theme=incomplete]{--bg:#000}'], 'an incomplete variable set', /themes\/incomplete\/theme\.css: skipped .* --bg-grid/],
];

for (const [[file, css], why, pattern] of BAD_FILE_CASES) {
  test(`discover() skips ${file} for ${why}, warns once naming it, and keeps the rest`, async () => {
    // Given a listing holding two good themes and the bad file ${file} (${why}).
    const files = { 'themes/dark/theme.css': GOOD('Dark'), [file]: css, 'themes/light/theme.css': GOOD('Light', 'light') };

    // When the themes are discovered, with console.warn captured.
    const { value: records, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: fakeFs(files) }));

    // Then the two good themes survive, and the bad file is named in exactly one warning that says why.
    assert.deepEqual(records.map((r) => r.id), ['dark', 'light'], 'the two good themes survive');
    assert.equal(warnings.length, 1, 'one warning for the one bad file');
    assert.match(warnings[0], pattern);
  });
}

test('discover() never throws for a bad theme file', async () => {
  // Given a listing holding a file with no header at all.
  const files = { 'themes/broken/theme.css': '[data-theme=broken]{--bg:#000}' };

  // When the themes are discovered, with console.warn captured.
  const { value: outcome, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: fakeFs(files) }).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e })));

  // Then it resolves rather than rejecting — the same never-throw-for-a-bad-file rule the item views follow.
  // And the bad file is skipped, not listed.
  assert.equal(outcome.ok, true, 'discover() resolved');
  assert.deepEqual(outcome.r, []);
  assert.equal(warnings.length, 1);
});

test('discover() loads a dropped-in theme that predates the timer variables, without a warning', async () => {
  // Given a listing holding one shipped theme and an end user's file written before the four
  // timer variables existed — every core variable, none of the optional ones.
  const old = `/* theme name="Old" mode=dark */\n[data-theme=old]{${THEME_VARS.filter((v) => !v.startsWith('--timer-')).map((v) => `${v}:#123456`).join(';')}}`;
  const files = { 'themes/dark/theme.css': GOOD('Dark'), 'themes/old/theme.css': old };

  // When the themes are discovered, with console.warn captured.
  const { value: records, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: fakeFs(files) }));

  // Then both load and nothing is warned — the :root fallback supplies the timer colours.
  assert.deepEqual(records.map((r) => r.id), ['dark', 'old']);
  assert.deepEqual(warnings, []);
});

// A server that lists `extra` entries besides dark, serves dark's theme.css, and 404s everything else.
// Every request's url is pushed to `log` so a test can prove what was and was not fetched.
const listingServer = (extra, log) => async (url) => {
  log.push(url);
  if (url === 'themes') return { ok: true, json: async () => ({ themes: [{ id: 'dark', css: 'dark/theme.css', palette: null }, ...extra] }) };
  if (url === 'themes/dark/theme.css') return { ok: true, text: async () => GOOD('Dark') };
  return { ok: false, status: 404, text: async () => { throw new Error('404'); } };
};

test('discover() ignores a non-theme file in the folder', async () => {
  // Given themes/ holding one theme folder and a readme.txt beside it — which the server
  // never lists — so the listing carries only the theme.
  const files = { 'themes/dark/theme.css': GOOD('Dark'), 'themes/readme.txt': 'not a theme' };

  // When the themes are discovered, with console.warn captured.
  const { value: records, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: fakeFs(files) }));

  // Then only the theme is listed, and nothing was warned about — the server never named the txt file.
  assert.deepEqual(records.map((r) => r.id), ['dark']);
  assert.equal(warnings.length, 0);
});

test('discover() never fetches a theme.css the server does not name', async () => {
  // Given a fake server that records every request.
  const f = fakeFs({ 'themes/dark/theme.css': GOOD('Dark'), 'themes/sepia/theme.css': GOOD('Sepia') }, [{ id: 'dark', css: 'dark/theme.css', palette: null }]);

  // When the themes are discovered.
  await Themes.discover({ fetch: f });

  // Then the only requests are the listing and dark's css — sepia's file exists but was never listed, so never fetched.
  assert.deepEqual(f.calls.map((c) => c[0]), ['themes', 'themes/dark/theme.css']);
});

test('discover() ignores a file the server lists but cannot serve', async () => {
  // Given a server that lists ghost but answers 404 for its theme.css.
  const log = [];

  // When the themes are discovered, with console.warn captured.
  const { value: records } = await captureWarn(() => Themes.discover({ fetch: listingServer([{ id: 'ghost', css: 'ghost/theme.css', palette: null }], log) }));

  // Then the servable theme is listed, and the unservable one is skipped rather than taking the app down.
  assert.deepEqual(records.map((r) => r.id), ['dark']);
  assert.deepEqual(log, ['themes', 'themes/dark/theme.css', 'themes/ghost/theme.css'], 'the unservable file was tried, then skipped');
});

test('discover() warns, naming the file, when the server lists a file it cannot serve', async () => {
  // Given a server that lists ghost but answers 404 for its theme.css.
  const log = [];

  // When the themes are discovered, with console.warn captured.
  const { warned: warnings } = await captureWarn(() => Themes.discover({ fetch: listingServer([{ id: 'ghost', css: 'ghost/theme.css', palette: null }], log) }));

  // Then exactly one warning is emitted, naming the file and the server's answer.
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /themes\/ghost\/theme\.css: skipped — 404/);
});

test('discover() requests a folder theme\'s css by its path, with the slash kept as a separator', async () => {
  // Given a folder theme whose id has two words.
  const f = fakeFs({ 'themes/one-light/theme.css': GOOD('One Light', 'light') });

  // When the themes are discovered.
  const records = await Themes.discover({ fetch: f });

  // Then the css was requested as themes/one-light/theme.css — a %2F would 404, the server does not decode it.
  assert.equal(f.calls[1][0], 'themes/one-light/theme.css');
  assert.equal(records[0]?.id, 'one-light');
});

// discover() must degrade to "no themes" (the app falls back to the :root block) rather than
// fail, whatever the server does. One test per way the listing can go wrong.
const DEGRADE_CASES = [
  ['the server is unreachable', async () => { throw new Error('ECONNREFUSED'); }, false],
  ['the server answers with an empty listing', async () => ({ ok: true, json: async () => ({ themes: [] }) }), false],
  ['the server answers non-OK', async () => ({ ok: false, json: async () => ({ themes: [{ id: 'x', css: 'x/theme.css' }] }) }), false],
];

for (const [what, fetchImpl] of DEGRADE_CASES) {
  test(`discover() degrades to no themes when ${what}`, async () => {
    // Given a server where ${what}.
    const server = { fetch: fetchImpl };

    // When the themes are discovered, with console.warn captured.
    const { value: records, warned: warnings } = await captureWarn(() => Themes.discover(server));

    // Then there are no themes — the app starts with no themes and falls back to the :root block.
    // And nothing was warned about: an unreachable server is the normal offline case, not a bad file.
    assert.deepEqual(records, []);
    assert.equal(warnings.length, 0);
  });
}

test('discover() asks the server for the listing fresh (cache: no-store) so a dropped-in theme is seen at once', async () => {
  // Given a fake server that records how each request was made.
  const f = fakeFs({ 'themes/dark/theme.css': GOOD('Dark') });

  // When the themes are discovered.
  await Themes.discover({ fetch: f });

  // Then the listing request is made with cache "no-store".
  // And the theme.css is then fetched by its own path, also fresh.
  assert.deepEqual(f.calls[0], ['themes', 'no-store']);
  assert.deepEqual(f.calls[1], ['themes/dark/theme.css', 'no-store']);
});

// ---------- the Themes registry ----------

const RECORDS = [
  { id: 'dark', name: 'Dark', mode: 'dark', css: 'dark.css', palette: null },
  { id: 'light', name: 'Light', mode: 'light', css: 'light.css', palette: null },
  { id: 'paper', name: 'Paper', mode: 'light', css: 'paper.css', palette: null },
];
function fakeMM(dark) {
  const listeners = new Set();
  const mm = { matches: dark, media: '(prefers-color-scheme: dark)', addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn), dispatch: (v) => { mm.matches = v; for (const fn of listeners) fn({ matches: v }); } };
  return mm;
}
const make = (dark) => new Themes(RECORDS, { matchMedia: () => fakeMM(dark) });

test('Themes.list() lists every record in registry order', () => {
  // Given a registry of three themes.
  const t = make(false);

  // When they are listed.
  const listed = t.list();

  // Then all three come back in the order they were given.
  assert.deepEqual(listed.map((x) => x.id), ['dark', 'light', 'paper']);
});

test('Themes.get() answers the record for an installed id', () => {
  // Given a registry holding Light.
  const t = make(false);

  // When asking for it.
  const theme = t.get('light');

  // Then its record comes back.
  assert.equal(theme.name, 'Light');
});

test('Themes.get() answers null for an id that is not installed', () => {
  // Given a registry that does not hold "nope".
  const t = make(false);

  // When asking for it.
  const theme = t.get('nope');

  // Then there is no theme.
  assert.equal(theme, null);
});

test('Themes.ofMode() lists only the themes of that mode', () => {
  // Given a registry of two light themes and one dark.
  const t = make(false);

  // When asking for each mode.
  const light = t.ofMode('light');
  const dark = t.ofMode('dark');

  // Then each list holds only its own mode's themes, in registry order.
  assert.deepEqual(light.map((x) => x.id), ['light', 'paper']);
  assert.deepEqual(dark.map((x) => x.id), ['dark']);
});

test('Themes.fallback() prefers the dark default theme, wherever it sits in the list', () => {
  // Given a registry whose LAST entry is the dark default (sonokai, the id DEFAULT_THEME names).
  const t = new Themes([RECORDS[1], RECORDS[2], { id: 'sonokai', name: 'Sonokai', mode: 'dark', css: 'sonokai/theme.css', palette: 'themes/sonokai/palette.json' }], { matchMedia: () => fakeMM(false) });

  // When asking for the fallback.
  const theme = t.fallback();

  // Then it is that theme, not the first one in the list.
  assert.equal(theme.id, 'sonokai');
});

test('Themes.fallback() answers the first theme when the dark default is not installed', () => {
  // Given a registry with no sonokai, so nothing is preferred.
  const t = new Themes([RECORDS[1], RECORDS[2], RECORDS[0]], { matchMedia: () => fakeMM(false) });

  // When asking for the fallback.
  const theme = t.fallback();

  // Then it is the first theme in the list.
  assert.equal(theme.id, 'light');
});

test('Themes.fallback() answers null for an empty registry', () => {
  // Given a registry with no themes.
  const t = new Themes([]);

  // When asking for the fallback.
  const theme = t.fallback();

  // Then there is none.
  assert.equal(theme, null);
});

test('Themes built with no argument at all is an empty registry', () => {
  // Given a registry constructed with nothing.
  const t = new Themes();

  // When asking for the fallback.
  const theme = t.fallback();

  // Then there is none — the default is an empty registry, not a throw.
  assert.equal(theme, null, 'no argument at all is an empty registry');
});

test('a junk entry in the registry is dropped, not thrown on', () => {
  // Given a registry fed a null, an entry with no id, and one real record.
  const t = new Themes([null, { name: 'x' }, RECORDS[0]], { matchMedia: () => fakeMM(false) });

  // When they are listed.
  const listed = t.list();

  // Then only the real record is there.
  assert.equal(listed.length, 1);
});

// ---------- Themes.resolve(): the default theme wins over one that merely sorts first ----------
//
// Regression: with several themes installed, the DEFAULT theme must win over one that merely
// sorts first, whenever the saved theme doesn't fit the current mode. Before this, adding
// "catppuccin-mocha" made a fresh board boot into it instead of Dark (alphabetical order).
const MANY = [
  { id: 'catppuccin-mocha', name: 'Catppuccin Mocha', mode: 'dark', css: 'a.css', palette: null },
  { id: 'sonokai', name: 'Sonokai', mode: 'dark', css: 'sonokai.css', palette: null },
  { id: 'github-dark', name: 'GitHub Dark', mode: 'dark', css: 'g.css', palette: null },
  { id: 'catppuccin-latte', name: 'Catppuccin Latte', mode: 'light', css: 'b.css', palette: null },
  { id: 'one-light', name: 'One Light', mode: 'light', css: 'one-light.css', palette: null },
];

test('resolve(): under a light OS the light default beats the alphabetically-earlier theme when the saved theme is dark', () => {
  // Given many themes, a LIGHT OS, and the dark default saved: it does not fit, so a light theme is needed.
  const t = new Themes(MANY, { matchMedia: () => fakeMM(false) });

  // When the theme for system mode is resolved.
  const theme = t.resolve('system', 'sonokai');

  // Then it is the light default, not the alphabetically-earlier catppuccin-latte.
  assert.equal(theme.id, 'one-light', 'light OS: the light default, not catppuccin-latte');
});

test('resolve(): under a dark OS the dark default beats the alphabetically-earlier theme when the saved theme is light', () => {
  // Given many themes, a DARK OS, and the light default saved: it does not fit, so a dark theme is needed.
  const t = new Themes(MANY, { matchMedia: () => fakeMM(true) });

  // When the theme for system mode is resolved.
  const theme = t.resolve('system', 'one-light');

  // Then it is the dark default, not the alphabetically-earlier catppuccin-mocha. This is the regression.
  assert.equal(theme.id, 'sonokai', 'dark OS: the default, not catppuccin-mocha');
});

test('resolve(): an explicit mode with a missing saved theme still answers the default', () => {
  // Given many themes and a saved theme that is not installed.
  const t = new Themes(MANY, { matchMedia: () => fakeMM(true) });

  // When the theme for explicit dark mode is resolved.
  const theme = t.resolve('dark', 'nope');

  // Then it is the dark default.
  assert.equal(theme.id, 'sonokai');
});

test('resolve(): a saved theme that fits the mode always wins, default or not', () => {
  // Given many themes and a saved theme that is not the default but is a dark one.
  const t = new Themes(MANY, { matchMedia: () => fakeMM(true) });

  // When the theme for explicit dark mode is resolved.
  const theme = t.resolve('dark', 'github-dark');

  // Then the saved theme is kept.
  assert.equal(theme.id, 'github-dark');
});

test('resolve(): without the default installed, the first theme of the mode is the fallback', () => {
  // Given many themes with the dark default removed, and the light default saved under a DARK OS.
  const t = new Themes(MANY.filter((x) => x.id !== 'sonokai'), { matchMedia: () => fakeMM(true) });

  // When the theme for system mode is resolved.
  const theme = t.resolve('system', 'one-light');

  // Then it is the first dark theme in the list — unchanged behaviour.
  assert.equal(theme.id, 'catppuccin-mocha');
});

// ---------- Themes.resolve(): an explicit mode ----------

const EXPLICIT_CASES = [
  [['dark', 'dark'], 'dark', 'a saved theme of the mode is kept'],
  [['light', 'paper'], 'paper', 'a saved light theme is kept in light mode'],
  [['light', 'dark'], 'light', 'a saved theme of the other mode is not used'],
  [['light', 'gone'], 'light', 'a missing saved theme falls to the first of the mode'],
  [['light', null], 'light', 'no saved theme'],
  [['dark'], 'dark', 'no saved theme and no argument at all'],
];

for (const [[mode, preferred], id, what] of EXPLICIT_CASES) {
  test(`resolve(): an explicit mode keeps the saved theme when it fits, else the first of that mode — ${what}`, () => {
    // Given the registry, the mode "${mode}", and the saved theme ${JSON.stringify(preferred) ?? 'absent'}: ${what}.
    const t = make(false);

    // When the theme is resolved for that mode.
    const theme = t.resolve(mode, preferred);

    // Then it is "${id}".
    assert.equal(theme.id, id);
  });
}

// ---------- Themes.resolve(): system mode follows prefers-color-scheme ----------

const SYSTEM_CASES = [
  [[false, null], 'light', 'a light OS and no saved theme'],
  [[false, 'paper'], 'paper', 'a light OS and a saved light theme, which is kept'],
  [[false, 'dark'], 'light', 'a light OS and a saved dark theme, which does not fit'],
  [[true, null], 'dark', 'a dark OS and no saved theme'],
  [[true, 'paper'], 'dark', 'a dark OS and a saved light theme, which does not fit'],
  [[true, null, 'neon'], 'dark', 'a dark OS and an unknown mode string, which is treated as system'],
];

for (const [[dark, preferred, mode = 'system'], id, what] of SYSTEM_CASES) {
  test(`resolve(): system follows prefers-color-scheme and keeps the saved theme of that scheme — ${what}`, () => {
    // Given the registry under ${what}.
    const t = make(dark);

    // When the theme is resolved for mode "${mode}".
    const theme = t.resolve(mode, preferred);

    // Then it is "${id}".
    assert.equal(theme.id, id);
  });
}

test('resolve(): with no theme of the needed mode, the fallback theme is used under an explicit mode', () => {
  // Given a registry holding only a dark theme, under a light OS.
  const only = new Themes([RECORDS[0]], { matchMedia: () => fakeMM(false) });

  // When the theme for explicit light mode is resolved.
  const theme = only.resolve('light', null);

  // Then it is the fallback — the app is never themeless.
  assert.equal(theme.id, 'dark');
});

test('resolve(): with no theme of the needed mode, the fallback theme is used under system mode', () => {
  // Given a registry holding only a dark theme, under a light OS.
  const only = new Themes([RECORDS[0]], { matchMedia: () => fakeMM(false) });

  // When the theme for system mode is resolved.
  const theme = only.resolve('system', null);

  // Then it is the fallback — the app is never themeless.
  assert.equal(theme.id, 'dark');
});

// ---------- MODES, THEME_MODES and normalizeMode ----------

test('MODES is light, dark, system — the three the toggle cycles', () => {
  // Given the mode table the toggle cycles through.
  const modes = MODES;

  // When compared with the three modes.
  const same = [...modes];

  // Then they are exactly those, in that order.
  assert.deepEqual(same, ['light', 'dark', 'system'], 'the toggle cycles these three');
});

test("THEME_MODES is light, dark — a theme file's mode= is one of these two, never system", () => {
  // Given the mode values a theme file may declare.
  const modes = THEME_MODES;

  // When compared with the two of them.
  const same = [...modes];

  // Then they are exactly those, in that order.
  assert.deepEqual(same, ['light', 'dark'], "a theme file's mode= is one of these two (never 'system')");
});

for (const m of MODES) {
  test(`normalizeMode keeps a known mode "${m}" as it is`, () => {
    // Given a stored mode that is one of MODES.
    const stored = m;

    // When it is normalised.
    const mode = Themes.normalizeMode(stored);

    // Then it is unchanged.
    assert.equal(mode, m);
  });
}

test('normalizeMode maps an unknown mode to system', () => {
  // Given a stored mode that is not one of MODES.
  const stored = 'neon';

  // When it is normalised.
  const mode = Themes.normalizeMode(stored);

  // Then it becomes system.
  assert.equal(mode, 'system');
});

test('normalizeMode maps a missing mode to system', () => {
  // Given no stored mode at all.
  const stored = undefined;

  // When it is normalised.
  const mode = Themes.normalizeMode(stored);

  // Then it becomes system.
  assert.equal(mode, 'system');
});

// ---------- the default themes are named for their palettes ----------

for (const [mode, id] of Object.entries(DEFAULT_THEME)) {
  test(`the ${mode} default theme ${id}/ ships`, () => {
    // Given the id DEFAULT_THEME names for ${mode}.

    // When looking for it among the shipped theme folders.
    const ships = themeIds.includes(id);

    // Then it is there — the theme a mode defaults to must be installed.
    assert.ok(ships, `themes/${id}/ ships (the ${mode} default)`);
  });

  test(`${id}/theme.css declares its palette's real name and mode=${mode}`, () => {
    // Given the theme DEFAULT_THEME names for ${mode}.
    const css = cssOf(id);

    // When its header is parsed.
    const meta = parseThemeHeader(css);

    // Then name is the palette's real name and the mode is ${mode} — "Sonokai" and "One Light", by name.
    assert.deepEqual(meta, { name: id === 'sonokai' ? 'Sonokai' : 'One Light', mode });
  });

  test(`${id}/palette.json is named for its palette`, () => {
    // Given the palette beside the default theme's css.
    const json = paletteOf(id);

    // When reading the palette's own name, lower-cased.
    const name = String(json?.name || '').toLowerCase();

    // Then it is the theme's id — the folder, the css scope and the palette agree on one name.
    assert.equal(name, id);
  });

  test(`${id}/theme.css is scoped to its own id`, () => {
    // Given the theme DEFAULT_THEME names for ${mode}.
    const css = cssOf(id);

    // When looking for its own scope selector.
    const scoped = css.includes(`[data-theme="${id}"]`);

    // Then it is there.
    assert.ok(scoped, `themes/${id}/theme.css: scoped to its own id`);
  });
}

test('no theme is called by its MODE', () => {
  // Given the shipped theme folders.
  const files = themeIds;

  // When looking for one named after a mode.
  const byMode = files.filter((f) => f === 'dark' || f === 'light');

  // Then there is none — a theme may be called anything, and the defaults are called by their palettes.
  assert.deepEqual(byMode, []);
});

// ---------- legacy ids from older boards ----------

const LEGACY_FILES = { 'themes/sonokai/theme.css': GOOD('Sonokai'), 'themes/one-light/theme.css': GOOD('One Light', 'light'), 'themes/catppuccin-mocha/theme.css': GOOD('Catppuccin Mocha') };

// The ids older boards may have saved, each with the registry state it is resolved under.
const LEGACY_RESOLVE_CASES = [
  [['get', 'dark'], 'sonokai', 'the legacy id "dark" resolves to the renamed dark default'],
  [['get', 'light'], 'one-light', 'the legacy id "light" resolves to the renamed light default'],
  [['resolve', 'dark', 'dark'], 'sonokai', 'resolve() treats the legacy id "dark" as the dark default under an explicit dark mode'],
  [['resolve', 'dark', 'light'], 'sonokai', 'resolve() under dark mode with the legacy id "light" saved answers the dark default, not the saved light theme'],
  [['resolve', 'light', 'light'], 'one-light', 'resolve() under light mode with the legacy id "light" saved answers One Light'],
];

for (const [[verb, ...args], id, what] of LEGACY_RESOLVE_CASES) {
  test(`${what}`, async () => {
    // Given a registry discovered from the shipped set (Sonokai, One Light, Catppuccin Mocha), under a dark OS.
    const records = await Themes.discover({ fetch: fakeFs(LEGACY_FILES) });
    const t = new Themes(records, { matchMedia: () => fakeMM(true) });

    // When the registry is asked ${verb}(${args.map((a) => JSON.stringify(a)).join(', ')}).
    const theme = t[verb](...args);

    // Then it answers "${id}" — an existing board.json keeps its look.
    assert.equal(theme?.id, id);
  });
}

// ---------- apply(): the embedded-page colour scheme ----------

// apply() touches `document`, so it installs a minimal fake — the same shape the other
// DOM-touching unit tests use — and restores the real global after.
function docRig() {
  const saved = globalThis.document;
  const root = { dataset: {}, style: {} };
  // baseURI is what loadStylesheet resolves a theme's href against. The <link> it creates is
  // already loaded: addEventListener('load', fn) calls fn at once — the event the real one would
  // raise once the stylesheet resolved — so apply()'s await settles with no pending timer, which
  // would otherwise keep the unit process alive after the test ends.
  const fakeLink = () => ({
    dataset: {},
    addEventListener(type, fn) { if (type === 'load') fn(); },
    removeEventListener() {},
  });
  globalThis.document = { documentElement: root, baseURI: 'http://localhost/', getElementById: () => null, createElement: fakeLink, head: { appendChild() {} } };
  return { root, restore: () => { globalThis.document = saved; } };
}

for (const [id, mode] of [['sonokai', 'dark'], ['one-light', 'light']]) {
  test(`apply("${id}") declares color-scheme=${mode} on the app root so embedded pages inherit the toggle`, async () => {
    // Given a theme whose own half is `mode`, and a document the app applies it to.
    const rig = docRig();
    const themes = new Themes([{ id, name: id, mode, css: `${id}/theme.css`, palette: null }], { matchMedia: () => ({ matches: mode === 'dark' }) });

    // When the theme is applied.
    await themes.apply(id, { force: true });

    // Then the root carries that half as its color-scheme — the value an iframe's
    // prefers-color-scheme resolves against — as well as the theme id.
    assert.equal(rig.root.style.colorScheme, mode);
    assert.equal(rig.root.dataset.theme, id);
    rig.restore();
  });
}

test('apply() follows the applied theme under a system toggle, not the raw OS setting', async () => {
  // Given the OS is light, and the user's saved (dark) theme is therefore not the theme resolve()
  // picks: setMode('system') puts the light theme on screen.
  const rig = docRig();
  const light = { id: 'one-light', name: 'One Light', mode: 'light', css: 'one-light/theme.css', palette: null };
  const dark = { id: 'sonokai', name: 'Sonokai', mode: 'dark', css: 'sonokai/theme.css', palette: null };
  const themes = new Themes([light, dark], { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });

  // When the system toggle is applied.
  await themes.setMode('system', 'sonokai');

  // Then the declared color-scheme is the light theme's, matching what is on screen rather than
  // the saved preference — an embedded page must not disagree with the board it sits on.
  assert.equal(rig.root.style.colorScheme, 'light');
  rig.restore();
});
