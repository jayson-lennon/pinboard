//! Undoing SingleFile's escaping in classic inline script bodies.
//!
//! The CLI's serializer escapes every `</` in a classic script's text as `<\/`, which is
//! legal in a string or a comment but breaks a regex literal that ends in `<`:
//! `s.replace(/</g, '&lt;')` is written as `s.replace(/<\/g, '&lt;')`, the regex never
//! closes, and the saved page parses to nothing. The escaping is not script-specific — the
//! same serializer escapes `<style>` and `<textarea>` — but only a classic script body is
//! JavaScript that is meant to run, so only that is repaired here. A `type="module"` body, a
//! JSON block, or anything with a `src` passes through byte for byte: the CLI did not
//! escape those, and unescaping one would corrupt an author's literal `<\/`.
//!
//! The repair is a textual function of the page alone: no browser, no network. It scans the
//! markup the way a browser would when locating raw-text elements — comments, quoted
//! attributes, and `<style>`/`<textarea>`/`<title>` bodies cannot contain the `<script>` it
//! is looking for — and copies every span it does not rewrite verbatim.
//!
//! `<\/script` keeps its backslash: the literal `</script` would end the element mid-body.

use std::borrow::Cow;

/// The JS MIME types an empty or absent `type` stands for: an inline script of one of these
/// is classic, everything else (module, a JSON block, a template) is left alone.
const CLASSIC_TYPES: &[&str] = &[
    "application/ecmascript",
    "application/javascript",
    "application/x-ecmascript",
    "application/x-javascript",
    "text/ecmascript",
    "text/javascript",
    "text/javascript1.0",
    "text/javascript1.1",
    "text/javascript1.2",
    "text/javascript1.3",
    "text/javascript1.4",
    "text/javascript1.5",
    "text/jscript",
    "text/livescript",
    "text/x-ecmascript",
    "text/x-javascript",
];

/// The raw-text elements whose content a browser does not parse as tags. The scan skips
/// past one before looking for scripts, so a `<script>` written inside a `<style>` or a
/// `<textarea>` is text, not an element.
const RAW_TEXT: &[&str] = &[
    "style",
    "title",
    "textarea",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
    "plaintext",
    "noscript",
];

/// Unescape `<\/` to `</` in every classic inline script body of `html`, except where it
/// begins `<\/script`. Everything else — module, JSON, template, external, empty bodies, and
/// the rest of the document — is returned unchanged.
///
/// Borrows `html` when no body needed a repair, so a capture that is already clean pays for
/// one scan and no copy.
pub fn unescape_script_bodies(html: &str) -> Cow<'_, str> {
    let bytes = html.as_bytes();
    let mut out = String::new();
    let mut copied = 0;
    let mut i = 0;
    while i < html.len() {
        if byte_at(bytes, i) != Some(b'<') {
            i += 1;
            continue;
        }
        if starts_with(html, i, "<!--") {
            i = find(html, i + 4, "-->").map_or(html.len(), |at| at + 3);
            continue;
        }
        if starts_with(html, i, "<!") || starts_with(html, i, "<?") {
            i = find(html, i + 2, ">").map_or(html.len(), |at| at + 1);
            continue;
        }
        if starts_with(html, i, "</") {
            i = find(html, i + 2, ">").map_or(html.len(), |at| at + 1);
            continue;
        }
        let parsed = parse_start_tag(html, i);
        let Some(tag) = parsed else {
            i = i.saturating_add(1);
            continue;
        };
        i = tag.end;
        if tag.name.eq_ignore_ascii_case("script") {
            let Some(body_end) = find_close_tag(html, i, "script") else {
                break;
            };
            // `<script src=…>` bodies are not repaired: its content is not this document's
            // script, and the CLI writes no body anyway.
            if !tag.has_src && is_classic(tag.type_value) {
                let body = text(html, i, body_end);
                if let Cow::Owned(unescaped) = unescape_body(body) {
                    out.push_str(text(html, copied, i));
                    out.push_str(&unescaped);
                    copied = body_end;
                }
            }
            i = body_end;
        } else {
            // A raw-text element's body is not markup: skip past it so a `<script>` written
            // inside a `<style>` or a `<textarea>` is never mistaken for an element.
            if RAW_TEXT
                .iter()
                .any(|raw| tag.name.eq_ignore_ascii_case(raw))
            {
                i = find_close_tag(html, i, tag.name).unwrap_or(html.len());
            }
        }
    }
    if copied == 0 {
        return Cow::Borrowed(html);
    }
    out.push_str(text(html, copied, html.len()));
    Cow::Owned(out)
}

/// A start tag located by [`parse_start_tag`]: the name, the index just past its `>`, and
/// the two attributes the repair cares about.
struct StartTag<'a> {
    name: &'a str,
    end: usize,
    has_src: bool,
    type_value: Option<&'a str>,
}

/// Parse the start tag beginning at `start`. `None` for an unterminated tag or one whose
/// name is empty, which is not markup the repair can reason about.
fn parse_start_tag(html: &str, start: usize) -> Option<StartTag<'_>> {
    let bytes = html.as_bytes();
    let mut i = start.checked_add(1)?;
    let name_start = i;
    while byte_at(bytes, i).is_some_and(is_tag_name_byte) {
        i += 1;
    }
    if i == name_start {
        return None;
    }
    let name = text(html, name_start, i);
    let mut has_src = false;
    let mut type_value = None;
    loop {
        while byte_at(bytes, i).is_some_and(is_ascii_whitespace) {
            i += 1;
        }
        match byte_at(bytes, i) {
            Some(b'>') => {
                return Some(StartTag {
                    name,
                    end: i + 1,
                    has_src,
                    type_value,
                });
            }
            Some(b'/') if byte_at(bytes, i + 1) == Some(b'>') => {
                return Some(StartTag {
                    name,
                    end: i + 2,
                    has_src,
                    type_value,
                });
            }
            Some(_) => {}
            None => return None,
        }
        let attr_start = i;
        while byte_at(bytes, i).is_some_and(is_attr_name_byte) {
            i += 1;
        }
        if i == attr_start {
            // A stray `=` or quote where a name belongs: the tag cannot be read, so leave
            // the rest of the document untouched rather than guess.
            return None;
        }
        let attr = text(html, attr_start, i);
        while byte_at(bytes, i).is_some_and(is_ascii_whitespace) {
            i += 1;
        }
        let mut value = None;
        if byte_at(bytes, i) == Some(b'=') {
            i += 1;
            while byte_at(bytes, i).is_some_and(is_ascii_whitespace) {
                i += 1;
            }
            match byte_at(bytes, i)? {
                quote @ (b'"' | b'\'') => {
                    let value_start = i + 1;
                    let len = text(html, value_start, html.len()).find(char::from(quote))?;
                    value = Some(text(html, value_start, value_start + len));
                    i = value_start + len + 1;
                }
                _ => {
                    let value_start = i;
                    while let Some(byte) = byte_at(bytes, i) {
                        if byte.is_ascii_whitespace() || byte == b'>' {
                            break;
                        }
                        i += 1;
                    }
                    value = Some(text(html, value_start, i));
                }
            }
        }
        if attr.eq_ignore_ascii_case("src") {
            has_src = true;
        }
        if attr.eq_ignore_ascii_case("type") {
            type_value = Some(value.unwrap_or(""));
        }
    }
}

/// Whether a `type` attribute (absent, empty, or a JS MIME type, optionally with parameters)
/// names a classic script. Anything else is a data block the CLI wrote unescaped.
fn is_classic(type_value: Option<&str>) -> bool {
    let Some(raw) = type_value else {
        return true;
    };
    let mime = raw.split(';').next().unwrap_or("").trim();
    mime.is_empty()
        || CLASSIC_TYPES
            .iter()
            .any(|known| mime.eq_ignore_ascii_case(known))
}

/// Replace `<\/` with `</` except when `script` follows, which must stay escaped so the
/// element's own terminator cannot appear in its body.
fn unescape_body(body: &str) -> Cow<'_, str> {
    if !body.contains("<\\/") {
        return Cow::Borrowed(body);
    }
    let mut out = String::with_capacity(body.len());
    let mut from = 0;
    while let Some(at) = body
        .get(from..)
        .and_then(|rest| rest.find("<\\/"))
        .map(|p| from + p)
    {
        out.push_str(text(body, from, at));
        let after = at + 3;
        if starts_with_ignore_case(body, after, "script") {
            out.push_str("<\\/");
        } else {
            out.push_str("</");
        }
        from = after;
    }
    out.push_str(text(body, from, body.len()));
    Cow::Owned(out)
}

/// The index of the closing tag for `name`, beginning at `from`, or `None` when the element
/// is unterminated (the CLI always closes what it writes; `plaintext` never closes).
fn find_close_tag(html: &str, from: usize, name: &str) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut i = from;
    while i < html.len() {
        if byte_at(bytes, i) == Some(b'<')
            && byte_at(bytes, i + 1) == Some(b'/')
            && starts_with_ignore_case(html, i + 2, name)
        {
            let after = i + 2 + name.len();
            // `</scripts>` is not the end of a `<script>`: a name byte after the match means
            // this is a longer tag's name.
            if !byte_at(bytes, after).is_some_and(is_tag_name_byte) {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn starts_with(html: &str, at: usize, needle: &str) -> bool {
    html.get(at..at + needle.len()) == Some(needle)
}

fn starts_with_ignore_case(html: &str, at: usize, needle: &str) -> bool {
    html.get(at..at + needle.len())
        .is_some_and(|found| found.eq_ignore_ascii_case(needle))
}

/// `html[from..to]`, total: a range that is out of bounds yields `""` rather than a panic.
fn text(html: &str, from: usize, to: usize) -> &str {
    html.get(from..to).unwrap_or("")
}

fn find(html: &str, from: usize, needle: &str) -> Option<usize> {
    html.get(from..)?.find(needle).map(|at| from + at)
}

fn byte_at(bytes: &[u8], i: usize) -> Option<u8> {
    bytes.get(i).copied()
}

fn is_ascii_whitespace(byte: u8) -> bool {
    byte.is_ascii_whitespace()
}

fn is_tag_name_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':' | b'.')
}

fn is_attr_name_byte(byte: u8) -> bool {
    !byte.is_ascii_whitespace() && !matches!(byte, b'=' | b'>' | b'/' | b'"' | b'\'')
}

#[cfg(test)]
mod tests {
    use super::unescape_script_bodies;

    /// A page with one classic script body: the fixture every case rewrites.
    fn page(body: &str) -> String {
        format!("<html><body><script>{body}</script></body></html>")
    }

    #[rstest::rstest]
    #[case::regex_closing("s.replace(/<\\/g, '&lt;')", "s.replace(/</g, '&lt;')")]
    #[case::closing_tag_in_a_string("var x = \"<\\/b>\";", "var x = \"</b>\";")]
    #[case::two_occurrences("a<\\/b;c<\\/d;", "a</b;c</d;")]
    fn a_classic_body_has_every_escape_but_the_terminators_removed(
        #[case] body: &str,
        #[case] expected: &str,
    ) {
        // Given a capture whose classic script body was escaped by the CLI.
        let html = page(body);

        // When the capture is repaired.
        let repaired = unescape_script_bodies(&html);

        // Then the body reads as the author wrote it.
        assert_eq!(repaired, page(expected));
    }

    #[rstest::rstest]
    #[case::lower("<\\/script>")]
    #[case::upper("<\\/SCRIPT>")]
    #[case::mixed("<\\/ScRiPt>")]
    #[case::with_space("<\\/script >")]
    #[case::forward_slash("<\\/script/>")]
    fn the_end_tag_terminator_keeps_its_backslash(#[case] body: &str) {
        // Given a classic body holding an escaped terminator.
        let html = page(body);

        // When the capture is repaired.
        let repaired = unescape_script_bodies(&html);

        // Then it stays escaped, with exactly one backslash, or the element would end early.
        assert_eq!(repaired, html);
    }

    #[rstest::rstest]
    #[case::module(r#"<script type="module">const s = "a<\/b";</script>"#)]
    #[case::json_ld(r#"<script type="application/ld+json">{"x":"a<\/b"}</script>"#)]
    #[case::json(r#"<script type="application/json">{"x":"a<\/b"}</script>"#)]
    #[case::html_template(r#"<script type="text/html"><div>a<\/div></script>"#)]
    #[case::external(r#"<script src="app.js">a<\/b</script>"#)]
    #[case::empty_body("<script></script>")]
    #[case::self_closed("<script src=data:,></script>")]
    fn a_body_the_cli_did_not_escape_is_byte_identical(#[case] tag: &str) {
        // Given a capture whose script is a module, a data block, or external.
        let html = format!("<html>{tag}</html>");

        // When the capture is repaired.
        let repaired = unescape_script_bodies(&html);

        // Then it is the CLI's bytes, unchanged.
        assert_eq!(repaired, html);
    }

    #[rstest::rstest]
    #[case::type_with_parameter(r#"<script type="text/javascript;charset=utf-8">a<\/b</script>"#)]
    #[case::empty_type(r#"<script type="">a<\/b</script>"#)]
    #[case::unquoted_type("<script type=text/javascript>a<\\/b</script>")]
    fn a_classic_type_is_recognised_with_a_parameter_or_in_any_quoting(#[case] tag: &str) {
        // Given a classic script written with a MIME parameter or a bare attribute.
        let html = format!("<html>{tag}</html>");

        // When the capture is repaired.
        let repaired = unescape_script_bodies(&html);

        // Then its body is repaired like every classic body.
        assert_eq!(repaired, html.replace("<\\/", "</"));
    }

    #[rstest::rstest]
    #[case::style(
        "<style>a<\\/b { color: red }</style><p>x</p>",
        "<style>a<\\/b { color: red }</style><p>x</p>"
    )]
    #[case::textarea("<textarea>a<\\/b</textarea>", "<textarea>a<\\/b</textarea>")]
    #[case::comment("<!-- <script>a<\\/b</script> -->", "<!-- <script>a<\\/b</script> -->")]
    #[case::attribute(
        "<!-- a --><div data-x=\"<script>\">a<\\/b</div>",
        "<!-- a --><div data-x=\"<script>\">a<\\/b</div>"
    )]
    fn text_that_is_not_a_classic_script_body_is_never_touched(
        #[case] html: &str,
        #[case] expected: &str,
    ) {
        // Given markup whose `<script>`-shaped text lives somewhere else.
        // When the capture is repaired.
        let repaired = unescape_script_bodies(html);

        // Then nothing outside a classic body is rewritten.
        assert_eq!(repaired, expected);
    }

    #[rstest::rstest]
    fn anything_beginning_a_script_tag_name_keeps_its_backslash() {
        // Given a body escaping `</scriptfoo`, which a browser does not read as an end tag.
        let html = page("<\\/scriptfoo>");

        // When the capture is repaired.
        let repaired = unescape_script_bodies(&html);

        // Then it stays escaped: the rule is "everything before script", and a kept
        // backslash is never wrong where a dropped one could truncate the element.
        assert_eq!(repaired, html);
    }

    #[rstest::rstest]
    fn a_capture_with_no_escapes_borrows_the_input() {
        // Given a page whose classic body has no `<\/` at all.
        let html = page("console.log('hi')");

        // When the capture is repaired.
        let repaired = unescape_script_bodies(&html);

        // Then not a byte moves, and no copy was made.
        assert!(matches!(repaired, std::borrow::Cow::Borrowed(_)));
        assert_eq!(repaired, html);
    }

    #[rstest::rstest]
    fn a_body_with_an_unterminated_script_is_left_alone() {
        // Given a page whose script is never closed.
        let html = "<html><script>a<\\/b";

        // When the capture is repaired.
        let repaired = unescape_script_bodies(html);

        // Then the incomplete document is untouched.
        assert_eq!(repaired, html);
    }
}
