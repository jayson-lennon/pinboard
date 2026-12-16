//! The one MIME answer in the server. Included by `build.rs` (to stamp the generated table)
//! and by `lib.rs` (to answer for project files under `pins/`), so the embedded assets and
//! the on-disk files never disagree about an extension.
//!
//! The rules: `.mjs` is `application/javascript` and `.html` is `text/html` by hand, since a
//! generic MIME table gets both wrong for a browser; `; charset=utf-8` is appended to
//! `text/*`, `application/javascript` and `application/json`; and anything else is
//! `application/octet-stream`. A "better" MIME map would change a header the front end
//! already depends on, not improve on it.

/// The `Content-Type` for a path with this extension.
pub fn content_type_for(path: &str) -> String {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let base = match ext.as_str() {
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" => "text/javascript",
        "mjs" => "application/javascript",
        "json" => "application/json",
        "txt" => "text/plain",
        "md" => "text/markdown",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/x-wav",
        "weba" => "audio/webm",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/x-flac",
        "wasm" => "application/wasm",
        "ttf" => "font/ttf",
        "icc" => "application/vnd.iccprofile",
        _ => "application/octet-stream",
    };
    let charset =
        base.starts_with("text/") || matches!(base, "application/javascript" | "application/json");
    if charset {
        format!("{base}; charset=utf-8")
    } else {
        base.to_owned()
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;

    use super::content_type_for;

    #[rstest]
    #[case("x.mjs", "javascript")]
    #[case("bundle.js", "javascript")]
    #[case("styles.css", "text/css")]
    #[case("data.json", "application/json")]
    fn mjs_is_javascript(#[case] path: &str, #[case] expected: &str) {
        // Given a path under the build output, or a pin.
        // When the content type is looked up.
        let got = content_type_for(path);

        // Then .mjs is JavaScript, and the text types carry the charset.
        assert!(got.contains(expected), "{path}: {got}");
        if expected.starts_with("text") || expected == "javascript" {
            assert!(got.ends_with("; charset=utf-8"), "{path}: {got}");
        }
    }
}
