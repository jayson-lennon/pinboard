# Task Contract — pinboard

A local web app for recording a video: a vertical tab rail where each tab is an infinite whiteboard holding PDF pages, images, video ranges, and live HTML, with a drawing layer on top. State lives in files in the project folder. Minimal Python stdlib backend.

## 1. Problem

Recording material lives in five places (Zotero exports, corpus files on disk, handwritten notes, a markdown rundown, downloaded clips) with no tool that holds mixed media in serial order and shows the right thing with one keypress. OBS is unconfigurable and crashes for this user; a browser session is not crash-safe; Zotero is heavy and exports to a format nothing displays. The user needs one folder that *is* the show: tabs in playback order, each tab a board of exactly the material for that beat, nothing lost on close or crash.

## 2. End State

Checkable facts. A stranger can confirm each without asking what was meant.

**App shell**
- Opening `http://localhost:<port>/` in a browser shows the pinboard app. It is served by `server.py` started from the project folder; the folder it is started in is the project.
- A **vertical tab rail** is docked to the left or right edge (setting, persisted). Tabs are shown in order top to bottom. The tab order is the show's order.
- Tabs can be **renamed** (double-click label, or a rename key) and **reordered by dragging**. New tab key creates a tab after the current one. A tab can be deleted with confirmation.
- A **status strip** sits directly above the tab rail, in the rail's area. It shows: current mode (**BOARD** / **INTERACT** / **DRAW** + tool name), the configured interact modifier (e.g. "Alt = interact"), the current tab name, and the position as `n / total`. Mode is color-coded: neutral for BOARD, amber for INTERACT, the active stroke color for DRAW.
- **Tab navigation keys** move to previous/next tab. Each tab restores its own camera (pan/zoom) exactly as left.
- **Hide-for-recording** (one key toggle): rail, status strip, and toolbar collapse to the screen edges and **slide out when the pointer approaches** the edge; they retract when the pointer leaves. Toggling off restores them permanently.

**Board**
- Each tab is an **infinite canvas**. Pan by dragging empty board or middle-mouse drag anywhere (including over items). Wheel zooms around the cursor. `Shift+wheel` scrolls horizontally. Trackpad two-finger pans. Camera per tab is persisted.
- **Items** sit on the board at `{x, y, w, h, rotation}` in board coordinates, applied via CSS transform on a DOM wrapper. Item types:
  - **PDF** — rendered via pdf.js, pinned to a stored page number. The same PDF file may appear as multiple items at different pages.
  - **Image** — any browser-supported image.
  - **Video** — stored `start` and `end` times (seconds). Play starts at `start` and stops at `end`. If `end` is unset, plays to the file's end. A "set mark" key updates `start`/`end` from the current playhead; scrubbing alone never changes the stored marks.
  - **HTML** — a local HTML file (SingleFile capture or a self-contained interactive page) rendered live in an `<iframe>`, scripts enabled.
- **Adding items**: drag-and-drop files from the file manager onto the board; paste an image from the clipboard; "Add file" key opens a file picker. Dropped/picked files are **copied into `media/`** and the item references the copy; the original is untouched. Name collisions are resolved with a numeric suffix.
- **Selected item** shows DOM handles: four corner resize grips and one rotation grip. `Shift` while resizing locks aspect ratio. Handles behave identically for every item type.
- Items can be moved (drag), resized, rotated, deleted (Delete/Backspace), duplicated (Ctrl+D), and nudged with arrow keys when selected. Items are organized in z-order; "bring forward / send backward" keys exist.
- **Interaction shield**: every item has a transparent overlay that intercepts pointer events so the board receives pan/zoom/drag everywhere. **Alt+click (or holding Alt while over an item) drops the shield for that item while held.** **Double-click toggles interact on that item** (persistent until clicking off the item or toggling again). In interact mode the item receives real mouse/keyboard events (PDF scrolls, video plays via native controls, HTML runs). The interact modifier is a config value (default Alt).
- **Space is not bound to anything, anywhere.** Video playback uses the native controls (click to play/pause, scrubber). No keyboard binding exists for video.
- `Shift` is the constraint key only (aspect lock on resize, straight lines/arrows when drawing). `Ctrl` is reserved for browser zoom and app-wide shortcuts (undo/redo/duplicate/save); it is not a mode modifier.

**Drawing layer**
- A canvas layer renders **above all items** with `pointer-events: none` except when a drawing tool is active. Tools: **freehand, line, arrow, rectangle, ellipse**. Color picker (palette + custom), stroke width, and **undo/redo** (Ctrl+Z / Ctrl+Shift+Z) that covers strokes **and** item transforms/creates/deletes in one history.
- Drawing uses **Konva**. Strokes are stored as plain data in `board.json` per tab.
- Selecting the "select" tool (V) returns pointer handling to item manipulation; drawing tools take pointer priority when active.
- Eraser: deletes a stroke on click; whole-stroke only.

**Persistence and server**
- `board.json` in the project folder holds: rail side, tabs (id, name, order), per-tab camera, items, strokes, and the current tab index. **Autosave**: debounced ~1 s after any change, plus on tab switch and on page unload (navigator.sendBeacon or sync fetch).
- `server.py` is **Python stdlib only** (`http.server` + `json` + `shutil` + `mimetypes`). It: serves the project folder statically; `POST /save` writes `board.json` atomically (temp file + rename); `POST /import` receives a file (multipart or raw body with filename header) and writes it to `media/`, returning the stored path; `GET /snapshot?path=` is not needed in this scope (SingleFile captures are files the user drops). Static serving supports **HTTP `Range`** so video seeking works.
- On load, the app fetches `board.json`; if absent, it starts with one empty tab and creates the file on first save.
- Close, crash, or reboot loses nothing that was on screen at least one second before.

**Build and delivery**
- Front end is **vanilla JS (ES modules)**, bundled with **esbuild** into `build/`. Dependencies via npm: `konva`, `pdfjs-dist`; dev: `esbuild`. No React, no CDN, no runtime network fetches. `npm run build` produces `build/index.html`, `build/bundle.js`, and copies the pdf.js worker.
- `server.py` serves `build/` at `/` and the project folder (media/, board.json) alongside.
- `README.md` is a **simple user guide**: how to start the app, how to add a tab, add items (each type), draw, interact with an item, hide the UI for recording, and the **complete keybind list**. No technical/implementation information.
- `LICENSE` file contains the **AGPL-3.0** text (GNU AGPL v3, full text).
- `AGENTS.md` at the repo root defines the project's `test` and `lint` roles (see Verification).
- `.agents/RECORD.md` exists with the Canonical Preamble and the entries in §12.

**Final inventory**
```
pinboard/
  AGENTS.md             # defines test + lint roles for the done-gate
  LICENSE               # AGPL-3.0 full text
  README.md             # simple user guide + keybind list
  package.json          # scripts: build; deps: konva, pdfjs-dist; devDeps: esbuild
  server.py             # stdlib HTTP server: static + /save + /import, Range support
  src/
    index.html
    styles.css
    main.js             # bootstrap, load/save, top-level key handling
    state.js            # board model, history (undo/redo), serialization
    tabs.js             # rail, status strip, reorder/rename, hide-for-recording
    board.js            # pan/zoom camera, item layer, selection, handles
    items/
      pdf.js  image.js  video.js  html.js   # per-type item views
    draw.js             # Konva layer, tools, stroke model
    keys.js             # keymap + config (interact modifier, hide key)
    ui/                 # toolbar, color picker, toasts (minimal)
  build/                # committed output of npm run build
  board.json            # created at runtime
  media/                # created at runtime; imported files
  .agents/RECORD.md
```

**Done when**: from a fresh clone, `npm install && npm run build && python3 server.py`, open the page — drop a PDF, a video, an HTML file, and an image onto a tab; draw an arrow across them; double-click the video and play a marked range; press the hide key and the chrome slides away and returns on pointer approach; kill the server, restart it, reload — and the board is exactly as left, with undo history for the session intact only for the current session (history is not persisted; board content is).

## 3. Invariants

Enforced throughout, not only at the end. Checkable by inspection unless noted.

1. **`board.json` is the single source of truth for board content.** No board state lives only in memory or `localStorage`. Check: grep for `localStorage` in `src/` returns no board-state usage (UI preferences that are not board content, e.g. last tool, may use it, but nothing that would be lost on another machine).
2. **The server is stdlib-only.** `server.py` imports only modules in Python's standard library. Check: `python3 -c "import ast,sys; ..."` or by reading imports; no `requirements.txt` with runtime deps.
3. **No runtime network fetches.** All JS, fonts, workers are served from `build/` or `media/`. Check: grep `src/` for `http://`/`https://` returns only comments or user-content paths; browser devtools Network tab shows only localhost requests on load (manual check in the visual test).
4. **Space is unbound.** Check: grep `src/` for key handlers matching `' '` / `'Space'` / `code === 'Space'` returns nothing that calls `preventDefault` or performs an action.
5. **Strokes render above items; items render above the board background.** Check: DOM order in `index.html`/`board.js` — canvas layer appended after item layer; CSS `z-index` consistent.
6. **Dropped files are copied into `media/`; items reference `media/...` paths.** Check: item `src` fields in `board.json` all begin with `media/`; `server.py` import handler writes under `media/` and rejects path traversal (`..`, absolute paths).
7. **Undo/redo covers both strokes and item changes in one stack.** Check: perform a stroke then move an item; Ctrl+Z twice reverts both in reverse order.
8. **`/save` writes atomically.** Check: handler writes to a temp file in the same directory and `os.replace`s it; no partial writes possible.
9. **Every end-state keybind is listed in README's keybind table** and every README keybind exists in `keys.js`. Check: cross-reference script (see Verification).

## 4. Decision Rules

Calls the implementer resolves without asking.

- **Key assignment.** When a new binding is needed: prefer single keys over chords for daily actions (tool select, hide, tab nav); `Ctrl` for app-wide/history actions; `Shift` only as a constraint; `Alt` only as the interact modifier (configurable). Never bind `Space`, `Escape` (reserved for "exit current mode / clear selection"), `Enter`, or `Tab` (reserved for focus navigation when the UI is visible). Tiebreak: the key the design tool the user is known to use (Zed) does not use for editing. Document every binding in README.
- **Where code lives.** A module goes in `src/items/` if it is an item type's rendering; in `src/` root if it is a top-level subsystem (tabs, board, draw, state, keys, main); in `src/ui/` if it is a widget with no board model knowledge. Shared helpers between item types go in `src/items/common.js`. If a helper is used by three or more top-level modules, it goes in `src/util.js`.
- **Dependencies.** Add an npm dependency only for: Konva (drawing), pdf.js (PDF), esbuild (build). Anything else is hand-written. No UI framework, no state library, no CSS framework. Tiebreak: fewer runtime dependencies wins.
- **Item type behavior ambiguity.** When an item type cannot do something (e.g., an iframe site refuses framing), the item still renders a placeholder with the file name and an "open externally" affordance; it never crashes the board. Same for a missing `media/` file: placeholder, not error.
- **Visual test failures.** When the image-model subagent reports a discrepancy between the spec and the screenshot, fix the spec-visible behavior, not the test prompt, unless the subagent is demonstrably misreading (then re-prompt once with a more specific question and record the divergence).
- **README vs code conflict.** The code is right at runtime; the README is then corrected to match, and the divergence is logged. A README that describes a binding that does not exist is a bug.

## 5. Constraints

**Boundaries**
1. No changes outside the project folder. The app never writes outside the folder it was started in (plus the OS temp dir during atomic save).
2. No non-stdlib Python. A dependency that would require `pip install` is a redesign, not an install.
3. No React, no bundler other than esbuild, no CDN, no external font/asset fetches.
4. `board.json` schema changes during development are allowed until first commit of the schema; after that, any change must be able to load the previous schema or migrate it, and the migration is logged.
5. The drawing layer must not intercept pointer events when the select tool is active (items must be draggable). Check before every commit.

**Autonomy.** Full autonomous run. Resolve from the resolution order below; do not stop to ask. Visual and behavioral verification via the image-model subagents is part of the run, not a check-in.

**Resolution order for mid-task problems.** (1) Adjust within the current module; (2) add a helper in the module's natural home per Decision Rules; (3) if a requirement is genuinely unreachable in the browser (e.g., a site that cannot be framed even same-origin), implement the placeholder behavior in Decision Rules and log it; (4) only if the end state is unreachable, stop and report it as a finding.

**Divergence policy.** Resolve route problems yourself and keep going. Log every divergence the moment it happens in `DIVERGENCES.md` at the repo root with the format in §9. **Never silently redefine the end state, and never violate a constraint to get there.** If the end state is unreachable, that is a finding, and you report it.

**Behavior changes.** This is a greenfield build; no existing behavior to preserve. Any deviation from the end-state facts above is a divergence and is logged.

## 6. Traps

Verified facts that will cost time if rediscovered.

- **Linux Wayland + `Alt+drag`:** many window managers grab `Alt+drag` to move the window. The browser usually receives it, but not always. The interact modifier is a config value for exactly this reason; `DIVERGENCES.md` must note if testing shows a grab. Test on the target machine before treating Alt as final.
- **Iframe pointer capture:** an `<iframe>` swallows `pointerdown`/`wheel` even when the parent has a listener. The shield overlay is mandatory; without it, pan/zoom over items is impossible. Never "optimize" it away.
- **CSS-transformed iframe rendering:** iframes inside a scaled/rotated container can blur during motion and may have hit-testing quirks in some browsers. Keep the transform on the wrapper (not the iframe), keep the shield as a sibling (not a child of the iframe), and avoid 3D transforms (`perspective`).
- **pdf.js worker:** `pdfjs-dist` requires its worker to be served as a separate file; bundling the worker into the main bundle fails. Copy `pdf.worker.min.mjs` to `build/` and set `GlobalWorkerOptions.workerSrc` to that path. Verify in the visual test that a PDF renders (a blank item means the worker path is wrong).
- **Video seeking requires HTTP `Range`:** Python's `http.server` does not implement `Range` by default. Without it, setting `video.currentTime` to a start mark may fail or stall. Implement `Range` in `server.py` (206 Partial Content, `Content-Range`, `Accept-Ranges: bytes`) and test with a local mp4.
- **Video start/end marks:** setting `currentTime` before metadata is loaded is ignored. Wait for `loadedmetadata` before seeking to `start`. Listen for `timeupdate` to stop at `end`.
- **Konva inside a transformed container:** Konva computes pointer positions from its own stage; if the stage lives inside a CSS-zoomed parent, coordinates are wrong. Put the Konva stage at the top level and apply the camera transform to a Konva layer (`layer.scale`/`layer.position`) — do **not** CSS-transform the stage container. Items (DOM) are transformed by a parallel CSS transform computed from the same camera state.
- **Undo across two systems (Konva strokes and DOM items):** keep the history stack in `state.js` as plain commands over the board model; Konva and DOM are views that re-render from the model. Never store Konva nodes or DOM nodes in history.
- **`beforeunload` saves are unreliable:** use `navigator.sendBeacon` to `/save` on unload and also save on `visibilitychange === 'hidden'`. Do not rely on `beforeunload` alone.
- **esbuild and `pdfjs-dist`:** `pdfjs-dist` ships as an ESM bundle with a `.mjs` worker; esbuild handles it, but importing `pdfjs-dist` legacy build (`pdf.js`) is deprecated. Use `pdfjs-dist` main entry; set `workerSrc` explicitly.
- **Image-model subagent reading small text:** screenshots at full resolution with 12px UI text are often misread. For layout/mode questions, capture at ≥1280px width and ask about colors/regions, not text; for text verification, zoom the relevant region before capture.
- **Zed editor key overlap:** Zed users expect `Ctrl+D` (duplicate) and `Ctrl+Z` — these are fine in a browser; but avoid `Ctrl+P`, `Ctrl+F`, `Ctrl+W`, `Ctrl+T` (browser-owned). Do not bind them.

## 7. Verification

**Technique classes.**
- **Build/lint gate:** `npm run build` succeeds; `npx eslint src/` (flat config, minimal rules: no-unused-vars, no-undef) reports zero errors and zero warnings. Defined as the `lint` role in `AGENTS.md`.
- **Unit tests:** `node --test` over `src/state.js` and the pure parts of `keys.js` (history stack, serialization round-trip, keymap completeness). Defined as the `test` role in `AGENTS.md`.
- **Server tests:** `python3 -m unittest` for `server.py` handlers: `/save` atomic write, `/import` path-traversal rejection, `Range` responses (206 + correct `Content-Range`), 404 for missing media.
- **Keybind cross-reference script:** `scripts/check_keybinds.mjs` parses `README.md` keybind table and `src/keys.js` map; fails if either has an entry the other lacks. Part of `test`.
- **Visual inspection (image-model subagents, `zai/glm-5.3-flash`):** a driver script launches the server, opens the page in a headless Chromium (Playwright is a **dev-only** dependency, never shipped), performs scripted actions, and captures screenshots at defined checkpoints. Each checkpoint screenshot is sent to an image-model subagent with a specific question ("Is there a vertical tab rail on the right edge? How many tabs? Is the status strip above it, and what color is the mode indicator?"). The subagent's answer is compared to the expected answer; mismatch = fail. Checkpoints:
  1. Empty board: rail, status strip, canvas, toolbar present; mode reads BOARD.
  2. After drop of PDF/video/image/HTML: four items visible, correct types, handles on the selected one.
  3. After drawing an arrow across two items: stroke visible above items.
  4. Double-click video: mode reads INTERACT, amber border on item.
  5. Hide-for-recording: rail/strip/toolbar absent; pointer to edge: present.
  6. Restart server + reload: identical to checkpoint 3 (minus selection).
- **Manual-on-target check (one time, by the implementer via the visual driver or by the user):** Alt+drag on Wayland is not grabbed by the WM; if it is, change config default and log.

**End-state checks.** Each end-state bullet maps to one of: a unit test, a server test, a keybind check, or a visual checkpoint. Items: PDF page pin (checkpoint 2 + state test that `page` is persisted), video start/end (server Range test + checkpoint 4), HTML iframe runs (checkpoint 2 includes a self-contained HTML with a visible script-driven element), copy-to-media (server test + `board.json` inspection), handles (checkpoint 2), shield/interact (checkpoint 4), hide (checkpoint 5), persistence (checkpoint 6), status strip (checkpoints 1, 4), undo across strokes+items (unit test on history + manual step in checkpoint 3 sequence).

**Invariant checks.** I1 grep; I2 read imports; I3 grep + devtools in visual run; I4 grep; I5 DOM order inspection; I6 `board.json` inspection + server test; I7 unit test; I8 server test; I9 keybind script.

**Intermediate checkpoints and expected dirty states.** The build passes `lint`/`test` at every commit. Expected dirty windows: between introducing a schema field and updating the loader (commit only when both are done); between adding the Konva layer and wiring the camera (the board may not render correctly — acceptable mid-way, not at a commit). The visual checkpoints are run at the end of each coherent unit: shell (rail/strip/hide), board (camera/items/handles), drawing, persistence. A unit is not committed until its checkpoint passes or the failure is logged as a divergence with a reason.

**Reading a failure.** Visual driver writes screenshots to `.visual/<n>-<name>.png` and a transcript of subagent answers to `.visual/report.json`; a failing checkpoint names the file and the question asked. Unit/server test output is standard; `npm run test -- --test-name-pattern` for a single test.

## 8. Acceptance Criteria

| Criterion | How verified | What proves it |
|---|---|---|
| Fresh-clone startup works with three commands | Run `npm install && npm run build && python3 server.py`; open page | Page loads, checkpoint 1 passes |
| All four item types render and persist | Visual checkpoint 2 + reload | Items identical after reload |
| Video plays a marked range | Checkpoint 4 + manual: set start/end, play, observe stop | Stops at end mark |
| Drawing tools + undo cover strokes and items | Unit test + checkpoint 3 sequence | Ctrl+Z reverts stroke then item move |
| Interact shield model works | Checkpoint 4 | Pan over items works in BOARD; Alt+click drops shield |
| Hide-for-recording slides on pointer approach | Checkpoint 5 | Chrome absent then present |
| Persistence survives server restart | Checkpoint 6 | Identical board |
| README lists every keybind; code has every README binding | `check_keybinds.mjs` | Script exits 0 |
| `server.py` stdlib-only | Import audit | No third-party imports |
| Atomic save and path-traversal-safe import | Server tests | Tests pass |
| LICENSE is AGPL-3.0 full text | `diff` against canonical text or `head`/`wc -l` | Matches |
| No `Space` binding | Grep | Zero matches |
| Lint and unit tests zero errors, zero warnings | `npm run lint`, `npm run test` | Clean output |
| Visual checkpoints all pass | `.visual/report.json` | All expected answers matched |

## 9. Execution Protocol

**Tracking.** Maintain the task list at all times; one phase per coherent unit: Shell, Board, Items, Drawing, Persistence/Server, Docs/License, Verification. Update task status the moment a unit's checkpoint passes, never batched.

**Check cadence.** `lint` and `test` at every commit. Visual checkpoint at the end of each unit per §7. Server tests after any `server.py` change.

**Commit cadence.** One commit per unit that passes its checkpoint. Never commit broken or unverified work. `DIVERGENCES.md` is updated in the same commit as the divergence it records.

**Replanning.** Change approach when a checkpoint fails twice for the same cause or a trap proves a design assumption wrong. Log in `DIVERGENCES.md`.

**Divergence log format.** `DIVERGENCES.md` at repo root, one entry per heading:

```
## D-<n>: <short title>
- When: <unit / commit-ish>
- What diverged: <end-state fact or constraint touched>
- Why: <the blocking fact>
- Resolution: <what was done instead>
- Spec changed: <yes/no; if yes, which line of this contract>
```

**Autonomy.** Full. Do not stop to ask. Use image-model subagents for all visual verification; never claim a visual checkpoint passed without a subagent answer recorded in `.visual/report.json`.

**Environment and done-gate.**
- Skills: none required beyond the environment defaults (no project skill exists yet).
- Tooling: npm (esbuild, konva, pdfjs-dist; dev: playwright for the visual driver only), Python 3.14 stdlib.
- Done-gate: `npm run lint` and `npm run test` pass with zero errors and zero warnings; all visual checkpoints pass; README, LICENSE, AGENTS.md present; `.agents/RECORD.md` written with §12 entries; `DIVERGENCES.md` present (an empty list with the header is acceptable if nothing diverged).

## 10. References

- Konva docs: infinite canvas demo (`konvajs.org/docs/sandbox/Infinite_Canvas.html`), Transformer, drag events.
- pdf.js: `pdfjs-dist` package; worker setup pattern (`GlobalWorkerOptions.workerSrc`).
- SingleFile output: standard HTML with inlined resources and a meta CSP that blocks external loads but allows inlined scripts; served same-origin it renders and runs in an iframe.
- Target machine: Linux, Wayland (`XDG_SESSION_TYPE=wayland`), Python 3.14, Node 26. WM may grab `Alt+drag` (see Traps).
- User's editor: Zed (keybind overlap avoidance).

## 11. Non-Goals

- No collaboration, sync, or multi-user.
- No server-side webpage snapshotting (no headless browser in the server; the user supplies SingleFile captures as files).
- No presentation/serial-runner mode separate from the tab rail — the rail is the show order.
- No persistence of undo history across sessions.
- No cloud, accounts, or network access at runtime.
- No mobile/touch-specific gestures beyond what the browser provides for free.
- No authentication on the local server.

## 12. Record Updates

`.agents/RECORD.md` does not exist. Create it with the Canonical Preamble verbatim, followed by these entries:

- (arch) pinboard is a local web app: a Python stdlib server serves a vanilla-JS front end from `build/`, and all state is a single `board.json` in the project folder. BECAUSE: the user needs one folder that is the show and must survive close or crash without browser-session state.
- (server) `server.py` imports only the Python standard library and never writes outside the project folder. BECAUSE: the user wants zero configuration and no pip installs.
- (server) `server.py` implements HTTP Range responses for files under `media/`. BECAUSE: video items seek to a stored start mark, which fails without range requests.
- (server) `/save` writes `board.json` via a temp file and `os.replace`. BECAUSE: a crash mid-save must never leave a corrupt board.
- (items) Every dropped or picked file is copied into `media/` and items reference the copy by relative path. BECAUSE: the project folder must be self-contained and portable.
- (items) Items store `{x, y, w, h, rotation}` in board coordinates and are DOM elements positioned by CSS transform; drawings are a Konva layer rendered above items. BECAUSE: live HTML, PDF, and video must remain real DOM to stay interactive, while strokes annotate on top of them.
- (items) Every item has a pointer shield; `Alt` (configurable) held over an item or double-click drops the shield for that item only. BECAUSE: iframes swallow pointer events, so the board could not pan or drag without a default shield, and a hold-key cannot be forgotten like a toggle.
- (keys) `Space` is not bound to any action in pinboard. BECAUSE: the user does not want Space used as a modifier, and video uses native controls instead.
- (keys) `Shift` is the constraint key only and `Ctrl` is reserved for app-wide shortcuts. BECAUSE: the user wants a minimal, predictable modifier set.
- (ui) The status strip sits directly above the tab rail and shows mode, interact modifier, tab name, and position. BECAUSE: the user wants an at-a-glance indication of BOARD/INTERACT/DRAW mode in the rail area.
- (ui) Hide-for-recording collapses rail, status strip, and toolbar to the screen edge, and they slide out on pointer approach. BECAUSE: the app window is what gets recorded, so chrome must be out of frame but still reachable.
- (ui) The tab rail is the show's order: tabs are renamed, dragged to reorder, and navigated with keys; each tab restores its own camera. BECAUSE: the user's rundown is the vertical tab bar, not a separate list.
- (build) The front end is vanilla JS bundled with esbuild; the only runtime npm dependencies are `konva` and `pdfjs-dist`. BECAUSE: no React, no CDN, no runtime network fetches.
- (build) `AGENTS.md` defines the `lint` and `test` roles that gate completion. BECAUSE: the done-gate requires zero-warning lint and test runs.

## 13. Decision Ledger

| Decision | Chosen | Rejected alternatives | Chose |
|---|---|---|---|
| App form | local web app: Python stdlib server + vanilla JS front end | OBS; browser-session tabs; Electron/Tauri; pywebview native window | user |
| Tab rails | "A" — one rail, user-settable left or right | two rails with distinct roles; two rails both walkable | user |
| Item portability | "A" — copy dropped files into `media/` | reference original path in place | user |
| Web snapshots | user supplies SingleFile HTML files as items; no server-side snapshot | headless-browser server-side capture; manual screenshot only | user |
| Recording relationship | "A" — the app window is recorded; hide-for-recording chrome that "should popup when mouse gets close to them. same for the tabs. this only applies when the 'hide for recording' is toggled" | app as controller opening native apps | user |
| Drawing layer | "A" — vanilla library (Konva), app owns DOM items | tldraw SDK | user |
| Canvas library | "A" — Konva | Fabric.js | user |
| Build | "A" — npm + esbuild bundle | vendored files, no build | user |
| Item handles | "A" — custom DOM handles uniform across types | Konva Transformer synced to DOM | user |
| Drawing layer position | "A" — strokes above items | strokes beneath items | user |
| Interaction modifier | Alt hold / double-click toggle; modifier configurable | Ctrl; Shift; Space; toggle-only | user |
| Space binding | "no space as a modifier. i hate that" — Space unbound everywhere | Space+drag pan; Space play/pause in interact mode | user |
| Video marks | "A. i want to have it play from a position and end at a position so i can replay it easily" | start-only | user |
| Persistence cadence | "A" — autosave debounced + on tab switch/unload | explicit save only | user |
| Multiple boards | "A" — one board per project folder | multiple boards in one app | user |
| Mode indicator | "reserve the space above the tab bar for this" — status strip above rail | floating indicator; toolbar badge | user |
| Autonomy | "A" — full autonomous run; verify at waypoints; commit per waypoint | pause for review after each waypoint | user |
| Visual testing | "use zai/glm-5.3-flash subagents to visually inspect the page for testing (its an image model)" | manual screenshots only; DOM assertions only | user |
| README | "simple user guide... keybind list and basic usage (no technical info please)" | developer README | user |
| License | "AGPL-3.0 license" | MIT; none | user |
| Name | pinboard | rundown; easel; corkboard | user (named the repo) |

Agent-inferred rows (justified in prose above): none beyond the brief the user approved; the end-state bullets expand the approved brief without adding new scope.
