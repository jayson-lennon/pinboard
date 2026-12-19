//! The geometry of a built tab: where each video, caption and note sits, and the camera
//! that frames it. Pure maths over the facts [`verify`] gathered; no I/O.
//!
//! The numbers come from the board's own stylesheet, not from guesswork: a label's text
//! sits in `6px 8px` of padding at `line-height: 1.35` (`src/board/board.css`), so a
//! label's height is its wrapped line count times `fontSize * 1.35` plus 12. The board
//! re-flows a label's height from its real text when the item mounts, so an estimate is
//! enough here — it only has to be generous enough that stacked notes never collide.
//! The camera uses the board's own mapping (`src/core/camera.js`): `screen = board *
//! scale + offset`, solved for the offset at the scale that fits.

use std::fmt::Write as _;

use crate::json::J;
use crate::obj;

use crate::time;
use crate::verify::{Facts, Placed};

/// The board's look for a generated board: the label text colour and the notes accent.
pub const LABEL_COLOR: &str = "#f2f2f2";
/// The speaker notes' accent colour.
pub const NOTE_COLOR: &str = "#ffcc66";

const MARGIN: f64 = 120.0;
const GAP: f64 = 60.0;
const VIDEO_W: f64 = 960.0;
const NOTE_W: f64 = 440.0;
const NOTE_FONT: f64 = 18.0;
const CAPTION_FONT: f64 = 16.0;
const TITLE_FONT: f64 = 30.0;
const TITLE_W: f64 = 1400.0;
const TITLE_H: f64 = 60.0;
/// `padding: 6px 8px`, top and bottom together (`board.css`).
const LABEL_PAD_V: f64 = 12.0;
/// `line-height: 1.35` (`board.css`).
const LABEL_LINE: f64 = 1.35;
/// The label's horizontal padding, which the text cannot use.
const LABEL_PAD_H: f64 = 16.0;
/// A note's gap to the one below it.
const NOTE_GAP: f64 = 14.0;
/// The caption's gap to the first note.
const CAPTION_TO_NOTES: f64 = 30.0;
/// The caption's gap below its video.
const VIDEO_TO_CAPTION: f64 = 12.0;
/// The pinboard rail's default width, which the viewport's right edge hides.
pub const RAIL_W: f64 = 200.0;
/// The smallest scale the board accepts (`MIN_SCALE` in `core/state.js`).
const MIN_SCALE: f64 = 0.05;
/// The breathing room the camera leaves around everything it frames.
const CAMERA_PAD: f64 = 80.0;

/// Deterministic ids in pinboard's shape, seeded from the episode: a rebuild of an
/// unchanged list is byte-identical, and a diff of `board.json` is a diff of the show.
#[derive(Debug, Clone)]
pub struct Ids {
    seed: Vec<u8>,
}

impl Ids {
    /// Ids seeded from the episode name.
    #[must_use]
    pub fn new(episode: &str) -> Self {
        Self {
            seed: episode.as_bytes().to_vec(),
        }
    }

    /// An item id for `key`: `it_<n>_<tag>`, where `n` is a counter and the tag a digest of
    /// the seed and the key. Any unique string loads; the counter only keeps the form
    /// pinboard mints.
    pub fn item(&self, n: &mut u32, key: &str) -> String {
        *n += 1;
        let tag = self.tag(key);
        format!("it_{n}_{tag}")
    }

    /// A tab id for `key`.
    #[must_use]
    pub fn tab(&self, n: &mut u32, key: &str) -> String {
        *n += 1;
        let tag = self.tag(key);
        format!("tab_{n}_{tag}")
    }

    fn tag(&self, key: &str) -> String {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        hash.update(&self.seed);
        hash.update(key.as_bytes());
        let digest = hash.finalize();
        let mut tag = String::with_capacity(6);
        for b in digest.iter().take(3) {
            let _ = write!(tag, "{b:02x}");
        }
        tag
    }
}

/// A rough wrapped line count of `text` at `font` px inside `width` px. Each paragraph
/// (`\n`-separated) wraps at an average glyph width of 0.55 em; the board's own wrapping
/// is by real glyphs, so this is a generous estimate rather than a measurement.
#[must_use]
pub fn estimate_lines(text: &str, width: f64, font: f64) -> usize {
    let chars_per_line = ((width - LABEL_PAD_H) / (font * 0.55)).max(8.0) as usize;
    let mut lines = 0;
    for para in text.split('\n') {
        lines += 1;
        let mut cur = 0;
        for word in para.split(' ') {
            let len = word.chars().count();
            if cur > 0 && cur + 1 + len > chars_per_line {
                lines += 1;
                cur = len;
            } else {
                cur += usize::from(cur > 0) + len;
            }
        }
    }
    lines.max(1)
}

/// A label's height from its text: wrapped lines times the line height, plus the padding.
#[must_use]
pub fn label_height(text: &str, width: f64, font: f64) -> f64 {
    (estimate_lines(text, width, font) as f64 * font * LABEL_LINE + LABEL_PAD_V).round()
}

/// A pinboard label item, in the front end's key order.
#[must_use]
pub fn label(
    id: &str,
    text: &str,
    x: f64,
    y: f64,
    w: f64,
    font: f64,
    color: &str,
    bold: bool,
    notes: bool,
) -> J {
    let h = label_height(text, w, font);
    let mut it = obj![
        "id" => id, "type" => "label", "src" => "", "x" => x, "y" => y, "w" => w, "h" => h, "rotation" => 0,
        "text" => text, "color" => color, "fontSize" => font, "font" => "sans", "bold" => bold, "italic" => false,
        "importSize" => obj!["w" => w, "h" => h, "fontSize" => font],
    ];
    if notes && let J::Obj(fields) = &mut it {
        fields.push(("notes", J::Bool(true)));
    }
    it
}

/// A pinboard video item, in the front end's key order: its ranges in the order given,
/// `subs` on, and `importSize` the placed box.
#[must_use]
pub fn video(id: &str, src: &str, x: f64, y: f64, w: f64, h: f64, ranges: &[Placed]) -> J {
    obj![
        "id" => id, "type" => "video", "src" => src, "x" => x, "y" => y, "w" => w, "h" => h, "rotation" => 0,
        "ranges" => ranges.iter().map(|c| obj!["start" => round3(c.start), "end" => round3(c.end)]).collect::<Vec<_>>(),
        "subs" => true,
        "importSize" => obj!["w" => w, "h" => h],
    ]
}

/// The speaker note's text for one clip, numbered.
#[must_use]
pub fn note_text(k: usize, clip: &Placed) -> String {
    let mut text = format!(
        "{k}. [{} \u{2013} {}]",
        time::format(clip.start),
        time::format(clip.end)
    );
    if !clip.speaker.is_empty() {
        let _ = write!(text, " {}:", clip.speaker);
    }
    if !clip.quote.is_empty() {
        let _ = write!(text, "\n\u{201c}{}\u{201d}", clip.quote);
    }
    if !clip.note.is_empty() {
        let _ = write!(text, "\n\u{2192} {}", clip.note);
    }
    text
}

/// One group of clips sharing a source within a tab. The first-named clip is held on its
/// own: it decides the video's position and caption, and holding it apart is what says a
/// group is never empty.
#[derive(Debug, Clone)]
pub struct VideoGroup {
    /// The clip that first named the source in this tab.
    pub first: Placed,
    /// Every clip of the group, sorted by start, the first-named clip included.
    pub clips: Vec<Placed>,
    /// The caption under the video: the first-named clip's.
    pub caption: String,
}

/// Group a tab's placed clips by source, in the order the tab first names each one, each
/// group sorted by start so Forward walks the ranges chronologically.
#[must_use]
pub fn group(row: &[Placed]) -> Vec<VideoGroup> {
    let mut groups: Vec<VideoGroup> = Vec::new();
    for clip in row {
        match groups.iter_mut().find(|g| g.first.path == clip.path) {
            Some(g) => g.clips.push(clip.clone()),
            None => groups.push(VideoGroup {
                first: clip.clone(),
                clips: vec![clip.clone()],
                caption: clip.caption.clone(),
            }),
        }
    }
    for g in &mut groups {
        g.clips.sort_by(|a, b| a.start.total_cmp(&b.start));
    }
    groups
}

/// Lay out one tab: its items, in z-order, and its camera. `pin_name` gives the `pins/`
/// name of a source path.
#[must_use]
pub fn tab(
    tab_id: &str,
    name: &str,
    row: &[Placed],
    facts: &dyn Fn(&std::path::Path) -> Facts,
    pin_name: &dyn Fn(&std::path::Path) -> String,
    ids: &Ids,
    counter: &mut u32,
    viewport: (u32, u32),
) -> (Vec<J>, J) {
    let mut items = Vec::new();
    items.push(label(
        &ids.item(counter, &format!("{tab_id}:title")),
        name,
        MARGIN,
        MARGIN,
        TITLE_W,
        TITLE_FONT,
        LABEL_COLOR,
        true,
        false,
    ));
    let top = MARGIN + TITLE_H + GAP;
    let mut cursor_x = MARGIN;
    for group in group(row) {
        let first = &group.first;
        let f = facts(&first.path);
        let w = VIDEO_W;
        let h = if f.width_px > 0 && f.height_px > 0 {
            (w * f64::from(f.height_px) / f64::from(f.width_px)).round()
        } else {
            (w * 9.0 / 16.0).round()
        };
        let src = format!("pins/{}", pin_name(&first.path));
        let key = format!("{tab_id}:{}:video", first.source_name);
        items.push(video(
            &ids.item(counter, &key),
            &src,
            cursor_x,
            top,
            w,
            h,
            &group.clips,
        ));
        let caption = format!(
            "{}\n{} clip{}",
            group.caption,
            group.clips.len(),
            if group.clips.len() == 1 { "" } else { "s" }
        );
        let caption_y = top + h + VIDEO_TO_CAPTION;
        items.push(label(
            &ids.item(counter, &format!("{tab_id}:{}:caption", first.source_name)),
            &caption,
            cursor_x,
            caption_y,
            w,
            CAPTION_FONT,
            LABEL_COLOR,
            false,
            false,
        ));
        let mut note_y = caption_y + label_height(&caption, w, CAPTION_FONT) + CAPTION_TO_NOTES;
        for (k, clip) in group.clips.iter().enumerate() {
            let text = note_text(k + 1, clip);
            items.push(label(
                &ids.item(
                    counter,
                    &format!("{tab_id}:{}:note{}", clip.source_name, k + 1),
                ),
                &text,
                cursor_x,
                note_y,
                NOTE_W,
                NOTE_FONT,
                NOTE_COLOR,
                false,
                true,
            ));
            note_y += label_height(&text, NOTE_W, NOTE_FONT) + NOTE_GAP;
        }
        cursor_x += w + GAP;
    }
    let camera = camera_for(&items, viewport);
    (items, camera)
}

/// A camera that frames every canvas (non-notes) item with margin inside the viewport,
/// the scale capped at 1.0. The rail's width is taken off the viewport's right edge so
/// nothing it frames hides behind the rail.
#[must_use]
pub fn camera_for(items: &[J], viewport: (u32, u32)) -> J {
    let (vw, vh) = (f64::from(viewport.0), f64::from(viewport.1));
    let canvas: Vec<&J> = items
        .iter()
        .filter(|i| get(i, "notes") != Some(&J::Bool(true)))
        .collect();
    if canvas.is_empty() {
        return obj!["x" => 0, "y" => 0, "scale" => 1];
    }
    let num = |v: &J, k: &str| get(v, k).and_then(J::as_num).unwrap_or(0.0);
    let x0 = canvas
        .iter()
        .map(|i| num(i, "x"))
        .fold(f64::INFINITY, f64::min);
    let x1 = canvas
        .iter()
        .map(|i| num(i, "x") + num(i, "w"))
        .fold(f64::NEG_INFINITY, f64::max);
    let y0 = canvas
        .iter()
        .map(|i| num(i, "y"))
        .fold(f64::INFINITY, f64::min);
    let y1 = canvas
        .iter()
        .map(|i| num(i, "y") + num(i, "h"))
        .fold(f64::NEG_INFINITY, f64::max);
    let usable_w = (vw - RAIL_W).max(1.0);
    let fit = ((usable_w - 2.0 * CAMERA_PAD) / (x1 - x0).max(1.0))
        .min((vh - 2.0 * CAMERA_PAD) / (y1 - y0).max(1.0))
        .min(1.0);
    let scale = round4(fit.clamp(MIN_SCALE, 1.0));
    let cx = x0.midpoint(x1);
    let cy = y0.midpoint(y1);
    // Centre the content in the area left of the rail.
    let centre_x = usable_w / 2.0;
    obj!["x" => round2(centre_x - cx * scale), "y" => round2(vh / 2.0 - cy * scale), "scale" => scale]
}

fn get<'a>(v: &'a J, key: &str) -> Option<&'a J> {
    match v {
        J::Obj(fields) => fields.iter().find(|(k, _)| *k == key).map(|(_, v)| v),
        _ => None,
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}
