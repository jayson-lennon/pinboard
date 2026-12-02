// Unit tests for the control-bar rule (chip.js): whether an item's bar has anything to
// show is the type's declaration applied to the item — never the pin, never the DOM. The
// bar's VISIBILITY (modifier held, item interacted) is a stylesheet rule and is proved in
// the e2e tier; what is proved here is only whether a bar exists to show, and whether a
// status forces it on. Real registry types, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItem } from '../core/state.js';
import { controlBarState } from './chip.js';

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
