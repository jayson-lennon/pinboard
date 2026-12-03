// check_bdd.mjs's own tests. It is the gate for every other test file, so its parser is
// held to the same standard: parentheses inside strings, template literals, regex literals
// and comments must not unbalance a test() body. Runs under the `unit` recipe with every
// other *.test.mjs under scripts/, beside the checker itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkTestSource, checkHooksAndScope } from './check_bdd.mjs';

// Two well-formed one-behaviour tests; `filler` is injected into the FIRST body only.
const wrap = (filler) => `import { test } from 'node:test';
test('a behaviour', () => {
  // Given a thing
${filler}
  // When it acts
  act();
  // Then it asserts
  assert.ok(true);
});
test('the next behaviour', () => {
  // Given a thing
  // When it acts
  // Then it asserts
  assert.ok(true);
});
`;

const CASES = [
  ['a regex literal with an unbalanced paren', "  const re = /var\\((--[a-z0-9-]+)/g;"],
  ['a string with an unbalanced paren', "  const s = 'a ( open';"],
  ['a double-quoted string with a closing paren only', '  const s = "close ) here";'],
  ['a template literal with parens and a nested brace', '  const s = `close ) now ${x ? "(y)" : ""}`;'],
  ['a line comment with an unmatched paren', '  // this comment has an ( open paren'],
  ['a block comment with an unmatched paren', '  /* an ( open paren */'],
];

for (const [what, filler] of CASES) {
  test(`check_bdd: ${what} inside a test does not swallow the next test`, () => {
    // Given a file whose first test holds that construct
    const src = wrap(filler);
    // When the file is checked
    const problems = checkTestSource('x.test.mjs', src);
    // Then nothing is wrong: both tests are seen, each with one Given/When/Then
    assert.deepEqual(problems, []);
  });
}

test('check_bdd: a test name containing a paren does not end the test early', () => {
  // Given a test whose name holds ")"
  const src = `import { test } from 'node:test';
test('f(x) is mapped', () => {
  // Given a thing
  // When it acts
  // Then it asserts
  assert.ok(true);
});
`;
  // When the file is checked
  const problems = checkTestSource('x.test.mjs', src);
  // Then the test is seen whole and is well-formed
  assert.deepEqual(problems, []);
});

test('check_bdd: a genuinely unbalanced body is still reported, not silently accepted', () => {
  // Given a file whose test() never closes, so its markers are incomplete
  const src = `import { test } from 'node:test';
test('broken', () => {
  // Given a thing
  // When it acts
`;
  // When the file is checked
  const problems = checkTestSource('x.test.mjs', src);
  // Then it reports the missing Then
  assert.ok(problems.some((p) => /Then/.test(p)), problems.join('\n'));
});

test('check_bdd: a second test that lacks Then is reported against the second test', () => {
  // Given a file whose FIRST test holds a regex with parens and whose SECOND lacks Then
  const src = `import { test } from 'node:test';
test('a behaviour', () => {
  // Given a thing
  const re = /var\\((--[a-z0-9-]+)/g;
  // When it acts
  // Then it asserts
  assert.ok(true);
});
test('the next behaviour', () => {
  // Given a thing
  // When it acts
  assert.ok(true);
});
`;
  // When the file is checked
  const problems = checkTestSource('x.test.mjs', src);
  // Then exactly the second test is the one flagged, so attribution is per test
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Then/);
});

test('a Firefox-only skip with a reason passes the guard', () => {
  // Given a test that skips itself on Firefox and says why
  const src = wrap('await firefoxBroken(testInfo, "a dblclick on a grip does not reach it");');
  // When the guard runs
  const errs = checkHooksAndScope('x.spec.mjs', src);
  // Then it has nothing to say
  assert.deepEqual(errs.filter((e) => e.includes('firefoxBroken')), []);
});

test('a Firefox-only skip with no reason is rejected', () => {
  // Given a test that skips itself on Firefox without saying what is broken there
  const src = wrap('await firefoxBroken(testInfo, "");');
  // When the guard runs
  const errs = checkHooksAndScope('x.spec.mjs', src);
  // Then the guard names the line
  assert.ok(errs.some((e) => e.includes('firefoxBroken() needs a reason')), errs.join('\n'));
});
