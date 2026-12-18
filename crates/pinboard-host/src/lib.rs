//! The composition surface: what every slice shares and the one place slices meet.
//!
//! A slice is one crate that owns a domain of HTTP routes. It contributes them through
//! `activate(host)`, called once from the binary's composition root and nowhere else. The
//! slice never imports another slice; anything two slices both need about the *project
//! folder* or the *request/response envelope* lives here.
//!
//! Units, by module:
//!
//! - [`project`] — [`Project`]: the realpath'd folder being served and the paths under it.
//!   Every write in the server goes through it, so nothing lands outside the project.
//! - [`range`] — the HTTP `Range` header, parsed into a whole file or one byte span, with
//!   the two different 416 shapes it answers.
//! - [`reply`] — the JSON error envelope (`{"error": "…"}`) and the exact status codes.
//! - [`pins`] — the two `pins/` writers (suffixing and exact) and the sha256 lookup,
//!   shared by the import and capture slices.
//! - [`config`] — [`Config`]: the user's optional configuration file, read once at startup
//!   and carried to the page.
//! - [`host`] — [`SliceHost`]: the axum `Router` a slice mounts its routes onto, plus the
//!   `Project` and anything else the slice's handlers need.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod config;
pub mod host;
pub mod pins;
pub mod project;
pub mod range;
pub mod reply;

pub use config::{Config, ConfigWarning, Loaded, Modifier};
pub use host::SliceHost;
pub use pins::{find_by_hash, sanitize, write_pin, write_pin_exact};
pub use project::{FOLDER_HEADER, FOLDER_QUERY, Project, stored_path};
pub use range::ByteRange;
pub use reply::{json_error, not_found};
