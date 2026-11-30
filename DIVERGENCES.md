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
