// The marquee: Shift+drag on empty board draws a rectangle and selects the items it
// reaches. What only a browser can prove — the rectangle is on screen while the button is
// held, the outlines follow it before release, and it is gone afterwards. Membership and
// the add-to-press-selection rule are unit-tested in src/board/marquee.test.mjs. The
// "Shift-pressing an item" case lives in board.spec.mjs beside the other Shift-click facts;
// this file pins that the new gesture did not take that press over.
import { test, expect, selectItem } from './fixture.mjs';

// Four labels in a row across the middle of an empty board. The gaps between them are the
// "empty board" the gesture starts on.
const NOTES = [
  { id: 'n1', type: 'label', src: '', x: 100, y: 200, w: 180, h: 60, rotation: 0, text: 'one', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
  { id: 'n2', type: 'label', src: '', x: 400, y: 200, w: 180, h: 60, rotation: 0, text: 'two', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
  { id: 'n3', type: 'label', src: '', x: 700, y: 200, w: 180, h: 60, rotation: 0, text: 'three', color: '#1b1d22', fontSize: 16, font: 'sans', bold: false, italic: false },
];

const seed = (pinboard, items = NOTES) => pinboard.seedBoard([{ name: 'T', camera: { x: 0, y: 0, scale: 1 }, items }]);
const order = (page) => page.evaluate(() => [...document.getElementById('app').__pinboard.board.selected]);
const camera = (page) => page.evaluate(() => document.getElementById('app').__pinboard.board.camera.serialize());
const box = (page, id) => page.locator('.item[data-id="' + id + '"]').boundingBox();
const marquee = (page) => page.locator('.item-marquee');

// Shift+drag without releasing: the two pointer positions are screen points. Resolves once
// the drag has moved, with the button still down.
async function shiftDragHold(page, x0, y0, x1, y1) {
  await page.mouse.move(x0, y0);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 8 });
}

test('Shift-dragging empty board draws a rectangle from the press to the pointer', async ({ page, pinboard }) => {
  // Given four labels in a row on an empty board
  seed(pinboard);
  await pinboard.openPage();
  // When empty board is Shift-dragged down and to the right
  await shiftDragHold(page, 20, 150, 320, 300);
  // Then the rectangle is on screen, anchored at the press and sized to the pointer
  await expect(marquee(page)).toHaveCount(1);
  const r = await marquee(page).boundingBox();
  expect(r.x).toBeCloseTo(20, 0);
  expect(r.y).toBeCloseTo(150, 0);
  expect(r.width).toBeCloseTo(300, 0);
  expect(r.height).toBeCloseTo(150, 0);
});

test('the rectangle is a translucent accent fill inside a solid accent border', async ({ page, pinboard }) => {
  // Given a marquee being dragged on empty board
  seed(pinboard);
  await pinboard.openPage();
  await shiftDragHold(page, 20, 150, 320, 300);
  // When its computed style is read
  const style = await marquee(page).evaluate((el) => { const s = getComputedStyle(el); return { fill: s.backgroundColor, border: s.borderTopColor, borderWidth: s.borderTopWidth, events: s.pointerEvents }; });
  // Then the fill is partly transparent (an alpha below 1), the border is a different colour,
  // and the rectangle takes no pointer
  expect(style.fill).toMatch(/\/\s*0?\.\d+\)$/);
  expect(style.border).not.toBe(style.fill);
  expect(style.borderWidth).toBe('1px');
  expect(style.events).toBe('none');
});

test('items the rectangle reaches take the selected outline before the button is released', async ({ page, pinboard }) => {
  // Given four labels, none selected
  seed(pinboard);
  await pinboard.openPage();
  await expect(page.locator('.item.selected')).toHaveCount(0);
  // When the rectangle is dragged over the first two labels while still held
  await shiftDragHold(page, 20, 150, 620, 300);
  // Then those two are selected and the third is not, with the drag still in progress
  await expect(page.locator('.item.selected')).toHaveCount(2);
  expect(await order(page)).toEqual(['n1', 'n2']);
  await expect(page.locator('.item[data-id="n3"]')).not.toHaveClass(/selected/);
  await page.mouse.up();
  await page.keyboard.up('Shift');
});

test('releasing the button removes the rectangle and leaves the selection', async ({ page, pinboard }) => {
  // Given a marquee dragged over the first two labels with the button still held
  seed(pinboard);
  await pinboard.openPage();
  await shiftDragHold(page, 20, 150, 620, 300);
  // When the button is released
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Then the rectangle is gone and the selection stays
  await expect(marquee(page)).toHaveCount(0);
  expect(await order(page)).toEqual(['n1', 'n2']);
});

test('the selection adds to the group that was selected at press', async ({ page, pinboard }) => {
  // Given the third label selected before the gesture
  seed(pinboard);
  await pinboard.openPage();
  await selectItem(page, 'n3');
  // When the rectangle sweeps only the first label
  await shiftDragHold(page, 20, 150, 320, 300);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Then both the earlier member and the swept item are selected
  expect(await order(page)).toEqual(['n3', 'n1']);
  await expect(page.locator('.item.selected')).toHaveCount(2);
});

test('an item the rectangle has moved off drops out while an earlier member stays', async ({ page, pinboard }) => {
  // Given the third label selected and a rectangle drawn over the first two
  seed(pinboard);
  await pinboard.openPage();
  await selectItem(page, 'n3');
  await shiftDragHold(page, 20, 150, 620, 300);
  await expect(page.locator('.item.selected')).toHaveCount(3);
  // When the pointer retreats until only the first label is reached
  await page.mouse.move(300, 300, { steps: 6 });
  await expect(page.locator('.item.selected')).toHaveCount(2);
  // Then the second label has left and the third, chosen before the gesture, has not
  expect(await order(page)).toEqual(['n3', 'n1']);
  await page.mouse.up();
  await page.keyboard.up('Shift');
});

test('a Shift-press on empty board that never moves leaves the selection and the camera alone', async ({ page, pinboard }) => {
  // Given the first two labels selected and the camera recorded
  seed(pinboard);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  await page.keyboard.down('Shift');
  await page.locator('.item[data-id="n2"] .item-shield').click({ force: true });
  await page.keyboard.up('Shift');
  await expect(page.locator('.item.selected')).toHaveCount(2);
  const before = await camera(page);
  // When empty board is Shift-pressed and released with no motion
  await page.mouse.move(20, 600);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Then the group is untouched, no rectangle was drawn, and the camera did not move
  await expect(marquee(page)).toHaveCount(0);
  expect(await order(page)).toEqual(['n1', 'n2']);
  expect(await camera(page)).toEqual(before);
});

test('Shift-dragging empty board does not pan the camera', async ({ page, pinboard }) => {
  // Given an empty board with one label and the camera recorded
  seed(pinboard);
  await pinboard.openPage();
  const before = await camera(page);
  const b = await box(page, 'n1');
  // When empty board is Shift-dragged across the board
  await shiftDragHold(page, b.x - 60, b.y + 200, b.x + 400, b.y + 340);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Then the camera is exactly where it was and the label did not move
  expect(await camera(page)).toEqual(before);
  const it = await page.evaluate(() => { const i = document.getElementById('app').__pinboard.store.tab.items[0]; return { x: i.x, y: i.y }; });
  expect(it).toEqual({ x: 100, y: 200 });
});

test('a plain empty-board drag still pans the camera', async ({ page, pinboard }) => {
  // Given an empty board with the camera recorded
  seed(pinboard);
  await pinboard.openPage();
  const before = await camera(page);
  // When empty board is dragged with no modifier
  await page.mouse.move(20, 600);
  await page.mouse.down();
  await page.mouse.move(120, 650, { steps: 6 });
  await page.mouse.up();
  // Then the camera panned by the drag delta
  const after = await camera(page);
  expect(after.x - before.x).toBe(100);
  expect(after.y - before.y).toBe(50);
});

test('Shift-pressing an item still toggles it and starts no rectangle', async ({ page, pinboard }) => {
  // Given the first label selected
  seed(pinboard);
  await pinboard.openPage();
  await selectItem(page, 'n1');
  // When the second label is Shift-pressed and dragged across the board
  const b = await box(page, 'n2');
  await shiftDragHold(page, b.x + 20, b.y + 20, b.x + 200, b.y + 120);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Then the press toggled the second label in and drew nothing
  await expect(marquee(page)).toHaveCount(0);
  expect(await order(page)).toEqual(['n1', 'n2']);
});

test('the marquee never enters the saved board and moves no item', async ({ page, pinboard }) => {
  // Given an empty board with the saved board and every item position recorded
  seed(pinboard);
  await pinboard.openPage();
  const before = JSON.stringify(pinboard.savedBoard());
  const positions = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => [i.x, i.y]));
  // When a marquee is dragged over two labels and released
  await shiftDragHold(page, 20, 150, 620, 300);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Then the drawn rectangle is gone from both the DOM and the model's items
  await expect(marquee(page)).toHaveCount(0);
  const after = await page.evaluate(() => document.getElementById('app').__pinboard.store.tab.items.map((i) => [i.x, i.y]));
  expect(after).toEqual(positions);
  // And deleting the selection saves a board with no marquee in it
  await page.keyboard.press('Delete');
  await expect.poll(() => JSON.stringify(pinboard.savedBoard()), { timeout: 8000 }).not.toBe(before);
  expect(JSON.stringify(pinboard.savedBoard())).not.toContain('marquee');
});
