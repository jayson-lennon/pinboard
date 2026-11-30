// pinboard bootstrap: load the board, build shell + board, route keys, import files.
import { Store, makeTab, normalize, serialize, uid } from './core/state.js';
import { BINDINGS } from './bindings.js';
import { eventToKey, isTextInput, lookup } from './core/keymap.js';
import { CONFIG } from './core/keys.js';
import { Shell } from './tabs.js';
import { Board } from './board.js';
import { DrawLayer } from './draw.js';
import { importFiles } from './import.js';
import { Themes } from './themes.js';
import { resolveTm } from './items/docframe.js';

const app = document.getElementById('app');
const store = new Store();
let shell, board, draw, themes;

// ---------- persistence ----------
let saveTimer = null;
function scheduleSave(delay = 1000) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, delay);
}
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  store.dirty = false;
  try {
    await fetch('save', { method: 'POST', body: serialize(store.board), headers: { 'Content-Type': 'application/json' } });
  } catch { store.dirty = true; }
}
function saveOnUnload() {
  if (!store.dirty) return;
  navigator.sendBeacon('save', serialize(store.board));
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveOnUnload(); });
window.addEventListener('pagehide', saveOnUnload);

// ---------- tabs ----------
function selectTab(i) {
  const b = store.board;
  if (i < 0 || i >= b.tabs.length || b.currentTab === i) return;
  const from = b.currentTab;
  // Flip the index BEFORE emitting: 'tab' makes the board teardown + re-render from
  // store.tab, which must already be the NEW tab or the old tab's wrappers get
  // re-created and orphaned (the "ghost" that stayed on screen after a switch).
  b.currentTab = i;
  store.emit('tab', { from, to: i }); // board persists camera + teardown
  store.emit('change', { label: 'select tab' });
  scheduleSave();
}
function newTab() {
  const b = store.board;
  b.tabs.splice(b.currentTab + 1, 0, makeTab(`Tab ${b.tabs.length + 1}`));
  selectTab(b.currentTab + 1);
}
// Deep-copy the current tab — same items (new ids), strokes (new ids), camera, and
// the name with " (copy)" — inserted right after itself and selected. Undoable like
// every other board change. Ids are re-generated so undo/redo on one copy can never
// touch the other's arrays, and highlights (Phase 5) ride along inside each item.
function duplicateTab() {
  const b = store.board;
  const i = b.currentTab;
  const copy = structuredClone(b.tabs[i]);
  copy.id = uid('tab');
  copy.name = uniqueTabName(`${b.tabs[i].name} (copy)`);
  for (const it of copy.items) it.id = uid('it');
  for (const s of copy.strokes) s.id = uid('st');
  b.tabs.splice(i + 1, 0, copy);
  selectTab(i + 1);
  store.history.push({
    label: 'duplicate tab',
    undo: () => { const k = b.tabs.indexOf(copy); if (k >= 0) b.tabs.splice(k, 1); if (b.currentTab >= b.tabs.length) b.currentTab = b.tabs.length - 1; store.emit('tab'); store.emit('change', { label: 'undo duplicate tab' }); },
    redo: () => { b.tabs.splice(i + 1, 0, copy); b.currentTab = i + 1; store.emit('tab'); store.emit('change', { label: 'redo duplicate tab' }); },
  });
  shell.toast(`Duplicated "${b.tabs[i].name}"`);
  scheduleSave();
}
// "<name> (copy)", or " (copy 2)", " (copy 3)"… when that name is already taken.
function uniqueTabName(base) {
  const names = new Set(store.board.tabs.map((t) => t.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}
function deleteTab(i) {
  const b = store.board;
  if (b.tabs.length <= 1) { shell.toast('At least one tab is required'); return; }
  if (!confirm(`Delete tab "${b.tabs[i].name}"?`)) return;
  b.tabs.splice(i, 1);
  if (b.currentTab >= b.tabs.length) b.currentTab = b.tabs.length - 1;
  else if (i < b.currentTab) b.currentTab -= 1;
  store.emit('tab');
  store.emit('change', { label: 'delete tab' });
  scheduleSave();
}

// ---------- tools / mode ----------
function setTool(tool) {
  board.setTool(tool);
  draw.setTool(tool);
  const drawing = tool !== 'select';
  shell.setMode(drawing ? 'DRAW' : (board.interacted ? 'INTERACT' : 'BOARD'), drawing ? tool : null);
  document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
}
function setColor(color) {
  draw.setColor(color);
  shell.setActiveColor(color);
}
function setWidth(w) {
  draw.setWidth(w);
  shell.setActiveWidth(w);
}

// ---------- theme ----------
// The one place a theme/mode change lands, whether it came from the toolbar, a saved
// board.json on boot, or the OS flipping while in system mode. Not undoable (like railSide).
async function applyThemeState(mode, preferred) {
  const theme = await themes.setMode(mode, preferred);
  if (!theme) return theme;
  // Remember what is on screen. A saved theme that is not installed resolved to the
  // fallback; write THAT back so board.json never names a missing theme.
  store.board.theme = theme.id;
  store.board.mode = themes.mode;
  return theme;
}
function onThemeChange(theme) {
  const mode = theme.mode;
  shell.setThemeState(theme.id, themes.mode, themes.ofMode(mode));
  board?.grid.redraw();
  // Doc frames (text / markdown) carry their own stylesheet, built for the PAIR of TextMate
  // palettes the installed light and dark theme files declare (tm=). Same pair + a mode change
  // just flips data-mode on each frame; a theme picked whose tm= differs re-renders them.
  board?.setTheme(themes.current, mode, palettePair());
  scheduleSave();
  store.dirty = true;
}
// The two TextMate palettes documents are built for: whatever the installed light and dark
// theme files NAME in their headers, resolved against the bundled registry. This is the only
// place the pair is decided, and it asks the theme files — not the mode — for the colours.
function palettePair() {
  const pick = (mode) => {
    const t = themes.resolve(mode, store.board.theme);
    return resolveTm(t?.tm, mode);
  };
  return { light: pick('light'), dark: pick('dark') };
}
function cycleMode(mode) { applyThemeState(mode, store.board.theme).then(onThemeChange); }
function pickTheme(id) { applyThemeState(store.board.mode, id).then(onThemeChange); }

// ---------- item actions ----------
function selectedVideo() {
  const it = board.selectedItem();
  if (!it || it.type !== 'video') return null;
  return board.views.get(it.id);
}
function pdfPage(delta) {
  const it = board.selectedItem();
  if (!it || it.type !== 'pdf') return;
  board.pdfGoTo(it, (it.page ?? 1) + delta);
}
function videoMark(which) {
  const v = selectedVideo();
  if (!v) { shell.toast('Select a video item first'); return; }
  const t = v.mark(which);
  store.emit('change', { label: 'video mark' });
  shell.toast(`${which} mark: ${t.toFixed(2)}s`);
}
const ITEM_KEYS = {
  delete: () => board.deleteSelected(),
  backspace: () => board.deleteSelected(),
  'ctrl+d': () => board.duplicateSelected(),
  arrowleft: (e) => board.nudge(e.shiftKey ? -10 : -1, 0),
  arrowright: (e) => board.nudge(e.shiftKey ? 10 : 1, 0),
  arrowup: (e) => board.nudge(0, e.shiftKey ? -10 : -1),
  arrowdown: (e) => board.nudge(0, e.shiftKey ? 10 : 1),
  '[': () => board.reorder(-1),
  ']': () => board.reorder(1),
  'ctrl+pageup': () => pdfPage(-1),
  'ctrl+pagedown': () => pdfPage(1),
  home: () => videoMark('start'),
  end: () => videoMark('end'),
  'shift+home': () => { const v = selectedVideo(); if (v) { v.clearMarks(); store.emit('change', { label: 'clear marks' }); } },
};
const ALWAYS_KEYS = {
  v: () => setTool('select'), p: () => setTool('freehand'), l: () => setTool('line'),
  a: () => setTool('arrow'), r: () => setTool('rect'), o: () => setTool('ellipse'), e: () => setTool('eraser'),
  n: newTab, f2: () => shell.renameCurrent(),
  'ctrl+shift+d': duplicateTab,
  pageup: () => selectTab(store.board.currentTab - 1),
  pagedown: () => selectTab(store.board.currentTab + 1),
  'shift+delete': () => deleteTab(store.board.currentTab),
  'ctrl+z': undo, 'ctrl+shift+z': redo, 'ctrl+y': redo,
  // H hides the chrome for recording. (Highlighting is the pdf.js viewer's own tool
  // inside a PDF item — select text, click Highlight — so H has one job again; D-14 is
  // resolved by that.)
  h: () => shell.toggleHidden(),
  i: () => document.getElementById('file-input').click(),
};
function undo() { if (store.history.undo()) store.emit('change', { label: 'undo' }); }
function redo() { if (store.history.redo()) store.emit('change', { label: 'redo' }); }

function onKeydown(e) {
  if (isTextInput(e.target)) return;
  board.syncModifier(e);
  const key = eventToKey(e);
  if (!key) return;
  const scope = board.selected.size ? 'items' : 'always';
  // Shift is a constraint modifier (nudge 10px, etc.): "shift+arrowdown" falls back to
  // the plain "arrowdown" binding and the handler reads e.shiftKey. Only when the
  // shift-chord itself is not a binding (shift+delete / shift+home are real bindings).
  const plain = key.startsWith('shift+') ? key.slice(6) : key;
  const useKey = lookup(BINDINGS, key, scope) ? key : (lookup(BINDINGS, plain, scope) ? plain : null);
  if (!useKey) return;
  const fn = ALWAYS_KEYS[useKey] || ITEM_KEYS[useKey];
  if (fn) { e.preventDefault(); fn(e); }
}
function onKeyup(e) { if (!isTextInput(e.target)) board.syncModifier(e); }

// ---------- import: drop / paste / picker ----------
async function addFiles(files, at) {
  for (const f of files) {
    const info = await importFiles([f]);
    for (const it of info) {
      const { x, y } = at || board.camera.toBoard(innerWidth / 2, innerHeight / 2);
      board.add({ ...it, x, y });
    }
  }
  scheduleSave();
}
function onDrop(e) {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  addFiles(files, board.camera.toBoard(e.clientX, e.clientY));
}
function onPaste(e) {
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  addFiles(files);
}

// ---------- boot ----------
async function main() {
  // The server answers 204 when no board exists yet (fresh project); start empty then.
  try {
    const r = await fetch('board.json', { cache: 'no-store' });
    if (r.status === 200) store.board = normalize(await r.json());
  } catch { /* start empty */ }
  // Theme before anything is built: the saved look is on screen for the very first paint
  // (no dark-then-light flash), and the grid's first draw already reads the right colour.
  // Themes are discovered from build/themes/ at startup (GET /themes — no manifest), so a
  // theme file dropped into the folder is live on the next load. Discovery failing degrades
  // to the dark fallback in styles.css rather than blocking the app.
  themes = new Themes(await Themes.discover());
  await applyThemeState(store.board.mode, store.board.theme);
  shell = new Shell(store, { onSelectTab: selectTab, onNewTab: newTab, onDeleteTab: deleteTab });
  board = new Board(store, shell);
  draw = new DrawLayer(store, shell, board, document.getElementById('draw-layer'));
  // The OS flipping while in system mode goes Themes → apply(); route it through the same
  // onThemeChange the toolbar uses so controls, grid, doc frames and board.json all follow.
  themes.onChange = onThemeChange;
  onThemeChange(themes.current ? themes.get(themes.current) : { id: store.board.theme, mode: 'dark' });
  app.addEventListener('pinboard:tool', (e) => setTool(e.detail.tool));
  app.addEventListener('pinboard:color', (e) => setColor(e.detail.color));
  app.addEventListener('pinboard:width', (e) => setWidth(e.detail.width));
  app.addEventListener('pinboard:mode', (e) => cycleMode(e.detail.mode));
  app.addEventListener('pinboard:theme', (e) => pickTheme(e.detail.theme));
  setColor(CONFIG.defaultColor);
  setWidth(CONFIG.defaultWidth);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('keyup', onKeyup);
  app.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  app.addEventListener('drop', onDrop);
  document.addEventListener('paste', onPaste);
  document.getElementById('file-input').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
  store.on((kind) => { if (kind === 'change' || kind === 'camera') scheduleSave(); });
  // camera changes emit 'camera' (not 'change'); make sure they reach disk.
  store.on((kind) => { if (kind === 'camera') store.dirty = true; });
  setTool('select');
  shell.toast('pinboard ready');
  app.__pinboard = { shell, store, board, draw, themes, setTool, setColor, setWidth }; // test hook
}
main();
