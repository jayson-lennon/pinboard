// Unit tests for the PDF item's contract: its type, extensions, MIME rule, per-type
// fields, and purity at import. `mount` needs a DOM and the pdf.js viewer; it is
// covered by e2e/pdf.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeHighlight } from '../../core/state.js';
import * as pdf from './index.js';
import { pageKeyDelta } from './viewer.js';
import { themeFor, ZOTERO_DARK } from './viewer.js';

const F = (name, type = '') => ({ name, type });

// The on-disk key order the byte-identity fixtures pin: a PDF's own fields in this order.
const OWN_KEYS = ['page', 'highlights', 'color'];

// ---------- the contract ----------

test('the PDF type is named "pdf"', () => {
  // Given the pdf contract.
  // When reading its name.
  const name = pdf.type;

  // Then it is "pdf".
  assert.equal(name, 'pdf');
});

test('the PDF type owns the .pdf extension', () => {
  // Given the pdf contract.
  // When reading its extensions.
  const ext = pdf.extensions;

  // Then .pdf is the only one.
  assert.deepEqual(ext, ['pdf']);
});

test('mime claims a file the browser reports as application/pdf', () => {
  // Given a file reported as application/pdf.
  const file = F('scan', 'application/pdf');

  // When asking the pdf contract's mime rule.
  const claimed = pdf.mime(file);

  // Then it is claimed.
  assert.equal(claimed, true);
});

test('mime does not claim a file that is not a PDF by MIME type', () => {
  // Given a file reported as image/png.
  const file = F('pic', 'image/png');

  // When asking the pdf contract's mime rule.
  const claimed = pdf.mime(file);

  // Then it is not claimed.
  assert.equal(claimed, false);
});

test('mime tolerates a missing file', () => {
  // Given no file at all.
  // When asking the pdf contract's mime rule.
  const claimed = pdf.mime(undefined);

  // Then it claims nothing rather than throwing.
  assert.equal(claimed, false);
});

// ---------- normalize / serialize (pure; the highlight validator is handed in) ----------

test('normalize defaults a PDF with no page to page 1', () => {
  // Given a PDF item with no page field.
  const raw = { type: 'pdf' };

  // When normalising its own fields.
  const out = pdf.normalize(raw, normalizeHighlight);

  // Then the page is 1.
  assert.equal(out.page, 1);
});

test('normalize floors a fractional page number', () => {
  // Given a PDF item whose page is 2.9.
  const raw = { type: 'pdf', page: 2.9 };

  // When normalising.
  const out = pdf.normalize(raw, normalizeHighlight);

  // Then the page is 2.
  assert.equal(out.page, 2);
});

test('normalize clamps a page below 1 to 1', () => {
  // Given a PDF item whose page is 0.
  const raw = { type: 'pdf', page: 0 };

  // When normalising.
  const out = pdf.normalize(raw, normalizeHighlight);

  // Then the page is 1.
  assert.equal(out.page, 1);
});

test('normalize gives a PDF with no highlights an empty list', () => {
  // Given a PDF item with no highlights field.
  const raw = { type: 'pdf' };

  // When normalising.
  const out = pdf.normalize(raw, normalizeHighlight);

  // Then highlights is an empty array (v1 boards).
  assert.deepEqual(out.highlights, []);
});

const GOOD_HL = { id: 'hl_1', pageIndex: 0, rect: [0, 0, 10, 10], color: [255, 58, 48], quadPoints: [0, 0, 10, 0, 10, 10, 0, 10] };

test('normalize keeps a well-formed highlight and drops a malformed one', () => {
  // Given a PDF item with one well-formed and one malformed highlight (quadPoints not a multiple of 8).
  const raw = { type: 'pdf', highlights: [GOOD_HL, { id: 'hl_bad', rect: [0, 0, 1, 1], quadPoints: [1, 2, 3] }] };

  // When normalising.
  const out = pdf.normalize(raw, normalizeHighlight);

  // Then only the good one survives, with its id intact.
  assert.equal(out.highlights.length, 1);
  assert.equal(out.highlights[0].id, 'hl_1');
});

test('normalize emits the type fields in the on-disk order: page, highlights, then colour', () => {
  // Given a normalised PDF item.
  const out = pdf.normalize({ type: 'pdf', page: 3 }, normalizeHighlight);

  // When reading its keys.
  const keys = Object.keys(out);

  // Then page, then highlights, then color — the byte-identity test pins this order, and
  // the colour came last so a board saved before it existed keeps its shape.
  assert.deepEqual(keys, OWN_KEYS);
});

// ---------- the colour choice ----------

const JUNK_COLORS = ['sepia', 'Light', '', 7, null, undefined, {}, ['light']];

test('normalize defaults a PDF with no colour choice to inherit', () => {
  // Given a PDF item with no color field.
  const raw = { type: 'pdf' };

  // When normalising.
  const out = pdf.normalize(raw, normalizeHighlight);

  // Then it follows the board.
  assert.equal(out.color, 'inherit');
});

for (const c of ['light', 'dark']) {
  test(`normalize keeps a PDF's own ${c} choice`, () => {
    // Given a PDF item whose colour is forced.
    const raw = { type: 'pdf', color: c };

    // When normalising.
    const out = pdf.normalize(raw, normalizeHighlight);

    // Then the choice is kept verbatim.
    assert.equal(out.color, c);
  });
}

for (const c of JUNK_COLORS) {
  test(`normalize repairs a junk colour choice (${JSON.stringify(c) ?? String(c)}) to inherit`, () => {
    // Given a PDF item whose colour field is not one of the three words.
    const raw = { type: 'pdf', color: c };

    // When normalising.
    const out = pdf.normalize(raw, normalizeHighlight);

    // Then it loads as inherit, so the viewer is never handed a mode it does not know.
    assert.equal(out.color, 'inherit');
  });
}

test('serialize writes no color key for an inherit PDF, so an existing board stays byte-identical', () => {
  // Given a PDF item that follows the board.
  const item = { page: 1, highlights: [], color: 'inherit' };

  // When serialising its own fields.
  const out = pdf.serialize(item);

  // Then no color key is written.
  assert.deepEqual(out, { page: 1 });
});

for (const c of ['light', 'dark']) {
  test(`serialize writes a ${c} choice after page and highlights`, () => {
    // Given a PDF item on page 2 with one highlight and a forced colour.
    const hl = { id: 'hl_1', pageIndex: 1, quadPoints: [1, 2, 3, 4, 5, 6, 7, 8], rect: [1, 2, 3, 4], rotation: 0, outlines: [[1, 2, 3, 4]], color: [1, 2, 3], opacity: 0.5, thickness: 1, deleted: false };
    const item = { page: 2, highlights: [hl], color: c };

    // When serialising.
    const out = pdf.serialize(item);

    // Then the key is written, and it comes last of the type's own fields.
    assert.equal(out.color, c);
    assert.deepEqual(Object.keys(out), ['page', 'highlights', 'color']);
  });
}

test('serialize writes no color key for an item whose colour is missing or junk', () => {
  // Given items whose colour the model would never hold.
  const items = [{ page: 1 }, { page: 1, color: 'sepia' }];

  // When serialising each.
  const outs = items.map((it) => pdf.serialize(it));

  // Then neither grows a key.
  assert.deepEqual(outs, [{ page: 1 }, { page: 1 }]);
});

test('the colour cycle steps inherit → light → dark → inherit', () => {
  // Given the three choices in cycle order.
  const order = ['inherit', 'light', 'dark', 'inherit'];

  // When each is stepped once.
  const stepped = order.map((c) => pdf.nextColor(c));

  // Then each lands on the next, and the last wraps to the first: from inherit one click
  // gives the light page.
  assert.deepEqual(stepped, ['light', 'dark', 'inherit', 'light']);
});

test('the colour cycle steps an unknown value to light, as it would inherit', () => {
  // Given a value the model never holds.
  // When stepping it.
  const next = pdf.nextColor('sepia');

  // Then it reads as inherit.
  assert.equal(next, 'light');
});

// ---------- the resolved mode: the item's choice over the board's ----------

const MODE_CASES = [
  ['inherit', 'light', 'light'], ['inherit', 'dark', 'dark'],
  ['light', 'light', 'light'], ['light', 'dark', 'light'],
  ['dark', 'light', 'dark'], ['dark', 'dark', 'dark'],
];

for (const [item, board, want] of MODE_CASES) {
  test(`a ${item} PDF on a ${board} board is painted ${want}`, () => {
    // Given a PDF's colour choice and the board's resolved mode.
    // When the mode is resolved.
    const mode = pdf.resolveMode(item, board);

    // Then a forced choice wins, and inherit takes the board's.
    assert.equal(mode, want);
  });
}

test('an inherit PDF on a board whose mode is unknown is painted dark, as the board itself resolves', () => {
  // Given an inherit PDF and no usable board mode.
  // When the mode is resolved.
  const mode = pdf.resolveMode('inherit', undefined);

  // Then it is dark, the board's own default.
  assert.equal(mode, 'dark');
});

test('serialize writes page and omits highlights when there are none', () => {
  // Given a PDF item on page 2 with no highlights.
  const item = { page: 2, highlights: [] };

  // When serialising its own fields.
  const out = pdf.serialize(item);

  // Then only page is written, so v1-shaped boards stay v1-shaped.
  assert.deepEqual(out, { page: 2 });
});

test('serialize writes every persisted highlight field', () => {
  // Given a PDF item with one highlight carrying every field.
  const hl = { id: 'hl_1', pageIndex: 1, quadPoints: [1, 2, 3, 4, 5, 6, 7, 8], rect: [1, 2, 3, 4], rotation: 0, outlines: [[1, 2, 3, 4]], color: [1, 2, 3], opacity: 0.5, thickness: 1, deleted: false };
  const item = { page: 1, highlights: [hl] };

  // When serialising.
  const out = pdf.serialize(item);

  // Then every field is written exactly once, in the stored shape.
  assert.deepEqual(out.highlights, [hl]);
  assert.equal(out.page, 1);
});

test('serialize defaults a missing page to 1', () => {
  // Given a PDF item with no page.
  // When serialising.
  const out = pdf.serialize({});

  // Then page is 1.
  assert.equal(out.page, 1);
});

// ---------- defaults / initialSize ----------

test('a new PDF starts on page 1 with no highlights', () => {
  // Given a freshly created PDF item.
  // When reading its defaults.
  const d = pdf.defaults();

  // Then page is 1 and highlights is empty.
  assert.deepEqual(d, { page: 1, highlights: [] });
});

test('initialSize is a function (it needs pdf.js in the browser; e2e covers it)', () => {
  // Given the pdf contract.
  // When checking initialSize.
  const kind = typeof pdf.initialSize;

  // Then it is callable.
  assert.equal(kind, 'function');
});

// ---------- the page keys ----------
// They are the item's own and land inside the iframe's document, where the bridge handles
// them; the contract itself exports nothing to the key table. pageKeyDelta is the pure
// decision: which keypresses are page keys, and which way they go.

test('the PDF type exports no key table entries', () => {
  // Given the PDF contract.
  // When its keys export is read.
  // Then there is none.
  assert.equal(pdf.keys, undefined);
});

test('Ctrl+PageDown is the next page', () => {
  // Given a Ctrl+PageDown keypress
  // When it is read as a page key
  // Then it advances one page
  assert.equal(pageKeyDelta({ key: 'PageDown', ctrlKey: true }), 1);
});

test('Ctrl+PageUp is the previous page', () => {
  // Given a Ctrl+PageUp keypress
  // When it is read as a page key
  // Then it goes back one page
  assert.equal(pageKeyDelta({ key: 'PageUp', ctrlKey: true }), -1);
});

test('PageDown without Ctrl is not a page key', () => {
  // Given a bare PageDown
  // When it is read as a page key
  // Then it is not one — the viewer scrolls with it
  assert.equal(pageKeyDelta({ key: 'PageDown', ctrlKey: false }), 0);
});

test('Ctrl+Shift+PageDown is not a page key', () => {
  // Given the chord with Shift held
  // When it is read as a page key
  // Then it is not one
  assert.equal(pageKeyDelta({ key: 'PageDown', ctrlKey: true, shiftKey: true }), 0);
});

test('an unrelated key with Ctrl is not a page key', () => {
  // Given Ctrl+A
  // When it is read as a page key
  // Then it is not one
  assert.equal(pageKeyDelta({ key: 'a', ctrlKey: true }), 0);
});
