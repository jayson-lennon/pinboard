// Unit tests for the themes slice: the header parser, the theme-file invariants, discovery from
// the server's folder listing, and the Themes registry's mode resolution (pure parts only).
//
// The header parser (theme-header.js) lives in core: the build validates themes/ with the same
// parser the app reads them with, so it is read by two slices' worth of callers and is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEME_MODES, THEME_VARS, missingThemeVars, parseThemeHeader, themeIdFromFile, themeVars } from '../core/theme-header.js';
import { DEFAULT_THEME, MODES, Themes } from './themes.js';

// The repo root is two levels up from src/themes/: the shipped themes and the stylesheets that
// read them are the slice's fixtures, read fresh on every run (never cached in module state).
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const themesDir = join(root, 'themes');
const themeFiles = readdirSync(themesDir).filter((f) => f.endsWith('.css')).sort();
const cssOf = (file) => readFileSync(join(themesDir, file), 'utf8');

// ---------- parseThemeHeader: what a valid header reads as ----------

const HEADER_CASES = [
  ['/* theme name=Dark mode=dark tm=sonokai */\n[data-theme=dark]{--bg:#000}', { name: 'Dark', mode: 'dark', tm: 'sonokai' }, 'a bare header followed by its rule'],
  ['  /* theme name="My Theme" mode=\'light\' tm=one-light */', { name: 'My Theme', mode: 'light', tm: 'one-light' }, 'a quoted name and a quoted mode'],
  ['/*\n  theme name=Sepia mode=light tm=one-light\n*/', { name: 'Sepia', mode: 'light', tm: 'one-light' }, 'the attributes on their own line inside the comment'],
];

for (const [css, meta, what] of HEADER_CASES) {
  test(`parseThemeHeader reads name/mode/tm from ${what}`, () => {
    // Given a theme file whose leading comment is the whole header.
    const src = css;

    // When the header is parsed.
    const parsed = parseThemeHeader(src);

    // Then its three attributes come back as the theme's metadata.
    assert.deepEqual(parsed, meta);
  });
}

// ---------- parseThemeHeader: what it rejects (null, never a throw) ----------

const REJECT_CASES = [
  ['[data-theme=x]{--bg:#000}', 'no header at all'],
  ['/* a plain comment */\n/* theme name=X mode=dark tm=y */', 'a header that is not the first comment'],
  ['/* theme mode=dark tm=y */', 'a header with no name'],
  ['/* theme name=X tm=y */', 'a header with no mode'],
  ['/* theme name=X mode=dark */', 'a header with no tm'],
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
    assert.ok(meta, `${file}: has a leading "/* theme name=… mode=… tm=… */" header`);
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
}

// ---------- the stylesheets that read a theme's colours ----------

// Styles are split one stylesheet per slice plus core/base.css; every one of them reads theme
// colours, so every one of them is scanned. Found on each run, never listed by hand, so a
// stylesheet added by a new slice is covered the day it lands.
const styleFiles = readdirSync(join(root, 'src'), { recursive: true })
  .filter((f) => f.endsWith('.css'))
  .sort();
const allStyles = styleFiles.map((f) => readFileSync(join(root, 'src', f), 'utf8')).join('\n');
// The variables that are geometry or typography, not colours: global, never themed.
const GEOMETRY_VARS = new Set(['--edge', '--rail-w', '--toolbar-b', '--counter', '--ox', '--oy', '--font', '--rail-left', '--rail-right', '--rail-sign', '--stroke']);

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
  test(`the :root fallback for ${v} equals themes/sonokai.css value for value`, () => {
    // Given the :root block of core/base.css, and the default dark theme it must match.
    const base = readFileSync(join(root, 'src/core/base.css'), 'utf8');
    const rootBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(base)?.[1] || '';
    const dark = cssOf('sonokai.css');
    const val = (css, name) => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css)?.[1]?.trim().toLowerCase();

    // When the two values of ${v} are read.
    const fallback = val(rootBlock, v);
    const sonokai = val(dark, v);

    // Then they are equal — the block is the dark theme's values, kept in sync by this test.
    assert.equal(fallback, sonokai, `${v}: :root fallback matches sonokai.css`);
  });
}

// ---------- themes/ holds no manifest ----------

test('themes/ ships no index.json manifest', () => {
  // Given the theme files on disk.
  const files = themeFiles;

  // When looking for an index.json.
  const shipped = files.some((f) => f === 'index.json');

  // Then there is none — discovery is the server listing build/themes/.
  assert.equal(shipped, false, 'no index.json — discovery is the server listing build/themes/');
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
// A complete, well-formed theme file for `id`, declaring `mode`.
const GOOD = (id, mode = 'dark') => `/* theme name="${id}" mode=${mode} tm=sonokai */\n[data-theme=${id.toLowerCase()}]{${THEME_VARS.map((v) => `${v}:#123456`).join(';')}}`;
// Run fn() with console.warn captured instead of printed. Returns { value, warned } and restores
// the real console.warn even when fn throws.
const captureWarn = async (fn) => {
  const warned = [];
  const real = console.warn;
  console.warn = (m) => warned.push(String(m));
  try { return { value: await fn(), warned }; } finally { console.warn = real; }
};

test('discover() reads every file the server lists', async () => {
  // Given a server listing three theme files.
  const files = { 'dark.css': GOOD('Dark'), 'light.css': GOOD('Light', 'light'), 'sepia.css': GOOD('Sepia', 'light') };

  // When the themes are discovered.
  const records = await Themes.discover({ fetch: fakeFs(files) });

  // Then every listed file contributes a record, in the server's order.
  assert.deepEqual(records.map((r) => r.id), ['dark', 'light', 'sepia']);
});

test('discover() takes name/mode/tm of a record from the file header', async () => {
  // Given a server listing three theme files, the last declaring itself Sepia, light, sonokai.
  const files = { 'dark.css': GOOD('Dark'), 'light.css': GOOD('Light', 'light'), 'sepia.css': GOOD('Sepia', 'light') };

  // When the themes are discovered.
  const records = await Themes.discover({ fetch: fakeFs(files) });

  // Then that record carries the header's values under its own id and file name.
  assert.deepEqual(records[2], { id: 'sepia', file: 'sepia.css', name: 'Sepia', mode: 'light', tm: 'sonokai' });
});

test('discover() lists a theme dropped into the folder on the next call, with no rebuild', async () => {
  // Given a first listing without Solarized and a later one with it.
  const before = { 'dark.css': GOOD('Dark'), 'light.css': GOOD('Light', 'light') };
  const after = { ...before, 'solarized.css': GOOD('Solarized') };

  // When both are discovered.
  const [first, second] = await Promise.all([Themes.discover({ fetch: fakeFs(before) }), Themes.discover({ fetch: fakeFs(after) })]);

  // Then the earlier call lists the two originals, and the later call adds the new file — nothing else to update.
  assert.deepEqual(first.map((r) => r.id), ['dark', 'light']);
  assert.deepEqual(second.map((r) => r.id), ['dark', 'light', 'solarized'], 'the new file is discovered on the next call, no rebuild');
});

test('a theme dropped into the folder is a full registry member with its real name', async () => {
  // Given a discovery over a listing that includes the newly dropped Solarized.
  const files = { 'dark.css': GOOD('Dark'), 'light.css': GOOD('Light', 'light'), 'solarized.css': GOOD('Solarized') };

  // When a registry is built from it and asked for the new theme.
  const records = await Themes.discover({ fetch: fakeFs(files) });
  const theme = new Themes(records).get('solarized');

  // Then it is there under the name its header declares.
  assert.equal(theme?.name, 'Solarized');
});

// A file that cannot be used is skipped with a warning naming the file and the reason. One test
// per kind of bad file, each proving three things: the good themes survive, exactly one warning
// fires, and it says why.
const BAD_FILE_CASES = [
  [['broken.css', '[data-theme=broken]{--bg:#000}'], 'a missing or malformed header', /themes\/broken\.css: skipped .* header/],
  [['incomplete.css', '/* theme name=Incomplete mode=dark tm=sonokai */\n[data-theme=incomplete]{--bg:#000}'], 'an incomplete variable set', /themes\/incomplete\.css: skipped .* --bg-grid/],
];

for (const [[file, css], why, pattern] of BAD_FILE_CASES) {
  test(`discover() skips ${file} for ${why}, warns once naming it, and keeps the rest`, async () => {
    // Given a listing holding two good themes and the bad file ${file} (${why}).
    const files = { 'dark.css': GOOD('Dark'), [file]: css, 'light.css': GOOD('Light', 'light') };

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
  const files = { 'broken.css': '[data-theme=broken]{--bg:#000}' };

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
  const old = `/* theme name="Old" mode=dark tm=sonokai */\n[data-theme=old]{${THEME_VARS.filter((v) => !v.startsWith('--timer-')).map((v) => `${v}:#123456`).join(';')}}`;
  const files = { 'dark.css': GOOD('Dark'), 'old.css': old };

  // When the themes are discovered, with console.warn captured.
  const { value: records, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: fakeFs(files) }));

  // Then both load and nothing is warned — the :root fallback supplies the timer colours.
  assert.deepEqual(records.map((r) => r.id), ['dark', 'old']);
  assert.deepEqual(warnings, []);
});

// A server that lists `extra` besides dark.css, serves dark.css, and 404s everything else.
// Every request's url is pushed to `log` so a test can prove what was and was not fetched.
const listingServer = (extra, log) => async (url) => {
  log.push(url);
  if (url === 'themes') return { ok: true, json: async () => ({ files: ['dark.css', ...extra] }) };
  if (url === 'themes/dark.css') return { ok: true, text: async () => GOOD('Dark') };
  return { ok: false, status: 404, text: async () => { throw new Error('404'); } };
};

test('discover() ignores a non-css entry in the listing', async () => {
  // Given a server listing one theme and a readme.txt, and serving the theme.
  const log = [];

  // When the themes are discovered, with console.warn captured.
  const { value: records, warned: warnings } = await captureWarn(() => Themes.discover({ fetch: listingServer(['readme.txt'], log) }));

  // Then only the theme is listed, and nothing was warned about — a non-css entry is not a bad file.
  assert.deepEqual(records.map((r) => r.id), ['dark']);
  assert.equal(warnings.length, 0);
});

test('discover() never fetches a non-css entry the server lists', async () => {
  // Given a server listing one theme and a readme.txt.
  const log = [];

  // When the themes are discovered, with console.warn captured.
  await captureWarn(() => Themes.discover({ fetch: listingServer(['readme.txt'], log) }));

  // Then the only requests are the listing and the theme file — readme.txt was never asked for.
  assert.deepEqual(log, ['themes', 'themes/dark.css']);
});

test('discover() ignores a file the server lists but cannot serve', async () => {
  // Given a server that lists ghost.css but answers 404 for it.
  const log = [];

  // When the themes are discovered, with console.warn captured.
  const { value: records } = await captureWarn(() => Themes.discover({ fetch: listingServer(['ghost.css'], log) }));

  // Then the servable theme is listed, and the unservable one is skipped rather than taking the app down.
  assert.deepEqual(records.map((r) => r.id), ['dark']);
  assert.deepEqual(log, ['themes', 'themes/dark.css', 'themes/ghost.css'], 'the unservable file was tried, then skipped');
});

test('discover() warns, naming the file, when the server lists a file it cannot serve', async () => {
  // Given a server that lists ghost.css but answers 404 for it.
  const log = [];

  // When the themes are discovered, with console.warn captured.
  const { warned: warnings } = await captureWarn(() => Themes.discover({ fetch: listingServer(['ghost.css'], log) }));

  // Then exactly one warning is emitted, naming the file and the server's answer.
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /themes\/ghost\.css: skipped — 404/);
});

// discover() must degrade to "no themes" (the app falls back to the :root block) rather than
// fail, whatever the server does. One test per way the listing can go wrong.
const DEGRADE_CASES = [
  ['the server is unreachable', async () => { throw new Error('ECONNREFUSED'); }, false],
  ['the server answers with an empty listing', async () => ({ ok: true, json: async () => ({ files: [] }) }), false],
  ['the server answers non-OK', async () => ({ ok: false, json: async () => ({ files: ['x.css'] }) }), false],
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

test('discover() asks the server for the listing fresh (cache: no-store) so a dropped-in file is seen at once', async () => {
  // Given a fake server that records how each request was made.
  const f = fakeFs({ 'dark.css': GOOD('Dark') });

  // When the themes are discovered.
  await Themes.discover({ fetch: f });

  // Then the listing request is made with cache "no-store".
  // And the theme file is then fetched by its own name.
  assert.deepEqual(f.calls[0], ['themes', 'no-store']);
  assert.equal(f.calls[1][0], 'themes/dark.css');
});

// ---------- the Themes registry ----------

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
  const t = new Themes([RECORDS[1], RECORDS[2], { id: 'sonokai', name: 'Sonokai', mode: 'dark', file: 'sonokai.css', tm: 'sonokai' }], { matchMedia: () => fakeMM(false) });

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
  { id: 'catppuccin-mocha', name: 'Catppuccin Mocha', mode: 'dark', file: 'a.css', tm: 'x' },
  { id: 'sonokai', name: 'Sonokai', mode: 'dark', file: 'sonokai.css', tm: 'x' },
  { id: 'github-dark', name: 'GitHub Dark', mode: 'dark', file: 'g.css', tm: 'x' },
  { id: 'catppuccin-latte', name: 'Catppuccin Latte', mode: 'light', file: 'b.css', tm: 'x' },
  { id: 'one-light', name: 'One Light', mode: 'light', file: 'one-light.css', tm: 'x' },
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
  test(`the ${mode} default theme ${id}.css ships`, () => {
    // Given the id DEFAULT_THEME names for ${mode}.
    const file = `${id}.css`;

    // When looking for it among the shipped theme files.
    const ships = themeFiles.includes(file);

    // Then it is there — the theme a mode defaults to must be installed.
    assert.ok(ships, `${file} ships (the ${mode} default)`);
  });

  test(`${id}.css declares its palette's real name, mode=${mode}, and tm=${id}`, () => {
    // Given the file DEFAULT_THEME names for ${mode}.
    const css = cssOf(`${id}.css`);

    // When its header is parsed.
    const meta = parseThemeHeader(css);

    // Then name is the palette's real name, the mode is ${mode}, and tm is the palette itself.
    // And so "Dark" is Sonokai and "Light" is One Light, by name.
    assert.deepEqual(meta, { name: id === 'sonokai' ? 'Sonokai' : 'One Light', mode, tm: id });
  });

  test(`${id}.css has an id equal to its palette name`, () => {
    // Given the file DEFAULT_THEME names for ${mode}.
    const file = `${id}.css`;

    // When its id is derived.
    const theme = themeIdFromFile(file);

    // Then the id is the palette — id == tm.
    assert.equal(theme, id);
  });

  test(`${id}.css is scoped to its own id`, () => {
    // Given the file DEFAULT_THEME names for ${mode}.
    const css = cssOf(`${id}.css`);

    // When looking for its own scope selector.
    const scoped = css.includes(`[data-theme="${id}"]`);

    // Then it is there.
    assert.ok(scoped, `${id}.css: scoped to its own id`);
  });
}

test('no theme is called by its MODE', () => {
  // Given the shipped theme files.
  const files = themeFiles;

  // When looking for one named after a mode.
  const byMode = files.filter((f) => f === 'dark.css' || f === 'light.css');

  // Then there is none — a theme file may be called anything, and the defaults are called by their palettes.
  assert.deepEqual(byMode, []);
});

// ---------- legacy ids from older boards ----------

const LEGACY_FILES = { 'sonokai.css': GOOD('Sonokai'), 'one-light.css': GOOD('One Light', 'light'), 'catppuccin-mocha.css': GOOD('Catppuccin Mocha') };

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
