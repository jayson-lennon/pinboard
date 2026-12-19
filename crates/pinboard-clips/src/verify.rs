//! pool-body: every function here runs on the synchronous `import-clips` command line, which
//! has no request thread to keep responsive — it is a build tool, not a handler.
//! Every clip checked, in list order, and nothing placed that fails.
//!
//! The checks run in the order a reader would ask them: can I find the file, is it a video,
//! is there a transcript, do the times parse, is the quote really in that span, does the
//! clip end before the file does. The first failure is the reason; a clip is never partly
//! checked and the reason names the one thing wrong. A transcript and a probe are read once
//! per source, however many clips name it, so a bad transcript rejects each of its clips
//! with the same reason.
//!
//! A source whose file name collides with one already taken by a different file is refused
//! under the pin-name rule: two pins cannot share a name, and a disambiguating suffix would
//! be a name nobody chose.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use marked_path::{Absolute, MarkedPathBuf};
use pinboard_import::probe::probe_stream;

use crate::clips::{Clip, ClipList};
use crate::srt::{self, Transcript};
use crate::time;

/// How far past the file's end a clip may stop before it is refused.
const END_TOLERANCE_S: f64 = 0.5;

/// One clip that passed every check.
#[derive(Debug, Clone)]
pub struct Placed {
    /// The tab's name.
    pub tab: String,
    /// The clip's 1-based position in its tab.
    pub index: usize,
    /// The source's file name, for the report.
    pub source_name: String,
    /// The source as the list gave it.
    pub source: String,
    /// The resolved, absolute source path.
    pub path: PathBuf,
    /// `start` as the list gave it.
    pub start_text: String,
    /// `end` as the list gave it.
    pub end_text: String,
    /// `start` in seconds.
    pub start: f64,
    /// `end` in seconds.
    pub end: f64,
    /// The quote, as given.
    pub quote: String,
    /// The cue span the quote was found in, when a quote was given.
    pub quote_span: Option<(f64, f64)>,
    /// The presenter's reaction.
    pub note: String,
    /// Who is talking.
    pub speaker: String,
    /// The caption under the video.
    pub caption: String,
    /// What the probe said about the source.
    pub facts: Facts,
}

/// One clip that failed a check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rejected {
    /// The tab's name.
    pub tab: String,
    /// The clip's 1-based position in its tab.
    pub index: usize,
    /// Why, in the user's words.
    pub reason: String,
}

/// What the import slice learned about a source.
#[derive(Debug, Clone, Copy)]
pub struct Facts {
    /// The file's duration in seconds, when `ffprobe` reported one.
    pub duration_s: Option<f64>,
    /// The video's width in pixels.
    pub width_px: u32,
    /// The video's height in pixels.
    pub height_px: u32,
}

/// The outcome of verifying a whole list.
#[derive(Debug, Clone)]
pub struct Outcome {
    /// The episode name.
    pub episode: String,
    /// Every clip that passed, grouped by tab, in list order.
    pub tabs: Vec<Vec<Placed>>,
    /// Every clip that failed, in list order.
    pub rejected: Vec<Rejected>,
    /// The tab names, in list order.
    pub tab_names: Vec<String>,
    /// What each source's probe said, by path.
    pub facts: HashMap<PathBuf, Facts>,
    /// How many clips passed.
    pub placed: usize,
}

/// What one source yielded, read once and shared by every clip that names it. The error
/// carries the whole reason, so a bad transcript rejects each of its clips with it.
type Source = Result<(Transcript, Facts), String>;

/// Verify every clip of the list. Sources are resolved against `cwd`.
pub fn verify(list: &ClipList, cwd: &Path) -> Outcome {
    let mut sources: HashMap<PathBuf, Source> = HashMap::new();
    let mut pin_taken: HashMap<String, PathBuf> = HashMap::new();
    let mut tabs_out: Vec<Vec<Placed>> = Vec::new();
    let mut rejected = Vec::new();
    let mut facts = HashMap::new();
    let mut placed = 0;

    for tab in &list.tabs {
        let mut row = Vec::new();
        for (ci, clip) in tab.clips.iter().enumerate() {
            let index = ci + 1;
            match check(clip, cwd, &mut sources, &mut pin_taken) {
                Ok(placed_clip) => {
                    facts.insert(placed_clip.path.clone(), placed_clip.facts);
                    row.push(Placed {
                        tab: tab.name.clone(),
                        index,
                        ..placed_clip
                    });
                    placed += 1;
                }
                Err(reason) => rejected.push(Rejected {
                    tab: tab.name.clone(),
                    index,
                    reason,
                }),
            }
        }
        tabs_out.push(row);
    }
    Outcome {
        episode: list.episode.clone(),
        tabs: tabs_out,
        rejected,
        tab_names: list.tabs.iter().map(|t| t.name.clone()).collect(),
        facts,
        placed,
    }
}

/// The resolved, absolute path of a source, or the rejection.
///
/// # Errors
///
/// When the source is missing or is not a video, as the user reads it.
fn resolve(clip: &Clip, cwd: &Path) -> Result<PathBuf, String> {
    let given = PathBuf::from(&clip.source);
    let path = if given.is_absolute() {
        given
    } else {
        cwd.join(given)
    };
    if !path.is_file() {
        return Err(format!("source not found: {}", clip.source));
    }
    if !pinboard_import::is_video_file(&clip.source) {
        return Err(format!("not a video: {}", clip.source));
    }
    Ok(path)
}

/// # Errors
///
/// The first failed check, as the user reads it.
fn check(
    clip: &Clip,
    cwd: &Path,
    sources: &mut HashMap<PathBuf, Source>,
    pin_taken: &mut HashMap<String, PathBuf>,
) -> Result<Placed, String> {
    if clip.source.is_empty() {
        return Err("no source".to_owned());
    }
    let path = resolve(clip, cwd)?;
    let source_name = path
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    if pin_taken
        .get(&source_name)
        .is_some_and(|other| other != &path)
    {
        return Err(format!(
            "another source is already pinned under this name: {source_name}"
        ));
    }
    // The transcript is beside the RESOLVED source: the same path with its extension
    // replaced by `.srt`, whatever the list's relative form was.
    let srt_path = path.with_extension("srt");
    let srt_name = srt_path
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    if !sources.contains_key(&path) {
        sources.insert(path.clone(), read_source(&path, &srt_path, &srt_name));
    }
    // One lookup: the cache is either a transcript and its facts, or the reason every clip
    // of this source is rejected with.
    let cached = sources
        .get(&path)
        .and_then(|s| s.as_ref().ok())
        .ok_or_else(|| {
            sources
                .get(&path)
                .and_then(|s| s.as_ref().err())
                .cloned()
                .unwrap_or_default()
        })?;
    let (transcript, facts) = (&cached.0, cached.1);
    let (Some(start), Some(end)) = (time::parse(&clip.start), time::parse(&clip.end)) else {
        return Err(format!(
            "bad timestamp (want HH:MM:SS,mmm): start={} end={}",
            clip.start, clip.end
        ));
    };
    if end <= start {
        return Err(format!(
            "end is not after start: {} -> {}",
            clip.start, clip.end
        ));
    }
    if clip.quote.is_empty() {
        return Err("no quote".to_owned());
    }
    let Some(quote_span) = transcript.find(&clip.quote, start, end) else {
        return Err(format!(
            "quote not found between {} and {}: \"{}\"",
            time::format(start),
            time::format(end),
            clip.quote.chars().take(60).collect::<String>()
        ));
    };
    if let Some(duration) = facts.duration_s
        && end > duration + END_TOLERANCE_S
    {
        return Err(format!(
            "end {} is past the end of the file ({})",
            time::format(end),
            time::format(duration)
        ));
    }
    pin_taken.insert(source_name.clone(), path.clone());
    Ok(Placed {
        tab: String::new(),
        index: 0,
        source_name,
        source: clip.source.clone(),
        path,
        start_text: clip.start.clone(),
        end_text: clip.end.clone(),
        start,
        end,
        quote: clip.quote.clone(),
        quote_span: Some(quote_span),
        note: clip.note.clone(),
        speaker: clip.speaker.clone(),
        caption: clip.caption(),
        facts,
    })
}

/// Read a source's transcript and probe its file, once per source. Synchronous: this is a
/// build command, not a request.
/// # Errors
///
/// A missing or unusable transcript, or a probe that could not read the file.
fn read_source(path: &Path, srt_path: &Path, srt_name: &str) -> Source {
    if !srt_path.is_file() {
        return Err(format!("no transcript beside source: {srt_name}"));
    }
    let Ok(text) = std::fs::read_to_string(srt_path) else {
        return Err(format!("not a transcript: {srt_name}"));
    };
    let Ok(cues) = srt::parse(&text) else {
        return Err(format!("not a transcript: {srt_name}"));
    };
    let facts = probe_blocking(path)?;
    Ok((Transcript::new(cues), facts))
}

/// One `ffprobe` of the file, on a throwaway runtime: the import slice's probe is async
/// because a handler calls it, and this command has no runtime of its own. A probe that
/// cannot read the file refuses every clip of the source, since its length is unchecked.
/// # Errors
///
/// When the runtime cannot start, the path is not absolute, or `ffprobe` could not read
/// the file — the last refusing every clip of that source, since its length is unchecked.
fn probe_blocking(path: &Path) -> Result<Facts, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("could not start the async runtime: {e}"))?;
    let absolute =
        MarkedPathBuf::<Absolute>::new(path).map_err(|e| format!("{}: {e}", path.display()))?;
    match runtime.block_on(probe_stream(&absolute, None)) {
        Some(s) => Ok(Facts {
            duration_s: s.duration_s,
            width_px: s.width_px,
            height_px: s.height_px,
        }),
        None => Err("ffprobe could not read the file".to_owned()),
    }
}
