//! What a URL is: a page to capture, or a file to download.
//!
//! Zotero's rule (`xpcom/mime.js`): a HEAD request names the type, never the URL's
//! extension — an extension-less image or a `.php` page would otherwise be misclassified —
//! with one exception, that a path ending in `.pdf` is a PDF however the server labels it
//! (some answer PDFs with the wrong type). A server that refuses HEAD (405/501) or never
//! answers is asked with a GET whose body is abandoned unread. Any other status is the
//! server's answer on both attempts and is raised: there is nothing to classify.

use tracing::instrument;

use crate::{PROBE_TIMEOUT, USER_AGENT};

/// What the server at a URL serves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// An HTML document, to be captured with SingleFile.
    Page,
    /// Anything else, to be downloaded as bytes.
    File,
}

/// `("page" | "file", content-type)` for `url`. The content-type is the bare MIME type,
/// lower-cased, parameters dropped.
///
/// # Errors
///
/// Every failure is one line: `fetch failed (HTTP <code>)` for a status the server refused
/// with on both attempts, `fetch failed (<error>)` for a transport that never completed.
#[instrument(level = "debug", skip_all)]
pub async fn probe(url: &str) -> Result<(Kind, String), String> {
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(PROBE_TIMEOUT)
        .build()
        .map_err(|e| format!("fetch failed ({e})"))?;
    let before = std::time::Instant::now();
    let ctype = match content_type(&client, url, reqwest::Method::HEAD).await {
        Ok(ctype) => ctype,
        // A HEAD refused outright (405/501) or never answered is retried as a GET. Any
        // other status is the answer on both attempts.
        Err(refused) if refused.retry_as_get() => {
            let why = match &refused {
                ProbeError::Status(code) => format!("HTTP {code}"),
                ProbeError::Transport(detail) => detail.clone(),
            };
            tracing::debug!(%why, "HEAD refused; asking again with GET");
            content_type(&client, url, reqwest::Method::GET)
                .await
                .map_err(status_to_error)?
        }
        Err(answer) => return Err(status_to_error(answer)),
    };
    let ctype = ctype
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    tracing::debug!(%ctype, elapsed_ms = before.elapsed().as_millis() as u64, "HEAD answered");
    if is_pdf_path(url) {
        tracing::debug!("path ends in .pdf; a PDF however the server labels it");
        return Ok((Kind::File, "application/pdf".into()));
    }
    if ctype == "text/html" || ctype == "application/xhtml+xml" {
        return Ok((Kind::Page, ctype));
    }
    Ok((Kind::File, ctype))
}

/// Why a probe request did not answer.
enum ProbeError {
    /// An HTTP status the server refused with.
    Status(u16),
    /// The request never completed: a connection error, a timeout, a bad URL.
    Transport(String),
}

impl ProbeError {
    /// Whether a GET is worth asking after this failure: the server refused a HEAD outright
    /// (405 Method Not Allowed, 501 Not Implemented) or never answered at all.
    fn retry_as_get(&self) -> bool {
        match self {
            Self::Status(405 | 501) | Self::Transport(_) => true,
            Self::Status(_) => false,
        }
    }
}

fn status_to_error(error: ProbeError) -> String {
    match error {
        ProbeError::Status(code) => format!("fetch failed (HTTP {code})"),
        ProbeError::Transport(detail) => format!("fetch failed ({detail})"),
    }
}

/// The `Content-Type` of `url`'s reply to `method`, from one request. The response is
/// dropped the moment the headers are read: a GET's body is abandoned, not downloaded.
async fn content_type(
    client: &reqwest::Client,
    url: &str,
    method: reqwest::Method,
) -> Result<String, ProbeError> {
    let response = client
        .request(method, url)
        .header("Accept", "*/*")
        .send()
        .await
        .map_err(|e| ProbeError::Transport(e.to_string()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(ProbeError::Status(status.as_u16()));
    }
    Ok(response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned())
}

/// Whether the URL's path ends in `.pdf`, case-insensitively, query and fragment dropped.
fn is_pdf_path(url: &str) -> bool {
    let path = url
        .split('#')
        .next()
        .unwrap_or(url)
        .split('?')
        .next()
        .unwrap_or(url);
    std::path::Path::new(path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
}
