**(Note to agents: CHANGELOG.md requires human authorization to edit)**

## (development)

- Add dark/light mode toggle to PDFs
- Holding ALT now shows the command bar on every item at once; the item under the pointer is outlined for interaction immediately, with no need to move the mouse first
- Clicking into a PDF or web page while holding ALT keeps it in interaction mode, so the scroll wheel reaches the item instead of zooming the board
- Fix the interaction outline being hidden on unselected PDFs and web pages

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
