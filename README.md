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
