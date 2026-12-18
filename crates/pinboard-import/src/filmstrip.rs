//! The thumbnail sheet of an imported video, rendered with `ffmpeg`.
//!
//! Hovering the seek strip shows the frame under the cursor, YouTube-style, and that needs a
//! picture of the file at regular intervals: one contact sheet of small frames, cut from the
//! file once. The server is the one side that can run a tool over the file, so it renders the
//! sheet in the background, beside the video, and the player shows one cell of it per hover.
//!
//! Nothing here is required, and nothing here is on the import's path. A machine without
//! `ffmpeg`, a stream it cannot decode, or a render that hangs all end the same way: one
//! warning, no sheet, and the import succeeded long before. The video reaches the board
//! first; the sheet is looked up by pins path whenever it is asked for, so a reload or a
//! second drop of the same file finds it exactly as the first drop would.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use marked_path::{Absolute, MarkedPathAccess as _, MarkedPathBuf};
use pinboard_host::Project;
use serde::{Deserialize, Serialize};
use tracing::instrument;

/// How wide every thumbnail is, in pixels. YouTube's width, and the width the hover card
/// shows: a sheet is stored per video, so the width is a real trade against disk.
pub const THUMB_W: u32 = 160;

/// How many thumbnails a sheet aims for, whatever the file's length. The interval between
/// thumbs is the duration divided by this, floored at half a second — a long recording gets
/// a sparse sheet rather than an enormous one.
pub const TARGET_THUMBS: u32 = 120;

/// Thumbnails per row of the sheet. Ten columns keeps a 120-thumb sheet twelve rows tall.
pub const COLS: u32 = 10;

/// How long `ffmpeg` may render one sheet before it is killed. Decoding a frame every few
/// seconds across a long file takes seconds; a hung render must not hold a slot forever.
const RENDER_TIMEOUT: Duration = Duration::from_secs(120);

/// The seconds between two thumbnails, the shortest allowed being half a second.
///
/// The one number that decides what a sheet covers: the duration spread over [`TARGET_THUMBS`]
/// thumbs, so a six-second clip gets a thumb twice a second and a two-hour recording one a
/// minute. The floor keeps a very short clip from asking for hundreds of thumbs.
pub fn strip_interval(duration_s: f64) -> f64 {
    (duration_s / f64::from(TARGET_THUMBS)).max(0.5)
}

/// How many thumbnails a sheet of `duration_s` holds at `interval` seconds apart.
///
/// `ceil`, so a duration that is not a whole multiple of the interval still covers its last
/// partial interval with a thumbnail, and never zero: the shortest file gets one thumb.
pub fn thumb_count(duration_s: f64, interval: f64) -> u32 {
    (duration_s / interval).ceil().max(1.0) as u32
}

/// The sheet's shape: everything the player needs to cut one cell out of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Geometry {
    /// Thumbnails per row.
    pub cols: u32,
    /// Rows in the sheet, rounded up so every thumbnail has a cell.
    pub rows: u32,
    /// Milliseconds between two thumbnails — the unit the client's player steps in.
    pub interval: u64,
    /// Thumbnails the sheet holds — the player clamps its index to this.
    pub count: u32,
    /// One thumbnail's width in pixels.
    pub w: u32,
    /// One thumbnail's height in pixels, at the video's own aspect.
    pub h: u32,
}

/// Where a video's sheet stands, as the client reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StripStatus {
    /// A render is in flight; answered any number of times until it ends.
    Running,
    /// The sheet is on disk; answered with its shape, any number of times.
    Done(Geometry),
    /// There is no sheet and none is coming — no `ffmpeg`, or a render that failed.
    None,
}

/// The sheet table, keyed by pins path.
///
/// Deliberately not the capture [`Jobs`](crate::capture::Jobs) table: that one answers a
/// finished job exactly once and forgets it, which is right for a capture the client is
/// waiting on and wrong for a sheet that a reload, a second drop, or a remount may ask for
/// at any later time. A sheet is a fact about a file, not an event.
#[derive(Clone, Default)]
pub struct Strips {
    table: Arc<Mutex<HashMap<String, StripStatus>>>,
}

impl Strips {
    /// Lock the table. A poisoned lock means another render's thread panicked holding it; the
    /// table is a plain map, so carrying on under the poison is safe and better than taking
    /// every sheet down with it.
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, StripStatus>> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Start a render of `pin_path`'s sheet unless one is running or done. The result
    /// lands in the table when the render ends, and the caller is answered through
    /// [`lookup`](Self::lookup) meanwhile.
    pub fn start(
        &self,
        project: &Project,
        pin_path: &str,
        tool_path: Option<&OsStr>,
        video: VideoFacts,
    ) {
        let mut table = self.lock();
        match table.get(pin_path) {
            Some(StripStatus::Running) => {
                tracing::debug!(pin = pin_path, "sheet already rendering; not started again");
                return;
            }
            Some(StripStatus::Done(_)) => {
                tracing::debug!(pin = pin_path, "sheet already rendered; not started again");
                return;
            }
            _ => {}
        }
        table.insert(pin_path.to_owned(), StripStatus::Running);
        drop(table);
        let strips = self.clone();
        let project = project.clone();
        let pin_path = pin_path.to_owned();
        let tool_path = tool_path.map(OsStr::to_os_string);
        tracing::debug!(pin = pin_path, "thumbnail render started in the background");
        tokio::spawn(async move {
            let status = render(&project, &pin_path, tool_path.as_deref(), video).await;
            strips.lock().insert(pin_path, status);
        });
    }

    /// Where `pin_path`'s sheet stands: the table first, then the sidecar a previous
    /// process wrote beside the video, so a sheet rendered before this server started is
    /// still found. Anything else is [`StripStatus::None`]. The sidecar read is `tokio::fs`,
    /// which hops to the blocking pool: this runs on the request path.
    pub async fn lookup(&self, project: &Project, pin_path: &str) -> StripStatus {
        if let Some(status) = self.lock().get(pin_path).cloned() {
            return status;
        }
        let Some(path) = sidecar_path(project, pin_path) else {
            return StripStatus::None;
        };
        match read_sidecar(&path).await {
            // A sidecar is a cache, and an old one can disagree with the sheet beside it
            // (an earlier render wrote a 16:9 cell for a portrait file). Only a sidecar
            // that describes the real pixels counts; anything else is `none`, so the next
            // import renders the sheet again.
            Some(geometry)
                if agrees_with_sheet(&geometry, sheet_path(project, pin_path).as_ref()).await =>
            {
                StripStatus::Done(geometry)
            }
            _ => StripStatus::None,
        }
    }
}

/// What `ffprobe` learned about the file that the sheet needs: how long it is and how tall
/// a frame is at the sheet's width.
#[derive(Debug, Clone, Copy)]
pub struct VideoFacts {
    /// The file's duration in seconds.
    pub duration_s: f64,
    /// The video stream's height in pixels, at its own width.
    pub height_px: u32,
    /// The video stream's width in pixels.
    pub width_px: u32,
}

impl VideoFacts {
    /// One thumbnail's height at [`THUMB_W`] wide, the aspect kept and rounded to an even
    /// number so the cell edges land on whole pixels. A stream with no usable width gives
    /// a 16:9 cell, the one shape every player can show.
    pub fn thumb_height(&self) -> u32 {
        if self.width_px == 0 || self.height_px == 0 {
            return THUMB_W * 9 / 16;
        }
        let h = f64::from(self.height_px) * f64::from(THUMB_W) / f64::from(self.width_px);
        (h.round() as u32).max(2) & !1
    }
}

/// The sheet's geometry from the file's facts.
pub fn geometry_of(video: VideoFacts) -> Geometry {
    let interval = strip_interval(video.duration_s);
    let count = thumb_count(video.duration_s, interval);
    Geometry {
        cols: COLS,
        rows: count.div_ceil(COLS),
        interval: (interval * 1000.0).round() as u64,
        count,
        w: THUMB_W,
        h: video.thumb_height(),
    }
}

/// `pins/clip.mp4` → `<root>/pins/clip.mp4-strip.jpg`.
fn sheet_path(project: &Project, pin_path: &str) -> Option<MarkedPathBuf<Absolute>> {
    project.file_of(&format!("{pin_path}-strip.jpg"))
}

/// `pins/clip.m4v` → `<root>/pins/clip.m4v-strip.json`.
fn sidecar_path(project: &Project, pin_path: &str) -> Option<MarkedPathBuf<Absolute>> {
    project.file_of(&format!("{pin_path}-strip.json"))
}

/// Read a sidecar's geometry off the blocking pool, refusing anything that is not a
/// complete, sane sheet.
pub async fn read_sidecar(path: &MarkedPathBuf<Absolute>) -> Option<Geometry> {
    let text = tokio::fs::read_to_string(path).await.ok()?;
    parse_sidecar(&text)
}

/// The sidecar's geometry from its text, refusing anything that is not a complete, sane
/// sheet. Pure, so the rule about what counts as a sheet is tested without a filesystem.
pub fn parse_sidecar(text: &str) -> Option<Geometry> {
    let geometry: Geometry = serde_json::from_str(text).ok()?;
    (geometry.cols > 0
        && geometry.rows > 0
        && geometry.interval > 0
        && geometry.count > 0
        && geometry.w > 0
        && geometry.h > 0)
        .then_some(geometry)
}

/// Render `pin_path`'s sheet beside it: one tiled JPEG of the file at regular intervals.
///
/// `Some` with the sheet's geometry once the JPEG and its sidecar are on disk. Every failure
/// is `None` with one warning — the tool absent, the spawn refused, the render timing out or
/// exiting non-zero, the sheet missing afterwards. Nothing here fails an import.
#[instrument(level = "debug", skip_all, fields(pin = pin_path))]
pub async fn render(
    project: &Project,
    pin_path: &str,
    tool_path: Option<&OsStr>,
    video: VideoFacts,
) -> StripStatus {
    let Some(file) = project.file_of(pin_path) else {
        return StripStatus::None;
    };
    let geometry = geometry_of(video);
    let Ok(bin) = find_ffmpeg(tool_path) else {
        return StripStatus::None;
    };
    let Some(sheet) = sheet_path(project, pin_path) else {
        return StripStatus::None;
    };
    tracing::debug!(
        ffmpeg = %bin.display(),
        duration_s = video.duration_s,
        interval_ms = geometry.interval,
        cols = geometry.cols,
        rows = geometry.rows,
        "rendering the sheet",
    );
    let before = std::time::Instant::now();
    if !run_ffmpeg(&bin, &file, &geometry, &sheet).await {
        return StripStatus::None;
    }
    // The rendered JPEG is the authority on the cell height, never the probe's arithmetic:
    // `scale=160:-2` keeps the file's own aspect, and the probe's dimensions can be absent
    // (a stream ffprobe reads no size from) while the sheet is still right. A sheet whose
    // height is not a whole number of rows is unusable — the card could not step it.
    let Some(geometry) = measured(geometry, &sheet).await else {
        tracing::warn!(
            pin = pin_path,
            "thumbnail sheet has an unreadable size; sheet removed"
        );
        let _ = tokio::fs::remove_file(&sheet).await;
        return StripStatus::None;
    };
    if let Some(sidecar) = sidecar_path(project, pin_path) {
        write_sidecar(&sidecar, &geometry).await;
    }
    tracing::info!(
        pin = pin_path,
        thumbs = geometry.count,
        elapsed_ms = before.elapsed().as_millis() as u64,
        "thumbnail sheet rendered"
    );
    StripStatus::Done(geometry)
}

/// Whether a sidecar's geometry describes the sheet beside it: `rows` cells of `h` pixels
/// is the sheet's exact height. Read off the blocking pool.
async fn agrees_with_sheet(geometry: &Geometry, sheet: Option<&MarkedPathBuf<Absolute>>) -> bool {
    let Some(sheet) = sheet else {
        return false;
    };
    match jpeg_size(sheet).await {
        // Pixel counts, each bounded by a u16, so the widening is lossless.
        Some((w, height)) => {
            usize::from(w) == geometry.cols as usize * geometry.w as usize
                && usize::from(height) == geometry.rows as usize * geometry.h as usize
        }
        None => false,
    }
}

/// The geometry with its cell height read from the rendered sheet: the JPEG's own height,
/// whole rows. `None` when the sheet cannot be read or is not whole rows tall.
async fn measured(base: Geometry, sheet: &MarkedPathBuf<Absolute>) -> Option<Geometry> {
    let height = u32::from(jpeg_size(sheet).await?.1);
    let h = height / base.rows;
    (h > 0 && height % base.rows == 0).then_some(Geometry { h, ..base })
}

/// Find `ffmpeg` on `tool_path` (`None` is the process `PATH`), warning once when absent.
fn find_ffmpeg(tool_path: Option<&OsStr>) -> Result<PathBuf, ()> {
    match which::which_in("ffmpeg", search_path_for(tool_path), "/") {
        Ok(bin) => Ok(bin),
        Err(
            which::Error::CannotFindBinaryPath | which::Error::CannotGetCurrentDirAndPathListEmpty,
        ) => {
            tracing::warn!("ffmpeg not found; video imported without thumbnails");
            Err(())
        }
        Err(error) => {
            tracing::warn!(%error, "ffmpeg lookup failed; video imported without thumbnails");
            Err(())
        }
    }
}

/// A JPEG's pixel `(width, height)` from its `SOF` marker — the one fact the sheet needs
/// about itself, read without an image crate. `None` for anything that is not a JPEG
/// carrying a baseline or progressive frame header.
async fn jpeg_size(path: &MarkedPathBuf<Absolute>) -> Option<(u16, u16)> {
    let bytes = tokio::fs::read(path).await.ok()?;
    jpeg_size_of(&bytes)
}

/// [`jpeg_size`] over the file's bytes. Pure, so the marker walk is tested without a file.
///
/// A marker segment is `FF`, the marker code, then a two-byte length that counts itself
/// and the payload but not the `FF` and the code. The frame header (`SOF`) carries the
/// height and width in that order, at a fixed offset inside its payload.
fn jpeg_size_of(bytes: &[u8]) -> Option<(u16, u16)> {
    let mut rest = bytes.strip_prefix(&[0xFF, 0xD8][..])?;
    loop {
        // `FF` then the code; any number of fill `FF`s may precede the code.
        let after_ff = rest.strip_prefix(&[0xFF])?;
        let fills = after_ff.iter().take_while(|b| **b == 0xFF).count();
        let code = *after_ff.get(fills)?;
        // Past the fill bytes and the code: the length field starts here.
        rest = after_ff.get(fills + 1..)?;
        // `SOF0..SOF15` carry the frame, minus the two that do not (DHT, JPG).
        let is_sof = (0xC0..=0xCF).contains(&code) && code != 0xC4 && code != 0xC8;
        let len = usize::from(u16::from_be_bytes([*rest.first()?, *rest.get(1)?]));
        if is_sof {
            // After the length: precision (1), then height, then width.
            let h = u16::from_be_bytes([*rest.get(3)?, *rest.get(4)?]);
            let w = u16::from_be_bytes([*rest.get(5)?, *rest.get(6)?]);
            return (h > 0 && w > 0).then_some((w, h));
        }
        // The length counts itself, so the next marker starts `len` bytes on.
        rest = rest.get(len..)?;
    }
}

/// The path list `which_in` searches: the caller's, or the process `PATH` for `None`.
///
/// The same resolution the frame-rate probe does, for the same reason: `which_in`'s own
/// `None` is an EMPTY list, and passing it for production makes the lookup search only the
/// cwd. Kept here rather than shared so this module names its own dependency on nothing.
fn search_path_for(search_path: Option<&OsStr>) -> Option<std::ffi::OsString> {
    search_path.map_or_else(
        || std::env::var_os("PATH"),
        |path| Some(path.to_os_string()),
    )
}

/// Run the one `ffmpeg` pass that tiles the sheet, under the render timeout.
async fn run_ffmpeg(
    bin: &Path,
    file: &MarkedPathBuf<Absolute>,
    geometry: &Geometry,
    sheet: &MarkedPathBuf<Absolute>,
) -> bool {
    let vf = format!(
        "fps=1/{},scale={THUMB_W}:-2,tile={}x{}",
        interval_seconds(geometry),
        geometry.cols,
        geometry.rows
    );
    let cmd = tokio::process::Command::new(bin)
        .arg("-v")
        .arg("error")
        .arg("-i")
        .arg(file.as_path())
        .arg("-vf")
        .arg(&vf)
        .arg("-frames:v")
        .arg("1")
        .arg("-q:v")
        .arg("5")
        .arg(sheet.as_path())
        .kill_on_drop(true)
        .output();
    let output = match tokio::time::timeout(RENDER_TIMEOUT, cmd).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            tracing::warn!(%error, "could not start ffmpeg; video imported without thumbnails");
            return false;
        }
        Err(_) => {
            tracing::warn!("ffmpeg timed out; video imported without thumbnails");
            return false;
        }
    };
    if !output.status.success() {
        tracing::warn!(
            code = ?output.status.code(),
            stderr = %String::from_utf8_lossy(&output.stderr).trim(),
            "ffmpeg failed; video imported without thumbnails"
        );
        return false;
    }
    // The stat goes to the pool too, and `is_file` on a `Metadata` is a field read, not a
    // second syscall.
    matches!(tokio::fs::metadata(sheet).await, Ok(meta) if meta.is_file())
}

/// The interval as `ffmpeg`'s `fps` filter wants it, in seconds.
fn interval_seconds(geometry: &Geometry) -> f64 {
    geometry.interval as f64 / 1000.0
}

/// Write the sidecar: the sheet's shape, so a later process can serve it without `ffprobe`.
/// `tokio::fs`, so the write lands on the blocking pool and never on a worker.
async fn write_sidecar(path: &MarkedPathBuf<Absolute>, geometry: &Geometry) {
    let json = serde_json::to_string(geometry).unwrap_or_default();
    if let Err(error) = tokio::fs::write(path, json).await {
        tracing::warn!(%error, "could not write the thumbnail sidecar");
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]
    #![allow(
        clippy::panic,
        reason = "a real render that produced no sheet is a failed arrangement, not a result"
    )]

    use rstest::rstest;

    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    use pinboard_host::Project;

    use super::{
        COLS, Duration, Geometry, StripStatus, Strips, THUMB_W, VideoFacts, geometry_of,
        jpeg_size_of, parse_sidecar, read_sidecar, render, strip_interval, thumb_count,
    };

    /// A scratch project at `dir`, as the server would open it.
    fn project(dir: &tempfile::TempDir) -> Project {
        Project::open(dir.path()).expect("open")
    }

    /// The absolute path of a pin, for arranging files in the tests.
    fn pin(dir: &tempfile::TempDir, name: &str) -> std::path::PathBuf {
        dir.path().join("pins").join(name)
    }

    fn facts(duration_s: f64) -> VideoFacts {
        VideoFacts {
            duration_s,
            height_px: 1080,
            width_px: 1920,
        }
    }

    #[rstest]
    #[case(6.0, 0.5)]
    #[case(600.0, 5.0)]
    #[case(7200.0, 60.0)]
    fn strip_interval_scales_with_duration(#[case] duration_s: f64, #[case] expected: f64) {
        // Given a file's duration.
        // When the interval between thumbnails is chosen.
        let interval = strip_interval(duration_s);

        // Then it is the duration spread over the target count, floored at half a second.
        assert!((interval - expected).abs() < 1e-9);
    }

    #[rstest]
    #[test]
    fn strip_interval_never_goes_below_half_a_second() {
        // Given a clip shorter than the target count could cover.
        let interval = strip_interval(2.0);

        // When it is chosen.
        // Then it is floored: the clip gets four thumbs, not a hundred and twenty.
        assert_eq!(interval, 0.5);
    }

    #[rstest]
    #[case(6.0, 0.5, 12)]
    #[case(600.0, 5.0, 120)]
    #[case(0.2, 0.5, 1)]
    fn thumb_count_covers_the_duration(
        #[case] duration_s: f64,
        #[case] interval: f64,
        #[case] expected: u32,
    ) {
        // Given a duration and the interval between thumbs.
        // When counting the thumbnails.
        let count = thumb_count(duration_s, interval);

        // Then every interval is covered, and the shortest file still gets one thumb.
        assert_eq!(count, expected);
    }

    #[rstest]
    #[test]
    fn geometry_of_a_landscape_file_is_ten_columns_wide() {
        // Given a two-minute landscape file.
        let geometry = geometry_of(facts(120.0));

        // When its sheet is laid out.
        // Then it is ten columns, twelve rows, 160 wide and 90 tall.
        assert_eq!(geometry.cols, COLS);
        assert_eq!(geometry.rows, 12);
        assert_eq!(geometry.count, 120);
        assert_eq!(geometry.w, THUMB_W);
        assert_eq!(geometry.h, 90);
    }

    #[rstest]
    #[test]
    fn geometry_of_a_portrait_file_keeps_its_aspect() {
        // Given a portrait file: 1080 wide, 1920 tall.
        let video = VideoFacts {
            duration_s: 60.0,
            height_px: 1920,
            width_px: 1080,
        };

        // When a thumbnail's height is derived.
        // Then it is 160 × 1920/1080, rounded to an even number.
        assert_eq!(video.thumb_height(), 284);
    }

    #[rstest]
    #[rstest]
    #[tokio::test]
    async fn a_real_portrait_render_reports_the_cell_height_the_sheet_actually_has() {
        // Given a portrait file and a probe that read no dimensions from it — the case the
        // probe's 16:9 fallback gets wrong — rendered with the real ffmpeg.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::copy(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../test/fixtures/portrait.mp4"
            ),
            pin(&dir, "p.mp4"),
        )
        .expect("copy");
        let video = VideoFacts {
            duration_s: 2.0,
            height_px: 0,
            width_px: 0,
        };

        // When the sheet is rendered.
        let geometry = match render(&project(&dir), "pins/p.mp4", None, video).await {
            StripStatus::Done(geometry) => geometry,
            status => panic!("the real render did not produce a sheet: {status:?}"),
        };

        // Then the cell height is the sheet's own — 284 for a 720×1280 file at 160 wide —
        // not the probe's fallback of 90.
        assert_eq!(geometry.h, 284);
        // And the sidecar beside it carries the same height.
        assert_eq!(
            read_sidecar(
                &project(&dir)
                    .file_of("pins/p.mp4-strip.json")
                    .expect("sidecar")
            )
            .await,
            Some(geometry)
        );
    }

    #[rstest]
    #[tokio::test]
    async fn a_stale_sidecar_that_contradicts_its_sheet_is_not_trusted() {
        // Given a sheet of 160×284 cells (the portrait fixture rendered for real) with a
        // sidecar from an earlier render that claims 160×90 cells.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::copy(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../test/fixtures/portrait.mp4"
            ),
            pin(&dir, "p.mp4"),
        )
        .expect("copy");
        let facts = VideoFacts {
            duration_s: 2.0,
            height_px: 1280,
            width_px: 720,
        };
        let true_geometry = match render(&project(&dir), "pins/p.mp4", None, facts).await {
            StripStatus::Done(geometry) => geometry,
            status => panic!("the real render did not produce a sheet: {status:?}"),
        };
        let stale = Geometry {
            h: 90,
            ..true_geometry
        };
        std::fs::write(
            pin(&dir, "p.mp4-strip.json"),
            serde_json::to_string(&stale).expect("json"),
        )
        .expect("write");
        let strips = Strips::default();

        // When the sheet is looked up by path.
        let status = strips.lookup(&project(&dir), "pins/p.mp4").await;

        // Then it is none — the sidecar is not the sheet — so the next import renders again.
        assert_eq!(status, StripStatus::None);
    }

    #[rstest]
    fn jpeg_size_reads_the_frame_header_of_a_real_sheet() {
        // Given the portrait sheet fixture: 10×2 cells of 160×284, so 1600×568.
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../test/fixtures/sheet-portrait-10x2.jpg"
        ))
        .expect("read");

        // When its size is read from the marker walk.
        let size = jpeg_size_of(&bytes);

        // Then it is the sheet's pixel size.
        assert_eq!(size, Some((1600, 568)));
    }

    #[rstest]
    fn jpeg_size_refuses_what_is_not_a_jpeg() {
        // Given bytes with no JPEG start marker.
        let bytes = b"not a jpeg at all";

        // When its size is read.
        let size = jpeg_size_of(bytes);

        // Then there is none.
        assert_eq!(size, None);
    }

    #[rstest]
    fn thumb_height_falls_back_to_sixteen_nine_for_an_unknown_stream() {
        // Given a probe that reported no dimensions.
        let video = VideoFacts {
            duration_s: 60.0,
            height_px: 0,
            width_px: 0,
        };

        // When a thumbnail's height is derived.
        // Then it is 16:9 at the sheet's width.
        assert_eq!(video.thumb_height(), 90);
    }

    #[rstest]
    #[test]
    fn read_sidecar_refuses_an_incomplete_sheet() {
        // Given a sidecar missing its rows.
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("clip.mp4-strip.json");
        std::fs::write(
            &path,
            r#"{"cols":10,"rows":0,"interval":500,"count":12,"w":160,"h":90}"#,
        )
        .expect("write");

        // When it is read.
        // Then there is no sheet: a zero row count is not a layout.
        assert!(parse_sidecar(&std::fs::read_to_string(&path).expect("read")).is_none());
    }

    #[rstest]
    #[test]
    fn read_sidecar_reads_a_written_one() {
        // Given a sidecar a render wrote.
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("clip.mp4-strip.json");
        let geometry = geometry_of(facts(6.0));
        std::fs::write(&path, serde_json::to_string(&geometry).expect("json")).expect("write");

        // When it is read.
        // Then it is the same geometry.
        assert_eq!(
            parse_sidecar(&std::fs::read_to_string(&path).expect("read")),
            Some(geometry)
        );
    }

    #[rstest]
    #[tokio::test]
    async fn lookup_falls_back_to_the_sidecar_of_a_previous_process() {
        // Given a sheet a previous process rendered, so the table is empty: the 10×2
        // fixture of 160×90 cells and the sidecar that describes it.
        let dir = tempfile::tempdir().expect("tempdir");
        let strips = Strips::default();
        let geometry = geometry_of(facts(6.0));
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::copy(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../test/fixtures/sheet-10x2.jpg"
            ),
            pin(&dir, "clip.mp4-strip.jpg"),
        )
        .expect("copy sheet");
        std::fs::write(
            pin(&dir, "clip.mp4-strip.json"),
            serde_json::to_string(&geometry).expect("json"),
        )
        .expect("write");

        // When the sheet is looked up by pins path.
        let status = strips.lookup(&project(&dir), "pins/clip.mp4").await;

        // Then it is done, with the geometry the sidecar carries.
        assert_eq!(status, StripStatus::Done(geometry));
    }

    #[rstest]
    #[rstest]
    #[tokio::test]
    async fn lookup_answers_none_for_a_file_with_no_sheet() {
        // Given a video that never had a render.
        let dir = tempfile::tempdir().expect("tempdir");
        let strips = Strips::default();

        // When its sheet is looked up.
        let status = strips.lookup(&project(&dir), "pins/clip.mp4").await;

        // Then there is none, and none is coming.
        assert_eq!(status, StripStatus::None);
    }

    /// A directory holding a fake `ffmpeg`: a shell script that records it ran and writes a
    /// REAL sheet — the 10×2 fixture of 160×90 cells, the geometry a six-second file renders
    /// — to the path in its last argument. The render reads the cell height from the sheet
    /// it produced, so a stand-in has to produce a real JPEG.
    fn fake_ffmpeg() -> (tempfile::TempDir, std::ffi::OsString) {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("ffmpeg");
        let sheet = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../test/fixtures/sheet-10x2.jpg"
        );
        std::fs::write(
            &script,
            format!(
                // The sheet lands by rename, as a real ffmpeg's final write does: a plain
                // cp creates the file before all its bytes are there, and under load the
                // stat that follows the child's exit can see it while the size read sees a
                // truncated JPEG — which render then deletes as unreadable.
                "#!/bin/sh\ntouch \"$(dirname \"$0\")/ran\"\nfor last; do :; done\ncp \"{sheet}\" \"$last.part\" && mv \"$last.part\" \"$last\"\n"
            ),
        )
        .expect("write fake");
        let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
        mode.set_mode(0o755);
        std::fs::set_permissions(&script, mode).expect("chmod");
        let path = std::ffi::OsString::from(dir.path());
        (dir, path)
    }

    #[rstest]
    #[tokio::test]
    async fn render_with_a_fake_ffmpeg_writes_the_sheet_and_its_sidecar() {
        // Given a scratch project holding a video, with a fake ffmpeg on the search path.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::write(pin(&dir, "clip.mp4"), b"not really a video").expect("write");
        let (_tool_dir, tool) = fake_ffmpeg();
        let status = super::render(&project(&dir), "pins/clip.mp4", Some(&tool), facts(6.0)).await;

        // When the render has ended.
        // Then the sheet and its sidecar are on disk, and the status is done with the geometry.
        assert!(pin(&dir, "clip.mp4-strip.jpg").is_file());
        let geometry = geometry_of(facts(6.0));
        assert_eq!(status, StripStatus::Done(geometry));
        assert_eq!(
            read_sidecar(
                &project(&dir)
                    .file_of("pins/clip.mp4-strip.json")
                    .expect("sidecar")
            )
            .await,
            Some(geometry)
        );
    }

    #[rstest]
    #[tokio::test]
    async fn render_without_ffmpeg_answers_none_and_writes_nothing() {
        // Given a search path with no ffmpeg anywhere.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::write(pin(&dir, "clip.mp4"), b"not really a video").expect("write");
        let empty = std::ffi::OsString::new();
        let status = super::render(&project(&dir), "pins/clip.mp4", Some(&empty), facts(6.0)).await;

        // When the render is asked for.
        // Then there is no sheet and none was written.
        assert_eq!(status, StripStatus::None);
        assert!(!pin(&dir, "clip.mp4-strip.jpg").exists());
    }

    #[rstest]
    #[tokio::test]
    async fn render_with_a_failing_ffmpeg_answers_none() {
        // Given a fake ffmpeg that exits 1 and says why.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::write(pin(&dir, "clip.mp4"), b"not really a video").expect("write");
        let tool_dir = tempfile::tempdir().expect("tempdir");
        let script = tool_dir.path().join("ffmpeg");
        std::fs::write(&script, "#!/bin/sh\necho boom >&2\nexit 1\n").expect("write fake");
        let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
        mode.set_mode(0o755);
        std::fs::set_permissions(&script, mode).expect("chmod");
        let tool = std::ffi::OsString::from(tool_dir.path());

        // When a render is asked for.
        let status = super::render(&project(&dir), "pins/clip.mp4", Some(&tool), facts(6.0)).await;

        // Then there is no sheet: a failed render is a warning, never an error.
        assert_eq!(status, StripStatus::None);
    }

    /// A directory holding a fake `ffmpeg` that records it ran and then blocks until a
    /// `go` file appears, so a render stays in flight for as long as a test needs.
    fn blocking_ffmpeg() -> (tempfile::TempDir, std::ffi::OsString, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("ffmpeg");
        std::fs::write(
            &script,
            "#!/bin/sh\necho run >> \"$(dirname \"$0\")/ran\"\nwhile [ ! -f \"$(dirname \"$0\")/go\" ]; do sleep 0.02; done\nfor last; do :; done\nprintf 'JPEG' > \"$last\"\n",
        )
        .expect("write fake");
        let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
        mode.set_mode(0o755);
        std::fs::set_permissions(&script, mode).expect("chmod");
        let go = dir.path().join("go");
        let tool = std::ffi::OsString::from(dir.path());
        (dir, tool, go)
    }

    #[rstest]
    #[tokio::test]
    async fn a_second_start_for_the_same_file_does_not_render_again() {
        // Given a render in flight for one file: the fake records each run and then blocks.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::write(pin(&dir, "clip.mp4"), b"not really a video").expect("write");
        let (tool_dir, tool, go) = blocking_ffmpeg();
        let strips = Strips::default();
        strips.start(&project(&dir), "pins/clip.mp4", Some(&tool), facts(6.0));
        tokio::time::sleep(Duration::from_millis(200)).await;

        // When the same file is started again while the first render is still running.
        strips.start(&project(&dir), "pins/clip.mp4", Some(&tool), facts(6.0));
        tokio::time::sleep(Duration::from_millis(200)).await;

        // Then the second start was a no-op: the fake has run exactly once — the sentinel
        // holds one line — and the status is still running.
        let runs = std::fs::read_to_string(tool_dir.path().join("ran")).expect("sentinel");
        assert_eq!(runs.lines().count(), 1);
        assert_eq!(
            strips.lock().get("pins/clip.mp4"),
            Some(&StripStatus::Running)
        );
        std::fs::write(&go, b"").expect("release");
    }
}
