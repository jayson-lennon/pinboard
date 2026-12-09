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
- **High-level.** Capture the decision or fact a reader needs, not implementation details.
- **Single tag.** Each line starts with exactly one subsystem tag: `- (tools) The bash tool runs...`. One line, one tag. This keeps the tag count meaningful: a tag that grows large is over-specified, or should be split. If you cannot decide between two tags, that is a signal to **re-evaluate the line**, not to assign both. Use `(tag)` rather than `[tag]` so the line does not read as a task checkbox.
- **Tag subsystem scope.** The right tag is not always obvious. Pick from the existing tags, or from a related subsystem. When a tag grows large, decide from its content whether it should be a new subsystem. Subsystems often form after the fact, so re-tagging existing lines is fine.
- **ONE LINE, ONE FACT.** An entry states one thing. A line that needs "and", "while", or "which" to carry a second fact is two entries. Write both.
- **THE FACT IS AT MOST 20 WORDS.** The fact is the text between the tag and `BECAUSE:`. A word is a whitespace-separated token; a hyphenated or `snake_case` form is one word. If the fact does not fit in 20 words, it is more than one fact: split it.
- **THE BECAUSE IS AT MOST 20 WORDS.** The because is the text after `BECAUSE:`, and it is one sentence. It states the reason the fact holds, settled in the dialogue that produced the entry. It is never history ("we originally used X") and never a restatement of the fact.
- **NO PACKING TRICKS.** A semicolon, an em dash, a parenthetical, or a comma-separated list inside a fact is a second fact wearing a disguise. Each becomes its own line. A fact is read in one breath; a because is read in one breath.
- **Every line carries its why.** The entry is `<fact>. BECAUSE: <why>.` A line written before this rule has no because and keeps none; never invent one for it.

## Templates

| Pattern     | Form                                                                             | Example                                                                                                                                                                              |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| State       | `[Scope] currently [does X / is Y]. BECAUSE: <why>.`                             | "(TUI) The TUI's first screen at startup is the chat screen, never a landing page. BECAUSE: startup always resumes or creates a session, so no landing screen is ever needed."         |
| Persistence | `[Scope] persists [what] to [where]. BECAUSE: <why>.`                            | "(sessions) Sessions and chat history persist to one SQLite database under the user's data directory. BECAUSE: one embedded file needs no server and makes every save transactional for free." |
| Flow        | `[Input/event] is handled by [actor/subsystem], which [action]. BECAUSE: <why>.` | "(tools) File edits route through the `edit` tool, which requires a unique match or `replace_all`. BECAUSE: a non-unique match must fail loudly rather than edit an occurrence nobody chose." |
| Boundary    | `[Scope] is bounded by [constraint]. BECAUSE: <why>.`                            | "(projects) Project discovery walks ancestors until a VCS root or `$HOME`, whichever comes first. BECAUSE: a repo under `$HOME` must not swallow the whole home directory as one project." |

Every example fits the rule: fact at most 20 words, because at most 20 words. Read one aloud; that is the length.

## Absence

A missing record, or an area with no line, means the list has nothing there yet. Absence is not a constraint. It is an open question, and a task that fills the gap may establish the first line for that area. Propose it for human approval as part of the plan or contract.

## Editing

Entries are added or amended **only with human approval**, and a plan or contract that a human approved, and that lists them, is that approval. Write them when the work is done.

---

---

- (arch) pinboard is a local web app: a Rust binary serves a vanilla-JS front end embedded at compile time. BECAUSE: an embedded front end is what makes the binary installable without shipping `build/` per project.
- (arch) All pinboard state is a single `board.json` in the project folder. BECAUSE: the user needs one folder that is the show and survives close or crash without browser-session state.
- (server) The server implements HTTP Range responses for files under `pins/` and for the embedded assets. BECAUSE: video items seek to a stored start mark, which fails without range requests.
- (server) `/save` writes `board.json` via a temp file and `os.replace`. BECAUSE: a crash mid-save must never leave a corrupt board.
- (items) Every dropped, picked, or pasted file is copied into `pins/` and the item references the copy by relative path. BECAUSE: the project folder must be self-contained and portable.
- (items) Items store `{x, y, w, h, rotation}` in board coordinates and are DOM elements positioned by CSS transform. BECAUSE: live HTML, PDF, and video must remain real DOM to stay interactive.
- (items) Drawings are a Konva layer rendered above items. BECAUSE: strokes annotate on top of the items without replacing them.
- (items) Every item has a pointer shield that blocks board-level pointer events from reaching its content. BECAUSE: iframes swallow pointer events, so the board could not pan or drag without a default shield.
- (items) Holding Alt puts the item under the cursor into INTERACT and shows every item's command bar. BECAUSE: the user wants every item's controls on demand while only the hovered one becomes interactive.
- (items) A double-clicked item drops its shield and takes the amber INTERACT outline, and stays interacted until click-away. BECAUSE: double-click is the gesture that hands an item to its content.
- (keys) `Space` is not bound to any action in pinboard, including an interacted video. BECAUSE: the user does not want Space used as a modifier anywhere.
- (keys) `Shift` is the constraint key, and `Ctrl` serves app-wide shortcuts and switches a corner drag to free resize. BECAUSE: a corner drag has no key conflict, so the modifier can serve both roles without ambiguity.
- (ui) Hide-for-recording collapses the tab rail and the toolbar to the screen edge, and they slide out on pointer approach. BECAUSE: the app window is what gets recorded, so chrome must be out of frame but still reachable.
- (ui) The tab rail is the show's order: tabs are renamed, dragged to reorder, and navigated with keys. BECAUSE: the user's rundown is the vertical tab bar, not a separate list.
- (ui) Each tab restores its own camera when entered. BECAUSE: the camera is part of the beat, so switching back must return to the layout the user left.
- (build) The front end is vanilla JS bundled with esbuild. BECAUSE: no React, no CDN, and no runtime network fetches.
- (build) The only runtime npm dependencies are `konva`, `shiki`, `markdown-it`, and `wavesurfer.js`. BECAUSE: Shiki supplies TextMate highlighting offline, and wavesurfer draws the audio waveform.
- (build) `AGENTS.md` defines the `lint` and `test` roles that gate completion. BECAUSE: the done-gate requires zero-warning lint and test runs.
- (items) A PDF item is the Zotero fork of pdf.js, vendored under `vendor/pdfjs` at a pinned commit, embedded in an iframe. BECAUSE: the fork recolours page content for dark mode, which the official viewer cannot do.
- (items) A PDF item stores highlights per item as page-space quad points in schema v3. BECAUSE: highlights belong to the item, not the file, so different tabs can highlight different pages.
- (items) A PDF item's page content follows its own colour choice when it has one and otherwise the board theme mode. BECAUSE: an image-heavy PDF is muddy on dark paper, so the user needs one PDF light on a dark board.
- (items) A dark choice renders pages in Zotero's reader colours, paper `#2E3440` and ink `#D8DEE9`. BECAUSE: the paper/ink pair stays Zotero's because it is never re-tuned locally.
- (items) A light choice renders the stock page. BECAUSE: the stock page is the one the document was authored for.
- (items) The viewer's chrome follows the same colour choice as its pages. BECAUSE: a dark page under light chrome reads as two different documents.
- (items) PDF dark-mode colours are taken only from Zotero's reader and are never re-tuned locally. BECAUSE: the user chose Zotero's palette as the reference and does not want a second, drifting set of values.
- (arch) PDF pages are painted on the viewer iframe's main thread, not in a Web Worker. BECAUSE: the fork's colour blender lives in the canvas-drawing path, which only exists on the main thread.
- (items) A picture fetched from a pasted web address is copied into `pins/` like any dropped file. BECAUSE: the project folder must be self-contained and portable, so a fetched image is a file like any other.
- (items) Item rotation pivots about the item's centre, and `x, y` remain the top-left corner in board space. BECAUSE: the user expects items to spin in place, and keeping `x, y` semantics stops existing boards from jumping.
- (items) Rotation is dragged from an invisible zone just outside each corner, behind the resize grip. BECAUSE: a visible rotate grip is chrome on a recorded frame.
- (ui) The current mode is not displayed anywhere. The shell writes it to `app[data-mode]` for styling only. BECAUSE: the user found the status strip was wasted space and navigates by the amber outline and the DRAW crosshair alone.
- (items) A note measures its text height from the probe's offsetHeight, never its client rect. BECAUSE: a client rect is the tilted screen box, and reading it grew the note on each frame of a rotation.
- (items) A corner handle's hit area lives in the item's frame, clipped to outside the item so the cut faces inward. BECAUSE: the hit area must turn with the item so its inside cut never wanders.
- (items) The corner handle's painted circle counter-rotates to stay upright. The edge grip's block alone turns with the item. BECAUSE: a painted circle must not turn or it changes screen size.
- (items) Only the edge grip's block turns with the item. BECAUSE: the edge block must stay parallel to the edge it drags.
- (items) A rotation zone reaches far further than a resize grip. BECAUSE: rotation is grabbed in the open board around the item where reach is free.
- (items) The middle button never drives a handle. BECAUSE: a middle press is a pan anywhere, even over a handle.
- (items) An item remembers its import size as `importSize`, and double-clicking a corner grip restores it. BECAUSE: the user needs a one-gesture way back to the original size during a show.
- (items) A note's restored import size includes its font size. BECAUSE: a note's size is its text size, so restoring one without the other would be a half reset.
- (items) Double-clicking a rotation zone sets rotation to 0. BECAUSE: upright is the angle the user needs to return to mid-show.
- (items) Both double-click resets push one undo entry. BECAUSE: each is one gesture, and undo should reverse a gesture as one.
- (ui) The rotate cursor is a curved-arrow image, not a hand. BECAUSE: the user wants the cursor to say "rotate", and no CSS keyword does.
- (ui) `CONFIG.debugHandles` tints every handle's grab area and grip. BECAUSE: the user wants to visually confirm handle geometry while tuning it.
- (items) A note's mini toolbar floats above the draw layer and the rail in screen coordinates. BECAUSE: the toolbar is chrome, not content, so a stroke over a note must not paint over it.
- (items) A note's mini toolbar does not rotate with the note. BECAUSE: a toolbar that tilts with a rotated note is awkward to click.
- (ui) The tab rail supports duplicating the current tab with `Ctrl+Shift+D`, inserting the copy after itself. BECAUSE: the user builds several beats from the same material.
- (ui) The board grid is a lattice of two crossing line families 60 px apart, drawn on a viewport canvas. BECAUSE: a rotated lattice is only tileable seamlessly at a few angles, so it is drawn rather than tiled.
- (ui) The grid's phase is snapped to whole pixels. BECAUSE: a sub-pixel phase shimmers as the camera moves.
- (ui) The grid's colour comes from the active theme. BECAUSE: the grid must match the board in light and dark.
- (ui) The grid's rotation is `CONFIG.gridAngle`, from 1 to 89 degrees and 45 by default. BECAUSE: the user wants the rotation configurable.
- (items) A video item's jump-to-start button moves the playhead to the start mark without changing play state. BECAUSE: a jump that started or stopped playback would be a surprise.
- (keys) `H` toggles hide-for-recording. BECAUSE: the user asked for one key to clear the chrome before a take.
- (keys) Highlighting is the pdf.js viewer's own floating Highlight button over a selection. BECAUSE: the user chose pdf.js's built-in highlighting over a hand-rolled key.
- (arch) A tab switch shows only the new tab's items in the same frame. BECAUSE: two tabs' items visible at once was a defect that made the board feel broken during recording.
- (arch) INTERACT hands real events to the item, and a click inside an interacted item keeps the mode. BECAUSE: losing interact on the first click was a defect that made the board feel broken during recording.
- (items) Corner-grip resize keeps an item's proportions by default for every item type. BECAUSE: a stretched image or video looks wrong, so proportional is the safe default.
- (items) Holding `Ctrl` during the drag resizes width and height independently. BECAUSE: a PDF, code, or web page reflows to any shape, and the user wants to reach that on demand.
- (items) PDF text selection, paging, and find are the pdf.js viewer's own, through the board's INTERACT shield drop. BECAUSE: the viewer's selection already handles the inter-line gaps a hand-built layer did not.
- (items) A PDF highlight is a pdf.js highlight annotation with its own shape and colour, replayed from `board.json` on load. BECAUSE: the user asked for pdf.js's highlighting wholesale.
- (items) Markdown and text files are read-only items rendered in a sandboxed iframe. BECAUSE: the user wants to read documents and source on the board without editing them.
- (items) A text item is monospaced. BECAUSE: plain text is usually code or a log, and a fixed width is how both are meant to read.
- (items) Code, JSON, and config files are syntax-highlighted with TextMate grammars. BECAUSE: source on a recorded frame must be legible at a glance, and a grammar gives that without a hand-written highlighter.
- (ui) A theme is a folder holding `theme.css` and `palette.json`, applied by name. BECAUSE: a theme that carries its own palette needs nothing compiled in at build time.
- (ui) A theme's `theme.css` is a header naming its name and light-or-dark mode, plus the app's colour variables. BECAUSE: the mode is a property of the palette, so it lives with the colours it governs.
- (ui) A theme's `palette.json` is the TextMate palette its code and markdown are coloured with. BECAUSE: code colours are part of the look, so a theme that omitted them would ship half its own appearance.
- (ui) The theme mode is light, dark, or system and is chosen with a toolbar toggle. BECAUSE: the look is part of the show, so a recording board can be light while another is dark.
- (ui) The system mode follows the OS live. BECAUSE: a presenter who flips the OS theme mid-session expects the board to follow without a reload.
- (ui) The theme and mode persist in `board.json`. BECAUSE: the look is part of the show and must follow the board between sessions.
- (ui) Themes are the set embedded in the binary unioned with a `themes/` folder in the project. BECAUSE: the user wants to drop in a theme and have it work on an installed binary.
- (ui) On an id collision the disk entry wins. BECAUSE: the disk is where the user edits, so it must override what the binary shipped.
- (ui) The app discovers new themes without a rebuild or a restart. BECAUSE: on an installed binary there is no `build/themes/` to drop into.
- (ui) Code and markdown item colours follow the active theme's own `palette.json`, and prose accents are derived from the palette. BECAUSE: the user wants a theme to be fully described by its folder, with nothing hard-coded and nothing outside it consulted.
- (ui) A theme without a `palette.json` falls back to the mode's default palette. BECAUSE: a theme that only restyles chrome should still load, so the palette is optional rather than required.
- (arch) Each slice owns its state, view, key rows, styles, and tests, and contributes them through one `activate`. BECAUSE: a slice that scattered its contributions would collide on every merge the way a shared file did.
- (arch) Each slice's `activate` is called only from `app`'s boot list. BECAUSE: one boot list is the one place the activation order can be read.
- (arch) A slice never imports another slice. BECAUSE: an import between slices is a merge collision waiting to happen, and `scripts/check_architecture.mjs` fails the build on one.
- (arch) The only cross-slice edge is the contribution surface `app/host.js`. BECAUSE: every cross-slice need has to cross one file, so that file is the one place to look for it.
- (arch) The contribution surface `app/host.js` carries cells, key rows, toolbar slots, mode, theme, toast, and the store. BECAUSE: every capability a slice needs from another has to cross one surface, so that surface names them all.
- (build) The front end bundles no palette catalogue: `@shikijs/themes` is not a direct dependency and `build/` has no `chunks/` directory. BECAUSE: every palette lives in its theme's folder, so a catalogue only shipped files nothing reads.
- (items) An item type is one directory under `src/items/<type>/` whose `index.js` is pure at import. BECAUSE: the model must stay importable in Node with no DOM, so only `mount` touches the DOM.
- (items) A type's `index.js` owns its extensions, MIME match, initial size, persisted fields, key actions, and `mount`. BECAUSE: the type is the one place that knows all six, so the board never names a type.
- (items) `src/items/index.js` lists one line per type, and `core/state.js` derives the type list from it. BECAUSE: one list is the one place a type is registered, and everything downstream reads it rather than repeating it.
- (tests) Every unit and e2e test is one behaviour in Given/When/Then form with exactly one `When` and one `Then`. BECAUSE: a test with two behaviours hides which one broke.
- (tests) Every test lives beside the module it tests inside its slice, and asserts something. BECAUSE: a test that drives the UI without asserting passes a broken app.
- (tests) `scripts/check_bdd.mjs` fails the build on any other test shape. BECAUSE: a shape rule with no gate is a convention, and the gate is what keeps the tier uniform across agents.
- (tests) Tests share no state and rely on no order: both tiers run randomized by default and print their seed. BECAUSE: an order-dependent test hides a real coupling and fails only on another agent's branch.
- (tests) `check_bdd.mjs` rejects shared-state hooks and module-scope mutable bindings in test files. BECAUSE: those are the two ways an order dependence sneaks in, so the gate names them rather than hoping.
- (tests) The e2e tier is `@playwright/test` with several workers, no retries, and a fresh browser context per test. BECAUSE: a retry hides a flake, and a fresh context is what makes a test independent of the one before it.
- (tests) Each e2e worker gets one `pinboard` binary over a scratch project holding only `board.json`, `pins/`, fixtures, and `singlefile.json`. BECAUSE: embedded assets mean there is no `build/` to copy per worker.
- (tests) Any page error or `console.error` fails the e2e test that was running. BECAUSE: an unhandled error is the front end's only way to say something went wrong.
- (tests) pinboard takes no screenshots, traces, or videos in any test run. BECAUSE: nothing read the screenshots, so they were cost without a gate.
- (tests) No image-model or human check is part of the test flow. BECAUSE: a check nothing automates is a check nobody runs.
- (build) `scripts/build.mjs` concatenates one stylesheet per slice in boot order into `build/styles.css`. BECAUSE: one shared `styles.css` was a file every agent edited.
- (build) `scripts/build.mjs` fails on a selector rooted in another slice's class. BECAUSE: a cross-slice selector is a style dependency the architecture otherwise forbids.
- (items) An image item fills its box with the whole picture, scaled with its natural proportions and never clipped. BECAUSE: the image was the only item type that did not fill its box.
- (items) An image item's box is whatever the user last resized it to, never corrected to the file's aspect on mount. BECAUSE: a Ctrl-dragged stretch must survive a reload, or free resizing would be undone on open.
- (tests) A fact the unit tier can observe is proved there. BECAUSE: the unit tier is two seconds for the whole suite and an e2e test is a page load.
- (tests) An e2e test asserts a screen fact or an on-disk fact. BECAUSE: those are the two facts only a browser can observe, so the tier claims nothing else.
- (tests) A model fact is never checked through the browser. BECAUSE: the same proof through a page load costs a hundred times the unit run.
- (tests) No test asserts a duration or sleeps before an assertion. BECAUSE: a clock reading measures scheduling, and a fixed sleep is a race against the slowest run.
- (tests) A wait is on the condition and a cost claim is a count. BECAUSE: both are what the test actually means, where a clock reading only correlates with it.
- (build) Every build, lint, test, and commit command is a `justfile` recipe, and `AGENTS.md` resolves each role to it. BECAUSE: a recipe is the one place the capture-and-summarise discipline can live, so no one re-runs the suite to tally.
- (build) The front-end build runs inside `cargo build`: the assets crate's `build.rs` runs `node scripts/build.mjs` into `OUT_DIR`. BECAUSE: a committed bundle is a pin to refresh and a merge conflict on output, and building it costs seconds.
- (build) The assets crate emits an `include_bytes!` table over `OUT_DIR`. BECAUSE: the table is what the binary serves, so the build has to end in one.
- (build) Because the bundle is built on every compile, the embedded one cannot be stale. BECAUSE: there is no committed artifact to forget to refresh.
- (ui) Pressing `S` with an item selected dims every other item and every stroke on the tab to a quarter opacity. BECAUSE: the user wants the recorded frame to draw the eye to the one item being shown.
- (ui) Spotlight leaves the selected item and chrome untouched, is not persisted, and clears on tab switch. BECAUSE: a spotlight is for the camera, not for the board, so nothing about it is saved.
- (keys) `?` opens a modal shortcuts popup listing every bound key, grouped by section. BECAUSE: the user wants to discover keybinds in-app without leaving the board.
- (keys) `Escape` or `?` closes the shortcuts popup. BECAUSE: the key that opened it and the universal cancel both close it, so either hand can dismiss.
- (keys) While the shortcuts popup is open it swallows every key except the two that close it. BECAUSE: a stray Delete while reading help must not act on the board.
- (ui) The shortcuts popup is built from the assembled key rows at open time. BECAUSE: one source means the popup can never drift from what the board actually binds.
- (laser) The laser pointer is a view-only overlay that replaces the cursor while on and never intercepts a click. BECAUSE: it is a presentation aid, so it must not touch board state.
- (laser) The laser pointer is not saved to `board.json`. BECAUSE: it is not board content, so it must not enter undo history.
- (laser) The laser tracks the pointer inside iframe items by listening on each same-origin frame's own document. BECAUSE: a parent-level listener goes blind over a frame, and every frame pinboard embeds is same-origin.
- (laser) While the laser is on, each iframe item hides the cursor with a same-origin stylesheet linked into that frame. BECAUSE: a parent cursor rule cannot cross the frame boundary, and the pdf.js viewer's CSP blocks inline styles.
- (keys) `K` toggles the laser pointer. BECAUSE: it is a letter adjacent to the drawing keys and was unbound.
- (ui) The tab rail's width and docking side are board state, persisted in `board.json`. BECAUSE: the rail's size and edge are part of the show's layout, so they follow the board between sessions.
- (ui) The rail's state is applied as the rail's CSS width and the `data-rail-side` attribute on the app root. BECAUSE: two CSS hooks are the whole surface the shell needs.
- (ui) The rail width is bounded by a 60px minimum and half the window maximum. BECAUSE: the user wants to shrink the rail almost away, but never to zero or a width that swallows the board.
- (keys) Rail resize and dock flip are not on the undo stack. BECAUSE: they are layout settings, and a drag would otherwise flood the history with one entry per pixel.
- (server) The server imports a local file by path and downloads a remote image by URL, writing only into `pins/`. BECAUSE: the browser cannot read an arbitrary local path, so the server is the only side that can.
- (items) A pasted web URL first becomes a link item showing the full URL and opening in a new browser tab. BECAUSE: the user wants a pasted page on the board without the browser extension step.
- (items) When the probe says the URL is a web page the item becomes an HTML item showing a SingleFile capture. BECAUSE: most sites refuse to be framed, so the page has to be captured rather than linked.
- (items) When the probe says the URL is a file the item becomes that file's type. BECAUSE: a file behind a URL takes the same path as a dropped one.
- (server) The server decides what a URL is by the `Content-Type` of a HEAD request, never by the URL's extension. BECAUSE: the server knows what it serves, so an extension-less image or a `.php` page would otherwise be misclassified.
- (server) A `.pdf` suffix forces a PDF download. BECAUSE: some sites answer PDFs with the wrong MIME type, so the one extension that matters overrides the header.
- (server) A page capture is the SingleFile CLI, `single-file-cli` driving Chromium over CDP, run by the server as a subprocess. BECAUSE: the core must run inside the live page with a privileged fetch, which the CLI provides.
- (server) pinboard never runs SingleFile in its own page. BECAUSE: a same-origin iframe cannot script a cross-origin page at all.
- (server) Capture options are hard-coded defaults, Zotero's set with scripts blocked, optionally overridden per key by `singlefile.json` in the project folder. BECAUSE: the user wants zero configuration to start and one file to tune a project without a settings panel.
- (server) `singlefile.json` also names the Chromium executable. BECAUSE: the one file that tunes a capture is the one place its browser should live.
- (server) A capture asked for with scripts keeps them for that job only. BECAUSE: a snapshot without scripts is a page nothing can un-render on camera.
- (items) An item captured from a URL keeps that URL and a `scripts` choice, where absent means blocked. BECAUSE: the item must remember where it came from to be refreshed, and with what.
- (items) A captured item's control bar holds a re-download button and the scripts checkbox, with a spinner while capturing. BECAUSE: the user asked for the controls apart from the pin and name so they do not crowd the chip.
- (items) A re-download overwrites the same `pins/` file in place and captures with the item's scripts choice. BECAUSE: overwriting keeps every item referencing the file in step without piling up copies.
- (items) The row above an item's top-right corner is the item control bar, drawn from a declaration on the item's type. BECAUSE: each type contributes its own controls without the board naming a type.
- (items) The item control bar shows only while the item is interacted or while the type reports a status worth showing. BECAUSE: the user wants the area just outside the frame chrome-free during a recording except on demand.
- (items) The item control bar never shows because the file name is pinned. BECAUSE: a pinned name is a label, not a reason to surface controls.
- (items) The command bar is the chrome above an item's top edge: the filename chip top-left, the type's controls top-right. BECAUSE: the user reads chip and controls as one bar.
- (items) The command bar shows by one rule: while the interact modifier is held, on every item at once. BECAUSE: a board-wide hold must light every bar without lighting every outline.
- (items) A PDF item has a colour choice of inherit, light, or dark, defaulting to inherit. BECAUSE: the user wants a per-PDF override of the board's mode.
- (items) A PDF's colour choice is cycled by a button in its item control bar. BECAUSE: the control bar is where a type's own controls live, so the choice belongs there.
- (items) A PDF's colour choice is a saved setting and not an undo step. BECAUSE: like the scripts checkbox it is a setting rather than board content.
- (items) A capture is one undo entry: undo removes the item and the file stays in `pins/`. BECAUSE: the file is not on the undo stack, as for any deleted item, and a second item may reference it.
- (import) The item control bar shows a spinner at its right while an item's capture is running. BECAUSE: a capture takes seconds to a minute, so the user must see that something is happening.
- (import) During a capture the page polls the server for the job's result. BECAUSE: the stdlib server holds no long connection, so polling is the only way to learn when the job ends.
- (import) Every paste goes through one chokepoint in the import slice, which resolves a clipboard to at most one item. BECAUSE: paste is external input and must have a single place that decides what it becomes.
- (import) The chokepoint resolves a clipboard in the order image file, HTML image, URL, file path. BECAUSE: a web image copy arrives as image plus text at once, so one order has to decide which wins.
- (items) Every imported item with a file shows a chip outside its top-left corner naming the file, while interacted. BECAUSE: during a recording there is no other way to show which file an item is.
- (items) The filename chip is pinned per item by a pushpin, and the pin is a persisted item field. BECAUSE: the user wants to choose which file names stay on screen, without a board-wide setting.
- (items) An item's pinned flag is copied by duplicate and restored by undo, like any other item field. BECAUSE: the pin lives on the item, so it follows the item wherever it goes.
- (items) A note is an item type whose text and formatting are stored on the item in `board.json`. BECAUSE: the user wants typed labels on the board itself, with the board folder the only home for content.
- (items) A note has no file and is never imported. BECAUSE: a note is made on the board, so there is nothing to import.
- (items) A note is created with `T` or a toolbar button, placed at the viewport centre. BECAUSE: a note is the first item made on the board rather than dropped.
- (items) A note is edited by double-clicking it. BECAUSE: double-click is already the gesture that hands an item to its content.
- (items) A note's corner grips change its font size and box proportionally. BECAUSE: this is how a text object behaves in every vector graphics package.
- (items) A note's right-edge midpoint grip changes only its width so the text re-wraps. BECAUSE: the width is the only thing a user needs to control the wrapping.
- (items) A note's height always follows its text. BECAUSE: a text box taller than its text is an empty box on a recorded frame.
- (items) A note's text is live HTML at its stored font size, never a scaled image or CSS transform. BECAUSE: re-rendering glyphs at the real size is what keeps text crisp.
- (items) A note's font size, face, colour, bold, and italic are set from a mini toolbar floating above the note. BECAUSE: the user does not want note-only controls in the shared toolbar.
- (items) The note's mini toolbar shows only while the note is interacted. BECAUSE: interact chrome is keyed to interact alone, never to selection.
- (items) A note's font face is one of three generic families, sans, serif, or mono, stored by name. BECAUSE: every system has them, so a board renders the same on any machine without loading fonts.
- (ui) A plain mouse-wheel zoom glides from the current camera to its target over a configurable duration, zooming around the cursor. BECAUSE: a wheel notch is one large step that reads as a jump.
- (ui) `Shift+wheel`, two-finger pan, and trackpad pinch apply at once. BECAUSE: the other wheel paths are gestures that must track the fingers or a pan nobody asked to animate.
- (ui) A new wheel notch during a zoom glide extends the glide toward the new target instead of restarting it. BECAUSE: a restart would turn fast spinning into a series of separate jumps.
- (ui) A zoom glide is finished at its target when any other camera change arrives. BECAUSE: two things must never move the camera at once.
- (ui) A zoom glide is dropped on a tab switch. BECAUSE: the old tab's camera is out of view the moment the switch happens.
- (items) A proportional corner drag locks to the type's intrinsic aspect, an image's file or a PDF's page. BECAUSE: releasing Ctrl mid-drag must put a stretched item back to its true shape.
- (items) A type with no intrinsic aspect locks to the item's proportions at pointer-down. BECAUSE: there is no true shape to return to, so the one the drag started from is the only reference.
- (items) The resize mode is read live on every pointer move, so pressing or releasing `Ctrl` mid-drag flips the geometry. BECAUSE: most editors apply the modifier live, and recomputing from the pointer-down snapshot keeps the flip from accumulating error.
- (keys) `0` recenters the current tab on the centre of everything on it, items and strokes together, keeping the zoom. BECAUSE: after panning around a large board the user needs one key to find the content again.
- (keys) `0` does nothing on an empty tab. BECAUSE: there is no centre to recenter on, so a camera move would be arbitrary.
- (ui) Each tab bar shows the tab's title over its timer, and only the active tab's timer accumulates. BECAUSE: the user wants one clock per beat that runs only while that beat is on screen.
- (ui) Switching tabs pauses the one left and resumes the one entered at its accumulated time. BECAUSE: a beat's clock is its own, so leaving and returning must not reset it.
- (ui) A tab's elapsed time is never persisted and only the reset button zeroes it. BECAUSE: elapsed time is a live reading, not board content, so saving it would cost a write per tick.
- (ui) A reloaded board starts every tab at zero. BECAUSE: elapsed time is never persisted, so a reload has nothing to restore.
- (ui) A tab has a time limit in minutes, persisted in `board.json` and defaulting to 5. BECAUSE: the limit is a property of the beat, while the elapsed time is not.
- (ui) A tab's time limit is copied by duplicate and editable by double-clicking the timer text. BECAUSE: a duplicated beat has the same length, and the timer is the one place the limit shows.
- (ui) The active tab bar is tinted green under 70% of the limit, yellow to the limit, and red past it. BECAUSE: the user wants the stage decipherable at a glance from across the room.
- (ui) Red means the beat is over, not nearly over. BECAUSE: a presenter who sees red needs to know the beat has already run, not that it is about to.
- (ui) The timer keeps counting past the limit. BECAUSE: a clock that stopped at the limit would hide how far over the beat has run.
- (ui) The selected tab is marked by a 6px accent bar on its canvas-facing edge, with a gap on every side. BECAUSE: the accent bar marks selection only, so it must stay distinct from the timer colour.
- (ui) The accent bar flips with the rail's dock side. BECAUSE: the canvas-facing edge is whichever side the rail is not docked on, so the bar follows the rail.
- (ui) A reset button beside each timer zeroes that tab's elapsed time, and shift-clicking any reset button zeroes every tab's. BECAUSE: resetting a timer is a start-over gesture, not board content.
- (ui) Neither timer reset is undoable. BECAUSE: a start-over gesture has no meaningful inverse, so undo would only restore a stale clock.
- (ui) Timer colours come from the `--timer-green`, `--timer-yellow`, and `--timer-red` theme variables, which every shipped theme must define. BECAUSE: a hard-coded colour would not match every light and dark theme.
- (ui) A theme an end user drops in may omit the timer variables and loads on the `:root` fallback. BECAUSE: a theme folder holds files written before a variable existed, so rejecting them would break the drop-in-without-rebuild promise.
- (tests) The timer tick updates only the active tab bar's text and background and never emits a store event. BECAUSE: the rail rebuilds on every `change`, so a tick that emitted would rebuild the rail once a second.
- (tests) The timer tick never schedules a save. BECAUSE: elapsed time is not persisted, so a save per tick would write for nothing.
- (tests) Every Rust test is an `#[rstest]` under a 30-second global timeout. BECAUSE: the user does not want a test runner hanging.
- (tests) The server's behaviour is pinned test for test against the original Python server's 94 tests. BECAUSE: the port's fidelity is what the suite proves.
- (ui) The timer row reads elapsed over limit, `00:12:34 / 00:01:23`. BECAUSE: the presenter reads both at once.
- (ui) A limit is a decimal number of minutes so `0.5` is thirty seconds. BECAUSE: a short beat is shorter than a minute.
- (ui) The accent bar sits outside the tab bar's coloured area with a gap of rail background between them. BECAUSE: the bar marks selection and the colour marks time, so they must not read as one shape.
- (ui) The close button is centred on the whole two-row tab bar. BECAUSE: the close is a property of the tab, not of either row.
- (draw) The draw layer renders the loaded tab's strokes in its constructor, exactly as the board's constructor renders its items. BECAUSE: nothing emits `change` after boot, so a view that waits for an event renders nothing until the first edit.
- (items) A markdown or text frame picks its colours by a `[data-mode]` rule scoped to both the frame's root and body. BECAUSE: the palette variables live on the body, so a rule on the root alone resolves them to nothing.
- (draw) The stroke palette holds only saturated hues that read on both light and dark boards. BECAUSE: the dark background is `#1b1d22` and the light panels are white, so a swatch of either disappears on one mode.
- (draw) White and black are not swatches and are reachable only through the custom picker. BECAUSE: either disappears on one of the two board modes, so neither can be a first-class swatch.
- (draw) The eraser removes strokes only, and a press-and-drag sweeps every stroke the pointer's path touches between consecutive samples. BECAUSE: browsers deliver pointer moves at most once per frame, so a quick sweep jumps between samples.
- (draw) A point test alone lets a thin stroke slip through the eraser. BECAUSE: between two samples the pointer moves further than a thin stroke is wide.
- (draw) The whole eraser sweep is one undo entry. BECAUSE: a sweep is one gesture that undo should reverse as one.
- (arch) The front end probes the server with a heartbeat every 5 s. BECAUSE: one heartbeat means no request site needs to know the overlay exists.
- (arch) The first failed probe raises a full-screen overlay that blocks every input until a probe succeeds. BECAUSE: the user will not work on a board that is silently failing to save.
- (ui) The server-offline overlay reads "Server offline. Restart pinboard server" and has no button. BECAUSE: the only fix is restarting the server, and a dismiss would let saves fail silently again.
- (ui) The offline overlay lifts by itself when the server answers again. BECAUSE: the server being back is the whole condition, so the user should not have to dismiss what is already fixed.
- (arch) When the offline overlay lifts, the front end saves the board unconditionally. BECAUSE: a save refused during the outage is not rescheduled on its own.
- (arch) The server is vertical slices under `crates/`, one crate per domain, each mounting its axum routes through one `activate`. BECAUSE: a slice is the unit one agent can change alone.
- (arch) Each server slice's `activate` is called only from the binary's composition root. BECAUSE: one composition root is the one place the route table can be read.
- (arch) No server slice imports another and there is no message bus. BECAUSE: a request/response server needs none of the TUI's actor machinery.
- (server) The server answers `HEAD /ping` with 204 and no body. BECAUSE: the heartbeat needs a probe that cannot fail for any reason other than the server being down.
- (server) The server is a Rust binary with the front-end build output embedded at compile time. BECAUSE: a cwd-relative `build/` made every project a 14 MB copy and left nothing installable.
- (server) A project folder holds only `board.json`, `pins/`, and optionally `themes/`, `singlefile.json`, and `pins/.hashes.json`. BECAUSE: the project folder is the show, so everything in it has to be something the show needs.
- (server) The server never writes outside the project folder. BECAUSE: the user wants a project to be self-contained and portable, and a stray write would break that.
- (server) Every static response matches the original Python server byte for byte: path, query keys, status, JSON body, headers. BECAUSE: the port kept every observable, and the untouched front end is the oracle that the two agreed.
- (server) Embedded assets carry no `Last-Modified` header, one departure from the Python server's responses. BECAUSE: an embedded asset has no mtime, and inventing one would make the byte-for-byte claim a lie.
- (server) A dotfile under the project is a 404, the other departure from the Python server's responses. BECAUSE: the hash index lives under `pins/` and must never be served as a pin, and Python had no dotfile to protect.
- (server) No request body is capped: `POST /import` takes a dropped file and `POST /save` a `board.json` of any size. BECAUSE: the server runs locally and the user keeps files of hundreds of megabytes on the board.
- (server) A request cap would refuse material the board must hold. BECAUSE: a cap sized for a network server has nothing to do with what a local board needs.
- (server) File work in a handler runs on the blocking pool, never on the request thread, enforced by a lint. BECAUSE: a blocked worker cannot answer the heartbeat, which the browser reads as offline.
- (server) The de-dupe lookup answers from `pins/.hashes.json` and re-hashes a file only when its size or mtime changed. BECAUSE: a full re-hash on every import grew with the show and took seconds.
- (server) The project root and every path the server builds are marked-path types. BECAUSE: a `PathBuf` cannot tell a folder name from a relative name, and a Windows separator bug is invisible here.
- (server) A stored `src` is always `/`-separated. BECAUSE: the browser fetches it as a URL, and marked-path normalizes a relative path to the platform separator.
- (server) `pins/.hashes.json` is rebuilt from scratch when missing or corrupt, and is never served as a pin. BECAUSE: an index is a cache, so a bad one must cost one scan and nothing more.
- (import) A running import shows a persistent indicator with a live count, decremented on completion or failure. BECAUSE: imports range from instant to many seconds and the user had no feedback.
- (import) A failed import is a toast naming the file and the reason. BECAUSE: a silently skipped file left the user with an item that never appeared.
- (tests) The e2e tier writes every worker's scratch project under `/tmp/pinboard-e2e/<worktree-slug>/run-*`. BECAUSE: scoping the project to the worktree means two checkouts never delete each other's live dirs.
- (tests) `just e2e-clean` removes that worktree's `run-*` dirs and kills any `pinboard` server whose command line names that root. BECAUSE: a worker killed without teardown leaves its project and its server behind.
- (tests) `just e2e-clean` also removes Playwright browser profiles no live process holds. BECAUSE: a killed worker leaves its browser profile behind, and a stale profile is state the next run inherits.
- (tests) `just e2e-clean` runs before every recipe that starts Playwright. BECAUSE: a leftover from a killed run would otherwise be the state the next run starts from.
- (keys) Key presses are captured on `document` before anything else sees them. BECAUSE: the app must decide whether a key is the board's or an interacted item's.
- (keys) A key addressed to a text field is the field's, and the app never acts on it. BECAUSE: the tab-rename field is not an item, and board keys ran over the user's typing.
- (keys) While an item is interacted the app lets every key through and consults no binding. BECAUSE: an interacted item owns the keyboard, and Delete must never fire over a player.
- (keys) With nothing interacted the app runs the key's binding and stops the event. BECAUSE: nothing downstream may also act on a key the board has taken.
- (keys) The key table is about the board only, with two scopes, `selected` and `always`. BECAUSE: items own their own keys, so the table never needs a type.
- (keys) Each key is bound once, and the host refuses a second binding for the same key. BECAUSE: a flat table has one slot per key, and the popup lists one meaning per key.
- (keys) `selected` bindings fire while anything is selected, and `always` bindings fire regardless; both need nothing interacted. BECAUSE: selected is the meta-level state for positioning and deletion.
- (keys) An item's content keys are handled by its own view on its own element, never by the key table. BECAUSE: a video's or audio item's Home and End act on its content, which only it receives while interacted.
- (keys) An Escape the interacted item does not handle exits INTERACT and clears the selection. BECAUSE: Escape has to be a reliable way out of an item.
- (keys) With nothing interacted, Escape does nothing. BECAUSE: there is nothing to leave.
- (keys) An interacted iframe item holds the keyboard, and the board tracks the modifier inside the frame. BECAUSE: key events inside a focused frame never reach the parent document.
- (keys) A video item's Home, End, and Shift+Home set its marks only while it is interacted. BECAUSE: the marks are the video's own state, so a shielded video ignores them.
- (ui) The shortcuts popup lists the board's keys only, grouped by slice and under "Selected items". BECAUSE: an item's keys are documented where the item is.
- (interact) Interact is one per-item enum: NONE, INTERACT, or INTERACT_STICKY. BECAUSE: two fields for how interact was entered let every consumer re-derive it differently.
- (interact) INTERACT is Alt held over the item; INTERACT_STICKY is a double-click. BECAUSE: the two differ only in whether Alt released drops them.
- (interact) isInteracted() is the single predicate every surface reads. BECAUSE: one value with one helper is the only shape that cannot drift.
- (interact) At most one item is INTERACT_STICKY. BECAUSE: a second double-click moves stickiness rather than adding a second sticky item.
- (interact) Alt released drops every INTERACT and leaves INTERACT_STICKY untouched. BECAUSE: stickiness means do not drop interact when Alt is released.
- (interact) While Alt is held, the item under the cursor is interacted. BECAUSE: mouse over plus Alt is interact, with no conditions.
- (interact) While Alt is held, every selected item is interacted. BECAUSE: the user selected it and pressed Alt, and expects to see its toolbar.
- (interact) A sticky item, a hovered item, and a selected item can all be interacted at once. BECAUSE: the two Alt rules are independent of each other and of the pointer.
- (interact) An item's hit area is the live union of its rotated box and its mounted toolbar's box. BECAUSE: the toolbar floats outside the item, and leaving the item for it must not drop INTERACT.
- (interact) Every item bar is shown by isInteracted() and nothing else; selection is never consulted. BECAUSE: INTERACT MODE IS INTERACT MODE, and a bar keyed to selection showed while shielded.
- (interact) On an interacted item the content gets the press and the wheel, with no modifier or variant check. BECAUSE: a leftover modifier check turned an Alt-held press into a board selection.
- (interact) The board never drags, selects, or zooms from a pointer over an interacted item. BECAUSE: the wheel reached the board only because iframe focus happened to hide it.
- (interact) A content press on a frame item moves focus into the frame, and the modifier listeners follow it. BECAUSE: Alt released inside the frame must still clear the hold.
- (interact) A frame taking focus fires the parent window's blur, which is not the user leaving. BECAUSE: on Firefox it fires before activeElement moves, and reading it cleared the Alt hold.
- (items) An audio item is a wavesurfer.js waveform over one hidden audio element, with a single region. BECAUSE: the user wants exactly one range per clip.
- (items) An audio item's region is its start and end marks; a start alone is valid and an end is optional. BECAUSE: the range and the marks must be the same thing.
- (items) A new audio item is 500 by 80. BECAUSE: a waveform is a strip, and a video-sized box leaves the board mostly empty.
- (items) An audio item's play starts from wherever the playhead was left. BECAUSE: the presenter scrubs through a clip even with a mark set.
- (items) An audio item's play button toggles playback. BECAUSE: a play button with no pause path could not stop a clip.
- (items) An audio item's jump-to-start button moves the playhead to the start mark and keeps the play state. BECAUSE: the button is how the playhead moves, not whether the item plays.
- (items) An audio item's playhead always stops at the range's end mark, never rewinding. BECAUSE: the user wants playback to stop and the playhead to stay.
- (items) An audio item's playhead always stops at the end of the audio track. BECAUSE: there is nothing beyond the track to play, so it is never looped or held open.
- (items) An audio item's range body ignores the pointer, and only its two handles are grabbable. BECAUSE: the range sits above the waveform and swallowed drags that should scrub.
- (items) Every interactive surface of an audio item is live only while it is interacted. BECAUSE: items are either interactable or not, with no exceptions.
- (items) An audio item's mini toolbar floats below the item only while it is interacted. BECAUSE: a player's controls belong underneath, and chrome stays out of a recorded frame until asked for.
- (items) Every audio mark change, by key, button, or handle drag, is one undo entry. BECAUSE: one gesture is one step of history.
- (items) An audio item falls back to a flat bar with a draggable playhead when the browser cannot decode the file. BECAUSE: a view never throws for a bad file.
- (items) An audio item's waveform, playhead, and range colours come from the active theme and follow a theme change live. BECAUSE: nothing in an item may hard-code a colour the theme owns.
- (items) An audio item's playhead is the theme accent. BECAUSE: the playhead is the one line the eye must find instantly.
- (items) An audio item's range handles are the theme's timer-green. BECAUSE: the handles must never share the playhead's colour, and foreground is too contrasty.
- (items) An audio item's range is translucent. BECAUSE: an opaque range hides the waveform it describes.
- (items) An audio item's range shows its length as a dark translucent label at its bottom-right. BECAUSE: the presenter needs the marked span's duration at a glance.
- (items) An audio item's range label hides when the range is too narrow to hold it. BECAUSE: a label wider than its range would cover waveform it does not describe.
- (items) A start-only range shows no length label. BECAUSE: an open-ended range has no length to show.
- (items) A video item's seek strip is a tall band over its bottom edge, live only while interacted. BECAUSE: a player's timeline belongs on the frame, and chrome stays off a recorded frame.
- (items) A video item's seek strip holds one range whose two handles are its start and end marks. BECAUSE: the range and the marks must be the same thing, as on audio.
- (items) A video item's playhead always stops at the end mark, never rewinding. BECAUSE: the user wants playback to stop and the playhead to stay.
- (items) A video item's mini toolbar floats below the item with audio's controls, shown only while interacted. BECAUSE: video and audio are both players and must read alike.
- (items) Every video mark change, by key, button, or handle drag, is one undo entry. BECAUSE: one gesture is one step of history.
- (keys) A video item's `,` and `.` step one frame while it is interacted, with no on-screen buttons. BECAUSE: the user wants frame stepping as keys only.
- (items) A video item stores the frame rate the server measured with ffprobe at import. BECAUSE: `,` and `.` must step exactly one frame.
- (items) A video item with no stored frame rate steps a thirtieth of a second. BECAUSE: a missing tool must never block an import.
- (server) The server runs ffprobe and ffmpeg on an imported video, never failing the import when either cannot. BECAUSE: the frame rate and thumbnails are niceties, not preconditions for the item.
- (items) Video and audio keep separate range implementations: video's on a seek strip, audio's on a waveform. BECAUSE: the two differ enough to warrant separate versions.
- (items) A new video imports at its file's aspect, with the longer side at most 1280. BECAUSE: a fixed landscape box puts black bars on a portrait video.
- (items) A video scrub seeks at most every fifty milliseconds and never stacks a seek. BECAUSE: a queue of seeks leaves the picture seconds behind the thumb.
- (items) A video's thumbnail strip arrives after import, by a background job, and is absent until then. BECAUSE: the video must reach the board before its thumbnails exist.
- (server) A video's thumbnail sheet is looked up by pins path, never by job id. BECAUSE: a reload or a de-duplicated drop must find a finished sheet as done.
- (items) A video adopts its thumbnail strip as a normalisation, never as an undo entry. BECAUSE: undo must not strip the previews off a video the user did not touch.
- (server) The server gates its ffprobe and ffmpeg runs on its own copy of the video type's extensions. BECAUSE: the server has no registry to ask and must not import the client's.
- (server) A `.mkv` file is served as video/x-matroska, matching what the Python server's MIME table answers. BECAUSE: the Rust table reproduces the Python server's MIME answers exactly, and it never had a `.mkv` to serve.
- (items) A `.mkv` file is a video item, claimed by extension rather than by the browser's MIME guess. BECAUSE: a MIME-guessed item is never probed, so it has no measured frame rate and no thumbnails.
- (items) A video's subtitles are fields on the video item, not an item of their own. BECAUSE: they must follow the video through move, resize, and duplicate with no link to maintain.
- (items) A video's subtitle box is stored as fractions of the picture's width and height. BECAUSE: resizing the video must carry the box and its text with it.
- (items) A video's subtitles are off until the item's caption toggle turns them on. BECAUSE: a file having subtitles does not mean the user wants them on screen.
- (items) A video's caption toggle is a saved setting and not an undo step. BECAUSE: it is a choice about the item, like the capture scripts checkbox, not board content.
- (items) Every subtitle box move or resize on a video is one undo entry. BECAUSE: one gesture is one step of history.
- (server) A video's subtitle sidecar is `<video>.srt` beside it in `pins/`. BECAUSE: extraction and a file added by hand must be the same thing, under one name.
- (server) A video's first embedded subtitle track is extracted to its sidecar when none exists. BECAUSE: the user chose no button, so extraction runs unasked the first time the video is asked about.
- (server) A video's subtitles are looked up by pins path, never by job id. BECAUSE: a reload, a de-duplicated drop, and a sidecar added by hand must all be found the same way.
- (items) Video and audio volume is a saved setting on the item, written only when non-default. BECAUSE: a level is a choice about the item, like captions, not board content.
- (items) A player's volume and mute are not undo steps. BECAUSE: one gesture on a slider is a setting, and undo must skip it.
- (items) The volume icon is the mute button and has a muted and an unmuted state. BECAUSE: the user asked for one control to show and toggle mute.
- (items) Mute is a separate flag: the slider keeps its level and unmuting restores it. BECAUSE: unmute must return to the level the presenter set, not to full.
- (keys) M toggles mute on an interacted player while it is interacted. BECAUSE: an interacted item owns the keyboard, so the key is the item's own.
- (interact) The wheel adjusts volume anywhere in an interacted player's hit area, item box or toolbar. BECAUSE: the user asked for the wheel to work without aiming at the slider.
- (interact) Over an interacted player the wheel never zooms the board. BECAUSE: the board's wheel rule hands the wheel to the content, and the player takes it.
- (keys) Holding Ctrl during a corner drag resizes width and height independently. BECAUSE: a PDF or web page reflows to any shape, and the user wants that on demand.
- (keys) Alt is the interact modifier: held over an item it enters interact, and released it leaves. BECAUSE: interact must be one modifier so every surface reads the same key.
- (draw) Strokes paint above items, but the draw layer takes the pointer only while a draw tool is active. BECAUSE: strokes must be visible over content without blocking a click on it.
- (import) Dropped files are copied into pins/, and items reference pins/... paths. BECAUSE: the project folder is the show, so every file it shows must travel with it.
- (arch) The browser only ever dials its own server; the one outbound connection is the server's page capture. BECAUSE: a board must work offline, and a capture is the single thing that needs the internet.
- (items) A generated document frame is sandboxed with allow-same-origin only, never allow-scripts. BECAUSE: a frame with both can escape its sandbox, and a read-only document needs no script.
- (arch) app/main.js is the only file that reads DOM ids from index.html, and names no tool, type, or mode. BECAUSE: the composition root wires, never decides, so a slice owns every name it introduces.
- (items) A v2 board's rect highlights are dropped on load rather than rendered. BECAUSE: a rect cannot become a pdf.js annotation, and one that rendered wrong would be worse than none.
- (items) A PDF highlight's colour is stored as the viewer emits it, 0..255 integers, never rescaled. BECAUSE: the viewer indexes its hex table by integer, so a 0..1 colour renders near-black.
- (items) An HTML item's frame is sandboxed with scripts and same-origin together. BECAUSE: a SingleFile capture needs both to run, and only files the user placed in pins/ are loaded.
- (items) A chip whose item remembers a web address shows the address above the file name. BECAUSE: the user wants to tell captured pages apart by where they came from.
- (items) The chip's address row and name row are each one ellipsized line, capped at the item's width. BECAUSE: a long address must never wrap or widen the chip past its item.
- (items) A chip's two rows come from a pure rule over `src` and `url`, never the item's type. BECAUSE: the board is type-blind, so a field is the only thing it may read.
- (tests) The chip's two-row and truncation facts are proved by seeded pinned `html` items, not a capture job. BECAUSE: a seeded item with `url` arranges the chip without the seconds-long SingleFile run.
- (keys) On the last tab, PageDown inserts a tab after it when the tab holds content. BECAUSE: paging past the last built beat must land on a fresh one.
- (keys) PageDown never inserts a tab from an empty tab. BECAUSE: the user never wants two consecutive empty tabs.
- (server) A page capture's classic inline script bodies are unescaped before the file is written, except `<\/script`. BECAUSE: SingleFile escapes every `</`, and `/</g` closing a regex yields an unmatched parenthesis.
- (server) The capture repair leaves module, JSON, and external script bodies byte-identical. BECAUSE: SingleFile escapes only classic bodies, so unescaping the rest corrupts an author's literal `<\/`.
- (server) A capture keeps hidden elements (`removeHiddenElements: false`). BECAUSE: a mobile control hidden by a width media query at the capture viewport is otherwise stripped as `sf-hidden` and can never appear in a narrow item.

- (connections) A connection is stored on the tab as two item ids, and its endpoints are those items' centres. BECAUSE: an endpoint that is recomputed from the items cannot go stale when either one moves.
- (connections) Connections paint below items, with one saved board-wide key toggling them above strokes. BECAUSE: a dense graph must not cover the documents it relates, and a recording may need the opposite.
- (connections) A connection's bar shows while the pointer is over its line with the interact modifier held, or while the line is selected. BECAUSE: the bar is interact chrome, keyed to the same modifier as every item's.
- (connections) A connection is made by the Connect tool: a press on one item and a release on another. BECAUSE: a press-and-release across two items is the gesture a graph is drawn with, and needs no selection first.
- (connections) Deleting an item removes its connections in the same undo entry. BECAUSE: a line to nothing must not survive the item it names, and one undo must reverse the whole gesture.
