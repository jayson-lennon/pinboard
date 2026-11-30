// Unit tests for the shared language vocabulary: extension → grammar id, the file-name rules
// for text-like files, and the derived text-extension table. Pure: no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { langForPath, isTextFile, textExtensions } from './lang.js';

// ---------- langForPath: extension → grammar id ----------
//
// One test per extension. The list is spelled out here rather than read back from the module so
// that a row added to (or dropped from) the table in lang.js without a decision shows up as a
// failing or missing case, instead of the test agreeing with whatever the table now says.

const EXT_CASES = [
  ['js', 'javascript'], ['mjs', 'javascript'], ['cjs', 'javascript'],
  ['ts', 'typescript'], ['tsx', 'tsx'], ['jsx', 'jsx'],
  ['css', 'css'],
  ['py', 'python'],
  ['sh', 'bash'], ['bash', 'bash'], ['zsh', 'bash'],
  ['rs', 'rust'], ['go', 'go'],
  ['c', 'c'], ['h', 'c'],
  ['cc', 'cpp'], ['cpp', 'cpp'], ['hxx', 'cpp'], ['hpp', 'cpp'],
  ['java', 'java'], ['kt', 'kotlin'], ['kts', 'kotlin'], ['rb', 'ruby'],
  ['json', 'json'], ['jsonc', 'json'],
  ['yml', 'yaml'], ['yaml', 'yaml'],
  ['toml', 'toml'],
  ['ini', 'ini'], ['cfg', 'ini'], ['conf', 'ini'],
  ['sql', 'sql'],
  ['md', 'markdown'],
];

for (const [ext, grammar] of EXT_CASES) {
  test(`langForPath maps a .${ext} path to the ${grammar} grammar`, () => {
    // Given a path ending in .${ext}.
    const src = `a.${ext}`;

    // When asking for its grammar.
    const lang = langForPath(src);

    // Then it is the ${grammar} grammar id.
    assert.equal(lang, grammar);
  });
}

// ---------- langForPath: recognised by NAME (no extension) ----------

const NAME_CASES = [
  ['media/Dockerfile', 'docker', 'a Dockerfile inside a folder'],
  ['Dockerfile', 'docker', 'a bare Dockerfile'],
  ['a.dockerfile', 'docker', 'a lower-case .dockerfile extension'],
  ['Makefile', 'make', 'a Makefile'],
  ['makefile', 'make', 'a lower-case makefile'],
  ['GNUmakefile', 'make', 'a GNUmakefile'],
];

for (const [src, grammar, what] of NAME_CASES) {
  test(`langForPath maps ${what} to the ${grammar} grammar`, () => {
    // Given the path ${src}.
    const path = src;

    // When asking for its grammar.
    const lang = langForPath(path);

    // Then it is the ${grammar} grammar id.
    assert.equal(lang, grammar);
  });
}

// ---------- langForPath: no grammar (plain text) ----------

test('langForPath returns null for a dotted name like Dockerfile.prod because names are matched whole, never on a dot split', () => {
  // Given a file whose whole name only resembles the known name "Dockerfile" once split on dots.
  const src = 'Dockerfile.prod';

  // When asking for its grammar.
  const lang = langForPath(src);

  // Then there is none — dotted names are not special-cased.
  assert.equal(lang, null);
});

test('langForPath returns null for a .txt path because plain text has no grammar', () => {
  // Given a path ending in .txt, which is a plain-text extension, not a language.
  const src = 'a.txt';

  // When asking for its grammar.
  const lang = langForPath(src);

  // Then there is none — plain text renders as-is.
  assert.equal(lang, null);
});

test('langForPath returns null for an extension that is not in the table', () => {
  // Given a path whose extension no row of the table lists.
  const src = 'a.unknown';

  // When asking for its grammar.
  const lang = langForPath(src);

  // Then there is none.
  assert.equal(lang, null);
});

test('langForPath returns null for an empty path rather than guessing from an empty name', () => {
  // Given an empty string, which has neither a name nor an extension.
  const src = '';

  // When asking for its grammar.
  const lang = langForPath(src);

  // Then there is none.
  assert.equal(lang, null);
});

test('langForPath returns null for a missing path instead of throwing', () => {
  // Given no path at all.
  const src = null;

  // When asking for its grammar.
  const lang = langForPath(src);

  // Then it answers null rather than throwing on a null read.
  assert.equal(lang, null);
});

// ---------- isTextFile: what makes a TEXT item ----------

test('isTextFile accepts a .txt name because it is a plain-text extension', () => {
  // Given a file named a.txt.
  const name = 'a.txt';

  // When asking whether it makes a text item.
  const text = isTextFile(name);

  // Then it does.
  assert.equal(text, true);
});

test('isTextFile accepts a bare Dockerfile because it is known by name', () => {
  // Given a file named Dockerfile, with no extension.
  const name = 'Dockerfile';

  // When asking whether it makes a text item.
  const text = isTextFile(name);

  // Then it does — a dropped Dockerfile is a text item, not ignored.
  assert.equal(text, true);
});

test('isTextFile accepts a .py name because it has a grammar', () => {
  // Given a file named a.py.
  const name = 'a.py';

  // When asking whether it makes a text item.
  const text = isTextFile(name);

  // Then it does.
  assert.equal(text, true);
});

test('isTextFile accepts a .md name because it has a grammar, even though the registry routes .md to markdown first', () => {
  // Given a file named a.md, whose extension both the markdown and text tables list.
  const name = 'a.md';

  // When asking whether it makes a text item.
  const text = isTextFile(name);

  // Then it does — by grammar it is text; which type wins is the registry's decision, not this one's.
  assert.equal(text, true);
});

test('isTextFile rejects a .zip name because it is neither plain text nor a language', () => {
  // Given a file named a.zip.
  const name = 'a.zip';

  // When asking whether it makes a text item.
  const text = isTextFile(name);

  // Then it does not.
  assert.equal(text, false);
});

// ---------- textExtensions: the derived table ----------
//
// A set-membership check is the one place a test loops over inputs: the behaviour under test
// is "the set is complete", and completeness is only expressible member by member.

// The plain extensions, spelled in the order lang.js lists them.
const PLAIN = ['txt', 'text', 'log'];

// Every key of the grammar table in lang.js, which textExtensions() must carry. Spelled here
// by hand for the same reason as EXT_CASES above.
const GRAMMAR_KEYS = [
  'js', 'mjs', 'cjs',
  'ts', 'tsx', 'jsx',
  'css',
  'py',
  'sh', 'bash', 'zsh',
  'rs', 'go',
  'c', 'h',
  'cc', 'cpp', 'cxx', 'hpp', 'hxx',
  'java', 'kt', 'kts', 'rb',
  'json', 'jsonc',
  'yml', 'yaml',
  'toml',
  'ini', 'cfg', 'conf',
  'sql',
  'md', 'markdown',
  'dockerfile', 'makefile',
];

test('textExtensions contains every plain-text extension', () => {
  // Given the derived table and the plain-text extensions it must carry.
  const exts = textExtensions();
  const plain = PLAIN;

  // When checking each plain extension for membership.
  // Then every one is in the table — .txt, .text and .log are text items with no grammar.
  for (const p of plain) assert.ok(exts.includes(p), `.${p} is missing from textExtensions()`);
});

test('textExtensions contains every key of the grammar table', () => {
  // Given the derived table and the full key list of the grammar table.
  const exts = textExtensions();
  const keys = GRAMMAR_KEYS;

  // When checking each grammar-table key for membership.
  // Then every one is in the table, so a dropped file with a grammar is never ignored.
  for (const k of keys) assert.ok(exts.includes(k), `.${k} is missing from textExtensions()`);
});

test('textExtensions lists no extension twice', () => {
  // Given the derived table, whose plain and grammar extensions could overlap.
  const exts = textExtensions();

  // When comparing its length with the number of distinct entries.
  const distinct = new Set(exts).size;

  // Then they are equal — an extension the registry would otherwise match twice is listed once.
  assert.equal(exts.length, distinct);
});

test('textExtensions includes both the .md and the .markdown extension', () => {
  // Given the derived table.
  const exts = textExtensions();

  // When checking for the two markdown extensions.
  // Then both are present — .md is a text file by grammar (the registry still routes it to markdown).
  assert.ok(exts.includes('md'), '.md is missing from textExtensions()');
  assert.ok(exts.includes('markdown'), '.markdown is missing from textExtensions()');
});
