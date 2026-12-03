// The interact enum's pure half: the predicate and the transition table, over every cell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Interact, isInteracted, isSticky, next } from './interact.js';

const { NONE, INTERACT, STICKY } = Interact;
const STATES = [NONE, INTERACT, STICKY];

// ---------- isInteracted / isSticky ----------

test('isInteracted is true for INTERACT and INTERACT_STICKY and false for NONE', () => {
  // Given the three variants
  // When each is tested
  // Then both interacted variants pass and NONE does not
  assert.equal(isInteracted(INTERACT), true);
  assert.equal(isInteracted(STICKY), true);
  assert.equal(isInteracted(NONE), false);
});

test('isInteracted treats an undefined state as NONE', () => {
  // Given no state at all
  // When it is tested
  // Then it is not interacted — an item never interacted has no entry
  assert.equal(isInteracted(undefined), false);
});

test('isSticky is true for INTERACT_STICKY only', () => {
  // Given the three variants
  // When each is tested
  // Then only the sticky variant passes
  assert.equal(isSticky(STICKY), true);
  assert.equal(isSticky(INTERACT), false);
  assert.equal(isSticky(NONE), false);
});

// ---------- next: dblclick ----------

test('a double-click makes a NONE item sticky', () => {
  // Given an item that is not interacted
  // When it is double-clicked
  // Then it is INTERACT_STICKY
  assert.equal(next(NONE, 'dblclick'), STICKY);
});

test('a double-click promotes an Alt-hovered item to sticky', () => {
  // Given an item in INTERACT under Alt
  // When it is double-clicked
  // Then it is INTERACT_STICKY — the gesture that persists wins
  assert.equal(next(INTERACT, 'dblclick'), STICKY);
});

test('a second double-click on a sticky item drops interact', () => {
  // Given an item that is INTERACT_STICKY
  // When it is double-clicked again
  // Then it is NONE — double-click toggles
  assert.equal(next(STICKY, 'dblclick'), NONE);
});

// ---------- next: alt-over ----------

test('Alt over a NONE item enters INTERACT', () => {
  // Given an item that is not interacted
  // When Alt is held and the pointer is over it
  // Then it is INTERACT
  assert.equal(next(NONE, 'alt-over'), INTERACT);
});

test('Alt over a sticky item leaves it sticky', () => {
  // Given an item that is INTERACT_STICKY
  // When Alt is held and the pointer is over it
  // Then it is still INTERACT_STICKY — already interacted, nothing to promote
  assert.equal(next(STICKY, 'alt-over'), STICKY);
});

// ---------- next: alt-up (the user's rule, verbatim) ----------

test('Alt released drops INTERACT to NONE', () => {
  // Given an item in INTERACT (Alt was what put it there)
  // When Alt is released
  // Then it is NONE — "alt released && interact -> none"
  assert.equal(next(INTERACT, 'alt-up'), NONE);
});

test('Alt released leaves INTERACT_STICKY untouched', () => {
  // Given an item that is INTERACT_STICKY
  // When Alt is released
  // Then it is still INTERACT_STICKY — "alt released && interact_sticky -> do nothing"
  assert.equal(next(STICKY, 'alt-up'), STICKY);
});

test('Alt released over a NONE item changes nothing', () => {
  // Given an item that is not interacted
  // When Alt is released
  // Then it is NONE
  assert.equal(next(NONE, 'alt-up'), NONE);
});

// ---------- next: pointer-leave ----------

test('the pointer leaving an INTERACT item drops it', () => {
  // Given an item in INTERACT under Alt
  // When the pointer leaves it
  // Then it is NONE — the hover is over
  assert.equal(next(INTERACT, 'pointer-leave'), NONE);
});

test('the pointer leaving a sticky item leaves it sticky', () => {
  // Given an item that is INTERACT_STICKY
  // When the pointer leaves it
  // Then it is still INTERACT_STICKY — sticky does not follow the pointer
  assert.equal(next(STICKY, 'pointer-leave'), STICKY);
});

// ---------- next: escape / clear ----------

test('Escape drops INTERACT', () => {
  // Given an item in INTERACT
  // When Escape is pressed and the item did not handle it
  // Then it is NONE
  assert.equal(next(INTERACT, 'escape'), NONE);
});

test('Escape drops INTERACT_STICKY', () => {
  // Given an item that is INTERACT_STICKY
  // When Escape is pressed and the item did not handle it
  // Then it is NONE — Escape is the reliable way out, whatever the variant
  assert.equal(next(STICKY, 'escape'), NONE);
});

test('a clear (click away, tab switch) drops both interacted variants', () => {
  // Given each interacted variant
  // When the board clears
  // Then each is NONE
  assert.equal(next(INTERACT, 'clear'), NONE);
  assert.equal(next(STICKY, 'clear'), NONE);
});

// ---------- the unchanged diagonal ----------

test('every gesture leaves a NONE item NONE except dblclick and alt-over', () => {
  // Given an item that is not interacted
  // When each gesture that does not enter interact is applied
  // Then the state is unchanged
  for (const g of ['alt-up', 'pointer-leave', 'escape', 'clear']) {
    assert.equal(next(NONE, g), NONE, g);
  }
});

test('an unknown gesture changes nothing', () => {
  // Given each variant
  // When a gesture the table does not know is applied
  // Then the state is unchanged — never a crash, never a guess
  for (const s of STATES) assert.equal(next(s, 'nonsense'), s);
});

test('a null state reads as NONE', () => {
  // Given no state
  // When a gesture is applied
  // Then it behaves as NONE would — an item with no entry is not interacted
  assert.equal(next(null, 'alt-over'), INTERACT);
  assert.equal(next(null, 'escape'), NONE);
});
