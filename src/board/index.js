// The board slice's activation. It attaches the item-verb key rows AND every item type's
// own key rows (a PDF's page keys, a video's mark keys) — collected from the registry, so
// this file names no type.
import { Board } from './board.js';
import { types, byName } from '../items/index.js';
import { mountBoardToolbar } from './toolbar.js';
import { bindRows } from './keys.js';
import { cascade } from './geometry.js';

export function activate(host) {
  const board = new Board(host);

  // The context every type key action runs against.
  const ctx = board.keyContext();

  const rows = bindRows({
    'delete,backspace': () => board.deleteSelected(),
    'ctrl+d': () => board.duplicateSelected(),
    arrowleft: (e) => board.nudge(e.shiftKey ? -10 : -1, 0),
    arrowright: (e) => board.nudge(e.shiftKey ? 10 : 1, 0),
    arrowup: (e) => board.nudge(0, e.shiftKey ? -10 : -1),
    arrowdown: (e) => board.nudge(0, e.shiftKey ? 10 : 1),
    '[': () => board.reorder(-1),
    ']': () => board.reorder(1),
    s: () => board.toggleSpotlight(),
    't': () => board.addBlank(byName('note')),
    '0': () => board.recenter(),
  });
  // Every type's own rows, bound to the board's context.
  for (const t of types()) for (const k of t.keys) rows.push({ slice: t.type, keys: k.keys, desc: k.desc, when: k.when, run: (e) => k.run(ctx, e) });

  host.attachRows(rows);
  // The board's own toolbar slot: creation actions. One button, no tool. The shell renders it
  // in registration order, before the draw slice's tools.
  host.registerSlot('board', (toolbar) => mountBoardToolbar(toolbar, { onNote: () => board.addBlank(byName('note')) }));
  // The draw slice owns the tools. It publishes the active tool through the 'tool' cell and
  // the board follows it: a non-select tool clears the selection (draw on top of items).
  // The board in turn publishes 'interacted' so the draw slice can compute the mode a tool
  // switch lands in (INTERACT survives a return to the select tool). The same cell carries
  // `type()`: the interacted item's type name (or null), which app resolves every key press
  // against (core's activeScope) — a type's content keys fire only while an item of that
  // type is interacted.
  host.registerCell('interacted', { get: () => board.interacted, type: () => board.interactedType() });
  // The spotlight (dim all but the selected item). Screen state: published through the host,
  // never the store, so toggling it marks nothing dirty and schedules no save.
  host.registerCell('spotlight', { get: () => board.spotlight });
  // The live camera object itself (it is replaced on tab switch, so a getter, not a snapshot).
  host.registerCell('camera', { get: () => board.camera });
  // Placing a new item: `at` is a SCREEN point (a drop) or null (paste / picker → the
  // viewport centre, stepped down-right for each item already there so successive pastes do
  // not stack). The import slice calls this; it never learns the camera.
  host.registerCell('add', (item, at) => {
    const p = at ? board.camera.toBoard(at.x, at.y) : centreWithCascade(board);
    return board.add({ ...item, x: p.x, y: p.y });
  });
  host.onMode((_mode, tool) => board.setTool(tool ?? 'select'));
  // The themes slice publishes every theme/mode change. The board redraws its grid and
  // re-skins its views from it (the grid reads the theme's colours off the CSS variables).
  host.onTheme((themeId, mode, _userMode, palette) => {
    board.setTheme(themeId, mode, palette);
    board.grid.redraw();
  });

  // Keys reach the board so Alt-hold is tracked without pointer movement.
  document.addEventListener('keydown', (e) => board.syncModifier(e));
  document.addEventListener('keyup', (e) => board.syncModifier(e));
  // Alt released while another window has focus never delivers its keyup: without this
  // every command bar would stay lit until the next key event.
  window.addEventListener('blur', () => board.clearModifier());

  return board;
}

// The viewport centre in board space, offset by the cascade step for however many items the
// tab already holds (see geometry.cascade).
function centreWithCascade(board) {
  const p = board.camera.toBoard(window.innerWidth / 2, window.innerHeight / 2);
  const c = cascade(board.store.tab.items.length);
  return { x: p.x + c.x, y: p.y + c.y };
}
