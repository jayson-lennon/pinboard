//! The board slice: `POST /save`, the one writer of `board.json`.
//!
//! A port of `server.py`'s `_save`. The body must parse as JSON — any JSON, the server
//! does not read it — and is written through a temp file and a rename, so a crash mid-save
//! leaves the previous board intact and never a half-written one. The temp file lands in
//! the project root beside its destination (the rename must stay on one filesystem) and
//! is removed on any failure, so a project never accumulates `.board.*.tmp` strays.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

use std::sync::Arc;

use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use pinboard_host::{Project, SliceHost, json_error};
use std::io::Write as _;

/// The slice's handler state.
#[derive(Clone)]
pub struct BoardState {
    project: Arc<Project>,
}

/// Mount `POST /save`.
pub fn activate(host: &mut SliceHost) {
    let state = BoardState {
        project: Arc::clone(host.project()),
    };
    host.mount(
        axum::Router::new()
            .route("/save", axum::routing::post(save))
            .with_state(state),
    );
}

/// `POST /save`: validate, write atomically, answer `{"ok": true}`.
async fn save(State(state): State<BoardState>, body: Body) -> Response {
    // Unbounded: the Python read `Content-Length` bytes with no cap, the server is
    // local-only, and a board is the user's to grow. `to_bytes` has no limit-free form, so
    // `usize::MAX` stands for "no limit"; a transport error mid-body still fails below.
    let bytes = match axum::body::to_bytes(body, usize::MAX).await {
        Ok(bytes) => bytes,
        Err(error) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                &serde_json::json!({ "error": "could not read the body", "detail": error.to_string() }),
            );
        }
    };
    // Any JSON is accepted; the server never reads the board, it only keeps it.
    if serde_json::from_slice::<serde_json::Value>(&bytes).is_err() {
        return json_error(
            StatusCode::BAD_REQUEST,
            &serde_json::json!({ "error": "invalid JSON" }),
        );
    }
    match write_board_atomically(&state.project, &bytes) {
        Ok(()) => axum::Json(serde_json::json!({ "ok": true })).into_response(),
        Err(error) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            &serde_json::json!({ "error": "could not write board.json", "detail": error.to_string() }),
        ),
    }
}

/// The Python's temp-file-then-rename, with the same prefix and suffix so a stray is
/// recognisable. Written, flushed, fsynced, renamed; the temp is removed on any failure.
///
/// Std IO, not tokio's: a board is kilobytes, the two syscalls this blocks on are the
/// fsync and the rename the atomicity depends on, and `NamedTempFile::persist` is the
/// one rename that also cleans up on failure.
fn write_board_atomically(project: &Project, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = tempfile::Builder::new()
        .prefix(".board.")
        .suffix(".tmp")
        .tempfile_in(project.root())?;
    tmp.write_all(bytes)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    tmp.persist(project.board()).map_err(|e| e.error)?;
    Ok(())
}
