# pinboard

A local whiteboard for recording. Tabs in the order of your show; on each tab, the
exact material for that beat — PDF pages, images, video clips, live web pages — with
a pen on top. One keypress shows the right thing. Nothing is lost if the app closes,
crashes, or the machine reboots.

## Starting pinboard

pinboard is one binary with the whole app inside it. A **project folder** is any folder —
empty is fine — and holds only the board and its material. Build the binary once, then run
it from the project folder:

```
just serve                    # from the repo: builds if needed, serves the current folder
just serve ~/show             # …or any folder — empty is fine
just serve ~/show 9000        # …on another port
```

Then open **http://localhost:8765/** in a browser. Everything lives in that folder:
`board.json`, and a `media/` folder holding every file you add (created on the first one).

The binary alone (a release build is `cargo build --release -p pinboard`):

```
target/debug/pinboard --port 9000     # or -p 9000, or just: pinboard 9000
target/debug/pinboard --dir ~/show    # or -d: serve a different project folder
target/debug/pinboard --help
```

If the port is taken, the server says so and suggests the next one.

> `server.py` is the previous server, kept in tree as the reference the Rust port is
> checked against until the port is confirmed. It serves the same routes from a `build/`
> folder on disk (`npm run build`, then `python3 server.py`); the binary needs neither.

To capture web pages from pasted addresses (below), two more things must be on the machine:
the [SingleFile CLI](https://github.com/gildas-lormeau/single-file-cli) (`npm install -g single-file-cli`,
or `npx single-file` once so it is on the `PATH` as `single-file`) and a Chromium-based browser
in its default install location. Without them, pinboard still runs and a pasted address stays a
link card with a toast saying it could not be captured.

## The screen

- **Tab rail** — a vertical list of tabs on the right edge. The `⇄` button under `+` flips
  it to the other edge, and dragging its inner edge resizes it (60px to half the window).
  Both are saved with the board. The tab order is the show order.
- **Toolbar** — top centre: tools, pen colours, stroke widths.
- **The board** — everything else.

## Tabs

- **Add a tab:** press `N`. The new tab goes right after the current one.
- **Duplicate a tab:** `Ctrl+Shift+D`. Copies everything on it — items, drawings, camera — into a new tab right after it, named "… (copy)". Handy for building several beats from the same material; the copy is fully independent (flip the copy to a different PDF page, highlight something else).
- **Switch:** click a tab, or `Page Up` / `Page Down`.
- **Rename:** double-click the tab's name, or press `F2`.
- **Reorder:** drag a tab to a new position.
- **Delete:** `Shift+Delete` (asks first).
- Each tab remembers its own pan and zoom exactly as you left it.

## Adding material

Drop files from your file manager anywhere onto the board, paste from the clipboard, or
press `I` to pick files. A copy of every file is placed in the project's `media/` folder —
the original is never touched.

The clipboard can hold any of these, and one paste makes one item:

- **an image file** — a screenshot, or "Copy image" in an editor;
- **an image copied from a web page** — it arrives as HTML, so the server fetches the picture
  into `media/` once, and the board works offline afterwards;
- **a web address** (`http://` or `https://`) — the link item appears at once, then the server
  fetches it: a web page is captured into `media/` and the same item becomes a live HTML item,
  a file (image, PDF, video, audio) is downloaded and the item becomes that type. See
  [Capturing web pages](#capturing-web-pages);
- **the path of a file** (absolute, or starting with `~`) — copied in exactly as if dropped.

Anything else on the clipboard is left alone.

| You add | You get |
|---|---|
| PDF | One page of the PDF, with `‹ n / N ›` page controls in its top-right corner. |
| Image (png, jpg, gif, webp, svg…) | The picture. |
| Video (mp4, webm, mov…) | The clip, ready to be marked (see below). |
| HTML file | The page, **live** — scripts run. Use a "SingleFile" capture of a web page, or any self-contained HTML file. |
| Web address (pasted) | The link card at once (🌐 and the URL, with a spinner while it is fetched), then the captured page — a snapshot, scripts removed — or the downloaded file. If the fetch fails the card stays: double-click it (or hold `Alt`) and click to open the address in a new browser tab. |
| Markdown (`.md`, `.markdown`) | The rendered document — headings, lists, tables, links, fenced code — read-only. Links open in a new browser tab. |
| Text (`.txt`) | The text in a monospaced font, wrapped. Plain: no colours. |
| **Note** (`T`, or the **Note** button) | Editable text that lives in `board.json` — no file. See [Notes](#notes). |
| Code & config (`.py`, `.js`, `.ts`, `.rs`, `.go`, `.c`, `.json`, `.yml`, `.toml`, `.sql`, `Dockerfile`, `Makefile`…) | The file in monospace with syntax highlighting. An extension that isn't on the list still opens — as plain text. |

Markdown and text files are **read-only**. They are rendered inside a sandboxed frame with
scripts disabled: a `<script>` inside a markdown file is shown as text, never run. Files
that aren't valid UTF-8 (a Latin-1 file, say) show a "Not a text file" placeholder instead
of garbage. Double-click a document to scroll it (see below).

Adding a file that is already in the project (same bytes) doesn't store a second copy —
the new item simply points at the existing one.

To put the same PDF on the board at several pages, add it several times (or duplicate
an item with `Ctrl+D`) and change the page on each copy. A PDF item **is** the pdf.js
viewer — the [Zotero fork of pdf.js](https://github.com/zotero/pdf.js), which is what
gives it dark mode — embedded in the item: it has its own toolbar with page number, zoom,
print and find (`Ctrl+F`), the mouse wheel scrolls and turns pages, and `Ctrl+Page Up` /
`Ctrl+Page Down` step pages for the selected item.

A PDF follows the board's theme mode. On a dark board the page is painted in Zotero's
reader dark colours (dark paper, light ink; photos are dimmed rather than inverted) and
the viewer's toolbar is dark; on a light board it is the ordinary white page. Switching
the mode repaints an open PDF in place. Hold `Alt` over a PDF to interact without
double-clicking (see below).

## Working with items

Click an item to select it — you'll see four round corner grips. Each grip's grab area
is a circle that overlaps the item, and just **outside** each corner there is an invisible
rotation zone (a larger circle under the grip), so you never rotate by accident when aiming
at a corner, and never rotate from inside the item.

- **Move:** drag it.
- **Resize:** drag a corner grip. Resizing keeps the item's proportions. Hold `Ctrl` while
  dragging to stretch it freely instead — width and height move independently. You can tap
  `Ctrl` mid-drag to switch, and for images and PDFs letting go of `Ctrl` snaps the item back
  to its real proportions (the file's, the page's).
- **Rotate:** drag just outside any corner (the cursor becomes a curved arrow). Hold `Shift`
  to snap to 15° steps. **Double-click** outside a corner to set the rotation back to 0.
- **Reset size:** double-click a corner grip to put the item back to the size it had when
  it was imported (a note: its created size and font). Both resets are one undo step.
- **Delete:** `Delete` or `Backspace`. **Duplicate:** `Ctrl+D`.
- **Nudge:** arrow keys (1px; hold `Shift` for 10px).
- **Stack order:** `]` brings an item forward, `[` sends it back.
- **Spotlight:** `S` dims every other item and every stroke to a quarter, leaving the
  selected item at full brightness. Press `S` again to restore. Clicking another item moves
  the light to it; clicking empty board or switching tabs turns it off.
- **Notes:** a note also has a **right-edge midpoint grip** — drag it to change the width only, so the text re-wraps; the height always follows the text. See [Notes](#notes).
- **Pan the board:** drag empty board, or drag with the middle mouse button anywhere.
- **Zoom:** mouse wheel zooms smoothly around the cursor. `Shift+wheel` scrolls sideways. Trackpad: two fingers pan, pinch zooms.

## Notes

A note is text you type straight onto the board. It has no file: the text and its formatting
are fields on the item in `board.json`.

- **Add:** press `T` or click **Note**. The note appears at the centre of the view, already in
  editing mode — just type. (An empty note shows a faint *Type a note* placeholder.)
- **Edit:** double-click the note. Click empty board or press `Escape` to finish; the note stays
  selected.
- **Move / rotate / stack order:** exactly like every other item.
- **Resize:** drag a corner grip to scale the text and the box together (the height then re-flows
  to the text). Drag the **right-edge midpoint grip** to change the width only — a note that
  wraps to two lines becomes one line once the box is wide enough.
- **Format:** with the note selected, a mini toolbar floats above it (below, when the note is at
  the top of the window): font size (− / number / +), font face (sans, serif, mono — generic
  families, nothing is loaded), colour (the stroke palette, plus a custom picker), bold and
  italic. It appears only while a note is the selected item.
- **Delete:** press `Delete` while the note is selected and *not* being edited. (Inside the
  editor, `Delete` edits text.)
- **Undo:** one editing session is one undo step; so is each formatting change and each drag.

A new note takes the current stroke colour as its colour. Notes are plain text — no Markdown.

## Capturing web pages

Paste a web address and the page ends up on the board as a single self-contained HTML file,
with no browser extension in the loop. This is the same thing the SingleFile extension does,
run by pinboard's server instead.

- **What happens.** The link card appears at once with a spinner in its name chip. The server
  asks the site what the address is (a `HEAD` request — the site's answer decides, never the
  URL's ending): an HTML page is captured with the SingleFile CLI driving a headless Chromium,
  and the file lands in `media/` named after the page title; an image, PDF, video or audio file
  is downloaded as-is. The card then becomes the item — a live HTML item, or the file's item
  type — in the same place, at its top-left corner, and the board does not move. A capture
  takes a few seconds.
- **What the capture keeps.** The page as it stood when captured — lazy-loaded images, fonts
  — with its scripts removed, so what you see is a faithful snapshot that nothing can re-run
  or un-render on camera. (The scripts do run in the headless browser while the page loads;
  that is how a page is rendered. Only the saved file has none.) Frames are removed, as are
  videos and audio. The saved page carries a Content-Security-Policy meta tag, so it makes no
  further requests to the internet when it is shown.
- **When the page counts as loaded.** The headless browser waits for the network to go almost
  idle (at most two connections open for half a second), then 100 ms, and gives up waiting
  after 30 s — capturing whatever is there, as the SingleFile CLI does. SingleFile's own
  default, a fully idle network, never arrives on a page that keeps a beacon or long-poll open,
  and the capture then spends the whole load budget waiting and saves a half-loaded page.
- **A failed capture** (the site refuses a headless browser, the page is too large, nothing
  answers) leaves the link card and shows one toast: *Could not capture <host>*. The server's
  console carries the reason.
- **Download again, and scripts.** Every item that came from an address remembers it.
  Double-click the item (or hold `Alt`) and a small bar appears at the item's **top-right**
  (the name chip is at the top-left): a ↻ button that fetches the page again over the same
  file — every item using that file updates — and a `scripts` checkbox. Tick the box and press
  ↻ to capture the page *with* its scripts (for a page whose content only appears through
  JavaScript); the tick stays on the item, saved with the board. A plain HTML file you dropped
  has no address and so no bar. While a capture runs the bar shows a spinner at its right.
- **Undo.** Pasting an address is one undo step: undo removes the item whether or the capture
  finished; the file stays in `media/`, like any removed item's file.
- **Options.** A `singlefile.json` in the project folder overrides any SingleFile option by key
  (`{"blockScripts": true}`), and may name `"browserExecutablePath"` to point at a Chromium.
  Without it, Chromium is found from `$CHROME_PATH`, then the CLI's own search. The option
  names are the CLI's flags in camelCase (`loadDeferredContent`, `compressHTML`… — see
  `single-file --help`).

## Interacting with an item (scrolling a PDF, playing a video, using a web page)

Items are normally "behind glass" so the board can pan and drag over them. To reach
inside an item:

- **Double-click** it. It gets an amber outline and the badge reads `INTERACT`; the
  item now takes real clicks, scrolls and keys. Double-click again (or click empty
  board) to go back.
- Or **hold `Alt`** while over an item. The glass drops for that item only while
  `Alt` is held.

`Alt` is the default. Some Linux window managers grab `Alt+drag` for moving windows;
if that happens, change the key in `src/keys.js` (`interactModifier`) and rebuild.

### Config

A few values that are not key bindings live in `src/keys.js` (`CONFIG`); edit and rebuild
(`just build`):

- `interactModifier` — the held key that reaches inside an item (`'alt'`).
- `gridAngle` — the board grid's rotation in degrees, `1`–`89`. The lattice is symmetric
  under quarter turns, so only one quadrant matters: `45` is the symmetric diamond,
  `35` and `55` lean ten degrees either way. Anything else wraps into range.
- `palette`, `defaultColor`, `defaultWidth` — pen colours and the default stroke.

### PDF: select and highlight text

Double-click a PDF (or hold `Alt` over it) to interact. It's the real pdf.js viewer, so
text selection is the real thing: drag over the page with the cursor and copy as usual.
On a dark board the page is dark (Zotero's reader dark mode, painted into the page by the
pdf.js fork); selecting and highlighting work exactly the same either way.

To highlight: select some text and click **Highlight** on the small floating toolbar
that appears over the selection. Highlights are saved with the board and come back after
a reload. To remove one, interact with the PDF, click the highlight and press `Delete`
(or use the viewer's own annotation tools). Highlights belong to the item, so a
duplicated tab or item starts with its own copy.

## Video: play a range

Videos use their **native controls** (click to play, drag the scrubber) once you're in
`INTERACT`. To make a clip replay from one point to another:

1. Select the video item (single click).
2. Drag the scrubber (or let it play) to where the range should start, then press `Home`.
3. Go to where it should end, then press `End`.
4. Press play. It starts at the start mark and stops — returning to the start — at
   the end mark.

Scrubbing on its own never changes the marks. `Shift+Home` clears them.

A small `⟳` button sits in the video's top-left corner whenever it is paused (in both
`BOARD` and `INTERACT`). Click it to jump back to the start mark and play.

## Drawing

Pick a tool: `P` freehand, `L` line, `A` arrow, `R` rectangle, `O` ellipse. Draw on
top of everything. Hold `Shift` while drawing a line or arrow for straight angles, or
while drawing a rectangle/ellipse for a square/circle. `E` is the eraser — press on a
stroke or drag across strokes to remove the whole strokes; one drag is one undo step.
Pick a colour or width in the toolbar.

`V` returns to the select tool. Ink sits above items; select an item underneath by
clicking it in select mode.

## Undo and redo

`Ctrl+Z` and `Ctrl+Shift+Z` (or `Ctrl+Y`) cover everything — strokes, moves, resizes,
deletes, duplicates — in one history.

## Hide for recording

Press `H`. The rail and the toolbar slide off-screen. Move the pointer to
the rail's edge (or the top edge) and they slide back out; move away and they
retract. `H` again to bring them back for good.

## Laser pointer

Press `K`, or click **Laser** in the toolbar, to turn a trailing pointer on: a bright dot
with a fading tail that follows the mouse and **replaces the cursor** everywhere — over the
board, the items, the rail and toolbar, and inside an interacted PDF, web page or text item.
It is for pointing at things in a recording. Clicks pass straight through it (drawing, panning
and clicking inside items work exactly as before) and nothing about it is saved: it leaves no
stroke, has no undo entry, and is gone on reload. The colour chip beside the button picks its
colour. `K` again turns it off.

## Saving

Everything saves automatically, about a second after each change and whenever you
switch tabs or leave the page. There is no save button. The board is a single
`board.json` file in the project folder; back up the folder and you have everything.

If the server stops answering, a heartbeat raises a full-screen **Server offline.
Restart pinboard server** overlay that blocks every key and click, so you cannot keep
working on a board whose saves are failing. It lifts by itself the moment the server is
back, and saves the board at that instant.

## Themes

At the right end of the toolbar are two controls:

- **Mode toggle** (`◐ system` / `☾ dark` / `☀ light`). Click to cycle light → dark →
  system. In *system* mode the app follows your OS's light/dark setting, and changes
  the moment the OS does.
- **Theme picker.** Lists the installed themes for the current mode (in system mode,
  for the scheme the OS is currently using). Six are installed: **Sonokai** and **One Light**
  (the defaults), plus **GitHub Dark**, **GitHub Light**, **Catppuccin Mocha** and **Catppuccin
  Latte** — so you can try switching between themes of the same mode. Each theme is named for
  its palette, and its code and markdown colours follow that palette.

The whole app follows — the rail, toolbar, board grid, selection handles
and the document items. Your choice is saved in `board.json` with the rest of the board,
so it's the same when you come back. (The PDF and live-HTML viewers keep their own
colours; a web page is rendered as its author wrote it.)

### Adding a theme

A theme is a **folder** in `themes/` with two files — and that is all it is:

```
themes/sepia/
  theme.css      the header and the app's colour variables
  palette.json   a TextMate theme: the colours inside text and markdown items
```

Copy `themes/sonokai/` (or any other theme), give the folder a unique name, and edit the two
files. `theme.css` opens with a header comment and holds the colour variables:

```css
/* theme name=Sepia mode=dark */
[data-theme="sepia"] {
  --bg: #2b2416;
  --bg-grid: #3a3122;
  /* …every variable from themes/sonokai/theme.css… */
}
```

`name=` is what the picker shows — quote it if it has spaces (`name="One Light"`), or
the build refuses the file rather than shortening the label. `mode=` is `light` or `dark`.
The selector's id must match the folder name, lower-cased.

`palette.json` is a **TextMate theme** — the format every VS Code theme ships as — and it
colours every code token, the document's background and text, and a markdown document's links
and accents. Take one from the [Shiki catalogue](https://shiki.style/themes) (its source
links to each theme's JSON), from any VS Code extension's `themes/` folder, or write your
own: the minimum is a `name`, `colors` with `editor.background` and `editor.foreground`,
and a `tokenColors` array. Nothing about a palette is tied to its mode: a dark theme may
carry a light palette and vice versa. Its palette is loaded only when a document needs it,
so a project with two themes never fetches any other.

Drop the folder into a `themes/` folder **in the project** (`<project>/themes/`) and reload
the page: the server lists that folder beside the themes it ships with, and the app reads
each theme's header, so the new theme is in the picker at once — **no rebuild, no
restart**. A dropped-in theme with the same name as a shipped one replaces it. (Developers
put a theme they want *every* project to have in the repo's `themes/`, where the build
embeds it and also checks it.) Every variable from `themes/sonokai/theme.css` must be defined, and
`palette.json` must be a TextMate theme with a `tokenColors` array; the build fails
on a theme that misses either, and at runtime such a theme's chrome is skipped or falls
back to the default palette for its mode, with a warning in the browser console rather than
breaking the app.

A single loose `.css` file in `themes/` — the shape themes had before folders — is still a
theme: it appears in the picker and its colours apply, and its documents use the default
palette for its mode.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` | Redo |
| `Ctrl+Y` | Redo |
| `N` | New tab (inserted after the current tab) |
| `Ctrl+Shift+D` | Duplicate the current tab (items, strokes and camera; inserted after it) |
| `F2` | Rename the current tab |
| `Page Up` | Previous tab |
| `Page Down` | Next tab |
| `Shift+Delete` | Delete the current tab (asks for confirmation) |
| `H` | Hide chrome for recording (rail and toolbar slide to the edges) |
| `Shift+/ / Escape` | Show keyboard shortcuts (Escape or ? closes) |
| `Delete / Backspace` | Delete the selected item(s) |
| `Ctrl+D` | Duplicate the selected item(s) |
| `←` | Nudge the selected item(s) left by 1px (Shift: 10px) |
| `→` | Nudge the selected item(s) right by 1px (Shift: 10px) |
| `↑` | Nudge the selected item(s) up by 1px (Shift: 10px) |
| `↓` | Nudge the selected item(s) down by 1px (Shift: 10px) |
| `[` | Send the selected item(s) backward one level |
| `]` | Bring the selected item(s) forward one level |
| `S` | Spotlight the selected item(s): dim everything else (toggle) |
| `T` | Add a note at the centre of the view (and start editing it) |
| `0` | Recenter the view on everything on the tab (keep the zoom) |
| `V` | Select tool (return to item manipulation) |
| `P` | Freehand pen tool |
| `L` | Line tool |
| `A` | Arrow tool |
| `R` | Rectangle tool |
| `O` | Ellipse tool |
| `E` | Eraser tool (click or drag across strokes to delete them) |
| `K` | Toggle the laser pointer (a trailing cursor; clicks pass through) |
| `I` | Add file… (opens a file picker; files are copied into media/) |
| `Ctrl+Page Up` | Previous page of the selected PDF |
| `Ctrl+Page Down` | Next page of the selected PDF |
| `Home` | Set the video start mark to the current playhead |
| `End` | Set the video end mark to the current playhead |
| `Shift+Home` | Clear the video start/end marks |

Mouse: drag empty board or middle-drag = pan · wheel = zoom · `Shift+wheel` = scroll
sideways · double-click an item = interact · hold `Alt` over an item = interact while held ·
hold `Ctrl` during a corner drag = free (non-proportional) resize · double-click a corner
grip = reset to the imported size · double-click just outside a corner = reset rotation ·
with the laser on (`K`) the cursor is hidden and the trail follows the mouse, clicks unchanged.

## License

AGPL-3.0. See `LICENSE`.
