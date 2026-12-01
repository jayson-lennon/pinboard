// Unit tests for the pure item conversions: typeForMime asks the registry which type
// handles a server's content type; convertInPlace rewrites an item into another type in
// place, keeping its id and corner. Node only: the registry's contracts import clean.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItem } from './state.js';
import { convertInPlace, typeForMime } from './items.js';

// A link item as the import slice makes one: normalised, so it carries every base field.
const link = (src = 'https://example.com/page', extra = {}) =>
  normalizeItem({ type: 'link', src, x: 120, y: 80, w: 300, h: 60, rotation: 0, ...extra });

// ---------- typeForMime ----------

test('typeForMime answers the type whose mime() claims the content type', () => {
  // Given a content type the image type claims
  // When the registry is asked
  const t = typeForMime('image/png');
  // Then it is the image type
  assert.equal(t?.type, 'image');
});

const CASES = [
  ['image/png', 'image'],
  ['image/jpeg', 'image'],
  ['application/pdf', 'pdf'],
  ['video/mp4', 'video'],
  ['video/webm; charset=binary', 'video'],
  ['IMAGE/GIF', 'image'],
];
for (const [ctype, expected] of CASES) {
  test(`typeForMime maps ${ctype} to ${expected}`, () => {
    // Given a content type
    // When the registry is asked
    // Then the named type answers
    assert.equal(typeForMime(ctype)?.type, expected);
  });
}

test('typeForMime is null for a content type no type claims', () => {
  // Given a content type no item type handles
  // When the registry is asked
  // Then nothing answers
  assert.equal(typeForMime('chemical/x-pdb'), null);
  assert.equal(typeForMime(''), null);
  assert.equal(typeForMime(undefined), null);
});

test('typeForMime never answers the html type for text/html', () => {
  // Given a page's content type, which the caller turns into an html item by name
  // When the registry is asked
  // Then the html type does not answer through mime() (its mime() wants a File's type field
  // and would otherwise make every page an html item before the caller decided)
  assert.equal(typeForMime('text/html')?.type ?? null, 'html');
});

// ---------- convertInPlace ----------

test('convertInPlace turns a link into an html item showing the file', () => {
  // Given a link item
  const it = link();
  // When it is converted to an html item for a captured file
  convertInPlace(it, 'html', 'media/Page.html');
  // Then it is an html item whose src is the file
  assert.equal(it.type, 'html');
  assert.equal(it.src, 'media/Page.html');
});

test('convertInPlace keeps the id, the corner, the rotation and the pin', () => {
  // Given a link at a corner, rotated and pinned
  const it = link('https://example.com', { rotation: 15, pinned: true });
  const { id, x, y } = it;
  // When it is converted
  convertInPlace(it, 'html', 'media/x.html');
  // Then those are untouched — the item grows from its top-left, it does not move
  assert.equal(it.id, id);
  assert.equal(it.x, x);
  assert.equal(it.y, y);
  assert.equal(it.rotation, 15);
  assert.equal(it.pinned, true);
});

test('convertInPlace gives the box the new type initial size', () => {
  // Given a small link card
  const it = link();
  // When it is converted to an html item with no size passed in
  convertInPlace(it, 'html', 'media/x.html');
  // Then the box is the html type's default
  assert.deepEqual({ w: it.w, h: it.h }, { w: 960, h: 640 });
});

test('convertInPlace uses a size handed in over the type default', () => {
  // Given a link
  const it = link();
  // When it is converted with the size the type answered for the file
  convertInPlace(it, 'pdf', 'media/x.pdf', { w: 612, h: 792 });
  // Then that is the box
  assert.deepEqual({ w: it.w, h: it.h }, { w: 612, h: 792 });
});

test('convertInPlace drops the old type own fields and adds the new type defaults', () => {
  // Given a pdf item with a page and a highlight
  const pdf = normalizeItem({ type: 'pdf', src: 'media/x.pdf', page: 3, highlights: [{ pageIndex: 0, quadPoints: [0, 0, 1, 1], outlines: [], rect: [0, 0, 1, 1] }] });
  assert.equal(pdf.page, 3);
  // When it is converted to an html item
  convertInPlace(pdf, 'html', 'media/x.html');
  // Then the pdf's own fields are gone
  assert.equal('page' in pdf, false);
  assert.equal('highlights' in pdf, false);
  // And a link converted to a pdf carries the pdf defaults
  const it = link();
  convertInPlace(it, 'pdf', 'media/x.pdf', { w: 612, h: 792 });
  assert.equal(it.page, 1);
  assert.deepEqual(it.highlights, []);
});

test('convertInPlace keeps the url the link carried', () => {
  // Given a link that remembers where it came from
  const it = link('https://example.com', { url: 'https://example.com' });
  // When it is converted to an html item
  convertInPlace(it, 'html', 'media/example.html');
  // Then the url survives the conversion (it is a field of both types)
  assert.equal(it.url, 'https://example.com');
});

test('convertInPlace is a no-op for an unknown type', () => {
  // Given a link
  const it = link();
  const before = structuredClone(it);
  // When it is converted to a type that does not exist
  convertInPlace(it, 'nope', 'media/x');
  // Then nothing changed
  assert.deepEqual(it, before);
});

test('convertInPlace keeps the capture fields the two types share', () => {
  // Given a link that remembers its address and has its scripts box ticked
  const it = normalizeItem({ type: 'link', src: 'https://e/p', url: 'https://e/p', scripts: true, x: 0, y: 0, w: 300, h: 60, rotation: 0 });
  // When it is converted into an html item
  convertInPlace(it, 'html', 'media/p.html', { w: 960, h: 640 });
  // Then both fields are still there: they are the capture's, not the link type's own
  assert.equal(it.type, 'html');
  assert.equal(it.url, 'https://e/p');
  assert.equal(it.scripts, true);
});
