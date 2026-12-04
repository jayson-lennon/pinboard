**(Note to agents: CHANGELOG.md requires human authorization to edit)**

## (development)

- Add dark/light mode toggle to PDFs
- Holding ALT enters interact mode for the item under the mouse.
- Holding ALT shows the command bar for all items.
- Holding ALT displays the custom control bar for any items in INTERACT mode.
- Scroll wheel now works while holding ALT.
- Interact mode highlight now always displays when in interact mode.
- Add audio support.
- Add video player with custom controls: seek bar, draggable start/end marks, and a toolbar below the item.
- `,` and `.` step one frame in a video; the frame rate is read from the file at import.
- Videos now stop at the end mark without rewinding.
- Videos now import at their actual dimensions, so portrait videos have no black bars.
- Videos now show a thumbnail preview while hovering the seek bar.
- Video controls now follow the item and close when leaving interact mode.
- Seek bar is taller and updates in realtime while dragging.
- Importing no longer disconnects the server.
- Add "Importing N items…" indicator while imports are running.
- Failed imports now show a toast naming the file and the reason.
- The server log now shows what the backend does for each action: imports, saves, de-dupe lookups, video probing and thumbnail rendering, each with its timing.
- `just serve` defaults to this debug logging; pass `0` as the third argument for the quiet log.
- The server's poll requests (`/ping`, status and de-dupe checks) no longer clutter the log.

## 2026-12-01 v0.2.0

- Image attachments now scale instead of tile.
- Drawings now move in realtime with the camera.
- Add "spotlight" feature that dims everything except the selected item.
- Make sidebar resizable + swap edges
- Add laser pointer.
- Add help popup.
- Can now paste URLs, images from web, and file paths.
- Add filename chip to imported items.
- Add text notes
- Add smooth zooming
- PDFs now follow the board's theme: dark paper and ink on a dark board, with photos dimmed instead of inverted.
- Holding CTRL while resizing switches from proportional to free resize mode.
- Add `0` hotkey to recenter
- Add per-tab timers
- Add `single-file` support
- Larger resize + rotation handles
- Double clicking on a rotation handle resets rotation
- Double clicking on a resize handle resets size
- Changed text box width handle to a block instead of circle
- Add `?debugHandles` query param to visualize handles
- Add a new rotation cursor.
- Drawings now appear on initial load with the other items.
- Imported markdown files now adhere to theme colors.
- Remove black & white colors for strokes.
- Erasing strokes now works while dragging.
- Add "server offline" overlay
