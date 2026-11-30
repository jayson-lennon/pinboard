# pinboard

A local whiteboard for recording. Tabs in the order of your show; on each tab, the
exact material for that beat — PDF pages, images, video clips, live web pages — with
a pen on top. One keypress shows the right thing. Nothing is lost if the app closes,
crashes, or the machine reboots.

## Starting pinboard

From the project folder:

```
python3 server.py
```

Then open **http://localhost:8765/** in a browser. Everything lives in that folder:
the board itself, and a `media/` folder holding every file you add.

Options:

```
python3 server.py --port 9000     # or -p 9000, or just: python3 server.py 9000
python3 server.py --dir ~/show    # or -d: serve a different project folder
python3 server.py --help
```

If the port is taken, the server says so and suggests the next one.

## The screen

- **Tab rail** — a vertical list of tabs on the right edge (you can flip it to the
  left). The tab order is the show order.
- **Status strip** — directly above the rail. Shows the current **mode**
  (`BOARD`, `INTERACT`, or `DRAW · tool`), the interact key, the current tab's name,
  and your position (`2 / 5`). The mode badge is grey for BOARD, amber for INTERACT,
  and your pen colour while drawing.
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

Drop files from your file manager anywhere onto the board, paste an image from the
clipboard, or press `I` to pick files. A copy of every file is placed in the project's
`media/` folder — the original is never touched.

| You add | You get |
|---|---|
| PDF | One page of the PDF, with `‹ n / N ›` page controls in its top-right corner. |
| Image (png, jpg, gif, webp, svg…) | The picture. |
| Video (mp4, webm, mov…) | The clip, ready to be marked (see below). |
| HTML file | The page, **live** — scripts run. Use a "SingleFile" capture of a web page, or any self-contained HTML file. |

Adding a file that is already in the project (same bytes) doesn't store a second copy —
the new item simply points at the existing one.

To put the same PDF on the board at several pages, add it several times (or duplicate
an item with `Ctrl+D`) and change the page on each copy. Every PDF has `‹ n / N ›`
page controls in its top-right corner: click `‹` / `›` to step, or click the `n / N`
text, type a page number and press `Enter` (`Esc` cancels). With a PDF selected you
can also use `Ctrl+Page Up` / `Ctrl+Page Down`. Inside an interacted PDF, the mouse
wheel turns pages. To select or highlight text you need the page's text layer: hold
`Alt` over the PDF and drag, or double-click it first (see below).

## Working with items

Click an item to select it — you'll see four corner grips and a round grip above it.

- **Move:** drag it.
- **Resize:** drag a corner grip. Resizing always keeps the item's proportions.
- **Rotate:** drag the round grip. Hold `Shift` to snap to 15° steps.
- **Delete:** `Delete` or `Backspace`. **Duplicate:** `Ctrl+D`.
- **Nudge:** arrow keys (1px; hold `Shift` for 10px).
- **Stack order:** `]` brings an item forward, `[` sends it back.
- **Pan the board:** drag empty board, or drag with the middle mouse button anywhere.
- **Zoom:** mouse wheel. `Shift+wheel` scrolls sideways. Trackpad: two fingers pan, pinch zooms.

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
(`npm run build`):

- `interactModifier` — the held key that reaches inside an item (`'alt'`).
- `gridAngle` — the board grid's rotation in degrees, `1`–`89`. The lattice is symmetric
  under quarter turns, so only one quadrant matters: `45` is the symmetric diamond,
  `35` and `55` lean ten degrees either way. Anything else wraps into range.
- `palette`, `defaultColor`, `defaultWidth` — pen colours and the default stroke.

### PDF: select and highlight text

Double-click a PDF to enter `INTERACT`. Its text becomes real, selectable text: drag
over it with the cursor and copy as usual. A scanned page with no text layer says so.

To highlight: select some text and press `H`. The highlight is drawn in your current
pen colour and stays on its words when the item is resized, moved, rotated or zoomed.
Click a highlight (while the PDF is interacted) to remove it. Both adding and removing
are in the undo history. Highlights belong to the item, so a duplicated tab or item
starts with its own copy.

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
while drawing a rectangle/ellipse for a square/circle. `E` is the eraser — click a
stroke to remove the whole stroke. Pick a colour or width in the toolbar.

`V` returns to the select tool. Ink sits above items; select an item underneath by
clicking it in select mode.

## Undo and redo

`Ctrl+Z` and `Ctrl+Shift+Z` (or `Ctrl+Y`) cover everything — strokes, moves, resizes,
deletes, duplicates — in one history.

## Hide for recording

Press `H`. The rail, status strip, and toolbar slide off-screen. Move the pointer to
the rail's edge (or the top edge) and they slide back out; move away and they
retract. `H` again to bring them back for good.

## Saving

Everything saves automatically, about a second after each change and whenever you
switch tabs or leave the page. There is no save button. The board is a single
`board.json` file in the project folder; back up the folder and you have everything.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `V` | Select tool (return to item manipulation) |
| `P` | Freehand pen tool |
| `L` | Line tool |
| `A` | Arrow tool |
| `R` | Rectangle tool |
| `O` | Ellipse tool |
| `E` | Eraser tool (click a stroke to delete it) |
| `N` | New tab (inserted after the current tab) |
| `Ctrl+Shift+D` | Duplicate the current tab (items, strokes and camera; inserted after it) |
| `F2` | Rename the current tab |
| `Page Up` | Previous tab |
| `Page Down` | Next tab |
| `Shift+Delete` | Delete the current tab (asks for confirmation) |
| `I` | Add file… (opens a file picker; files are copied into media/) |
| `Delete` | Delete the selected item(s) |
| `Backspace` | Delete the selected item(s) |
| `Ctrl+D` | Duplicate the selected item(s) |
| `←` | Nudge the selected item(s) left by 1px (Shift: 10px) |
| `→` | Nudge the selected item(s) right by 1px (Shift: 10px) |
| `↑` | Nudge the selected item(s) up by 1px (Shift: 10px) |
| `↓` | Nudge the selected item(s) down by 1px (Shift: 10px) |
| `[` | Send the selected item(s) backward one level |
| `]` | Bring the selected item(s) forward one level |
| `Ctrl+Page Up` | Previous page of the selected PDF |
| `Ctrl+Page Down` | Next page of the selected PDF |
| `Home` | Set the video start mark to the current playhead |
| `End` | Set the video end mark to the current playhead |
| `Shift+Home` | Clear the video start/end marks |
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` | Redo |
| `Ctrl+Y` | Redo |
| `H` | Highlight selected PDF text (while a PDF is in INTERACT); otherwise hide chrome for recording (rail, status, toolbar slide to the edges) |

Mouse: drag empty board or middle-drag = pan · wheel = zoom · `Shift+wheel` = scroll
sideways · double-click an item = interact · hold `Alt` over an item = interact while held.

## License

AGPL-3.0. See `LICENSE`.
