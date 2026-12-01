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
    // The import slice: POST /import by upload, path, image URL and hash, the GET hash
    // lookup, and — on the same path, `&job=1` — the capture jobs, which are a module of
    // this slice because they share the route and the media/ writer.
    pinboard_import::activate(&mut host);
    // The themes slice: GET /themes over the embedded set unioned with <project>/themes/.
    // Last, because it changes nothing another slice reads at activation.
    pinboard_themes::activate(&mut host);
    // One span per request: method, path, status and latency at info, the way a server's
    // access log reads. The bodies are never logged — a board is the user's, and a capture's
    // page is megabytes.
    // One line per request as the response leaves — method, path, status, latency — the
    // access log. The span the layer makes is kept (at -vv it carries the request's own
    // fields), but the INFO line states its own fields rather than relying on the
    // formatter's span prefix, so the default output is one self-contained, greppable line.
    // The span is made here rather than by tower-http's DefaultMakeSpan so its target is
    // this crate: the filter's `warn` floor disables a span targeted at `tower_http`, and a
    // disabled span prints no `request{…}` prefix on the response line.
    host.finish().layer(
        tower_http::trace::TraceLayer::new_for_http()
            .make_span_with(|request: &axum::http::Request<_>| {
                tracing::info_span!(
                    "request",
                    method = %request.method(),
                    path = %request.uri().path(),
                )
            })
            .on_response(
                |response: &axum::response::Response,
                 latency: std::time::Duration,
                 span: &tracing::Span| {
                    let _entered = span.enter();
                    tracing::info!(
                        status = response.status().as_u16(),
                        latency_ms = latency.as_millis() as u64,
                        "response",
                    );
                },
            ),
    )
}
