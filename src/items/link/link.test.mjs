// Unit tests for the link item's pure contract: type, no extensions, MIME rule, default size,
// no per-type fields, and the one rule that recognises a URL in pasted text. `mount` needs a
// DOM (an <a>); the e2e tier covers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as link from './index.js';

// fitWidth's DOM-free icon advance, so the arithmetic below is exact.
const ICON_W = 16;
const PAD = 24;

const F = (name, type = '') => ({ name, type });

// ---------- the contract ----------

test('the link type is named "link"', () => {
  // Given the link contract.
  // When reading its name.
  const name = link.type;

  // Then it is "link".
  assert.equal(name, 'link');
});

test('the link type lists no file extensions', () => {
  // Given the link contract's extension table.
  const exts = link.extensions;

  // When counting it.
  const count = exts.length;

  // Then it is empty — a link is never made from a file.
  assert.equal(count, 0);
});

test('mime claims no file, whatever the browser reports', () => {
  // Given a file of each kind a browser might report.
  const files = [F('page', 'text/html'), F('pic', 'image/png'), F('x', 'text/plain')];

  // When asking the link contract's mime rule for each.
  const claimed = files.map((f) => link.mime(f));

  // Then none is claimed.
  assert.deepEqual(claimed, [false, false, false]);
});

test('a new link item is sized 480×160', () => {
  // Given the link contract.
  // When asking for the initial size of a link item.
  const size = link.initialSize();

  // Then it is 480×160 — a fixed box, resizable like every other item.
  assert.deepEqual(size, { w: 480, h: 160 });
});

test('normalize adds no fields to a link item', () => {
  // Given a link item carrying only the shared geometry.
  const raw = { type: 'link', src: 'https://example.com', x: 0, y: 0, w: 480, h: 160 };

  // When normalising the link item's own fields.
  const out = link.normalize(raw);

  // Then nothing comes back — the URL is `src`, and a link has no fields of its own.
  assert.deepEqual(out, {});
});

test('serialize writes no per-type fields for a link item', () => {
  // Given a link item.
  const item = { type: 'link', src: 'https://example.com', x: 0, y: 0, w: 480, h: 160 };

  // When serialising the link item's own fields.
  const out = link.serialize(item);

  // Then nothing is written beyond the shared geometry.
  assert.deepEqual(out, {});
});

test('the link type binds no keys', () => {
  // Given the link contract's key rows.
  const rows = link.keys;

  // When counting them.
  const count = rows.length;

  // Then there are none — the link opens in INTERACT like any content, with no key of its own.
  assert.equal(count, 0);
});

// ---------- fromText: the one place a pasted URL is recognised ----------

const URLS = [
  'https://example.com',
  'http://example.com/a/b?c=d#e',
  'HTTPS://EXAMPLE.COM',
  'https://p.kagi.com/proxy/Sample-Final-blue-6d294ab8024a4cdca8050cc58ab20c42.jpg?c=ex-HQjOvs1gvVedvCIaSxQ90orVlD_I2Fqs45DZpQhGA2_3PlaiGZl5z8CfRzqUirRghbPAY3I6qR8ipuoGPQF3_dgzypueOPgUVILS4O-UJ6Ov8mOT1Lq-h5d86Nl-nnmNbVlaO79ULO3Jn3BFXwledIqwlfqHHT9dtpSvBmL-UL4C3oXMxG1xmlUqlseZiuQqQoNJjgusUkC26bPSg4aB57YC3Bv5BRz4jmYCzC2d1EDp4NAK7Lpr2vp-XYxKJ',
  'https://example.com/with%20spaces%20encoded',
];

for (const url of URLS) {
  test(`fromText accepts the bare URL ${url.slice(0, 40)}…`, () => {
    // Given clipboard text that is exactly one http(s) URL.
    // When asking the link contract's fromText.
    const v = link.fromText(url);

    // Then the URL comes back as the link's address.
    assert.equal(v, url);
  });
}

test('fromText trims surrounding whitespace', () => {
  // Given a URL copied with a trailing newline and a leading space.
  // When asking fromText.
  const v = link.fromText('  https://example.com\n');

  // Then only the URL comes back.
  assert.equal(v, 'https://example.com');
});

const NOT_URLS = [
  ['another scheme with ://', 'file:///home/you/notes.txt'],
  ['a scheme without ://', 'mailto:someone@example.com'],
  ['a URL inside a sentence', 'see https://example.com here'],
  ['two URLs', 'https://a.example https://b.example'],
  ['a bare hostname', 'example.com'],
  ['empty text', ''],
  ['whitespace only', '   \n'],
  ['a relative path', './notes.txt'],
];

for (const [label, text] of NOT_URLS) {
  test(`fromText rejects ${label}`, () => {
    // Given clipboard text that is ${label}.
    // When asking fromText.
    const v = link.fromText(text);

    // Then nothing comes back — it is not a link, and is left to whatever comes next.
    assert.equal(v, null);
  });
}

test('fromText tolerates a missing value', () => {
  // Given no text at all.
  // When asking fromText.
  const v = link.fromText(undefined);

  // Then it answers null rather than throwing.
  assert.equal(v, null);
});

// ---------- fitWidth: the card's width from the address's text width ----------

test('a short address gets the minimum width, not a sliver', () => {
  // Given an address only a few characters wide.
  // When fitting the card's width.
  const w = link.fitWidth(20);

  // Then the card is the minimum width, so the icon, a few characters and the grips fit.
  assert.equal(w, link.MIN_WIDTH);
});

test('a medium address gets exactly its own width: padding, icon and text', () => {
  // Given an address 200px wide on one line.
  // When fitting the card's width.
  const w = link.fitWidth(200);

  // Then the card is padding + icon + text, to the pixel.
  assert.equal(w, PAD + ICON_W + 200);
});

test('a long address is capped at the maximum width and wraps instead', () => {
  // Given an address far wider than any card should be.
  // When fitting the card's width.
  const w = link.fitWidth(5000);

  // Then the card is the maximum width, and nothing more.
  assert.equal(w, link.MAX_WIDTH);
});

test('a width between the bounds is rounded, never fractional', () => {
  // Given an address whose fitted width lands on a fraction.
  // When fitting the card's width.
  const w = link.fitWidth(199.4);

  // Then it is a whole number of pixels.
  assert.equal(Number.isInteger(w), true);
});

// ---------- the capture field ----------

test('a link normalised with a url keeps it', () => {
  // Given a link record carrying its address
  // When it is normalised
  const out = link.normalize({ url: 'https://example.com/a' });
  // Then the url is kept
  assert.deepEqual(out, { url: 'https://example.com/a' });
});

test('a link normalised without a url adds none', () => {
  // Given a link record with no address remembered, and one with junk
  // When each is normalised
  // Then neither grows a url, so the re-download button has nothing to fire at
  assert.deepEqual(link.normalize({}), {});
  assert.deepEqual(link.normalize({ url: 42 }), {});
  assert.deepEqual(link.normalize({ url: '' }), {});
});

test('a link serialises its url only when it has one', () => {
  // Given a link with and one without an address
  // When each is serialised
  // Then the field appears only when set, so an older board stays byte-identical
  assert.deepEqual(link.serialize({ url: 'https://example.com/a' }), { url: 'https://example.com/a' });
  assert.deepEqual(link.serialize({}), {});
});

test('a link normalised with scripts true keeps it, and anything else is dropped', () => {
  // Given records with the box ticked, unticked, and junk
  // When each is normalised
  // Then only a literal true survives: absent is the default, blocked, and never written
  assert.deepEqual(link.normalize({ scripts: true }), { scripts: true });
  assert.deepEqual(link.normalize({ scripts: false }), {});
  assert.deepEqual(link.normalize({ scripts: 'yes' }), {});
});

test('a link serialises scripts only when ticked', () => {
  // Given a link with the box ticked and one without
  // When each is serialised
  // Then the field appears only when set
  assert.deepEqual(link.serialize({ scripts: true }), { scripts: true });
  assert.deepEqual(link.serialize({ scripts: false }), {});
});

test('a duplicated link is not marked as capturing', () => {
  // Given a link whose capture is running
  // When it is copied
  const c = link.copy({ id: 'a', src: 'https://example.com', capturing: true, url: 'https://example.com' });
  // Then the copy remembers the address but has no running capture of its own
  assert.equal(c.capturing, undefined);
  assert.equal(c.url, 'https://example.com');
  assert.equal(c.id, 'a');
  // And the scripts choice is a setting of the item, carried to the copy
  assert.equal(link.copy({ scripts: true }).scripts, true);
  // But the reload count is not: the copy's view mounts fresh
  assert.equal(link.copy({ reloads: 3 }).reloads, undefined);
  assert.equal('reloads' in link.serialize({ reloads: 3 }), false);
});
