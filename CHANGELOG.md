**(Note to agents: CHANGELOG.md requires human authorization to edit)**

## (development)

## 2026-12-18 v0.13.0

- No longer leak test artifacts in /tmp
- Video and audio clips now retain their positions when switching tabs.
- New `pinboard import-clips` subcommand builds a verified board from a clip list.

## 2026-12-17 v0.12.0

- Video player now works when trying to play clips beyond end markers.
- Video and audio items support multiple ranges
  - Back and Forward buttons added to step between ranges.
  - Range markers use a color table to easily distinguish distinct ranges.
- Video items now support YouTube-style rolling captions.
- Add `pinboard.toml` configuration file support.

## 2026-12-16 v0.11.1

- Symlinks now resolve and are served correctly.

## 2026-12-16 v0.11.0

- Can now import srt sidecars with video files.

## 2026-12-12 v0.10.1

- Internal refactor to more reliable layering system.

## 2026-12-11 v0.10.0

- Add `--bind` flag. Can now bind to any address.
- Add speaker notes layer.
- Add synced viewports using a leader/follower system.
- Canvas items are visible when the speaker note layer is active.
- Connectors are now on their own layers. They will be visible in speaker notes view.
- Drawings are now on independent layers. Canvas and speaker notes can both show drawings.

## 2026-12-09 v0.9.0

- Add multiselect by holding SHIFT.
- Add generic cards
- Re-running `pinboard` in a different directory now refreshes the page instead of overwriting an existing `board.json`.
- Holding shift and dragging now shows a selection rectangle.
- `CTRL+Enter` now commits text input box changes and switches out of interact mode to normal mode.

## 2026-12-09 v0.8.0

- The project's file folder is now `pins/`, not `media/`.
- The server carries paths in typed `marked-path` values, so a separator bug cannot reach a stored `src`.

## 2026-12-08 v0.7.0

- Scripts now work correctly when capturing an HTML page.
- HTML page capture now captures elements hidden by breakpoints.
- Add connectors between items.

## 2026-12-08 v0.6.0

- PgDn now creates a new tab while at the bottom of the list
- Use colorblind-ish safe colors.

## 2026-12-08 v0.5.1

- Theme is carried into HTML items.

## 2026-12-04 v0.5.0

- Pasted links now show the URL along with the filename.

## 2026-12-04 v0.4.0

- Videos and audio now have volume controls: a mute button and a volume slider in each player's toolbar, shown while the item is in interact mode.
- The volume slider follows the mouse while it is dragged, and its level is saved with the item.
- `M` toggles mute on a video or audio item while it is in interact mode.
- The scroll wheel adjusts the volume anywhere over a video or audio item in interact mode — the picture, the seek bar, or its toolbar — and the board does not zoom. One wheel notch is 10%.
- Mute keeps the volume where it was: the slider stays at its level but is greyed out and disabled while muted, and unmuting returns to it. Turning the wheel up over a muted item unmutes it.

## 2026-12-03 v0.3.0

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
- Videos now have captions. A `CC` button on the video's toolbar shows them; they are off until it is pressed, and the choice is saved.
- A video's captions come from a subtitle file beside it in `pins/` (`<video>.srt` or `.vtt`). If the video has an embedded subtitle track, the first one is extracted to that file automatically the first time the video is opened — no button to press — and a file that is already there is never overwritten.
- Captions sit at the bottom centre of the picture. While the video is interacted, drag the frame to move them or a corner to resize them; each drag is one undo step, and the position is saved with the video.
- Captions follow the video through resize, rotation, duplication and reload, and a drag keeps them on the picture.
- A subtitle file copied into `pins/` later is picked up on the next reload (F5).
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
