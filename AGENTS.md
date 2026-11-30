# AGENTS.md — pinboard

Guidance for agents working in this repository. Read this before changing code.

## What pinboard is

A local web app for recording: a vertical tab rail where each tab is an infinite
whiteboard holding PDF pages, images, video ranges, and live HTML, with a drawing
layer on top. A Python-stdlib server (`server.py`) serves a vanilla-JS front end
bundled with esbuild. All state is a single `board.json` in the project folder.
The full contract is in `.plans/pinboard/plan.md`.

## Roles

Two roles gate completion. Both must pass with **zero errors and zero warnings**
before any commit and before declaring work done.

### `lint`

```
npm run lint
```

ESLint (flat config in `eslint.config.js`) over `src/`, `scripts/`, `test/`.
Rules: `no-unused-vars`, `no-undef`. Warnings are failures. New browser globals go in
`eslint.config.js`'s `globals` — never disable the rule.

### `test`

```
npm test
```

Runs, in order, and fails if any step fails:

1. `node --test test/` — unit tests for the pure modules (`state.js`, `keymap.js`,
   `camera.js`, `bindings.js`).
2. `node scripts/check_keybinds.mjs` — README's keybind table must agree exactly with
   `src/bindings.js` (every bound key documented; every documented key bound; same
   descriptions). Add a binding in `bindings.js` first, then paste
   `node scripts/check_keybinds.mjs --print-table` output into README.
3. `python3 -m unittest discover -s test -p "test_*.py"` — `server.py` tests
   (atomic `/save`, `/import` traversal safety, HTTP `Range`, 404s) and `test_cli.py`
   (the `--port` / `--dir` flags, launched as real subprocesses).

Sub-commands: `npm run test:node`, `npm run test:server`, `npm run test:keybinds`.

### `visual` (not part of the done-gate; run after UI changes)

```
npm run visual
```

Playwright drivers (`scripts/visual*.mjs`) that launch `server.py` in a temp project,
drive headless Chromium, and write screenshots to `.visual/`. Each driver records
DOM facts alongside the screenshots in `.visual/report.json`. Screenshots must be
inspected by an image-model subagent (`zai/glm-5.3-flash`) with a specific question per
checkpoint; a checkpoint is not "passed" without a recorded answer. Uses the system
Chromium (`/usr/bin/chromium`) if present, else Playwright's.

## Build

```
npm install && npm run build && python3 server.py
```

`npm run build` writes `build/` (git-ignored) and copies `vendor/pdfjs/` (the official
mozilla/pdf.js GENERIC release) to `build/pdfjs/`. PDF items embed its `viewer.html` in an
iframe, so it must be served as real files, not bundled — `viewer.html`, `viewer.mjs`, the
worker and the cmaps / standard_fonts / wasm it resolves relative to itself.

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
9. Every keybind is in README's table and every README keybind exists in `bindings.js`.

Quick checks:

```
grep -rn "localStorage" src/                      # expect: nothing board-related
grep -rnE "'(Space| )'|code === 'Space'" src/     # expect: nothing that acts/prevents default
python3 -c "import ast,sys; ..."                   # see test_server / stdlib audit
```

## Conventions

- Vanilla JS ES modules. No framework, no state library, no CSS framework.
- Runtime npm dependencies are `konva`, `shiki` (+ `@shikijs/langs`, `@shikijs/themes`) for
  syntax highlighting in text/markdown items, and `markdown-it` for the markdown item. pdf.js
  is vendored under `vendor/pdfjs` (see Build).
- Text and markdown items render in a sandboxed srcdoc iframe (`src/items/docframe.js`) with
  `allow-same-origin` only — never add `allow-scripts`.
- A theme file's `tm=` header is the single source of truth for document colours. NEVER map a
  mode to a palette or hard-code a document colour: palettes come from
  `src/tm-registry.generated.js` (generated — edit `scripts/tm-registry.template.js` instead)
  and prose accents are derived from the palette (`proseFromTm`). The build uses `splitting:`
  so each palette is its own chunk under `build/chunks/`; anything that copies `build/` into a
  temp project must copy `chunks/` too.
- Item views live in `src/items/<type>.js` and export `mount(item, ctx)` returning
  `{ el, destroy, ... }`. A view must never throw for a bad file — render a
  placeholder (`items/common.js`).
- History entries (`state.js` `History`) are plain `{ label, undo(), redo() }` over the
  model. Never store DOM or Konva nodes in history.
- Key names are lowercase, modifiers alphabetical (`ctrl+shift+z`). Add bindings to
  `src/bindings.js`, not inline in handlers.
- Divergences from the contract are logged in `DIVERGENCES.md` in the same commit.

## Files

```
server.py          stdlib HTTP server: static + /save + /import, Range support
src/main.js        bootstrap, load/save, key routing, import
src/state.js       board model, normalize/serialize, History, Store
src/bindings.js    every key binding          src/keys.js   config
src/keymap.js      KeyboardEvent → key        src/camera.js screen ↔ board math
src/tabs.js        rail, status strip, hidden mode, toolbar
src/board.js       camera, item layer, selection, handles, shield
src/draw.js        Konva drawing layer        src/import.js  upload + item sizing
src/items/         pdf.js image.js video.js html.js text.js markdown.js common.js docframe.js (pdfview.js = viewer bridge)
src/themes.js       theme discovery (GET /themes → parse each header), data-theme, system mode via matchMedia
src/theme-header.js the one theme-header parser; shared by the app at runtime and build.mjs's check
src/tm-registry.generated.js  GENERATED by build.mjs: one lazy import() per @shikijs/themes palette
themes/             one CSS file per theme (header: name/mode/tm) + vendored sonokai json
scripts/           build.mjs, tm-registry.template.js, check_keybinds.mjs, visual*.mjs
test/              *.test.mjs (node:test), test_server.py (unittest), fixtures/
```
