//! The HTTP `Range` header, parsed the way the Python server parsed it.
//!
//! The Python accepted exactly one form: `bytes=<start>-<end>`, either side optional, with
//! an open end meaning "to the end" and an absent start meaning "the last N bytes". Anything
//! else was a 416 with a JSON body — distinct from the 416 a *well-formed but unsatisfiable*
//! range gets, which carries no body and a `Content-Range: bytes */<size>` header. Both
//! shapes live here so the static slice answers the same two ways.

/// A parsed `Range` request against a resource of known length.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRange {
    /// No `Range` header: the whole resource, as a 200.
    Whole,
    /// A satisfiable range: the inclusive byte bounds, as a 206.
    Partial {
        /// The first byte, inclusive.
        start: u64,
        /// The last byte, inclusive.
        end: u64,
    },
}

/// Why a `Range` header did not become a [`ByteRange`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeError {
    /// The header is not `bytes=a-b`. The Python answered 416 with `{"error": "unsupported range"}`.
    Unsupported,
    /// The header is well-formed but asks for bytes the resource does not have. The Python
    /// answered 416 with no body and `Content-Range: bytes */<size>`.
    Unsatisfiable {
        /// The resource's length, for the `Content-Range` header the 416 carries.
        size: u64,
    },
}

impl ByteRange {
    /// Parse a `Range` header against `size`. `None` is no header at all — the whole resource.
    ///
    /// # Errors
    ///
    /// [`RangeError::Unsupported`] for a header that is not the one accepted form;
    /// [`RangeError::Unsatisfiable`] for one that is past the end. The Python's exact
    /// conditions: `start >= size` or `start > end`.
    pub fn parse(header: Option<&str>, size: u64) -> Result<Self, RangeError> {
        let Some(header) = header else {
            return Ok(Self::Whole);
        };
        let spec = header
            .trim()
            .strip_prefix("bytes=")
            .ok_or(RangeError::Unsupported)?;
        // Exactly one range: a comma is not the accepted form.
        if spec.contains(',') {
            return Err(RangeError::Unsupported);
        }
        let (start_s, end_s) = spec.split_once('-').ok_or(RangeError::Unsupported)?;
        if start_s.is_empty() && end_s.is_empty() {
            return Err(RangeError::Unsupported);
        }
        // "bytes=-N": the last N bytes.
        if start_s.is_empty() {
            let n = parse_bound(end_s)?;
            return if size == 0 {
                Err(RangeError::Unsatisfiable { size })
            } else {
                Ok(Self::Partial {
                    start: size.saturating_sub(n),
                    end: size - 1,
                })
            };
        }
        let start = parse_bound(start_s)?;
        let end = if end_s.is_empty() {
            size.saturating_sub(1)
        } else {
            parse_bound(end_s)?
        };
        if start >= size || start > end {
            return Err(RangeError::Unsatisfiable { size });
        }
        Ok(Self::Partial {
            start,
            end: end.min(size - 1),
        })
    }

    /// The number of bytes this range covers. Zero for [`ByteRange::Whole`], which has no
    /// bounds of its own — the caller knows the resource's size.
    pub fn len(&self) -> u64 {
        match *self {
            Self::Whole => 0,
            Self::Partial { start, end } => end - start + 1,
        }
    }

    /// Whether this is the whole resource (and so `len` is not its length).
    pub fn is_empty(&self) -> bool {
        matches!(self, Self::Whole)
    }

    /// The `Content-Range` header value for a 206, or `None` for a whole response.
    pub fn content_range(&self, size: u64) -> Option<String> {
        match *self {
            Self::Whole => None,
            Self::Partial { start, end } => Some(format!("bytes {start}-{end}/{size}")),
        }
    }
}

/// One bound of a range, as the Python's `int()` read it. A bound that is not a non-negative
/// integer is the unsupported form; the parse error is logged, never shown to the client.
fn parse_bound(bound: &str) -> Result<u64, RangeError> {
    bound.parse::<u64>().map_err(|error| {
        tracing::debug!(%error, bound, "Range: a bound that is not a number");
        RangeError::Unsupported
    })
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use super::{ByteRange, RangeError};

    const SIZE: u64 = 1000;

    #[rstest::rstest]
    fn no_header_is_the_whole_resource() {
        // Given no Range header.
        // When parsing against a 1000-byte resource.
        let range = ByteRange::parse(None, SIZE);

        // Then it is the whole resource.
        assert_eq!(range, Ok(ByteRange::Whole));
    }

    #[rstest::rstest]
    #[case::start_end("bytes=0-499", 0, 499)]
    #[case::open_ended("bytes=500-", 500, 999)]
    #[case::suffix("bytes=-100", 900, 999)]
    #[case::single_byte("bytes=999-999", 999, 999)]
    fn a_satisfiable_range(#[case] header: &str, #[case] start: u64, #[case] end: u64) {
        // Given a Range header the Python accepted.
        // When parsing it against a 1000-byte resource.
        let range = ByteRange::parse(Some(header), SIZE).expect("parses");

        // Then it is that partial range.
        assert_eq!(range, ByteRange::Partial { start, end });
    }

    #[rstest::rstest]
    #[case::not_bytes("items=0-1")]
    #[case::two_ranges("bytes=0-1,5-9")]
    #[case::no_dash("bytes=5")]
    #[case::both_empty("bytes=-")]
    #[case::not_a_number("bytes=a-b")]
    fn an_unsupported_header(#[case] header: &str) {
        // Given a Range header in a form the Python did not accept.
        // When parsing it.
        let range = ByteRange::parse(Some(header), SIZE);

        // Then it is the JSON-bodied 416, not the bare one.
        assert_eq!(range, Err(RangeError::Unsupported));
    }

    #[rstest::rstest]
    #[case::start_at_size("bytes=1000-")]
    #[case::start_past_size("bytes=2000-3000")]
    #[case::end_before_start("bytes=500-400")]
    fn an_unsatisfiable_range(#[case] header: &str) {
        // Given a well-formed header asking for bytes the resource does not have.
        // When parsing it.
        let range = ByteRange::parse(Some(header), SIZE);

        // Then it is the bare 416, carrying the size.
        assert_eq!(range, Err(RangeError::Unsatisfiable { size: SIZE }));
    }

    #[rstest::rstest]
    fn an_end_past_the_size_is_clamped() {
        // Given a header whose end is past the resource.
        // When parsing it.
        let range = ByteRange::parse(Some("bytes=900-5000"), SIZE).expect("parses");

        // Then the end is clamped to the last byte, as the Python's `min(end, size - 1)` did.
        assert_eq!(
            range,
            ByteRange::Partial {
                start: 900,
                end: 999
            }
        );
    }
}
