// Unit tests for the command-bar rules (chip.js): whether an item's control bar has
// anything to show is the type's declaration applied to the item — never the pin, never the
// DOM — and what the filename chip says is decided from two of the item's own fields, `src`
// and `url`, never its type. The bar's VISIBILITY (modifier held, item interacted) is a
// stylesheet rule and is proved in the e2e tier; what is proved here is only whether a bar
// exists to show, whether a status forces it on, and what text the chip's two rows hold.
// Real registry types, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItem } from '../core/state.js';
import { controlBarState, chipLabel } from './chip.js';

// `capturing` is transient — the model never normalises it in — so it is set on the live
// item the way the capture flow sets it, not passed through normalizeItem.
const item = (type, extra = {}) => {
  const { capturing, ...fields } = extra;
  const it = normalizeItem({ type, src: '', x: 0, y: 0, w: 10, h: 10, rotation: 0, ...fields });
  if (capturing) it.capturing = true;
  return it;
};

const UNUSED = { unused: true, capturing: false };
const READY = { unused: false, capturing: false };
const SPINNING = { unused: false, capturing: true };

// ---------- the pin is not a term ----------

test('a pinned PDF still has a bar to show: the pin keeps the name, the bar stays on demand', () => {
  // Given a pinned PDF
  const it = item('pdf', { src: 'media/a.pdf', pinned: true });
  // When the rule is applied
  const state = controlBarState(it);
  // Then the bar is not unused — a PDF does have controls to show on demand — and the pin
  // does not by itself report a status
  assert.deepEqual(state, READY);
});

// ---------- on demand: a bar exists, shown by the stylesheet ----------

test('a PDF has a bar to show, so it is not unused', () => {
  // Given a PDF
  const it = item('pdf', { src: 'media/a.pdf' });
  // When the rule is applied
  const state = controlBarState(it);
  // Then the bar exists and no status is forcing it on
  assert.deepEqual(state, READY);
});

test('a captured page has a bar to show', () => {
  // Given an html item that remembers its address
  const it = item('html', { src: 'media/p.html', url: 'https://example.com/p' });
  // When the rule is applied
  // Then the bar exists for its controls and no status is forcing it on
  assert.deepEqual(controlBarState(it), READY);
});

// ---------- status: the one thing that shows the bar outside INTERACT ----------

test('a link whose capture is running reports a status, with the bar not unused', () => {
  // Given a link placed by a paste, with its capture in flight
  const it = item('link', { src: 'https://example.com/p', capturing: true });
  // When the rule is applied
  // Then the status flag is set — status is not a control, so it is not held back until
  // the user asks
  assert.deepEqual(controlBarState(it), SPINNING);
});

test('an item being re-downloaded reports a status', () => {
  // Given a captured page whose re-download is in flight
  const it = item('html', { src: 'media/p.html', url: 'https://e/p', capturing: true });
  // When the rule is applied
  // Then the status flag is set
  assert.deepEqual(controlBarState(it), SPINNING);
});

test('a link whose capture failed has no controls left, so its bar is unused', () => {
  // Given a link left as it was after a failed capture — no address to re-download from
  const it = item('link', { src: 'https://example.com/p' });
  // When the rule is applied
  // Then nothing applies to it, so the bar is unused
  assert.deepEqual(controlBarState(it), UNUSED);
});

// ---------- unused: a type or item with nothing to offer ----------

for (const type of ['note', 'markdown', 'text']) {
  test(`a ${type} item has no controls, so its bar is unused`, () => {
    // Given an item of a type that declares no controls
    const it = item(type, { src: type === 'note' ? '' : 'media/a.md' });
    // When the rule is applied
    // Then the bar is never drawn
    assert.deepEqual(controlBarState(it), UNUSED);
  });
}

test('a dropped html file has no bar: with no address, nothing applies', () => {
  // Given an html item made from a dropped file
  const it = item('html', { src: 'media/widget.html' });
  // When the rule is applied
  // Then the bar is unused — every control it could offer needs an address
  assert.deepEqual(controlBarState(it), UNUSED);
});

test('a dropped PDF is not unused: its colour button applies to every PDF', () => {
  // Given a PDF made from a dropped file, with no address
  const it = item('pdf', { src: 'media/a.pdf' });
  // When the rule is applied
  // Then the bar exists for the colour button's sake
  assert.deepEqual(controlBarState(it), READY);
});

test('an item of an unknown type is unused', () => {
  // Given an item whose type no longer exists
  const it = { id: 'it_x', type: 'no-such-type', src: 'media/a.xyz' };
  // When the rule is applied
  // Then nothing is drawn
  assert.deepEqual(controlBarState(it), UNUSED);
});

test('a missing item is unused', () => {
  // Given no item at all
  // When the rule is applied
  // Then nothing is drawn and nothing throws
  assert.deepEqual(controlBarState(null), UNUSED);
});

// ---------- the chip: what it says, decided from the item's fields ----------

const CHIP_NONE = { url: '', name: '' };

test('a captured page\'s chip is its address above its file name', () => {
  // Given a captured page that remembers where it came from
  const it = item('html', { src: 'media/Capture Fixture.html', url: 'https://example.com/docs/setup?x=1' });
  // When the rule is applied
  const label = chipLabel(it);
  // Then the address is the first row, verbatim with its scheme, and the file's name the second
  assert.deepEqual(label, { url: 'https://example.com/docs/setup?x=1', name: 'Capture Fixture.html' });
});

test('a chip reads the file\'s name without its folder, and its address exactly as stored', () => {
  // Given an item whose file sits two folders deep, at an address with a port and a fragment
  const it = item('html', { src: 'media/pages/deep/a.html', url: 'http://127.0.0.1:8765/fixtures/page/index.html#top' });
  // When the rule is applied
  const label = chipLabel(it);
  // Then the name is the bare file and the address is untouched
  assert.deepEqual(label, { url: 'http://127.0.0.1:8765/fixtures/page/index.html#top', name: 'a.html' });
});

test('a dropped html file has no address to show, so its chip is the file name alone', () => {
  // Given an html item made from a dropped file
  const it = item('html', { src: 'media/widget.html' });
  // When the rule is applied
  // Then the address row is empty, and the name is the file's
  assert.deepEqual(chipLabel(it), { url: '', name: 'widget.html' });
});

for (const [what, url] of [['an empty string', ''], ['a number', 42], ['an object', { href: 'https://example.com' }], ['a boolean', true]]) {
  test(`a chip treats a junk url (${what}) as no address`, () => {
    // Given an item carrying a url that normalisation would have dropped, set the way a live
    // item can carry it — without normalising
    const it = item('html', { src: 'media/a.html' });
    it.url = url;
    // When the rule is applied
    // Then the chip shows the file name alone
    assert.deepEqual(chipLabel(it), { url: '', name: 'a.html' });
  });
}

test('a file item that is not a page keeps a one-row chip: its file name', () => {
  // Given an item made from a file that carries no address, of a type that never has one
  const it = item('pdf', { src: 'media/three-pages.pdf' });
  // When the rule is applied
  // Then only the name row has text
  assert.deepEqual(chipLabel(it), { url: '', name: 'three-pages.pdf' });
});

test('a file item that remembers an address shows it, whatever its type', () => {
  // Given a PDF that was downloaded from the web and remembers its address
  const it = item('pdf', { src: 'media/paper.pdf', url: 'https://example.com/paper.pdf' });
  // When the rule is applied
  // Then the chip shows the address above the file name — the rule read the field, not the type
  assert.deepEqual(chipLabel(it), { url: 'https://example.com/paper.pdf', name: 'paper.pdf' });
});

test('a link has no chip text: its src is an address, not a file', () => {
  // Given a link item whose last path segment looks like a file name
  const it = item('link', { src: 'https://example.com/docs/setup.rs' });
  // When the rule is applied
  // Then neither row has text, so the chip has nothing to draw
  assert.deepEqual(chipLabel(it), CHIP_NONE);
});

test('a link mid-capture has no chip text, though it is the item the address belongs to', () => {
  // Given a link placed by a paste, its capture in flight
  const it = item('link', { src: 'https://example.com/p', capturing: true });
  // When the rule is applied
  // Then the chip stays empty — the URL is in the link card until the item becomes a page
  assert.deepEqual(chipLabel(it), CHIP_NONE);
});

test('a note has no chip text: it has no file', () => {
  // Given a note
  const it = item('note', { src: '' });
  // When the rule is applied
  // Then neither row has text
  assert.deepEqual(chipLabel(it), CHIP_NONE);
});

test('a missing item has no chip text, and nothing throws', () => {
  // Given no item at all
  // When the rule is applied
  // Then both rows are empty
  assert.deepEqual(chipLabel(null), CHIP_NONE);
});

test('an item whose src is not a string has no chip text, and nothing throws', () => {
  // Given an item whose src is junk
  const it = { id: 'it_x', type: 'text', src: { path: 'media/a.txt' } };
  // When the rule is applied
  // Then both rows are empty
  assert.deepEqual(chipLabel(it), CHIP_NONE);
});

