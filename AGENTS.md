# Style Guide

This document defines the _coding conventions_, _patterns_, and _architecture_ for the `pinboard` codebase.

**This file is static.** It holds how to work here — conventions that stay true for the life of the project. It does not hold how the application behaves: every fact about behaviour, down to what a key does or which layer paints on top, lives as an entry in `.agents/RECORD.md`. When a change alters behaviour, propose the Record entry under "Record Updates" — never add a line here. A new convention that will still be true in a year is the one thing that earns a line.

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

A slice imports only `core/`, itself, or an npm package. Anything it needs from another slice goes through `host`: `registerCell`/`cell` for a published value, `registerSlot` for a toolbar control, `setMode`/`onMode`, `onTheme`/`publishTheme`, `toast`, `store()`, `emit()`. A slice emits a named kind (`change`, `tab`, `camera`) with no payload another slice reads. An import between slices is a merge collision waiting to happen; the host is what keeps the branches independent. This applies to test files too.

A consumer that can run before a cell's owner activates passes `cell(key, onReady)` and is called with the value when the owner arrives, the way `onTheme` replays to a late subscriber; a plain `cell(key)` read before then is `undefined`, so a lookup that must not be lost waits rather than resolving to "nothing there".

### `core` is pure

`core` imports nothing from a slice and touches no DOM, no Konva, no fetch. It holds the model, the camera, the grid maths, the keymap, the ids, and the theme header — the vocabulary every slice uses. Its purity is what lets the model import in Node, which is what makes the unit tier free. A slice that needs to think about the model thinks in `core`'s terms.

### Item types are pure at import

An item type is the one thing that is not a slice but lives like one: a directory under `src/items/` whose `index.js` is **pure at import** — it must import in Node with no `document`/`window`, because `core/state.js` imports every type. Everything DOM-touching lives in its `mount`. The registry in `src/items/index.js` lists one line per type, most-specific first (`markdown` precedes `text` because both claim `.md`); `state.js`, `board/`, and `import/` derive everything else from it.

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

- `'always'` — fires with nothing interacted, whether or not anything is selected.
- `'selected'` — fires while the selection is non-empty, with nothing interacted.

The key table is about the board only, and never names an item type. **An item's content keys are the item's own**: handled by its view on its own element (`keydown` on the wrapper, live only while the item is interacted), unit-tested as a pure function over a `{ key, shiftKey, … }` object, and documented where the item is — on its toolbar, as a tooltip.

One binding per key: the host refuses a second. The assembled bindings (`src/app/bindings.js`) build the shortcuts popup (`src/shell/help.js`), which is the one place a board keybind is documented: nothing is checked against README. Key names are lowercase, modifiers alphabetical (`ctrl+shift+z`). Never bind a key inline in a handler; add a binding. A binding's `run` is a pure function over the model, which is why it is unit-testable without a browser.

### A View Never Throws for a Bad File

A view must render a placeholder for a file it cannot read — never throw. `items/common.js` holds the placeholder helper. A type's `normalize(raw)` is likewise total: junk in loads the default, never a crash.

### A Theme Is a Folder

A theme is a folder in `themes/` holding `theme.css` (a header naming its name and light-or-dark mode, plus the app's colour variables) and `palette.json` (the TextMate palette its documents are coloured with). The palette is the single source of truth for document colours. NEVER map a mode to a palette or hard-code a document colour: a theme's documents take their colours from its own `palette.json`, fetched at runtime, and prose accents are derived from the palette.

### `board.json` Is the Only Home for Board State

No board state in `localStorage`. Every item, stroke, camera, mark, mode, and theme lives in `board.json` in the project folder, written through `/save`. **Only the leader's saves are written**: the server refuses any other page's. Undo/redo is one stack of plain `{ label, undo(), redo() }` entries over the model — never DOM or Konva nodes in history.

### The Test Hook

The composition root exposes one object for tests — the live store, every slice's handles, and the host. It is how a spec *arranges* state and, for the one sanctioned exception, reads a stroke's points. It is not how a spec asserts; see Test Discipline.

## 4. Tests

Important:

- Tests verify _observable behaviour_ only. Testing an internal detail through the browser is an anti-pattern; the unit tier is where a model fact is proved.
- Every test is **one Given/When/Then behaviour that asserts**. Exactly one `Given`, one `When`, one `Then`; `// And` lines may follow `Then` to elaborate the same behaviour. Never two `When`s or two `Then`s — split the test. `scripts/check_bdd.mjs` rejects anything else.
- Tests are isolated and order-independent. No `beforeAll`/`afterAll`/`before`/`after` with shared state, no module-scope `let` a test writes (only `const`). Both tiers run randomized; a test that only passes in one order is a bug in the test.
- Use a `CASES` loop (one `test()` per case) for identical shapes; a `CASES` loop expands, so count its entries when you estimate a suite.
- **Any page error or `console.error` fails the test that was running.** Specs import `test` and `expect` from `e2e/fixture.mjs`, never from `@playwright/test`. A second page is the `otherPage` fixture, never a `newPage()` a spec opens by hand.

### The Tiers

- **Unit** — `node --test --test-randomize` over every `*.test.mjs` under `src/` and `scripts/`, beside the module it tests, inside its slice. No DOM, no build, about a second.
- **E2E** — `@playwright/test` under `e2e/`, several workers, shuffled, no retries, no trace, no screenshots — nothing reads them, so they are cost without a gate. Every recipe that starts Playwright runs it through `scripts/e2e-hermetic.sh` in a loopback-only network namespace, so no test can reach the live network by construction rather than by discipline. **Firefox is opt-in** (`just e2e-firefox`, or `FF=1` on `just e2e-one`); a behaviour that is broken there and is not being fixed is skipped in the Firefox project only, with `firefoxBroken(testInfo, '<what is broken there>')` from `e2e/fixture.mjs`. Never delete a test to make a tier green, and never skip one in Chromium to do it.
- **Rust** — `cargo test --workspace`: every test an `#[rstest]` under the global `RSTEST_TIMEOUT`, so no runner hangs.

## 5. Documentation

- Module docs explain a module's **purpose and high-level behaviour**, not its implementation. Type docs describe what a thing is for and how it is meant to be used.
- Comments describe why the code is the way it is — the constraint, the invariant, the trap — never what the next line does.
- **Do not describe how the application behaves in `AGENTS.md` or in code comments.** Behaviour belongs in `.agents/RECORD.md`, one entry per fact, proposed for approval under "Record Updates". Keep this file to conventions and the commands.
- DO NOT USE CODE COMMENTS TO WRITE ABOUT "SPEC DIVERGENCES" OR "DIVERGENCES". Code comments in the codebase are not the place to discuss planning information. PLANS ARE NOT PERSISTED.

## 6. Modification Guide

When implementing features, locate each concern by convention rather than hardcoded paths — the tree shifts as the domain grows. Use `grep` to find the current location if unsure.

**Adding a new slice:**

1. **Create the directory** under `src/` with an `index.js` that exports exactly one `activate(host)`.
2. **Add it to the checker's list** in `scripts/check_architecture.mjs` — a new top-level directory under `src/` is a new slice.
3. **Add the call to the boot list** in `src/app/bootstrap.js`, in the place its constraints put it, with a comment naming what it provides and what consumes it.
4. **Declare its key bindings** in its own `keys.js`, its stylesheet beside it, and its tests beside its modules.

**Adding an item type:**

1. **Create the directory** `src/items/<type>/` with an `index.js` that is pure at import. `mount` is the only DOM-touching export.
2. **Add one line to the registry** in `src/items/index.js`, most-specific first. `state.js`, `board/`, and `import/` derive the type list from the registry, and the tests that pin the list fail by name — move each with the list.
3. **Check the paste importer.** Paste is type-blind by design: `src/import/index.js` asks the registry, never a type, and the registry asks each type's optional hooks. A type made from a **file** is already covered by `forFile`. A type that should also come from **clipboard text or HTML** must answer one of the two clipboard hooks itself, or pasting it does nothing: `fromText(text)` claims clipboard text, `fromHtml(html)` claims clipboard HTML — each returns the recognised value, or `null`. One paste makes at most one item, so a new hook must not claim a form an earlier type already wants.

**Adding a keybind to an existing slice:**

1. **Add a binding** to the slice's `keys.js`: `{ keys, desc, when, run }`. Pick the scope by what the `run` acts on: the selected set → `'selected'`; anything else on the board → `'always'`. A key that acts on one item's content is **not** a binding: the item's view handles it on its own element. A key already bound is taken. Write the `desc` as a phrase for the user — it is printed verbatim in the shortcuts popup.
2. **A mouse gesture** is not a key binding and is not picked up by the popup: add it to `MOUSE_GESTURES` in `src/shell/help.js`.

**Adding a style rule:**

1. **Put it in the slice's stylesheet** at `src/<slice>/<slice>.css`. `scripts/build.mjs` concatenates the stylesheets in boot order into `build/styles.css` and fails on a selector rooted in another slice's class or id.

**In every case:** write tests with Given/When/Then structure, in the tier that can observe the fact.

## 7. Tooling

Read the `justfile` to see what else is available — `just --list` prints every recipe with its description and arguments. Prioritize running recipes from the `justfile` instead of manual invocation.

### Project Commands

Skills refer to commands by **role**; the table below resolves each role to this project's recipe. Only the role and the command are stable; what a recipe prints or takes is the `justfile`'s to say.

| Role             | Command                        |
| ---------------- | ------------------------------ |
| `vcs`            | `git`                          |
| `check`          | `just check`                   |
| `lint`           | `just lint`                    |
| `test`           | `just test`                    |
| `test-failures`  | `just test-failures`           |
| `unit`           | `just unit`                    |
| `unit-one`       | `just unit-one <filter>`       |
| `e2e`            | `just e2e`                     |
| `e2e-one`        | `just e2e-one <spec> [grep]`   |
| `e2e-clean`      | `just e2e-clean`               |
| `serve`          | `just serve [dir] [port] [v] [address]` |
| `rust-test`      | `just rust-test`               |
| `rust-test-one`  | `just rust-test-one <filter>`  |
| `rust-lint`      | `just rust-lint`               |
| `build`          | `just build`                   |
| `commit`         | `just commit '<message>'`      |

## 8. Misc

- **No handler blocks on the filesystem.** The server runs a multi-threaded tokio runtime, and a handler's file work goes through `tokio::fs` or one `spawn_blocking` hop — never `std::fs` on the request thread. `scripts/check_blocking_fs.mjs` fails on a blocking call outside a `spawn_blocking` closure, a `*_blocking` body, a `#[cfg(test)]` block, or its short allow-list.
- `#![forbid(unsafe_code)]` in every crate; every lint suppression carries `reason = "…"`; every public item is documented; the workspace lints deny at the workspace level and every crate opts in with `[lints] workspace = true`.
- Vanilla JS ES modules. No framework, no state library, no CSS framework. The runtime dependency list is `package.json`, not this file. A dependency needed only inside a type's `mount` is imported dynamically there, never statically, so the type stays pure in Node.
- The server runs a multi-threaded tokio runtime.
