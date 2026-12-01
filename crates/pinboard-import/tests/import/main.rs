//! The import slice, ported test for test from `test/test_server.py`'s `ImportTest` and
//! `ImportUrlTest`, in one binary so the arrangement in `common` is shared.
//!
//! - [`upload`] — `POST /import?name=` and `GET /import?hash=`
//! - [`path`]   — `POST /import?path=`
//! - [`url`]    — `POST /import?url=` against a fake web on a loopback socket
//! - [`jobs`]   — `POST /import?url=…&job=1` + `GET /import?job=`, with a fake runner

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]
#![allow(
    clippy::indexing_slicing,
    reason = "a serde_json read that misses is a failed assertion, which is the test's job"
)]

mod common;
mod jobs;
mod path;
mod upload;
mod url;
