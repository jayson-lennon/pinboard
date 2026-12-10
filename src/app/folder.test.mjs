// Unit tests for the folder guard: the boot token, the first-folder adoption, the latch, and
// the one mismatch callback. No DOM and no clock — the guard is a pure little state machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFolderGuard } from './folder.js';

test('a page keeps the folder it booted with when the probe reports the same one', () => {
  // Given a page whose boot ping named folder A.
  const g = installFolderGuard({ token: 'a' });

  // When the probe reports A again.
  g.observe('a');

  // Then the page is not stale and still saves as A.
  assert.equal(g.stale(), false);
  assert.equal(g.token(), 'a');
});

test('a probe reporting another folder latches the page stale and fires the mismatch once', () => {
  // Given a page on folder A.
  let fired = 0;
  const g = installFolderGuard({ token: 'a', onMismatch: () => { fired++; } });

  // When the probe reports folder B.
  g.observe('b');

  // Then it is stale, names no folder to save with, and the callback ran once.
  assert.equal(g.stale(), true);
  assert.equal(g.token(), null);
  assert.equal(fired, 1);
});

test('a refused save makes a page on another folder stale', () => {
  // Given a page on folder A.
  let fired = 0;
  const g = installFolderGuard({ token: 'a', onMismatch: () => { fired++; } });

  // When a save is refused because the server serves folder B.
  g.refuse('b');

  // Then the page is stale, names no folder, and the reload was asked for once.
  assert.equal(g.stale(), true);
  assert.equal(g.token(), null);
  assert.equal(fired, 1);
});

test('after a mismatch later probes cannot un-stale the page, nor fire again', () => {
  // Given a stale page whose probe keeps reporting the other folder.
  let fired = 0;
  const g = installFolderGuard({ token: 'a', onMismatch: () => { fired++; } });
  g.observe('b');

  // When another probe reports B, then one reports A.
  g.observe('b');
  g.observe('a');

  // Then it is still stale, still nameless, and the callback never fired a second time.
  assert.equal(g.stale(), true);
  assert.equal(g.token(), null);
  assert.equal(fired, 1);
});

test('a page that booted without a folder adopts the first one a probe reports', () => {
  // Given a page whose boot ping did not answer.
  const g = installFolderGuard();
  assert.equal(g.token(), null);

  // When the first probe reports a folder.
  g.observe('a');

  // Then it adopts it and is not stale.
  assert.equal(g.token(), 'a');
  assert.equal(g.stale(), false);
});

test('a probe that carried no folder is ignored, not treated as a mismatch', () => {
  // Given a page on folder A.
  let fired = 0;
  const g = installFolderGuard({ token: 'a', onMismatch: () => { fired++; } });

  // When a probe answers without a folder header.
  g.observe(null);

  // Then nothing changed and the mismatch never fired.
  assert.equal(g.stale(), false);
  assert.equal(g.token(), 'a');
  assert.equal(fired, 0);
});

test('a refused save makes an unanchored page stale rather than adopting the server folder', () => {
  // Given a page whose boot ping never answered, so it has no folder yet.
  let fired = 0;
  const g = installFolderGuard({ onMismatch: () => { fired++; } });
  assert.equal(g.token(), null);

  // When its save is refused because the server serves another folder.
  g.refuse('b');

  // Then the page is stale and nameless: it must reload, never start saving as the folder it
  // was refused for.
  assert.equal(g.stale(), true);
  assert.equal(g.token(), null);
  assert.equal(fired, 1);
});
