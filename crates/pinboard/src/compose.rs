//! The composition root: the one place every slice's `activate` is called.
//!
//! Mirrors the front end's boot list. Each line names the slice and the routes it mounts,
//! in dependency order — a producer before the consumer that reads what it registered.
//! There is no trait to implement and no registry to enlist in: a slice is in the server
//! because it is called here, and nowhere else in production.
//!
//! `scripts/check_architecture.mjs` is the front end's guard on this rule; for the server,
//! the rule is checked by grep (see the contract's verification table).

use std::sync::Arc;

use axum::Router;
use pinboard_host::{Project, SliceHost};

/// Assemble the whole server over `project`: every slice's routes on one router.
pub fn compose(project: Project) -> Router {
    let mut host = SliceHost::new(Arc::new(project));
    // The static slice first: it owns `/` and the catch-all every unknown path falls to.
    pinboard_static::activate(&mut host);
    // The board slice: POST /save, the one writer of board.json.
    pinboard_board::activate(&mut host);
    // The import slice: POST /import by upload, path, image URL and hash — and the
    // capture slice's job routes ride the same path, so import mounts first and capture
    // adds the job forms beside it.
    pinboard_import::activate(&mut host);
    pinboard_capture::activate(&mut host);
    // The themes slice: GET /themes and the themes/ tree, embedded ∪ disk.
    pinboard_themes::activate(&mut host);
    host.finish()
}
