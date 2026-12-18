//! A video's subtitles, extracted with `ffmpeg`.
//!
//! A video item shows captions when a text subtitle track sits beside it: one the file
//! carried, cut out into its own file, or one the user copied in by hand. The server is the
//! one side that can run a tool over the file, so it makes that happen unasked — the first
//! time the video is asked about, which is when its item mounts.
//!
//! The one source of captions is the sidecar `<video>.srt` in `pins/`. A `.vtt` beside the
//! video is honoured too, as a file the user put there; extraction always writes the `.srt`
//! name, so a user's own captions are never confused with the tool's. A subtitle file the
//! user drops beside its video is written under that one name, whatever its own extension
//! was — see [`store_sidecar`] — and it replaces whatever sat there, because the user chose
//! these captions over whatever extraction had written.
//!
//! Nothing here is required, and nothing here is on the import's path. A machine without
//! `ffmpeg`, a file with no subtitle stream, an image track the tool cannot turn into text,
//! or an extraction that fails all end the same way: one warning, no sidecar, and the video
//! reached the board long before. Like the thumbnail sheet, the status is looked up by pins
//! path, so a reload or a second drop of the same file finds a finished sidecar exactly as
//! the first drop would.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use marked_path::{Absolute, MarkedPathAccess as _, MarkedPathBuf};
use pinboard_host::{Project, sanitize, write_pin_exact};
use tracing::instrument;

/// How long `ffmpeg` may work on one extraction before it is killed. Cutting a text track
/// out of a file reads the whole file once, which is seconds even for a long recording; a
/// hung extraction must not hold a slot forever.
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(30);

/// How long `ffprobe` may run before it is killed. A metadata probe on a local file is
/// milliseconds; a broken file can make it hang, and an extraction must never wait on that.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// The subtitle codecs that carry pictures, not text: `ffmpeg` cannot turn them into a
/// `.srt`, so a file whose first track is one of these has no extractable subtitles.
const BITMAP_CODECS: [&str; 4] = ["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"];

/// Where a video's subtitles stand, as the client reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubsStatus {
    /// An extraction is in flight; answered any number of times until it ends.
    Running,
    /// The captions are on disk at this pins path; answered any number of times.
    Done(String),
    /// There are no captions and none are coming — no sidecar, no `ffmpeg`, an image
    /// track, or an extraction that failed.
    None,
}

/// The subtitle table, keyed by pins path.
///
/// Deliberately the thumbnail sheet's shape and not the capture [`Jobs`](crate::capture::Jobs)
/// table: a video's subtitles are a fact about a file, answered any number of times, never
/// an event answered once and forgotten.
#[derive(Clone, Default)]
pub struct Subs {
    table: Arc<Mutex<HashMap<String, SubsStatus>>>,
}

impl Subs {
    /// Lock the table. A poisoned lock means another extraction's thread panicked holding
    /// it; the table is a plain map, so carrying on under the poison is safe.
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, SubsStatus>> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Where `pin_path`'s subtitles stand, starting an extraction when there is nothing
    /// yet. The table is answered first; then the sidecar on disk — the file a previous
    /// process extracted, or one the user copied in by hand; then the extraction is
    /// started and [`SubsStatus::Running`] is answered meanwhile.
    ///
    /// The sidecar checks are `tokio::fs`, which hops to the blocking pool: this runs on
    /// the request path.
    pub async fn status(
        &self,
        project: &Project,
        pin_path: &str,
        tool_path: Option<&OsStr>,
    ) -> SubsStatus {
        let remembered = self.lock().get(pin_path).cloned();
        // A job in flight is this table's own fact, and the caller is answered meanwhile.
        if let Some(status @ SubsStatus::Running) = remembered {
            return status;
        }
        // "Done" and "None" are both claims about the disk, and the user can falsify either
        // by copying a sidecar in or deleting one after the fact. So neither is trusted: the
        // disk is read on every ask, and only the probe for a track is never repeated.
        if let Some(path) = existing_sidecar(project, pin_path).await {
            self.lock()
                .insert(pin_path.to_owned(), SubsStatus::Done(path.clone()));
            return SubsStatus::Done(path);
        }
        if remembered.is_some() {
            // Settled before, and nothing on disk: stay settled, and do not probe the file
            // for a track a second time.
            self.lock().insert(pin_path.to_owned(), SubsStatus::None);
            return SubsStatus::None;
        }
        self.start(project, pin_path, tool_path);
        SubsStatus::Running
    }

    /// Record a sidecar the server itself just wrote under `pin_path` — one the user
    /// dropped, landed by [`store_sidecar`](self::store_sidecar). The table answers
    /// `Done` for it from then on, and an extraction in flight never claims the file: its
    /// result lands only while the table still says `Running`, and this has replaced that.
    pub fn note_stored(&self, pin_path: &str, sidecar: &str) {
        self.lock()
            .insert(pin_path.to_owned(), SubsStatus::Done(sidecar.to_owned()));
    }

    /// Start an extraction of `pin_path`'s first subtitle track unless one is already
    /// running, done, or settled as none. The result lands in the table when the extraction
    /// ends, and the caller is answered through [`status`](Self::status) meanwhile.
    ///
    /// The check and the insert are one step under the lock, so two views mounting the same
    /// de-duplicated file start exactly one extraction between them.
    fn start(&self, project: &Project, pin_path: &str, tool_path: Option<&OsStr>) {
        let mut table = self.lock();
        match table.get(pin_path) {
            Some(status) => {
                tracing::debug!(
                    pin = pin_path,
                    ?status,
                    "subtitles already asked; not started again"
                );
                return;
            }
            None => {}
        }
        table.insert(pin_path.to_owned(), SubsStatus::Running);
        drop(table);
        let subs = self.clone();
        let project = project.clone();
        let pin_path = pin_path.to_owned();
        let tool_path = tool_path.map(OsStr::to_os_string);
        tracing::debug!(
            pin = pin_path,
            "subtitle extraction started in the background"
        );
        tokio::spawn(async move {
            let status = extract(&project, &pin_path, tool_path.as_deref()).await;
            // A finished job never overwrites a sidecar that was found while it ran — the
            // user may have copied one in, or a concurrent ask may have answered Done. The
            // job's own answer is only what it is worth when the table still says Running.
            let mut table = subs.lock();
            if matches!(table.get(&pin_path), Some(SubsStatus::Running) | None) {
                table.insert(pin_path, status);
            }
        });
    }
}

/// `pins/clip.mp4` → `pins/clip.mp4.srt`.
fn srt_path(pin_path: &str) -> String {
    format!("{pin_path}.srt")
}

/// `pins/clip.mp4` → `pins/clip.mp4.vtt`.
fn vtt_path(pin_path: &str) -> String {
    format!("{pin_path}.vtt")
}

/// The pins path of the sidecar already beside the video: the `.srt` first, then a `.vtt`
/// the user put there. `None` when neither is a regular file.
async fn existing_sidecar(project: &Project, pin_path: &str) -> Option<String> {
    let srt = srt_path(pin_path);
    if is_file(project.file_of(&srt).as_ref()).await {
        return Some(srt);
    }
    let vtt = vtt_path(pin_path);
    is_file(project.file_of(&vtt).as_ref()).await.then_some(vtt)
}

/// Write a subtitle file the user dropped as `pin_path`'s sidecar, replacing whatever is
/// there. The bytes land under the one name — `<video>.srt` — through a temp file and a
/// rename, so a reader never sees half a file; a `.vtt` that was the sidecar until now is
/// removed, so the video is not left with two and the lookup never answers the one the user
/// just replaced. Whether the video's captions are on is the user's saved setting and is
/// never touched here.
///
/// `Some` with the sidecar's `pins/` path once the bytes are on disk; `None` when the video's
/// name sanitises to nothing or the write failed — the caller refuses the upload then. The
/// name is built from the video's own file name, so nothing from the upload's name reaches
/// the disk.
pub async fn store_sidecar(project: &Project, pin_path: &str, data: Vec<u8>) -> Option<String> {
    let video = sanitize(pin_path)?;
    write_pin_exact(project, &format!("{video}.srt"), data).await?;
    // The `.vtt` that may have been the sidecar until now. Removed and not mourned: the
    // `.srt` is looked up first, so it would be found again only if the `.srt` went away.
    if let Some(vtt) = project.file_of(&vtt_path(pin_path)) {
        let _ = tokio::fs::remove_file(vtt).await;
    }
    Some(srt_path(pin_path))
}

/// The videos in `pins/` whose stem is `stem` — the file name up to its extension, compared
/// case-insensitively — as `pins/` paths in sorted order. This is how a subtitle file
/// dropped on its own finds its video: by name, exactly as a paired drop pairs them. Reads
/// the directory off the request thread; an unreadable `pins/` is no videos.
pub async fn videos_with_stem(project: &Project, stem: &str) -> Vec<String> {
    let Ok(listing) = tokio::fs::read_dir(project.pins()).await else {
        return Vec::new();
    };
    list_videos(listing, stem).await
}

/// The video names in one directory listing whose stem matches.
async fn list_videos(mut listing: tokio::fs::ReadDir, stem: &str) -> Vec<String> {
    let wanted = stem.to_lowercase();
    let mut found = Vec::new();
    while let Ok(Some(entry)) = listing.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        if stem_of(&name).is_some_and(|s| s == wanted) && crate::is_video_file(&name) {
            found.push(format!("pins/{name}"));
        }
    }
    found.sort();
    found
}

/// A file name up to its last dot, lowercased — `Movie.mkv` → `movie`. `None` when the name
/// has no extension or nothing before it.
fn stem_of(name: &str) -> Option<String> {
    let (stem, _) = name.rsplit_once('.')?;
    (!stem.is_empty()).then(|| stem.to_lowercase())
}

/// Whether `path` is a regular file, read off the blocking pool.
async fn is_file(path: Option<&MarkedPathBuf<Absolute>>) -> bool {
    let Some(path) = path else {
        return false;
    };
    matches!(tokio::fs::metadata(path).await, Ok(meta) if meta.is_file())
}

/// Cut the video's first subtitle track out to `<video>.srt`, beside it.
///
/// `Done` with the sidecar's pins path once a non-empty `.srt` is on disk. Every failure is
/// `None` with one warning — the tool absent, the spawn refused, the extraction timing out
/// or exiting non-zero, no track to extract, an image track, or nothing written. Nothing
/// here fails an import.
#[instrument(level = "debug", skip_all, fields(pin = pin_path))]
pub async fn extract(project: &Project, pin_path: &str, tool_path: Option<&OsStr>) -> SubsStatus {
    let Some(file) = project.file_of(pin_path) else {
        return SubsStatus::None;
    };
    let Some(output) = project.file_of(&srt_path(pin_path)) else {
        return SubsStatus::None;
    };
    let Ok(ffmpeg) = find_ffmpeg(tool_path) else {
        return SubsStatus::None;
    };
    let Some(probe) = find_ffprobe(tool_path) else {
        return SubsStatus::None;
    };
    if !has_text_track(&probe, &file).await {
        return SubsStatus::None;
    }
    tracing::debug!(
        ffmpeg = %ffmpeg.display(),
        "extracting the first subtitle track",
    );
    if !run_ffmpeg(&ffmpeg, &file, &output).await && !non_empty(&output).await {
        return SubsStatus::None;
    }
    // The file on disk decides, never the exit status: `-n` refuses to overwrite an output
    // that already exists and writes nothing, and the sidecar a user copied in while this
    // ran is exactly the file that must not be replaced. Which exit code that refusal
    // leaves behind is the tool's business, not this function's — it has been 0 and it is
    // 239 on ffmpeg 9 — so a failed run with a file on disk is still a file on disk.
    if non_empty(&output).await {
        tracing::info!(pin = pin_path, "subtitle track extracted");
        SubsStatus::Done(srt_path(pin_path))
    } else {
        tracing::warn!(pin = pin_path, "ffmpeg wrote no subtitles; none extracted");
        SubsStatus::None
    }
}

/// Whether the file's first subtitle stream is one `ffmpeg` can write as text: a stream
/// exists, and its codec is not a picture format. `false` for a file with no subtitle
/// stream and for a failed probe, so neither starts an extraction bound to fail.
async fn has_text_track(bin: &Path, file: &MarkedPathBuf<Absolute>) -> bool {
    let cmd = tokio::process::Command::new(bin)
        .arg("-v")
        .arg("error")
        .arg("-select_streams")
        .arg("s:0")
        .arg("-show_entries")
        .arg("stream=codec_name")
        .arg("-of")
        .arg("json")
        .arg(file.as_path())
        .kill_on_drop(true)
        .output();
    let output = match tokio::time::timeout(PROBE_TIMEOUT, cmd).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            tracing::warn!(%error, "could not start ffprobe; video imported without subtitles");
            return false;
        }
        Err(_) => {
            tracing::warn!("ffprobe timed out; video imported without subtitles");
            return false;
        }
    };
    if !output.status.success() {
        tracing::debug!(code = ?output.status.code(), "ffprobe failed; no subtitle track");
        return false;
    }
    codec_of(&String::from_utf8_lossy(&output.stdout))
        .is_some_and(|codec| !BITMAP_CODECS.contains(&codec.as_str()))
}

/// The codec name of the first stream in an `ffprobe` reply, when it names one.
fn codec_of(json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let codec = value
        .get("streams")?
        .as_array()?
        .first()?
        .get("codec_name")?;
    codec.as_str().map(str::to_owned)
}

/// Run the one `ffmpeg` pass that writes the sidecar, under the extraction timeout.
async fn run_ffmpeg(
    ffmpeg: &Path,
    file: &MarkedPathBuf<Absolute>,
    output: &MarkedPathBuf<Absolute>,
) -> bool {
    let cmd = tokio::process::Command::new(ffmpeg)
        .arg("-v")
        .arg("error")
        // Never overwrite: a sidecar that appeared since the lookup — one the user copied
        // in, or a second extraction's — is left exactly as it is.
        .arg("-n")
        .arg("-i")
        .arg(file.as_path())
        .arg("-map")
        .arg("0:s:0")
        .arg(output.as_path())
        .kill_on_drop(true)
        .output();
    let output = match tokio::time::timeout(EXTRACT_TIMEOUT, cmd).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            tracing::warn!(%error, "could not start ffmpeg; video imported without subtitles");
            return false;
        }
        Err(_) => {
            tracing::warn!("ffmpeg timed out; video imported without subtitles");
            return false;
        }
    };
    if !output.status.success() {
        tracing::warn!(
            code = ?output.status.code(),
            stderr = %String::from_utf8_lossy(&output.stderr).trim(),
            "ffmpeg failed; video imported without subtitles"
        );
        return false;
    }
    true
}

/// Whether the file at `path` exists and holds at least one byte.
async fn non_empty(path: &MarkedPathBuf<Absolute>) -> bool {
    matches!(tokio::fs::metadata(path).await, Ok(meta) if meta.is_file() && meta.len() > 0)
}

/// Find `ffmpeg` on `tool_path` (`None` is the process `PATH`), warning once when absent.
fn find_ffmpeg(tool_path: Option<&OsStr>) -> Result<PathBuf, ()> {
    find_tool("ffmpeg", tool_path)
}

/// Find `ffprobe` on `tool_path` (`None` is the process `PATH`), warning once when absent.
fn find_ffprobe(tool_path: Option<&OsStr>) -> Option<PathBuf> {
    find_tool("ffprobe", tool_path).ok()
}

/// Resolve a video tool on `tool_path`, warning once when it is not there.
fn find_tool(name: &str, tool_path: Option<&OsStr>) -> Result<PathBuf, ()> {
    match which::which_in(name, search_path_for(tool_path), "/") {
        Ok(bin) => Ok(bin),
        Err(
            which::Error::CannotFindBinaryPath | which::Error::CannotGetCurrentDirAndPathListEmpty,
        ) => {
            tracing::warn!(tool = name, "not found; video imported without subtitles");
            Err(())
        }
        Err(error) => {
            tracing::warn!(tool = name, %error, "tool lookup failed; video imported without subtitles");
            Err(())
        }
    }
}

/// The path list `which_in` searches: the caller's, or the process `PATH` for `None`.
///
/// The same resolution the frame-rate probe and the sheet render use, for the same reason:
/// `which_in`'s own `None` is an EMPTY list, and passing it for production makes the lookup
/// search only the cwd. Kept here rather than shared so this module names its own
/// dependency on nothing.
fn search_path_for(search_path: Option<&OsStr>) -> Option<std::ffi::OsString> {
    search_path.map_or_else(
        || std::env::var_os("PATH"),
        |path| Some(path.to_os_string()),
    )
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]
    #![allow(
        clippy::panic,
        reason = "a real extraction that produced nothing is a failed arrangement"
    )]

    use rstest::rstest;

    use std::ffi::{OsStr, OsString};
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    use pinboard_host::Project;

    use super::{Subs, SubsStatus, codec_of, extract};

    /// The project at `root`, as the server would open it.
    fn project_at(root: &std::path::Path) -> Project {
        Project::open(root).expect("open")
    }

    /// A scratch project holding one video at `pins/clip.mp4`.
    fn project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::write(dir.path().join("pins/clip.mp4"), b"not really a video").expect("write");
        dir
    }

    /// Make a script executable.
    fn executable(script: &std::path::Path) {
        let mut mode = std::fs::metadata(script).expect("metadata").permissions();
        mode.set_mode(0o755);
        std::fs::set_permissions(script, mode).expect("chmod");
    }

    /// Write an executable shell script.
    fn script(path: &std::path::Path, body: &str) {
        std::fs::write(path, format!("#!/bin/sh\n{body}\n")).expect("write fake");
        executable(path);
    }

    /// What the fake `ffprobe` says about the file's first subtitle stream.
    #[derive(Clone, Copy)]
    enum Track {
        /// A text codec the real tool writes as a `.srt`: what a `mov_text` or `subrip` stream answers.
        Text,
        /// A picture codec: a Blu-ray's `hdmv_pgs_subtitle`, which cannot become text.
        Bitmap,
        /// No subtitle stream at all.
        None,
        /// No subtitle stream, answered only once a `go` file appears beside the tool: the
        /// job is held in `Running` so a test can change the disk under it.
        NoneHeld,
    }

    /// A directory of fake tools whose `ffprobe` answers [`Track`] for the subtitle stream,
    /// records each run as a line in `probe-ran`, and — when `ffmpeg` is `Some` — holds a
    /// fake `ffmpeg` that records its runs the same way and runs `ffmpeg_body`.
    fn fake_tools(track: Track, ffmpeg: Option<&str>) -> (tempfile::TempDir, OsString) {
        let dir = tempfile::tempdir().expect("tempdir");
        let streams = match track {
            Track::Text => r#"{"codec_name":"subrip"}"#,
            Track::Bitmap => r#"{"codec_name":"hdmv_pgs_subtitle"}"#,
            Track::None | Track::NoneHeld => "",
        };
        // A held probe answers only once `go` exists, and says it has answered by writing
        // `answered`, so a test waits on the fact and never on a clock.
        let hold = if matches!(track, Track::NoneHeld) {
            "while [ ! -e \"$(dirname \"$0\")/go\" ]; do sleep 0.01; done\ntouch \"$(dirname \"$0\")/answered\"\n"
        } else {
            ""
        };
        script(
            &dir.path().join("ffprobe"),
            &format!(
                "echo run >> \"$(dirname \"$0\")/probe-ran\"\n{hold}printf '%s' '{{\"streams\":[{streams}]}}'\n"
            ),
        );
        if let Some(body) = ffmpeg {
            script(&dir.path().join("ffmpeg"), body);
        }
        let path = OsString::from(dir.path());
        (dir, path)
    }

    /// A fake `ffmpeg` body that writes a one-cue sidecar to its last argument, the way the
    /// real tool writes `-n -i <file> -map 0:s:0 <out>`.
    const WRITES_SIDECAR: &str = "echo run >> \"$(dirname \"$0\")/ffmpeg-ran\"\nfor last; do :; done\nprintf '1\\n00:00:00,500 --> 00:00:02,000\\nHello.\\n' > \"$last\"";

    /// A fake `ffmpeg` body that refuses: the tool is there, and the extraction fails anyway.
    const FAILS: &str = "echo run >> \"$(dirname \"$0\")/ffmpeg-ran\"\necho boom >&2\nexit 1";

    /// How many times a tool ran, read from its sentinel.
    fn runs(dir: &std::path::Path, sentinel: &str) -> usize {
        std::fs::read_to_string(dir.join(sentinel)).map_or(0, |s| s.lines().count())
    }

    /// Yield to the runtime until `fact` holds, so a job spawned on this thread gets to run
    /// and a test never waits on a clock.
    async fn wait_for(mut fact: impl FnMut() -> bool) {
        for _ in 0..400 {
            if fact() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    /// Poll `table.status` until it stops answering `Running`, and return what it settled on.
    async fn settled(subs: &Subs, root: &std::path::Path, tool_path: Option<&OsStr>) -> SubsStatus {
        for _ in 0..400 {
            match subs
                .status(&project_at(root), "pins/clip.mp4", tool_path)
                .await
            {
                SubsStatus::Running => tokio::time::sleep(Duration::from_millis(25)).await,
                status => return status,
            }
        }
        panic!("the extraction never settled");
    }

    #[rstest]
    #[tokio::test]
    async fn a_video_with_a_text_track_gets_its_sidecar_extracted() {
        // Given a video whose first subtitle stream is a text codec, with fake tools beside it.
        let dir = project();
        let (tool_dir, tool) = fake_tools(Track::Text, Some(WRITES_SIDECAR));

        // When the video is asked about and the extraction settles.
        let subs = Subs::default();
        let first = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        let status = settled(&subs, dir.path(), Some(&tool)).await;

        // Then the first answer was running, it settled done under the .srt name, and the
        // file is on disk with what the tool wrote.
        assert_eq!(first, SubsStatus::Running);
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".into()));
        assert_eq!(
            std::fs::read_to_string(dir.path().join("pins/clip.mp4.srt")).expect("sidecar"),
            "1\n00:00:00,500 --> 00:00:02,000\nHello.\n"
        );
        // And the tool was not asked twice.
        assert_eq!(runs(tool_dir.path(), "ffmpeg-ran"), 1);
    }

    #[rstest]
    #[tokio::test]
    async fn a_failing_extraction_settles_none_and_leaves_no_sidecar() {
        // Given a video with a text track and an ffmpeg that fails.
        let dir = project();
        let (_tool_dir, tool) = fake_tools(Track::Text, Some(FAILS));

        // When the extraction settles.
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        let status = settled(&subs, dir.path(), Some(&tool)).await;

        // Then it is none, nothing was written, and the import path was never touched.
        assert_eq!(status, SubsStatus::None);
        assert!(!dir.path().join("pins/clip.mp4.srt").exists());
    }

    #[rstest]
    #[tokio::test]
    async fn without_ffmpeg_the_video_settles_none() {
        // Given an ffprobe that finds a text track but no ffmpeg anywhere on the search path.
        let dir = project();
        let (_tool_dir, tool) = fake_tools(Track::Text, None);

        // When the extraction settles.
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        let status = settled(&subs, dir.path(), Some(&tool)).await;

        // Then it is none — a missing tool costs a video its captions, never its import.
        assert_eq!(status, SubsStatus::None);
        assert!(!dir.path().join("pins/clip.mp4.srt").exists());
    }

    #[rstest]
    #[tokio::test]
    async fn a_video_with_no_subtitle_stream_settles_none_without_running_ffmpeg() {
        // Given a video whose probe finds no subtitle stream at all.
        let dir = project();
        let (tool_dir, tool) = fake_tools(Track::None, Some(WRITES_SIDECAR));

        // When the extraction settles.
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        let status = settled(&subs, dir.path(), Some(&tool)).await;

        // Then it is none, and ffmpeg was never started on a file with nothing to extract.
        assert_eq!(status, SubsStatus::None);
        assert_eq!(runs(tool_dir.path(), "ffmpeg-ran"), 0);
        assert!(!dir.path().join("pins/clip.mp4.srt").exists());
    }

    #[rstest]
    #[tokio::test]
    async fn a_video_with_a_bitmap_subtitle_track_settles_none_without_running_ffmpeg() {
        // Given a video whose first subtitle stream is a picture track, a Blu-ray's.
        let dir = project();
        let (tool_dir, tool) = fake_tools(Track::Bitmap, Some(WRITES_SIDECAR));

        // When the extraction settles.
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        let status = settled(&subs, dir.path(), Some(&tool)).await;

        // Then it is none, and ffmpeg was never started on a track it cannot write as text.
        assert_eq!(status, SubsStatus::None);
        assert_eq!(runs(tool_dir.path(), "ffmpeg-ran"), 0);
    }

    #[rstest]
    #[tokio::test]
    async fn a_sidecar_copied_in_after_the_video_settled_none_is_found_on_the_next_ask() {
        // Given a video that settled none, and then a `.srt` the user copied in beside it —
        // the flow for a video imported before its subtitles existed.
        let dir = project();
        let (_tool_dir, tool) = fake_tools(Track::None, Some(WRITES_SIDECAR));
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        settled(&subs, dir.path(), Some(&tool)).await;
        std::fs::write(
            dir.path().join("pins/clip.mp4.srt"),
            "1\n00:00:00,500 --> 00:00:02,000\nLate.\n",
        )
        .expect("write the late sidecar");

        // When the video is asked about again, as a reload does.
        let status = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;

        // Then the sidecar is found: a remembered "none" is a claim about the disk, not a
        // verdict the table may keep once the disk has changed.
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".to_owned()));
    }

    #[rstest]
    #[tokio::test]
    async fn a_sidecar_deleted_after_it_was_found_is_no_longer_answered() {
        // Given a video whose sidecar was found once, and then the file was deleted.
        let dir = project();
        let (_tool_dir, tool) = fake_tools(Track::None, Some(WRITES_SIDECAR));
        std::fs::write(
            dir.path().join("pins/clip.mp4.srt"),
            "1\n00:00:00,500 --> 00:00:02,000\nGone soon.\n",
        )
        .expect("write the sidecar");
        let subs = Subs::default();
        assert_eq!(
            subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
                .await,
            SubsStatus::Done("pins/clip.mp4.srt".into())
        );
        std::fs::remove_file(dir.path().join("pins/clip.mp4.srt")).expect("delete the sidecar");

        // When the video is asked about again, and any job that starts has settled.
        let status = settled(&subs, dir.path(), Some(&tool)).await;

        // Then it is none: "done" named a file, and a file the user can add is one they can
        // delete — the answer is never a path that is not there.
        assert_eq!(status, SubsStatus::None);
        assert!(!dir.path().join("pins/clip.mp4.srt").exists());
    }

    #[rstest]
    #[tokio::test]
    async fn asking_again_about_a_video_that_settled_none_probes_no_second_time() {
        // Given a video that settled none, with still no sidecar beside it.
        let dir = project();
        let (tool_dir, tool) = fake_tools(Track::None, Some(WRITES_SIDECAR));
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        settled(&subs, dir.path(), Some(&tool)).await;
        let probed_once = runs(tool_dir.path(), "probe-ran");

        // When the video is asked about again.
        let status = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;

        // Then it is still none, and the file was not probed for a track a second time.
        assert_eq!(status, SubsStatus::None);
        assert_eq!(runs(tool_dir.path(), "probe-ran"), probed_once);
        assert_eq!(probed_once, 1);
    }

    #[rstest]
    #[tokio::test]
    async fn an_existing_srt_sidecar_is_answered_done_without_probing_or_extracting() {
        // Given a `.srt` already beside the video — one the user copied in by hand.
        let dir = project();
        std::fs::write(dir.path().join("pins/clip.mp4.srt"), b"hand written").expect("write");
        let (tool_dir, tool) = fake_tools(Track::Text, Some(WRITES_SIDECAR));

        // When the video is asked about.
        let subs = Subs::default();
        let status = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;

        // Then it is done under that name at once, no tool ran, and the file is untouched.
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".into()));
        assert_eq!(runs(tool_dir.path(), "probe-ran"), 0);
        assert_eq!(runs(tool_dir.path(), "ffmpeg-ran"), 0);
        assert_eq!(
            std::fs::read_to_string(dir.path().join("pins/clip.mp4.srt")).expect("sidecar"),
            "hand written"
        );
    }

    #[rstest]
    #[tokio::test]
    async fn an_existing_vtt_sidecar_is_answered_done_under_its_own_name() {
        // Given a `.vtt` beside the video and no `.srt`.
        let dir = project();
        std::fs::write(dir.path().join("pins/clip.mp4.vtt"), b"WEBVTT\n").expect("write");
        let (tool_dir, tool) = fake_tools(Track::Text, Some(WRITES_SIDECAR));

        // When the video is asked about.
        let subs = Subs::default();
        let status = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;

        // Then it is done under the .vtt's name — the file is served as it lies — and no
        // tool ran.
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.vtt".into()));
        assert_eq!(runs(tool_dir.path(), "probe-ran"), 0);
        assert_eq!(runs(tool_dir.path(), "ffmpeg-ran"), 0);
    }

    #[rstest]
    #[tokio::test]
    async fn the_srt_is_preferred_when_both_sidecars_exist() {
        // Given both a `.srt` and a `.vtt` beside the video.
        let dir = project();
        std::fs::write(dir.path().join("pins/clip.mp4.srt"), b"srt").expect("write");
        std::fs::write(dir.path().join("pins/clip.mp4.vtt"), b"WEBVTT\n").expect("write");
        let (_tool_dir, tool) = fake_tools(Track::Text, Some(WRITES_SIDECAR));

        // When the video is asked about.
        let subs = Subs::default();
        let status = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;

        // Then the `.srt` wins: it is the name both the tool and a reload look for first.
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".into()));
    }

    /// A fake `ffmpeg` that records its run and then blocks until a `go` file appears beside
    /// it, so an extraction stays in flight for as long as a test needs. It honours `-n` the
    /// way the real tool does: when the output is already there it refuses, exits non-zero,
    /// and writes nothing. The exit code is deliberately not 0 — the real tool's has been 0
    /// and is 239, and a fake that exits 0 would leave this suite blind to the status being
    /// read from that code instead of from the file. (What the REAL tool does is proved by
    /// the real-extraction test, not here.)
    fn blocking_ffmpeg() -> &'static str {
        "echo run >> \"$(dirname \"$0\")/ffmpeg-ran\"\nwhile [ ! -f \"$(dirname \"$0\")/go\" ]; do sleep 0.02; done\nfor last; do :; done\nif [ -f \"$last\" ]; then echo 'exists' >&2; exit 239; fi\nprintf 'late' > \"$last\"\n"
    }

    #[rstest]
    #[tokio::test]
    async fn a_second_ask_for_the_same_video_does_not_start_a_second_extraction() {
        // Given an extraction in flight for one video: the fake records each run and blocks.
        let dir = project();
        let (tool_dir, tool) = fake_tools(Track::Text, Some(blocking_ffmpeg()));
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        // The extraction is in flight once the fake has recorded its run — waited on, never
        // a clock: under load a fixed sleep ended before the spawned job had even started,
        // and the second ask below then found nothing in flight.
        wait_for(|| runs(tool_dir.path(), "ffmpeg-ran") == 1).await;

        // When the same video is asked about again while the first is still running — a
        // second view over the same de-duplicated file.
        let again = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;

        // Then the answer is running, and ffmpeg has run exactly once.
        assert_eq!(again, SubsStatus::Running);
        assert_eq!(runs(tool_dir.path(), "ffmpeg-ran"), 1);
        std::fs::write(tool_dir.path().join("go"), b"").expect("release");
        let status = settled(&subs, dir.path(), Some(&tool)).await;
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".into()));
    }

    #[rstest]
    #[tokio::test]
    async fn a_job_that_finds_no_track_never_overwrites_a_sidecar_found_while_it_ran() {
        // Given a video whose probe is held (it will find no track), asked about once so a
        // job is running, and then a `.srt` the user copied in beside it.
        let dir = project();
        let (tool_dir, tool) = fake_tools(Track::NoneHeld, Some(WRITES_SIDECAR));
        let subs = Subs::default();
        assert_eq!(
            subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
                .await,
            SubsStatus::Running
        );
        // The job runs on this thread only while the test yields, so wait on the fact that
        // it has reached its probe and is held there — the probe records its run first —
        // before the disk is changed under it.
        wait_for(|| runs(tool_dir.path(), "probe-ran") == 1).await;
        std::fs::write(
            dir.path().join("pins/clip.mp4.srt"),
            "1\n00:00:00,500 --> 00:00:02,000\nMine.\n",
        )
        .expect("write the sidecar");

        // When a reload asks about it while the job is still held, and the job then ends.
        let mid = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        std::fs::write(tool_dir.path().join("go"), b"").expect("release the probe");
        wait_for(|| tool_dir.path().join("answered").exists()).await;
        tokio::task::yield_now().await;
        let after = subs
            .status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;

        // Then the reload is told the job is still running, and once the job has ended —
        // having found no track — the next ask finds the sidecar: a job that found nothing
        // has nothing to say over a sidecar that exists.
        assert_eq!(mid, SubsStatus::Running);
        assert_eq!(after, SubsStatus::Done("pins/clip.mp4.srt".to_owned()));
        // And the file it wrote is the user's, untouched.
        let text = std::fs::read_to_string(dir.path().join("pins/clip.mp4.srt"))
            .expect("read the sidecar");
        assert!(text.contains("Mine."), "the sidecar was replaced: {text}");
    }

    #[rstest]
    #[tokio::test]
    async fn a_sidecar_copied_in_while_an_extraction_runs_is_never_replaced() {
        // Given an extraction in flight, and — while it runs — a sidecar the user copied in
        // under the extraction's own output name.
        let dir = project();
        let (tool_dir, tool) = fake_tools(Track::Text, Some(blocking_ffmpeg()));
        let subs = Subs::default();
        subs.status(&project_at(dir.path()), "pins/clip.mp4", Some(&tool))
            .await;
        // In flight: the fake has started and is now blocking on its `go` file.
        wait_for(|| runs(tool_dir.path(), "ffmpeg-ran") == 1).await;
        let hand = b"the user's own captions";
        std::fs::write(dir.path().join("pins/clip.mp4.srt"), hand).expect("hand-written sidecar");

        // When the extraction is let go and settles.
        std::fs::write(tool_dir.path().join("go"), b"").expect("release");
        let status = settled(&subs, dir.path(), Some(&tool)).await;

        // Then the hand-written file is exactly as it was — the real `-n` refuses to
        // overwrite, and the status is still done, because a sidecar is on disk either way.
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".into()));
        assert_eq!(
            std::fs::read_to_string(dir.path().join("pins/clip.mp4.srt")).expect("sidecar"),
            String::from_utf8_lossy(hand)
        );
    }

    #[rstest]
    #[case::text(r#"{"streams":[{"codec_name":"mov_text"}]}"#, Some("mov_text"))]
    #[case::bitmap(
        r#"{"streams":[{"codec_name":"hdmv_pgs_subtitle"}]}"#,
        Some("hdmv_pgs_subtitle")
    )]
    #[case::no_streams(r#"{"streams":[]}"#, None)]
    #[case::no_codec(r#"{"streams":[{"index":2}]}"#, None)]
    #[case::not_json("garbage", None)]
    fn codec_of_reads_the_first_stream(#[case] json: &str, #[case] expected: Option<&str>) {
        // Given an ffprobe reply.
        // When the first stream's codec is read.
        let codec = codec_of(json);

        // Then it is the codec name, or nothing when no stream names one.
        assert_eq!(codec.as_deref(), expected);
    }

    /// A scratch project holding the real subbed fixture at `pins/clip.mp4`.
    fn project_with_subbed_fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::copy(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../test/fixtures/six-seconds-subbed.mp4"
            ),
            dir.path().join("pins/clip.mp4"),
        )
        .expect("copy");
        dir
    }

    /// The committed extraction of the subbed fixture: what the real tool writes for it.
    const EXPECTED_SIDECAR: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../test/fixtures/six-seconds-subbed.mp4.srt"
    );

    #[rstest]
    #[tokio::test]
    async fn a_real_extraction_writes_exactly_the_fixture_sidecar() {
        // Given the real subbed fixture — a six-second clip with a two-cue text track — and
        // the real tools on the process PATH. A machine without them fails here, loudly.
        let dir = project_with_subbed_fixture();

        // When the track is extracted with the real tools.
        let status = extract(&project_at(dir.path()), "pins/clip.mp4", None).await;

        // Then it is done, and the sidecar is byte for byte the committed extraction.
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".into()));
        assert_eq!(
            std::fs::read(dir.path().join("pins/clip.mp4.srt")).expect("sidecar"),
            std::fs::read(EXPECTED_SIDECAR).expect("expected sidecar")
        );
    }

    #[rstest]
    #[tokio::test]
    async fn a_real_extraction_never_overwrites_a_sidecar_already_there() {
        // Given the real subbed fixture with a hand-written sidecar already under the
        // extraction's own output name.
        let dir = project_with_subbed_fixture();
        let hand = b"the user's own captions\n";
        std::fs::write(dir.path().join("pins/clip.mp4.srt"), hand).expect("hand-written sidecar");

        // When the extraction runs for real.
        let status = extract(&project_at(dir.path()), "pins/clip.mp4", None).await;

        // Then it is done — a sidecar is on disk either way — and the file is exactly the
        // user's: the real `-n` refuses to overwrite and exits non-zero (239 on ffmpeg 9),
        // so the status comes from the file, never from the exit code.
        assert_eq!(status, SubsStatus::Done("pins/clip.mp4.srt".into()));
        assert_eq!(
            std::fs::read(dir.path().join("pins/clip.mp4.srt")).expect("sidecar"),
            hand
        );
    }

    #[rstest]
    #[tokio::test]
    async fn a_real_file_with_no_subtitle_track_settles_none() {
        // Given the real six-second clip, which carries no subtitle stream.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir");
        std::fs::copy(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../test/fixtures/six-seconds.mp4"
            ),
            dir.path().join("pins/clip.mp4"),
        )
        .expect("copy");

        // When the extraction is asked for.
        let status = extract(&project_at(dir.path()), "pins/clip.mp4", None).await;

        // Then it is none, and nothing was written.
        assert_eq!(status, SubsStatus::None);
        assert!(!dir.path().join("pins/clip.mp4.srt").exists());
    }
}
