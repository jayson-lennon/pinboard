//! The host a slice mounts its routes onto.
//!
//! `activate(host)` is the one contribution surface, mirroring the front end's slice rule:
//! a slice crate exports it, the binary's composition root is the only caller, and a slice
//! never reaches into another. The surface is deliberately small — a router to mount on,
//! the project every handler needs, and a typed state the slice owns and reads back.
//!
//! No trait, no registry: each slice declares the signature it needs. The convention is
//! `pub fn activate(host: &mut SliceHost)`, and a slice that can fail to activate returns
//! `Result`, which composition propagates.

use std::sync::Arc;

use axum::Router;

use crate::config::Config;
use crate::project::Project;

/// What a slice is handed at activation: the router being assembled, the project being
/// served, and the user's configuration the document carries. A slice mounts its routes and, if its handlers need state, adds it as a
/// [`axum::extract::State`] extension scoped to its own routes.
#[derive(Clone)]
pub struct SliceHost {
    router: Router,
    project: Arc<Project>,
    config: Arc<Config>,
}

impl SliceHost {
    /// A host over an empty router, serving `project`. Composition creates this and hands
    /// it to each slice in turn.
    pub fn new(project: Arc<Project>) -> Self {
        Self::with_config(project, Arc::new(Config::default()))
    }

    /// A host over an empty router, serving `project`, whose document carries `config`.
    /// The binary calls this with the file it read at startup; [`new`](Self::new) is the
    /// same host on the defaults, which is what a test with no file wants.
    pub fn with_config(project: Arc<Project>, config: Arc<Config>) -> Self {
        Self {
            router: Router::new(),
            project,
            config,
        }
    }

    /// The project being served.
    pub fn project(&self) -> &Arc<Project> {
        &self.project
    }

    /// The user's configuration the page is served with.
    pub fn config(&self) -> &Arc<Config> {
        &self.config
    }

    /// Mount a slice's sub-router at the root. The slice's routes are merged in; a route
    /// path that collides with one already mounted is a composition error axum raises at
    /// [`SliceHost::finish`], not something this method papered over.
    pub fn mount(&mut self, routes: Router) {
        let base = std::mem::take(&mut self.router);
        self.router = base.merge(routes);
    }

    /// The assembled router, for the binary to serve.
    pub fn finish(self) -> Router {
        self.router
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use std::sync::Arc;

    use axum::Router;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use axum::routing::get;

    use super::SliceHost;
    use crate::Project;
    use crate::config::Config;

    /// A host over a fresh scratch project, with the scratch folder's guard handed back so the
    /// test owns it: dropped at the end of the test, the folder is removed. (It was once
    /// `mem::forget`ted on the theory that the router needed the folder to outlive the test —
    /// it does not; `Project::open` reads what it needs up front — which left two empty
    /// `.tmp*` dirs in the temp dir on every `cargo test`.)
    fn host() -> (SliceHost, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        (SliceHost::new(project), dir)
    }

    #[rstest::rstest]
    #[tokio::test]
    async fn a_slice_mounts_its_routes() {
        // Given an empty host.
        let (mut host, _dir) = host();

        // When a slice mounts a route.
        host.mount(Router::new().route("/x", get(|| async { "x" })));

        // Then the finished router serves it.
        let request = Request::builder()
            .uri("/x")
            .body(Body::empty())
            .expect("request");
        let response = tower::ServiceExt::oneshot(host.finish(), request)
            .await
            .expect("oneshot");
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[rstest::rstest]
    fn the_project_is_handed_through() {
        // Given a host over a project.
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let host = SliceHost::new(project.clone());

        // When asking for the project.
        let got = host.project();

        // Then it is the same project, by Arc pointer.
        assert!(std::ptr::eq(Arc::as_ptr(got), Arc::as_ptr(&project)));
        drop(host);
        drop(dir);
    }

    #[rstest::rstest]
    fn a_host_built_without_a_config_carries_the_defaults() {
        // Given a host built with only a project, the way a test with no file builds one.
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let host = SliceHost::new(project);

        // When asking for the configuration.
        let got = host.config();

        // Then it is the defaults, so every existing test's document is the old one.
        assert_eq!(**got, Config::default());
        drop(host);
        drop(dir);
    }

    #[rstest::rstest]
    fn the_config_is_handed_through() {
        // Given a host built with a configuration that is not the defaults.
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Arc::new(Project::open(dir.path()).expect("open"));
        let config = Arc::new(Config {
            zoom_step: 3.0,
            ..Config::default()
        });
        let host = SliceHost::with_config(project, Arc::clone(&config));

        // When asking for the configuration.
        let got = host.config();

        // Then it is the same configuration, by Arc pointer.
        assert!(std::ptr::eq(Arc::as_ptr(got), Arc::as_ptr(&config)));
        drop(host);
        drop(dir);
    }
}
