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
use pinboard_host::{Config, Project, SliceHost};

/// Assemble the whole server over `project`, serving `config` to the page: every slice's
/// routes on one router.
pub fn compose(project: Project, config: Arc<Config>) -> Router {
    let mut host = SliceHost::with_config(Arc::new(project), config);
    // The static slice first: it owns `/` and the catch-all every unknown path falls to,
    // and `/` is the one response that carries the configuration.
    pinboard_static::activate(&mut host);
    // The board slice: POST /save, the one writer of board.json.
    pinboard_board::activate(&mut host);
    // The import slice: POST /import by upload, path, image URL and hash, the GET hash
    // lookup, and — on the same path, `&job=1` — the capture jobs, which are a module of
    // this slice because they share the route and the pins/ writer.
    pinboard_import::activate(&mut host);
    // The themes slice: GET /themes over the embedded set unioned with <project>/themes/.
    // Last, because it changes nothing another slice reads at activation.
    pinboard_themes::activate(&mut host);
    // One line per request as the response leaves — method, path, status, latency — the
    // access log. The line states its own fields rather than relying on the formatter's
    // span prefix, so the default output is one self-contained, greppable line; the span
    // the layer makes is what a handler's own `#[instrument]` spans nest under, so at -v
    // the work a request did reads as a tree beneath it.
    // The span is made here rather than by tower-http's DefaultMakeSpan so its target is
    // this crate: the filter's `warn` floor disables a span targeted at `tower_http`, and a
    // disabled span prints no `request{…}` prefix on the response line.
    //
    // A poll is not a request. The client's heartbeat (`/ping`), its de-dupe lookup and its
    // job/strip status checks fire on a timer, dozens a minute at rest, and each one used to
    // print a line — so the log at rest was a wall of `GET /ping` and nothing a user did
    // could be found in it. A poll's response line is emitted at trace: still there for
    // a bug hunt at -vv, out of the way at -v and below.
    host.finish()
        .layer(axum::middleware::from_fn(mark_polls))
        .layer(
            tower_http::trace::TraceLayer::new_for_http()
                .make_span_with(|request: &axum::http::Request<_>| {
                    let method = request.method().to_string();
                    let path = request.uri().path();
                    // Method and path only. The query is left to the handler's own span:
                    // a 64-char digest or a pins path on every nested line is noise, and
                    // `#[instrument]` already records the argument each branch acted on.
                    tracing::debug_span!(
                        target: "pinboard::request",
                        parent: None,
                        "request",
                        method = %method,
                        path,
                    )
                })
                .on_response(
                    |response: &axum::response::Response,
                     latency: std::time::Duration,
                     span: &tracing::Span| {
                        let _entered = span.enter();
                        let status = response.status().as_u16();
                        let latency_ms = latency.as_millis() as u64;
                        // The classification is read back from the response extensions, where
                        // the layer below put it on the way in: it travels with this one
                        // request, so it is right on any worker thread.
                        if response.extensions().get::<Poll>().is_some() {
                            tracing::trace!(
                                target: "pinboard::request",
                                status, latency_ms, "response",
                            );
                        } else {
                            tracing::info!(
                                target: "pinboard::request",
                                status, latency_ms, "response",
                            );
                        }
                    },
                ),
        )
}

/// Mark a poll's request so its access-log line can be dropped to trace. The trace layer
/// sees the request in `make_span_with` but only receives a `&Request` there, and reads the
/// response in `on_response`; this middleware sits inside it and is the one place that
/// holds both, so it stamps the classification onto the request's extensions, which axum
/// carries onto the response.
async fn mark_polls(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let method = request.method().to_string();
    let poll = is_poll(
        &method,
        request.uri().path(),
        request.uri().query().unwrap_or(""),
    );
    let mut response = next.run(request).await;
    if poll {
        response.extensions_mut().insert(Poll);
    }
    response
}

/// Present on the response when the request was a poll. See [`is_poll`].
#[derive(Clone, Copy, Debug)]
struct Poll;

/// Whether a request is the client talking to itself on a timer, rather than the user
/// asking for something. The heartbeat by path; the import slice's status and de-dupe
/// reads by the query key they carry — `job`, `strip`, `subs`, `hash` — since they share one
/// path with the `POST` that does real work. The method decides: `POST /import?url=…&job=1`
/// *starts* a capture and is the user's act, while `GET /import?job=1` only asks how it is
/// going. Pure, so the classification is unit-tested.
#[must_use]
pub fn is_poll(method: &str, path: &str, query: &str) -> bool {
    if path == "/ping" {
        return true;
    }
    method == "GET"
        && path == "/import"
        && ["job=", "strip=", "subs=", "hash="]
            .iter()
            .any(|key| query.split('&').any(|pair| pair.starts_with(key)))
}

#[cfg(test)]
mod tests {
    use rstest::rstest;

    use super::is_poll;

    #[rstest]
    #[case::heartbeat("GET", "/ping", "", true)]
    #[case::heartbeat_head("HEAD", "/ping", "", true)]
    #[case::job_status("GET", "/import", "job=3", true)]
    #[case::strip_status("GET", "/import", "strip=pins/a.mp4", true)]
    #[case::subs_status("GET", "/import", "subs=pins/a.mp4", true)]
    #[case::hash_lookup("GET", "/import", "hash=abc", true)]
    #[case::hash_among_others("GET", "/import", "x=1&hash=abc", true)]
    #[case::board_save("POST", "/save", "", false)]
    #[case::page("GET", "/", "", false)]
    #[case::themes("GET", "/themes", "", false)]
    #[case::import_upload("POST", "/import", "name=a.png", false)]
    #[case::import_path("POST", "/import", "path=/tmp/a.png", false)]
    #[case::import_capture("POST", "/import", "url=http%3A%2F%2Fx&job=1", false)]
    fn poll_classification(
        #[case] method: &str,
        #[case] path: &str,
        #[case] query: &str,
        #[case] expected: bool,
    ) {
        // Given a method, path and query.
        // When classifying the request.
        let poll = is_poll(method, path, query);

        // Then only the heartbeat and the timer-driven reads are polls.
        assert_eq!(poll, expected);
    }
}
