//! The report: what was placed, what was rejected and why, in the fixed format a script
//! can parse. `--check` and a real run print the same thing, so an agent that reads one
//! reads the other.

use std::fmt::Write as _;

use crate::time;
use crate::verify::Outcome;

/// The report as text, without a trailing newline beyond the last line.
#[must_use]
pub fn render(outcome: &Outcome) -> String {
    let total: f64 = outcome.tabs.iter().flatten().map(|c| c.end - c.start).sum();
    let mut out = String::new();
    let _ = writeln!(
        out,
        "{}: {} clips placed, {} rejected, {} tabs, {} of clip",
        outcome.episode,
        outcome.placed,
        outcome.rejected.len(),
        outcome.tab_names.len(),
        time::format(total)
    );
    for (row, name) in outcome.tabs.iter().zip(&outcome.tab_names) {
        let _ = writeln!(out, "  {name}");
        for clip in row {
            let span = clip.quote_span.map_or_else(
                || "-".to_owned(),
                |(a, b)| {
                    let mut s = String::new();
                    let _ = write!(s, "{} \u{2013} {}", time::format(a), time::format(b));
                    s
                },
            );
            let _ = writeln!(
                out,
                "    {} \u{2013} {}  {:>6}s  quote at {}  {}",
                clip.start_text,
                clip.end_text,
                format!("{:.1}", clip.end - clip.start),
                span,
                clip.source_name
            );
        }
    }
    for rejection in &outcome.rejected {
        let _ = writeln!(
            out,
            "  ! {}: clip {}: {}",
            rejection.tab, rejection.index, rejection.reason
        );
    }
    out
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use std::collections::HashMap;

    use rstest::rstest;

    use super::render;
    use crate::verify::{Facts, Outcome, Placed, Rejected};

    fn placed(
        tab: &str,
        index: usize,
        start: f64,
        end: f64,
        span: Option<(f64, f64)>,
        name: &str,
    ) -> Placed {
        Placed {
            tab: tab.to_owned(),
            index,
            source_name: name.to_owned(),
            source: name.to_owned(),
            path: std::path::PathBuf::from(name),
            start_text: crate::time::format(start),
            end_text: crate::time::format(end),
            start,
            end,
            quote: String::new(),
            quote_span: span,
            note: String::new(),
            speaker: String::new(),
            caption: String::new(),
            facts: Facts {
                duration_s: Some(end),
                width_px: 1920,
                height_px: 1080,
            },
        }
    }

    #[rstest]
    fn the_report_matches_its_format() {
        // Given one placed clip and one rejected.
        let outcome = Outcome {
            episode: "ep".to_owned(),
            tabs: vec![vec![placed(
                "Beat",
                1,
                415.72,
                440.86,
                Some((415.72, 437.1)),
                "a [id].mkv",
            )]],
            rejected: vec![Rejected {
                tab: "Beat".to_owned(),
                index: 2,
                reason: "no quote".to_owned(),
            }],
            tab_names: vec!["Beat".to_owned()],
            facts: HashMap::new(),
            placed: 1,
        };

        // When the report is rendered.
        let got = render(&outcome);

        // Then every line is in its fixed form.
        let want = "ep: 1 clips placed, 1 rejected, 1 tabs, 00:00:25,140 of clip\n  Beat\n    00:06:55,720 \u{2013} 00:07:20,860    25.1s  quote at 00:06:55,720 \u{2013} 00:07:17,100  a [id].mkv\n  ! Beat: clip 2: no quote\n";
        assert_eq!(got, want);
    }

    #[rstest]
    fn a_clip_with_no_quote_span_prints_a_dash() {
        // Given a placed clip with no quote span.
        let outcome = Outcome {
            episode: "ep".to_owned(),
            tabs: vec![vec![placed("T", 1, 0.0, 3.0, None, "x.mp4")]],
            rejected: vec![],
            tab_names: vec!["T".to_owned()],
            facts: HashMap::new(),
            placed: 1,
        };

        // When the report is rendered.
        let got = render(&outcome);

        // Then the quote column is a dash.
        assert!(got.contains("quote at -  x.mp4"), "{got}");
    }

    #[rstest]
    fn seconds_are_right_aligned_in_six_characters() {
        // Given clips of 3.0 s and 1234.5 s.
        let outcome = Outcome {
            episode: "ep".to_owned(),
            tabs: vec![vec![
                placed("T", 1, 0.0, 3.0, None, "s.mp4"),
                placed("T", 2, 0.0, 1234.5, None, "l.mp4"),
            ]],
            rejected: vec![],
            tab_names: vec!["T".to_owned()],
            facts: HashMap::new(),
            placed: 2,
        };

        // When the report is rendered.
        let got = render(&outcome);

        // Then both are six characters wide.
        assert!(got.contains("     3.0s  quote at"), "{got}");
        assert!(got.contains("  1234.5s  quote at"), "{got}");
    }
}
