// Unit tests for the markdown item: its contract (type, extensions, MIME rule, geometry,
// purity), the grammar a fence's info string names, and markdown-it's HTML. Nothing here
// touches the DOM; `mount` builds a sandboxed iframe and is covered by the e2e tier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type, extensions, mime, normalize, serialize, initialSize, fenceLang, renderMarkdown, keys } from './index.js';
import { DEFAULT_PALETTE, readyHighlighter } from '../docframe.js';
import { existsSync } from 'node:fs';

// Palettes are fetched by url under build/; here a fetch that serves the shipped theme folders
// from disk stands in for the server, so every render runs against the real palette files.
const paletteFile = (id) => fileURLToPath(new URL(`../../../themes/${id}/palette.json`, import.meta.url));
const fileFetch = async (u) => {
  const m = /^themes\/([a-z0-9-]+)\/palette\.json$/.exec(u);
  if (!m || !existsSync(paletteFile(m[1]))) return { ok: false, status: 404 };
  return { ok: true, json: async () => JSON.parse(readFileSync(paletteFile(m[1]), 'utf8')) };
};
const IO = () => ({ fetch: fileFetch });
const url = (id) => `themes/${id}/palette.json`;

const FIXTURES = fileURLToPath(new URL('../../../test/fixtures/', import.meta.url));
const fixture = (name) => readFileSync(join(FIXTURES, name), 'utf8');

// ---------- the contract ----------

test('the markdown type is named "markdown"', () => {
  // Given the markdown contract.
  // When reading its name.
  const name = type;

  // Then it is "markdown".
  assert.equal(name, 'markdown');
});

test('the markdown type owns the .md and .markdown extensions', () => {
  // Given the markdown contract.
  // When reading its extensions.
  const ext = extensions;

  // Then they are exactly md and markdown, in that order.
  assert.deepEqual(ext, ['md', 'markdown']);
});

const MIME_FILES = [
  ['a .md file reported as text/markdown', { name: 'x.md', type: 'text/markdown' }],
  ['a .md file reported as text/plain', { name: 'x.md', type: 'text/plain' }],
  ['a file reported as text/html', { name: 'page', type: 'text/html' }],
  ['a file with no name and no type', {}],
  ['no file at all', undefined],
];

for (const [what, file] of MIME_FILES) {
  test(`mime does not claim ${what}: markdown is matched by extension only`, () => {
    // Given ${what}.
    // When asking the markdown contract's mime rule.
    const claimed = mime(file);

    // Then nothing is claimed, whatever the browser reports.
    assert.equal(claimed, false);
  });
}

test('initialSize gives a new markdown item a 640 by 800 frame', () => {
  // Given a markdown item that has just been created.
  // When asking for its initial size.
  const size = initialSize();

  // Then it is a tall portrait frame.
  assert.deepEqual(size, { w: 640, h: 800 });
});

test('normalize adds no fields of its own to a markdown item', () => {
  // Given a markdown item.
  const raw = { type: 'markdown', src: 'pins/notes.md' };

  // When normalising its own fields.
  const out = normalize(raw);

  // Then the result is empty — a markdown item carries nothing beyond the shared geometry.
  assert.deepEqual(out, {});
});

test('serialize writes no fields of its own for a markdown item', () => {
  // Given a markdown item.
  const item = { type: 'markdown', src: 'pins/notes.md' };

  // When serialising its own fields.
  const out = serialize(item);

  // Then the result is empty, so nothing type-specific reaches board.json.
  assert.deepEqual(out, {});
});

test('the markdown type binds no keys of its own', () => {
  // Given the markdown contract.
  // When reading its key rows.
  const rows = keys;

  // Then there are none — a markdown item is read-only inside its frame.
  assert.deepEqual(rows, []);
});

// ---------- fenceLang: the grammar a fence's info string names ----------

const FENCE_LANG = [
  ['python', 'python', 'a Shiki id is returned as-is'],
  ['js title=x.js', 'js', 'only the first word counts (a Shiki alias)'],
  ['TS', 'ts', 'the word is lower-cased (a Shiki alias)'],
  ['dockerfile', 'dockerfile', 'a Shiki alias in its own right'],
  ['json', 'json', 'a Shiki id'],
  ['brainfuck', null, 'no grammar → plain'],
  ['', null, 'an empty info string → plain'],
  [undefined, null, 'a missing info string → plain'],
];

for (const [info, want, why] of FENCE_LANG) {
  test(`fenceLang maps ${JSON.stringify(info) ?? 'undefined'} to ${JSON.stringify(want)}: ${why}`, async () => {
    // Given a highlighter whose grammars have loaded (fenceLang consults its id set).
    await readyHighlighter(DEFAULT_PALETTE, IO());

    // When resolving the fence's info string.
    const lang = fenceLang(info);

    // Then it names the expected Shiki id.
    assert.equal(lang, want);
  });
}

// ---------- renderMarkdown: block and inline constructs (notes.md) ----------

const CONSTRUCTS = [
  ['an ATX heading renders as an h1', /<h1>Release notes<\/h1>/],
  ['a level-two heading renders as an h2', /<h2>Changes<\/h2>/],
  ['bold text renders as a strong element', /<strong>markdown item<\/strong>/],
  ['italic text renders as an em element', /<em>emphasis<\/em>/],
  ['a bullet list renders as a ul of li elements', /<ul>\s*<li>Markdown, text and code files/],
  ['a table renders as a thead of th cells', /<table>\s*<thead>\s*<tr>\s*<th>Item<\/th>/],
  ['a table body cell renders as a td', /<td>720<\/td>/],
  ['a quoted paragraph renders as a blockquote', /<blockquote>/],
  ['backticked text renders as inline code', /<code>code<\/code>/],
];

for (const [what, re] of CONSTRUCTS) {
  test(`renderMarkdown: ${what}`, async () => {
    // Given the notes.md fixture rendered with the default palette.
    const html = await renderMarkdown(fixture('notes.md'), DEFAULT_PALETTE, IO());

    // When looking for the construct's markup.
    const found = re.test(html);

    // Then it is present.
    assert.equal(found, true);
  });
}

// ---------- renderMarkdown: links ----------

test('renderMarkdown: an absolute link opens in a new tab with rel=noopener', async () => {
  // Given a markdown link to an absolute URL.
  const src = '[a](https://example.com)';

  // When rendering it.
  const html = await renderMarkdown(src, DEFAULT_PALETTE, IO());

  // Then the anchor carries target=_blank and rel=noopener — it never opens inside the sandboxed frame.
  assert.match(html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener">a<\/a>/);
});

test('renderMarkdown: a relative link opens in a new tab with rel=noopener', async () => {
  // Given a markdown link to a relative path.
  const src = '[b](relative.md)';

  // When rendering it.
  const html = await renderMarkdown(src, DEFAULT_PALETTE, IO());

  // Then the anchor carries target=_blank and rel=noopener too.
  assert.match(html, /<a href="relative\.md" target="_blank" rel="noopener">b<\/a>/);
});

// ---------- renderMarkdown: fenced code ----------

// The notes.md fixture's fences, in document order: a highlighted python one, then a plain one.
const fenceOf = (html, i) => (html.match(/<pre[\s\S]*?<\/pre>/g) || [])[i];

test('renderMarkdown: a fence with a known language is highlighted by Shiki', async () => {
  // Given the notes.md fixture rendered with the default palette; its first fence is a python one.
  const html = await renderMarkdown(fixture('notes.md'), DEFAULT_PALETTE, IO());

  // When inspecting that fence's opening tag.
  const highlighted = /<pre class="shiki shiki-themes one-light sonokai"/.test(fenceOf(html, 0));

  // Then it carries Shiki's dual-theme class list for the default palette.
  assert.equal(highlighted, true);
});

test('renderMarkdown: a highlighted fence carries the dark palette as custom properties', async () => {
  // Given the notes.md fixture rendered with the default palette; its first fence is a python one.
  const html = await renderMarkdown(fixture('notes.md'), DEFAULT_PALETTE, IO());

  // When looking for the dark-mode colours in that fence.
  const carried = /--shiki-dark:/.test(fenceOf(html, 0));

  // Then they are present, so data-mode=dark can swap them in without a re-render.
  assert.equal(carried, true);
});

test('renderMarkdown: a fence with an unknown language is not highlighted', async () => {
  // Given the notes.md fixture rendered with the default palette; its second fence names brainfuck, which no grammar covers.
  const html = await renderMarkdown(fixture('notes.md'), DEFAULT_PALETTE, IO());

  // When checking that fence for Shiki's class.
  const highlighted = /class="shiki/.test(fenceOf(html, 1));

  // Then it is absent.
  assert.equal(highlighted, false);
});

test('renderMarkdown: a fence with an unknown language falls through to markdown-it\'s plain fence', async () => {
  // Given the notes.md fixture rendered with the default palette; its second fence names brainfuck.
  const html = await renderMarkdown(fixture('notes.md'), DEFAULT_PALETTE, IO());

  // When inspecting that fence's opening tags.
  const plain = /<pre><code class="language-brainfuck">/.test(fenceOf(html, 1));

  // Then it is the plain escaped form, with the language kept as a class.
  assert.equal(plain, true);
});

test('renderMarkdown: the notes.md fixture yields exactly two fences', async () => {
  // Given the notes.md fixture rendered with the default palette.
  const html = await renderMarkdown(fixture('notes.md'), DEFAULT_PALETTE, IO());

  // When collecting every <pre> block.
  const fences = html.match(/<pre[\s\S]*?<\/pre>/g) || [];

  // Then there are two — the highlighted one and the plain one.
  assert.equal(fences.length, 2);
});

test('renderMarkdown: fences follow the palette pair, so a theme folder\'s palette.json reaches markdown code too', async () => {
  // Given a python fence rendered for two pairs that differ only in their dark palette.
  const src = '```python\nconst = 1\n```\n';
  const a = await renderMarkdown(src, { light: url('one-light'), dark: url('sonokai') }, IO());

  // When rendering the same fence for a pair with a different dark palette.
  const b = await renderMarkdown(src, { light: url('one-light'), dark: url('github-dark') }, IO());

  // Then each fence names its own pair in Shiki's class list.
  assert.match(a, /shiki-themes one-light sonokai"/);
  // And the fence re-colours for the new pair.
  assert.match(b, /shiki-themes one-light github-dark"/);
});

// ---------- renderMarkdown: raw HTML never survives (script.md) ----------

const NEVER_SURVIVES = [
  ['a script tag', /<script/],
  ['an img tag', /<img /],
  ['an inline onerror handler', /onerror="/],
];

for (const [what, re] of NEVER_SURVIVES) {
  test(`renderMarkdown: ${what} never survives into the output`, async () => {
    // Given the script.md fixture rendered with the default palette.
    const html = await renderMarkdown(fixture('script.md'), DEFAULT_PALETTE, IO());

    // When looking for the raw markup.
    const survived = re.test(html);

    // Then it is absent — markdown-it runs with html:false, so nothing executable reaches the frame.
    assert.equal(survived, false);
  });
}

test('renderMarkdown: a script tag is escaped as visible text instead of being dropped', async () => {
  // Given the script.md fixture rendered with the default palette.
  const html = await renderMarkdown(fixture('script.md'), DEFAULT_PALETTE, IO());

  // When looking for the script tag's source.
  const escaped = /&lt;script&gt;window\.__pwned = 1; alert\('x'\);&lt;\/script&gt;/.test(html);

  // Then it is present in escaped form.
  assert.equal(escaped, true);
});

test('renderMarkdown: a paragraph after an escaped script tag still renders', async () => {
  // Given the script.md fixture rendered with the default palette.
  const html = await renderMarkdown(fixture('script.md'), DEFAULT_PALETTE, IO());

  // When looking for the trailing paragraph.
  const found = /<p>Normal text after the script tag\.<\/p>/.test(html);

  // Then it survives — the hostile block did not swallow what followed it.
  assert.equal(found, true);
});

test('renderMarkdown: empty input renders as an empty string', async () => {
  // Given no markdown at all.
  const src = '';

  // When rendering it.
  const html = await renderMarkdown(src, DEFAULT_PALETTE, IO());

  // Then the output is empty.
  assert.equal(html, '');
});
