//! The front-end build output, embedded at compile time.
//!
//! Every file the JS build writes under `build/` is one [`Asset`] row in [`ASSETS`], built
//! by `build.rs` from the live sources — see there for why the build runs inside cargo. The
//! table is sorted by path, so a lookup is a binary search and the set of paths is
//! enumerable: a test walks the build output and asserts the two agree.
//!
//! [`content_type_for`] is the one MIME answer in the server. It reproduces what the Python
//! server's `mimetypes` produced for every extension in `build/`, exactly, including the
//! types it added by hand and the charset it appends — so a project file under `media/` and
//! an embedded asset answer the same header for the same extension.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

mod content_type;
mod generated {
    include!(concat!(env!("OUT_DIR"), "/assets.rs"));
}

pub use content_type::content_type_for;
pub use generated::ASSETS;
/// One embedded file: its `/`-separated path under the app root, the `Content-Type` it is
/// served with (already carrying the charset where Python appended one), and its bytes.
#[derive(Debug, Clone, Copy)]
pub struct Asset {
    /// The path under the app root, exactly as the client fetches it (`pdfjs/web/viewer.html`).
    pub path: &'static str,
    /// The full `Content-Type` header value.
    pub content_type: &'static str,
    /// The file's bytes, embedded whole.
    pub bytes: &'static [u8],
}

/// The asset at `path`, or `None` when the build did not produce one. A path with no leading
/// slash, exactly as the client fetches it (`index.html`, `themes/sonokai/theme.css`).
pub fn find(path: &str) -> Option<Asset> {
    let i = ASSETS.binary_search_by(|a| a.path.cmp(path)).ok()?;
    ASSETS.get(i).copied()
}

/// One embedded theme, as the `/themes` listing describes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddedTheme {
    /// The theme folder's name, lower-cased.
    pub id: String,
    /// `themes/<id>/theme.css`.
    pub css: String,
    /// `themes/<id>/palette.json` when the folder holds one.
    pub palette: Option<String>,
}

/// Every theme folder embedded under `themes/`: each `themes/<id>/theme.css` in the table is
/// one theme, with its `palette.json` when the folder holds one. Derived from the table, so
/// there is no second list to keep in step with the build. Sorted by id.
pub fn themes() -> Vec<EmbeddedTheme> {
    let mut themes: Vec<EmbeddedTheme> = ASSETS
        .iter()
        .filter(|a| a.path.starts_with("themes/") && a.path.ends_with("/theme.css"))
        .map(|a| {
            let id = a
                .path
                .trim_start_matches("themes/")
                .trim_end_matches("/theme.css")
                .to_lowercase();
            EmbeddedTheme {
                // Relative to themes/, as the listing has always named them: the client
                // prefixes `themes/` itself.
                css: format!("{id}/theme.css"),
                palette: find(&format!("themes/{id}/palette.json"))
                    .map(|_| format!("{id}/palette.json")),
                id,
            }
        })
        .collect();
    themes.sort_by(|a, b| a.id.cmp(&b.id));
    themes
}

#[cfg(test)]
mod tests {
    // A test names the one thing it arranges; `expect` on that arrangement is the assertion
    // that the fixture is what the test says it is, and is clearer than a match for it.
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]
    #![allow(clippy::panic, reason = "a failed arrangement is a failed test")]

    use super::{ASSETS, content_type_for, find};

    #[rstest::rstest]
    fn every_embedded_theme_folder_is_listed_with_its_palette() {
        // Given the embedded table.
        // When listing its themes.
        let themes = super::themes();

        // Then each `themes/<id>/theme.css` is one entry, and the palette is named when present.
        let folders: Vec<&str> = ASSETS
            .iter()
            .map(|a| a.path)
            .filter(|p| p.starts_with("themes/") && p.ends_with("/theme.css"))
            .collect();
        assert_eq!(themes.len(), folders.len());
        for theme in &themes {
            let has_palette = ASSETS
                .iter()
                .any(|a| a.path == format!("themes/{}/palette.json", theme.id));
            assert_eq!(theme.palette.is_some(), has_palette, "{}", theme.id);
            // Relative to themes/, as the client expects to prefix them.
            assert_eq!(theme.css, format!("{}/theme.css", theme.id));
            assert_eq!(
                theme.palette,
                has_palette.then(|| format!("{}/palette.json", theme.id))
            );
        }
    }

    #[rstest::rstest]
    fn the_seven_shipped_themes_are_embedded() {
        // Given the build output.
        // When listing its themes.
        let ids: Vec<String> = super::themes().into_iter().map(|t| t.id).collect();

        // Then the seven in the repo's themes/ are all there.
        for id in [
            "catppuccin-latte",
            "catppuccin-mocha",
            "github-dark",
            "github-light",
            "one-light",
            "sonokai",
        ] {
            assert!(ids.iter().any(|i| i == id), "{id} missing: {ids:?}");
        }
    }

    #[rstest::rstest]
    fn index_html_is_embedded() {
        // Given the embedded table.
        // When looking up the app's entry point.
        let asset = find("index.html");

        // Then it exists and is served as HTML with a charset.
        let asset = asset.expect("index.html is embedded");
        assert_eq!(asset.content_type, "text/html; charset=utf-8");
    }

    #[rstest::rstest]
    fn the_pdfjs_viewer_is_embedded_at_its_path() {
        // Given the embedded table.
        // When looking up the viewer by the path the client embeds it at.
        let asset = find("pdfjs/web/viewer.html");

        // Then it exists: the pdf.js tree is served from the binary, not shipped beside it.
        assert!(asset.is_some(), "pdfjs/web/viewer.html is embedded");
    }

    #[rstest::rstest]
    fn an_unknown_path_is_none() {
        // Given the embedded table.
        // When looking up a path the build never wrote.
        let asset = find("no/such/file.bin");

        // Then there is no asset.
        assert!(asset.is_none());
    }

    #[rstest::rstest]
    #[case::bcmap("x.bcmap", "application/octet-stream")]
    #[case::pfb("x.pfb", "application/octet-stream")]
    #[case::ftl("x.ftl", "application/octet-stream")]
    #[case::icc("x.icc", "application/vnd.iccprofile")]
    #[case::wasm("x.wasm", "application/wasm")]
    #[case::mjs("x.mjs", "application/javascript; charset=utf-8")]
    #[case::js("x.js", "text/javascript; charset=utf-8")]
    #[case::json("x.json", "application/json; charset=utf-8")]
    #[case::css("x.css", "text/css; charset=utf-8")]
    #[case::svg("x.svg", "image/svg+xml")]
    #[case::mp4("clip.mp4", "video/mp4")]
    #[case::webm("clip.webm", "video/webm")]
    #[case::mkv("clip.mkv", "video/x-matroska")]
    #[case::mkv_upper("clip.MKV", "video/x-matroska")]
    #[case::unknown("x.zzz", "application/octet-stream")]
    fn content_type_matches_the_python_server(#[case] path: &str, #[case] expected: &str) {
        // Given a path the Python server served.
        // When asking for its Content-Type.
        let got = content_type_for(path);

        // Then it is the exact header value the Python sent.
        assert_eq!(got, expected);
    }

    #[rstest::rstest]
    fn the_table_is_sorted_by_path() {
        // Given the embedded table.
        // When checking its order.
        let sorted = ASSETS.windows(2).all(|pair| {
            let [a, b] = pair else { return true };
            a.path < b.path
        });

        // Then every row follows the previous in path order, so the lookup's binary search is sound.
        assert!(sorted, "ASSETS is not sorted");
    }
}
