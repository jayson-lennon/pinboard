//! The static slice: everything a GET or HEAD answers that is not another slice's route.
//!
//! The lookup order, with the embedded table standing where a build folder would:
//!
//! 1. `/` is the embedded `index.html`, with the user's configuration as one inline JSON
//!    `<script>` ahead of the bundle (see [`serve::splice_config`]).
//! 2. `/ping` is a bodiless 204 �� before the fallthrough, so a project file named `ping`
//!    can never shadow it.
//! 3. `/board.json` with no board yet is a 204, so the browser console stays clean on a
//!    fresh project; once saved it is an ordinary project file.
//! 4. A project file at the path wins — `pins/…`, `board.json`, or anything a user dropped
//!    in the root. This is what let a user override one asset, and it still does.
//! 5. Else an embedded asset. Else 404.
//!
//! Every file answer carries `Accept-Ranges`, `Cache-Control: no-cache`, the
//! charset-carrying `Content-Type`, the one accepted `Range` form with its two different
//! 416 answers, and 64 KiB chunks. A project file carries `Last-Modified` from its mtime;
//! an embedded asset has no mtime and carries none.
//!
//! A symlink under the project is served wherever its target lives. A media pool is shared
//! across projects by linking files into `pins/`, and that target is outside the project by
//! design; a link whose target is missing is a 404.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

mod serve;

pub use serve::{CONFIG_SCRIPT_ID, splice_config};

use std::sync::Arc;

use axum::routing::get;
use pinboard_host::{Config, Project, SliceHost};

/// The slice's handler state: the project and the user's configuration, shared by reference.
#[derive(Clone)]
pub struct StaticState {
    project: Arc<Project>,
    config: Arc<Config>,
}

/// Mount the static routes. The slice owns `/`, `/ping`, and the catch-all every path no
/// other slice claimed falls to. A HEAD shares the GET's resolution through its own route.
pub fn activate(host: &mut SliceHost) {
    let state = StaticState {
        project: Arc::clone(host.project()),
        config: Arc::clone(host.config()),
    };
    host.mount(
        axum::Router::new()
            .route("/", get(serve::root).head(serve::root_head))
            .route("/ping", get(serve::ping).head(serve::ping))
            .route("/{*path}", get(serve::fallback).head(serve::fallback_head))
            .with_state(state),
    );
}
