//! One outbound GET, bounded, shared by the image import and the capture's file download.
//!
//! The Python's `_import_url` and `_download` were the same request with a different
//! `Accept` header and a different error envelope; this is that request once. The body is
//! read to at most [`MAX_DOWNLOAD`] + 1 bytes and then abandoned, exactly the Python's
//! `r.read(MAX_DOWNLOAD + 1)`: a 5 GB reply costs 50 MiB, not 5 GB.

use reqwest::header::{ACCEPT, CONTENT_TYPE, USER_AGENT};
use serde_json::json;
use tracing::instrument;

use crate::{MAX_DOWNLOAD, PROBE_TIMEOUT};

/// What became of a fetch.
pub enum Fetched {
    /// The reply's bare content-type (lower-cased, parameters dropped) and its bytes.
    Ok { ctype: String, data: Vec<u8> },
    /// The server answered with a non-2xx.
    Status(u16),
    /// The transport failed: refused, unreachable, timed out, a bad URL.
    Transport(String),
    /// The reply was over the limit.
    TooLarge,
}

/// GET `url` with `accept`, under the probe's timeout, reading at most the limit + 1.
#[instrument(level = "debug", skip_all, fields(outcome = tracing::field::Empty))]
pub async fn fetch(url: &str, accept: &str) -> Fetched {
    let client = match reqwest::Client::builder()
        .user_agent(USER_AGENT.as_str())
        .timeout(PROBE_TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(error) => return Fetched::Transport(error.to_string()),
    };
    tracing::debug!(%accept, timeout_s = PROBE_TIMEOUT.as_secs(), "fetching");
    let before = std::time::Instant::now();
    let response = match client.get(url).header(ACCEPT, accept).send().await {
        Ok(response) => response,
        Err(error) => {
            let detail = error.without_url().to_string();
            tracing::debug!(%detail, "fetch refused");
            return Fetched::Transport(detail);
        }
    };
    let status = response.status();
    if !status.is_success() {
        tracing::debug!(status = status.as_u16(), "fetch answered");
        return Fetched::Status(status.as_u16());
    }
    let ctype = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let mut stream = response.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = futures_util::StreamExt::next(&mut stream).await {
        match chunk {
            Ok(chunk) => {
                // Stop the moment the limit is passed: the rest of the reply is never read.
                if data.len() + chunk.len() > MAX_DOWNLOAD {
                    tracing::debug!(limit = MAX_DOWNLOAD, "fetch over the limit; abandoned");
                    return Fetched::TooLarge;
                }
                data.extend_from_slice(&chunk);
            }
            Err(error) => {
                let detail = error.without_url().to_string();
                tracing::debug!(%detail, "fetch failed mid-body");
                return Fetched::Transport(detail);
            }
        }
    }
    tracing::debug!(%ctype, bytes = data.len(), elapsed_ms = before.elapsed().as_millis() as u64, "fetched");
    Fetched::Ok { ctype, data }
}

impl Fetched {
    /// The image import's envelope: `(status, body)` for the error cases, `Ok` for a reply.
    pub fn into_image_result(
        self,
    ) -> Result<(String, Vec<u8>), (axum::http::StatusCode, serde_json::Value)> {
        use axum::http::StatusCode;
        match self {
            Self::Ok { ctype, data } => Ok((ctype, data)),
            Self::Transport(detail) => Err((
                StatusCode::BAD_GATEWAY,
                json!({ "error": "fetch failed", "detail": detail }),
            )),
            Self::Status(code) => Err((
                StatusCode::BAD_GATEWAY,
                json!({ "error": "fetch failed", "detail": format!("HTTP {code}") }),
            )),
            Self::TooLarge => Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                json!({ "error": "too large" }),
            )),
        }
    }

    /// The capture's one-line error: `fetch failed (HTTP <code>)`, `fetch failed (<error>)`,
    /// or `too large`.
    pub fn into_job_result(self) -> Result<(String, Vec<u8>), String> {
        match self {
            Self::Ok { ctype, data } => Ok((ctype, data)),
            Self::Status(code) => Err(format!("fetch failed (HTTP {code})")),
            Self::Transport(detail) => Err(format!("fetch failed ({detail})")),
            Self::TooLarge => Err("too large".into()),
        }
    }
}
