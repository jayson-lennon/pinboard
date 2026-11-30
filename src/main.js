// pinboard bootstrap: load the board, build the shell, route keys.
import { Store, makeTab, normalize, serialize } from './state.js';
import { BINDINGS } from './bindings.js';
import { eventToKey, isTextInput, lookup } from './keymap.js';
import { Shell } from './tabs.js';

const app = document.getElementById('app');
const store = new Store();
let shell;

async function loadBoard() {
  try {
    const r = await fetch('board.json', { cache: 'no-store' });
    if (r.ok) return await r.json();
  } catch { /* no board yet */ }
  return null;
}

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
  const body = serialize(store.board);
  try {
    await fetch('save', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
  } catch { /* retry on next change */ }
}
function saveOnUnload() {
  if (!store.dirty) return;
  navigator.sendBeacon('save', serialize(store.board));
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveOnUnload(); });
window.addEventListener('pagehide', saveOnUnload);
window.addEventListener('beforeunload', saveOnUnload);

// ---------- tab operations (lives here until board.js needs them) ----------
function selectTab(i) {
  const b = store.board;
  if (i < 0 || i >= b.tabs.length) return;
  if (b.currentTab === i) return;
  saveNow(); // persist the outgoing tab's camera before switching
  store.board.currentTab = i;
  store.emit('change', { label: 'select tab' });
}
function newTab() {
  const b = store.board;
  const t = makeTab(`Tab ${b.tabs.length + 1}`);
  b.tabs.splice(b.currentTab + 1, 0, t);
  store.board.currentTab = b.currentTab + 1;
  store.emit('change', { label: 'new tab' });
  scheduleSave();
}
function deleteTab(i) {
  const b = store.board;
  if (b.tabs.length <= 1) { shell.toast('At least one tab is required'); return; }
  if (!confirm(`Delete tab "${b.tabs[i].name}"?`)) return;
  b.tabs.splice(i, 1);
  if (store.board.currentTab >= b.tabs.length) store.board.currentTab = b.tabs.length - 1;
  else if (i < store.board.currentTab) store.board.currentTab -= 1;
  store.emit('change', { label: 'delete tab' });
  scheduleSave();
}

// ---------- keys ----------
function onKeydown(e) {
  if (isTextInput(e.target)) return;
  const key = eventToKey(e);
  if (!key) return;
  const scope = 'always';
  const b = lookup(BINDINGS, key, scope);
  if (!b) return;
  const actions = {
    v: () => setTool('select'), p: () => setTool('freehand'), l: () => setTool('line'),
    a: () => setTool('arrow'), r: () => setTool('rect'), o: () => setTool('ellipse'), e: () => setTool('eraser'),
    n: newTab, f2: () => shell.renameCurrent(),
    pageup: () => selectTab(store.board.currentTab - 1), pagedown: () => selectTab(store.board.currentTab + 1),
    'shift+delete': () => deleteTab(store.board.currentTab),
    'ctrl+z': undo, 'ctrl+shift+z': redo, 'ctrl+y': redo, h: () => shell.toggleHidden(),
  };
  const fn = actions[key];
  if (fn) { e.preventDefault(); fn(); }
}
function setTool(tool) {
  const drawing = tool !== 'select';
  shell.setMode(drawing ? 'DRAW' : 'BOARD', drawing ? tool : null);
  document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
}
function undo() { if (store.history.undo()) store.emit('change', { label: 'undo' }); }
function redo() { if (store.history.redo()) store.emit('change', { label: 'redo' }); }

// ---------- boot ----------
async function main() {
  const raw = await loadBoard();
  if (raw) store.board = normalize(raw);
  shell = new Shell(store, { onSelectTab: selectTab, onNewTab: newTab, onDeleteTab: deleteTab });
  app.addEventListener('pinboard:tool', (e) => setTool(e.detail.tool));
  document.addEventListener('keydown', onKeydown);
  store.on((kind) => { if (kind === 'change') scheduleSave(); });
  setTool('select');
  shell.toast('pinboard ready');
  app.__pinboard = { shell, store, setTool }; // test hook
}
main();
