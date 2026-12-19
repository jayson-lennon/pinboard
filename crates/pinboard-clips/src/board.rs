//! The whole `board.json`, in the exact key order the front end's serializer writes, so a
//! board this command builds and a board pinboard later saves differ only in what changed.
//! Schema v3 with pinboard's defaults: `sonokai`, `system` mode, the 200 px rail.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::json::{J, pretty};
use crate::obj;

use crate::layout::{self, Ids};
use crate::verify::{Facts, Outcome};

/// The default theme's id, as `core/state.js` names it.
const DEFAULT_THEME: &str = "sonokai";
/// The default mode: follows the OS.
const DEFAULT_MODE: &str = "system";

/// What the board references, so the writer knows which links to make: a `pins/` name
/// and the pool file it points at, for a video and for its transcript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pin {
    /// The name under `pins/`.
    pub name: String,
    /// The pool file it points at.
    pub target: PathBuf,
}

/// Everything a write needs: the board's text and the links it refers to.
#[derive(Debug, Clone)]
pub struct Built {
    /// `board.json` as text, with its trailing newline.
    pub board_json: String,
    /// Every video pin, in first-reference order.
    pub videos: Vec<Pin>,
    /// Every transcript pin, in the same order as `videos`.
    pub transcripts: Vec<Pin>,
}

/// The `pins/` name of a source: its own file name. Two sources with one name are refused
/// in [`verify`], so the name is unique.
#[must_use]
pub fn pin_name(path: &Path) -> String {
    path.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

/// The `pins/` name of a video's transcript: pinboard's sidecar name, the video's own
/// file name plus `.srt` — never the pool's sibling name, which may be a different stem.
#[must_use]
pub fn sidecar_name(video_name: &str) -> String {
    format!("{video_name}.srt")
}

/// Build the board: every tab laid out, the header, and the pins it references.
#[must_use]
pub fn build(outcome: &Outcome, viewport: (u32, u32)) -> Built {
    let ids = Ids::new(&outcome.episode);
    let mut counter = 0u32;
    let mut tabs = Vec::new();
    let mut videos: Vec<Pin> = Vec::new();
    let mut transcripts: Vec<Pin> = Vec::new();
    let by_path: HashMap<PathBuf, Facts> = outcome.facts.clone();
    let facts = |p: &Path| {
        by_path.get(p).copied().unwrap_or(Facts {
            duration_s: None,
            width_px: 0,
            height_px: 0,
        })
    };
    for (ti, (row, name)) in outcome.tabs.iter().zip(&outcome.tab_names).enumerate() {
        let tab_id = ids.tab(&mut counter, &format!("tab:{ti}"));
        let (items, camera) = layout::tab(
            &tab_id,
            name,
            row,
            &facts,
            &pin_name,
            &ids,
            &mut counter,
            viewport,
        );
        for group in layout::group(row) {
            let path = &group.first.path;
            let name = pin_name(path);
            if !videos.iter().any(|p| p.name == name) {
                videos.push(Pin {
                    name: name.clone(),
                    target: path.clone(),
                });
                transcripts.push(Pin {
                    name: sidecar_name(&name),
                    target: path.with_extension("srt"),
                });
            }
        }
        tabs.push(obj![
            "id" => tab_id,
            "name" => name,
            "camera" => camera,
            "items" => items,
            "strokes" => Vec::<J>::new(),
        ]);
    }
    let board = obj![
        "version" => 3,
        "railSide" => "right",
        "theme" => DEFAULT_THEME,
        "mode" => DEFAULT_MODE,
        "currentTab" => 0,
        "tabs" => tabs,
    ];
    Built {
        board_json: format!("{}\n", pretty(&board)),
        videos,
        transcripts,
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;

    use super::{pin_name, sidecar_name};

    #[rstest]
    fn a_pin_is_named_after_its_own_file() {
        // Given a pool file with fullwidth punctuation and an id.
        // When its pin name is taken.
        let got = pin_name(std::path::Path::new(
            "/pool/Altman： Risk ｜ TED [qe9QSCF-d88].mkv",
        ));

        // Then it is the file's own name, untouched.
        assert_eq!(got, "Altman： Risk ｜ TED [qe9QSCF-d88].mkv");
    }

    #[rstest]
    fn a_transcript_pin_is_the_video_name_plus_srt() {
        // Given a video's pin name.
        // When its sidecar's name is built.
        let got = sidecar_name("Talk [id].mkv");

        // Then it is pinboard's name, not the pool's sibling.
        assert_eq!(got, "Talk [id].mkv.srt");
    }
}
