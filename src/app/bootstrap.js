// The boot list: every slice's activate, once, in order. Each call carries the constraint
// that forces its position. Nothing else in production code calls activate.
//
// The order is a dependency order, top down: what a slice PUBLISHES must exist before the
// slice that READS it activates.
import * as persist from './persist.js';
import { installHeartbeat } from './heartbeat.js';
import { installFolderGuard } from './folder.js';
import * as themes from '../themes/index.js';
import * as shell from '../shell/index.js';
import * as notes from '../notes/index.js';
import * as board from '../board/index.js';
import * as draw from '../draw/index.js';
import * as laser from '../laser/index.js';
import * as connections from '../connections/index.js';
import * as sync from '../sync/index.js';
import * as importer from '../import/index.js';
import { CONFIG } from '../core/keys.js';

export async function activateAll(host) {
  // A boot-time DOM flag, not a slice's business: with it on, the stylesheet tints every
  // selection handle's grab area so the geometry can be eyeballed while it is tuned. It is
  // on when CONFIG says so OR the URL carries ?debugHandles — the query form needs no
  // rebuild, so the geometry can be looked at on the build that is already being served.
  if (CONFIG.debugHandles || new URL(location.href).searchParams.has('debugHandles')) {
    document.documentElement.dataset.debugHandles = '1';
  }
  // 1. The folder guard before persistence: every save names the folder this page belongs
  //    to, so the guard must exist to be asked. Its token is set by main.js from the boot
  //    ping; until then a save carries an empty folder and the server refuses it, which is
  //    the correct answer for a page that has not yet confirmed which folder it is on.
  const folderGuard = installFolderGuard({
    token: host.cell('bootFolder') ?? null,
    onMismatch: () => reloadForFolder(host),
  });

  // 2. Persistence. It listens to the store for 'change'/'camera' and schedules the save, so
  //    it must be installed before any slice can emit. It saves through the guard's token, and
  //    a refused save is handed back to the guard as a mismatch. Its handle is kept: the
  //    heartbeat (below) saves through it when the server comes back.
  //
  //    It reads leadership from the HOST, not from the sync slice's handle: the sync slice
  //    activates last, and every save between here and there must already be gated by the
  //    role. The host's flag is true until the socket says otherwise, so a page alone on its
  //    board saves from its first change, exactly as it always did. The page id is read from
  //    the sync handle through a late-bound closure — null until the socket's hello names it.
  let syncHandles = null;
  const persistApi = persist.installPersistence(host, {
    folder: folderGuard.token,
    stale: folderGuard.stale,
    leader: () => host.leader,
    page: () => syncHandles?.session.page ?? null,
    roleKnown: () => host.roleKnown,
    onRoleKnown: (fn) => host.onRoleKnown(fn),
    onRefused: folderGuard.refuse,
  });

  // 2. Themes before anything is BUILT: the saved look is on screen for the very first
  //    paint (no dark-then-light flash), and the grid's first draw already reads the right
  //    colour. Discovery is async; the app waits on it.
  await themes.activate(host);

  // 3. The shell renders the rail/toolbar and installs the toaster. It must exist
  //    before any slice calls host.toast() (board's key actions do).
  const shellHandles = shell.activate(host);

  // 3b. The heartbeat: the ONE thing that decides the server is down. A failed probe raises
  //     the shell's overlay; a recovered one lowers it and saves the board unconditionally —
  //     a save refused during the outage is not rescheduled on its own, so the first moment
  //     the server is back is when the work must land. Every answer also carries the served
  //     folder, which the guard reads: a server that took the port while the tab sat idle
  //     never produces an outage, so this is the only place the swap is seen. Installed here
  //     because its callbacks close over things that must already exist: the shell's overlay
  //     (step 3), the guard (step 1) and persistence's handle (step 2).
  const heartbeat = installHeartbeat({
    // The offline edge only shows the overlay. It does NOT release the hold on saves: that
    // hold has one writer, the socket's hello, and a save let out here would reach a server
    // that has not yet named this page's role for the connection — on a restarted server it
    // is refused, and the board is left dirty with nothing to retry it. The heartbeat learns
    // the server is back BEFORE the socket does (it probes every 2 s; the socket is backing
    // off), so the save below is HELD, the board stays dirty, and the hello that follows
    // lifts the hold and resumes it. A single device still lands its edit, a moment later.
    onOffline: () => { shellHandles.offline.show(); },
    onOnline: () => { shellHandles.offline.hide(); persistApi.saveNow(); },
    onAnswer: (folder) => {
      folderGuard.observe(folder);
      // The server answered over HTTP, so it is up: the socket must be able to answer too.
      // Sync activates last (below), so on the very first probe there is no session yet.
      syncHandles?.session.beat();
    },
  });


  // 4. The board publishes the camera, 'interacted' and 'add' cells that draw, connections
  //    and import read, and the 'layers' cell: the stack of board layers. Every layer's
  //    element is built inside the board's own event surface, from its layer value, before
  //    any content slice activates — so draw, connections and notes each find their mounts
  //    and the one showing fact waiting. It subscribes to onMode/onTheme, which only fire
  //    later or replay, so it is safe here.
  const boardHandle = board.activate(host);

  // 4b. The speaker notes layer's toggle. AFTER the board, by construction: the notes slice
  //     reads the board's 'layers' cell at construction and flips the top layer's showing
  //     through it. It builds no element of its own — a layer's element is the stack's — so
  //     nothing of this slice needs to exist before the board's first render.
  const notesHandle = notes.activate(host);

  // 5. Draw reads the camera cell at construction (applyCamera) and registers its toolbar
  //    slot. It owns setTool and calls host.setMode — the board's onMode listener is
  //    already attached (step 4), so the first tool switch reaches it.
  const drawHandle = draw.activate(host);

  // 5b. Connections read the camera, the tool (through draw's 'setTool' cell) and the board's
  //     selection API, so they activate after both. Their SVG overlay and the Connect tool's
  //     button are their own.
  const connectionsHandle = connections.activate(host);

  // 6. The laser is a view-only overlay that depends on no cell: it watches the DOM for
  //    iframe items and reads the store only for the 'tab' event. It registers its toolbar
  //    slot here so the shell's render() (below) mounts it after draw's.
  const laserHandle = laser.activate(host);

  // 7. Import reads the 'add' cell on every drop; the board registered it in step 4.
  const importHandles = importer.activate(host);

  // 8. The sync slice opens the socket that decides whether this page is the leader. LAST,
  //    by construction: its first frame can name this page a follower and hand it the
  //    leader's board in the same moment, and every slice that must react — the board, which
  //    re-renders; persistence, which stops saving; the toolbar, which marks the control —
  //    has to exist and be listening first. Its role control is a toolbar slot, so it is
  //    registered before the shell renders the slots below. And persistence HOLDS every save
  //    until this frame lands: a page boots believing it leads, so the sync slice has to be
  //    the thing that says otherwise before the boot save's debounce runs out.
  syncHandles = sync.activate(host);

  // The shell renders every registered slot now that all slices have had their turn.
  shellHandles.toolbar.render(host);
  // The laser's slot handles (its button and colour chip) exist only now that it is mounted;
  // hand them back so the slice can mark its active state. app is the only place that may
  // name both slices.
  laserHandle.attachUi(shellHandles.toolbar.handle('laser'));

  return { shell: shellHandles, notes: notesHandle, board: boardHandle, draw: drawHandle, connections: connectionsHandle, laser: laserHandle, import: importHandles, sync: syncHandles, heartbeat, folderGuard };
}

// The page is stale: its server serves another project folder. A reload is the whole fix —
// it re-reads the new folder's board and re-mounts its pins and theme. The reload is
// deferred one frame so the mismatch's own answer has fully unwound: nothing else this page
// does (a pending save, a beacon on unload) can run against the wrong folder first.
function reloadForFolder(host) {
  host.toast('This page belongs to another project folder; reloading');
  setTimeout(() => location.reload(), 0);
}
