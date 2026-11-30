// Unit tests for the image item's pure contract: type, extensions, MIME rule, initial sizing
// (fit inside 640×480, never upscaled), and that an image carries no fields of its own.
// `mount` needs a DOM (an <img> element); the visual driver covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as image from './index.js';

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the image type is named "image"', () => {
  // Given the image contract.
  // When reading its name.
  const name = image.type;

  // Then it is "image".
  assert.equal(name, 'image');
});

const EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp'];

for (const ext of EXTENSIONS) {
  test(`the image type lists the .${ext} extension`, () => {
    // Given the image contract's extension table.
    const exts = image.extensions;

    // When checking for .${ext}.
    const listed = exts.includes(ext);

    // Then it is there.
    assert.equal(listed, true);
  });
}

test('the image type lists exactly the eight extensions', () => {
  // Given the image contract's extension table.
  const exts = image.extensions;

  // When counting the extensions listed.
  const count = exts.length;

  // Then there are exactly eight — nothing beyond them is claimed.
  assert.equal(count, 8);
});

test('mime claims a file the browser reports as image/png', () => {
  // Given a file reported as image/png.
  const file = F('blob', 'image/png');

  // When asking the image contract's mime rule.
  const claimed = image.mime(file);

  // Then it is claimed.
  assert.equal(claimed, true);
});

test('mime claims a file the browser reports as image/svg+xml', () => {
  // Given a file reported as image/svg+xml — any image/* type qualifies, not a whitelist.
  const file = F('blob', 'image/svg+xml');

  // When asking the image contract's mime rule.
  const claimed = image.mime(file);

  // Then it is claimed.
  assert.equal(claimed, true);
});

test('mime does not claim a PDF', () => {
  // Given a file reported as application/pdf.
  const file = F('doc', 'application/pdf');

  // When asking the image contract's mime rule.
  const claimed = image.mime(file);

  // Then it is not claimed.
  assert.equal(claimed, false);
});

// ---------- initialSize: fit inside 640×480, never upscale ----------

test('a 1000×500 image is scaled down to 640×320', () => {
  // Given an image whose natural size is 1000×500 (wider than the box).
  // When sizing it for the board.
  const size = image.initialSize(1000, 500);

  // Then it fits the box's width and keeps its 2:1 aspect.
  assert.deepEqual(size, { w: 640, h: 320 });
});

test('a 100×100 image is kept at 100×100 — images are never upscaled', () => {
  // Given an image already smaller than the box.
  // When sizing it for the board.
  const size = image.initialSize(100, 100);

  // Then it is left at its natural size.
  assert.deepEqual(size, { w: 100, h: 100 });
});

test('an image with no known size gets the 640×480 default', () => {
  // Given an image whose natural size reads as 0×0 (not decoded yet).
  // When sizing it for the board.
  const size = image.initialSize(0, 0);

  // Then it falls back to the default box size.
  assert.deepEqual(size, { w: 640, h: 480 });
});

test('a 500×1000 image is scaled down to 240×480 (the height is the limiting side)', () => {
  // Given an image taller than the box.
  // When sizing it for the board.
  const size = image.initialSize(500, 1000);

  // Then it fits the box's height and keeps its 1:2 aspect.
  assert.deepEqual(size, { w: 240, h: 480 });
});

// ---------- fitToAspect: the box a file's own shape calls for ----------
//
// One test per case. The expected value is spelled out rather than derived, so a change to
// the tolerance or the degenerate-aspect guard shows up as a failing case.

const ASPECT = 320 / 200;

const FIT_CASES = [
  { name: 'a 320×240 box for a 320×200 file', w: 320, h: 240, aspect: ASPECT, want: { w: 320, h: 200 } },
  { name: 'a 640×400 box that already matches', w: 640, h: 400, aspect: ASPECT, want: null },
  { name: 'a 320×200.4 box within a pixel of matching', w: 320, h: 200.4, aspect: ASPECT, want: null },
  { name: 'a zero aspect (a zero-width file)', w: 320, h: 240, aspect: 0, want: null },
  { name: 'an infinite aspect (a zero-height file)', w: 320, h: 240, aspect: Infinity, want: null },
];

for (const c of FIT_CASES) {
  test(`fitToAspect returns ${c.want ? `${c.want.w}×${c.want.h}` : 'null'} for ${c.name}`, () => {
    // Given ${c.name}.
    // When asking for the box the file's aspect calls for.
    const fit = image.fitToAspect(c.w, c.h, c.aspect);

    // Then it is ${c.want ? `${c.want.w}×${c.want.h}` : 'null'}.
    assert.deepEqual(fit, c.want);
  });
}

// ---------- per-type fields ----------

test('normalize adds no fields to an image', () => {
  // Given an image item carrying only the shared geometry.
  const raw = { type: 'image', src: 'media/pic.png', x: 0, y: 0, w: 100, h: 100 };

  // When normalising the image's own fields.
  const out = image.normalize(raw);

  // Then nothing comes back — an image has no fields of its own.
  assert.deepEqual(out, {});
});

test('serialize writes no per-type fields for an image', () => {
  // Given an image item.
  const item = { type: 'image', src: 'media/pic.png', x: 0, y: 0, w: 100, h: 100 };

  // When serialising the image's own fields.
  const out = image.serialize(item);

  // Then nothing is written beyond the shared geometry.
  assert.deepEqual(out, {});
});

test('the image type binds no keys', () => {
  // Given the image contract's key rows.
  const rows = image.keys;

  // When counting them.
  const count = rows.length;

  // Then there are none.
  assert.equal(count, 0);
});

// ---------- fromHtml: the picture's address in pasted HTML ----------

const HTML_SRC_CASES = [
  ['double-quoted src', '<img src="https://example.com/pic.png">', 'https://example.com/pic.png'],
  ['single-quoted src', "<img src='https://example.com/pic.png'>", 'https://example.com/pic.png'],
  ['spaces around the equals sign', '<img src = "https://example.com/pic.png">', 'https://example.com/pic.png'],
  ['uppercase tag and attribute', '<IMG SRC="https://example.com/pic.png">', 'https://example.com/pic.png'],
  ['a src with a query string', '<img src="https://p.kagi.com/proxy/x.jpg?c=abc_123">', 'https://p.kagi.com/proxy/x.jpg?c=abc_123'],
  ['the second img when the first is a data: URL', '<img src="data:image/png;base64,xx"><img src="https://example.com/real.png">', 'https://example.com/real.png'],
];

for (const [label, html, want] of HTML_SRC_CASES) {
  test(`fromHtml finds the address in ${label}`, () => {
    // Given pasted HTML with ${label}.
    // When asking the image contract's fromHtml.
    const src = image.fromHtml(html);

    // Then the http(s) address comes back.
    assert.equal(src, want);
  });
}

const HTML_NO_SRC_CASES = [
  ['no img at all', '<p>hello</p>'],
  ['a data: URL only', '<img src="data:image/png;base64,iVBORw0KGgo=">'],
  ['a relative address', '<img src="/static/pic.png">'],
  ['an empty string', ''],
  ['a missing value', undefined],
];

for (const [label, html] of HTML_NO_SRC_CASES) {
  test(`fromHtml answers null for ${label}`, () => {
    // Given ${label}.
    // When asking fromHtml.
    const src = image.fromHtml(html);

    // Then nothing comes back — there is nothing to download.
    assert.equal(src, null);
  });
}
