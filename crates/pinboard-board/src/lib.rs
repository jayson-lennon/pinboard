//! The board slice: `POST /save`, the one writer of `board.json`, and the sync socket that
//! gives every open page a role and carries the leader's board to the followers.
//!
//! A port of `server.py`'s `_save`. The body must parse as JSON — any JSON, the server
//! does not read it — and is written through a temp file and a rename, so a crash mid-save
//! leaves the previous board intact and never a half-written one. The temp file lands in
//! the project root beside its destination (the rename must stay on one filesystem) and
//! is removed on any failure, so a project never accumulates `.board.*.tmp` strays.
//!
//! The save URL names the folder the page believes it is serving. It is checked against the
//! folder this server actually serves before a byte of the body is read, so a page the
//! server has moved out from under — a tab left open on one project while another took the
//! port — cannot write its board over the new project's `board.json`. The check is a string
//! comparison against the token `Project` computed at startup; no path work happens here.
//!
//! Then the page. While a leader is connected, only the leader's save is written: a
//! follower's is refused with 403 and nothing reaches disk. With no leader connected the
//! save is written as it always was, so one device with no sync socket — and every script
//! and test that posts a board — is unaffected. See [`sync`] for the roles.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod sync;

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use marked_path::MarkedPathAccess as _;
use pinboard_host::{Project, SliceHost, json_error};
use serde::Deserialize;
use std::io::Write as _;
use tracing::instrument;

use sync::Sync;

/// The slice's handler state.
#[derive(Clone)]
pub struct BoardState {
    project: Arc<Project>,
    sync: Arc<Sync>,
}

/// The save URL's query: the folder token the page recorded when it loaded, and the page's
/// own id on the sync socket.
#[derive(Debug, Deserialize)]
struct SaveQuery {
    #[serde(default)]
    #[serde(rename = "folder")]
    folder: Option<String>,
    /// The page's sync id, as its hello named it. Absent for a save from no connected page.
    #[serde(default)]
    page: Option<u64>,
}

/// Mount `POST /save` and `GET /sync`.
pub fn activate(host: &mut SliceHost) {
    let state = BoardState {
        project: Arc::clone(host.project()),
        sync: Arc::new(Sync::new()),
    };
    host.mount(
        axum::Router::new()
            .route("/save", axum::routing::post(save))
            .route("/sync", axum::routing::get(sync::sync))
            .with_state(state),
    );
}

/// `POST /save`: validate, write atomically, answer `{"ok": true}`.
///
/// One `debug` line with the board's size and how long the write took. Debug, not info:
/// the client debounces, but a drag still saves on every settle, and a default log full of
/// saves would bury everything else. The body is never logged — it is the user's board.
#[instrument(level = "debug", skip_all)]
async fn save(State(state): State<BoardState>, Query(q): Query<SaveQuery>, body: Body) -> Response {
    // The guard, before the body is read: a save for another folder would be a large read
    // for nothing, and the body is the user's board.
    if q.folder.as_deref() != Some(state.project.folder_token()) {
        tracing::debug!(
            named = q.folder.as_deref().unwrap_or("<none>"),
            "save named another folder; refused"
        );
        return json_error(
            StatusCode::CONFLICT,
            &serde_json::json!({
                "error": "another project folder is being served",
                "folder": state.project.folder_token(),
            }),
        );
    }
    // The role, before the body is read for the same reason: a follower's save is a large
    // read for nothing. A page the socket does not know (its hello was never answered, or
    // it went away) is treated as no page at all.
    let role = q.page.and_then(|page| state.sync.role_of(page));
    match (role, state.sync.census().1) {
        // A connected leader exists and this page is not it: refused, and the refusal is
        // not the folder guard's shape (that one carries `folder` and reloads the page).
        (Some(sync::Role::Follower), _) | (None, Some(_)) => {
            tracing::debug!(page = ?q.page, "save from a follower; refused");
            return json_error(
                StatusCode::FORBIDDEN,
                &serde_json::json!({ "error": "a follower cannot save the board" }),
            );
        }
        // The leader, or nobody leading at all: the save is written.
        _ => {}
    }

    // Unbounded: the Python read `Content-Length` bytes with no cap, the server is
    // local-only, and a board is the user's to grow. `to_bytes` has no limit-free form, so
    // `usize::MAX` stands for "no limit"; a transport error mid-body still fails below.
    let bytes = match axum::body::to_bytes(body, usize::MAX).await {
        Ok(bytes) => bytes,
        Err(error) => {
            tracing::debug!(%error, "body could not be read");
            return json_error(
                StatusCode::BAD_REQUEST,
                &serde_json::json!({ "error": "could not read the body", "detail": error.to_string() }),
            );
        }
    };
    // Any JSON is accepted; the server never reads the board, it only keeps it.
    let Ok(parsed) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        tracing::debug!(bytes = bytes.len(), "not JSON; refused");
        return json_error(
            StatusCode::BAD_REQUEST,
            &serde_json::json!({ "error": "invalid JSON" }),
        );
    };
    let project = state.project.clone();
    let size = bytes.len();
    let before = std::time::Instant::now();
    let write = tokio::task::spawn_blocking(move || write_board_atomically(&project, &bytes));
    match write.await {
        Ok(Ok(())) => {
            tracing::debug!(
                bytes = size,
                elapsed_ms = before.elapsed().as_millis() as u64,
                "board.json written",
            );
            // The file is the truth, so the board every page is shown is this one only now.
            state.sync.saved(&parsed);
            state.sync.announce();
            axum::Json(serde_json::json!({ "ok": true })).into_response()
        }
        Ok(Err(error)) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            &serde_json::json!({ "error": "could not write board.json", "detail": error.to_string() }),
        ),
        // A panic on the pool is the one failure the sync version could not produce; it is
        // reported as the same "could not write" and the server stays up.
        Err(error) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            &serde_json::json!({ "error": "could not write board.json", "detail": error.to_string() }),
        ),
    }
}

/// The Python's temp-file-then-rename, with the same prefix and suffix so a stray is
/// recognisable. Written, flushed, fsynced, renamed; the temp is removed on any failure.
///
/// Std IO, run on the blocking pool by the handler: the two syscalls this blocks on are
/// the fsync and the rename the atomicity depends on, and `NamedTempFile::persist` is the
/// one rename that also cleans up on failure — neither has an async form worth using.
fn write_board_atomically(project: &Project, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = tempfile::Builder::new()
        .prefix(".board.")
        .suffix(".tmp")
        .tempfile_in(project.root().as_path())?;
    tmp.write_all(bytes)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    tmp.persist(project.board().as_path())
        .map_err(|e| e.error)?;
    Ok(())
}
