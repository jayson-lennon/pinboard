//! `GET /themes`, ported test for test from `test/test_server.py`'s themes section, plus the
//! overlay behaviour this port adds (E4 of the contract).
//!
//! The Python's tests asserted the listing *equalled* a set, because `build/themes/` was the
//! only source. Here the seven embedded themes are always present, so a ported test asserts
//! the expected entries are in the listing with that exact shape, and that no other disk
//! entry is. The new tests pin the overlay rule itself.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]
#![allow(
    clippy::indexing_slicing,
    reason = "a serde_json read that misses is a failed assertion, which is the test's job"
)]

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use axum::response::Response;
use http_body_util::BodyExt;
use pinboard_host::{Project, SliceHost};
use pinboard_themes::{Theme, listing};
use serde_json::{Value, json};
use tempfile::TempDir;

/// A scratch project with the themes slice mounted; the static slice too, so a theme's
/// stylesheet is served the way the client fetches it.
struct Serve {
    dir: TempDir,
    router: Router,
}

impl Serve {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = std::sync::Arc::new(Project::open(dir.path()).expect("open"));
        let mut host = SliceHost::new(project);
        pinboard_static::activate(&mut host);
        pinboard_themes::activate(&mut host);
        Self {
            dir,
            router: host.finish(),
        }
    }

    /// Write `text` to `<project>/themes/<rel>`, creating folders.
    fn theme_file(&self, rel: &str, text: &str) {
        let path = self.dir.path().join("themes").join(rel);
        std::fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
        std::fs::write(path, text).expect("write");
    }

    async fn get(&self, path: &str) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let request = Request::builder()
            .uri(path)
            .body(Body::empty())
            .unwrap_or_else(|error| panic!("request {path:?}: {error}"));
        let response: Response = tower::ServiceExt::oneshot(self.router.clone(), request)
            .await
            .expect("oneshot");
        let status = response.status();
        let headers = response.headers().clone();
        let body = response
            .into_body()
            .collect()
            .await
            .expect("body")
            .to_bytes()
            .to_vec();
        (status, headers, body)
    }

    /// The listing's `themes` array.
    async fn themes(&self) -> Vec<Value> {
        let (status, _, body) = self.get("/themes").await;
        assert_eq!(
            status,
            StatusCode::OK,
            "{} {}",
            status,
            String::from_utf8_lossy(&body)
        );
        serde_json::from_slice::<Value>(&body).expect("json")["themes"]
            .as_array()
            .expect("array")
            .clone()
    }

    /// The embedded themes' ids, as the asset crate lists them.
    fn embedded_ids() -> Vec<String> {
        pinboard_assets::themes()
            .into_iter()
            .map(|t| t.id)
            .collect()
    }

    /// The disk-side entries only: those whose id is not one of the embedded themes.
    async fn disk_themes(&self) -> Vec<Value> {
        let embedded = Self::embedded_ids();
        self.themes()
            .await
            .into_iter()
            .filter(|t| !embedded.contains(&t["id"].as_str().expect("id").to_owned()))
            .collect()
    }

    /// The entry with `id`, or `None`.
    async fn entry(&self, id: &str) -> Option<Value> {
        self.themes().await.into_iter().find(|t| t["id"] == id)
    }
}

fn theme(id: &str, css: &str, palette: Option<&str>) -> Value {
    json!({ "id": id, "css": css, "palette": palette })
}

// ---- the Python's listing tests, over the disk side ----

#[rstest::rstest]
#[tokio::test]
async fn themes_lists_theme_folders_with_their_css_and_palette() {
    // Given two theme folders on disk, each with a stylesheet and a palette.
    let serve = Serve::new();
    for name in ["sonokai", "one-light"] {
        serve.theme_file(
            &format!("{name}/theme.css"),
            &format!("/* theme name={} mode=dark */", title_case(name)),
        );
        serve.theme_file(
            &format!("{name}/palette.json"),
            &format!(r#"{{"name": "{name}", "tokenColors": []}}"#),
        );
    }

    // When listing the themes.
    let (status, headers, _) = serve.get("/themes").await;

    // Then it is JSON, and both folders are listed by id, lower-cased, with their files.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers[header::CONTENT_TYPE], "application/json");
    assert_eq!(
        serve.entry("one-light").await,
        Some(theme(
            "one-light",
            "one-light/theme.css",
            Some("one-light/palette.json")
        ))
    );
    assert_eq!(
        serve.entry("sonokai").await,
        Some(theme(
            "sonokai",
            "sonokai/theme.css",
            Some("sonokai/palette.json")
        ))
    );
}

#[rstest::rstest]
#[tokio::test]
async fn themes_listing_omits_the_palette_of_a_folder_without_one() {
    // Given a folder with a stylesheet and no palette.
    let serve = Serve::new();
    serve.theme_file("bare/theme.css", "/* theme name=Bare mode=dark */");

    // When listing.
    let entry = serve.entry("bare").await;

    // Then it is a theme with no palette.
    assert_eq!(entry, Some(theme("bare", "bare/theme.css", None)));
}

#[rstest::rstest]
#[tokio::test]
async fn themes_listing_ignores_a_folder_without_theme_css_and_non_theme_files() {
    // Given a folder without theme.css and two loose non-theme files.
    let serve = Serve::new();
    serve.theme_file("not-a-theme/readme.txt", "x");
    serve.theme_file("notes.txt", "x");
    serve.theme_file("palette.json", "x");

    // When listing.
    let disk = serve.disk_themes().await;

    // Then none of them is a theme.
    assert_eq!(
        disk,
        Vec::<Value>::new(),
        "only a folder with theme.css, or a loose .css, is a theme"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_folder_and_a_loose_file_with_the_same_id_are_one_theme_and_the_folder_wins() {
    // Given a folder and a loose stylesheet with the same id.
    let serve = Serve::new();
    serve.theme_file("sepia/theme.css", "/* theme name=Sepia mode=dark */");
    serve.theme_file(
        "sepia/palette.json",
        r#"{"name": "sepia", "tokenColors": []}"#,
    );
    serve.theme_file("sepia.css", "/* theme name=Sepia mode=dark */");

    // When listing.
    let disk = serve.disk_themes().await;

    // Then there is one entry, the folder's: the loose file is shadowed, never the reverse.
    assert_eq!(
        disk,
        [theme(
            "sepia",
            "sepia/theme.css",
            Some("sepia/palette.json")
        )]
    );
}

#[rstest::rstest]
#[tokio::test]
async fn themes_listing_still_lists_a_loose_css_file_with_no_palette() {
    // Given a loose stylesheet.
    let serve = Serve::new();
    serve.theme_file("legacy.css", "/* theme name=Legacy mode=dark */");

    // When listing.
    let disk = serve.disk_themes().await;

    // Then it is a theme — the pre-folder shape — with no palette.
    assert_eq!(disk, [theme("legacy", "legacy.css", None)]);
}

#[rstest::rstest]
#[tokio::test]
async fn themes_listing_is_reread_so_a_dropped_in_theme_needs_no_restart() {
    // Given one theme on disk (named `aaa` so it is not one of the embedded seven), listed.
    let serve = Serve::new();
    serve.theme_file("aaa-first/theme.css", "/* theme name=First mode=dark */");
    let before = serve.disk_themes().await;

    // When a second theme folder appears and the list is read again.
    serve.theme_file("bbb-second/theme.css", "/* theme name=Second mode=dark */");
    serve.theme_file(
        "bbb-second/palette.json",
        r#"{"name": "bbb-second", "tokenColors": []}"#,
    );
    let after = serve.disk_themes().await;

    // Then the new folder is on the next request, with its palette, sorted.
    assert_eq!(ids(&before), ["aaa-first"]);
    assert_eq!(
        ids(&after),
        ["aaa-first", "bbb-second"],
        "the new folder is listed on the next request"
    );
    assert_eq!(after[1]["palette"], "bbb-second/palette.json");
}

#[rstest::rstest]
#[tokio::test]
async fn themes_without_a_themes_folder_is_an_empty_list_not_an_error() {
    // Given a project with no themes/ folder.
    let serve = Serve::new();

    // When listing.
    let (status, _, body) = serve.get("/themes").await;

    // Then it is 200, and the disk side is empty: only the embedded themes are listed.
    assert_eq!(status, StatusCode::OK);
    let listed: Vec<String> = ids_from(&body);
    assert_eq!(listed, Serve::embedded_ids());
    assert_eq!(serve.disk_themes().await, Vec::<Value>::new());
}

#[rstest::rstest]
#[tokio::test]
async fn a_theme_folders_palette_is_served_at_its_listed_path() {
    // Given a theme folder with a palette, listed.
    let serve = Serve::new();
    serve.theme_file(
        "sepia/palette.json",
        r#"{"name": "sepia", "tokenColors": []}"#,
    );
    serve.theme_file("sepia/theme.css", "/* theme name=Sepia mode=dark */");
    let entry = serve.entry("sepia").await.expect("sepia is listed");

    // When fetching the palette at its listed path (the listing's paths are relative to
    // themes/, as the Python's were; the client fetches them under themes/).
    let (status, _, body) = serve
        .get(&format!(
            "/themes/{}",
            entry["palette"].as_str().expect("palette")
        ))
        .await;

    // Then it is the file.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, br#"{"name": "sepia", "tokenColors": []}"#);
}

// ---- the overlay this port adds (E4) ----

#[rstest::rstest]
#[tokio::test]
async fn the_embedded_themes_are_listed_on_an_empty_project() {
    // Given a project with no themes/ folder.
    let serve = Serve::new();

    // When listing.
    let listed = serve.themes().await;

    // Then every embedded theme is there, with paths relative to themes/ — the client
    // prefixes them (`themes/${css}` in themes.js), so a full path here would be fetched
    // as themes/themes/<id>/… and 404 on every boot.
    for embedded in pinboard_assets::themes() {
        let entry = listed
            .iter()
            .find(|t| t["id"] == embedded.id)
            .unwrap_or_else(|| panic!("{} missing", embedded.id));
        assert_eq!(entry["css"], format!("{}/theme.css", embedded.id));
        assert_eq!(entry["css"], embedded.css);
        assert_eq!(entry["palette"].as_str(), embedded.palette.as_deref());
        assert!(!entry["css"].as_str().expect("css").starts_with("themes/"));
    }
}

#[rstest::rstest]
#[tokio::test]
async fn a_disk_theme_with_an_embedded_id_wins() {
    // Given a disk theme whose id is one of the embedded seven, with a different stylesheet.
    let serve = Serve::new();
    let id = Serve::embedded_ids()
        .into_iter()
        .next()
        .expect("an embedded theme");
    serve.theme_file(
        &format!("{id}/theme.css"),
        "/* theme name=Overridden mode=dark */",
    );

    // When listing.
    let listed = serve.themes().await;

    // Then there is exactly one entry under that id, and it is the disk's (the paths
    // coincide, so the proof is that the served stylesheet is the disk's bytes).
    let entries: Vec<&Value> = listed.iter().filter(|t| t["id"] == id).collect();
    assert_eq!(entries.len(), 1, "{id} is listed once");
    let (status, _, body) = serve
        .get(&format!(
            "/themes/{}",
            entries[0]["css"].as_str().expect("css")
        ))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, b"/* theme name=Overridden mode=dark */");
}

#[rstest::rstest]
#[tokio::test]
async fn a_disk_folder_without_a_palette_leaves_the_embedded_palette_unlisted() {
    // Given a disk folder named like an embedded theme, holding only theme.css.
    let serve = Serve::new();
    let id = Serve::embedded_ids()
        .into_iter()
        .find(|i| pinboard_assets::find(&format!("themes/{i}/palette.json")).is_some())
        .expect("an embedded theme with a palette");
    serve.theme_file(
        &format!("{id}/theme.css"),
        "/* theme name=Overridden mode=dark */",
    );

    // When listing.
    let entry = serve.entry(&id).await.expect("listed");

    // Then the disk entry wins whole: no palette, not the embedded one merged in.
    assert_eq!(entry["palette"], Value::Null);
}

#[rstest::rstest]
#[tokio::test]
async fn a_disk_theme_is_served_from_the_project_folder() {
    // Given a disk theme the binary does not embed.
    let serve = Serve::new();
    serve.theme_file("sepia/theme.css", "/* theme name=Sepia mode=dark */");

    // When fetching its stylesheet at the listed path.
    let entry = serve.entry("sepia").await.expect("sepia is listed");
    let (status, _, body) = serve
        .get(&format!("/themes/{}", entry["css"].as_str().expect("css")))
        .await;

    // Then it is served — by the static slice's project-first rule, no new route.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, b"/* theme name=Sepia mode=dark */");
}

#[rstest::rstest]
#[tokio::test]
async fn the_listing_is_sorted_by_id_across_both_sources() {
    // Given a disk theme that sorts before and one that sorts after the embedded set.
    let serve = Serve::new();
    serve.theme_file("aaa-first/theme.css", "x");
    serve.theme_file("zzz-last/theme.css", "x");

    // When listing.
    let listed = ids(&serve.themes().await);

    // Then the whole list is in id order, with the disk entries in place.
    let mut sorted = listed.clone();
    sorted.sort();
    assert_eq!(listed, sorted);
    assert_eq!(listed.first().map(String::as_str), Some("aaa-first"));
    assert_eq!(listed.last().map(String::as_str), Some("zzz-last"));
}

#[rstest::rstest]
fn listing_reads_the_disk_now() {
    // Given a project with a theme folder created after the `Project` was opened.
    let dir = tempfile::tempdir().expect("tempdir");
    let project = Project::open(dir.path()).expect("open");
    std::fs::create_dir_all(dir.path().join("themes/late")).expect("mkdir");
    std::fs::write(dir.path().join("themes/late/theme.css"), "x").expect("write");

    // When listing.
    let listed = listing(&project);

    // Then the late folder is there — nothing is cached at startup.
    assert!(listed.iter().any(|t: &Theme| t.id == "late"));
}

/// The ids of a listing, in order.
fn ids(themes: &[Value]) -> Vec<String> {
    themes
        .iter()
        .map(|t| t["id"].as_str().expect("id").to_owned())
        .collect()
}

fn ids_from(body: &[u8]) -> Vec<String> {
    ids(
        serde_json::from_slice::<Value>(body).expect("json")["themes"]
            .as_array()
            .expect("array"),
    )
}

/// The Python's `.title()` for a hyphenated name: each word capitalised.
fn title_case(name: &str) -> String {
    name.split('-')
        .map(capitalise)
        .collect::<Vec<_>>()
        .join("-")
}

fn capitalise(word: &str) -> String {
    let mut chars = word.chars();
    let mut out = chars
        .next()
        .map_or_else(String::new, |first| first.to_uppercase().collect());
    out.push_str(chars.as_str());
    out
}
