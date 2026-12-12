// Unit tests for the shared item-view helpers: the type label table, UTF-8 decoding, and reading a
// pin file as text. Nothing here touches the DOM; globalThis.fetch is swapped per test and restored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TYPE_LABEL, decodeText, fetchText, isFileSrc, isSubmitKey } from './common.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = fileURLToPath(new URL('../../test/fixtures/', import.meta.url));

// Run `run` with globalThis.fetch replaced by `fake`, restoring the real one even when run throws,
// so a failing assertion can never leak a fake into a later test.
const withFetch = async (fake, run) => {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
};

// A server that answers every request with the given OK flag and body.
const respond = (ok, body) => async () => ({ ok, arrayBuffer: async () => body });

// ---------- TYPE_LABEL ----------

const LABELS = [
  ['text', 'Text'], ['markdown', 'Markdown'], ['pdf', 'PDF'],
  ['image', 'Image'], ['video', 'Video'], ['audio', 'Audio'], ['html', 'HTML'],
  ['link', 'Link'], ['label', 'Label'], ['card', 'Card'],
];

for (const [type, want] of LABELS) {
  test(`TYPE_LABEL names the ${type} type "${want}"`, () => {
    // Given the label table the item views share.
    const table = TYPE_LABEL;

    // When looking up this type's entry.
    const label = table[type];

    // Then the label is the type's display name.
    assert.equal(label, want);
  });
}

// ---------- decodeText: valid bytes ----------

const DECODED = [
  ['decodes accents and CJK text as-is', 'hello é 日本', 'hello é 日本'],
  ['strips a leading byte-order mark', '\ufeffhello', 'hello'],
  ['keeps a byte-order mark that is not leading', 'a\ufeffb', 'a\ufeffb'],
];

for (const [behaviour, input, want] of DECODED) {
  test(`decodeText ${behaviour}`, () => {
    // Given the UTF-8 bytes of a string.
    const bytes = new TextEncoder().encode(input);

    // When decoding them.
    const text = decodeText(bytes);

    // Then the decoded text matches the case's expected string.
    assert.equal(text, want);
  });
}

// ---------- decodeText: rejected input ----------

const INVALID_UTF8 = [
  ['a Latin-1 file', () => readFileSync(join(FIXTURES, 'latin1.txt'))],
  ['three bytes with no valid UTF-8 meaning', () => new Uint8Array([0xff, 0xfe, 0xfd])],
];

for (const [what, makeBytes] of INVALID_UTF8) {
  test(`decodeText returns null for ${what}, which is not valid UTF-8`, () => {
    // Given bytes that are not valid UTF-8.
    const bytes = makeBytes();

    // When decoding them.
    const text = decodeText(bytes);

    // Then the result is null — the decoder is fatal, so bad bytes are never turned into U+FFFD.
    assert.equal(text, null);
  });
}

const NOT_BYTES = [
  ['a string', () => 'a string'],
  ['null', () => null],
];

for (const [what, makeValue] of NOT_BYTES) {
  test(`decodeText returns null for ${what}, which is not bytes`, () => {
    // Given a value that is neither an ArrayBuffer nor a view over one.
    const value = makeValue();

    // When decoding it.
    const text = decodeText(value);

    // Then the result is null.
    assert.equal(text, null);
  });
}

test('decodeText returns an empty string for an empty ArrayBuffer', () => {
  // Given an empty buffer.
  const bytes = new ArrayBuffer(0);

  // When decoding it.
  const text = decodeText(bytes);

  // Then the result is the empty string — no bytes is still valid UTF-8.
  assert.equal(text, '');
});

// ---------- fetchText: no request ----------

for (const [what, src] of [['an empty string', ''], ['null', null]]) {
  test(`fetchText resolves null when src is ${what}`, async () => {
    // Given a src with nothing to read.
    const source = src;

    // When reading it.
    const text = await fetchText(source);

    // Then the result is null.
    assert.equal(text, null);
  });
}

// ---------- fetchText: a read that fails ----------

const FAILED_READS = [
  ['a non-OK response', () => respond(false, new ArrayBuffer(0))],
  ['a network error', () => async () => { throw new Error('network'); }],
  ['a body that is not valid UTF-8', () => respond(true, readFileSync(join(FIXTURES, 'latin1.txt')))],
];

for (const [what, makeServer] of FAILED_READS) {
  test(`fetchText resolves null for ${what}`, async () => {
    // Given a server that answers in that way.
    const server = makeServer();

    // When reading a file through it.
    const text = await withFetch(server, () => fetchText('pins/x.txt'));

    // Then the result is null, so the caller can render a placeholder.
    assert.equal(text, null);
  });
}

// ---------- fetchText: a read that succeeds ----------

test('fetchText resolves the body as text with a leading byte-order mark stripped', async () => {
  // Given a server holding a UTF-8 file that starts with a BOM.
  const server = respond(true, new TextEncoder().encode('\ufeffok').buffer);

  // When reading it.
  const text = await withFetch(server, () => fetchText('pins/ok.txt'));

  // Then the BOM is gone.
  assert.equal(text, 'ok');
});

test('fetchText percent-encodes each segment of the request URL, keeping the slashes', async () => {
  // Given a server that records every URL it is asked for.
  const asked = [];
  const server = async (url) => {
    asked.push(url);
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode('x').buffer };
  };

  // When reading a file whose segments contain a space and a hash.
  await withFetch(server, () => fetchText('pins/a b/c#d.txt'));

  // Then only those characters are escaped — the slashes stay, so the path still has two segments.
  assert.deepEqual(asked, ['pins/a%20b/c%23d.txt']);
});

// ---------- isFileSrc: a file in the project, not an address ----------

test('isFileSrc accepts a pins path because an imported file is referenced by its copy in pins/', () => {
  // Given the src of an item made from a dropped file.
  const src = 'pins/two-lines.rs';

  // When asking whether it names a file.
  const file = isFileSrc(src);

  // Then it does.
  assert.equal(file, true);
});

// Addresses a link item can carry, and values that are not a src at all.
const NOT_A_FILE = [
  ['an https URL', 'https://example.com/docs/setup'],
  ['an http URL', 'http://example.com/'],
  ['a data URL', 'data:image/png;base64,AAAA'],
  ['a blob URL', 'blob:http://localhost/9b1d'],
  ['an empty string', ''],
  ['null', null],
  ['undefined', undefined],
];

for (const [what, src] of NOT_A_FILE) {
  test(`isFileSrc rejects ${what}, so a link never grows a chip that reads like a file name`, () => {
    // Given ${what} as an item's src.
    // When asking whether it names a file.
    const file = isFileSrc(src);

    // Then it does not.
    assert.equal(file, false);
  });
}

// ---------- isSubmitKey: the chord that finishes an edit ----------

const keyEv = (key, mods = {}) => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

test('isSubmitKey accepts Ctrl+Enter because it is the one chord that finishes an edit', () => {
  // Given a Ctrl+Enter key event.
  const e = keyEv('Enter', { ctrlKey: true });

  // When asking whether it submits.
  // Then it does.
  assert.equal(isSubmitKey(e), true);
});

const NOT_SUBMIT = [
  ['a plain Enter, which is a newline', keyEv('Enter')],
  ['Shift+Enter, which is also a newline', keyEv('Enter', { shiftKey: true })],
  ['Meta+Enter, a different gesture', keyEv('Enter', { metaKey: true })],
  ['Ctrl with another key', keyEv('a', { ctrlKey: true })],
  ['Escape, the universal cancel', keyEv('Escape')],
  ['no event at all', null],
];

for (const [what, e] of NOT_SUBMIT) {
  test(`isSubmitKey rejects ${what}`, () => {
    // Given ${what}.
    // When asking whether it submits.
    // Then it does not.
    assert.equal(isSubmitKey(e), false);
  });
}
