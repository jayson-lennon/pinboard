// Test-shape check: every unit and e2e test is ONE behaviour in Given/When/Then form and
// asserts something. No shared state, no order dependence, no screenshots.
//
// Usage: node scripts/check_bdd.mjs [--root <dir>]
// Part of `lint`. Static — never runs a test, never needs a browser or a build.
//
// What it enforces (contract §2.2 rules 18, 23, 24, 25, 29):
//   - every test() body has exactly one // Given, one // When, one // Then, in that order
//   - // And lines appear only after // Then
//   - every test() contains at least one assert./expect(
//   - no beforeAll / afterAll / before / after hooks (beforeEach is allowed, fixture-only)
//   - no `let` at module scope in a test file (only const)
//   - playwright.config.mjs has trace/video/screenshot off
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  if (!exists(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'build' || name === '.visual') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
function exists(p) { try { statSync(p); return true; } catch { return false; } }

// Split a source file into top-level test() calls. Returns [{ name, body, line }].
// A test() call starts at a line whose first non-space token is `test(` (or `it(`), and
// ends at the matching close of the outer paren. Parens are counted only in CODE: strings,
// template literals (including their ${…} holes, which return to code), regex literals and
// both comment kinds are skipped, so a `(` inside any of them cannot unbalance the body.
function findTests(src) {
  const tests = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)(test|it)\(/);
    if (!m) continue;
    const end = endOfCall(src, lines, i, m[1].length + m[2].length);
    const body = lines.slice(i, end.line + 1);
    const text = body.join('\n');
    const nameM = text.match(/^\s*(?:test|it)\(\s*(['"`])([\s\S]*?)\1/);
    tests.push({ name: nameM ? nameM[2] : '(unnamed)', body: text, line: i + 1 });
    i = end.line;
  }
  return tests;
}

// From the "(" at (lineStart, colStart) — already known to be the call's open paren — walk
// the source and return { line } of the line holding the matching ")". If the call never
// closes, returns the last line (the caller then reports a malformed test).
function endOfCall(src, lines, lineStart, colStart) {
  let depth = 0;
  let state = 'code';        // code | line | block | regex
  const quote = [];          // stack of open string/template quotes, innermost last
  let prev = '';             // last significant character seen in code (for regex / divide)
  for (let li = lineStart; li < lines.length; li++) {
    const line = lines[li];
    for (let ci = li === lineStart ? colStart : 0; ci < line.length; ci++) {
      const ch = line[ci], nx = line[ci + 1];
      if (state === 'line') break;                                 // rest of line is comment
      if (state === 'block') { if (ch === '*' && nx === '/') { state = 'code'; ci++; } continue; }
      if (state === 'regex') {
        if (ch === '\\') { ci++; continue; }                       // escaped char
        if (ch === '[') { while (ci < line.length && line[ci] !== ']') ci += line[ci] === '\\' ? 2 : 1; continue; } // char class
        if (ch === '/') state = 'code';
        continue;
      }
      // --- inside a string / template literal ---
      if (quote.length) {
        const q = quote[quote.length - 1];
        if (ch === '\\') { ci++; continue; }
        if (q === '`' && ch === '$' && nx === '{') { quote.push('{'); ci++; prev = '{'; continue; } // ${ → code
        if (ch === q) { quote.pop(); prev = q; continue; }
        if (q === '{' && ch === '}') { quote.pop(); continue; }     // } closes a ${ hole
        if (q === '{') {                                           // inside a hole: count code parens
          if (ch === "'") { quote.push("'"); continue; }
          if (ch === '"') { quote.push('"'); continue; }
          if (ch === '`') { quote.push('`'); continue; }
          if (ch === '/' && nx === '/') { break; }
          if (ch === '/' && nx === '*') { state = 'block'; ci++; continue; }
          if (ch === '/' && regexAllowed(prev)) { state = 'regex'; prev = '/'; continue; }
          if (!/\s/.test(ch)) prev = ch;
        }
        continue;
      }
      // --- code ---
      if (ch === '/' && nx === '/') { state = 'line'; break; }
      if (ch === '/' && nx === '*') { state = 'block'; ci++; continue; }
      if (ch === "'" || ch === '"' || ch === '`') { quote.push(ch); continue; }
      if (ch === '/' && regexAllowed(prev)) { state = 'regex'; prev = '/'; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) return { line: li }; }
      if (!/\s/.test(ch)) prev = ch;
    }
    if (state === 'line') state = 'code';   // a line comment ends with its line
  }
  return { line: lines.length - 1 };
}

// A "/" begins a regex literal when the previous significant code character cannot end an
// expression. After an identifier, number, ")" or "]" it is division.
function regexAllowed(prev) {
  return prev === '' || '([{,;=:!&|?+-*%<>~^'.includes(prev);
}

function markerLines(body) {
  const out = [];
  for (const line of body.split('\n')) {
    const m = line.match(/^\s*\/\/\s*(Given|When|Then|And)\b/);
    if (m) out.push(m[1]);
  }
  return out;
}

export function checkTestSource(file, src) {
  const errs = [];
  const tests = findTests(src);
  if (!tests.length) errs.push(`${file}: no test() found (is this a test file?)`);
  for (const t of tests) {
    const where = `${file}:${t.line} "${t.name}"`;
    const marks = markerLines(t.body);
    const count = (k) => marks.filter((x) => x === k).length;
    if (count('Given') !== 1) errs.push(`${where}: expected exactly one // Given, found ${count('Given')}`);
    if (count('When') !== 1) errs.push(`${where}: expected exactly one // When, found ${count('When')}`);
    if (count('Then') !== 1) errs.push(`${where}: expected exactly one // Then, found ${count('Then')}`);
    // order: Given < When < Then; And only after Then
    const gi = marks.indexOf('Given'), wi = marks.indexOf('When'), ti = marks.indexOf('Then');
    if (gi >= 0 && wi >= 0 && ti >= 0 && !(gi < wi && wi < ti)) errs.push(`${where}: markers out of order (need Given, When, Then)`);
    const firstAnd = marks.indexOf('And');
    if (firstAnd >= 0 && (ti < 0 || firstAnd < ti)) errs.push(`${where}: // And appears before // Then`);
    if (!/\b(assert|expect)\s*[.(]/.test(t.body)) errs.push(`${where}: asserts nothing (no assert./expect()`);
  }
  return errs;
}

export function checkHooksAndScope(file, src) {
  const errs = [];
  for (const hook of ['beforeAll', 'afterAll', 'before', 'after']) {
    const re = new RegExp(`^\\s*${hook}\\s*\\(`, 'm');
    if (re.test(src)) errs.push(`${file}: uses the shared-state hook ${hook}() — a test must arrange its own precondition`);
  }
  // module-scope `let`: a `let` at column 0 (not inside any function/test).
  for (const [i, line] of src.split('\n').entries()) {
    if (/^let\s/.test(line)) errs.push(`${file}:${i + 1}: module-scope \`let\` — only const is allowed at module scope (shared mutable state)`);
  }
  if (/^\s*(var)\s/.test(src)) errs.push(`${file}: uses \`var\``);
  // A Firefox-only skip must say WHAT is broken there. A skip with no reason hides a known
  // engine gap behind a green tier, and the next agent reads it as coverage.
  for (const [i, line] of src.split('\n').entries()) {
    const m = /^\s*await firefoxBroken\(testInfo,\s*(.*)\);\s*$/.exec(line);
    if (m && !/^['"`]\S.+['"`]$/.test(m[1].trim())) errs.push(`${file}:${i + 1}: firefoxBroken() needs a reason saying what is broken on Firefox`);
  }
  return errs;
}

function checkPlaywrightConfig(file) {
  if (!exists(file)) return [`${file}: missing`];
  const src = readFileSync(file, 'utf8');
  const errs = [];
  for (const key of ['trace', 'video', 'screenshot']) {
    // `trace: 'off'` or `trace: 'on'` etc. Anything not explicitly 'off' is a failure.
    const m = src.match(new RegExp(`${key}\\s*:\\s*['"]([^'"]+)['"]`));
    if (!m || m[1] !== 'off') errs.push(`${file}: ${key} must be 'off' (found ${m ? `'${m[1]}'` : 'nothing'}) — no screenshots, traces, or videos`);
  }
  return errs;
}

if (process.argv[1] && join(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The unit tier is every *.test.mjs under src/ (a slice's own tests) and scripts/ (a
  // script's own tests) — the same two roots the `unit` recipe runs.
  //
  // The checker's own test file is the one exclusion: its bodies embed Given/When/Then as
  // STRING FIXTURES for the parser, and the shape check counts those embedded markers. It
  // tests the checker, so it cannot be held to the shape the checker enforces.
  const unit = ['src', 'scripts'].flatMap((d) => walk(join(root, d)))
    .filter((f) => f.endsWith('.test.mjs') && f !== join(root, 'scripts', 'check_bdd.test.mjs'));
  const e2e = walk(join(root, 'e2e')).filter((f) => f.endsWith('.spec.mjs'));
  const files = [...unit, ...e2e];
  if (!files.length) { console.error('check_bdd: no test files found'); process.exit(1); }
  const errs = [];
  for (const f of files) errs.push(...checkTestSource(relative(root, f), readFileSync(f, 'utf8')), ...checkHooksAndScope(relative(root, f), readFileSync(f, 'utf8')));
  if (exists(join(root, 'e2e/playwright.config.mjs'))) errs.push(...checkPlaywrightConfig('e2e/playwright.config.mjs'));
  if (errs.length) { console.error('check_bdd: ' + errs.length + ' problem(s):'); for (const e of errs) console.error('  ' + e); process.exit(1); }
  console.log(`check_bdd: ${files.length} test files, every test is one Given/When/Then behaviour that asserts`);
}
