// The shell slice: tab rail, hide-for-recording, toasts, the importing indicator, the shortcuts popup, the rail's
// resize handle, the toolbar container, and the server-offline overlay. It contributes all
// of it through activate(host) and names no tool, item type, or theme mode — those belong
// to the slices that register toolbar slots and key bindings.
//
// It also mirrors the current mode onto #app as data-mode (board | interact | draw). That is
// the one thing the mode is written to the page for: the stylesheet keys off it. The mode is
// not DISPLAYED anywhere — the interacted item's amber outline and the draw cursor are the
// on-screen signals — so nothing here formats a label.
//
// Key bindings it owns: f2 (rename), pageup/pagedown (prev / next tab, where next inserts a
// tab at the end of the rail when the current tab holds content), ctrl+shift+d (duplicate
// tab), shift+delete (delete tab), h (hide chrome), shift+/ (shortcuts popup; escape closes
// it). New tab has no key: the rail's + button and PageDown at the end of the rail make one.
import { Tabs } from './tabs.js';
import { RailResize } from './rail-resize.js';
import { Hide } from './hide.js';
import { Toasts } from './toast.js';
import { Importing } from './importing.js';
import { Toolbar } from './toolbar.js';
import { Help } from './help.js';
import { Offline } from './offline.js';
import { bindBindings } from './keys.js';

export function activate(host) {
  const tabs = new Tabs(host);
  // After Tabs: it applies the rail's side and width on construction, so the strip CSS keys
  // off (data-rail-side, --rail-w) is already in place when the handle exists.
  const railResize = new RailResize(host, document.getElementById('rail-resize'));
  // The page's mode flag, written on every change and once now: the stylesheet keys off it.
  const app = document.getElementById('app');
  const setModeFlag = (mode) => { app.dataset.mode = String(mode).toLowerCase(); };
  host.onMode(setModeFlag);
  setModeFlag(host.mode);
  const hide = new Hide(host);
  const toasts = new Toasts(host);
  // After Toasts, beside it: a persistent counter, not a toast. Its cell must exist
  // before the import slice's first drop reads it.
  const importing = new Importing(host);
  const toolbar = new Toolbar();
  // Built before the bindings are attached: the help binding's run closes over it.
  const help = new Help(host);
  // The server-offline overlay. Built here so its 'offline' cell exists before app's key
  // dispatcher and the heartbeat (installed later in bootstrap) read it.
  const offline = new Offline(host);
  const handles = { tabs, railResize, hide, toasts, importing, toolbar, help, offline };

  const board = host.store().board;
  host.attachBindings(bindBindings({
    'ctrl+shift+d': () => tabs.duplicate(),
    f2: () => tabs.renameCurrent(),
    pageup: () => tabs.select(board.currentTab - 1),
    pagedown: () => tabs.pageDown(),
    'shift+delete': () => tabs.remove(board.currentTab),
    h: () => hide.toggle(),
    // Both keys of this binding run the same toggle: ? opens, ? or Escape closes.
    'shift+/': () => help.toggle(),
  }));

  // Toolbar slots render after every slice has registered one (app calls renderToolbar at
  // the end of activateAll). Exposed on the shell handle for that.
  return handles;
}
