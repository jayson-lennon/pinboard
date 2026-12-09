//! The frame rate of an imported video, read with `ffprobe`.
//!
//! The front end steps a video one frame with `,` and `.`, and a frame is `1/fps` seconds —
//! a number only the file knows. The server is the one side that can run a tool over the
//! file, so it asks `ffprobe` once, at import, and the reply carries the rate.
//!
//! Nothing here is required. A machine without `ffprobe`, a stream `ffprobe` cannot read, or
//! a probe that hangs all end the same way: one warning and no rate, and the import succeeds
//! exactly as it would have. The player steps a thirtieth of a second when the rate is
//! unknown; a missing tool must never cost the user a video.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Output;
use std::time::Duration;

use marked_path::MarkedPathAccess as _;
use tracing::instrument;

/// How long `ffprobe` may run before it is killed. A metadata probe on a local file is
/// milliseconds; a broken file can make it hang, and a request must never wait on that.
const FFMETADATA_TIMEOUT: Duration = Duration::from_secs(10);

/// The frame rate of a video, in frames per second.
///
/// A newtype because the number crosses two boundaries — the `/import` reply and the item
/// record — where a bare `f64` could be read as a duration, a byte count, or a mark.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FrameRate(f64);

impl FrameRate {
    /// The rate in frames per second, for the reply.
    pub fn per_second(self) -> f64 {
        self.0
    }
}

/// What one `ffprobe` call learns about a video file beyond its rate: the facts the
/// thumbnail sheet needs, read in the same pass so the file is probed once per import.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VideoStream {
    /// The stream's frame rate, when it has one.
    pub rate: Option<FrameRate>,
    /// The file's duration in seconds, when `ffprobe` reports one.
    pub duration_s: Option<f64>,
    /// The video stream's width in pixels.
    pub width_px: u32,
    /// The video stream's height in pixels.
    pub height_px: u32,
}

/// A positive dimension `ffprobe` reports as a string of digits; anything else is zero.
fn dimension(field: Option<&serde_json::Value>) -> u32 {
    field
        .and_then(serde_json::Value::as_str)
        .and_then(|raw| raw.parse::<u32>().ok())
        .unwrap_or(0)
}

/// A positive, finite duration `ffprobe` reports, in seconds; anything else is `None`.
fn duration_of(field: Option<&serde_json::Value>) -> Option<f64> {
    field
        .and_then(serde_json::Value::as_str)
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
}

/// Parse an `ffprobe` rate: a `"numerator/denominator"` fraction such as `"30000/1001"`.
///
/// `Some` only for a positive, finite rate. `ffprobe` reports `"0/0"` for a stream with no
/// frame rate (a still image in a video container, say), and a zero denominator or a
/// non-numeric string is the same answer: there is no rate.
pub fn parse_rate(raw: &str) -> Option<FrameRate> {
    let (num, den) = raw.split_once('/')?;
    let rate = num.trim().parse::<f64>().ok()? / den.trim().parse::<f64>().ok()?;
    (rate.is_finite() && rate > 0.0).then_some(FrameRate(rate))
}

/// Read the frame rate out of `ffprobe`'s JSON, preferring the average over the base rate.
///
/// `avg_frame_rate` is what a variable-rate stream actually plays at; `r_frame_rate` is the
/// container's nominal rate and the fallback when the average is `"0/0"`. A reply with no
/// video stream, or JSON of another shape, is no rate.
#[cfg(test)]
fn rate_from_probe(json: &str) -> Option<FrameRate> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let stream = value.get("streams")?.as_array()?.first()?;
    let field = |name: &str| stream.get(name)?.as_str().and_then(parse_rate);
    field("avg_frame_rate").or_else(|| field("r_frame_rate"))
}

/// The path list `which_in` searches: the caller's, or the process `PATH` for `None`.
///
/// This is deliberately not `which_in`'s own `None`: that means an EMPTY list (only the cwd is
/// searched), and passing it for production made every real import run without `ffprobe` while
/// the tests — which always inject a directory — stayed green. Owned, because the caller holds
/// it across the lookup.
fn search_path_for(search_path: Option<&OsStr>) -> Option<OsString> {
    search_path.map_or_else(
        || std::env::var_os("PATH"),
        |path| Some(path.to_os_string()),
    )
}

/// Read the whole video stream out of `ffprobe`'s JSON: its rate, the file's duration, and
/// its pixel size. A reply with no video stream, or JSON of another shape, is no stream.
pub fn stream_from_probe(json: &str) -> Option<VideoStream> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let stream = value.get("streams")?.as_array()?.first()?;
    let rate = |name: &str| stream.get(name)?.as_str().and_then(parse_rate);
    Some(VideoStream {
        rate: rate("avg_frame_rate").or_else(|| rate("r_frame_rate")),
        duration_s: duration_of(value.get("format").and_then(|f| f.get("duration"))),
        width_px: dimension(stream.get("width")),
        height_px: dimension(stream.get("height")),
    })
}

/// Ask `ffprobe` everything one import needs of a video: its rate, its duration, its size.
///
/// Every failure is `None` with one warning, exactly as [`probe_fps`]. The fields asked for
/// are a superset of that probe's, so one call serves both the frame rate on the reply and
/// the geometry of the thumbnail sheet.
#[instrument(level = "debug", skip_all, fields(file = %file.to_string_lossy()))]
pub async fn probe_stream(
    file: &marked_path::MarkedPathBuf<marked_path::Absolute>,
    search_path: Option<&OsStr>,
) -> Option<VideoStream> {
    let bin = find_ffprobe(search_path)?;
    let before = std::time::Instant::now();
    let output = run_ffprobe(&bin, file).await?;
    let elapsed_ms = before.elapsed().as_millis() as u64;
    if !output.status.success() {
        tracing::warn!(code = ?output.status.code(), "ffprobe failed; video imported without a frame rate");
        return None;
    }
    stream_from_probe(&String::from_utf8_lossy(&output.stdout))
        .inspect(|stream| {
            tracing::debug!(
                fps = stream.rate.map(FrameRate::per_second),
                duration_s = stream.duration_s,
                width = stream.width_px,
                height = stream.height_px,
                elapsed_ms,
                "ffprobe read the stream",
            );
        })
        .or_else(|| {
            tracing::warn!("ffprobe reported no video stream; video imported without one");
            None
        })
}

/// Resolve `ffprobe` on `search_path`, warning once when it is not there.
fn find_ffprobe(search_path: Option<&OsStr>) -> Option<PathBuf> {
    match which::which_in("ffprobe", search_path_for(search_path), "/") {
        Ok(bin) => Some(bin),
        // "Not found" is the ordinary case on a machine without ffmpeg — the empty search
        // path of a test is the same answer — and it is why this returns Option, not Result.
        Err(
            which::Error::CannotFindBinaryPath | which::Error::CannotGetCurrentDirAndPathListEmpty,
        ) => {
            tracing::warn!("ffprobe not found; video imported without a frame rate");
            None
        }
        Err(error) => {
            tracing::warn!(%error, "ffprobe lookup failed; video imported without a frame rate");
            None
        }
    }
}

/// Run `ffprobe` for the stream's rate, size and the file's duration, under the probe timeout.
async fn run_ffprobe(
    bin: &Path,
    file: &marked_path::MarkedPathBuf<marked_path::Absolute>,
) -> Option<Output> {
    let cmd = tokio::process::Command::new(bin)
        .arg("-v")
        .arg("error")
        .arg("-select_streams")
        .arg("v:0")
        .arg("-show_entries")
        .arg("stream=avg_frame_rate,r_frame_rate,width,height:format=duration")
        .arg("-of")
        .arg("json")
        .arg(file.as_path())
        .kill_on_drop(true)
        .output();
    match tokio::time::timeout(FFMETADATA_TIMEOUT, cmd).await {
        Ok(Ok(output)) => Some(output),
        Ok(Err(error)) => {
            tracing::warn!(%error, "could not start ffprobe; video imported without a frame rate");
            None
        }
        Err(_) => {
            tracing::warn!("ffprobe timed out; video imported without a frame rate");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;

    use super::{FrameRate, parse_rate, rate_from_probe, search_path_for, stream_from_probe};

    fn rate(raw: &str) -> Option<f64> {
        parse_rate(raw).map(FrameRate::per_second)
    }

    #[rstest]
    #[test]
    fn search_path_for_resolves_none_to_the_process_path() {
        // Given no injected search path — what production passes.
        // When it is resolved for the lookup.
        let resolved = search_path_for(None);

        // Then it is the process PATH, never an empty list: `which_in`'s own None searches
        // only the cwd, and passing that through made every real import run without ffprobe.
        assert_eq!(resolved, std::env::var_os("PATH"));
        assert!(resolved.is_some_and(|path| !path.is_empty()));
    }

    #[rstest]
    #[test]
    fn search_path_for_passes_an_injected_path_through() {
        // Given a test's injected directory holding a fake ffprobe.
        // When it is resolved for the lookup.
        let resolved = search_path_for(Some(std::ffi::OsStr::new("/opt/fake/bin")));

        // Then it is that directory, and the process PATH is not consulted.
        assert_eq!(
            resolved.as_deref(),
            Some(std::ffi::OsStr::new("/opt/fake/bin"))
        );
    }

    #[rstest]
    #[case("30000/1001", 29.97)]
    #[case("25/1", 25.0)]
    #[case("24/1", 24.0)]
    #[case(" 30 / 2 ", 15.0)]
    fn parse_rate_reads_a_fraction(#[case] raw: &str, #[case] expected: f64) {
        // Given an ffprobe fraction.
        // When parsing it.
        let parsed = rate(raw);

        // Then it is the quotient.
        assert!((parsed.expect("a rate") - expected).abs() < 0.01);
    }

    #[rstest]
    #[case("0/0")]
    #[case("25/0")]
    #[case("abc/1")]
    #[case("25")]
    #[case("")]
    #[case("-25/1")]
    fn parse_rate_refuses_what_is_not_a_rate(#[case] raw: &str) {
        // Given a string that names no positive finite rate.
        // When parsing it.
        let parsed = rate(raw);

        // Then there is no rate.
        assert!(parsed.is_none());
    }

    #[rstest]
    #[test]
    fn rate_from_probe_prefers_the_average_rate() {
        // Given a probe reply whose average and base rates differ.
        let json = r#"{"streams":[{"avg_frame_rate":"30000/1001","r_frame_rate":"600/1"}]}"#;

        // When reading the rate.
        let rate = rate_from_probe(json);

        // Then it is the average.
        assert!((rate.expect("a rate").per_second() - 29.97).abs() < 0.01);
    }

    #[rstest]
    #[test]
    fn rate_from_probe_falls_back_to_the_base_rate() {
        // Given a probe reply whose average rate is unknown.
        let json = r#"{"streams":[{"avg_frame_rate":"0/0","r_frame_rate":"25/1"}]}"#;

        // When reading the rate.
        let rate = rate_from_probe(json);

        // Then it is the base rate.
        assert_eq!(rate.map(FrameRate::per_second), Some(25.0));
    }

    #[rstest]
    #[test]
    fn rate_from_probe_reads_no_rate_from_a_reply_without_a_stream() {
        // Given a probe reply with no video stream.
        let json = r#"{"streams":[]}"#;

        // When reading the rate.
        let rate = rate_from_probe(json);

        // Then there is no rate.
        assert!(rate.is_none());
    }

    #[rstest]
    #[test]
    fn stream_from_probe_reads_duration_and_size_beside_the_rate() {
        // Given a probe reply carrying the rate, the pixel size and the file's duration.
        let json = r#"{"streams":[{"avg_frame_rate":"25/1","r_frame_rate":"25/1","width":"1080","height":"1920"}],"format":{"duration":"6.000000"}}"#;

        // When the stream is read.
        let stream = stream_from_probe(json).expect("a stream");

        // Then all three are there, so one call serves the rate and the sheet's geometry.
        assert_eq!(stream.rate.map(FrameRate::per_second), Some(25.0));
        assert_eq!(stream.width_px, 1080);
        assert_eq!(stream.height_px, 1920);
        assert_eq!(stream.duration_s, Some(6.0));
    }

    #[rstest]
    #[test]
    fn stream_from_probe_tolerates_a_reply_without_duration_or_size() {
        // Given a probe reply with only the rate — the shape the fake in the integration
        // tests answers, and what an odd container may report.
        let json = r#"{"streams":[{"avg_frame_rate":"30000/1001","r_frame_rate":"600/1"}]}"#;

        // When the stream is read.
        let stream = stream_from_probe(json).expect("a stream");

        // Then the rate is there and the rest is unknown rather than an error.
        let rate = stream.rate.expect("a rate").per_second();
        assert!((rate - 29.97).abs() < 0.01);
        assert_eq!((stream.width_px, stream.height_px), (0, 0));
        assert_eq!(stream.duration_s, None);
    }
}
