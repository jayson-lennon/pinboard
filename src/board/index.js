// The board slice's activation. It attaches the item-verb key bindings. Item types attach
// nothing: an interacted item owns the keyboard and handles its own keys on its own element.
import { Board } from './board.js';
import { byName } from '../items/index.js';
import { mountBoardToolbar } from './toolbar.js';
import { bindBindings } from './keys.js';
import { cascade } from './geometry.js';

export function activate(host) {
  const board = new Board(host);

  const bindings = bindBindings({
    'delete,backspace': () => board.deleteSelected(),
    'ctrl+d': () => board.duplicateSelected(),
    arrowleft: (e) => board.nudge(e.shiftKey ? -10 : -1, 0),
    arrowright: (e) => board.nudge(e.shiftKey ? 10 : 1, 0),
    arrowup: (e) => board.nudge(0, e.shiftKey ? -10 : -1),
    arrowdown: (e) => board.nudge(0, e.shiftKey ? 10 : 1),
    '[': () => board.reorder(-1),
    ']': () => board.reorder(1),
    s: () => board.toggleSpotlight(),
    't': () => board.addBlank(byName('label')),
    '0': () => board.recenter(),  });

  host.attachBindings(bindings);
  // The board's own toolbar slot: creation actions. One button, no tool. The shell renders it
  // in registration order, before the draw slice's tools.
  host.registerSlot('board', (toolbar) => mountBoardToolbar(toolbar, {
    onLabel: () => board.addBlank(byName('label')),
    onCard: () => board.addBlank(byName('card')),
  }));
  // The draw slice owns the tools. It publishes the active tool through the 'tool' cell and
  // the board follows it: a non-select tool clears the selection (draw on top of items).
  // The board in turn publishes 'interacted' so the draw slice can compute the mode a tool
  // switch lands in (INTERACT survives a return to the select tool). App reads the same cell
  // as its key gate: while an item is interacted the app lets every key through to the item.
  host.registerCell('interacted', { get: () => board.anyInteracted() });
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
  // A subtitle file just landed beside a video (the import slice wrote one): every
  // mounted view of that video asks for its sidecar again. Keyed on the video's pins path
  // because one file can back several items (a duplicate, a de-duplicated re-drop), and the
  // board never names a type — a view that has nothing to re-read has no `reloadSubs`.
  host.registerCell('subsLanded', (src) => board.subsLanded(src));
  host.onMode((_mode, tool) => board.setTool(tool ?? 'select'));
  // The themes slice publishes every theme/mode change. The board redraws its grid and
  // re-skins its views from it (the grid reads the theme's colours off the CSS variables).
  host.onTheme((themeId, mode, _userMode, palette) => {
    board.setTheme(themeId, mode, palette);
    board.grid.redraw();
  });

  // Keys reach the board so Alt-hold is tracked without pointer movement. The connections
  // slice's line-hover bar is keyed to the same modifier, so it is told on the same events
  // (the pointer has not moved, but the hold state has).
  document.addEventListener('keydown', (e) => { board.syncModifier(e); host.cell('connections')?.updateHover(e); });
  document.addEventListener('keyup', (e) => { board.syncModifier(e); host.cell('connections')?.updateHover(e); });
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
