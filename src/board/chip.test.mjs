// Unit tests for the chip-row capture rule (chip.js): what the board shows is the type's
// declaration applied to the item. Real registry types, no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItem } from '../core/state.js';
import { captureControls } from './chip.js';

// `capturing` is transient — the model never normalises it in — so it is set on the live
// item the way the capture flow sets it, not passed through normalizeItem.
const item = (type, extra = {}) => {
  const { capturing, ...fields } = extra;
  const it = normalizeItem({ type, src: '', x: 0, y: 0, w: 10, h: 10, rotation: 0, ...fields });
  if (capturing) it.capturing = true;
  return it;
};

test('a link whose capture is running shows the spinner and no button', () => {
  // Given a link placed by a paste, with its capture in flight
  const it = item('link', { src: 'https://example.com/p', capturing: true });
  // When the rule is applied
  // Then the spinner shows and the re-download does not (it would be refused anyway)
  assert.deepEqual(captureControls(it), { spinner: true, redo: false });
});

test('a link whose capture failed shows neither', () => {
  // Given a link left as it was after a failed capture
  // When the rule is applied
  // Then nothing spins and there is no address to re-download from
  assert.deepEqual(captureControls(item('link', { src: 'https://example.com/p' })), { spinner: false, redo: false });
});

test('a captured page shows the re-download button', () => {
  // Given an html item that remembers its address
  const it = item('html', { src: 'media/p.html', url: 'https://example.com/p' });
  // When the rule is applied
  // Then the button shows, and nothing spins
  assert.deepEqual(captureControls(it), { spinner: false, redo: true });
});

test('a dropped html file shows no button: it has no address', () => {
  // Given an html item made from a dropped file
  // When the rule is applied
  // Then no re-download is offered
  assert.deepEqual(captureControls(item('html', { src: 'media/widget.html' })), { spinner: false, redo: false });
});

test('a captured image or pdf shows the button too', () => {
  // Given file types that came from an address
  // When the rule is applied
  // Then each offers a re-download
  assert.equal(captureControls(item('image', { src: 'media/a.png', url: 'https://e/a.png' })).redo, true);
  assert.equal(captureControls(item('pdf', { src: 'media/a.pdf', url: 'https://e/a.pdf' })).redo, true);
  assert.equal(captureControls(item('video', { src: 'media/a.mp4', url: 'https://e/a.mp4' })).redo, true);
});

test('a type that declares no capture control shows neither, whatever the item carries', () => {
  // Given a markdown item that somehow has a url and a capturing flag
  const it = item('markdown', { src: 'media/a.md', url: 'https://e/a.md', capturing: true });
  // When the rule is applied
  // Then the type's silence wins
  assert.deepEqual(captureControls(it), { spinner: false, redo: false });
});

test('an item being re-downloaded spins and hides the button', () => {
  // Given a captured page whose re-download is in flight
  const it = item('html', { src: 'media/p.html', url: 'https://e/p', capturing: true });
  // When the rule is applied
  // Then the spinner shows in place of the button
  assert.deepEqual(captureControls(it), { spinner: true, redo: false });
});

test('the scripts choice does not change what the rule shows', () => {
  // Given a captured page with the scripts box ticked, and one without
  const ticked = item('html', { src: 'media/p.html', url: 'https://e/p', scripts: true });
  const plain = item('html', { src: 'media/p.html', url: 'https://e/p' });
  // When the rule is applied to each
  // Then both offer the bar's controls identically — the tick is the checkbox's own state,
  // read from the item by the board, not a matter of what to show
  assert.deepEqual(captureControls(ticked), captureControls(plain));
});
