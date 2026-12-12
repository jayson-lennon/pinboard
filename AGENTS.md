# Style Guide

This document defines the _coding conventions_, _patterns_, and _architecture_ for the `pinboard` codebase.

- IGNORE ALL CODE IN `vendor/` UNLESS IT'S SPECIFICALLY RELATED TO THE TASK.
- ALWAYS USE `just` RECIPES TO BUILD, TEST, LINT, AND COMMIT. Every command you are told to run is a recipe in the `justfile`; do not invoke a compiler or test runner directly.
- NEVER run the test suite directly. The e2e tier is slow; run it ONCE per check via `just test`, which captures every tier's full output to `.test-output.log` and prints a summary with the failing test names.
- NEVER pipe the test run through `grep`/`awk`/`head` filters, and never invoke it twice in one command (e.g. once for a tally, once for failure names). The summary and `just test-failures` already provide this — re-deriving it re-runs the whole suite.
- NEVER re-run the suite to "see if it was a flake". Read `.test-output.log`; a failure that only shows under load is a race in the test or the app, and it is a finding, not noise.

### Test Discipline

The e2e tier takes about half a minute on four workers and every test in it pays for a page load. The unit tier is about eight hundred tests in just over a second. Treat the e2e suite as expensive and the unit suite as free:

1. **Prove a fact in the cheapest tier that can observe it.** A pure function, a model mutation, a key binding's `run`, a serializer, a theme header, a grid angle, a tab rule: the unit tier, beside the module, under Node. An e2e test exists to observe what only a browser produces — pixels, hit-testing, CSS, an iframe, a `<video>`, a real drag — or what only the server produces — the file on disk, a `Range` response.
2. **An e2e test asserts a screen fact or an on-disk fact.** Reading the live model through the test hook is how a spec *arranges* state, not how it *asserts*. A model fact with no screen projection (a stroke's point array, which is canvas pixels) is the one exception. If a behaviour's only observable is the model, it belongs in the unit tier.
3. **No assertion depends on the clock.** Never `waitForTimeout` before an assertion — wait on the condition (`waitForFunction`, `toHaveText`, `expect.poll` on the saved file). Never assert a duration; if a thing must be cheap, assert what makes it cheap (a count of draw calls, a cache hit) rather than how long it took on this machine. A sleep is legitimate only when the elapsed time *is* the behaviour under test.
4. **Tests share nothing.** Every test seeds its own board before the page opens and gets its own browser context and its own project per worker, so the runner uses several workers and shuffles the order. A test that passes only alone, or only in one order, is a bug in the test — never pin the order or lower the worker count to fix it.
5. **The inner loop is one spec.** `just unit-one <filter>` for Node; `just e2e-one <spec> [grep]` for one Playwright spec. `just test` runs every tier and is for the commit gate — run it once, read the summary, get details from `just test-failures`.

## 1. Overview

This guide covers the slice architecture, the host as the only cross-slice edge, the item-type registry, keys as data, the theme system, testing, documentation, and the recipes that tie them together.

## 2. Architecture: The Slice System

`pinboard` is assembled out of **slices** under `src/`. A slice is one self-contained domain feature: it owns its state, its view, its key bindings, its stylesheet, and its tests, and it contributes all of it through a single `activate(host)` called from the boot list. Nothing outside a slice names anything inside it. The reason for the shape is concurrency: several agents work on separate branches at once, and a slice is the unit one agent can change without touching another's files.

### The host is the only edge

A slice imports only `core/`, itself, or an npm package. Anything it needs from another slice goes through `host`: `registerCell`/`cell` for a published value, `registerSlot` for a toolbar control, `setMode`/`onMode`, `onTheme`/`publishTheme`, `toast`, `store()`, `emit()`. Two screen-state flags are published the same way, each with a late-subscriber replay and never through the store: the spotlight (`setSpotlight`/`onSpotlight`) and which layer is showing (`setLayer`/`onLayer`). A slice emits a named kind (`change`, `tab`, `camera`) with no payload another slice reads. An import between slices is a merge collision waiting to happen; the host is what keeps the branches independent. This applies to test files too. A consumer that can run before a cell's owner activates — the board mounts a restored board during its own activate, and `import` registers its lookups after it — passes `cell(key, onReady)` and is called with the value when the owner arrives, the way `onTheme` replays to a late subscriber; a plain `cell(key)` read before then is `undefined`, so a lookup that must not be lost waits rather than resolving to "nothing there".

### `core` is pure

`core` imports nothing from a slice and touches no DOM, no Konva, no fetch. It holds the model, the camera, the grid maths, the keymap, the ids, and the theme header — the vocabulary every slice uses. Its purity is what lets the model import in Node, which is what makes the unit tier free. A slice that needs to think about the model thinks in `core`'s terms.

### Item types are pure at import

An item type is the one thing that is not a slice but lives like one: a directory under `src/items/` whose `index.js` is **pure at import** — it must import in Node with no `document`/`window`, because `core/state.js` imports every type. Everything DOM-touching lives in its `mount`. The registry in `src/items/index.js` lists one line per type, most-specific first (`markdown` precedes `text` because both claim `.md`); `state.js`, `board/`, and `import/` derive everything else from it.

### Two Layers

Every tab has two layers, the **canvas** and the **speaker notes layer**, and every item and every stroke is on exactly one of them. Nothing moves between them after it is created. A note is its own free-standing item on the notes layer — not a field carried by a content item — so every existing item type, and strokes, can be made there and everything that can be done to them on the canvas can be done to them on the notes layer.

- **On disk** an item or stroke on the notes layer carries `notes: true` (read and written by `isNotes`/`withNotes` in `core/state.js`, last key, written only when set). The canvas is the *absence* of the field, so a board with nothing on the notes layer is saved byte for byte as it was before the layer existed.
- **`n` toggles the layer** for the whole board. The flag is never saved, is off at every load, and survives a tab switch; each tab carries its own notes content. Toggling changes no item: nothing is emitted on the store, so it marks nothing dirty, schedules no save and pushes no history entry. New tab has no key — the rail's `+` and `PageDown` at the end of the rail make one.
- **Input goes to the showing layer only.** While the notes layer is on, nothing on the canvas is painted or reachable: a canvas item cannot be clicked, Alt-hovered, marqueeed or dragged, and the eraser removes no canvas stroke — and the reverse while it is off. The selection never holds an item the showing layer does not display.
- **Whatever is created while the layer is on is created on it.** One rule covers every creation route: the board's `add` and `addBlank` tag the record when the layer is showing, and the draw slice tags a live stroke — never a per-type case.
- **Painting:** the notes layer is at the top, above everything except the toolbars and the tab bar, with a translucent light-orange overlay that says it is on.

The structure, so a new slice routes things correctly: the board owns both item layers and writes one `data-layer` attribute on each (`hidden` for the one not showing); the stylesheet takes the hidden layer's wrappers out of painting and hit-testing. Every hit-test, selection gesture and connection goes through the board's `visibleItems()`/`onShowingLayer()` — never `store.tab.items` directly, or a hidden item becomes reachable. The notes overlay sits **inside `#board`** so a press on a notes item bubbles to the same drag, pan and marquee listeners the canvas uses, and it takes no pointer events itself so empty board still reaches them. A slice that paints or hit-tests per layer subscribes with `host.onLayer` and filters the model by `isNotes`.

### `activate()` at composition

The boot list lives in `src/app/bootstrap.js` and is written in dependency order, with a comment at each call naming the constraint that forces its place — a producer a consumer reads at activation. Every slice's `activate` is called from there and nowhere else; `scripts/check_architecture.mjs` fails on a call anywhere else. Read those comments before moving a line.

### Module System

There is no rule about _where_ a slice's files go, because the tree does not follow one. It uses several shapes, and all are correct:

- **A few flat siblings** — `import/` is three files. The common case.
- **A registry plus one directory per entry** — `items/` holds a registry at its root and a directory per type beneath it. Used wherever the parent is a list and the children are self-contained.
- **A stylesheet in a pure module** — `core/` holds `base.css` beside the model, because the base rules are vocabulary every slice builds on.

**Pick the shape that matches what the slice actually is**, and do not convert one shape to another as a matter of tidiness. Locate a concern by convention and `grep`, not by a path you remember — the tree shifts as the domain grows.

## 3. Core Patterns

### Keys Are Data

A key press is handled in the **capture phase on `document`**. The listener's first question, after the offline and help gates, is whether the key is addressed to a text field — the DOM's target decides (`isTextInput`), so the tab-rename field keeps its own keys. Then: if an item is interacted, the app returns and the event continues down to the item, which decides what its keys do; if none is, the app finds the key's binding, runs it, and stops the event, so nothing downstream also acts on a key the board has taken. There is no per-type scope: an interacted item owns the keyboard, and `Delete` in a label deletes a character because the label is interacted and the app never looked at the key.

Each slice declares the **board's** key bindings in its own `keys.js` as pure data: `{ keys, desc, when, run }`. `when` is the binding's scope and is one of two values:

- `'always'` — fires with nothing interacted, whether or not anything is selected (undo/redo, `?`, tabs, tools, theme, the speaker notes layer).
- `'selected'` — fires while the selection is non-empty, with nothing interacted. The board's item-manipulation keys (delete, duplicate, nudge, reorder, spotlight) live here: selection is the meta-level state for positioning and deletion.

The key table is about the board only, and never names an item type. **An item's content keys are the item's own**: handled by its view on its own element (`keydown` on the wrapper, live only while the item is interacted), unit-tested as a pure function over a `{ key, shiftKey, … }` object, and documented where the item is — on its toolbar, as a tooltip. Video and audio handle `Home`/`End`/`Shift+Home` this way; the label handles `Escape`. An `Escape` the interacted item does not handle leaves INTERACT and clears the selection; with nothing interacted it does nothing.

One binding per key: the host refuses a second. `src/app/bindings.js` assembles every slice's bindings into one `BINDINGS` array, which the binding-integrity tests (`src/app/bindings.test.mjs`) validate. The same assembled bindings build the shortcuts popup (`src/shell/help.js`) — `always` bindings under their slice's heading, `selected` bindings under "Selected items" — which is the one place a board keybind is documented: nothing is checked against README. Key names are lowercase, modifiers alphabetical (`ctrl+shift+z`). Never bind a key inline in a handler; add a binding. A binding's `run` is a pure function over the model, which is why it is unit-testable without a browser.

### Interact Is One Enum

The item selection is a `Set` and **Shift-click is its gesture** (`src/board/selection.js`, a pure toggle): an item joins the set or leaves it, and a Shift press never drags or pans. A plain press on a member keeps the group and, once it passes the 3px move threshold, drags every member by the same delta as one undo entry; a plain press on a member that never moves narrows the selection to that item; a plain press outside the group replaces it. Every selected item paints the accent outline, and only a selection of exactly one has `.item-handles` — resizing and rotating are one-item operations. `[` and `]` move every member one z-level, preserving their relative order.

An item's interact state is one value per item, `NONE`, `INTERACT` (Alt held over it) or `INTERACT_STICKY` (double-clicked), held in `core/interact.js` beside the pure transition table that maps a gesture to the next value. The two interacted variants differ in one thing only: Alt released drops `INTERACT` and leaves `INTERACT_STICKY` alone. **`isInteracted()` is the single predicate every surface reads** — the amber outline and shield, the top pin-and-name bar, a type's custom bar, focus, the key gate, the `interacted` cell. Nothing re-derives "is this item interacted" from the gesture that entered it, and **selection is never consulted for interact chrome**: selection is the meta-level state for positioning and deletion. At most one item is `INTERACT_STICKY` at a time, while a sticky item and an Alt-hovered one can both be interacted. Every change goes through the board's one setter, which re-evaluates every consumer at once, so a bar that shows on one path and not another is structurally impossible. A plain click never enters or leaves interact: double-click enters, Alt-up/Escape/click-away leave.

**Under Alt, two rules run at once, with one gate in front of both:** the item under the cursor is interacted, and every selected item is interacted. They are not exclusive — a selected item and the item under the cursor are both interacted. The gate is the one thing they share: with two or more items selected, Alt is inert — no item enters interact and the board-wide `.modifier-held` chrome does not appear — because multiselect is its own isolated mechanism and interact is for exactly one item. `resolveHoverInteract` is the one place a non-sticky `INTERACT` is granted or dropped; it runs on every Alt key event, every pointer move, and every selection change (the selection has one writer, `setSelection`, which re-runs it while Alt is held). Never add a condition to either rule beyond that group gate.

**An item's hit area is the live union of its rotated box and its mounted custom toolbar's box**, rebuilt by `renderSelection` after the bars are placed, in screen space. The bars live in the chrome layer outside the item, so without the union the cursor leaving an item for its own toolbar would drop `INTERACT`; a fixed padding would miss a rotated item's bar. `itemUnderPointer()` is the content-box test (`itemAt`, board space, paint order) and then the union. The board's own `pointerleave` keeps the pointer position when `relatedTarget` is a mounted toolbar — leaving into chrome is not leaving.

**On an interacted item the content gets the press and the wheel.** `onItemPointerDown` returns to the content on `isInteract(item)` alone — no modifier check (an Alt-held press on an interacted item IS a content press: selecting text in a web page under Alt) and no variant check; `onWheel` returns before `preventDefault` when the pointer is over an interacted item. So a press under Alt never drags or selects an item, and the resize handles need Alt released. A content press on a frame item (PDF, html) moves focus into the frame, and the modifier listeners follow it (`clearModifier`, on the parent window's `blur`, re-homes them to the frame's document) — otherwise Alt released inside the frame never reaches the parent and the hold sticks.

### A View Never Throws for a Bad File

A view must render a placeholder for a file it cannot read — never throw. `items/common.js` holds the placeholder helper; a text item that is not UTF-8 says so on screen. A type's `normalize(raw)` is likewise total: junk in loads the default, never a crash.

### A Theme Is a Folder

A theme is a folder in `themes/` holding `theme.css` (a header naming its name and light-or-dark mode, plus the app's colour variables) and `palette.json` (the TextMate palette its documents are coloured with). The palette is the single source of truth for document colours. NEVER map a mode to a palette or hard-code a document colour: a theme's documents take their colours from its own `palette.json`, fetched at runtime, and prose accents are derived from the palette. A theme without a palette (a loose `.css` file, the pre-folder shape) falls back to the mode's default palette.

### `board.json` Is the Only Home for Board State

No board state in `localStorage`. Every item, stroke, camera, mark, mode, and theme lives in `board.json` in the project folder, written through `/save`, which is atomic (temp file + `os.replace`). **Only the leader's saves are written** (see Leader and Followers): the server refuses any other page's. The one thing that is deliberately not board state is which **layer** is showing (see Two Layers): it is a screen flag, never saved, so a recording never opens on the speaker notes. The save is debounced; a test that reads the file waits on the file, never on a clock. Undo/redo is one stack of plain `{ label, undo(), redo() }` entries over the model — never DOM or Konva nodes in history. A follower's stack is always empty, and taking leadership clears it: its entries close over the model as it was, and a follower's model is replaced by every board it receives.

### Leader and Followers

A board may be open on several devices at once: one presents, the others show the speaker notes. Every page is exactly one of **leader** or **follower**, and the **server** is the only authority on which — a page never decides its own role. The first page to connect is the leader, so one device behaves exactly as it did before any of this existed; every later page is a follower. A follower takes leadership through a toolbar control; the old leader is told it is a follower in the same moment, with no reload on either side. A leader's click on the control does nothing, and a follower whose leader goes away stays a follower.

**Only the leader edits and only the leader saves.** A follower's model is never edited locally: it only receives. Every change the leader makes that produces a save is forwarded to each follower over its socket and merged into the live model in place (the held objects survive, so the views re-render rather than rebuild), then announced through the store's own `tab` and `change` events. The leader's active tab and camera arrive the same way, as values in the model, so a follower follows them through the paths it already has.

The protocol is one websocket per page at `/sync`, described in full at the top of `crates/pinboard-board/src/sync.rs`. The board travels only **out** of the server: the leader saves through `/save` as it always did, the server writes the file, and only then hands the same bytes to every page. So a follower's board and the file on disk are one value that cannot disagree. A page that joins is handed the `board.json` on disk as it joins, never a copy held in memory.

A page boots believing it is the leader and learns otherwise from its socket's first frame. **Nothing saves until the server has named the page's role**, because a save that names no page is written as though nobody were connected. Persistence holds that save rather than dropping it; the role is published *before* the hold lifts, so a page named follower releases nothing. A follower's remaining input is the role control and the speaker notes toggle and nothing else: a capture-phase gate stops every pointer and wheel event before any slice sees one, and the key dispatcher lets a follower that one binding. A slice that behaves differently as a follower reads `host.onLeader`; none of them imports the sync slice.

### A Page Belongs to One Project Folder

The server holds the canonical path of the folder it serves for the whole process, hands out a token for it on every `/ping`, and refuses a `POST /save` that names any other folder. A page records the token at boot and reloads when a probe reports a different one, so a tab left open on one project cannot write its board into another that took the port. The token lives in the URL because the hide-time `sendBeacon` cannot carry a header. `src/app/folder.js` holds the guard; `src/app/persist.js` tags each save; `crates/pinboard-host/src/project.rs` owns the token and `crates/pinboard-board/src/lib.rs` the refusal.

### The Test Hook

The composition root exposes one object for tests — the live store, every slice's handles, and the host. It is how a spec *arranges* state and, for the one sanctioned exception, reads a stroke's points. It is not how a spec asserts; see Test Discipline.

## 4. Tests

Important:

- Tests verify _observable behaviour_ only. Testing an internal detail through the browser is an anti-pattern; the unit tier is where a model fact is proved.
- Every test is **one Given/When/Then behaviour that asserts**. Exactly one `Given`, one `When`, one `Then`; `// And` lines may follow `Then` to elaborate the same behaviour. Never two `When`s or two `Then`s — split the test. `scripts/check_bdd.mjs` rejects anything else.
- Tests are isolated and order-independent. No `beforeAll`/`afterAll`/`before`/`after` with shared state, no module-scope `let` a test writes (only `const`). Both tiers run randomized; a test that only passes in one order is a bug in the test.
- Use a `CASES` loop (one `test()` per case) for identical shapes; a `CASES` loop expands, so count its entries when you estimate a suite.

### The Tiers

- **Unit** — `node --test --test-randomize` over every `*.test.mjs` under `src/` and `scripts/`, beside the module it tests, inside its slice (a script's tests sit beside the script). The run prints its seed; pin it with `node --test --test-randomize --test-random-seed=<n>`. No DOM, no build, about a second.
- **E2E** — `@playwright/test` under `e2e/`, several workers, shuffled, no retries, no trace, no screenshots — nothing reads them, so they are cost without a gate. Every test gets its own browser context over a **project per worker**: a scratch folder holding only the fixtures, its own `board.json`, its own `pins/`, and `singlefile.json`, served by its own `pinboard` binary on a free port — the app is embedded, so nothing is copied per worker. The isolation is structural, not a rule anyone has to remember. The whole tier runs inside a loopback-only network namespace (`scripts/e2e-hermetic.sh`, wrapped by every recipe that starts Playwright): no test can reach the live network, by construction rather than by discipline.

**Firefox is opt-in, and its known gaps are skipped by name.** `just e2e-firefox` (or `FF=1` on `just e2e-one`) runs the interact specs in the one other engine with its own Alt semantics; every default run — `just e2e`, `just test` — is Chromium. A behaviour that is broken on Firefox and is not being fixed is skipped **in the Firefox project only** with `await firefoxBroken(testInfo, '<what is broken there>')` from `e2e/fixture.mjs`: the test still guards Chromium, the Firefox tier stays green, and the skip prints its reason so no agent reads an engine gap as a regression to fix. `check_bdd` rejects a `firefoxBroken` call with no reason — a skip that does not say what is broken is a cover-up, not a skip. Never delete a test to make a tier green, and never skip one in Chromium to do it.
- **Rust** — `cargo test --workspace`: the Rust server's own tests, every one an `#[rstest]` under the global `RSTEST_TIMEOUT` (`.cargo/config.toml`), so no runner hangs.

### The E2E Harness

Specs import `test` and `expect` from `e2e/fixture.mjs`, never from `@playwright/test`. The fixture provides the `pinboard` handle and the setup verbs, and a spec never spells a port, a base URL, or an on-disk path. **Any page error or `console.error` fails the test that was running** — the fixture collects them and asserts at teardown; nothing is merely printed. The tier serves the binary, so `just test` and `just e2e` build first.

**A second page is a fixture, not a `newPage()`.** A spec that needs two pages on one server (the notes device beside the presentation device) asks for `otherPage`: it opens a second page in the test's own browser context, over the same server and project, and its errors feed the same gate as the first page's. A page a spec opens by hand owns no gate, so an error on it fails nothing — a third page is a new fixture, not a `context().newPage()` in the spec.

**The tier never leaves loopback, and two things want to.** Every recipe that starts Playwright (`just e2e`, `just e2e-one`, `just test`) does so through `scripts/e2e-hermetic.sh`, which runs it in a user + network namespace holding only `lo`; on a host that refuses an unprivileged namespace the wrapper says so on stderr and runs plainly, so a log that lacks that line is a log from an isolated run. The namespace is the wall, and the harness keeps what hits it few:

- **A URL a spec pastes is a URL the server dials.** A pasted link is captured at once: the server probes it, and on a 2xx runs the SingleFile CLI over it. `example.com` in a spec is a live request to Cloudflare. A spec that wants a link to stay a link pastes an address on a closed local port (`http://127.0.0.1:1/…` — the `DEAD` constant in `paste.spec.mjs`), which the probe refuses at once, offline; the link-card tests' assertions do not depend on the host being real. The same holds for the `<img src>` of a pasted HTML: the file wins the item, but the paste still asks the server to fetch the address.
- **The capture browser is a stock Chromium, and a stock Chromium talks to its vendor on startup** — component updates, field-trial fetches, and a DNS-over-HTTPS probe — whatever page it was opened on. `makeProject()` writes a `singlefile.json` into each scratch project with the browser args that point it at a dead proxy and a resolver that knows only loopback. Those flags are not the wall: the DoH probe bypasses every one of them, and the policy that would stop it is read only from a root-owned `/etc` path. The flags are what keep the probe's attempts down to a couple per capture instead of hundreds; the namespace is what makes every attempt fail at the kernel.

**A scratch project never sits loose in the temp dir.** Each worker's project lives under one root per worktree — `<tmpdir>/pinboard-e2e/<worktree-slug>/run-*`, the slug being the checkout's directory name — and the worker removes it on a normal exit. A worker that is killed (Ctrl-C, a crash) runs no teardown and leaves its project, its server and its Playwright browser profile behind, so every recipe that starts Playwright runs `just e2e-clean` first: it removes that worktree's `run-*` dirs, kills any `pinboard` server whose command line carries `-d <that root>/run-` (the harness launches the server with that flag for exactly this reason), and removes `playwright_chromiumdev_profile-*` dirs that no live process holds. The project sweep is scoped to the slug, so two checkouts never touch each other's live projects, and it never matches a user's `just serve`, which has no `-d`; a concurrent run's profiles survive the profile sweep because its browsers hold them. `scripts/e2e-scratch.mjs` is the one place the root is derived.

## 5. Documentation

- Module docs explain a module's **purpose and high-level behaviour**, not its implementation. Type docs describe what a thing is for and how it is meant to be used.
- Comments describe why the code is the way it is — the constraint, the invariant, the trap — never what the next line does.
- This guide describes `pinboard` as it is **now**. When a feature changes, change the line that describes it in the same commit; when a feature is removed, delete its line. A guide that inventories the tree is stale within weeks, which is why this one names a file only where the file *is* the convention.

## 6. Modification Guide

When implementing features, locate each concern by convention rather than hardcoded paths — the tree shifts as the domain grows. Use `grep` to find the current location if unsure.

**Adding a new slice:**

1. **Create the directory** under `src/` with an `index.js` that exports exactly one `activate(host)`.
2. **Add it to the checker's list** in `scripts/check_architecture.mjs` — a new top-level directory under `src/` is a new slice.
3. **Add the call to the boot list** in `src/app/bootstrap.js`, in the place its constraints put it, with a comment naming what it provides and what consumes it.
4. **Declare its key bindings** in its own `keys.js`, its stylesheet beside it, and its tests beside its modules.

**Adding an item type:**

1. **Create the directory** `src/items/<type>/` with an `index.js` that is pure at import (it must import in Node with no `document`/`window`). `mount` is the only DOM-touching export.
2. **Add one line to the registry** in `src/items/index.js`, most-specific first. `state.js`, `board/`, and `import/` derive the type list from the registry. Four tests pin the list and must move with it: the two in `src/items/index.test.mjs`, `TYPE_LABEL` in `src/items/common.test.mjs`, `ITEM_TYPES` in `src/core/state.test.mjs`, and the audio/video-shaped entries in `test/fixtures/board-all-types.json` (which `preservation.test.mjs` round-trips — add an item, keep the file's own formatting).
3. **Check the paste importer.** Paste is the one input that is not a file, and it is type-blind by design: `src/import/index.js` asks the registry, never a type, and the registry asks each type's optional hooks. A type made from a **file** is already covered — `forFile` matches it by extension or MIME, and a dropped, picked, or path-pasted file all go through it. A type that should also come from **clipboard text or HTML** must answer one of the two clipboard hooks itself, or pasting it does nothing:
   - `fromText(text)` — claim clipboard text (a link claims one bare `http(s)` URL); return the recognised value, or `null`.
   - `fromHtml(html)` — claim clipboard HTML (an image claims the first `<img src>` with an `http(s)` address); return the value, or `null`.

   The resolution order is fixed — image file, then HTML, then text — and one paste makes at most one item, so a new hook must not claim a form an earlier type already wants. Cover the hook with a unit test beside the type, and the whole paste with a spec in `e2e/paste.spec.mjs`.

**Adding a keybind to an existing slice:**

1. **Add a binding** to the slice's `keys.js`: `{ keys, desc, when, run }`, keys lowercase, modifiers alphabetical. Pick the scope by what the `run` acts on: the selected set → `'selected'`; anything else on the board → `'always'`. A key that acts on one item's content is **not** a binding: the item's view handles it on its own element (see Keys Are Data). A key already bound is taken — pick another; the host refuses a duplicate key.
2. **Check the shortcuts popup** (`src/shell/help.js`, opened with `?`). It is built from the assembled bindings, so the new key appears in it with no edit — a `selected` binding under "Selected items", an `always` binding under its slice's section. What it needs from you is that the binding reads well there: the `desc` is printed verbatim as the explanation a user sees, so write it as a phrase for them, not a table cell. If the binding is `always` for a **new slice**, add the slice to `SECTION_ORDER` and `SECTION_TITLE` in that file, or it is appended last under a title made from its slice name. A **mouse gesture** is not a key binding and is not picked up: add it to `MOUSE_GESTURES` there.

**Adding a style rule:**

1. **Put it in the slice's stylesheet** at `src/<slice>/<slice>.css`. `scripts/build.mjs` concatenates the stylesheets in boot order into `build/styles.css` and fails on a selector rooted in another slice's class or id.

**In every case:** write tests with Given/When/Then structure, in the tier that can observe the fact; add module and type docs describing behaviour and purpose, not implementation.

## 7. Tooling

Read the `justfile` to see what else is available. Prioritize running recipes from the `justfile` instead of manual invocation.

### Project Commands

Skills refer to commands by **role**; the table below resolves each role to this project's actual command.

| Role             | Command                        | Description                                                                                                                 |
| ---------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `vcs`            | `git`                          | This project uses git for version control.                                                                                  |
| `check`          | `just check`                   | The static guards: slice architecture, test shape, keybind table. Fast; use it instead of a speculative test run.           |
| `lint`           | `just lint`                    | ESLint over `src/`, `scripts/`, `e2e/`, then the static guards (`check_architecture`, `check_bdd`, `check_blocking_fs`). Zero errors, zero warnings.                                 |
| `test`           | `just test`                    | Run every tier once, capture to `.test-output.log`, print a summary with failing names. **All tests must pass before committing.** |
| `test-failures`  | `just test-failures`           | Show failing test names from the last run. Reads the captured log; re-runs nothing.                                          |
| `unit`           | `just unit`                    | The unit tier alone, randomized. About a second.                                                                            |
| `unit-one`       | `just unit-one <filter>`       | Only unit tests whose file path or name matches. The cheap fix loop.                                                         |
| `e2e`            | `just e2e`                     | Build, then the e2e tier in a loopback-only network namespace: several workers, shuffled.                                 |
| `e2e-one`        | `just e2e-one <spec> [grep]`   | Build, then one spec (optionally narrowed by title), in the same namespace.                                               |
| `e2e-clean`      | `just e2e-clean`               | Remove this worktree's leftover e2e scratch projects and kill their stray servers. Runs before every e2e recipe.       |
| `serve`          | `just serve [dir] [port] [v] [address]` | Build, then run the server over `dir` (default `.`) at `http://localhost:<port>` (default 8765) with debug logging: one line per real request and the span tree of what it did beneath, polls at trace. `v=2` for trace, `v=0` for the binary's default (info). `address` is passed to `--bind`, so the board is reachable from other machines; it is the fourth argument, so `v` is named with it. The way to run pinboard. |
| `rust-test`      | `just rust-test`               | The Rust server's tests: `cargo test --workspace`, every test under the global timeout.                                      |
| `rust-test-one`  | `just rust-test-one <filter>`  | Only Rust tests matching the filter. The Rust inner loop.                                                                    |
| `rust-lint`      | `just rust-lint`               | `cargo fmt --check`, `cargo clippy -D warnings`, and the every-test-is-`#[rstest]` guard.                                    |
| `build`          | `just build`                   | Build the server binary (`cargo build -p pinboard`, debug); the JS bundle is built inside cargo and embedded.                       |
| `commit`         | `just commit '<message>'`      | Stage everything (dotfiles included) and commit.                                                                            |

## 8. Misc

- **No handler blocks on the filesystem.** The server runs a multi-threaded tokio runtime, and a handler's file work still goes through `tokio::fs` or one `spawn_blocking` hop — never `std::fs` on the request thread. `scripts/check_blocking_fs.mjs` (wired into `just lint`) fails on a blocking call outside a `spawn_blocking` closure, a `*_blocking` body, a `#[cfg(test)]` block, or its short allow-list; a module that is entirely pool work declares `pool-body:` in its head comment.
- `#![forbid(unsafe_code)]` in every crate; every lint suppression carries `reason = "…"`; every public item is documented; the workspace lints deny at the workspace level and every crate opts in with `[lints] workspace = true`.
- Vanilla JS ES modules. No framework, no state library, no CSS framework. The runtime dependency list is `package.json`, not this file. `wavesurfer.js` is imported dynamically from the audio type's `mount` and never statically, so the type stays pure in Node (`core/state.js` imports every type).
- DO NOT USE CODE COMMENTS TO WRITE ABOUT "SPEC DIVERGENCES" OR "DIVERGENCES". Code comments in the codebase are not the place to discuss planning information. PLANS ARE NOT PERSISTED.
