# The Record

A short list of facts about how the application works **right now**. Each line is true of the present, never of the future.

Read this file before you propose work on a task.

- **A contradiction stops the work.** If the task would change, break, or replace something a line here says, raise it as a question before you go on. Do not work around it.
- **A new fact goes in the plan.** If the task establishes a new fact about the application, propose the exact line in your plan or contract, under "Record Updates", for the human to approve.
- **Any other edit needs a yes.** To add or change a line outside an approved plan or contract, show the change to a human first and get their approval.

**An approved plan's record edits are already approved.** A human who approves a plan or contract that lists record entries has approved those entries. When the work is done, write them. Do not ask again. Asking again is not caution; it is an unmet instruction.

## Why This File Exists

**IMPORTANT**:

- It is common for a behavior to span several lines and modules. A message sent in module `Foo` may be received in module `Bar`, which then performs a side effect in `Baz`. That takes three hops to find, so it is expensive to work out. This file puts the whole behavior on **one line**, so an agent can learn how the application works without the hunt.
- If a reader can recover a fact with one grep or one file read, it does not belong here. Most things do not belong here. Keep the list short. Adding a line is a claim that the fact is not already obvious from the code.
- Deleting a line is always safe. A reader who needs it will find it. A record that grows to mirror the codebase costs every future reader and goes stale within weeks.

## Format Rules

- **Factual.** Say how things are _now_. Never future intent ("we will...", "should..."). Each line is the _current state_ of the application.
- **Durable.** Every line must survive a routine change. Apply the **rename test**: if the codebase renamed this thing tomorrow (a config key, a crate, a type, an actor, an event, a schema version), would the line be false? If yes, it describes today's source tree, not the application. Delete it.
- **Scoped.** Name what each line applies to: the repo, the app, the frontend, or a named subsystem. An unscoped fact ("uses Fossil") is ambiguous. Is that the repo, or the app's supported VCS list? Always disambiguate.
- **High-level.** One or two sentences at most. Capture the decisions and facts a reader needs, not implementation details.
- **Single tag.** Each line starts with exactly one subsystem tag: `- (tools) The bash tool runs...`. One line, one tag. This keeps the tag count meaningful: a tag that grows large is over-specified, or should be split. If you cannot decide between two tags, that is a signal to **re-evaluate the line**, not to assign both. Use `(tag)` rather than `[tag]` so the line does not read as a task checkbox.
- **Tag subsystem scope.** The right tag is not always obvious. Pick from the existing tags, or from a related subsystem. When a tag grows large, decide from its content whether it should be a new subsystem. Subsystems often form after the fact, so re-tagging existing lines is fine.
- **Singular concept.** One line, one sentence, one concept. Prefer more lines over one crowded line.
- **Because.** Every line ends with `BECAUSE: <one sentence>`: why the fact holds, from the dialogue that established it. Not history. The because clause is exempt from the one-sentence budget. The fact before it is not.

## Templates

| Pattern     | Form                                                                             | Example                                                                                                                                                                              |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| State       | `[Scope] currently [does X / is Y]. BECAUSE: <why>.`                             | "(TUI) The TUI's first screen at startup is the chat screen. BECAUSE: startup always resumes or creates a session, so no landing screen is needed."                                  |
| Persistence | `[Scope] persists [what] to [where]. BECAUSE: <why>.`                            | "(sessions) Sessions persist to SQLite. BECAUSE: one embedded file, no server, transactional."                                                                                       |
| Flow        | `[Input/event] is handled by [actor/subsystem], which [action]. BECAUSE: <why>.` | "(tools) File edits route through the `edit` tool, which requires a unique match or `replace_all`. BECAUSE: a non-unique match must fail loudly, not edit an arbitrary one."        |
| Boundary    | `[Scope] is bounded by [constraint]. BECAUSE: <why>.`                            | "(projects) Project discovery walks ancestors until a VCS root or `$HOME`, whichever comes first. BECAUSE: a repo under `$HOME` must not swallow the home directory as one project." |

## Absence

A missing record, or an area with no line, means the list has nothing there yet. Absence is not a constraint. It is an open question, and a task that fills the gap may establish the first line for that area. Propose it for human approval as part of the plan or contract.

## Editing

Entries are added or amended **only with human approval**, and a plan or contract that a human approved, and that lists them, is that approval. Write them when the work is done.

---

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
- (build) The front end is vanilla JS bundled with esbuild; the only runtime npm dependencies are `konva`, `shiki` and `markdown-it`. BECAUSE: no React, no CDN, no runtime network fetches, and Shiki supplies TextMate highlighting offline.
- (build) `AGENTS.md` defines the `lint` and `test` roles that gate completion. BECAUSE: the done-gate requires zero-warning lint and test runs.
- (items) A PDF item is the Zotero fork of pdf.js (vendored under `vendor/pdfjs`, built from a pinned commit) embedded in an iframe, and stores highlights per item as the viewer serialises them (page-space quad points; schema v3). BECAUSE: the fork's renderer recolours page content for dark mode, which the official viewer cannot do, and highlights belong to the item, not the file, so different tabs can highlight different pages.
- (items) A PDF item's page content follows the board theme mode: a dark board renders pages with Zotero's reader dark-mode colours (paper `#2E3440`, ink `#D8DEE9`) and a light board renders the stock page; the viewer's chrome follows the same mode. BECAUSE: the user wants PDFs dark on a dark board, and the Blender needs a paper/ink pair that has been tuned for PDF text.
- (items) PDF dark-mode colours are taken only from Zotero's reader and are never re-tuned locally. BECAUSE: the user chose Zotero's palette as the reference and does not want a second, drifting set of values.
- (arch) PDF pages are painted on the viewer iframe's main thread, not in a Web Worker. BECAUSE: the fork's colour blender lives in the canvas-drawing path, which only exists on the main thread.
- (items) Every dropped, picked, or pasted file — including a picture fetched from a pasted web address — is copied into `media/` and items reference the copy by relative path. BECAUSE: the project folder must be self-contained and portable.
- (items) Item rotation pivots about the item's centre; `x, y` remain the top-left corner in board space. BECAUSE: the user expects items to spin in place, and keeping `x, y` semantics stops existing boards from jumping.
- (ui) The tab rail supports duplicating the current tab with `Ctrl+Shift+D`, inserting the copy after itself. BECAUSE: the user builds several beats from the same material.
- (ui) The board grid is a lattice (two crossing line families), 60 px apart perpendicular to the lines, drawn on a viewport canvas with its phase snapped to whole pixels; its colour comes from the active theme and its rotation is `CONFIG.gridAngle` (1–89, default 45). BECAUSE: the grid must match the board in light and dark, the user wants the rotation configurable, and a rotated lattice is only tileable seamlessly at a few angles, so it is drawn rather than tiled.
- (ui) Video items show a replay button in the top-left whenever paused that restarts from the start mark. BECAUSE: the user replays marked ranges during recording and native controls offer no replay.
- (keys) `H` toggles hide-for-recording; highlighting is the pdf.js viewer's own floating Highlight button over a selection. BECAUSE: the user chose pdf.js's built-in highlighting over a hand-rolled key.
- (arch) A tab switch shows only the new tab's items in the same frame; INTERACT hands real events to the item and a click inside an interacted item keeps the mode. BECAUSE: both were defects that made the board feel broken during recording.
- (items) Corner-grip resize always preserves an item's proportions; there is no non-uniform resize. BECAUSE: the user never wants non-uniform scaling, and it misaligned PDF highlights.
- (items) PDF text selection, paging and find are the pdf.js viewer's own, through the board's INTERACT shield drop. BECAUSE: the viewer's selection already handles the inter-line gaps a hand-built layer did not.
- (items) A PDF highlight is a pdf.js highlight annotation (its own shape and colour), replayed from `board.json` into the viewer on load. BECAUSE: the user asked for pdf.js's highlighting wholesale.
- (keys) Holding `Alt` over an item temporarily drops its shield (the viewer/iframe takes the pointer) without entering persistent INTERACT. BECAUSE: `Alt` is the interact modifier and must do what INTERACT does for the item.
- (items) Markdown and text files are read-only items rendered in a sandboxed iframe; text items are monospaced, and code, JSON and config files are syntax-highlighted with TextMate grammars. BECAUSE: the user wants to read documents and source on the board without editing them.
- (ui) A theme is a CSS file in `themes/` declaring a light or dark mode and the app's colour variables; the app applies one by name and discovers new ones without a rebuild. BECAUSE: the user wants to change the look in-app by swapping a CSS file.
- (ui) The theme mode is light, dark or system (following the OS live) and is chosen with a toolbar toggle; the theme and mode persist in `board.json`. BECAUSE: the look is part of the show, so a recording board can be light while another is dark.
- (ui) Code and markdown item colours follow the theme file's own `tm=` header, which names any TextMate theme `@shikijs/themes` publishes (plus the vendored Sonokai); the shipped themes name `one-light` for light and `sonokai` for dark. BECAUSE: the user wants a theme to be fully described by its file, with nothing hard-coded; one-light is the TextMate original that vim-one ports.
- (arch) The front end is vertical slices under `src/` — `app`, `core`, `shell`, `board`, `draw`, `import`, `themes`, `items` — each owning its state, view, key rows, styles, and tests, and each contributing them through one `activate(host)` called only from `app`'s boot list. BECAUSE: several agents work in separate branches at once, and a slice is the unit one agent can change without touching another's files.
- (arch) A slice never imports another slice; the only cross-slice edge is the contribution surface `app/host.js` (cells, key rows, toolbar slots, mode, theme, toast, the store). BECAUSE: an import between slices is a merge collision waiting to happen, and `scripts/check_architecture.mjs` fails the build on one.
- (items) An item type is one directory under `src/items/<type>/` whose `index.js` is pure at import and owns its extensions, MIME match, initial size, persisted fields, key actions, and `mount`; `src/items/index.js` lists one line per type and `core/state.js` derives the type list from it. BECAUSE: the model must stay importable in Node with no DOM, so everything pure lives in the contract and only `mount` touches the DOM.
- (tests) Every unit and e2e test is one behaviour in Given/When/Then form with exactly one `When` and one `Then`, lives beside the module it tests inside its slice, and asserts something; `scripts/check_bdd.mjs` fails the build on any other shape. BECAUSE: a test that drives the UI without asserting passes a broken app, which is exactly what four of the old visual drivers did.
- (tests) Tests share no state and rely on no order: both tiers run randomized by default and print their seed, and `check_bdd.mjs` rejects shared-state hooks and module-scope mutable bindings in test files. BECAUSE: an order-dependent test hides a real coupling and fails only on another agent's branch.
- (tests) The e2e tier is `@playwright/test` with several workers, no retries, and a fresh browser context per test, served by one `server.py` per worker over a scratch project; any page error or `console.error` fails the test that was running. BECAUSE: the isolation is structural — every test seeds its own board and every worker owns its own project — so the one-worker rule protected nothing and cost a serial run.
- (tests) pinboard takes no screenshots, traces, or videos in any test run, and no image-model or human check is part of the test flow. BECAUSE: nothing read the screenshots, so they were cost without a gate.
- (build) `scripts/build.mjs` concatenates one stylesheet per slice in boot order into `build/styles.css` and fails on a selector rooted in another slice's class. BECAUSE: one shared `styles.css` was a file every agent edited.
- (items) An image item fills its box with the whole picture: the picture is scaled to the box with its natural proportions and is never clipped or letterboxed. BECAUSE: the image was the only item type that did not fill its box, so a large file showed only its top-left corner.
- (items) An image item's box takes the file's proportions: on mount the stored height is corrected to the width divided by the file's aspect when they disagree. BECAUSE: a box whose shape differs from the file's would either distort or crop the picture, and corner-grip resize already locks to the file's aspect.
- (tests) A fact the unit tier can observe is proved there; an e2e test asserts a screen fact or an on-disk fact. BECAUSE: the unit tier is two seconds for the whole suite and an e2e test is a page load, so a model fact checked through the browser is the same proof at a hundred times the cost.
- (tests) No test asserts a duration or sleeps before an assertion; a wait is on the condition and a cost claim is a count. BECAUSE: the runner shares the machine with its own workers, so a clock reading measures scheduling and a fixed sleep is a race the test wins only by waiting longer than the slowest run.
- (build) Every build, lint, test and commit command is a `justfile` recipe, and the role table in `AGENTS.md` resolves each role to it. BECAUSE: the suite is expensive, and a recipe is the one place the capture-and-summarise discipline can live so no one re-runs it to tally.
- (ui) Pressing `S` with an item selected dims every other item and every stroke on the tab to a quarter opacity, leaving the selected item and chrome untouched; it is not persisted and clears on tab switch. BECAUSE: the user wants the recorded frame to draw the eye to the one item being shown, and iframes are opaque so dimming must act on the item itself.
- (keys) `?` opens a modal shortcuts popup listing every bound key, grouped by section; `Escape` or `?` closes it. BECAUSE: the user wants to discover keybinds in-app without leaving the board.
- (keys) While the shortcuts popup is open it swallows every key except the two that close it. BECAUSE: a stray Delete while reading help must not act on the board.
- (ui) The shortcuts popup is built from the assembled key rows at open time, the same rows the README table is generated from. BECAUSE: one source means the popup and README can never drift apart.
- (laser) The laser pointer is a view-only overlay that replaces the cursor while on, never intercepts a click, and is not saved to `board.json`. BECAUSE: it is a presentation aid, so it must not touch board state or undo history.
- (laser) The laser tracks the pointer inside iframe items by attaching a listener to each same-origin frame's own document, not by listening on the app root. BECAUSE: a parent-level listener goes blind over a frame, and every frame pinboard embeds is same-origin.
- (laser) While the laser is on, the cursor is hidden inside each iframe item by a same-origin stylesheet linked into that frame's document. BECAUSE: a cursor rule in the parent cannot cross the frame boundary, and the pdf.js viewer's content security policy blocks inline styles.
- (keys) `K` toggles the laser pointer. BECAUSE: it is a letter adjacent to the drawing keys and was unbound.
- (ui) The tab rail's width and docking side are board state, persisted in `board.json` and applied to the page as the rail's CSS width and the `data-rail-side` attribute on the app root. BECAUSE: the rail's size and edge are part of how a show is laid out, so they must follow the board between sessions.
- (ui) The rail width is bounded by a 60px minimum and half the window maximum. BECAUSE: the user wants to be able to shrink the rail almost away, but never to zero or to a width that swallows the board.
- (keys) Rail resize and dock flip are not on the undo stack. BECAUSE: they are layout settings rather than board content, and a drag would otherwise flood the history with one entry per pixel.
- (server) `server.py` imports a local file by path and downloads a remote image by URL on request, writing only into `media/`. BECAUSE: the browser cannot read an arbitrary local path or hand over bytes it does not have, so the server is the only side that can.
- (items) A web URL pasted on the board becomes a link item that shows the full URL and always opens it in a new browser tab. BECAUSE: the user wants a pasted URL to work without pinboard guessing anything about the page, and most sites refuse to be framed.
- (import) Every paste goes through one chokepoint in the import slice, which resolves a clipboard to at most one item in the order image file, HTML image, URL, file path. BECAUSE: paste is external input and must have a single place that decides what it becomes, and a web image copy arrives as image plus text at once.
- (items) Every imported item with a file shows a chip outside its top-left corner naming the file, while the item is interacted by double-click or by holding the interact modifier over it. BECAUSE: during a recording there is no other way to show which file an item is.
- (items) The filename chip is pinned per item by a pushpin on the chip, and the pin is a persisted item field. BECAUSE: the user wants to choose which file names stay on screen after leaving interact, without a board-wide setting.
- (items) An item's pinned flag is copied by duplicate and restored by undo, like any other item field. BECAUSE: the pin lives on the item, so it follows the item wherever it goes.
- (items) A note is an item type whose text and formatting are stored on the item in `board.json`; it has no file and is never imported. BECAUSE: the user wants typed labels on the board itself, with the board folder staying the only home for content.
- (items) A note is created with `T` or a toolbar button, placed at the viewport centre, and edited by double-clicking it. BECAUSE: a note is the first item made on the board rather than dropped, and double-click is already the gesture that hands an item to its content.
- (items) A note's corner grips change its font size and box proportionally, its right-edge midpoint grip changes only its width so the text re-wraps, and its height always follows its text. BECAUSE: this is how a text object behaves in every vector graphics package, so the width is the only thing a user needs to control the wrapping.
- (items) A note's text is live HTML at its stored font size, never a scaled image or CSS transform. BECAUSE: the user asked whether resizing would blur, and re-rendering glyphs at the real size is what keeps text crisp.
- (items) A note's font size, face, colour, bold and italic are set from a mini toolbar that floats above the note only while it is the selected item. BECAUSE: the user does not want note-only controls in the shared toolbar.
- (items) A note's font face is one of three generic families — sans, serif, mono — stored by name. BECAUSE: every system has them, so a board renders the same on any machine without loading fonts.
- (ui) A plain mouse-wheel zoom glides from the current camera to its target over a configurable duration, zooming around the cursor; `Shift+wheel`, two-finger pan, and trackpad pinch apply at once. BECAUSE: a wheel notch is one large step that reads as a jump, while the other wheel paths are gestures that must track the fingers or a pan nobody asked to animate.
- (ui) A new wheel notch during a zoom glide extends the glide toward the new target instead of restarting it. BECAUSE: a restart would turn fast spinning into a series of separate jumps.
- (ui) A zoom glide is finished at its target when any other camera change arrives, and is dropped on a tab switch. BECAUSE: two things must never move the camera at once, and the old tab's camera is out of view the moment the switch happens.
- (keys) `0` recenters the current tab on the centre of everything on it, items and strokes together, keeping the zoom and doing nothing on an empty tab. BECAUSE: after panning around a large board the user needs one key to find the content again, and a zoom change mid-recording would be an unasked-for camera move.
