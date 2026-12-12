// Label items: created on the board (never imported), edited in place, resized like a text
// object, formatted from a mini toolbar, and persisted in board.json.
import { test, expect, selectItem, interactItem, dropFiles, waitForSavedBoard } from './fixture.mjs';
import { readFileSync } from 'node:fs';

// A label item as the app writes it. `extra` overrides any field.
const NOTE = (extra = {}) => ({
  id: 'n1', type: 'label', src: '', x: 100, y: 100, w: 320, h: 48, rotation: 0,
  text: 'Hello', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false, ...extra,
});

const seedLabel = (pinboard, extra = {}, board = {}) => pinboard.seedBoard([{ name: 'T', items: [NOTE(extra)] }], board);

// The live label item from the model, through the app's one test hook.
const label = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items[0];
  const { text, color, fontSize, font, bold, italic, x, y, w, h, rotation, src, type } = it;
  return { text, color, fontSize, font, bold, italic, x, y, w, h, rotation, src, type };
});
const wrapper = (page) => page.locator('.item[data-id="n1"]');
const input = (page) => page.locator('.item[data-id="n1"] .item-label-input');
// The text layer (not the wrapper: it also holds the invisible measuring probe's copy).
const textEl = (page) => page.locator('.item[data-id="n1"] .item-label-layer');
const mode = (page) => page.evaluate(() => (document.getElementById('app').dataset.mode ?? '').toUpperCase());
const activeTool = (page) => page.evaluate(() => document.querySelector('.tool-btn.active')?.dataset.tool ?? null);

async function openWithLabel(page, pinboard, extra, board) {
  seedLabel(pinboard, extra, board);
  await pinboard.openPage();
  await expect(wrapper(page)).toHaveCount(1);
}

// Double-click the label's shield (the board's INTERACT gesture).
async function dblclickLabel(page) {
  await wrapper(page).locator('.item-shield').dblclick({ force: true, position: { x: 20, y: 20 } });
}

// Click empty board, well away from the seeded label (100..420 × 100..148).
async function clickAway(page) {
  await page.mouse.click(900, 650);
}

// The screen point of a grip: the centre of its box. For a corner grip the centre IS the
// corner, so a drag from here resizes. (A rotation zone is also centred on the corner, under the
// grip — see ringPoint below for where a rotate drag has to press.)
async function gripPoint(page, name) {
  const box = await page.locator(`.item[data-id="n1"] .handle[data-handle="${name}"]`).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// A point in a rotation zone's live ring, on the diagonal just OUTSIDE the SE corner. Both the
// zone and the grip are circles centred ON the corner, the grip is painted over the zone's
// centre, so the ring that rotates is (grip radius .. zone radius) from the corner. On a short
// label the clamp shrinks both, so the midpoint of the two radii is computed from the live
// boxes rather than assumed: half-way along the diagonal is always inside the ring.
async function ringPoint(page, corner = 'se') {
  const zone = await page.locator(`.item[data-id="n1"] .handle[data-handle="rotate-${corner}"]`).boundingBox();
  const grip = await page.locator(`.item[data-id="n1"] .handle[data-handle="${corner}"]`).boundingBox();
  const reach = (zone.width + grip.width) / 4;          // midway between the two radii
  const d = reach * Math.SQRT1_2;                        // that distance, on the diagonal
  const cx = zone.x + zone.width / 2, cy = zone.y + zone.height / 2;
  return { x: cx + d, y: cy + d };
}

async function dragMouse(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

// ---------- editing ----------

test('a label renders its text and is not editing', async ({ page, pinboard }) => {
  // Given a board holding one label with the text "Hello".
  await openWithLabel(page, pinboard);

  // When the page has loaded.
  const shown = await textEl(page).textContent();

  // Then the text is on the board and no editor is open.
  expect(shown).toBe('Hello');
  await expect(input(page)).toHaveCount(0);
});

test('an empty label shows a placeholder and an empty text in the model', async ({ page, pinboard }) => {
  // Given a board holding one label with no text.
  await openWithLabel(page, pinboard, { text: '' });

  // When reading what is shown and what is stored.
  const shown = await textEl(page).textContent();
  const stored = (await label(page)).text;

  // Then the placeholder is on the board and the model's text is empty.
  expect(shown).toBe('Type a label');
  expect(stored).toBe('');
});

test('double-clicking a label opens an editor and enters INTERACT', async ({ page, pinboard }) => {
  // Given a board holding one label.
  await openWithLabel(page, pinboard);

  // When double-clicking the label.
  await dblclickLabel(page);

  // Then an editor is open, the item is interacted, and the badge reads INTERACT.
  await expect(input(page)).toHaveCount(1);
  await expect(wrapper(page)).toHaveClass(/\binteract\b/);
  expect(await mode(page)).toBe('INTERACT');
});

test('typing in the editor writes the text into the model', async ({ page, pinboard }) => {
  // Given a label open for editing.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('');

  // When typing "hello".
  await page.keyboard.type('hello');

  // Then the model's text is "hello".
  expect((await label(page)).text).toBe('hello');
  // And the editor shows it.
  await expect(input(page)).toHaveValue('hello');
});

test('Backspace in the editor deletes a character and keeps the label', async ({ page, pinboard }) => {
  // Given a label open for editing with "hello" in it
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('hello');
  // When Backspace is pressed
  await page.keyboard.press('Backspace');
  // Then a character is gone and the label is still on the board — the item owns the keyboard
  await expect(input(page)).toHaveValue('hell');
  await expect(wrapper(page)).toHaveCount(1);
});

test('clicking empty board leaves the editor and keeps the text', async ({ page, pinboard }) => {
  // Given a label open for editing with new text typed.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('kept');

  // When clicking empty board.
  await clickAway(page);

  // Then the editor is closed, the text is kept, and the badge reads BOARD.
  await expect(input(page)).toHaveCount(0);
  expect((await label(page)).text).toBe('kept');
  expect(await mode(page)).toBe('BOARD');
});

test('Escape leaves the editor and keeps the label selected', async ({ page, pinboard }) => {
  // Given a label open for editing with new text typed.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('after escape');

  // When pressing Escape.
  await page.keyboard.press('Escape');

  // Then the editor is closed, the label is still selected, and the text is kept.
  await expect(input(page)).toHaveCount(0);
  await expect(wrapper(page)).toHaveClass(/\bselected\b/);
  expect((await label(page)).text).toBe('after escape');
  expect(await mode(page)).toBe('BOARD');
});

test('Ctrl+Enter leaves the editor and keeps the label selected', async ({ page, pinboard }) => {
  // Given a label open for editing with new text typed.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('submitted');

  // When pressing Ctrl+Enter.
  await page.keyboard.press('Control+Enter');

  // Then the editor is closed, the label is selected, and the board has the keyboard back.
  await expect(input(page)).toHaveCount(0);
  await expect(wrapper(page)).not.toHaveClass(/\binteract\b/);
  await expect(wrapper(page)).toHaveClass(/\bselected\b/);
  expect(await mode(page)).toBe('BOARD');
  // And the typed text is kept and shown.
  expect((await label(page)).text).toBe('submitted');
  await expect(textEl(page)).toHaveText('submitted');
});

test('Ctrl+Enter pressed on the mini toolbar also leaves the editor', async ({ page, pinboard }) => {
  // Given an interacted label whose bold control has focus (the textarea no longer has it).
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('bold now');
  await tb(page).locator('.text-tb-bold').click();

  // When pressing Ctrl+Enter with the toolbar's button holding the keyboard.
  await page.keyboard.press('Control+Enter');

  // Then the editor is closed and the label stays selected with the text it had.
  await expect(input(page)).toHaveCount(0);
  await expect(wrapper(page)).toHaveClass(/\bselected\b/);
  expect((await label(page)).text).toBe('bold now');
});

test('a plain Enter types a newline and leaves the editor open', async ({ page, pinboard }) => {
  // Given a label open for editing holding "one".
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('one');

  // When pressing Enter, then typing "two".
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');

  // Then the newline is in the text and the editor is still open.
  await expect(input(page)).toHaveValue('one\ntwo');
  expect((await label(page)).text).toBe('one\ntwo');
  await expect(wrapper(page)).toHaveClass(/\binteract\b/);
});

test('the board keys act on a label the moment Ctrl+Enter submits it', async ({ page, pinboard }) => {
  // Given a label submitted with Ctrl+Enter.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('gone');
  await page.keyboard.press('Control+Enter');
  await expect(wrapper(page)).toHaveClass(/\bselected\b/);

  // When pressing Delete.
  await page.keyboard.press('Delete');

  // Then the label is gone, because it stayed selected for the board's own keys.
  await expect(wrapper(page)).toHaveCount(0);
});

test('a single click drags a label without opening an editor', async ({ page, pinboard }) => {
  // Given a board holding one label at (100, 100).
  await openWithLabel(page, pinboard);

  // When dragging the label by its shield 50px right and 20px down.
  await dragMouse(page, { x: 150, y: 120 }, { x: 200, y: 140 });

  // Then the label moved and no editor opened.
  const n = await label(page);
  expect(Math.round(n.x)).toBe(150);
  expect(Math.round(n.y)).toBe(120);
  await expect(input(page)).toHaveCount(0);
});

test('undo after an editing session restores the previous text', async ({ page, pinboard }) => {
  // Given a label whose text was "Hello" and was edited to "changed", editing closed.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('changed');
  await clickAway(page);

  // When pressing Ctrl+Z.
  await page.keyboard.press('Control+z');

  // Then the model's text is "Hello" again and the board shows it.
  expect((await label(page)).text).toBe('Hello');
  await expect(textEl(page)).toHaveText('Hello');
});

test('redo after undoing an editing session restores the edited text', async ({ page, pinboard }) => {
  // Given an editing session undone.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('changed');
  await clickAway(page);
  await page.keyboard.press('Control+z');

  // When pressing Ctrl+Shift+Z.
  await page.keyboard.press('Control+Shift+z');

  // Then the model's text is "changed" again.
  expect((await label(page)).text).toBe('changed');
  // And the label shows it.
  await expect(textEl(page)).toHaveText('changed');
});

test('one editing session is one history entry', async ({ page, pinboard }) => {
  // Given a label edited over several input events.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('');
  await page.keyboard.type('abc');
  await page.keyboard.type('def');
  await clickAway(page);

  // When reading the history's size.
  const size = await page.evaluate(() => document.getElementById('app').__pinboard.store.history.stack.length);

  // Then exactly one entry was recorded for the whole session.
  expect(size).toBe(1);
});

test('keys typed in the editor never switch tools', async ({ page, pinboard }) => {
  // Given a label open for editing with the select tool active.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);

  // When typing the tool letters.
  await page.keyboard.type('vpetlar');

  // Then the text holds them and the select tool is still active.
  expect((await label(page)).text).toBe('Hellovpetlar');
  expect(await activeTool(page)).toBe('select');
});

test('the box grows to fit the text typed', async ({ page, pinboard }) => {
  // Given a label open for editing whose box is one line tall.
  await openWithLabel(page, pinboard, { w: 120, text: 'one' });
  await dblclickLabel(page);
  const before = (await label(page)).h;

  // When typing enough to wrap to several lines.
  await input(page).fill('one two three four five six seven eight nine ten eleven twelve');

  // Then the box is taller than before and the wrapper's height follows the model.
  const after = (await label(page)).h;
  expect(after).toBeGreaterThan(before);
  expect(await page.evaluate(() => document.querySelector('.item[data-id="n1"]').style.height)).toBe(`${after}px`);
});

// ---------- corner grips: font and box scale together ----------

test('dragging a corner grip scales the font with the box', async ({ page, pinboard }) => {
  // Given a selected label 320 wide at 16px.
  await openWithLabel(page, pinboard, { w: 320, h: 48, fontSize: 16 });
  await selectItem(page, 'n1');
  const from = await gripPoint(page, 'se');

  // When dragging the south-east grip 160px further out.
  await dragMouse(page, from, { x: from.x + 160, y: from.y + 24 });

  // Then the box grew, the font grew by the same factor as the width, and the ratio is kept.
  const n = await label(page);
  const k = n.w / 320;
  expect(k).toBeGreaterThan(1.3);
  expect(n.fontSize / 16).toBeCloseTo(k, 0);
  expect(n.h / n.w).toBeCloseTo(48 / 320, 0);
  // And the rendered box and font are the scaled ones.
  const r = await box(page);
  expect(r.w / 320).toBeCloseTo(k, 0);
  expect(r.fontSize / 16).toBeCloseTo(k, 0);
});

test('the re-flowed height wins over the proportional one after a corner drag', async ({ page, pinboard }) => {
  // Given a selected label with one line of text whose stored box is taller than the text needs.
  await openWithLabel(page, pinboard, { w: 320, h: 200, fontSize: 16, text: 'one line' });
  await selectItem(page, 'n1');
  const from = await gripPoint(page, 'se');

  // When dragging the south-east grip 80px wider.
  await dragMouse(page, from, { x: from.x + 80, y: from.y + 50 });

  // Then the height is the text's own height at the new size, not the proportional one.
  const n = await label(page);
  expect(n.h).toBeLessThan(120);
  expect(await page.evaluate(() => document.querySelector('.item[data-id="n1"] .item-label-layer').style.fontSize)).toBe(`${n.fontSize}px`);
});

test('undo after a corner drag restores the box and the font together', async ({ page, pinboard }) => {
  // Given a label that was corner-dragged wider.
  await openWithLabel(page, pinboard, { w: 320, h: 48, fontSize: 16 });
  await selectItem(page, 'n1');
  const from = await gripPoint(page, 'se');
  await dragMouse(page, from, { x: from.x + 120, y: from.y + 18 });

  // When pressing Ctrl+Z.
  await page.keyboard.press('Control+z');

  // Then width, height and font size are back to the seeded values.
  const n = await label(page);
  expect(n.w).toBeCloseTo(320, 0);
  expect(n.fontSize).toBeCloseTo(16, 1);
  // And the rendered box and font are the originals (the height is the text's measured one).
  const r = await box(page);
  expect(r.w).toBeCloseTo(320, 0);
  expect(r.fontSize).toBeCloseTo(16, 1);
});

test('dragging just outside a corner rotates a label', async ({ page, pinboard }) => {
  // Given a selected label.
  await openWithLabel(page, pinboard);
  await selectItem(page, 'n1');
  const from = await ringPoint(page, 'se');

  // When the zone is dragged DOWN by 80px: the SE corner is below-right of the label's centre,
  // so pulling it straight down swings it a long way around the centre.
  await dragMouse(page, from, { x: from.x + 10, y: from.y + 80 });

  // Then the label's rotation changed.
  expect(Math.abs((await label(page)).rotation)).toBeGreaterThan(10);
  // And the wrapper is rendered rotated.
  expect(await wrapper(page).evaluate((el) => el.style.transform)).toMatch(/rotate\(/);
});

// ---------- the right-edge grip: width only, the text re-wraps ----------

test('dragging the right-edge grip widens the label and the text re-wraps to fewer lines', async ({ page, pinboard }) => {
  // Given a selected label 120 wide whose text wraps to several lines.
  await openWithLabel(page, pinboard, { w: 120, h: 48, fontSize: 16, text: 'one two three four five six seven eight' });
  await selectItem(page, 'n1');
  const tall = (await label(page)).h;
  const from = await gripPoint(page, 'e');

  // When dragging the right-edge grip 300px further right.
  await dragMouse(page, from, { x: from.x + 300, y: from.y });

  // Then the width grew, the font and the left edge are untouched, and the box is shorter.
  const n = await label(page);
  expect(n.w).toBeGreaterThan(380);
  expect(n.fontSize).toBe(16);
  expect(n.x).toBe(100);
  expect(n.y).toBe(100);
  expect(n.h).toBeLessThan(tall);
  // And the rendered box is wider and shorter at the same font.
  const r = await box(page);
  expect(r.w).toBeGreaterThan(380);
  expect(r.h).toBeLessThan(tall);
  expect(r.fontSize).toBe(16);
});

test('undo after an edge drag restores the width', async ({ page, pinboard }) => {
  // Given a label that was edge-dragged wider.
  await openWithLabel(page, pinboard, { w: 120, h: 48, text: 'one two three' });
  await selectItem(page, 'n1');
  const from = await gripPoint(page, 'e');
  await dragMouse(page, from, { x: from.x + 200, y: from.y });

  // When pressing Ctrl+Z.
  await page.keyboard.press('Control+z');

  // Then the width is back to 120.
  expect((await label(page)).w).toBeCloseTo(120, 0);
  // And the rendered box is narrow again.
  expect((await box(page)).w).toBeCloseTo(120, 0);
});

test('the right-edge grip on a rotated label widens it without moving its left edge', async ({ page, pinboard }) => {
  // Given a selected label rotated 45 degrees.
  await openWithLabel(page, pinboard, { rotation: 45, text: 'one two three four five six seven eight nine ten eleven twelve', w: 120 });
  await selectItem(page, 'n1');
  const before = await label(page);
  // The top-left corner in board space, from the model (translate + rotate about the centre).
  const corner = (b) => { const a = (b.rotation * Math.PI) / 180; const cx = b.x + b.w / 2, cy = b.y + b.h / 2; return { x: cx + (-b.w / 2) * Math.cos(a) - (-b.h / 2) * Math.sin(a), y: cy + (-b.w / 2) * Math.sin(a) + (-b.h / 2) * Math.cos(a) }; };
  const L0 = corner(before);
  const from = await gripPoint(page, 'e');

  // When dragging the grip along the rotated right edge's normal (down-right at 45 degrees).
  await dragMouse(page, from, { x: from.x + 100, y: from.y + 100 });

  // Then the width grew, the rotation is still 45, and the top-left corner has not moved —
  // even though the text re-wrapped onto fewer lines and the height SHRANK with it (a true
  // layout height, never the rotated screen box, which would only ever grow).
  const after = await label(page);
  expect(after.w).toBeGreaterThan(before.w + 100);
  expect(after.rotation).toBe(45);
  expect(after.h).toBeLessThan(before.h);
  const L1 = corner(after);
  expect(Math.hypot(L1.x - L0.x, L1.y - L0.y)).toBeLessThan(0.01);
});

// An image dropped onto the board: the other item to compare a label against. Returns its id.
async function dropImage(page) {
  await dropFiles(page, [{ name: 'checker.png', mimeType: 'image/png', buffer: readFileSync(new URL('../test/fixtures/checker.png', import.meta.url)) }], { x: 900, y: 600 });
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.some((i) => i.type === 'image'), null, { timeout: 10000 });
  return page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'image').id);
}

test('a label has the right-edge grip and an image does not', async ({ page, pinboard }) => {
  // Given a board holding a label and a dropped image, with the image selected.
  await openWithLabel(page, pinboard);
  const img = await dropImage(page);
  await selectItem(page, img);

  // When reading the grips on the image, then selecting the label and reading its grips.
  const imgGrips = await page.locator(`.item[data-id="${img}"] .handle`).evaluateAll((els) => els.map((e) => e.dataset.handle).sort());
  await interactItem(page, 'n1');
  const labelGrips = await page.locator('.item[data-id="n1"] .handle').evaluateAll((els) => els.map((e) => e.dataset.handle).sort());

  // Then only the label carries the edge grip; both carry four rotation zones under four grips.
  expect(imgGrips).toEqual(['ne', 'nw', 'rotate-ne', 'rotate-nw', 'rotate-se', 'rotate-sw', 'se', 'sw']);
  expect(labelGrips).toEqual(['e', 'ne', 'nw', 'rotate-ne', 'rotate-nw', 'rotate-se', 'rotate-sw', 'se', 'sw']);
});

// ---------- the mini toolbar ----------

// The toolbar lives in #floating (the chrome band, above strokes), tagged with its label's id.
const tb = (page) => page.locator('#floating .text-toolbar[data-for="n1"]');
// The rendered box and font, read off the screen: the wrapper's inline size is what the board
// paints, and the layer's inline font is what the text is set in.
// The label's LIVE text element: the textarea while the label is editing (interacted), the
// static layer otherwise. The on-screen text is whichever of the two is up, so every style
// assertion reads this — a label arranged through INTERACT shows its textarea, not the layer.
const box = (page) => page.evaluate(() => {
  const w = document.querySelector('.item[data-id="n1"]');
  const l = w.querySelector('.item-label-input') ?? w.querySelector('.item-label-layer');
  return { w: parseFloat(w.style.width), h: parseFloat(w.style.height), fontSize: parseFloat(l.style.fontSize) };
});
const layerStyle = (page, prop) => page.evaluate((p) => { const w = document.querySelector('.item[data-id="n1"]'); return (w.querySelector('.item-label-input') ?? w.querySelector('.item-label-layer')).style[p]; }, prop);

test('the mini toolbar appears only while a label is interacted', async ({ page, pinboard }) => {
  // Given a board holding one label, nothing interacted.
  await openWithLabel(page, pinboard);
  await expect(tb(page)).toHaveCount(0);

  // When the label is double-clicked into INTERACT, then empty board is clicked.
  await interactItem(page, 'n1');
  await expect(tb(page)).toHaveCount(1);
  await clickAway(page);

  // Then the toolbar went away with INTERACT — every bar is keyed to isInteracted().
  await expect(tb(page)).toHaveCount(0);
});

test('a merely selected label shows no mini toolbar', async ({ page, pinboard }) => {
  // Given a board holding one label
  await openWithLabel(page, pinboard);
  // When the label is single-clicked (selected, shield still up)
  await selectItem(page, 'n1');
  // Then there is no toolbar — selection is for positioning and deletion, never for chrome
  await expect(page.locator('.item[data-id="n1"]')).toHaveClass(/\bselected\b/);
  await expect(tb(page)).toHaveCount(0);
});

test('holding Alt over a label shows its mini toolbar', async ({ page, pinboard }) => {
  // Given a board holding one label
  await openWithLabel(page, pinboard);
  const box = await wrapper(page).boundingBox();
  // When Alt is held and the pointer moves over the label
  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // Then the toolbar is up — INTERACT is INTERACT, however it was entered
  await expect(wrapper(page)).toHaveClass(/\binteract\b/);
  await expect(tb(page)).toHaveCount(1);
  await page.keyboard.up('Alt');
});

test('with Alt held, moving from the label onto its mini toolbar keeps the label in INTERACT', async ({ page, pinboard }) => {
  // Given a label in INTERACT under a held Alt, its toolbar up, nothing selected
  await openWithLabel(page, pinboard);
  await page.mouse.click(900, 650);
  await expect(page.locator('.item.selected')).toHaveCount(0);
  const box = await wrapper(page).boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(tb(page)).toHaveCount(1);
  // When the pointer moves up onto the toolbar — outside the label's box, in the chrome layer
  const bar = await tb(page).boundingBox();
  expect(bar.y + bar.height).toBeLessThanOrEqual(box.y + 1);
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  // Then the label is still in INTERACT and the toolbar is still up: the toolbar is part of
  // the label's hit area (the live union of the item box and the bar's box)
  await expect(wrapper(page)).toHaveClass(/\binteract\b/);
  await expect(tb(page)).toHaveCount(1);
  // And moving off both — onto empty board — drops it
  await page.mouse.move(900, 650);
  await expect(wrapper(page)).not.toHaveClass(/\binteract\b/);
  await expect(tb(page)).toHaveCount(0);
  await page.keyboard.up('Alt');
});

test('with Alt held over a label, a press reaches its textarea: the board neither selects nor drags the label', async ({ page, pinboard }) => {
  // Given a label, nothing selected, Alt held with the pointer over it (so it is interacted)
  await openWithLabel(page, pinboard);
  await page.mouse.click(900, 650);
  await expect(page.locator('.item.selected')).toHaveCount(0);
  const before = await wrapper(page).boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(before.x + 40, before.y + before.height / 2);   // inside the measured box
  await expect(wrapper(page)).toHaveClass(/\binteract\b/);
  // When the label is pressed and dragged across its text — a content gesture on an interacted item
  await page.mouse.down();
  await page.mouse.move(before.x + 200, before.y + before.height / 2, { steps: 4 });
  await page.mouse.up();
  // Then the label has not moved and was not selected: the press was the content's
  const after = await wrapper(page).boundingBox();
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);
  await expect(wrapper(page)).not.toHaveClass(/\bselected\b/);
  await expect(wrapper(page)).toHaveClass(/\binteract\b/);
  await page.keyboard.up('Alt');
});

test('releasing Alt over a label hides its mini toolbar', async ({ page, pinboard }) => {
  // Given a label in INTERACT under a held Alt, its toolbar up
  await openWithLabel(page, pinboard);
  const box = await wrapper(page).boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(tb(page)).toHaveCount(1);
  // When Alt is released
  await page.keyboard.up('Alt');
  // Then the toolbar is gone with the hover — the label was INTERACT, not sticky
  await expect(tb(page)).toHaveCount(0);
  await expect(wrapper(page)).not.toHaveClass(/\binteract\b/);
});

test('the mini toolbar is not offered for an image', async ({ page, pinboard }) => {
  // Given a board holding a label and a dropped image, with the image selected.
  await openWithLabel(page, pinboard);
  const img = await dropImage(page);
  await selectItem(page, img);

  // When looking for a mini toolbar.
  // Then there is none: it is a label's, not an item-wide thing.
  await expect(page.locator('.text-toolbar')).toHaveCount(0);
});

test('the size stepper shows the current size and + steps up the ladder', async ({ page, pinboard }) => {
  // Given a selected label at 16px.
  await openWithLabel(page, pinboard, { fontSize: 16 });
  await interactItem(page, 'n1');

  // When reading the stepper, then clicking +.
  await expect(tb(page).locator('.text-tb-size')).toHaveValue('16');
  await tb(page).locator('.text-tb-step').nth(1).click();

  // Then the size is the next rung and the stepper shows it.
  expect((await label(page)).fontSize).toBe(18);
  await expect(tb(page).locator('.text-tb-size')).toHaveValue('18');
});

test('the size stepper − steps down the ladder', async ({ page, pinboard }) => {
  // Given a selected label at 16px.
  await openWithLabel(page, pinboard, { fontSize: 16 });
  await interactItem(page, 'n1');

  // When clicking −.
  await tb(page).locator('.text-tb-step').nth(0).click();

  // Then the size is the rung below.
  expect((await label(page)).fontSize).toBe(14);
  // And the stepper and the rendered font show 14.
  await expect(tb(page).locator('.text-tb-size')).toHaveValue('14');
  expect((await box(page)).fontSize).toBe(14);
});

test('the size input has no native number spinner', async ({ page, pinboard }) => {
  // Given a selected label.
  await openWithLabel(page, pinboard);
  await interactItem(page, 'n1');

  // When reading the size input's appearance.
  const appearance = await tb(page).locator('.text-tb-size').evaluate((el) => getComputedStyle(el).appearance);

  // Then it is a plain text field (the toolbar's own − / + buttons do the stepping).
  expect(appearance).toBe('textfield');
});

test('typing a size into the stepper sets it', async ({ page, pinboard }) => {
  // Given a selected label.
  await openWithLabel(page, pinboard);
  await interactItem(page, 'n1');

  // When typing 30 into the stepper and leaving it.
  await tb(page).locator('.text-tb-size').fill('30');
  await tb(page).locator('.text-tb-size').press('Enter');

  // Then the size is 30 and the text is rendered at it.
  expect((await label(page)).fontSize).toBe(30);
  expect(await layerStyle(page, 'fontSize')).toBe('30px');
});

test('picking Serif sets the font face and the text is rendered in a serif family', async ({ page, pinboard }) => {
  // Given a selected label in the default face.
  await openWithLabel(page, pinboard);
  await interactItem(page, 'n1');

  // When picking Serif.
  await tb(page).locator('.text-tb-face').selectOption('serif');

  // Then the model says serif and the text layer's font-family names Georgia.
  expect((await label(page)).font).toBe('serif');
  expect(await layerStyle(page, 'fontFamily')).toContain('Georgia');
});

test('clicking a colour swatch sets the colour and the text is rendered in it', async ({ page, pinboard }) => {
  // Given a selected label.
  await openWithLabel(page, pinboard);
  await interactItem(page, 'n1');

  // When clicking the #32adee swatch.
  await tb(page).locator('.text-tb-swatch[data-color="#32adee"]').click();

  // Then the model's colour is it, the swatch is active, and the text layer's colour is it.
  expect((await label(page)).color).toBe('#32adee');
  await expect(tb(page).locator('.text-tb-swatch[data-color="#32adee"]')).toHaveClass(/\bactive\b/);
  // The browser reports a resolved colour as rgb(); compare normalised forms.
  expect(await layerStyle(page, 'color')).toBe('rgb(50, 173, 238)');
});

const TOGGLES = [['bold', 'fontWeight', '600'], ['italic', 'fontStyle', 'italic']];
for (const [field, prop, want] of TOGGLES) {
  test(`the ${field} toggle sets ${field} and the text is rendered ${field}`, async ({ page, pinboard }) => {
    // Given a selected label that is not ${field}.
    await openWithLabel(page, pinboard);
    await interactItem(page, 'n1');

    // When clicking the ${field} toggle.
    await tb(page).locator(`.text-tb-${field}`).click();

    // Then the model says ${field}, the button is active, and the text layer's ${prop} is ${want}.
    expect((await label(page))[field]).toBe(true);
    await expect(tb(page).locator(`.text-tb-${field}`)).toHaveClass(/\bactive\b/);
    expect(await layerStyle(page, prop)).toBe(want);
  });
}

test('undo after a format change restores the previous formatting', async ({ page, pinboard }) => {
  // Given a label that was made bold through its toolbar, then left INTERACT with Escape
  // (an interacted item owns the keyboard, so board undo is a board gesture — pressed with
  // nothing interacted).
  await openWithLabel(page, pinboard);
  await interactItem(page, 'n1');
  await tb(page).locator('.text-tb-bold').click();
  await page.keyboard.press('Escape');
  await expect(wrapper(page)).not.toHaveClass(/\binteract\b/);

  // When pressing Ctrl+Z.
  await page.keyboard.press('Control+z');

  // Then bold is false again.
  expect((await label(page)).bold).toBe(false);
});

test('the mini toolbar is shown while the label is being edited', async ({ page, pinboard }) => {
  // Given a label open for editing.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);

  // When looking for the toolbar.
  // Then it is there — formatting is available while editing.
  await expect(tb(page)).toHaveCount(1);
});

test('the text is live text, never a scaled element', async ({ page, pinboard }) => {
  // Given a label at 40px.
  await openWithLabel(page, pinboard, { fontSize: 40 });

  // When reading the computed transform of the text element and its layer.
  const transforms = await page.evaluate(() => [document.querySelector('.item-label-text'), document.querySelector('.item-label-layer')].map((e) => getComputedStyle(e).transform));

  // Then neither carries a transform: the size is the real font size.
  expect(transforms).toEqual(['none', 'none']);
});

// ---------- creating labels ----------

const created = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items[0];
  return it ? { id: it.id, type: it.type, text: it.text, color: it.color, x: it.x, y: it.y, w: it.w, h: it.h, fontSize: it.fontSize } : null;
});

test('pressing T on an empty board adds a label at the centre of the view', async ({ page, pinboard }) => {
  // Given an empty board.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();

  // When pressing t.
  await page.keyboard.press('t');

  // Then one label exists, centred on the viewport, with empty text.
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 5000 });
  const n = await created(page);
  expect(n.type).toBe('label');
  expect(n.text).toBe('');
  const viewport = page.viewportSize();
  expect(n.x + n.w / 2).toBeCloseTo(viewport.width / 2, 0);
  expect(n.y + n.h / 2).toBeCloseTo(viewport.height / 2, 0);
});

test('a newly created label is selected, in editing mode, with its editor focused', async ({ page, pinboard }) => {
  // Given an empty board.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();

  // When pressing t.
  await page.keyboard.press('t');

  // Then the label is interacted, the editor is open and focused, and the badge reads INTERACT.
  await expect(page.locator('.item.item-label .item-label-input')).toHaveCount(1);
  await expect(page.locator('.item.item-label')).toHaveClass(/\binteract\b/);
  expect(await mode(page)).toBe('INTERACT');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('item-label-input'))).toBe(true);
});

test('typing into a new label replaces the placeholder', async ({ page, pinboard }) => {
  // Given a label just created with T.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('t');
  await expect(page.locator('.item-label-input')).toHaveCount(1);

  // When typing hello.
  await page.keyboard.type('hello');

  // Then the model holds it.
  expect((await created(page)).text).toBe('hello');
});

test('a new label takes the current stroke colour', async ({ page, pinboard }) => {
  // Given an empty board with the default stroke colour.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();

  // When pressing t.
  await page.keyboard.press('t');

  // Then the label's colour is the stroke colour.
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 5000 });
  expect((await created(page)).color).toBe('#ff3b30');
  // And the editor (the label is in editing mode) is rendered in it.
  expect(await page.locator('.item-label-input').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 59, 48)');
});

test('clicking the Label button adds a label', async ({ page, pinboard }) => {
  // Given an empty board.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();

  // When clicking the Label button in the toolbar.
  await page.locator('#toolbar .tool-btn[data-action="label"]').click();

  // Then one label exists and is in editing mode.
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 5000 });
  expect((await created(page)).type).toBe('label');
  await expect(page.locator('.item-label-input')).toHaveCount(1);
});

test('the Label button is an action, not a tool', async ({ page, pinboard }) => {
  // Given a board.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();

  // When reading the Label button and the active tool after pressing t.
  const btn = page.locator('#toolbar .tool-btn[data-action="label"]');
  expect(await btn.getAttribute('data-tool')).toBeNull();
  await page.keyboard.press('t');

  // Then the button is not marked active and the select tool still is.
  await expect(btn).not.toHaveClass(/\bactive\b/);
  expect(await activeTool(page)).toBe('select');
});

// ---------- persistence and the item verbs ----------

const allItems = (page) => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => ({ id: i.id, type: i.type, text: i.text, color: i.color, fontSize: i.fontSize, font: i.font, bold: i.bold, italic: i.italic, src: i.src })));

test('an edited and formatted label is saved to board.json with every field and no file', async ({ page, pinboard }) => {
  // Given a label edited and formatted.
  await openWithLabel(page, pinboard);
  await dblclickLabel(page);
  await input(page).fill('saved text');
  await clickAway(page);
  await interactItem(page, 'n1');
  await tb(page).locator('.text-tb-bold').click();
  await tb(page).locator('.text-tb-face').selectOption('mono');
  const beforeSave = JSON.stringify(pinboard.savedBoard());

  // When the board has been saved with the change.
  await waitForSavedBoard(pinboard, beforeSave);
  const saved = pinboard.savedBoard().tabs[0].items[0];

  // Then every label field is there, and the item has no file.
  expect(saved.text).toBe('saved text');
  expect(saved.bold).toBe(true);
  expect(saved.font).toBe('mono');
  expect(saved.fontSize).toBe(16);
  expect(saved.color).toBe('#1b1d22');
  expect(saved.italic).toBe(false);
  expect(saved.src).toBe('');
});

test('a saved label reloads with its text and formatting', async ({ page, pinboard }) => {
  // Given a board.json holding a formatted label.
  pinboard.seedBoard([{ name: 'T', items: [NOTE({ text: 'from disk', fontSize: 24, font: 'serif', bold: true, color: '#34c759' })] }]);

  // When opening the page.
  await pinboard.openPage();

  // Then the model holds exactly what was on disk, and the text is rendered with it.
  const n = await label(page);
  expect(n.text).toBe('from disk');
  expect(n.fontSize).toBe(24);
  expect(n.font).toBe('serif');
  expect(n.bold).toBe(true);
  expect(n.color).toBe('#34c759');
  expect(await layerStyle(page, 'fontSize')).toBe('24px');
  expect(await layerStyle(page, 'fontFamily')).toContain('Georgia');
});

test('duplicating a formatted label copies its text and formatting', async ({ page, pinboard }) => {
  // Given a selected formatted label.
  await openWithLabel(page, pinboard, { text: 'copy me', fontSize: 20, font: 'mono', bold: true, italic: true, color: '#ffcc00' });
  await selectItem(page, 'n1');

  // When pressing Ctrl+D.
  await page.keyboard.press('Control+d');

  // Then there are two labels and the copy carries every field.
  const items = await allItems(page);
  expect(items).toHaveLength(2);
  const copy = items.find((i) => i.id !== 'n1');
  expect(copy).toMatchObject({ type: 'label', text: 'copy me', fontSize: 20, font: 'mono', bold: true, italic: true, color: '#ffcc00' });
  // And two labels are on screen.
  await expect(page.locator('.item.item-label')).toHaveCount(2);
});

test('deleting a selected label removes it and undo brings it back', async ({ page, pinboard }) => {
  // Given a selected label with text.
  await openWithLabel(page, pinboard, { text: 'keep me' });
  await selectItem(page, 'n1');

  // When pressing Delete, then Ctrl+Z.
  await page.keyboard.press('Delete');
  expect(await allItems(page)).toHaveLength(0);
  await expect(page.locator('.item.item-label')).toHaveCount(0);
  await page.keyboard.press('Control+z');

  // Then the label is back with its text.
  const items = await allItems(page);
  expect(items).toHaveLength(1);
  expect(items[0].text).toBe('keep me');
  await expect(textEl(page)).toHaveText('keep me');
});

test('undo after creating a label removes it', async ({ page, pinboard }) => {
  // Given a label created with T.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('t');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 5000 });
  await page.keyboard.press('Escape');

  // When pressing Ctrl+Z.
  await page.keyboard.press('Control+z');

  // Then the board is empty again.
  expect(await allItems(page)).toHaveLength(0);
  await expect(page.locator('.item.item-label')).toHaveCount(0);
});

test('the stepper shows the font size a corner drag produced', async ({ page, pinboard }) => {
  // Given a selected label at 16px.
  await openWithLabel(page, pinboard, { w: 320, h: 48, fontSize: 16 });
  await interactItem(page, 'n1');
  const from = await gripPoint(page, 'se');

  // When dragging the south-east grip 160px wider.
  await dragMouse(page, from, { x: from.x + 160, y: from.y + 24 });

  // Then the stepper shows the new size, which is the model's.
  const size = (await label(page)).fontSize;
  await expect(tb(page).locator('.text-tb-size')).toHaveValue(String(Math.round(size * 10) / 10));
  expect(size).toBeGreaterThan(20);
});

// ---------- the toolbar lives above strokes ----------

test('the mini toolbar is a child of the floating layer, not of the label', async ({ page, pinboard }) => {
  // Given a selected label
  await openWithLabel(page, pinboard);
  await interactItem(page, 'n1');
  // When the toolbar's parent is asked for
  const parent = await tb(page).evaluate((el) => el.parentElement.id);
  // Then it is the floating layer in the chrome band, tagged with the label's id
  expect(parent).toBe('floating');
  await expect(tb(page)).toHaveAttribute('data-for', 'n1');
});

test('the mini toolbar does not rotate with the label', async ({ page, pinboard }) => {
  // Given a selected label rotated 30 degrees
  await openWithLabel(page, pinboard, { rotation: 30 });
  await interactItem(page, 'n1');
  // When the toolbar's on-screen box is read
  const box = await tb(page).boundingBox();
  // Then it is upright: a 30° tilt would make its box far taller than a single row of controls
  expect(box.height).toBeLessThan(48);
});

test('a stroke drawn across the label does not cover the mini toolbar', async ({ page, pinboard }) => {
  // Given a stroke painted straight through the band just above the label where its toolbar
  // will appear. (Picking a pen clears the selection, so the stroke has to come first.)
  await openWithLabel(page, pinboard);
  const n = await wrapper(page).boundingBox();
  const band = n.y - 16;
  await page.keyboard.press('p');
  await dragMouse(page, { x: n.x - 80, y: band }, { x: n.x + n.width + 80, y: band });
  await page.keyboard.press('v');
  // When the label is selected, so its toolbar shows over the stroke
  await interactItem(page, 'n1');
  const centre = await tb(page).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  // Then the element at the toolbar's centre is inside the toolbar: the stroke is under it
  const hit = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.text-toolbar'), centre);
  expect(hit).toBe(true);
  // And the toolbar is indeed sitting over the stroke's band, not somewhere else
  expect(Math.abs(centre.y - band)).toBeLessThan(32);
});

test('double-clicking a corner grip puts the label back to its created box and font, and undo restores both', async ({ page, pinboard }) => {
  // Given a label created with T (so it carries an import size: 320×48 at 16px), typed into and
  // selected, then corner-scaled up. A seeded label never went through addBlank, so it has none.
  pinboard.seedBoard([{ name: 'T' }]);
  await pinboard.openPage();
  await page.keyboard.press('t');
  await page.waitForFunction(() => document.getElementById('app').__pinboard.store.tab.items.length === 1, null, { timeout: 5000 });
  await page.keyboard.type('Hello');
  const id = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items[0].id);
  await page.keyboard.press('Escape');
  await selectItem(page, id);
  const labelById = () => page.evaluate((id) => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.id === id); return { w: it.w, h: it.h, fontSize: it.fontSize, importSize: it.importSize }; }, id);
  const created = await labelById();
  expect(created.fontSize).toBe(16);
  expect(created.importSize).toEqual({ w: 320, h: 48, fontSize: 16 });
  const from = await page.locator(`.item[data-id="${id}"] .handle[data-handle="se"]`).boundingBox();
  const fromPt = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  await dragMouse(page, fromPt, { x: fromPt.x + 160, y: fromPt.y + 24 });
  const big = await labelById();
  expect(big.fontSize).toBeGreaterThan(16);
  expect(big.w).toBeGreaterThan(320);
  // When the SE grip is double-clicked
  const again = await page.locator(`.item[data-id="${id}"] .handle[data-handle="se"]`).boundingBox();
  await page.mouse.dblclick(again.x + again.width / 2, again.y + again.height / 2);
  // Then the box is the created box at 16px again
  const back = await labelById();
  expect(back.fontSize).toBeCloseTo(16, 1);
  expect(back.w).toBeCloseTo(320, 0);
  // And one undo brings the big size back
  await page.keyboard.press('Control+z');
  const undone = await labelById();
  expect(undone.fontSize).toBeCloseTo(big.fontSize, 1);
  expect(undone.w).toBeCloseTo(big.w, 0);
});

// ---------- the edge grip is the glyph alone ----------

test('the right-edge grip is the bare orange block, not a circle with a glyph on it', async ({ page, pinboard }) => {
  // Given a selected label
  await openWithLabel(page, pinboard);
  await selectItem(page, 'n1');
  // When the edge grip's own box styling and its glyph are read
  const e = await page.locator('.item[data-id="n1"] .handle[data-handle="e"]').evaluate((el) => { const cs = getComputedStyle(el); const b = getComputedStyle(el.querySelector('.handle-grip'), '::before'); return { bg: cs.backgroundColor, border: cs.borderTopWidth, glyphW: parseFloat(b.width), color: b.backgroundColor, w: el.getBoundingClientRect().width }; });
  // Then the grip paints no circle, and the orange glyph is there inside its grab area
  expect(e.bg).toBe('rgba(0, 0, 0, 0)');
  expect(e.border).toBe('0px');
  expect(e.glyphW).toBeGreaterThan(4);
  expect(e.glyphW).toBeLessThan(e.w);
  expect(e.color).not.toBe('rgba(0, 0, 0, 0)');
});

test('the right-edge block turns with the label, staying parallel to the edge it drags', async ({ page, pinboard }) => {
  // Given a label at 0 degrees, and the same label rotated 30 degrees, each selected in turn
  const block = (page) => page.locator('.item[data-id="n1"] .handle[data-handle="e"] > .handle-grip').evaluate((el) => ({ transform: getComputedStyle(el).transform, w: el.getBoundingClientRect().width }));
  await openWithLabel(page, pinboard);
  await selectItem(page, 'n1');
  const upright = await block(page);
  await page.evaluate(() => { document.getElementById('app').__pinboard.store.tab.items[0].rotation = 30; document.getElementById('app').__pinboard.board.render(); });
  await selectItem(page, 'n1');
  const turned = await block(page);
  // When the two are compared
  // Then the block does not undo the label's rotation (a corner grip's paint does): its own
  // transform is none, and its square box has turned with the label — a square tilted 30° has
  // a screen box (cos30 + sin30) = 1.366 times its side, which is exactly what is measured
  expect(turned.transform).toBe('none');
  expect(turned.w / upright.w).toBeCloseTo(Math.cos(Math.PI / 6) + Math.sin(Math.PI / 6), 2);
});

test('rotating a label changes neither its height nor the size of any handle', async ({ page, pinboard }) => {
  // Given a selected label, with its height and every handle's size read at 0 degrees
  await openWithLabel(page, pinboard, { text: 'Hello world, this label wraps onto a second line' });
  await selectItem(page, 'n1');
  const read = () => page.evaluate(() => {
    const it = document.getElementById('app').__pinboard.store.tab.items[0];
    const sizes = Object.fromEntries([...document.querySelectorAll('.item[data-id="n1"] .handle')].map((h) => [h.dataset.handle, h.offsetWidth]));
    return { h: it.h, sizes };
  });
  const before = await read();
  // When the label is rotated by dragging from the live ring of a rotation zone (outside the
  // corner, past the grip) to well past 30 degrees
  const corner = await page.evaluate(() => { const it = document.getElementById('app').__pinboard.store.tab.items[0]; return document.getElementById('app').__pinboard.board.camera.toScreen(it.x + it.w, it.y + it.h); });
  const ring = { x: corner.x + Math.SQRT1_2 * 16, y: corner.y + Math.SQRT1_2 * 16 };
  await page.mouse.move(ring.x, ring.y);
  await page.mouse.down();
  await page.mouse.move(ring.x - 60, ring.y + 120, { steps: 12 });
  await page.mouse.up();
  const after = await read();
  // Then the label's height is exactly what it was (its text height does not depend on its angle)
  expect(after.h).toBe(before.h);
  // And every handle is the same size as before the drag
  expect(after.sizes).toEqual(before.sizes);
});
