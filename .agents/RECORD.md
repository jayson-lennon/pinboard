# The Record

A curated list of factual, scoped statements asserting the application's **current** state. Authoritative for the present, never the future.

The planner consults this file before proposing a plan. If a feature **contradicts** an entry here, the contradiction is surfaced before the plan proceeds. If a feature **establishes a new high-level fact**, a verbatim entry is proposed for human approval as part of the plan.

## Format Rules

- **Factual.** Assert how things are _now_. Never future intent ("we will...", "should..."). Each entry is the current state of the application.
- **Scoped.** Name what each entry applies to — repo, app, frontend, or a named subsystem. An unscoped fact (e.g. "uses Fossil") is ambiguous: is that the repo, or the app's supported VCS list? Always disambiguate.
- **High-level.** One-liners (a few sentences at most). Capture decisions and facts a planner needs, not implementation minutiae.
- **Single tag.** Each entry carries exactly one subsystem tag as a `(tag)` prefix: `- (tools) The bash tool runs...`. One entry, one tag — this keeps tag usage a meaningful coverage metric (a tag growing large signals over-specification or a tag that should split). If you cannot decide between two tags for an entry, that is a signal to **re-evaluate the entry itself**, not to assign both. Use `(tag)` rather than `[tag]` to avoid colliding with markdown task-list (checkbox) syntax.
- **Singular concept.** Each entry should be a single sentence and only concerned with a single concept. Prefer multiple entries versus combining many things into one.

## Templates

| Pattern     | Form                                                             | Example                                                                                 |
| ----------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| State       | `[Scope] currently [does X / is Y].`                             | "The template ships a working example course across 2 tracks."                          |
| Persistence | `[Scope] persists [what] to [where].`                            | "Progress persists to localStorage."                                                    |
| Flow        | `[Input/event] is handled by [actor/subsystem], which [action].` | "A demo render throw is caught by the error boundary, which shows a placeholder."       |
| Boundary    | `[Scope] is bounded by [constraint].`                            | "The agent authors content under `course/` and demos under `src/demos/`; it does not edit the engine." |

## Absence

A missing record, or an un-recorded area, simply means the list has no entry there yet. Absence is not a constraint — it is an open question, and a feature that fills a gap may establish the first entry for that area (proposed for human approval as part of the plan).

## Editing

Entries are added or amended **only with human approval**.

---

<!-- Add entries below. Keep them scoped, factual, and high-level. -->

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
- (items) A PDF item is the official pdf.js viewer (vendored under `vendor/pdfjs`) embedded in an iframe, and stores highlights per item as the viewer serialises them (page-space quad points; schema v3). BECAUSE: the user wants pdf.js's own selection and highlighting, and highlights belong to the item, not the file, so different tabs can highlight different pages.
- (items) Dropping a file whose bytes already exist in `media/` references the existing copy instead of writing a new file. BECAUSE: the same PDF is used across tabs and duplicate files on disk serve no purpose.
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
