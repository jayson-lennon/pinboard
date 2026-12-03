// check_blocking_fs.mjs's own tests. The guard is only worth having if it catches a leak,
// so every shape it must flag and every shape it must excuse is pinned here as a fixture.
// Runs under the `unit` recipe beside the checker, like check_bdd.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSource, checkBlockingFs } from './check_blocking_fs.mjs';

// A planted leak must be named with its line, so the message is asserted on too.
test('check_blocking_fs: a std::fs call in handler code is flagged with its line', () => {
  // Given a handler that reads a file on the request thread.
  const src = 'async fn handler() {\n    let data = std::fs::read(path).ok()?;\n}\n';
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then the one offence is named at line 2 and says std::fs.
  assert.equal(errs.length, 1);
  assert.match(errs[0], /^x\.rs:2: `std::fs`/);
});

// The Path predicates are stats; each one is flagged.
const PREDICATES = [
  ['is_file', '    if !path.is_file() { return; }'],
  ['is_dir', '    if path.is_dir() { return; }'],
  ['exists', '    while candidate.exists() { i += 1; }'],
];
for (const [what, line] of PREDICATES) {
  test(`check_blocking_fs: .${what}() on a Path in handler code is flagged`, () => {
    // Given a handler that stats a path on the request thread.
    const src = `async fn handler() {\n${line}\n}\n`;
    // When the file is checked.
    const errs = checkSource(src, 'x.rs');
    // Then the predicate is the offence named.
    assert.equal(errs.length, 1);
    assert.match(errs[0], new RegExp(`\\.${what}\\(\\)`));
  });
}

// A `use std::fs;` then `fs::read` is the same call by another name.
test('check_blocking_fs: a bare fs:: call after `use std::fs` is flagged', () => {
  // Given a handler that calls the module by its short name.
  const src = 'use std::fs;\nasync fn handler() {\n    let d = fs::read(p)?;\n}\n';
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then the bare call is flagged.
  assert.equal(errs.length, 1);
  assert.match(errs[0], /`fs`/);
});

// --- what must be excused ---

test('check_blocking_fs: the body of a spawn_blocking closure is excused', () => {
  // Given a handler whose file work is inside a spawn_blocking closure with braces.
  const src = [
    'async fn handler() {',
    '    let d = tokio::task::spawn_blocking(move || {',
    '        std::fs::read(p).ok()',
    '    }).await.ok().flatten();',
    '}',
  ].join('\n');
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then nothing is flagged, and the closure closes so a later call would be.
  assert.deepEqual(errs, []);
});

test('check_blocking_fs: a braceless spawn_blocking closure is excused on its own line', () => {
  // Given a handler whose closure is an expression body, all on one line.
  const src = '    let r = tokio::task::spawn_blocking(move || std::fs::read(&full)).await;\n';
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then the line is not flagged.
  assert.deepEqual(errs, []);
});

test('check_blocking_fs: a call after the closure closes is flagged again', () => {
  // Given a handler with a clean closure and a leak after it.
  const src = [
    'tokio::task::spawn_blocking(move || {',
    '    std::fs::read(p)',
    '}).await;',
    'let meta = std::fs::metadata(q);',
  ].join('\n');
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then only the line after the closure is flagged.
  assert.equal(errs.length, 1);
  assert.match(errs[0], /^x\.rs:4: /);
});

test('check_blocking_fs: a fn whose name says it is the pool body is excused', () => {
  // Given a runtime-free body the tests call directly and a writer reaches through the pool.
  const src = [
    'fn write_media_blocking(project: &Project) -> Option<()> {',
    '    std::fs::create_dir_all(project.media()).ok()?;',
    '    while candidate.exists() {}',
    '    Some(())',
    '}',
  ].join('\n');
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then the whole fn body is excused.
  assert.deepEqual(errs, []);
});

test('check_blocking_fs: a module that declares itself a pool body is excused whole', () => {
  // Given a module whose head comment says every fn runs on the pool.
  const src = [
    '//! The hash index.',
    '//!',
    '//! pool-body: every fn here runs inside spawn_blocking.',
    'pub fn load() {',
    '    std::fs::read_to_string(p)',
    '}',
  ].join('\n');
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then nothing in it is flagged.
  assert.deepEqual(errs, []);
});

test('check_blocking_fs: a pool-body mention that is not the marker does not excuse the file', () => {
  // Given a module that merely mentions the words in prose.
  const src = [
    '//! This talks about a pool-body but does not declare one.',
    'pub fn load() {',
    '    std::fs::read_to_string(p)',
    '}',
  ].join('\n');
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then the call is still flagged: only the `pool-body:` marker at a line's start counts.
  assert.equal(errs.length, 1);
  assert.match(errs[0], /^x\.rs:3: /);
});

test('check_blocking_fs: .is_file() on a Metadata value is not a stat', () => {
  // Given a handler that already stat'd asynchronously and asks the result.
  const src = '    let Ok(meta) = tokio::fs::metadata(&full).await else { return; };\n    if !meta.is_file() { return; }\n';
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then the in-memory predicate is not flagged.
  assert.deepEqual(errs, []);
});

test('check_blocking_fs: everything after #[cfg(test)] is excused', () => {
  // Given a file whose test module blocks freely.
  const src = 'fn handler() {}\n#[cfg(test)]\nmod tests {\n    let d = std::fs::read(p);\n    assert!(path.exists());\n}\n';
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then none of it is flagged.
  assert.deepEqual(errs, []);
});

test('check_blocking_fs: a block comment is not scanned', () => {
  // Given a doc comment that mentions the call.
  const src = '/**\n * Does what std::fs::read did.\n */\nfn handler() {}\n';
  // When the file is checked.
  const errs = checkSource(src, 'x.rs');
  // Then the comment is not an offence.
  assert.deepEqual(errs, []);
});

// --- the real tree ---

test('check_blocking_fs: the real tree has no blocking file call in handler code', () => {
  // Given the repository as it is.
  // When the guard runs over every crate's src/.
  const errs = checkBlockingFs(new URL('..', import.meta.url).pathname.replace(/\/$/, ''));
  // Then it finds nothing.
  assert.deepEqual(errs, []);
});
