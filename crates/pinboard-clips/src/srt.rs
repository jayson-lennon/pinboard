//! A transcript read for matching: the cues of an `.srt`, flattened to one normalised
//! string with a per-character index back into the cue each character came from.
//!
//! A quote is copied from a transcript by a reader, who may copy it across a line break
//! inside a cue, type a curly apostrophe where the file has a straight one, or drop a
//! full stop. Matching is therefore on normalised text — lower-case, punctuation and
//! whitespace collapsed — never on the file's own characters, so a quote that *reads* the
//! same matches and one that *says* something else does not.
//!
//! The parser is as tolerant as the player's (`src/items/video/subs.js`): CRLF, a missing
//! final newline, a UTF-8 BOM, HTML-ish tags and `{\an8}` blocks. One thing it refuses: a
//! file with no `-->` timing line is not a transcript at all, and saying so beats matching
//! nothing in it.

use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;

use crate::time;

/// One cue of a transcript.
#[derive(Debug, Clone, PartialEq)]
pub struct Cue {
    /// When the cue starts, in seconds.
    pub start: f64,
    /// When it ends, in seconds.
    pub end: f64,
    /// The cue's text: its lines joined with a space, tags stripped.
    pub text: String,
}

/// A transcript, flattened for matching.
#[derive(Debug, Clone)]
pub struct Transcript {
    /// The cues, in file order.
    cues: Vec<Cue>,
    /// Every cue's normalised text, joined with single spaces.
    text: String,
    /// For each byte of `text`, the start time of the cue it came from.
    times: Vec<f64>,
    /// Cue start time → cue index, to find the cue a match's first character sits in.
    by_start: HashMap<u64, usize>,
}

impl Transcript {
    /// The cues, in file order.
    #[must_use]
    pub fn cues(&self) -> &[Cue] {
        &self.cues
    }
}

/// A file with no `-->` timing line: not a transcript at all, but a video or a transcript
/// in some other format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NotATranscript;

impl std::fmt::Display for NotATranscript {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("no cue timing lines")
    }
}

impl std::error::Error for NotATranscript {}

/// The regexes, compiled once. Each is a literal that compiles; a `None` here would mean
/// the source was edited into a bad pattern, and the matcher then finds nothing rather
/// than panicking on a user's machine.
macro_rules! literal {
    ($pattern:expr) => {
        Regex::new($pattern).ok()
    };
}

/// A compiled literal pattern, or a never-matching one when it did not compile.
fn compiled(pattern: &'static LazyLock<Option<Regex>>) -> &'static Regex {
    // A pattern no input can match: a start that is never followed by anything, written
    // with an empty character class so the regex crate accepts it.
    #[expect(
        clippy::expect_used,
        reason = "a literal pattern that compiles by inspection, in a static initialiser"
    )]
    static NEVER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[^\s\S]").expect("an empty class is a valid pattern"));
    pattern.as_ref().unwrap_or(&NEVER)
}

/// An HTML-ish tag: `<i>`, `<font color>`, `<br/>`.
static TAG: LazyLock<Option<Regex>> = LazyLock::new(|| literal!(r"<[^>]+>"));
/// An SSA/ASS override block: `{\an8}`.
static ASS_BLOCK: LazyLock<Option<Regex>> = LazyLock::new(|| literal!(r"\{\\[^}]*\}"));
/// Every character the matcher does not keep.
static NON_WORD: LazyLock<Option<Regex>> = LazyLock::new(|| literal!(r"[^a-z0-9' ]+"));
/// A run of whitespace.
static SPACE: LazyLock<Option<Regex>> = LazyLock::new(|| literal!(r"\s+"));
/// A blank line, which separates cues.
static BLANK: LazyLock<Option<Regex>> = LazyLock::new(|| literal!(r"\n\s*\n"));

/// Parse an `.srt` file's text into cues. `Err` when the text has no `-->` line, which is
/// what a video or a transcript of a different format looks like.
///
/// # Errors
///
/// [`NotATranscript`] when the text contains no `-->` timing line.
pub fn parse(text: &str) -> Result<Vec<Cue>, NotATranscript> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if !text.contains("-->") {
        return Err(NotATranscript);
    }
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = Vec::new();
    for block in compiled(&BLANK).split(text.trim()) {
        let lines: Vec<&str> = block.split('\n').filter(|l| !l.trim().is_empty()).collect();
        let Some(timing) = lines.iter().position(|l| l.contains("-->")) else {
            continue;
        };
        let Some(line) = lines.get(timing) else {
            continue;
        };
        let Some((a, b)) = line.split_once("-->") else {
            continue;
        };
        // The end side may carry region settings (`X1:0 Y1:0`); the time is its first word.
        let b = b.split_whitespace().next().unwrap_or(b);
        let (Some(start), Some(end)) = (time::parse(a), time::parse(b)) else {
            continue;
        };
        let body = lines
            .iter()
            .skip(timing + 1)
            .map(|l| l.trim())
            .collect::<Vec<_>>()
            .join(" ");
        let untagged = compiled(&TAG).replace_all(&body, "");
        let body = compiled(&ASS_BLOCK).replace_all(&untagged, "");
        if body.trim().is_empty() {
            continue;
        }
        cues.push(Cue {
            start,
            end,
            text: body.into_owned(),
        });
    }
    Ok(cues)
}

/// Text as the matcher sees it: curly quotes folded to straight, dashes to spaces,
/// lower-cased, every other non-word character to a space, whitespace collapsed and
/// trimmed.
#[must_use]
pub fn normalise(s: &str) -> String {
    let s = s
        .replace(['\u{2019}', '\u{2018}'], "'")
        .replace(['\u{201c}', '\u{201d}'], "\"")
        .replace(['\u{2014}', '\u{2013}'], " ");
    let lower = s.to_lowercase();
    let stripped = compiled(&NON_WORD).replace_all(&lower, " ");
    compiled(&SPACE)
        .replace_all(&stripped, " ")
        .trim()
        .to_owned()
}

impl Transcript {
    /// Flatten cues into the matching form.
    #[must_use]
    pub fn new(cues: Vec<Cue>) -> Self {
        let mut text = String::new();
        let mut times = Vec::new();
        let mut by_start = HashMap::new();
        for (i, cue) in cues.iter().enumerate() {
            let t = normalise(&cue.text);
            if t.is_empty() {
                continue;
            }
            if !text.is_empty() {
                text.push(' ');
                times.push(cue.start);
            }
            text.push_str(&t);
            times.extend(std::iter::repeat_n(cue.start, t.len()));
            by_start.insert(cue.start.to_bits(), i);
        }
        Self {
            cues,
            text,
            times,
            by_start,
        }
    }

    /// The cue span of the first occurrence of `quote` wholly inside `[lo, hi]`: its first
    /// character in a cue that starts at or after `lo`, its last in a cue that ends at or
    /// before `hi`. `None` when there is none. This is a CHECK, not the clip: the clip is
    /// the list's own `start` and `end`, and this only says whether the quote really is
    /// inside it. An occurrence counts only on word boundaries.
    #[must_use]
    pub fn find(&self, quote: &str, lo: f64, hi: f64) -> Option<(f64, f64)> {
        let q = normalise(quote);
        if q.is_empty() {
            return None;
        }
        let bytes = self.text.as_bytes();
        let qb = q.as_bytes();
        let mut pos = 0;
        while let Some(i) = find_from(bytes, qb, pos) {
            pos = i + 1;
            let last = i + qb.len() - 1;
            let before_ok = i == 0 || bytes.get(i - 1) == Some(&b' ');
            let after_ok = bytes.get(last + 1).is_none_or(|b| *b == b' ');
            if !(before_ok && after_ok) {
                continue;
            }
            let c0 = self.times.get(i).and_then(|t| self.cue_at(*t))?;
            let c1 = self.times.get(last).and_then(|t| self.cue_at(*t))?;
            if c0.start >= lo - 1e-6 && c1.end <= hi + 1e-6 {
                return Some((c0.start, c1.end));
            }
        }
        None
    }

    fn cue_at(&self, start: f64) -> Option<&Cue> {
        self.by_start
            .get(&start.to_bits())
            .and_then(|&i| self.cues.get(i))
    }
}

/// `haystack.windows(n).position(|w| w == needle)` from `from`, on bytes: the normalised
/// text is ASCII apart from letters outside `a-z`, which the normaliser has already
/// replaced, so a byte search never splits a character.
fn find_from(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    let windows = haystack
        .get(from..)?
        .windows(needle.len())
        .collect::<Vec<_>>();
    if needle.is_empty() {
        return None;
    }
    windows.iter().position(|w| *w == needle).map(|i| i + from)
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

    use super::{Transcript, normalise, parse};

    const SRT: &str = "1\n00:00:01,000 --> 00:00:03,500\n<i>Hello</i> there,\nfriend.\n\n2\n00:00:04,000 --> 00:00:06,000\nA \u{2019}curly\u{2019} one \u{2014} with a dash.\n\n3\n00:00:07,000 --> 00:00:09,000\nThe end.\n";

    #[rstest]
    fn a_transcript_parses_into_cues_with_tags_stripped_and_lines_joined() {
        // Given an .srt with a tag and a two-line cue.
        // When it is parsed.
        let cues = parse(SRT).expect("cues");

        // Then each cue carries its times and its lines joined with a space.
        assert_eq!(cues.len(), 3);
        assert_eq!(cues[0].start, 1.0);
        assert_eq!(cues[0].end, 3.5);
        assert_eq!(cues[0].text, "Hello there, friend.");
        assert_eq!(
            cues[1].text,
            "A \u{2019}curly\u{2019} one \u{2014} with a dash."
        );
    }

    #[rstest]
    #[case::empty("")]
    #[case::no_timing("just some words")]
    #[case::video_bytes("00 00 00 20 66 74 79 70")]
    fn a_file_with_no_timing_line_is_not_a_transcript(#[case] text: &str) {
        // Given text with no cue timing.
        // When it is parsed.
        let got = parse(text);

        // Then it is refused as not a transcript, never zero cues silently.
        assert!(got.is_err());
    }

    #[rstest]
    #[case::crlf("1\r\n00:00:01,000 --> 00:00:02,000\r\nHi.\r\n")]
    #[case::bom("\u{feff}1\n00:00:01,000 --> 00:00:02,000\nHi.\n")]
    #[case::no_final_newline("1\n00:00:01,000 --> 00:00:02,000\nHi.")]
    #[case::region("1\n00:00:01,000 --> 00:00:02,000 X1:0 X2:100\nHi.\n")]
    #[case::ass_block("1\n00:00:01,000 --> 00:00:02,000\n{\\an8}Hi.\n")]
    fn the_tolerances_a_real_srt_needs(#[case] text: &str) {
        // Given an .srt in one of the shapes a real file takes.
        // When it is parsed.
        let cues = parse(text).expect("cues");

        // Then the one cue is read.
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "Hi.");
    }

    #[rstest]
    fn a_cue_with_an_unreadable_time_or_no_text_is_dropped() {
        // Given an .srt with a bad time and an empty body.
        let text = "1\n00:00:0X,000 --> 00:00:02,000\nBad.\n\n2\n00:00:03,000 --> 00:00:04,000\n\n\n3\n00:00:05,000 --> 00:00:06,000\nGood.\n";

        // When it is parsed.
        let cues = parse(text).expect("cues");

        // Then only the good cue remains.
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "Good.");
    }

    #[rstest]
    #[case::case_and_punctuation("Hello, There!", "hello there")]
    #[case::curly_quotes("\u{2019}curly\u{2019} \u{201c}double\u{201d}", "'curly' double")]
    #[case::dashes("one \u{2014} two \u{2013} three", "one two three")]
    #[case::whitespace("  a\n\tb  ", "a b")]
    #[case::keeps_apostrophe("don't", "don't")]
    #[case::strips_other_symbols("10% \u{2014} risk", "10 risk")]
    fn text_normalises_for_matching(#[case] raw: &str, #[case] want: &str) {
        // Given raw text.
        // When it is normalised.
        let got = normalise(raw);

        // Then it is the matcher's form.
        assert_eq!(got, want);
    }

    #[rstest]
    fn a_quote_across_a_cue_line_break_matches() {
        // Given a transcript whose first cue spans two lines.
        let t = Transcript::new(parse(SRT).expect("cues"));

        // When a quote copied across the break is looked for inside the first cue.
        let got = t.find("hello there friend", 1.0, 3.5);

        // Then it is found, at that cue's span.
        assert_eq!(got, Some((1.0, 3.5)));
    }

    #[rstest]
    fn a_quote_with_a_curly_apostrophe_matches_a_straight_one() {
        // Given a transcript with a curly apostrophe.
        let t = Transcript::new(parse(SRT).expect("cues"));

        // When the same words are quoted with a straight one.
        let got = t.find("a 'curly' one with a dash", 4.0, 6.0);

        // Then it is found.
        assert_eq!(got, Some((4.0, 6.0)));
    }

    #[rstest]
    fn a_quote_outside_the_clip_is_not_found() {
        // Given a transcript.
        let t = Transcript::new(parse(SRT).expect("cues"));

        // When the quote is in the transcript but the clip is elsewhere.
        let got = t.find("the end", 0.0, 3.0);

        // Then it is not found in the clip.
        assert_eq!(got, None);
    }

    #[rstest]
    fn a_partial_word_is_not_a_match() {
        // Given a transcript.
        let t = Transcript::new(parse(SRT).expect("cues"));

        // When the quote is a fragment of a word.
        let got = t.find("ello", 0.0, 10.0);

        // Then it does not count.
        assert_eq!(got, None);
    }

    #[rstest]
    fn a_quote_spanning_two_cues_matches_when_the_clip_covers_both() {
        // Given a transcript.
        let t = Transcript::new(parse(SRT).expect("cues"));

        // When the quote runs from one cue into the next.
        let got = t.find("friend a 'curly' one", 1.0, 6.0);

        // Then the span is the first cue's start to the second cue's end.
        assert_eq!(got, Some((1.0, 6.0)));
    }

    #[rstest]
    fn a_quote_spanning_two_cues_is_refused_when_the_clip_cuts_the_second() {
        // Given a transcript.
        let t = Transcript::new(parse(SRT).expect("cues"));

        // When the clip ends inside the second cue.
        let got = t.find("friend a 'curly' one", 1.0, 5.0);

        // Then it is not wholly inside the clip.
        assert_eq!(got, None);
    }

    #[rstest]
    fn the_first_occurrence_inside_the_clip_wins() {
        // Given a transcript that says the same thing twice.
        let text = "1\n00:00:01,000 --> 00:00:02,000\nsame words\n\n2\n00:00:10,000 --> 00:00:11,000\nsame words\n";
        let t = Transcript::new(parse(text).expect("cues"));

        // When the quote is looked for in the second clip.
        let got = t.find("same words", 9.0, 12.0);

        // Then the match is the second occurrence, the one inside the clip.
        assert_eq!(got, Some((10.0, 11.0)));
    }
}
