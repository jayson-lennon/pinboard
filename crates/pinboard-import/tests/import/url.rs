//! `POST /import?url=`, ported test for test from `test/test_server.py`'s `ImportUrlTest`.
//! A fake web on a loopback socket stands in for the internet; nothing leaves the machine.

use super::common::{PAGE_PNG, Serve, Web, encode, error_of, path_of};
use axum::http::StatusCode;

#[rstest::rstest]
#[tokio::test]
async fn import_url_downloads_an_image_into_media() {
    // Given a web serving an image at /pic.png.
    let (serve, handles) = Serve::fake();
    let web = Web::start(handles.requests.clone()).await;

    // When importing that image by URL.
    let (status, body) = serve
        .post(
            &format!("/import?url={}", encode(&web.url("/pic.png"))),
            b"",
        )
        .await;

    // Then it lands in media/ under the URL's name with the reply's bytes.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "media/pic.png");
    assert_eq!(serve.read("media/pic.png"), PAGE_PNG);
}

#[rstest::rstest]
#[tokio::test]
async fn import_url_strips_the_query_string_from_the_name() {
    // Given a web serving an image at /pic.png.
    let (serve, handles) = Serve::fake();
    let web = Web::start(handles.requests.clone()).await;

    // When importing it with a query string.
    let (status, body) = serve
        .post(
            &format!(
                "/import?url={}",
                encode(&web.url("/pic.png?c=ex-abc_123&x=1"))
            ),
            b"",
        )
        .await;

    // Then the name is the path segment, never the query.
    assert_eq!(status, StatusCode::OK);
    let name = path_of(&body);
    assert!(name.starts_with("media/pic"), "{name}");
    assert!(!name.contains('?'), "{name}");
    assert!(!name.contains("c=ex"), "{name}");
}

#[rstest::rstest]
#[tokio::test]
async fn import_url_adds_the_mime_extension_when_the_url_has_none() {
    // Given a web serving a JPEG at /noext.
    let (serve, handles) = Serve::fake();
    let web = Web::start(handles.requests.clone()).await;

    // When importing it.
    let (status, body) = serve
        .post(
            &format!("/import?url={}", encode(&web.url("/noext?id=7"))),
            b"",
        )
        .await;

    // Then the file gets the MIME type's extension.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "media/noext.jpg");
}

#[rstest::rstest]
#[tokio::test]
async fn import_url_rejects_an_html_reply_with_415() {
    // Given a web serving HTML at /page.
    let (serve, handles) = Serve::fake();
    let web = Web::start(handles.requests.clone()).await;

    // When importing it as an image.
    let (status, body) = serve
        .post(&format!("/import?url={}", encode(&web.url("/page"))), b"")
        .await;

    // Then it is 415 "not an image" and nothing is written.
    assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert_eq!(error_of(&body), "not an image");
    assert!(!serve.path("media/page").exists());
}

#[rstest::rstest]
#[case::file("file:///etc/passwd")]
#[case::ftp("ftp://example.com/x.png")]
#[case::gopher("gopher://x")]
#[tokio::test]
async fn import_url_rejects_a_non_http_scheme_with_400(#[case] bad: &str) {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When importing a non-http(s) URL.
    let (status, body) = serve
        .post(&format!("/import?url={}", encode(bad)), b"")
        .await;

    // Then it is 400 "unsupported scheme".
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    assert_eq!(error_of(&body), "unsupported scheme", "{bad}");
}

#[rstest::rstest]
#[tokio::test]
async fn import_url_unreachable_is_502() {
    // Given a port nothing listens on: bind, read the port, close.
    let port = {
        use std::net::TcpListener as Std;
        let socket = Std::bind("127.0.0.1:0").expect("bind");
        socket.local_addr().expect("addr").port()
    };
    let (serve, _handles) = Serve::fake();

    // When importing from it.
    let (status, body) = serve
        .post(
            &format!(
                "/import?url={}",
                encode(&format!("http://127.0.0.1:{port}/x.png"))
            ),
            b"",
        )
        .await;

    // Then it is 502 "fetch failed".
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&body), "fetch failed");
}

#[rstest::rstest]
#[tokio::test]
async fn import_url_404_is_502() {
    // Given a web that 404s everything it does not know.
    let (serve, handles) = Serve::fake();
    let web = Web::start(handles.requests.clone()).await;

    // When importing a path it does not have.
    let (status, body) = serve
        .post(
            &format!("/import?url={}", encode(&web.url("/missing.png"))),
            b"",
        )
        .await;

    // Then it is 502 "fetch failed".
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&body), "fetch failed");
}

#[rstest::rstest]
#[tokio::test]
async fn import_url_refuses_an_oversized_image_with_413() {
    // Given a web whose /big.png is over the limit.
    let (serve, handles) = Serve::fake();
    let web = Web::start(handles.requests.clone()).await;

    // When importing it.
    let (status, body) = serve
        .post(
            &format!("/import?url={}", encode(&web.url("/big.png"))),
            b"",
        )
        .await;

    // Then it is 413 "too large" and nothing is written.
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(error_of(&body), "too large");
    assert!(!serve.path("media/big.png").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn import_url_empty_is_400() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When importing with an empty url.
    let (status, body) = serve.post("/import?url=", b"").await;

    // Then it is 400 "unsupported scheme": an empty url is kept as its own branch.
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&body), "unsupported scheme");
}
