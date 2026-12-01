//! The JSON envelope every error answer shares, and the exact status codes the Python sent.
//!
//! `server.py` had two helpers — `_json(code, obj)` and `_not_found()` — and every error
//! in the server went through one of them. These are the same two, as axum responses, so a
//! slice's handler returns [`not_found`] and the wire bytes are what they always were.

use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::json;

/// A JSON body with the status, exactly as `_json` sent it: `Content-Type: application/json`,
/// no charset, and `Content-Length` set. The Python wrote no body for a HEAD; axum strips
/// it for us.
pub fn json_error(status: StatusCode, body: &serde_json::Value) -> Response {
    let bytes = body.to_string();
    (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response()
}

/// `404 {"error": "not found"}` — the Python's `_not_found`, verbatim.
pub fn not_found() -> Response {
    json_error(StatusCode::NOT_FOUND, &json!({ "error": "not found" }))
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    use http_body_util::BodyExt;

    use super::{json_error, not_found};

    #[rstest::rstest]
    #[tokio::test]
    async fn not_found_is_the_python_body() {
        // Given the Python's 404 helper.
        // When calling it.
        let response = not_found().into_response();

        // Then the status is 404 and the body is the exact JSON the Python sent.
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let body = response
            .into_body()
            .collect()
            .await
            .expect("body")
            .to_bytes();
        assert_eq!(&body[..], b"{\"error\":\"not found\"}");
    }

    #[rstest::rstest]
    fn json_error_sets_the_content_type_without_a_charset() {
        // Given a JSON error at any status.
        // When building it.
        let response = json_error(
            StatusCode::BAD_REQUEST,
            &serde_json::json!({ "error": "x" }),
        );

        // Then the Content-Type is exactly `application/json`, as the Python's `_json` sent it.
        let ct = response
            .headers()
            .get("content-type")
            .expect("content-type");
        assert_eq!(ct, "application/json");
    }
}
