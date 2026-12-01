//! The one MIME answer in the server. Included by `build.rs` (to stamp the generated table)
//! and by `lib.rs` (to answer for project files under `media/`), so the embedded assets and
//! the on-disk files never disagree about an extension.
//!
//! It reproduces what the Python server's `mimetypes` produced for every extension in
//! `build/`, exactly: the two types it added by hand (`.mjs` as `application/javascript`,
//! `.html` as `text/html`), `; charset=utf-8` appended to `text/*`, `application/javascript`
//! and `application/json`, and `application/octet-stream` for anything else. The answers
//! were measured against the Python on this repo's `build/`, not looked up in a table — a
//! "better" MIME map would be a divergence from the port's oracle, not an improvement.

/// The `Content-Type` the Python server sent for a path with this extension.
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
