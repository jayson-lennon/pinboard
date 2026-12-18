//! The handlers, one per branch of the GET dispatch; the shared file-serving path is
//! [`reply`].
//!
//! A HEAD shares each GET's handler through axum's `.head(...)` routing, so the method is
//! known at the route rather than sniffed from a header: the head handlers call the same
//! resolution and drop the body.

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use marked_path::{Absolute, MarkedPathAccess as _, MarkedPathBuf, Relative};
use pinboard_assets::Asset;
use pinboard_host::Config;
use pinboard_host::range::{ByteRange, RangeError};
use pinboard_host::{FOLDER_HEADER, Project, json_error};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tracing::instrument;

use crate::StaticState;

/// The app document's name, as a request path and as an asset name. `/`, `""` and this
/// path are the one page; it is the one response that carries the configuration.
const DOCUMENT: &str = "index.html";

/// `/` and `""`: the embedded `index.html`, whatever the project folder holds at that path,
/// with the configuration script ahead of the bundle.
pub async fn root(State(state): State<StaticState>, headers: HeaderMap) -> Response {
    let resolved = resolve(&state.project, DOCUMENT).await;
    reply(resolved, &headers, false, Some(&state.config)).await
}

/// `/ping`: a bodiless 204 carrying the served folder's token. The front end's liveness
/// probe — the only way it can fail is the server not being there to answer it — so it is
/// answered before any disk lookup. The token is read from the [`Project`] built at startup;
/// nothing is canonicalised or stat'd here, so a busy server still answers at once.
pub async fn ping(State(state): State<StaticState>) -> Response {
    let mut response = StatusCode::NO_CONTENT.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_LENGTH,
        header::HeaderValue::from_static("0"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    // A `HeaderValue` from a hex string is always ASCII and allocation-free of validation
    // failure, so a missing token would be a bug in `Project`, not a request-dependent case.
    if let Ok(value) = header::HeaderValue::from_str(state.project.folder_token()) {
        headers.insert(FOLDER_HEADER, value);
    }
    response
}

/// Every other GET: the fallthrough, project file first, embedded asset second.
pub async fn fallback(
    State(state): State<StaticState>,
    Path(path): Path<String>,
    headers: HeaderMap,
) -> Response {
    let resolved = resolve(&state.project, &path).await;
    let config = (path == DOCUMENT).then_some(state.config.as_ref());
    reply(resolved, &headers, false, config).await
}

/// The HEAD twins: the same resolution and headers, no body.
pub async fn root_head(State(state): State<StaticState>, headers: HeaderMap) -> Response {
    let resolved = resolve(&state.project, DOCUMENT).await;
    reply(resolved, &headers, true, Some(&state.config)).await
}

/// [`fallback`] for a HEAD.
pub async fn fallback_head(
    State(state): State<StaticState>,
    Path(path): Path<String>,
    headers: HeaderMap,
) -> Response {
    let resolved = resolve(&state.project, &path).await;
    let config = (path == DOCUMENT).then_some(state.config.as_ref());
    reply(resolved, &headers, true, config).await
}

/// What a request path resolved to.
enum Resolved {
    /// No board yet: the 204 a fresh project gets.
    NoBoard,
    /// A regular file under the project, canonicalised — so a symlink is resolved to
    /// whatever it points at, wherever that is.
    ProjectFile {
        path: MarkedPathBuf<Absolute>,
        size: u64,
        modified: Option<std::time::SystemTime>,
    },
    /// An embedded asset.
    Embedded(Asset),
    /// Nothing: 404.
    Missing,
}

/// The lookup order: the 204 for a missing board, a project file, an embedded asset,
/// else nothing. A symlink under the project is served wherever its target lives: a media
/// pool is shared across projects by linking files into `pins/`, and that target is
/// outside the project by design. A symlink whose target is missing is nothing.
///
/// One `debug` line naming the source that answered: a page load asks for dozens of
/// assets, so the line says only which of the three it was and whether it came from disk
/// — the embedded bundle is the same on every request and says no more than its name.
#[instrument(level = "debug", skip_all)]
async fn resolve(project: &Project, path: &str) -> Resolved {
    if path == "board.json"
        && !tokio::fs::metadata(project.board())
            .await
            .is_ok_and(|meta| meta.is_file())
    {
        tracing::debug!("no board.json yet; 204");
        return Resolved::NoBoard;
    }
    let local = MarkedPathBuf::<Relative>::new(path).ok().map(|rel| {
        project
            .root()
            .clone()
            .into_marked()
            .join_relative(&rel.as_marked_path())
    });
    if let Some(resolved) = project_file(project, local.as_ref()).await {
        if let Resolved::ProjectFile { size, .. } = &resolved {
            tracing::debug!(bytes = size, "serving a project file");
        }
        return resolved;
    }
    match pinboard_assets::find(path) {
        Some(asset) => Resolved::Embedded(asset),
        None => {
            tracing::debug!("nothing by that name; 404");
            Resolved::Missing
        }
    }
}

/// A project file at `local` when it is a regular file. The path is canonicalised, so a
/// symlink is followed to its target wherever that lives — there is no check that the
/// target is inside the project. Only the requested path decides what is infrastructure:
/// the dotfile rule reads `local`'s own components, never the target's, so a link whose
/// target sits under a dot-directory outside the project is still served.
async fn project_file(
    project: &Project,
    local: Option<&MarkedPathBuf<Absolute>>,
) -> Option<Resolved> {
    let local = local?;
    // A dotfile under the project is infrastructure, not a thing the show serves: the
    // de-dupe hash index (`pins/.hashes.json`), an editor's swap file, a `.git` folder.
    if is_hidden_inside(project, local) {
        return None;
    }
    let canonical = tokio::fs::canonicalize(local).await.ok()?;
    let canonical = MarkedPathBuf::<Absolute>::new(canonical).ok()?;
    let meta = tokio::fs::metadata(&canonical).await.ok()?;
    if !meta.is_file() {
        return None;
    }
    Some(Resolved::ProjectFile {
        path: canonical,
        size: meta.len(),
        modified: meta.modified().ok(),
    })
}

/// Whether any component of `path` below the project root starts with `.`. The root itself
/// is not examined — a project may live in a dot-directory — only what is under it.
fn is_hidden_inside(project: &Project, path: &MarkedPathBuf<Absolute>) -> bool {
    path.strip_prefix(project.root())
        .is_ok_and(|under| under.components().any(is_dot_component))
}

/// A path component that is a normal name starting with `.` — `.` and `..` are not names.
fn is_dot_component(component: std::path::Component) -> bool {
    matches!(component, std::path::Component::Normal(name) if name.to_string_lossy().starts_with('.'))
}

/// Parse the Range against the resolved size, answer the two 416s in their two shapes,
/// and otherwise send the headers and (for a GET) the bytes.
async fn reply(
    resolved: Resolved,
    headers: &HeaderMap,
    head: bool,
    config: Option<&Config>,
) -> Response {
    let (size, ctype, modified, source) = match resolved {
        Resolved::NoBoard => return no_board(),
        Resolved::Missing => {
            return json_error(
                StatusCode::NOT_FOUND,
                &serde_json::json!({ "error": "not found" }),
            );
        }
        Resolved::ProjectFile {
            path,
            size,
            modified,
        } => {
            let ctype = pinboard_assets::content_type_for(&path.to_string_lossy());
            (size, ctype, modified, Source::Disk(path))
        }
        Resolved::Embedded(asset) => (
            asset.bytes.len() as u64,
            asset.content_type.to_owned(),
            None,
            Source::Embedded(asset),
        ),
    };
    // The document carries the configuration ahead of its first script. The whole text is
    // needed to find that spot, so the splice replaces the range machinery for this one
    // response: the page asks for all of it, and a Range on a modified document would be a
    // range into a body the client never saw.
    if let Some(config) = config {
        return document(source, &ctype, modified, config, head).await;
    }
    let range = match ByteRange::parse(range_header(headers), size) {
        Ok(range) => range,
        Err(RangeError::Unsupported) => return unsupported_range_416(),
        Err(RangeError::Unsatisfiable { size }) => return bare_416(size),
    };
    let (status, content_range, len) = match range {
        ByteRange::Whole => (StatusCode::OK, None, size),
        ByteRange::Partial { start, end } => {
            // A pins item scrubbing asks for many small ranges; trace, so they are there
            // when a range bug is being chased and never in the way otherwise.
            tracing::trace!(start, end, total = size, "range");
            (
                StatusCode::PARTIAL_CONTENT,
                Some(format!("bytes {start}-{end}/{size}")),
                end - start + 1,
            )
        }
    };
    // A HEAD carries the headers and no body.
    if head {
        return file_headers(status, &ctype, content_range, len, modified, Body::empty());
    }
    // A file stat'd then removed before the open is a 404, not a crash: the race is the
    // user's delete, and the next request finds nothing either.
    let Some(body) = body_from(source, &range).await else {
        return json_error(
            StatusCode::NOT_FOUND,
            &serde_json::json!({ "error": "not found" }),
        );
    };
    file_headers(status, &ctype, content_range, len, modified, body)
}

/// Where the bytes come from.
enum Source {
    /// A file on disk, streamed from the range's start.
    Disk(MarkedPathBuf<Absolute>),
    /// The embedded table; the slice for the range is taken in memory.
    Embedded(Asset),
}

/// The body for a GET: a disk file streamed in 64 KiB chunks from the range's start, or
/// the embedded bytes sliced to the range. `None` when the file vanished before the open.
async fn body_from(source: Source, range: &ByteRange) -> Option<Body> {
    match source {
        Source::Disk(path) => {
            let mut file = tokio::fs::File::open(path).await.ok()?;
            let reader = match *range {
                ByteRange::Whole => file.take(u64::MAX),
                ByteRange::Partial { start, end } => {
                    file.seek(std::io::SeekFrom::Start(start)).await.ok()?;
                    file.take(end - start + 1)
                }
            };
            Some(Body::from_stream(
                tokio_util::io::ReaderStream::with_capacity(reader, 64 * 1024),
            ))
        }
        Source::Embedded(asset) => match *range {
            ByteRange::Whole => Some(Body::from(asset.bytes)),
            ByteRange::Partial { start, end } => Some(Body::from(
                asset
                    .bytes
                    .get(start as usize..=end as usize)
                    .unwrap_or(&[]),
            )),
        },
    }
}

/// The app document with the configuration script spliced in ahead of the bundle, served
/// whole whatever `Range` asked for. A HEAD carries its headers and no body. A document
/// that could not be read (it vanished between the stat and the open) is a 404, as for any
/// other file.
///
/// The script is `type="application/json"`: the browser parses nothing from it, so a value
/// that read as markup is inert, and the page reads it by element. Its body is the JSON
/// [`Config::script_json`] writes, with `<` escaped so no string in it can close the tag.
async fn document(
    source: Source,
    ctype: &str,
    modified: Option<std::time::SystemTime>,
    config: &Config,
    head: bool,
) -> Response {
    let Some(bytes) = whole(source).await else {
        return json_error(
            StatusCode::NOT_FOUND,
            &serde_json::json!({ "error": "not found" }),
        );
    };
    let page = splice_config(&bytes, &config.script_json());
    if head {
        return file_headers(
            StatusCode::OK,
            ctype,
            None,
            page.len() as u64,
            modified,
            Body::empty(),
        );
    }
    file_headers(
        StatusCode::OK,
        ctype,
        None,
        page.len() as u64,
        modified,
        Body::from(page),
    )
}

/// The whole of a source's bytes, or `None` when a disk file could not be opened.
async fn whole(source: Source) -> Option<Vec<u8>> {
    match source {
        Source::Disk(path) => tokio::fs::read(path).await.ok(),
        Source::Embedded(asset) => Some(asset.bytes.to_vec()),
    }
}

/// The `id` of the element the page reads the configuration from.
pub const CONFIG_SCRIPT_ID: &str = "pinboard-config";

/// `page` with `<script id="pinboard-config" type="application/json">…</script>` placed
/// ahead of the first `<script` in it, so the bundle — a module script, deferred by
/// default — evaluates with the configuration already on the document. The JSON's `<`
/// is escaped as `\u003c`, which is the same character to a JSON parser and cannot end
/// the tag. A page with no `<script` at all has the element appended to `</body>`, or at
/// its end; a page with neither is served as it is.
#[must_use]
pub fn splice_config(page: &[u8], json: &str) -> Vec<u8> {
    let json = json.replace('<', "\\u003c");
    let script =
        format!("<script id=\"{CONFIG_SCRIPT_ID}\" type=\"application/json\">{json}</script>");
    let text = String::from_utf8_lossy(page).into_owned();
    let at = match text.find("<script") {
        Some(at) => at,
        None => match text.rfind("</body>") {
            Some(at) => at,
            None => return page.to_vec(),
        },
    };
    // `at` is a `find` offset, so it is a char boundary; `split_at` is the non-panicking
    // way to say so.
    let (head, tail) = text.split_at(at);
    let mut out = String::with_capacity(text.len() + script.len());
    out.push_str(head);
    out.push_str(&script);
    out.push_str(tail);
    out.into_bytes()
}

/// A file answer's headers, in order: Content-Type (charset included), Accept-Ranges,
/// Cache-Control, Last-Modified when there is one, Content-Range on a 206, Content-Length.
fn file_headers(
    status: StatusCode,
    ctype: &str,
    content_range: Option<String>,
    len: u64,
    modified: Option<std::time::SystemTime>,
    body: Body,
) -> Response {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let headers = response.headers_mut();
    if let Ok(value) = header::HeaderValue::from_str(ctype) {
        headers.insert(header::CONTENT_TYPE, value);
    }
    headers.insert(
        header::ACCEPT_RANGES,
        header::HeaderValue::from_static("bytes"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-cache"),
    );
    if let Some(modified) = modified
        && let Ok(value) = header::HeaderValue::from_str(&httpdate::fmt_http_date(modified))
    {
        headers.insert(header::LAST_MODIFIED, value);
    }
    if let Some(content_range) = content_range
        && let Ok(value) = header::HeaderValue::from_str(&content_range)
    {
        headers.insert(header::CONTENT_RANGE, value);
    }
    if let Ok(value) = header::HeaderValue::from_str(&len.to_string()) {
        headers.insert(header::CONTENT_LENGTH, value);
    }
    response
}

/// The JSON-bodied 416 for a malformed `Range`.
fn unsupported_range_416() -> Response {
    json_error(
        StatusCode::RANGE_NOT_SATISFIABLE,
        &serde_json::json!({ "error": "unsupported range" }),
    )
}

/// The bare 416 for an unsatisfiable range: no body, `Content-Range: bytes */<size>`,
/// `Content-Length: 0`.
fn bare_416(size: u64) -> Response {
    let mut response = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
    let headers = response.headers_mut();
    if let Ok(value) = header::HeaderValue::from_str(&format!("bytes */{size}")) {
        headers.insert(header::CONTENT_RANGE, value);
    }
    headers.insert(
        header::CONTENT_LENGTH,
        header::HeaderValue::from_static("0"),
    );
    response
}

/// The 204 for a project with no board yet.
fn no_board() -> Response {
    let mut response = StatusCode::NO_CONTENT.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_LENGTH,
        header::HeaderValue::from_static("0"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

fn range_header(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::RANGE)?.to_str().ok()
}
