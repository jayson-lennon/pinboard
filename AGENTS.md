# AGENTS.md — pinboard

Guidance for agents working in this repository. Read this before changing code.

## What pinboard is

A local web app for recording: a vertical tab rail where each tab is an infinite
whiteboard holding PDF pages, images, video ranges, and live HTML, with a drawing
layer on top. A Python-stdlib server (`server.py`) serves a vanilla-JS front end
bundled with esbuild. All state is a single `board.json` in the project folder.
The original contract is in `.plans/pinboard/plan.md`; the slice architecture was
introduced by `.plans/pinboard-slices/contract.md`.

## Architecture: vertical slices

The front end is a set of **slices** under `src/`, each owning its state, view, key
rows, styles, and tests. A slice contributes all of it through one `activate(host)`
called from the boot list, and **nothing outside a slice names anything inside it.**

```
src/
  app/      composition: the host (the contribution surface), the boot list, assembled
            bindings, persistence, the composition root. Names slices only via activate().
  core/     shared vocabulary, pure (no DOM): state, camera, grid, keymap, theme-header.
            Imports nothing from a slice. Has no activate.
  shell/    tab rail, status strip, hide-for-recording, toasts, toolbar SLOTS.
  board/    item layer, camera, selection, handles, shield, item verbs. Type-blind.
  draw/     Konva layer, the tool table, tool buttons, stroke rendering.
  import/   upload, de-dupe, drop/paste/picker. Type-blind.
  themes/   discovery, mode resolve, the mode toggle + picker.
  items/    the registry (index.js) + one directory per item type + shared doc machinery.
```

The rules an agent must obey, all enforced by `scripts/check_architecture.mjs`:

1. **No cross-slice import.** A file under `src/<slice>/` imports only `core/`, its own
   slice, or an npm package. A slice that needs something from another slice goes through
   `host`: `registerCell`/`cell` (a slice's published value), `registerSlot` (a toolbar
   control), `setMode`/`onMode`, `onTheme`/`publishTheme`, `toast`, `store()`, `emit()`.
   A slice never imports another slice's implementation.
2. **Every slice except `core` exports exactly one `activate(host)`** from `index.js`, and
   it is called only from `src/app/bootstrap.js`, which carries a comment at each call
   naming the constraint that forces its order (which producer a consumer reads).
3. **`core` imports nothing from a slice.** It is pure: no DOM, no Konva, no fetch.
4. A new top-level directory under `src/` is a new slice: add it to the check's list and
   the boot list in the same commit.

### Working on one slice

An agent working in one slice edits nothing outside it, plus at most one line each in
`src/app/bootstrap.js` (to add the slice) and README's keybind table. If a change seems
to need more than that, the knowledge belongs inside the slice: move it there.

### Adding an item type

A type is a directory `src/items/<type>/` whose `index.js` is **pure at import** (it must
import in Node with no `document`/`window`; `core/state.js` imports every type). It
exports `type`, `extensions`, `mime(file)`, `initialSize()`, `create()` (the geometry of
a new item), `defaults()` (the type's own persisted fields), `normalize(raw)`,
`serialize(item)`, `keys` (this type's own key rows), and `mount(item)` — the only
DOM-touching export. Then add one line to `src/items/index.js` (most-specific first:
`markdown` precedes `text` because both claim `.md`). Nothing else changes: `state.js`,
`board/`, and `import/` derive everything from the registry.

### Keybinds are data

Each slice declares its rows in its own `keys.js` as pure data (`{ keys, desc, when, run }`,
`when` being `'always'` or `'items'` — the latter runs only while something is selected).
`src/app/bindings.js` assembles every slice's rows into one `BINDINGS` array, which is what
`scripts/check_keybinds.mjs` reads. Key names are lowercase, modifiers alphabetical
(`ctrl+shift+z`). Never bind a key inline in a handler; add a row.

### Styles

One stylesheet per slice at `src/<slice>/<slice>.css`, plus `src/core/base.css`.
`scripts/build.mjs` concatenates them in boot order into `build/styles.css`, and fails on
a selector rooted in another slice's class or id.

## Roles

Two roles gate completion. Both must pass with **zero errors and zero warnings**
before any commit and before declaring work done.

### `lint`

```
npm run lint
```

Three checks, all of which must be clean:

1. **ESLint** (flat config in `eslint.config.js`) over `src/`, `scripts/`, `e2e/` (`test/`
   holds only Python and fixtures, so it is not linted). Rules: `no-unused-vars`, `no-undef`. Warnings are failures. New browser
   globals go in `eslint.config.js`'s `globals` — never disable the rule.
2. **`scripts/check_architecture.mjs`** — the slice rules above (no cross-slice import,
   `core` imports no slice, every slice has one `activate`, `activate` is called only
   from the boot list).
3. **`scripts/check_bdd.mjs`** — every test is one Given/When/Then behaviour that asserts
   (see Tests).

### `test`

```
npm test
```

Runs every tier and reports the union of failures (no `&&` short-circuit: a failing
unit tier does not hide a failing e2e tier). **Requires `build/`** — it fails fast with
a message naming `npm run build` when `build/index.html` is absent.

1. **Unit** — `node --test --test-randomize` over every `*.test.mjs` under `src/`. Tests
   live beside the module they test, inside its slice. The run prints
   `Randomized test order seed: <n>`; pin it with `npm run test:unit -- --test-random-seed=<n>`.
2. **E2E** — `@playwright/test` under `e2e/`, run with `--shuffle` (the seed is printed).
3. **Keybinds** — `node scripts/check_keybinds.mjs`: README's table must agree exactly
   with the assembled bindings. Add the row in the slice's `keys.js` first, then paste
   `node scripts/check_keybinds.mjs --print-table` output into README.
4. **Server** — `python3 -m unittest discover -s test -p "test_*.py"`: `server.py` tests
   (atomic `/save`, `/import` traversal safety, HTTP `Range`, 404s) and `test_cli.py`.

Sub-commands: `npm run test:unit`, `npm run test:e2e`, `npm run test:keybinds`,
`npm run test:server`, `npm run test:arch` (the two static checks).

## Tests

Every test, unit and e2e, is **one behaviour** in this shape — `check_bdd.mjs` rejects
anything else:

```js
test('a standalone sentence naming the behaviour', async () => {
  // Given <the starting state the test builds itself>
  // When <the one action>
  // Then <one or more asserts on a DOM fact or a model fact>
});
```

- Exactly one `Given`, one `When`, one `Then`. `// And` lines may follow `Then` to
  elaborate the same behaviour. Never two `When`s or two `Then`s — split the test.
- Every test asserts. A test that only drives the UI is not a test.
- **Tests are isolated and order-independent.** No `beforeAll`/`afterAll`/`before`/`after`
  with shared state, no module-scope `let` a test writes (only `const` at module scope).
  Both tiers run randomized by default; a test that only passes in one order is a bug in
  the test — fix the test, never pin the order.
- Use a `CASES` loop (one `test()` per case) for identical shapes; see
  `src/items/lang.test.mjs`.

### E2E harness

- `e2e/fixture.mjs` is the one place a test's environment is built. Specs import `test`
  and `expect` from it, never from `@playwright/test`. It provides the `pinboard` handle
  (`baseUrl`), a **fresh browser context per test**, and the setup verbs: `seedBoard(tabs,
  board)` (write `board.json` before the page loads), `openPage()`, `dropFiles()`,
  `selectItem()`, `setTool()`, `press()`, `waitForSave()`, `savedBoard()`,
  `dropInTheme(file, css)`. A spec never spells a port, a base URL, or an on-disk path.
- `e2e/harness.mjs` boots **one `server.py` per run** over a scratch project holding a
  copy of `build/` and `test/fixtures/` (served at `/fixtures/`). The server is stateless
  over a folder, so isolation comes from each test seeding its own `board.json` and getting
  its own context — nothing is copied per test.
- **Any page error or `console.error` fails the test that was running.** The fixture
  listens and fails at teardown; nothing is merely printed.
- `workers: 1`, `retries: 0`, no trace, no video, no screenshots. There is no image-model
  check and no human gate: a fact is asserted in the spec or it is not a fact.
- Run one spec: `npx playwright test --config e2e/playwright.config.mjs e2e/pdf.spec.mjs`.
  The harness uses the system Chromium at `CHROME_PATH` (default `/usr/bin/chromium`) when it
  exists, and falls back to Playwright's own browser otherwise.

## Build

```
npm install && npm run build && python3 server.py
```

`npm run build` writes `build/` (git-ignored) and copies `vendor/pdfjs/` (the official
mozilla/pdf.js GENERIC release) to `build/pdfjs/`. PDF items embed its `viewer.html` in an
iframe, so it must be served as real files, not bundled — `viewer.html`, `viewer.mjs`,
the worker and the cmaps / standard_fonts / wasm it resolves relative to itself.

## Invariants — check before every commit

1. `board.json` is the only home for board state. No board state in `localStorage`.
2. `server.py` imports only the Python standard library. No `requirements.txt`.
3. No runtime network fetches: everything is served from `build/` or `media/`.
4. **Space is not bound anywhere.** `Shift` is a constraint key only; `Ctrl` is for
   app-wide shortcuts; `Alt` is the interact modifier.
5. Strokes render above items; items above the board background.
6. Dropped files are copied into `media/`; items reference `media/...` paths.
7. Undo/redo is one stack covering strokes and item changes.
8. `/save` is atomic (temp file + `os.replace`).
9. Every keybind is in README's table and every README keybind exists in a slice's rows.
10. No slice imports another slice; `core` imports no slice (enforced: `check_architecture`).
11. Every item type's `index.js` is pure at import (enforced: a per-type test that imports it in Node).

Quick checks:

```
npm run test:arch                                # the slice rules + test shape
grep -rn "localStorage" src/                      # expect: nothing board-related
grep -rnE "'(Space| )'|code === 'Space'" src/     # expect: nothing that acts/prevents default
grep -nE "'(pdf|video|image|html|text|markdown)'" src/core/state.js   # expect: nothing
python3 -c "import ast,sys; ..."                   # see test_server / stdlib audit
```

## Conventions

- Vanilla JS ES modules. No framework, no state library, no CSS framework.
- Runtime npm dependencies are `konva`, `shiki` (+ `@shikijs/langs`, `@shikijs/themes`) for
  syntax highlighting in text/markdown items, and `markdown-it` for the markdown item. pdf.js
  is vendored under `vendor/pdfjs` (see Build). The only test dependency is `@playwright/test`
  (dev). No jsdom, no vitest.
- Text and markdown items render in a sandboxed srcdoc iframe (`src/items/docframe.js`) with
  `allow-same-origin` only — never add `allow-scripts`.
- A theme file's `tm=` header is the single source of truth for document colours. NEVER map a
  mode to a palette or hard-code a document colour: palettes come from
  `src/core/tm-registry.generated.js` (generated — edit `scripts/tm-registry.template.js`
  instead) and prose accents are derived from the palette (`proseFromTm`). The build uses
  `splitting:` so each palette is its own chunk under `build/chunks/`; anything that copies
  `build/` into a temp project must copy `chunks/` too.
- A view must never throw for a bad file — render a placeholder (`items/common.js`).
- History entries (`core/state.js` `History`) are plain `{ label, undo(), redo() }` over the
  model. Never store DOM or Konva nodes in history.
- `src/app/main.js` is the only file that reads DOM ids from `index.html`. It contains no
  tool names, type names, mode names, or key handlers.
- Cross-slice communication is `host` only. A slice emits a named kind (`change`, `tab`,
  `camera`) with no payload another slice reads; there is no `extra.label` anywhere.
- Divergences from a contract are logged in `DIVERGENCES.md` in the same commit.

## Files

```
server.py              stdlib HTTP server: static + /save + /import, /themes, Range support
src/index.html         the page; #app → #board → #draw-layer → chrome, in that DOM order
src/app/               main.js (composition root)  bootstrap.js (boot list)  host.js
                       bindings.js (assembled BINDINGS)  persist.js
src/core/              state.js  camera.js  grid.js  keymap.js  keys.js  ids.js  tm.js
                       theme-header.js  tm-registry.generated.js (GENERATED)  base.css
src/shell/             index.js  tabs.js  status.js  hide.js  toast.js  toolbar.js  keys.js
src/board/             index.js  board.js  geometry.js  items.js  keys.js  board.css
src/draw/              index.js  tools.js  strokes.js  toolbar.js  keys.js  draw.css
src/import/            index.js  upload.js  keys.js
src/themes/            index.js  themes.js  toggle.js  themes.css
src/items/             index.js (registry)  common.js  docframe.js  lang.js
  pdf/                 index.js  viewer.js (pdf.js viewer bridge)  size.js
  video/  image/  html/  text/  markdown/     index.js each
e2e/                   fixture.mjs  harness.mjs  playwright.config.mjs
                       shell  board  draw  video  pdf  text  grid .spec.mjs
test/                  test_server.py  test_cli.py (unittest)  fixtures/
scripts/               build.mjs  styles.mjs  tm-registry.template.js
                       check_keybinds.mjs  check_architecture.mjs  check_bdd.mjs
                       test-all.mjs  net.mjs
themes/                one CSS file per theme (header: name/mode/tm) + vendored sonokai json
```

Unit tests sit beside their module as `<module>.test.mjs` (e.g. `src/core/state.test.mjs`,
`src/items/pdf/pdf.test.mjs`); the tree above lists only the modules.
