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
//! Then the page. ONLY the connected leader's save is written; every other save is refused
//! with 403 and nothing reaches disk — a follower's, a page the server has never seen, a
//! save that names no page, and any save at all while no leader is connected. There is no
//! state of the server in which a page that is not the leader can write. See [`sync`].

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
    /// The page's token, the same one its socket presented. A save naming no page, or a page
    /// that is not the connected leader, is refused.
    #[serde(default)]
    page: Option<String>,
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
    // The role, before the body is read for the same reason: a refused save is a large
    // read for nothing. ONLY the connected leader's save is written. A page the server does
    // not know — its hello was never answered, it went away, or it never had a socket — is
    // refused like a follower, and so is a save that names no page: with no leader connected
    // nothing is written, so there is no state of the server in which a follower's save, or
    // a stale page's, can land. The refusal is not the folder guard's shape (that one
    // carries `folder` and reloads the page).
    let leader = q
        .page
        .as_deref()
        .is_some_and(|page| state.sync.is_leader(page));
    if !leader {
        tracing::debug!(page = ?q.page, "save from a page that is not the leader; refused");
        return json_error(
            StatusCode::FORBIDDEN,
            &serde_json::json!({ "error": "only the leader can save the board" }),
        );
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
    // Any JSON is accepted; the server never reads the board, it only keeps it. The body
    // has to be text as well as JSON, because what is written is also forwarded to the
    // followers as it is.
    let Ok(text) = std::str::from_utf8(&bytes) else {
        tracing::debug!("not UTF-8; refused");
        return json_error(
            StatusCode::BAD_REQUEST,
            &serde_json::json!({ "error": "invalid JSON" }),
        );
    };
    if serde_json::from_str::<serde_json::Value>(text).is_err() {
        tracing::debug!(bytes = text.len(), "not JSON; refused");
        return json_error(
            StatusCode::BAD_REQUEST,
            &serde_json::json!({ "error": "invalid JSON" }),
        );
    }
    let project = state.project.clone();
    let size = bytes.len();
    let before = std::time::Instant::now();
    // One allocation, moved to the pool and handed back whole: a board can run to hundreds
    // of megabytes, and the write must not cost a second copy of it.
    let write = tokio::task::spawn_blocking(move || {
        write_board_atomically(&project, &bytes).map(|()| bytes)
    });
    match write.await {
        Ok(Ok(bytes)) => {
            tracing::debug!(
                bytes = size,
                elapsed_ms = before.elapsed().as_millis() as u64,
                "board.json written",
            );
            // The file is the truth, so the board every follower is shown is these very
            // bytes. It was UTF-8 a moment ago and the pool only read it, so this cannot
            // fail; if it somehow did, the followers are told nothing rather than told a
            // board nobody wrote.
            if let Ok(text) = std::str::from_utf8(&bytes) {
                state.sync.announce(text);
            }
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
