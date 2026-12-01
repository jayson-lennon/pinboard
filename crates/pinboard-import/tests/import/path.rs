//! `POST /import?path=`, ported test for test from `test/test_server.py`'s path section.

use super::common::{Serve, encode, error_of, path_of};
use axum::http::StatusCode;

#[rstest::rstest]
#[tokio::test]
async fn import_path_copies_a_local_file_into_media() {
    // Given a file in the project root, outside media/.
    let (serve, _handles) = Serve::fake();
    std::fs::write(serve.path("pasted-note.txt"), "hello from a path").expect("write");

    // When importing it by its absolute path.
    let path = serve.path("pasted-note.txt").to_string_lossy().into_owned();
    let (status, body) = serve
        .post(&format!("/import?path={}", encode(&path)), b"")
        .await;

    // Then it is copied into media/ with the same name, and the original stays.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "media/pasted-note.txt");
    assert_eq!(serve.read("media/pasted-note.txt"), b"hello from a path");
    assert!(serve.path("pasted-note.txt").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn import_path_missing_is_404() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When importing a path that exists nowhere.
    let (status, body) = serve
        .post("/import?path=%2Fnonexistent%2Fdir%2Ffile.txt", b"")
        .await;

    // Then it is 404 "not found".
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(error_of(&body), "not found");
}

#[rstest::rstest]
#[tokio::test]
async fn import_path_directory_is_400() {
    // Given a directory in the project.
    let (serve, _handles) = Serve::fake();
    std::fs::create_dir_all(serve.path("a-directory")).expect("mkdir");

    // When importing the directory's path.
    let path = serve.path("a-directory").to_string_lossy().into_owned();
    let (status, body) = serve
        .post(&format!("/import?path={}", encode(&path)), b"")
        .await;

    // Then it is 400 "not a regular file".
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&body), "not a regular file");
}

#[rstest::rstest]
#[tokio::test]
async fn import_path_relative_is_400() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When importing a relative path.
    let (status, body) = serve.post("/import?path=relative%2Ffile.txt", b"").await;

    // Then it is 400 "path must be absolute".
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&body), "path must be absolute");
}

#[rstest::rstest]
#[tokio::test]
async fn import_path_empty_is_400() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When importing with an empty path.
    let (status, body) = serve.post("/import?path=", b"").await;

    // Then it is 400 "missing path".
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&body), "missing path");
}
