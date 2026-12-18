// Unit tests for the config values: the defaults CONFIG falls back to, and the reader that
// takes the four user-configurable ones off the inline JSON script the server splices into
// the document. The reader takes the document as a parameter, so every case is a fake with
// one element and no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG, DEFAULT_ZOOM_STEP, MOD_LABEL, readUserConfig } from './keys.js';

// A document carrying `text` in the config element, or none at all.
const doc = (text) => ({ getElementById: (id) => (id === 'pinboard-config' && text !== null ? { textContent: text } : null) });

test('the default zoom step is exactly the per-notch amount the board always zoomed', () => {
  // Given the old maths: exp(deltaY * 0.0015) at one notch of 100.
  const old = Math.exp(100 * 0.0015);

  // When the default step is compared to it.
  // Then they are equal to the last bit.
  assert.equal(DEFAULT_ZOOM_STEP, old);
});

test('with no config element every configurable value is its default', () => {
  // Given a document with no config element.
  // When it is read.
  const user = readUserConfig(doc(null));

  // Then nothing was configured.
  assert.deepEqual(user, {});
  // And CONFIG, built from such a document, holds the four defaults.
  assert.equal(CONFIG.zoomStep, DEFAULT_ZOOM_STEP);
  assert.equal(CONFIG.zoomDuration, 150);
  assert.equal(CONFIG.gridAngle, 35);
  assert.equal(CONFIG.interactModifier, 'alt');
});

test('a well-formed script yields each of its four values', () => {
  // Given a script naming all four keys (zoomStep as the multiplier the server sends).
  const text = JSON.stringify({ zoomStep: 1.05, zoomDuration: 400, gridAngle: 55, interactModifier: 'ctrl' });

  // When it is read.
  // Then each value comes through as the server validated it.
  assert.deepEqual(readUserConfig(doc(text)), { zoomStep: 1.05, zoomDuration: 400, gridAngle: 55, interactModifier: 'ctrl' });
});

test('a script with some keys yields only those', () => {
  // Given a script naming one key.
  // When it is read.
  // Then only that key is configured; the others are left to their defaults.
  assert.deepEqual(readUserConfig(doc('{"zoomStep": 3}')), { zoomStep: 3 });
});

test('a script that is not JSON yields nothing', () => {
  // Given a script whose text is not JSON.
  // When it is read.
  // Then nothing is configured and nothing throws.
  assert.deepEqual(readUserConfig(doc('{not json')), {});
});

test('a script holding a bare array yields nothing', () => {
  // Given a script whose JSON is not an object.
  // When it is read.
  // Then nothing is configured.
  assert.deepEqual(readUserConfig(doc('[1, 2]')), {});
});

test('a null script yields nothing', () => {
  // Given a script whose JSON is the bare word null.
  // When it is read.
  // Then nothing is configured and nothing throws.
  assert.deepEqual(readUserConfig(doc('null')), {});
});

for (const [text, why] of [
  ['{"zoomStep": 0.5}', 'below one, which would zoom the wrong way'],
  ['{"zoomStep": 1}', 'exactly one, which would do nothing'],
  ['{"zoomStep": 1.00001}', 'under a tenth of a percent, which the file does not accept'],
  ['{"zoomStep": 32.5}', 'above the camera ceiling'],
  ['{"zoomStep": "2"}', 'a string'],
  ['{"zoomStep": null}', 'null'],
]) {
  test(`a zoomStep that is ${why} is dropped`, () => {
    // Given a script whose zoomStep is not a usable multiplier.
    // When it is read.
    // Then the key is absent so CONFIG keeps the default.
    assert.equal('zoomStep' in readUserConfig(doc(text)), false);
  });
}

for (const [text, why] of [
  ['{"zoomDuration": -1}', 'negative'],
  ['{"zoomDuration": 150.5}', 'not a whole number'],
  ['{"zoomDuration": 9999}', 'longer than the glide is allowed'],
  ['{"zoomDuration": "150"}', 'a string'],
]) {
  test(`a zoomDuration that is ${why} is dropped`, () => {
    // Given a script whose zoomDuration is not a usable number of milliseconds.
    // When it is read.
    // Then the key is absent so CONFIG keeps the default.
    assert.equal('zoomDuration' in readUserConfig(doc(text)), false);
  });
}

test('a zoomDuration of zero is kept, since it lands the notch at once', () => {
  // Given a script whose zoomDuration is 0.
  // When it is read.
  // Then it is configured: 0 is a real setting, not a missing one.
  assert.deepEqual(readUserConfig(doc('{"zoomDuration": 0}')), { zoomDuration: 0 });
});

for (const [text, why] of [
  ['{"gridAngle": 0}', 'zero, which is an unrotated grid'],
  ['{"gridAngle": 90}', 'ninety, which is the unrotated grid again'],
  ['{"gridAngle": "45"}', 'a string'],
]) {
  test(`a gridAngle that is ${why} is dropped`, () => {
    // Given a script whose gridAngle is outside 1 to 89.
    // When it is read.
    // Then the key is absent so CONFIG keeps the default.
    assert.equal('gridAngle' in readUserConfig(doc(text)), false);
  });
}

for (const [word, label] of [['alt', 'Alt'], ['ctrl', 'Ctrl'], ['shift', 'Shift'], ['meta', 'Meta']]) {
  test(`an interactModifier of ${word} is kept`, () => {
    // Given a script naming one of the four modifiers.
    // When it is read.
    // Then it is configured, and a label exists for the help line to print.
    const user = readUserConfig(doc(JSON.stringify({ interactModifier: word })));
    assert.equal(user.interactModifier, word);
    assert.equal(MOD_LABEL[user.interactModifier], label);
  });
}

for (const [word, why] of [
  ['control', 'a synonym'],
  ['Alt', 'capitalised'],
  ['toString', 'an inherited property name'],
  ['constructor', 'an inherited property name'],
]) {
  test(`an interactModifier of "${word}" (${why}) is dropped`, () => {
    // Given a script whose interactModifier is not one of the four words.
    // When it is read.
    // Then the key is absent so CONFIG keeps the default.
    assert.equal('interactModifier' in readUserConfig(doc(JSON.stringify({ interactModifier: word }))), false);
  });
}

test('the reader tolerates a document that has no getElementById', () => {
  // Given something that is not a document.
  // When it is read.
  // Then nothing is configured and nothing throws.
  assert.deepEqual(readUserConfig({}), {});
  assert.deepEqual(readUserConfig(null), {});
  assert.deepEqual(readUserConfig(undefined), {});
});
