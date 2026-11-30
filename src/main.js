// pinboard bootstrap: load the board, build shell + board, route keys, import files.
import { Store, makeTab, normalize, serialize, uid } from './state.js';
import { BINDINGS } from './bindings.js';
import { eventToKey, isTextInput, lookup } from './keymap.js';
import { CONFIG } from './keys.js';
import { Shell } from './tabs.js';
import { Board } from './board.js';
import { DrawLayer } from './draw.js';
import { importFiles } from './import.js';

const app = document.getElementById('app');
const store = new Store();
let shell, board, draw;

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
// H with text selected in an interacted PDF → persistent highlight in the current pen
// colour. Returns true when it highlighted (so H does not ALSO toggle hide-for-recording).
function pdfHighlight() {
  const it = board.selectedItem();
  if (!it || it.type !== 'pdf' || board.interacted !== it.id) return false;
  const h = board.views.get(it.id)?.addHighlight(uid('hl'), draw.color);
  if (!h) return false; // no selection inside this PDF's text layer
  store.history.push({
    label: 'highlight',
    undo: () => { const i = it.highlights.indexOf(h); if (i >= 0) it.highlights.splice(i, 1); board.views.get(it.id)?.refreshHighlights(); },
    redo: () => { if (!it.highlights.includes(h)) it.highlights.push(h); board.views.get(it.id)?.refreshHighlights(); },
  });
  store.emit('change', { label: 'highlight' });
  shell.toast('Highlight added — click it to remove');
  return true;
}
// Click a highlight in INTERACT → delete it (undoable). Called by the pdf view via board.
function pdfRemoveHighlight(it, id) {
  const h = board.views.get(it.id)?.removeHighlight(id);
  if (!h) return;
  store.history.push({
    label: 'remove highlight',
    undo: () => { it.highlights.push(h); board.views.get(it.id)?.refreshHighlights(); },
    redo: () => { const i = it.highlights.indexOf(h); if (i >= 0) it.highlights.splice(i, 1); board.views.get(it.id)?.refreshHighlights(); },
  });
  store.emit('change', { label: 'remove highlight' });
}
// After undo/redo every PDF view re-draws its highlights from the model.
function refreshPdfViews() {
  for (const it of store.tab.items) if (it.type === 'pdf') board.views.get(it.id)?.refreshHighlights();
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
  // H has two jobs. With text selected in an interacted PDF it makes a highlight;
  // otherwise it toggles hide-for-recording. The documented hide binding wins if the
  // two ever conflict (Decision Rules) — highlighting simply does nothing without a
  // real selection, and the key falls through to hide.
  h: () => { if (!pdfHighlight()) shell.toggleHidden(); },
  i: () => document.getElementById('file-input').click(),
};
function undo() { if (store.history.undo()) { refreshPdfViews(); store.emit('change', { label: 'undo' }); } }
function redo() { if (store.history.redo()) { refreshPdfViews(); store.emit('change', { label: 'redo' }); } }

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
  shell = new Shell(store, { onSelectTab: selectTab, onNewTab: newTab, onDeleteTab: deleteTab });
  board = new Board(store, shell, { pdfRemoveHighlight });
  draw = new DrawLayer(store, shell, board, document.getElementById('draw-layer'));
  app.addEventListener('pinboard:tool', (e) => setTool(e.detail.tool));
  app.addEventListener('pinboard:color', (e) => setColor(e.detail.color));
  app.addEventListener('pinboard:width', (e) => setWidth(e.detail.width));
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
  app.__pinboard = { shell, store, board, draw, setTool, setColor, setWidth }; // test hook
}
main();
