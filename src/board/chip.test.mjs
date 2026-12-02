// Unit tests for the control-bar rule (chip.js): whether an item's bar is shown is the
// type's declaration applied to the item and one fact about the pointer — never the pin,
// never the DOM. Real registry types, no DOM.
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

const UNUSED = { visible: false, unused: true, capturing: false };
const SHOWN = { visible: true, unused: false, capturing: false };
const HIDDEN = { visible: false, unused: false, capturing: false };
const SPINNING = { visible: true, unused: false, capturing: true };

// ---------- the pin is not a term ----------

test('a pinned PDF that is not interacted shows no bar: the pin keeps the name, not the controls', () => {
  // Given a pinned PDF in BOARD mode
  const it = item('pdf', { src: 'media/a.pdf', pinned: true });
  // When the rule is applied with the pointer not on it
  const state = controlBarState(it, { interact: false });
  // Then the bar is hidden — and not unused, because a PDF does have controls to show on demand
  assert.deepEqual(state, HIDDEN);
});

test('a pinned PDF that is interacted shows its bar, as any interacted PDF does', () => {
  // Given a pinned PDF under the pointer with the modifier held
  const it = item('pdf', { src: 'media/a.pdf', pinned: true });
  // When the rule is applied
  const state = controlBarState(it, { interact: true });
  // Then the bar is shown
  assert.deepEqual(state, SHOWN);
});

// ---------- on demand: interact shows, BOARD hides ----------

test('an interacted PDF shows its bar', () => {
  // Given a PDF in INTERACT
  const it = item('pdf', { src: 'media/a.pdf' });
  // When the rule is applied
  const state = controlBarState(it, { interact: true });
  // Then it is visible
  assert.deepEqual(state, SHOWN);
});

test('a PDF in BOARD mode shows no bar', () => {
  // Given a PDF nobody is interacting with
  const it = item('pdf', { src: 'media/a.pdf' });
  // When the rule is applied
  const state = controlBarState(it, { interact: false });
  // Then nothing is drawn over a recorded frame
  assert.deepEqual(state, HIDDEN);
});

test('a captured page shows its bar only while interacted', () => {
  // Given an html item that remembers its address, once interacted and once not
  const it = item('html', { src: 'media/p.html', url: 'https://example.com/p' });
  // When the rule is applied to each
  // Then the bar follows the pointer alone
  assert.deepEqual(controlBarState(it, { interact: true }), SHOWN);
  assert.deepEqual(controlBarState(it, { interact: false }), HIDDEN);
});

// ---------- status: the one thing that shows the bar outside INTERACT ----------

test('a link whose capture is running shows the spinner in BOARD mode, with nothing else', () => {
  // Given a link placed by a paste, with its capture in flight, the pointer elsewhere
  const it = item('link', { src: 'https://example.com/p', capturing: true });
  // When the rule is applied
  // Then the bar is visible for the spinner's sake — status is not a control, so it is
  // not held back until the user asks
  assert.deepEqual(controlBarState(it, { interact: false }), SPINNING);
});

test('an item being re-downloaded shows the spinner in BOARD mode', () => {
  // Given a captured page whose re-download is in flight
  const it = item('html', { src: 'media/p.html', url: 'https://e/p', capturing: true });
  // When the rule is applied
  // Then the bar is visible whatever the mode
  assert.deepEqual(controlBarState(it, { interact: false }), SPINNING);
});

test('a link whose capture failed shows nothing in BOARD mode: it has no controls left', () => {
  // Given a link left as it was after a failed capture — no address to re-download from
  const it = item('link', { src: 'https://example.com/p' });
  // When the rule is applied
  // Then nothing applies to it, so the bar is unused
  assert.deepEqual(controlBarState(it, { interact: true }), UNUSED);
});

// ---------- unused: a type or item with nothing to offer ----------

for (const type of ['note', 'markdown', 'text']) {
  test(`a ${type} item has no controls, so its bar is unused whatever the pointer does`, () => {
    // Given an item of a type that declares no controls
    const it = item(type, { src: type === 'note' ? '' : 'media/a.md' });
    // When the rule is applied, interacted and not
    // Then the bar is never drawn
    assert.deepEqual(controlBarState(it, { interact: true }), UNUSED);
    assert.deepEqual(controlBarState(it, { interact: false }), UNUSED);
  });
}

test('a dropped html file shows no bar even when interacted: with no address, nothing applies', () => {
  // Given an html item made from a dropped file
  const it = item('html', { src: 'media/widget.html' });
  // When the rule is applied
  // Then the bar is unused — every control it could offer needs an address
  assert.deepEqual(controlBarState(it, { interact: true }), UNUSED);
});

test('a dropped PDF is not unused: its colour button applies to every PDF', () => {
  // Given a PDF made from a dropped file, with no address
  const it = item('pdf', { src: 'media/a.pdf' });
  // When the rule is applied while interacted
  // Then the bar is shown for the colour button's sake
  assert.deepEqual(controlBarState(it, { interact: true }), SHOWN);
});

test('an item of an unknown type is unused', () => {
  // Given an item whose type no longer exists
  const it = { id: 'it_x', type: 'no-such-type', src: 'media/a.xyz' };
  // When the rule is applied
  // Then nothing is drawn
  assert.deepEqual(controlBarState(it, { interact: true }), UNUSED);
});

test('a missing item is unused', () => {
  // Given no item at all
  // When the rule is applied
  // Then nothing is drawn and nothing throws
  assert.deepEqual(controlBarState(null, { interact: true }), UNUSED);
});
