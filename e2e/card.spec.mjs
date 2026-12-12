// Card items: created blank from the toolbar, built up out of text and image rows, edited where
// they sit, formatted per row from the shared text toolbar, and persisted in board.json.
import { test, expect, selectItem, interactItem, waitForSavedBoard } from './fixture.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CHECKER = readFileSync(new URL('../test/fixtures/checker.png', import.meta.url));

const TEXT_ROW = (over = {}) => ({ id: 'r1', kind: 'text', text: 'A quote that happened', fontSize: 16, font: 'sans', bold: false, italic: false, ...over });
const IMAGE_ROW = (over = {}) => ({ id: 'r2', kind: 'image', src: 'pins/checker.png', ...over });

// Seed a real pins/ copy of the checker so a seeded image row has a file to render.
const seedPins = (pinboard) => { writeFileSync(join(pinboard.root, 'pins', 'checker.png'), CHECKER); };

const CARD = (rows = [TEXT_ROW()], extra = {}) => ({
  id: 'c1', type: 'card', src: '', x: 120, y: 120, w: 340, h: 120, rotation: 0, rows, ...extra,
});

const seedCard = (pinboard, rows, extra) => {
  pinboard.seedBoard([{ name: 'T', items: [CARD(rows, extra)] }]);
  seedPins(pinboard);
};

const card = (page) => page.evaluate(() => {
  const it = document.getElementById('app').__pinboard.store.tab.items[0];
  return { rows: it.rows, w: it.w, h: it.h, type: it.type };
});
const wrapper = (page) => page.locator('.item[data-id="c1"]');
const toolbar = (page) => page.locator('#floating .text-toolbar[data-for="c1"]');
const controlBar = (page) => wrapper(page).locator('.item-control-bar');

async function openWithCard(page, pinboard, rows, extra) {
  seedCard(pinboard, rows, extra);
  await pinboard.openPage();
  await expect(wrapper(page)).toHaveCount(1);
}

async function dblclickCard(page) {
  await wrapper(page).locator('.item-shield').dblclick({ force: true, position: { x: 30, y: 30 } });
}

async function clickAway(page) {
  await page.mouse.click(1000, 700);
}

// ---------- creation ----------

test('the toolbar creates a blank card at the centre of the view', async ({ page, pinboard }) => {
  // Given a fresh board with no items.
  pinboard.seedBoard([]);
  await pinboard.openPage();

  // When the board toolbar's Card button is clicked.
  await page.locator('.tool-btn[data-action="card"]').click();

  // Then a card exists, holding one empty text row, and the row is open for typing (creating
  // a card puts it into INTERACT and focuses its text, exactly as creating a label does).
  await expect(page.locator('.card-body')).toHaveCount(1);
  await expect(page.locator('.item.item-card')).toHaveCount(1);
  const rows = (await card(page)).rows;
  expect(rows.length).toBe(1);
  expect(rows[0].kind).toBe('text');
  expect(rows[0].text).toBe('');
  await expect(page.locator('.item.item-card')).toHaveClass(/interact/);
  await expect(page.locator('.card-text-input')).toHaveCount(1);
});

test('a new card is placed at the viewport centre, not at the origin', async ({ page, pinboard }) => {
  // Given a fresh board.
  pinboard.seedBoard([]);
  await pinboard.openPage();

  // When the Card button is clicked.
  await page.locator('.tool-btn[data-action="card"]').click();
  await expect(page.locator('.card-body')).toHaveCount(1);

  // Then the card's box is centred in the window rather than sitting at 0,0.
  const box = await page.locator('.item.item-card').boundingBox();
  expect(box.x).toBeGreaterThan(100);
  expect(box.y).toBeGreaterThan(100);
});

// ---------- persistence ----------

test('a card built from a text row and an image row survives a reload', async ({ page, pinboard }) => {
  // Given a card seeded with a quote row and an image row.
  await openWithCard(page, pinboard, [TEXT_ROW({ text: 'It happened' }), IMAGE_ROW()]);
  await expect(wrapper(page).locator('.card-text')).toHaveText('It happened');

  // When the page is reloaded.
  await page.reload();
  await page.waitForFunction(() => document.getElementById('app')?.__pinboard, null, { timeout: 10000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('.item[data-id="c1"] img.card-img');
    return !!img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 8000 });

  // Then both rows render again: the quote's text, and a picture with real pixels.
  await expect(wrapper(page).locator('.card-text')).toHaveText('It happened');
  await expect(wrapper(page).locator('img.card-img')).toHaveCount(1);
});

test('a card writes its rows to board.json on save', async ({ page, pinboard }) => {
  // Given a card with one quote row open on the board.
  await openWithCard(page, pinboard);
  const before = JSON.stringify(pinboard.savedBoard());

  // When one of its rows is edited, then the saved board is read.
  await dblclickCard(page);
  const input = wrapper(page).locator('.card-text-input');
  await input.fill('First line');
  await page.keyboard.press('Escape');
  await waitForSavedBoard(pinboard, before);
  const saved = pinboard.savedBoard();

  // Then the saved card holds a text row with the typed text.
  const rows = saved.tabs[0].items.find((i) => i.type === 'card').rows;
  expect(rows[0].kind).toBe('text');
  expect(rows[0].text).toBe('First line');
});

// ---------- rows ----------

test('the text control appends a text row and focuses it', async ({ page, pinboard }) => {
  // Given an interacted card with one text row.
  await openWithCard(page, pinboard);
  await dblclickCard(page);

  // When the control bar's text button is clicked.
  await controlBar(page).locator('[data-ctl="add-text"]').click();

  // Then a second text row exists and the newly added one is the one being edited.
  await expect.poll(async () => (await card(page)).rows.length).toBe(2);
  await expect(wrapper(page).locator('.card-text-input')).toHaveCount(1);
});

test('the image control appends an image row for the picked file, and copies it into pins/', async ({ page, pinboard }) => {
  // Given an interacted card with one text row.
  await openWithCard(page, pinboard);
  await dblclickCard(page);

  // When the control bar's image button is clicked and a picture is chosen in the picker.
  await controlBar(page).locator('[data-ctl="add-image"]').click();
  await wrapper(page).locator('.card-file-input').setInputFiles({ name: 'checker.png', mimeType: 'image/png', buffer: CHECKER });

  // Then the card gains an image row pointing at a pins/ copy, and the picture renders.
  await expect.poll(async () => (await card(page)).rows.filter((r) => r.kind === 'image').length).toBe(1);
  const src = (await card(page)).rows.find((r) => r.kind === 'image').src;
  expect(src).toMatch(/^pins\/checker/);
  await expect(wrapper(page).locator('img.card-img')).toHaveCount(1);
});

test('a row can be removed, and the removal is one undo step', async ({ page, pinboard }) => {
  // Given an interacted card with a quote row and an image row.
  await openWithCard(page, pinboard, [TEXT_ROW(), IMAGE_ROW()]);
  await dblclickCard(page);
  await expect.poll(async () => (await card(page)).rows.length).toBe(2);

  // When the image row's remove button is clicked.
  await wrapper(page).locator('.card-row-image .card-row-remove').click();

  // Then only the text row is left, and one undo brings the image row back.
  await expect.poll(async () => (await card(page)).rows.length).toBe(1);
  await clickAway(page);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await card(page)).rows.length).toBe(2);
});

test('undo after an edit restores the row text', async ({ page, pinboard }) => {
  // Given a card whose quote row reads "Before".
  await openWithCard(page, pinboard, [TEXT_ROW({ text: 'Before' })]);

  // When the row is edited to "After" and the edit leaves, then undone.
  await dblclickCard(page);
  await wrapper(page).locator('.card-text-input').fill('After');
  await page.keyboard.press('Escape');
  await expect(wrapper(page).locator('.card-text')).toHaveText('After');
  await clickAway(page);
  await page.keyboard.press('Control+z');

  // Then the row reads "Before" again.
  await expect(wrapper(page).locator('.card-text')).toHaveText('Before');
});

// ---------- typing ----------

test('typing in a row lands in the row and triggers no board binding', async ({ page, pinboard }) => {
  // Given an interacted card whose empty text row is being edited.
  await openWithCard(page, pinboard, [TEXT_ROW({ text: '' })]);
  await dblclickCard(page);
  const input = wrapper(page).locator('.card-text-input');
  await expect(input).toHaveCount(1);

  // When the user types "t" — the board's label key.
  await input.press('t');

  // Then the letter is in the row and no label was created.
  await expect(input).toHaveValue('t');
  await expect.poll(async () => page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.length)).toBe(1);
});

test('clicking a second row moves the editor to it', async ({ page, pinboard }) => {
  // Given an interacted card with two text rows.
  await openWithCard(page, pinboard, [TEXT_ROW({ id: 'r1', text: 'one' }), TEXT_ROW({ id: 'r9', text: 'two' })]);
  await dblclickCard(page);
  await expect(wrapper(page).locator('.card-text-input')).toHaveCount(1);

  // When the second row is clicked.
  await wrapper(page).locator('.card-row-text[data-row-id="r9"]').click();

  // Then the editor belongs to the second row, holding its text.
  const value = await wrapper(page).locator('.card-text-input').inputValue();
  expect(value).toBe('two');
});

test('opening a row for editing keeps the card at its height', async ({ page, pinboard }) => {
  // Given a card with three text rows, none of them open.
  await openWithCard(page, pinboard, [
    TEXT_ROW({ id: 'r1', text: 'one' }),
    TEXT_ROW({ id: 'r2', text: 'two' }),
    TEXT_ROW({ id: 'r3', text: 'three' }),
  ]);
  const before = await wrapper(page).boundingBox();

  // When the card is interacted, opening its first row for typing.
  await dblclickCard(page);
  await expect(wrapper(page).locator('.card-text-input')).toHaveCount(1);

  // Then the card is the same height, and no row has shrunk under the editor.
  const after = await wrapper(page).boundingBox();
  expect(Math.abs(after.height - before.height)).toBeLessThan(2);
  const rowHeights = await wrapper(page).locator('.card-row').evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
  expect(rowHeights.every((h) => h > 20)).toBe(true);
});

// ---------- submitting ----------

const mode = (page) => page.evaluate(() => (document.getElementById('app').dataset.mode ?? '').toUpperCase());

test('Ctrl+Enter leaves the row editor and keeps the card selected', async ({ page, pinboard }) => {
  // Given an interacted card whose only row reads "submitted".
  await openWithCard(page, pinboard, [TEXT_ROW({ text: 'submitted' })]);
  await dblclickCard(page);
  await wrapper(page).locator('.card-text-input').fill('submitted!');

  // When pressing Ctrl+Enter.
  await page.keyboard.press('Control+Enter');

  // Then the editor is closed, the card is selected, and the board has the keyboard back.
  await expect(wrapper(page).locator('.card-text-input')).toHaveCount(0);
  await expect(wrapper(page)).not.toHaveClass(/\binteract\b/);
  await expect(wrapper(page)).toHaveClass(/\bselected\b/);
  expect(await mode(page)).toBe('BOARD');
  // And the row's text is the typed text, shown in place.
  await expect(wrapper(page).locator('.card-text')).toHaveText('submitted!');
});

test('Ctrl+Enter on the text toolbar leaves the row editor without touching other rows', async ({ page, pinboard }) => {
  // Given an interacted card with two rows, its first row being edited and the toolbar focused.
  await openWithCard(page, pinboard, [TEXT_ROW({ id: 'r1', text: 'one' }), TEXT_ROW({ id: 'r9', text: 'two' })]);
  await dblclickCard(page);
  await wrapper(page).locator('.card-text-input').fill('one edited');
  await toolbar(page).locator('.text-tb-bold').click();

  // When pressing Ctrl+Enter with the toolbar holding the keyboard.
  await page.keyboard.press('Control+Enter');

  // Then the editor is closed, the edited row keeps its text, and the other row is untouched.
  await expect(wrapper(page).locator('.card-text-input')).toHaveCount(0);
  const rows = (await card(page)).rows;
  expect(rows.find((r) => r.id === 'r1').text).toBe('one edited');
  expect(rows.find((r) => r.id === 'r9').text).toBe('two');
});

test('a plain Enter in a card row types a newline and leaves the editor open', async ({ page, pinboard }) => {
  // Given an interacted card whose row holds "one".
  await openWithCard(page, pinboard, [TEXT_ROW({ text: 'one' })]);
  await dblclickCard(page);
  const input = wrapper(page).locator('.card-text-input');
  await input.fill('one');

  // When pressing Enter, then typing "two".
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');

  // Then the newline is in the row and the editor is still open.
  await expect(input).toHaveValue('one\ntwo');
  await expect(wrapper(page)).toHaveClass(/\binteract\b/);
});

test('the board keys act on a card the moment Ctrl+Enter submits it', async ({ page, pinboard }) => {
  // Given a card submitted with Ctrl+Enter.
  await openWithCard(page, pinboard);
  await dblclickCard(page);
  await page.keyboard.press('Control+Enter');
  await expect(wrapper(page)).toHaveClass(/\bselected\b/);

  // When pressing Delete.
  await page.keyboard.press('Delete');

  // Then the card is gone, because it stayed selected for the board's own keys.
  await expect(wrapper(page)).toHaveCount(0);
});

// ---------- per-row formatting ----------

test('bolding one row leaves the other row unchanged', async ({ page, pinboard }) => {
  // Given a card with two text rows, interacted, with the first being edited.
  await openWithCard(page, pinboard, [TEXT_ROW({ id: 'r1', text: 'one' }), TEXT_ROW({ id: 'r9', text: 'two' })]);
  await dblclickCard(page);

  // When the shared toolbar's bold button is clicked.
  await toolbar(page).locator('.text-tb-bold').click();

  // Then only the first row is bold; the second keeps its plain fields.
  const rows = (await card(page)).rows;
  expect(rows.find((r) => r.id === 'r1').bold).toBe(true);
  expect(rows.find((r) => r.id === 'r9').bold).toBe(false);
});

test('the shared toolbar styles the row being edited', async ({ page, pinboard }) => {
  // Given a card with one text row, interacted.
  await openWithCard(page, pinboard, [TEXT_ROW()]);
  await dblclickCard(page);

  // When the toolbar's size stepper is clicked once and a font is chosen.
  await toolbar(page).locator('.text-tb-step').nth(1).click();
  await toolbar(page).locator('.text-tb-face').selectOption('serif');

  // Then the row holds the new size and face, and the on-screen text is drawn in it.
  const row = (await card(page)).rows[0];
  expect(row.fontSize).toBe(18);
  expect(row.font).toBe('serif');
  // The open editor IS the live text while editing, so its inline font is the row's.
  const font = await wrapper(page).locator('.card-text-input').evaluate((el) => ({ family: el.style.fontFamily, size: el.style.fontSize }));
  expect(font.family).toContain('Georgia');
  expect(font.size).toBe('18px');
});

// ---------- theme ----------

test('a card follows the theme switch without a reload', async ({ page, pinboard }) => {
  // Given a card whose text row carries no colour, on a dark board.
  await openWithCard(page, pinboard, [TEXT_ROW({ text: 'quote' })]);
  const before = await wrapper(page).locator('.card-text').evaluate((el) => getComputedStyle(el).color);

  // When the board's mode button is clicked to flip light/dark.
  await page.click('.mode-btn');
  await page.waitForFunction((prev) => getComputedStyle(document.querySelector('.card-body .card-text')).color !== prev, before, { timeout: 4000 });

  // Then the row's ink changed with the theme, because a colourless row inherits the card's ink.
  const after = await wrapper(page).locator('.card-text').evaluate((el) => getComputedStyle(el).color);
  expect(after).not.toBe(before);
});

// ---------- the box ----------

test('the card grows to fit a picture at the width it was given', async ({ page, pinboard }) => {
  // Given a card with one text row, at a known height.
  await openWithCard(page, pinboard, [TEXT_ROW({ text: 'short' })]);
  const h0 = (await card(page)).h;

  // When an image row is appended through the control bar.
  await dblclickCard(page);
  await controlBar(page).locator('[data-ctl="add-image"]').click();
  await wrapper(page).locator('.card-file-input').setInputFiles({ name: 'checker.png', mimeType: 'image/png', buffer: CHECKER });
  await expect(wrapper(page).locator('img.card-img')).toHaveCount(1);

  // Then the card's box is taller than before: the picture added its height to the stack.
  await expect.poll(async () => (await card(page)).h).toBeGreaterThan(h0);
});

test('a card with no rows still paints a selectable box', async ({ page, pinboard }) => {
  // Given a card holding no rows at all.
  await openWithCard(page, pinboard, []);

  // When it is clicked once.
  await selectItem(page, 'c1');

  // Then it is selected and its empty state is on screen.
  await expect(wrapper(page)).toHaveClass(/selected/);
  await expect(wrapper(page).locator('.card-empty')).toHaveCount(1);
});

// ---------- the shared toolbar ----------

test('a card shows the shared text toolbar only while it is interacted', async ({ page, pinboard }) => {
  // Given a card, nothing interacted.
  await openWithCard(page, pinboard);
  await expect(toolbar(page)).toHaveCount(0);

  // When the card is double-clicked into INTERACT, then the empty board is clicked.
  await interactItem(page, 'c1');
  await expect(toolbar(page)).toHaveCount(1);
  await clickAway(page);

  // Then the toolbar went with INTERACT — it is the label's toolbar, not a card copy.
  await expect(toolbar(page)).toHaveCount(0);
});
