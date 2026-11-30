# DIVERGENCES.md

Every departure from `.plans/pinboard/plan.md`, logged at the moment it happened.

## D-1: Server falls back to `build/` for root-referenced assets
- When: Shell unit (a708eef)
- What diverged: §2 "server.py … serves the project folder statically" and the inventory note "serves `build/` at `/` and the project folder alongside"
- Why: `build/index.html` is served at `/`, so its relative references (`./bundle.js`, `./styles.css`, `./pdf.worker.min.mjs`) resolve to the project root, not `build/`. Either the HTML had to hard-code a `/build/` prefix (breaking direct `file://` opening of `build/`) or the server had to look in `build/` as a fallback.
- Resolution: `do_GET` resolves project files first (media/, board.json win), then falls back to `build/<path>` for any path not found at the root. Covered by `test_build_assets_served_at_root`.
- Spec changed: no (behaviour is a strict superset; the end state is unchanged)

## D-2: Status strip is a two-row grid, not one line
- When: Shell unit (a708eef), found by the image-model pass
- What diverged: §2 "A status strip … shows: current mode, the configured interact modifier, the current tab name, and the position" — one strip, four facts
- Why: In a single 200px row the tab name truncated to a single letter ("T.", "S."), confirmed by the image model reading `01-1-empty.png`. Four facts do not fit on one line at a readable size within the rail's width.
- Resolution: The strip is 44px tall with two compact rows: `[mode] [modifier] [n / total]` on top, `[tab name]` below. Still directly above the rail, same width and edge. Re-verified: full names "Tab 1" / "Second" readable, no clipping.
- Spec changed: no (all four facts are shown; layout detail only)

## D-3: PDF page counter is top-right, not bottom-right
- When: Board unit (dedeea2)
- What diverged: nothing in the contract fixes the corner; this records the choice
- Why: A tall PDF page is routinely clipped by the viewport bottom; a bottom-right counter was off-screen in testing (image model: "no label").
- Resolution: Counter moved to the top-right, visible whenever the page's top is visible. Image model confirmed "1 / 2" → "2 / 2".
- Spec changed: no

## D-4: PDF page change is a key binding (`Ctrl+Page Up/Down`)
- When: Docs unit
- What diverged: §2 lists PDF as "pinned to a stored page number" but specifies no way to change the page; §3 I9 requires every README binding to exist and vice versa
- Why: README needed to tell the user how to pin a different page. Without a binding the README described an impossible action (a bug per Decision Rules).
- Resolution: Two `items`-scoped bindings added to `bindings.js` and README: `Ctrl+Page Up` / `Ctrl+Page Down` change the selected PDF's page, undoable. Bare `Page Up/Down` remain tab navigation.
- Spec changed: yes — §2 "Items › PDF" gains "page changed with Ctrl+Page Up / Ctrl+Page Down on a selected PDF"

## D-5: HTML iframe sandbox allows scripts + same-origin
- When: Board unit (dedeea2)
- What diverged: none from the contract (it requires live HTML with scripts); recorded because Chromium logs "An iframe which has both allow-scripts and allow-same-origin … can escape its sandboxing"
- Why: A SingleFile capture needs both flags to run its inlined scripts and read its own resources.
- Resolution: Accepted. pinboard only loads files the user placed in `media/`; the sandbox keeps `allow-top-navigation` and `allow-popups` off. The stray `allow-popups-to-escape-sandbox` flag from the first draft was removed.
- Spec changed: no

## D-6: Strokes store a flat point array
- When: Drawing unit (014054b)
- What diverged: §2 "Strokes are stored as plain data in board.json per tab" (shape unspecified); the first `state.js` draft normalised to `[[x,y],…]` pairs
- Why: Konva's native `Line.points` is a flat `[x0,y0,x1,y1,…]`; pairs meant a conversion on every render and a 2× larger file.
- Resolution: `points` is flat everywhere. `normalizeStroke` still accepts the pair form so a hand-edited or older file loads (unit-tested). Schema change happened before the first commit of the schema, so no migration is needed.
- Spec changed: no

## D-7: Shift+<key> falls back to the plain binding
- When: Video unit (fc732d1)
- What diverged: §2 "Items can be … nudged with arrow keys when selected" with Shift as the constraint key; `Shift+ArrowDown` was resolving to no binding
- Why: `keymap.js` keeps Shift on chords with non-letter keys (`shift+arrowdown`), and the binding is `arrowdown`. The constraint modifier made the key unmatchable.
- Resolution: `main.js` looks up the shift-chord first (so real bindings like `shift+delete`/`shift+home` win), then falls back to the plain key; handlers read `e.shiftKey`. Verified: `Shift+ArrowDown` nudges 10px.
- Spec changed: no

## D-8: Video seeks to 0.001s on load
- When: Video unit (fc732d1)
- What diverged: nothing in the contract; records a rendering choice
- Why: A paused `<video preload="metadata">` at `currentTime = 0` paints black until a frame is decoded (image model: "plain black rectangle" after reload).
- Resolution: After `loadedmetadata`, when the start mark is 0, seek to 0.001s so the first frame paints. With a start mark > 0 the existing seek already shows the start frame.
- Spec changed: no

## D-9: Playwright is pinned to the system Chromium
- When: Shell unit
- What diverged: §7 "Playwright is a dev-only dependency"
- Why: The installed Playwright 1.65 expects Chromium build 1255; the machine has 1254 cached and `/usr/bin/chromium` (156). Downloading a browser is a network fetch at dev time.
- Resolution: The drivers use `CHROME_PATH` (default `/usr/bin/chromium`) when present and fall back to Playwright's own browser otherwise. Playwright remains dev-only and is never shipped.
- Spec changed: no

## D-10: Tab-switch ghost — the contract's mechanism was backwards
- When: Fixes unit (b18cc9e)
- What diverged: §6 Traps "Tab-switch ordering … `render()` only deletes wrappers by iterating `this.views` — which `teardown()` just emptied — so the old tab's fresh wrappers are orphaned"
- Why: The observable bug was exactly as described (the previous tab stayed on screen), but the stated cause was not. Tracing the real sequence showed `selectTab` emitted `'tab'` **before** flipping `currentTab`, so `board.onStore('tab')` ran `teardown()` + `render()` against the **old** tab and re-created its wrappers; the following `'change'` → `render()` then had no reason to remove them because they were live in `this.views`.
- Resolution: Flip `currentTab` first (the actual fix), and keep a belt-and-braces sweep in `render()` that drops any `:scope > .item` whose id is not in the current tab. Driver: DOM count == model count on every switch, including a rapid triple-switch with an async-mounted video.
- Spec changed: no

## D-11: INTERACT never reached the view — cause was a missing call, not an empty map
- When: Fixes unit (b18cc9e)
- What diverged: §6 Traps "`mountView` is async; interact state is applied before the view exists … `views` is empty"
- Why: A handler trace showed `updateInteractClass` was **never called** at all on double-click: `onItemDblClick` set `this.interacted` and called `render()`, but `render()` only toggles a CSS class. `mountView` already re-applied interact state after async mounts (the code the trap asked for was already there). The view's `setInteract(true)` simply had no caller.
- Resolution: `setInteracted(id)` is the single place persistent interact changes; it notifies the previous and the next view. Every exit path (empty-board click, selecting another item, delete) goes through it. Driver: `video.controls === true` after double-click; mode kept after a single click inside the item; `false` + BOARD on empty-board click.
- Spec changed: no

## D-12: The hash lookup is a GET, not a POST
- When: Dedupe unit (6fa16c2)
- What diverged: nothing in the end state; records a wrong turn during the unit
- Why: The contract specifies `GET /import?hash=`. I first routed the lookup through the existing `POST /import` handler with an empty body. `urllib` sends no `Content-Length` for an empty body, and the keep-alive connection deadlocked in tests (three hung, 120s). The stack dump showed the server blocked in `_body()`.
- Resolution: Reverted to the contract: `GET /import?hash=<sha256>` is handled in `do_GET` and never reads a body. A `POST /import` with a body (and any hash on the query) is always a normal upload. Lesson: when the contract is specific about a transport detail, there is usually a reason.
- Spec changed: no

## D-13: "No selectable text" hint is at the top of the page
- When: PDF unit (bd128cd), found by the image-model pass
- What diverged: §2 "A page with no extractable text (scanned PDF) shows a one-line hint in INTERACT" — position unspecified; first draft put it at the bottom
- Why: A tall page extends below the viewport, so a bottom-anchored hint was off-screen (image model: "cannot be seen"). This is the D-3 lesson — a bottom-anchored label on a tall page — repeated.
- Resolution: The hint sits top-centre, just under the page controls, and is always in frame when the page's top is visible. Re-verified by the image model.
- Spec changed: no

## D-14: `H` is one binding with two jobs, not two bindings
- When: Highlights unit (b556b24)
- What diverged: §2 Final inventory "`src/bindings.js` + ctrl+shift+d, + h (when: 'selection')"
- Why: `lookup()` returns the first entry whose `when` matches, and `'always'` matches every scope, so an `items`-scoped `h` listed after the `always` hide entry is unreachable dead code. Worse, `check_keybinds` dedupes by key and reported "32 keys agree" — a false pass that hid the dead entry. The contract's own tiebreak already said hide wins on conflict.
- Resolution: One `h` binding (`when: 'always'`) documented with both behaviours; `main.js` tries the highlight first and falls through to hide when there is no selection inside an interacted PDF. The README row carries the same combined description so the cross-check is exact.
- Spec changed: yes — §2 inventory: there is no separate `when: 'selection'` binding; the single `H` binding does both.

## D-15: Click-to-remove a highlight is hit-tested on the wrap, not the highlight layer
- When: Highlights unit (b556b24)
- What diverged: §2 "Clicking a highlight in INTERACT deletes it" — mechanism unspecified; first draft put the listener on the highlight layer
- Why: The text layer (`z-index: 2`) sits **above** the highlight layer (`z-index: 1`) by design (text must stay selectable), so a click on a highlighted word lands on a transparent text span and the highlight layer never sees it. The highlight layer is `pointer-events: none` at all times.
- Resolution: One `pointerdown` listener on the PDF wrap hit-tests the click against the page-space rects (the same math the view already uses to draw them). This also surfaced a plain control-flow bug: the listener had been written after `return api`, so it never ran — `no-unreachable` is not in the project's lint rule set, so nothing flagged it.
- Spec changed: no

## D-16: A de-dupe cache miss is `200 {"path": null}`, not a 404
- When: Phase 6 regression run; fixes Phase 2 (6fa16c2)
- What diverged: §2 "server.py /import?hash=<sha256> returns the existing media path when a file with that hash exists" — status for a miss was unspecified; the first implementation answered `404 {"error": "no such file"}`.
- Why: Chromium reports **every** 404 response as a console error. A first-time import is by definition a miss, so each new file emitted one — the `visual-board` driver (which imports four files) reported `console errors: 4`. The "0 console errors" gate caught it; a miss is an ordinary answer, not a missing resource.
- Resolution: `200 {"path": "media/…"}` on a hit, `200 {"path": null}` on a miss, `400` only for a malformed hash. Client treats a falsy path as a miss. Two tests renamed (`…miss_is_200_null`) and the symlink test strengthened: it now asserts the outside-of-`media/` target is reported as *not found*, not just "some error".
- Spec changed: no

## D-17: The grid is a 45° lattice (two crossing families), not a single line pattern
- When: Follow-up run, Phase 5 (3a20796); corrects the first run's grid (D-11 era).
- What diverged: the first run shipped `repeating-linear-gradient(45deg, … 60px)` — ONE family of 45° lines — and it rendered as dashes at 100% and specks at ≤0.5×.
- Why: two faults. (1) The brief said "a GRID rotated 45°"; a grid has intersecting lines, and one family is half a grid. (2) A 45° stripe tiled into a square tile it cannot connect across is broken by construction — the earlier claim that it "pans and scales with the camera as the grid does today" was true of the math and false of the rendering. The image model confirmed it from screenshots (zoom 2 continuous, zoom 1 dashed, ≤0.5 specks).
- Resolution: `src/grid.js` draws a canvas tile containing BOTH families, regenerated at the current camera scale so the line stays ~1 device pixel, with an 8 px spacing floor. The tile is exactly one period in whole device pixels and the realised spacing is derived from it — that is what makes it seamless (a fraction-of-a-pixel period error produced one brighter line / blob / band per tile; all three were named by the image model and are gone). `--bg-grid` `#262932` → `#282c35` (WCAG relative luminance ×1.126, hue preserved; measured 1.122 from the rendered tile).
- Spec changed: yes — "single 45° diagonal line pattern" → "45°-rotated lattice, two crossing families, 60 px perpendicular spacing, continuous at every zoom". The RECORD entry is amended to match.

## D-18: Corner resize is always proportional; `Shift` no longer matters for corners
- When: Follow-up run, Phase 1 (1d695aa).
- What diverged: the plan's end state kept `Shift+corner` as "keep proportions" and made the non-uniform path stay available. The run removed the non-uniform path for grips entirely.
- Why: the user said "there is no situation where I want to scale non-uniformly", and non-uniform resize was the direct cause of the highlight-misplacement report: with aspect ≠ page aspect the canvas is letterboxed (scale `min(w/W, h/H)`) while highlights were positioned against the wrapper, so they slid off the page.
- Resolution: `board.resize()` preserves the aspect captured at pointer-down for every corner grip, `Shift` or not. Highlights and the text layer are now positioned over the **canvas**, not the wrapper, so a hand-edited non-uniform item still loads and keeps its highlights on the words. Edge grips are gone (there were none to remove; the four corners are the only grips).
- Spec changed: yes — "Hold `Shift` to keep the proportions" is removed from README; "Resize" now states proportions are always kept.

## D-19: PDF text selection is owned by the app, not by the browser's drag-selection
- When: Follow-up run, Phase 3 (4e12855).
- What diverged: the plan said to port pdf.js's `.endOfContent` sentinel and let the browser's selection flow. That alone made things WORSE: with a `pointer-events: none` container (invariant I7) the sentinel became the only anchor, so every press anchored at the END of the page.
- Why: pdf.js spans are absolutely positioned islands (11 px ink on a 14 px pitch) and native drag hit-testing is unreliable in the gaps — a slow single-line drag collapsed to nothing, a press above the first line selected nothing, a drag ending below the last line flipped the anchor to "Sph".
- Resolution: the layer owns the drag outright. `pointerdown` fixes the anchor (the browser's caret when on a span, else `nearestTextRange()`), every `pointermove` writes the range explicitly, and the native drag-selection is suppressed for the duration (`.textLayer.owned`). `nearestTextRange` resolves bands at the midpoint of the gap (ties → the line above), maps above-the-first-line to the start of text and below-the-last to the end.
- Spec changed: no — the end state ("a drag that starts in a gap, above the first line or below the last still selects the nearest text") is met; only the mechanism changed.

## D-20: A highlight covers the whole line box, and old highlights keep their old thin boxes
- When: Follow-up run, Phase 4 (ec005a1).
- What diverged: the first run stored the selection's `getClientRects()` box (a thin band tight to the glyphs). The follow-up stores the LINE box (pitch-high, no gap between consecutive lines), and old highlights are not migrated.
- Why: "the highlight on PDF is in the wrong spot and the wrong size" — the thin box was the "wrong size"; a highlighter covers the line. Old highlights are not migrated because rewriting stored user data without a way to re-derive the original selection would be guesswork.
- Resolution: `expandToLineBoxes()` snaps each rect's vertical extent to its line box (horizontal extent is kept, so partial lines stay partial); a line followed by a blank line is capped at 1.45× its ink height so a paragraph break is never painted. Old highlights load unchanged (they keep the thin boxes they were made with); re-create one with `H` to get the line box.
- Spec changed: yes — "covering the selection's line boxes" is now explicit and the no-migration rule is recorded.

## D-21: The grid is drawn on a viewport canvas, not tiled — most angles have no seamless tile
- When: Follow-up, grid-angle config (user: "need it 10 degrees in either direction").
- What diverged: D-17 shipped the lattice as a CSS background tile, exact at 45°. A `gridAngle` config needs it exact at every angle, and that tile cannot be.
- Why: a lattice is periodic only along its own basis directions. A rectangular tile repeats it seamlessly only when the rotation maps a lattice vector exactly onto the x or y axis — true at 0°, 45°, 90° and a few Pythagorean angles, at no other (tan θ is irrational). At 35° the best 105×73 tile leaves one family 7.9 px out of register per tile (stubs and blank patches, confirmed by the image model); the "fix" of deriving a shared spacing repaired the other family and left that one at 87% missing, because no W, H exist. Four attempts at the tile search were made before the premise was checked — the lesson is recorded in the commit, not just the result.
- Resolution: `src/grid.js` now owns a viewport-sized canvas behind the item layer and draws ~90 hairlines per redraw (p95 0.2 ms at 1280×800). The grid's phase is snapped to whole device pixels so lines never shimmer at fractional camera offsets (byte-identical canvas at (137.42, 89.6) and (137, 90)); content keeps its exact fractional transform. Spacing floor 8 px kept. `CONFIG.gridAngle` (1–89, default 45) in `src/keys.js`.
- Spec changed: yes — `.board` no longer carries the grid as a background image; the tile functions (`makeGridTile`, `gridTileGeometry`) are gone. Invariant I6 still holds (canvas is `#board`'s first child, `z-index: 0`, under the item layer at `1`).

## D-22: PDF items embed the official pdf.js viewer; hand-built text layer, page controls and highlight geometry are gone
- When: Follow-up (user: "pdf.js literally has highlighting built in. i don't know why we aren't hosting it in an iframe").
- What diverged: The contract had PDF items render one page with pdf.js core + a hand-ported text layer, hand-built `‹ n / N ›` controls, owned-drag selection and `H`-to-highlight rects. A PDF item is now the official viewer (`vendor/pdfjs`, the mozilla/pdf.js GENERIC release) in an iframe; selection, paging, find, zoom and the highlight tool are the viewer's own.
- Why: the hand-rolled selection needed three rounds and ~150 lines to approximate behaviour the viewer ships; the viewer's text selection "actually works" (user), and its highlighter is built in.
- Resolution: `src/items/pdf.js` (75 lines) mounts `iframe.item-pdf-frame` → `/pdfjs/web/viewer.html?file=<abs media path>#page=N`; `src/items/pdfview.js` is the bridge: replays stored highlights into the viewer's annotation-editor layers and serialises new ones back. `src/items/highlights.js`, the owned-drag/`nearestTextRange` code and `scripts/visual-select.mjs` are deleted. `pdfjs-dist` is no longer an npm dependency (the viewer is vendored, so the three-command startup needs no fetch). Highlights are stored as the viewer serialises them (`quadPoints`, `rect`, `outlines`, `color` `[r,g,b]` 0..255 integers, `pageIndex`, 0-based): schema v3. **v2 rect highlights cannot be converted** (nothing to rebuild a viewer editor from) and load as none. `H` is hide-for-recording only again. The grid/resize/Alt fixes from D-17..D-20 are untouched.
- Spec changed: yes — schema 2 → 3; `H` loses its highlight job; the `‹ n / N ›` control is the viewer's toolbar instead; a v2 board's highlights are dropped on load. Logged with this commit.
- Relocated (slice refactor, `.plans/pinboard-slices/contract.md`): `src/items/pdf.js` → `src/items/pdf/index.js`; `src/items/pdfview.js` → `src/items/pdf/viewer.js`. The viewer URL is now built inside `mount`, not at module scope, so the type's `index.js` is pure at import.

## D-23: Highlight colour is stored as the viewer emits it (0..255 integers) — the first v3 build divided it
- When: Follow-up (user: "PDF highlights show up as black when duplicating the element and when duplicating the tab … no color is picked").
- What diverged: D-22 shipped `color` divided to 0..1, on the inference that `deserialize()` takes 0..1. It does not: `HighlightEditor.deserialize` → `createDrawingOptions` → `Util.makeHexColor(r, g, b)` indexes a hex table by INTEGER, so `[1, 1, 0.6]` renders `#010100` (near-black) and matches no swatch in the picker.
- Why it hid on first load: the live editor still held its real colour; only an editor rebuilt purely from stored data (a duplicated item or tab) shows the stored value. The reload test passed for the same reason — it never compared colour.
- Resolution: `pdfview.js` stores `[r,g,b]` exactly as `serialize()` emits and replays it as-is; `state.js` treats 0..255 as canonical, clamps out-of-range components, and REPAIRS data written by the first v3 build (every component ≤ 1 with one fractional ⇒ multiply by 255) so boards saved in between come back as the colour that was picked. Three unit tests pin the unit; `visual-pdf` gained `dup-item-color` / `dup-tab-color`, which compare the rendered hex across every PDF frame after `Ctrl+D` and `Ctrl+Shift+D`.
- Spec changed: no — D-22's intent (store what the viewer serialises) is now actually true; its Resolution line's "color 0..1" was corrected in place.
- Relocated (slice refactor): the bridge named `pdfview.js` above is now `src/items/pdf/viewer.js`; the 0..255 canonicalisation and repair that lived in `state.js` is the pdf type's own `normalize` in `src/items/pdf/index.js` (the model delegates per-type fields to the type). A duplicated PDF mints fresh highlight ids through the type's copy hook, which is what keeps a copy's highlights independent of the original's.

## D-24: A new theme file needed `npm run build` to be discovered — CLOSED
- When: More file types + themes unit (plan `.plans/pinboard-more-filetypes`, §12 Record Updates)
- What diverged: §12's record entry: "the app applies one by name and discovers new ones **without a rebuild**". The first build wrote a manifest (`build/themes/index.json`) at build time and the app read only that, so dropping a CSS file into `build/themes/` did nothing.
- Why it was wrong: end users have `build/` and `server.py` and nothing else — no `node`, no source tree — so "run the build" is not a step they can perform. The spec was right and the implementation was not. The manifest was pure redundancy: each theme file's header already carries everything the app needs.
- Resolution: removed the manifest. `server.py` lists `build/themes/` on every `GET /themes`; `Themes.discover()` reads each file and takes name/mode/tm from its header using the one parser (`src/theme-header.js`) that `build.mjs` also validates with. A theme with no valid header or an incomplete variable set is skipped with a console warning rather than breaking the app. The build still validates and copies `themes/` — a developer's drop-in needs the build only to *copy* it; an end user's does not. `visual-text` checkpoint 11 writes `sepia.css` (and a headerless `broken.css`) into the live project's `build/themes/`, reloads, and asserts Sepia is offered and applies while Broken is not.
- Spec changed: no. The planned behaviour is now what ships; the earlier "Spec changed: yes (one clause)" line was the divergence and is withdrawn.

## D-25: Item colours were chosen by MODE, not by the theme file's `tm=` header — CLOSED
- When: More file types + themes unit (plan §12 Record Updates); closed on the user's instruction that "there shouldn't be anything hard-coded — it should be sourced from the directory".
- What diverged: §12: "Code and markdown item colours follow the active mode's TextMate theme" — read as *the theme's* TextMate theme, named by the `tm=` header each CSS file carries. The first build parsed `tm=` into the manifest but nothing consumed it: `docframe.js` bound `one-light` to light and `sonokai` to dark directly, and the markdown accents (link, muted, quote, code-bg, heading) were hard-coded hex constants. A theme file naming `tm=monokai` still got Sonokai.
- Why it was wrong: the user's requirement is that a theme file is the whole description of a theme. A `tm=` that is recorded but ignored is a hard-coded palette wearing a header.
- Resolution: `tm=` is the single source of truth. `src/tm-registry.generated.js` is produced by `build.mjs` from `@shikijs/themes`' own `themeNames` (65 palettes) plus the vendored Sonokai, as one lazy `import()` per palette so esbuild splits each into its own chunk; a theme file's `tm=` loads exactly that palette on demand from `build/chunks/` (never the network). `main.js` builds the palette PAIR from the installed light and dark theme files' `tm=` headers and hands it to the board; a frame is rendered for that pair, and a theme picked whose `tm=` differs re-renders the frames (`board.setTheme` → re-mount). Every document colour — code tokens, background, foreground, and the markdown accents — is derived from the palette JSON itself (`proseFromTm`, `mixHex`); no colour constant remains. The ONE remaining consultation of mode is the fallback when a `tm=` names nothing bundled, and it warns. `visual-text` checkpoint 11 drops in a theme declaring `tm=monokai` and asserts the code panels paint Monokai's `#272822` instead of Sonokai's `#2c2e34`.
- Spec changed: no. The planned behaviour is what ships; the earlier "Spec changed: yes" line is withdrawn.

## D-26: The laser tracks the pointer inside iframe items through each frame's own document — the planned "1-px stalker" never received an event
- When: `laser` task (plan §Solution, "Proven facts", phase 5); found by measuring before building.
- What diverged: the approved plan said the laser would read the pointer inside an interacted iframe through a 1-px transparent "stalker" element parked under the cursor. Measured in headless Chromium: a `pointer-events: none` element receives no pointer events at all (`peNone: 0`), and a stalker element parked under the cursor never gets a first event once the pointer is inside a frame (`stalkerMoves: 0`). A parent-level listener is equally blind over a frame (`docCapture: 0`). A full-viewport sheet above the frames does track (`sheetMoves: 14`) but takes every click from the frame (`0` clicks, and a dispatched `MouseEvent` cannot cross the frame boundary to forward it). None of the three is a mechanism for "tracks inside AND clicks pass through".
- Why it was wrong: the browser delivers pointer events inside an iframe to the frame's document, not the parent's — by design. The stalker idea assumed a parent element could sit "under the pointer" inside a frame; it cannot, because the frame's document owns that region of the screen.
- Resolution: every frame pinboard embeds is same-origin (the PDF bridge, the HTML item and the doc frames all need `allow-same-origin`), so the laser attaches its own `pointermove` listener to each frame's **`contentDocument`** and converts the frame-local coordinates to screen coordinates with the frame's bounding rect (read per event, so a pan needs no invalidation). Nothing is injected into pdf.js or any item type and nothing is posted between documents. The same reach-into-the-window the PDF bridge already uses for `PDFViewerApplication` is the precedent. Measured: `doc: 3, html: 3` moves with exact coordinates; clicks and typing inside the frame still reach it. Two lifecycle facts the measurement also forced: a frame's first document is `about:blank` *and has a `<body>`* (the board appends the element, then `mount` sets `src`/`srcdoc`), so "has a body" cannot mean "loaded" — the laser waits for the frame's `load` whenever it is looking at `about:blank`; and items mount AFTER the store change that announced them, so a store listener alone never sees the moment a frame appears — the laser watches `#app` with a `MutationObserver` for iframes added or removed, and re-attaches on `tab`.
- Spec changed: yes — the mechanism for decision 16 (plan ledger row 15 "superseded by 16"; row 17 in `.plans/laser/plan.md` records the mechanism as agent-chosen). The behaviour the user chose in 16 (full tracking inside interacted frames, clicks unchanged) is what ships; `e2e/laser.spec.mjs` asserts it for an HTML item, a text item and the pdf.js viewer.

## D-27: The laser's cursor flag lives on `<html>`, not `#app`; and the cursor rule enters iframe items as a served stylesheet, not an inline `<style>`
- When: `laser` task (phases 4 and 5); both found by running the build and the real pdf.js viewer.
- What diverged: (a) the plan's decision 14 put the cursor flag on `#app` (`#app[data-laser]`), with one `!important` rule forcing every cursor to `none`. (b) The plan carried that rule into each frame as an injected inline `<style>`.
- Why it was wrong: (a) `scripts/styles.mjs` rejects a rule in `laser.css` rooted on `#app` — that root belongs to the shell slice — so the build fails; `html[...]` belongs to no slice and the rule still covers every element in the app. (b) The pdf.js viewer ships its own Content-Security-Policy (`style-src 'self'`), which blocks every inline `<style>`: the injected rule was silently discarded (`styleSheetRules: 0`, the viewer's cursor stayed `auto`) and the browser logged a CSP `console.error` on every PDF load.
- Resolution: (a) the flag is `document.documentElement.dataset.laser`; the rule is `html[data-laser="1"], html[data-laser="1"] * { cursor: none !important; }`; no change to the style check's matcher. (b) The rule is a real file, `src/laser/frame-cursor.css`, copied by `build.mjs` to `build/laser-cursor.css` and linked from each frame's document as `<link rel="stylesheet" href="/laser-cursor.css">` with `disabled` following the toggle. A same-origin stylesheet is exactly what `style-src 'self'` permits. Measured inside the viewer: `styleSheetRules: 1`, `viewerCursor: 'none'`, no CSP violation from the laser (the viewer's own pre-existing inline-style violation is unrelated and predates this work).
- Spec changed: yes — the host element of decision 14's flag (mechanism unchanged: one root flag, one `!important` rule) and the carrier of the frame rule. Both are recorded here; the Record entries describe the behaviour, not the carrier.
