// No std::fs in a handler: the static guard for the server's one threading rule.
//
// The server runs a worker per core, so a blocking call is no longer fatal — but "harmless"
// is invisible to a reviewer, and a rule with exceptions is a rule that rots. Every file
// operation on the request path goes through `tokio::fs` (which hops to the blocking pool
// per call) or sits inside a `spawn_blocking` closure (which is the pool). This script
// fails on the calls that do neither.
//
// What it flags: every `.rs` under each crate's `src/`:
//   - `std::fs::…` and a bare `fs::…` call (`use std::fs;` then `fs::read`)
//   - the `Path` predicates `.is_file()`, `.is_dir()`, `.exists()` — each is a `stat`
//
// It does NOT flag `use std::io::Write`: the import is file-scope and is not a call, and
// every `write_all` it enables is caught by the closure rule below. Nor `.is_file()` on a
// `tokio::fs::metadata(...)` result — that is a method on `Metadata`, not a `stat`.
//
// What it exempts, and why each is not a handler:
//   - everything after `#[cfg(test)]` — test arrangement may block
//   - the body of a `spawn_blocking(move |…| { … })` closure — that IS the pool
//   - ALLOWED below: startup, the CLI's argument check, and code that already runs inside
//     a spawned job task. Each entry names the line so a moved file re-triggers the check.
//
// This is a line scanner with brace-depth tracking, not a Rust parser. It does not
// understand macros or nested closures beyond the depth count; check_blocking_fs.test.mjs
// pins every case it must get right. When it is wrong, fix the detection — never widen
// ALLOWED to silence it.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Sites that block on purpose and are not on the request path. Matched against the
// trimmed line, so a moved line re-triggers the check rather than slipping through.
const ALLOWED = [
  // `Project::open` canonicalises the root once, before the server exists.
  'root: std::fs::canonicalize(dir)?,',
  // The CLI's `--dir` check, before anything is served.
  'if !dir.is_dir() {',
  // Runs inside the capture job task, which `start_job` already spawned.
  'if !std::path::Path::new(&executable).is_file() {',
  // Same job task: the capture options are read at job start, off the request path.
  'let Ok(text) = std::fs::read_to_string(&path) else {',
];

// The blocking calls, as regexes over one trimmed line.
const BLOCKING = [
  [/std::fs::/, 'std::fs'],
  [/(?<![\w:.])fs::(read|write|create|metadata|canonicalize|read_dir|read_to_string|rename|remove|copy|symlink)\b/, 'fs'],
  [/\.is_file\(\)/, '.is_file()'],
  [/\.is_dir\(\)/, '.is_dir()'],
  [/\.exists\(\)/, '.exists()'],
];

// The token that opens a blocking-pool closure, and how far ahead to look for its `{`.
// `.is_file()` / `.is_dir()` on a `Metadata` value answers from memory — the stat already
// happened, async. These are the bindings the server reads one through.
const METADATA_BINDINGS = ['meta', 'metadata'];

const POOL_OPEN = /spawn_blocking\s*\(/;
const POOL_OPEN_WINDOW = 3;

// A module may declare that EVERY fn in it is a pool body, with one line in its head
// comment. The declaration lives in the file a reviewer reads and travels with it, where
// an ALLOWED entry would not. Checked as a whole-line match after trimming `//!`/`//`.
const POOL_MODULE = 'pool-body:';

// A `fn` whose body runs on the pool by contract, reached only through a spawn_blocking
// closure: the `*_blocking` bodies the writers keep runtime-free for the tests, and the
// themes listing the handler hops once. The fn's own braces bound the exempt region.
const POOL_FN = /^fn\s+(\w*_blocking|list_dir|listing)\b/;

/**
 * Check one Rust source. Returns one message per offence, `line: what`.
 * @param {string} src the file's text
 * @param {string} [name] the file's path, for the message
 * @returns {string[]}
 */
export function checkSource(src, name = '<src>') {
  const lines = src.split('\n');
  const errs = [];
  let depth = 0;              // brace depth
  let poolDepth = null;       // the depth at which the current spawn_blocking body opened
  let poolOpensAt = null;     // the line index by which the `{` after `spawn_blocking(` must appear
  let poolFnOpensAt = null;   // same, for a `fn` that is itself a pool body
  let inTest = false;         // past `#[cfg(test)]`
  let inBlockComment = false;
  // Strip a `//!`, `//` or ` *` leader, longest first, so `//!` is not half-consumed.
  const strip = (l) => l.trim().replace(/^(\/\/!|\/\/|\*)\s*/, '');
  let poolModule = src.split('\n').some((l) => strip(l).startsWith(POOL_MODULE));
  if (poolModule) return errs;

  lines.forEach((raw, i) => {
    const line = raw.trim();
    const n = i + 1;

    if (inTest) return;
    if (line.startsWith('/*')) inBlockComment = true;
    if (inBlockComment) { if (line.includes('*/')) inBlockComment = false; return; }
    if (line.startsWith('//')) return;
    if (/^#\[cfg\(test\)\]/.test(line)) { inTest = true; return; }
    if (line === '' ) return;

    if (poolOpensAt === null && POOL_OPEN.test(line)) poolOpensAt = i + POOL_OPEN_WINDOW;
    if (poolFnOpensAt === null && POOL_FN.test(line)) poolFnOpensAt = i + POOL_OPEN_WINDOW;

    const opens = (line.match(/\{/g) || []).length;
    const closes = (line.match(/\}/g) || []).length;

    // A `{` while a pool open is pending: the closure (or fn) body starts at the depth after it.
    if (poolDepth === null && opens > 0 && (poolOpensAt !== null || poolFnOpensAt !== null)) {
      poolDepth = depth + opens - closes;
      poolOpensAt = null;
      poolFnOpensAt = null;
    } else if (poolOpensAt !== null && i > poolOpensAt) {
      poolOpensAt = null; // no body found in the window; not a closure we understand
    } else if (poolFnOpensAt !== null && i > poolFnOpensAt) {
      poolFnOpensAt = null;
    }

    // A braceless `spawn_blocking(move || expr)` — an expression body, no `{` — is on the
    // pool for that one line.
    const poolOnThisLine = POOL_OPEN.test(line) && /\|\|/.test(line) && !line.includes('{');
    const inPool = poolOnThisLine || (poolDepth !== null && depth >= poolDepth);
    const onMetadata = METADATA_BINDINGS.some((name) => line.includes(`${name}.is_file()`) || line.includes(`${name}.is_dir()`));
    if (!inPool && !onMetadata && !ALLOWED.includes(line)) {
      for (const [re, what] of BLOCKING) {
        if (re.test(line)) { errs.push(`${name}:${n}: \`${what}\` outside spawn_blocking — use tokio::fs, or move it into a spawn_blocking closure`); break; }
      }
    }

    depth += opens - closes;
    if (poolDepth !== null && depth < poolDepth) poolDepth = null; // the closure closed
  });

  return errs;
}

/**
 * Every Rust source under each crate's `src/`, recursively.
 * @param {string} root the repo root
 * @returns {string[]}
 */
function rustSources(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith('.rs')) out.push(full);
    }
  };
  const crates = join(root, 'crates');
  for (const crate of readdirSync(crates)) {
    const src = join(crates, crate, 'src');
    try { statSync(src); walk(src); } catch { /* a crate with no src/ */ }
  }
  return out;
}

/**
 * Run the guard over the real tree.
 * @param {string} root the repo root
 * @returns {string[]}
 */
export function checkBlockingFs(root) {
  return rustSources(root).flatMap((file) => checkSource(readFileSync(file, 'utf8'), relative(root, file)));
}

if (process.argv[1] && join(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
  const errs = checkBlockingFs(root);
  if (errs.length) {
    console.error(`check_blocking_fs: ${errs.length} blocking file call(s) in handler code:`);
    for (const e of errs) console.error('  ' + e);
    console.error('  use tokio::fs for the stat family, or a spawn_blocking closure for whole-file work');
    process.exit(1);
  }
  console.log('check_blocking_fs: no handler blocks on the filesystem');
}
