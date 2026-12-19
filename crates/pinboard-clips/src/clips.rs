//! The clip list: the small JSON an agent writes, read strictly.
//!
//! A list that is not a list cannot be reported clip by clip, so a structural fault — not
//! JSON, no `tabs`, a tab or clip that is not an object, a missing `episode` — refuses the
//! whole file with one message naming the field. Everything past that is per clip, in
//! [`verify`]. Unknown fields are ignored: the list is the agent's, and a note to itself
//! must not fail the build.

use std::path::PathBuf;

use serde::Deserialize;

/// The clip list, as parsed.
#[derive(Debug, Clone)]
pub struct ClipList {
    /// The episode name, which seeds the ids.
    pub episode: String,
    /// The tabs, in list order.
    pub tabs: Vec<Tab>,
}

/// One tab: a beat of the show, named.
#[derive(Debug, Clone)]
pub struct Tab {
    /// The tab's name, shown on the rail and as the title label.
    pub name: String,
    /// The clips of this tab, in list order.
    pub clips: Vec<Clip>,
}

/// One clip: a span of one source, checked by its quote.
#[derive(Debug, Clone)]
pub struct Clip {
    /// The media path as given: relative to the current directory, or absolute.
    pub source: String,
    /// `HH:MM:SS,mmm` as the list wrote it.
    pub start: String,
    /// `HH:MM:SS,mmm` as the list wrote it.
    pub end: String,
    /// The words said in the clip; the check, not the clip.
    pub quote: String,
    /// The presenter's reaction; may be empty.
    pub note: String,
    /// Who is talking; may be empty.
    pub speaker: String,
    /// A short caption for the video; empty means derive it from the file name.
    pub source_label: String,
}

#[derive(Deserialize)]
struct RawTab {
    name: Option<String>,
    clips: Option<Vec<serde_json::Value>>,
}

#[derive(Deserialize)]
struct RawClip {
    source: Option<String>,
    start: Option<String>,
    end: Option<String>,
    #[serde(default)]
    quote: Option<String>,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    speaker: Option<String>,
    #[serde(default)]
    source_label: Option<String>,
}

/// Parse the clip list. The error is the one refusal, as the user reads it.
///
/// # Errors
///
/// One [`String`] naming the first structural fault: not JSON, no `episode`, no `tabs`, a
/// tab or a clip that is not an object. Everything past those is per clip, in `verify`.
pub fn parse(text: &str) -> Result<ClipList, String> {
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|e| format!("the clip list is not JSON: {e}"))?;
    let value = value
        .as_object()
        .ok_or_else(|| "the clip list is not a JSON object".to_owned())?;
    let episode = match value.get("episode") {
        Some(serde_json::Value::String(s)) if !s.trim().is_empty() => s.trim().to_owned(),
        _ => return Err("episode: missing or empty".to_owned()),
    };
    let tabs = value
        .get("tabs")
        .and_then(|t| t.as_array())
        .ok_or_else(|| "tabs: missing or not an array".to_owned())?;
    let mut out = Vec::with_capacity(tabs.len());
    for (ti, tab) in tabs.iter().enumerate() {
        let tab: RawTab = serde_json::from_value(tab.clone())
            .map_err(|_e| format!("tabs[{ti}]: not an object"))?;
        let name = tab
            .name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| format!("Tab {}", ti + 1));
        let clips = tab.clips.unwrap_or_default();
        let mut parsed = Vec::with_capacity(clips.len());
        for (ci, clip) in clips.iter().enumerate() {
            let clip: RawClip = serde_json::from_value(clip.clone())
                .map_err(|_e| format!("tabs[{ti}].clips[{ci}]: not an object"))?;
            let text = |v: Option<String>| v.unwrap_or_default().trim().to_owned();
            parsed.push(Clip {
                source: text(clip.source),
                start: text(clip.start),
                end: text(clip.end),
                quote: text(clip.quote),
                note: text(clip.note),
                speaker: text(clip.speaker),
                source_label: text(clip.source_label),
            });
        }
        out.push(Tab {
            name: name.trim().to_owned(),
            clips: parsed,
        });
    }
    Ok(ClipList { episode, tabs: out })
}

impl Clip {
    /// The transcript beside the source: the same path with its extension replaced by
    /// `.srt`. `None` when the source is empty.
    #[must_use]
    pub fn transcript_path(&self) -> Option<PathBuf> {
        if self.source.is_empty() {
            return None;
        }
        let p = PathBuf::from(&self.source);
        Some(p.with_extension("srt"))
    }

    /// The caption under the video: `source_label` when given, else the file stem with a
    /// trailing `[youtube-id]` stripped.
    #[must_use]
    pub fn caption(&self) -> String {
        if !self.source_label.is_empty() {
            return self.source_label.clone();
        }
        let stem = PathBuf::from(&self.source)
            .file_stem()
            .map_or_else(String::new, |s| s.to_string_lossy().into_owned());
        strip_youtube_id(&stem)
    }
}

/// A trailing `[` followed by 11 YouTube-id characters and `]`, with the space before it.
fn strip_youtube_id(stem: &str) -> String {
    let trimmed = stem.trim_end();
    let Some((head, bracketed)) = trimmed.rsplit_once('[') else {
        return trimmed.to_owned();
    };
    let is_id = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let id = bracketed.strip_suffix(']').unwrap_or(bracketed);
    if id.len() == 11 && id.chars().all(is_id) {
        head.trim_end().to_owned()
    } else {
        trimmed.to_owned()
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]
    #![allow(
        clippy::indexing_slicing,
        reason = "a test reads the fixture it just built"
    )]

    use rstest::rstest;

    use super::{parse, strip_youtube_id};

    const GOOD: &str = r#"{"episode":"ep","tabs":[{"name":"Beat","clips":[{"source":"pool/a.mkv","start":"00:00:01,000","end":"00:00:02,000","quote":"hi","note":"n","speaker":"s","source_label":"lbl","extra":1}]}]}"#;

    #[rstest]
    fn a_well_formed_list_parses() {
        // Given a well-formed list with an unknown field on a clip.
        // When it is parsed.
        let list = parse(GOOD).expect("parses");

        // Then every field is read and the unknown one ignored.
        assert_eq!(list.episode, "ep");
        assert_eq!(list.tabs.len(), 1);
        assert_eq!(list.tabs[0].name, "Beat");
        let clip = &list.tabs[0].clips[0];
        assert_eq!(clip.source, "pool/a.mkv");
        assert_eq!(clip.quote, "hi");
        assert_eq!(clip.note, "n");
        assert_eq!(clip.speaker, "s");
        assert_eq!(clip.source_label, "lbl");
    }

    #[rstest]
    #[case::not_json("{not json", "the clip list is not JSON")]
    #[case::an_array("[1,2]", "the clip list is not a JSON object")]
    #[case::no_episode(r#"{"tabs":[]}"#, "episode: missing or empty")]
    #[case::empty_episode(r#"{"episode":"  ","tabs":[]}"#, "episode: missing or empty")]
    #[case::no_tabs(r#"{"episode":"e"}"#, "tabs: missing or not an array")]
    #[case::tabs_not_array(r#"{"episode":"e","tabs":{}}"#, "tabs: missing or not an array")]
    #[case::tab_not_object(r#"{"episode":"e","tabs":[3]}"#, "tabs[0]: not an object")]
    #[case::clip_not_object(
        r#"{"episode":"e","tabs":[{"clips":["x"]}]}"#,
        "tabs[0].clips[0]: not an object"
    )]
    #[case::clip_field_wrong_type(
        r#"{"episode":"e","tabs":[{"clips":[{"source":5}]}]}"#,
        "tabs[0].clips[0]: not an object"
    )]
    fn a_structural_fault_refuses_the_whole_list(#[case] text: &str, #[case] want: &str) {
        // Given a list with one structural fault.
        // When it is parsed.
        let got = parse(text);

        // Then the whole file is refused, naming the field.
        let got = got.expect_err("refused");
        assert!(got.starts_with(want), "want {want:?}…, got {got:?}");
    }

    #[rstest]
    fn a_tab_with_no_clips_and_missing_optionals_parse() {
        // Given a tab with no clips and a clip with only the required fields.
        let text = r#"{"episode":"e","tabs":[{"clips":[{"source":"a","start":"","end":""}]}]}"#;

        // When it is parsed.
        let list = parse(text).expect("parses");

        // Then the tab is named by position and the optional fields are empty.
        assert_eq!(list.tabs[0].name, "Tab 1");
        let clip = &list.tabs[0].clips[0];
        assert_eq!(
            (
                clip.quote.as_str(),
                clip.note.as_str(),
                clip.speaker.as_str(),
                clip.source_label.as_str()
            ),
            ("", "", "", "")
        );
    }

    #[rstest]
    #[case::plain("Fortune Titans [2my-NU6LuCM]", "Fortune Titans")]
    #[case::underscore_id("A talk [-NTpJs_coXo]", "A talk")]
    #[case::no_id("Just a name", "Just a name")]
    #[case::short_bracket("Name [abc]", "Name [abc]")]
    #[case::fullwidth("Altman： Risk ｜ TED [qe9QSCF-d88]", "Altman： Risk ｜ TED")]
    fn a_trailing_youtube_id_is_stripped_from_a_caption(#[case] stem: &str, #[case] want: &str) {
        // Given a file stem.
        // When its trailing id is stripped.
        let got = strip_youtube_id(stem);

        // Then only a real id goes.
        assert_eq!(got, want);
    }
}
