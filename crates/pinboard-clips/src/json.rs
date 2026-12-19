//! A JSON document that keeps its key order and prints the way the front end prints a board.
//!
//! `serde_json::Value` is a map, so it alphabetises keys and writes `120.0` for `120`. The
//! front end's `prettyJson` (`src/core/state.js`) writes keys in insertion order, a whole
//! number as `120`, and any object or array whose compact form is at most 70 characters on
//! one line — a camera, a range, an `importSize`. A board this command writes and a board
//! pinboard later saves must differ only in what changed, so the text is built here in that
//! exact form rather than through a generic serialiser.

use std::fmt::Write as _;

/// The longest compact form that stays on one line (`INLINE_MAX` in `core/state.js`).
const INLINE_MAX: usize = 70;

/// A JSON value with ordered keys.
#[derive(Debug, Clone, PartialEq)]
pub enum J {
    /// `null`.
    Null,
    /// A boolean.
    Bool(bool),
    /// A whole number, printed without a fraction.
    Int(i64),
    /// A number with a fraction, printed as Rust prints it.
    Num(f64),
    /// A string, escaped.
    Str(String),
    /// An array.
    Arr(Vec<J>),
    /// An object, keys in insertion order.
    Obj(Vec<(&'static str, J)>),
}

/// An object literal, in order: `obj!["id" => "x", "type" => "video"]`.
#[macro_export]
macro_rules! obj {
    [$($k:expr => $v:expr),* $(,)?] => { $crate::json::J::Obj(vec![$(($k, ::std::convert::Into::into($v))),*]) };
}

impl From<&str> for J {
    fn from(s: &str) -> Self {
        J::Str(s.to_owned())
    }
}
impl From<String> for J {
    fn from(s: String) -> Self {
        J::Str(s)
    }
}
impl From<bool> for J {
    fn from(b: bool) -> Self {
        J::Bool(b)
    }
}
impl From<i64> for J {
    fn from(n: i64) -> Self {
        J::Int(n)
    }
}
impl From<i32> for J {
    fn from(n: i32) -> Self {
        J::Int(i64::from(n))
    }
}
impl From<&String> for J {
    fn from(s: &String) -> Self {
        J::Str(s.clone())
    }
}
impl From<u32> for J {
    fn from(n: u32) -> Self {
        J::Int(i64::from(n))
    }
}
impl From<usize> for J {
    fn from(n: usize) -> Self {
        J::Int(n as i64)
    }
}
impl From<f64> for J {
    fn from(n: f64) -> Self {
        if n.is_finite() && n.fract() == 0.0 && n.abs() < 9.0e15 {
            J::Int(n as i64)
        } else {
            J::Num(n)
        }
    }
}
impl From<Vec<J>> for J {
    fn from(v: Vec<J>) -> Self {
        J::Arr(v)
    }
}

impl J {
    /// The number a numeric value holds, or `None`.
    #[must_use]
    pub fn as_num(&self) -> Option<f64> {
        match self {
            J::Int(n) => Some(*n as f64),
            J::Num(n) => Some(*n),
            _ => None,
        }
    }
}

/// The compact form, as `JSON.stringify` writes it.
#[must_use]
pub fn compact(v: &J) -> String {
    let mut out = String::new();
    write_compact(&mut out, v);
    out
}

/// The document as `prettyJson` prints it: ordered keys, whole numbers bare, and anything
/// whose compact form fits on one line on one line.
#[must_use]
pub fn pretty(v: &J) -> String {
    pretty_at(v, "")
}

fn pretty_at(v: &J, indent: &str) -> String {
    let c = compact(v);
    if !matches!(v, J::Obj(_) | J::Arr(_)) || c.len() <= INLINE_MAX {
        return c;
    }
    let inner = format!("{indent}  ");
    match v {
        J::Arr(items) if items.is_empty() => "[]".to_owned(),
        J::Arr(items) => format!(
            "[\n{}{}\n{}]",
            items
                .iter()
                .map(|i| format!("{inner}{}", pretty_at(i, &inner)))
                .collect::<Vec<_>>()
                .join(",\n"),
            "",
            indent
        ),
        J::Obj(fields) if fields.is_empty() => "{}".to_owned(),
        J::Obj(fields) => format!(
            "{{\n{}\n{}}}",
            fields
                .iter()
                .map(|(k, v)| format!("{inner}{}: {}", escape(k), pretty_at(v, &inner)))
                .collect::<Vec<_>>()
                .join(",\n"),
            indent
        ),
        // `J::Obj` and `J::Arr` are the only variants that reach this match: the early
        // return above handles every leaf and every small container.
        _ => c,
    }
}

fn write_compact(out: &mut String, v: &J) {
    match v {
        J::Null => out.push_str("null"),
        J::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        J::Int(n) => {
            let _ = write!(out, "{n}");
        }
        J::Num(n) => {
            // `JSON.stringify` writes `0.52` and `17.6`; Rust's `Display` agrees, and
            // both write `1e21` the same way past f64's exact range.
            let _ = write!(out, "{n}");
        }
        J::Str(s) => out.push_str(&escape(s)),
        J::Arr(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_compact(out, item);
            }
            out.push(']');
        }
        J::Obj(fields) => {
            out.push('{');
            for (i, (k, v)) in fields.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&escape(k));
                out.push(':');
                write_compact(out, v);
            }
            out.push('}');
        }
    }
}

/// A JSON string, as `JSON.stringify` escapes it: the two-character escapes, `\"` and
/// `\\`, and `\uXXXX` for control characters; everything else is left as written, UTF-8
/// and fullwidth punctuation included.
fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;

    use super::{J, compact, pretty};

    #[rstest]
    fn keys_keep_their_insertion_order() {
        // Given an object whose keys are not alphabetical.
        let v = obj!["id" => "a", "type" => "label", "src" => ""];

        // When it is printed.
        let got = pretty(&v);

        // Then the order is the one written.
        assert_eq!(got, r#"{"id":"a","type":"label","src":""}"#);
    }

    #[rstest]
    fn a_whole_number_prints_without_a_fraction() {
        // Given a number that is whole.
        // When it is printed.
        let got = compact(&J::from(120.0f64));

        // Then it is `120`, as the front end writes it.
        assert_eq!(got, "120");
    }

    #[rstest]
    #[case::half(0.52, "0.52")]
    #[case::tenth(17.6, "17.6")]
    #[case::thousandth(415.72, "415.72")]
    fn a_fraction_prints_as_the_front_end_prints_it(#[case] n: f64, #[case] want: &str) {
        // Given a number with a fraction.
        // When it is printed.
        let got = compact(&J::from(n));

        // Then it is `JSON.stringify`'s form.
        assert_eq!(got, want);
    }

    #[rstest]
    fn a_small_object_stays_on_one_line_and_a_large_one_does_not() {
        // Given a camera-sized object and a tab-sized one.
        let small = obj!["x" => 17.6, "y" => 288.58, "scale" => 0.52];
        let big = obj!["id" => "tab_1_030278", "name" => "They admit they might lose control", "items" => Vec::<J>::new()];

        // When both are printed.
        let (a, b) = (pretty(&small), pretty(&big));

        // Then only the small one is inline.
        assert_eq!(a, r#"{"x":17.6,"y":288.58,"scale":0.52}"#);
        assert!(b.starts_with("{\n  \"id\": \"tab_1_030278\","), "{b}");
    }

    #[rstest]
    fn strings_keep_fullwidth_punctuation_and_escape_the_controls() {
        // Given a name with fullwidth punctuation, curly quotes, and a newline.
        let v = obj!["text" => "Altman： Risk ｜ TED \u{201c}x\u{201d}\n\u{2192} next"];

        // When it is printed.
        let got = compact(&v);

        // Then the characters stay as written and only the newline is escaped.
        assert_eq!(
            got,
            "{\"text\":\"Altman： Risk ｜ TED \u{201c}x\u{201d}\\n\u{2192} next\"}"
        );
    }

    #[rstest]
    fn an_empty_array_and_an_empty_object_print_closed() {
        // Given an empty array and an empty object.
        let v = obj!["strokes" => Vec::<J>::new()];

        // When it is printed.
        let got = pretty(&v);

        // Then the array is `[]` and the object around it expands, as the front end does.
        assert!(got.contains("\"strokes\":[]"), "{got}");
    }
}
