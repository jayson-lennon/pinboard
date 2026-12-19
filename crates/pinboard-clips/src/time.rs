//! A transcript timestamp: `HH:MM:SS,mmm`, with a `.` accepted for the comma.
//!
//! The clip list copies these straight from the `.srt`, so they are read as the transcript
//! writes them and written back the same way — never converted by whoever writes the list.
//! Pure maths over seconds; nothing here touches a file.

use std::fmt::Write as _;

/// Seconds within a `HH:MM:SS,mmm` timestamp, or `None` for anything else. The hour part
/// is one or two digits; minutes, seconds and milliseconds are exactly two, two and three.
#[must_use]
pub fn parse(text: &str) -> Option<f64> {
    let text = text.trim();
    let (h, rest) = text.split_once(':')?;
    let (m, s) = rest.split_once(':')?;
    if h.is_empty() || h.len() > 2 || !h.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (sec, ms) = s.split_once([',', '.'])?;
    if m.len() != 2 || sec.len() != 2 || ms.len() != 3 {
        return None;
    }
    let digits = |t: &str| t.bytes().all(|b| b.is_ascii_digit());
    if !(digits(m) && digits(sec) && digits(ms)) {
        return None;
    }
    let h: f64 = h.parse().ok()?;
    let m: f64 = m.parse().ok()?;
    let sec: f64 = sec.parse().ok()?;
    let ms: f64 = ms.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + sec + ms / 1000.0)
}

/// Seconds as `HH:MM:SS,mmm`, the transcript's format. Rounds to the nearest millisecond,
/// so a time parsed from a transcript and written back is the string it came from.
#[must_use]
pub fn format(seconds: f64) -> String {
    let ms = (seconds * 1000.0).round() as i64;
    let (h, ms) = (ms / 3_600_000, ms % 3_600_000);
    let (m, ms) = (ms / 60_000, ms % 60_000);
    let (s, ms) = (ms / 1000, ms % 1000);
    let mut out = String::with_capacity(12);
    let _ = write!(out, "{h:02}:{m:02}:{s:02},{ms:03}");
    out
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;

    use super::{format, parse};

    #[rstest]
    #[case::comma("00:06:55,720", 415.72)]
    #[case::dot("00:06:55.720", 415.72)]
    #[case::zero("00:00:00,000", 0.0)]
    #[case::one_hour("01:00:00,000", 3600.0)]
    #[case::two_digit_hours("12:34:56,789", 45296.789)]
    #[case::padded("00:00:01,005", 1.005)]
    fn a_timestamp_parses_to_seconds(#[case] text: &str, #[case] seconds: f64) {
        // Given a transcript timestamp.
        // When it is parsed.
        let got = parse(text);

        // Then it is that many seconds.
        assert_eq!(got, Some(seconds));
    }

    #[rstest]
    #[case::empty("")]
    #[case::no_hours("06:55,720")]
    #[case::seconds_only("55,720")]
    #[case::short_ms("00:06:55,72")]
    #[case::long_ms("00:06:55,7200")]
    #[case::one_digit_minute("00:6:55,720")]
    #[case::letters("00:06:5a,720")]
    #[case::negative("-00:06:55,720")]
    #[case::three_digit_hours("123:00:00,000")]
    #[case::no_separator("00:06:55720")]
    #[case::bare_number("415.72")]
    #[case::colon_end("00:06:55,")]
    #[case::space("00:06: 55,720")]
    fn anything_else_is_not_a_timestamp(#[case] text: &str) {
        // Given text that is not a timestamp.
        // When it is parsed.
        let got = parse(text);

        // Then it is nothing.
        assert_eq!(got, None);
    }

    #[rstest]
    #[case::plain(415.72, "00:06:55,720")]
    #[case::zero(0.0, "00:00:00,000")]
    #[case::one_hour(3600.0, "01:00:00,000")]
    #[case::carries(59.9996, "00:01:00,000")]
    #[case::rounds_down(415.7204, "00:06:55,720")]
    #[case::rounds_up(415.7205, "00:06:55,721")]
    fn seconds_format_as_the_transcript_writes_them(#[case] seconds: f64, #[case] text: &str) {
        // Given a number of seconds.
        // When it is formatted.
        let got = format(seconds);

        // Then it is the transcript's form, to the millisecond.
        assert_eq!(got, text);
    }

    #[rstest]
    fn format_then_parse_round_trips() {
        // Given a transcript timestamp.
        let text = "00:41:12,345";

        // When it is parsed and formatted again.
        let got = format(parse(text).expect("parses"));

        // Then it is the same string.
        assert_eq!(got, text);
    }
}
