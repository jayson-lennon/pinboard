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
  const persistApi = persist.installPersistence(host, {
    folder: folderGuard.token,
    stale: folderGuard.stale,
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
    onOffline: () => shellHandles.offline.show(),
    onOnline: () => { shellHandles.offline.hide(); persistApi.saveNow(); },
    onAnswer: folderGuard.observe,
  });

  // 3c. The speaker notes layer: the overlay, the notes item layer, and the board-wide flag
  //     for which layer is showing. BEFORE the board, by construction: the board's constructor
  //     reads the notes item layer element out of the document, so it must already exist. The
  //     flag is published through host.setLayer, and the board subscribes with host.onLayer,
  //     which replays the current value to a late subscriber — so the board still learns it
  //     even though the flag's first publish happened here, before the board existed.
  const notesHandle = notes.activate(host);

  // 4. The board publishes the camera, 'interacted' and 'add' cells that draw and import
  //    read. It subscribes to onMode/onTheme/onLayer, which only fire later or replay, so it
  //    is safe here.
  const boardHandle = board.activate(host);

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

  // The shell renders every registered slot now that all slices have had their turn.
  shellHandles.toolbar.render(host);
  // The laser's slot handles (its button and colour chip) exist only now that it is mounted;
  // hand them back so the slice can mark its active state. app is the only place that may
  // name both slices.
  laserHandle.attachUi(shellHandles.toolbar.handle('laser'));

  return { shell: shellHandles, notes: notesHandle, board: boardHandle, draw: drawHandle, connections: connectionsHandle, laser: laserHandle, import: importHandles, heartbeat, folderGuard };
}

// The page is stale: its server serves another project folder. A reload is the whole fix —
// it re-reads the new folder's board and re-mounts its pins and theme. The reload is
// deferred one frame so the mismatch's own answer has fully unwound: nothing else this page
// does (a pending save, a beacon on unload) can run against the wrong folder first.
function reloadForFolder(host) {
  host.toast('This page belongs to another project folder; reloading');
  setTimeout(() => location.reload(), 0);
}
