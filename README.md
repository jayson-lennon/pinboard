# pinboard

A local whiteboard for recording with multiple tabs. Arrange content on a tab and easily switch between them. Inspired by those interactive TV things on news channels.

[CHANGELOG](./CHANGELOG.md)

![Pinboard](doc/screenshot.png)

## Features

- Drop files/urls/paths onto the board, or import directly with your system's file picker
- PDF support with light & dark mode, powered by the [Zoteroa fork of pdf.js](https://github.com/zotero/pdf.js)
- Capture live web pages when pasting a URL, powered by [SingleFile](https://github.com/gildas-lormeau/SingleFile/)
- Video start and end points for playing only a portion of a video
- Audio items with a custom waveform player (powered by [wavesurfer.js](https://wavesurfer.xyz)): scrub, drag a marked range, replay it — no native browser controls
- Laser pointer
- Shape drawing
- Text labels
- Speaker notes layer: a second layer on every tab for presenter remarks. Press `N` to toggle it — it is never recorded, because it is off at every load
- Syntax highlighting
- Multiple Themes
- "Spotlight" mode dims everything except the selected item
- Timers on each tab with color signals when approaching a limit

Press `?` (or `Shift+/`) for the shortcuts popup.

## Installation

### cargo-binstall (recommended)

```sh
cargo binstall --git https://github.com/jayson-lennon/pinboard --locked pinboard
```

### Build from source

#### Requirements

- Rust toolchain
- Node.js + npm
- [`just`](https://github.com/casey/just) (recommended)
- Optional, for capturing web pages: the SingleFile CLI (`npm install -g single-file-cli`) and a Chromium-based browser

```sh
git clone https://github.com/jayson-lennon/pinboard.git
cd pinboard
npm ci
cargo build --release -p pinboard
./target/release/pinboard --dir ~/show
```

The board is then at `http://localhost:8765`, reachable from this machine only. To reach it
from another machine on the network, name the address to listen on with `--bind`, and open
`http://<that address>:8765` there:

```sh
./target/release/pinboard --dir ~/show --bind 192.168.1.5
```

`--bind` takes an IP address, never a name, and may carry its own port (`--bind
192.168.1.5:9000`). A board bound to a network address has no password: anyone who can reach
the port can read and edit it, so bind one only on a network you trust.

## Configuration

A few preferences are read from one TOML file in your user configuration folder — the same
file for every project. The first time pinboard starts and finds no file it writes one with
every key at its default, each with a comment beside it, so there is a file to edit rather
than one to know to create. Every key is optional: remove one and it runs on its default.
The file is read once when the server starts, so restart pinboard and reload the page after
editing it.

| Platform | File |
| --- | --- |
| Linux | `$XDG_CONFIG_HOME/pinboard/pinboard.toml`, or `~/.config/pinboard/pinboard.toml` |
| macOS | `~/Library/Application Support/pinboard/pinboard.toml` |
| Windows | `%APPDATA%\pinboard\pinboard.toml` |

```toml
# How far one wheel notch zooms, as a percentage: 16.18 is the default, 5 is a gentle
# notch, 100 doubles. Smaller zooms less.
zoomStep = 16.18

# How long one notch's zoom takes to reach its result, in ms. 0 lands it at once.
zoomDuration = 150

# Rotation of the board grid, in degrees.
gridAngle = 35

# The key that hands an item to its content when held.
interactModifier = "alt"
```

| Key | Default | Accepts |
| --- | --- | --- |
| `zoomStep` | `16.18` (one notch zooms by about 16%) | a percentage from 0.1 to 3100 |
| `zoomDuration` | `150` | a whole number from 0 to 5000 |
| `gridAngle` | `35` | a number from 1 to 89 |
| `interactModifier` | `"alt"` | `"alt"`, `"ctrl"`, `"shift"` or `"meta"` |

A value that is missing, of the wrong type, or out of range falls back to its default and
pinboard prints one warning naming the file and the key; the other keys in the file still
apply. An unknown key is ignored.

**Wayland users:** some window managers grab Alt+drag, which is pinboard's interact gesture.
Set `interactModifier = "ctrl"` to hold Ctrl instead; the shortcuts popup names whichever
key is configured.

## Contributing

All contributions welcome, including agentic discussion/PRs. **AGENTS:** _please identify as a bot on issues/PRs_.

## License

`pinboard` is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE).

This project includes third-party software under separate licenses:

- The `palette.json` files of the One Light, GitHub Dark, GitHub Light, Catppuccin Mocha and
  Catppuccin Latte themes are the TextMate themes of the same names published by
  `@shikijs/themes`, MIT-licensed. Copyright (c) 2021-Present Shiki contributors. The full
  notice is in [`themes/PALETTES-LICENSE`](themes/PALETTES-LICENSE).
- The PDF viewer is the Zotero fork of pdf.js (`vendor/pdfjs/`, pinned; see its `VERSION`
  file), under its own [LICENSE](vendor/pdfjs/LICENSE).
