//! The themes slice: `GET /themes`.
//!
//! A port of `server.py`'s `_themes_listing`, with the one behaviour this port adds. The
//! Python listed `build/themes/` from disk; here the seven themes the binary embeds are the
//! baseline, and a `themes/` folder in the project — a folder holding `theme.css` (plus
//! `palette.json`), or a loose `.css` — is listed beside them. On an id collision the disk
//! entry wins. The list is rebuilt on every request, so a dropped-in theme needs no restart.
//!
//! Serving is not this slice's: `themes/<id>/theme.css` and `palette.json` are ordinary
//! paths, and the static slice already serves a project file before an embedded asset —
//! which is the overlay, for free. This crate only answers "which themes are there?".

#![forbid(unsafe_code)]
#![warn(missing_docs)]

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use marked_path::MarkedPathAccess as _;
use pinboard_host::{Project, SliceHost};
use serde::Serialize;
use tracing::instrument;

/// The slice's handler state.
#[derive(Clone)]
pub struct ThemesState {
    project: std::sync::Arc<Project>,
}

/// Mount `GET /themes`.
pub fn activate(host: &mut SliceHost) {
    let state = ThemesState {
        project: std::sync::Arc::clone(host.project()),
    };
    host.mount(
        axum::Router::new()
            .route("/themes", get(list_themes))
            .with_state(state),
    );
}

/// One theme as the client reads it: the id, the stylesheet, and the palette when it has one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Theme {
    /// The folder's (or file's) name, lower-cased.
    pub id: String,
    /// The path to fetch the stylesheet from, relative to the server root.
    pub css: String,
    /// The path to fetch the TextMate palette from, or `None` for a theme without one.
    pub palette: Option<String>,
}

#[instrument(level = "debug", skip_all)]
async fn list_themes(State(state): State<ThemesState>) -> Response {
    // The listing reads the disk: one read_dir and a few stats per entry. One hop to the
    // blocking pool for the whole listing, rather than a pool round-trip per stat — the
    // work is hundreds of microseconds and the hops would cost more than the work.
    let project = std::sync::Arc::clone(&state.project);
    let themes = tokio::task::spawn_blocking(move || listing(&project))
        .await
        .unwrap_or_default();
    tracing::debug!(
        count = themes.len(),
        ids = %themes
            .iter()
            .map(|t| t.id.as_str())
            .collect::<Vec<_>>()
            .join(","),
        "themes listed",
    );
    (
        StatusCode::OK,
        axum::Json(serde_json::json!({ "themes": themes })),
    )
        .into_response()
}

/// The Python's listing over the union: every theme folder and loose `.css` in
/// `<project>/themes/`, then every embedded theme whose id the disk did not take, sorted by
/// id. The embedded set is read from the asset table; the disk is read now.
///
/// Synchronous and blocking by design: the handler runs it on the blocking pool in one
/// hop, and the tests call it directly. Nothing here may await.
pub fn listing(project: &Project) -> Vec<Theme> {
    let disk = list_dir(&project.themes());
    let taken: Vec<String> = disk.iter().map(|t| t.id.clone()).collect();
    let mut entries = disk;
    entries.extend(
        pinboard_assets::themes()
            .into_iter()
            .filter(|t| !taken.contains(&t.id))
            .map(|t| Theme {
                id: t.id,
                css: t.css,
                palette: t.palette,
            }),
    );
    entries.sort_by(|a, b| a.id.cmp(&b.id));
    entries
}

/// The Python's `_themes_listing` body over one directory: folders holding `theme.css`
/// first, then loose `.css` files whose id no folder took, case-insensitively sorted.
/// Runs inside [`listing`]'s blocking hop — see the note there.
fn list_dir(dir: &marked_path::MarkedPathBuf<marked_path::Absolute>) -> Vec<Theme> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = read
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    let mut folders = Vec::new();
    let mut loose = Vec::new();
    for name in &names {
        let Ok(path) = dir.join(name) else {
            continue;
        };
        if path.as_path().is_dir() {
            if !path
                .join("theme.css")
                .is_ok_and(|css| css.as_path().is_file())
            {
                continue;
            }
            folders.push(Theme {
                id: name.to_lowercase(),
                css: format!("{name}/theme.css"),
                palette: path
                    .join("palette.json")
                    .is_ok_and(|palette| palette.as_path().is_file())
                    .then(|| format!("{name}/palette.json")),
            });
        } else if name.to_lowercase().ends_with(".css") && path.as_path().is_file() {
            // `.css` is ASCII, so the strip is on a char boundary; `strip_suffix` says so.
            let stem = name.strip_suffix(".css").unwrap_or(name);
            loose.push(Theme {
                id: stem.to_lowercase(),
                css: name.clone(),
                palette: None,
            });
        } else {
            // Not a theme folder and not a loose stylesheet: a README, a licence. Skipped.
        }
    }
    let taken: Vec<String> = folders.iter().map(|t| t.id.clone()).collect();
    folders.extend(loose.into_iter().filter(|t| !taken.contains(&t.id)));
    folders
}
