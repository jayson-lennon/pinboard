// The shell slice: tab rail, status strip, hide-for-recording, toasts, the shortcuts popup,
// the rail's resize handle, and the toolbar container. It contributes all of it through
// activate(host) and names no tool, item type, or theme mode — those belong to the slices
// that register toolbar slots and key rows.
//
// Key rows it owns: n (new tab), f2 (rename), pageup/pagedown (prev/next tab),
// ctrl+shift+d (duplicate tab), shift+delete (delete tab), h (hide chrome),
// shift+/ (shortcuts popup; escape closes it).
import { Tabs } from './tabs.js';
import { RailResize } from './rail-resize.js';
import { Status } from './status.js';
import { Hide } from './hide.js';
import { Toasts } from './toast.js';
import { Toolbar } from './toolbar.js';
import { Help } from './help.js';
import { bindRows } from './keys.js';

export function activate(host) {
  const tabs = new Tabs(host);
  // After Tabs: it applies the rail's side and width on construction, so the strip CSS keys
  // off (data-rail-side, --rail-w) is already in place when the handle exists.
  const railResize = new RailResize(host, document.getElementById('rail-resize'));
  const status = new Status(host, document.getElementById('status'));
  const hide = new Hide(host);
  const toasts = new Toasts(host);
  const toolbar = new Toolbar();
  // Built before the rows are attached: the help row's run closes over it.
  const help = new Help(host);
  const handles = { tabs, railResize, status, hide, toasts, toolbar, help };

  const board = host.store().board;
  host.attachRows(bindRows({
    n: () => tabs.newTab(),
    'ctrl+shift+d': () => tabs.duplicate(),
    f2: () => tabs.renameCurrent(),
    pageup: () => tabs.select(board.currentTab - 1),
    pagedown: () => tabs.select(board.currentTab + 1),
    'shift+delete': () => tabs.remove(board.currentTab),
    h: () => hide.toggle(),
    // Both keys of this row run the same toggle: ? opens, ? or Escape closes.
    'shift+/': () => help.toggle(),
  }));

  // Toolbar slots render after every slice has registered one (app calls renderToolbar at
  // the end of activateAll). Exposed on the shell handle for that.
  return handles;
}
