//! The `pins/` writers: every file the project holds lands here.
//!
//! Two behaviours, exactly the Python's two:
//!
//! - [`write_pin`] — a collision gets `" (n)"` before the extension, so an upload named
//!   `dup.txt` beside an existing one becomes `dup (1).txt`. The bytes are written whole.
//! - [`write_pin_exact`] — the name is taken as given and any existing file is REPLACED,
//!   through a temp file and a rename, so a reader never sees a half-written page. A
//!   re-download must land on the file every item already references.
//!
//! Both sanitise the name the same way: path components dropped, anything outside
//! `[A-Za-z0-9._ -]` replaced by `_`, and leading/trailing spaces and dots stripped. Both
//! return the project-relative path (`pins/<name>`) and the byte count, or `None` when the
//! name sanitises to nothing. Both record what they wrote in the hash index
//! ([`hash_index`]), so a file just landed is a cache hit on the very next lookup.
//!
//! The stored name is produced as a string here — `/`-separated, because the browser fetches
//! it as a URL — while every path inside is a marked type: the `pins/` folder is a
//! [`MarkedPathBuf<Absolute>`](marked_path::MarkedPathBuf), and the name stripped off it is a
//! [`Relative`](marked_path::Relative). marked-path normalizes a relative path to the
//! platform's separator, so the `/` rewrite has to happen deliberately at this one boundary.
//!
//! Every function here runs its file work on the blocking pool: the public functions are
//! `async` and thin, and the `*_blocking` bodies they hop to are synchronous so the tests
//! can call them without a runtime.
//!
//! Logging: each public function is one `debug` span carrying its arguments (never the
//! bytes), and each `*_blocking` body emits its outcome as one event inside that span — the
//! path it chose, the collision it stepped around, the hash hit or miss. A span does not
//! follow a future across `spawn_blocking`, so the body logs through `in_scope` on the
//! span the caller entered.

use std::io::Write as _;

use marked_path::{Absolute, MarkedPathAccess as _, MarkedPathBuf};
use regex::Regex;
use tracing::instrument;

use crate::project::Project;

pub mod hash_index;
pub use hash_index::{Entry, Index, Stamp};

/// The Python's `SAFE_NAME`: every run of characters outside this set becomes one `_`.
/// Compiled once; a static pattern that fails to compile is a programming error, and the
/// one `expect` on it is at initialisation where the test suite would catch it.
#[expect(
    clippy::expect_used,
    reason = "a static regex that does not compile is a bug the tests catch"
)]
static SAFE_NAME: std::sync::LazyLock<Regex> =
    std::sync::LazyLock::new(|| Regex::new(r"[^A-Za-z0-9._ -]+").expect("a static pattern"));

/// A sanitised `pins/` file name: the basename, with unsafe runs replaced and the edges
/// trimmed. `None` when nothing survives.
pub fn sanitize(name: &str) -> Option<String> {
    // `os.path.basename(name.replace("\\", "/"))`: backslashes are separators too.
    let base = name.replace('\\', "/");
    let base = base.rsplit('/').next().unwrap_or("");
    let replaced = SAFE_NAME.replace_all(base, "_").into_owned();
    let trimmed = replaced.trim_matches([' ', '.']).to_owned();
    (!trimmed.is_empty()).then_some(trimmed)
}

/// Write `data` under `pins/` as `name`, a collision getting `" (n)"`. Returns the
/// project-relative path and byte count; `None` when the name sanitises to nothing.
///
/// The write runs on the blocking pool: a dropped file is hundreds of megabytes and the
/// request thread must stay free to answer the heartbeat. The closure owns everything it
/// touches — `Project` is a `CanonicalPath` inside, cheap to clone — so it is `'static`.
#[instrument(level = "debug", skip_all, fields(bytes = data.len()))]
pub async fn write_pin(project: &Project, name: &str, data: Vec<u8>) -> Option<(String, usize)> {
    let span = tracing::Span::current();
    let project = project.clone();
    let name = name.to_owned();
    tokio::task::spawn_blocking(move || {
        span.in_scope(|| write_pin_blocking(&project, &name, &data))
    })
    .await
    .ok()
    .flatten()
}

/// The body of [`write_pin`], synchronous and runtime-free.
fn write_pin_blocking(project: &Project, name: &str, data: &[u8]) -> Option<(String, usize)> {
    let Some(name) = sanitize(name) else {
        tracing::debug!("name sanitises to nothing; nothing written");
        return None;
    };
    let pins = project.pins();
    std::fs::create_dir_all(&pins).ok()?;
    let (stem, ext) = split_ext(&name);
    let mut candidate = pins.join(&name).ok()?;
    let mut i = 1u32;
    while candidate.as_path().exists() {
        candidate = pins.join(format!("{stem} ({i}){ext}")).ok()?;
        i += 1;
    }
    let written = relative(project, &candidate);
    if i > 1 {
        tracing::debug!(path = %written, attempts = i - 1, "name taken; stepped to the next free one");
    }
    let before = std::time::Instant::now();
    std::fs::write(&candidate, data).ok()?;
    tracing::debug!(path = %written, bytes = data.len(), elapsed_ms = before.elapsed().as_millis() as u64, "pin written");
    record_written(project, &candidate, data);
    Some((written, data.len()))
}

/// Write `data` to `pins/<name>` under that exact name, overwriting, through a temp file
/// and a rename with an fsync. `None` when the name sanitises to nothing.
///
/// On the blocking pool like [`write_pin`]; the fsync alone can be tens of milliseconds.
#[instrument(level = "debug", skip_all, fields(bytes = data.len()))]
pub async fn write_pin_exact(
    project: &Project,
    name: &str,
    data: Vec<u8>,
) -> Option<(String, usize)> {
    let span = tracing::Span::current();
    let project = project.clone();
    let name = name.to_owned();
    tokio::task::spawn_blocking(move || {
        span.in_scope(|| write_pin_exact_blocking(&project, &name, &data))
    })
    .await
    .ok()
    .flatten()
}

/// The body of [`write_pin_exact`], synchronous and runtime-free.
fn write_pin_exact_blocking(project: &Project, name: &str, data: &[u8]) -> Option<(String, usize)> {
    let Some(name) = sanitize(name) else {
        tracing::debug!("name sanitises to nothing; nothing written");
        return None;
    };
    let pins = project.pins();
    std::fs::create_dir_all(&pins).ok()?;
    let final_path = pins.join(&name).ok()?;
    let target = relative(project, &final_path);
    let replacing = final_path.as_path().exists();
    let mut tmp = tempfile::Builder::new()
        .prefix(".pin.")
        .suffix(".tmp")
        .tempfile_in(&pins)
        .ok()?;
    let before = std::time::Instant::now();
    tmp.write_all(data).ok()?;
    tmp.as_file().sync_all().ok()?;
    tmp.persist(&final_path).ok()?;
    tracing::debug!(
        path = %target,
        bytes = data.len(),
        replacing,
        elapsed_ms = before.elapsed().as_millis() as u64,
        "pin written atomically",
    );
    record_written(project, &final_path, data);
    Some((target, data.len()))
}

/// Note a just-written file in the hash index, so the next lookup finds it without reading
/// it back. Best-effort: an entry the index cannot take simply costs one re-hash later.
fn record_written(project: &Project, path: &MarkedPathBuf<Absolute>, data: &[u8]) {
    if let Some((name, entry)) = hash_index::entry_for(path, data) {
        hash_index::record(project, &name, entry);
    }
}

/// `os.path.splitext`: the extension from the last dot, or empty.
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        // `rfind` returns a char boundary, so `split_at` is always sound here; it says so
        // where a slice would have to be trusted.
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    }
}

/// The project-relative, `/`-separated name as every item stores it: `pins/<name>`.
///
/// The strip yields a native-separator [`Relative`](marked_path::Relative); the `/` rewrite
/// is what makes the stored name URL-shaped, and it happens here and nowhere else.
fn relative(project: &Project, path: &MarkedPathBuf<Absolute>) -> String {
    path.strip_prefix(project.root())
        .map_or_else(
            |_| path.to_string_lossy().into_owned(),
            |rel| rel.to_string_lossy().into_owned(),
        )
        .replace('\\', "/")
}

/// `pins/<name>` for the first file under `pins/` whose SHA-256 is `digest`, or `None`.
/// Answers from the hash index in sorted name order, re-hashing only files whose size or
/// mtime changed, and skipping symlinks and anything that is not a regular file inside
/// `pins/`. Never fails for the caller: an unreadable `pins/` is simply a miss.
///
/// On the blocking pool: a new file is always a miss, so the scan reads and hashes every
/// file in the show — seconds per gigabyte — and the request thread must not wait on it.
#[instrument(
    level = "debug",
    skip_all,
    fields(digest = &digest.chars().take(12).collect::<String>(), hit = tracing::field::Empty)
)]
pub async fn find_by_hash(project: &Project, digest: &str) -> Option<String> {
    let span = tracing::Span::current();
    let project = project.clone();
    let digest = digest.to_owned();
    let before = std::time::Instant::now();
    let inner = span.clone();
    let found = tokio::task::spawn_blocking(move || {
        inner.in_scope(|| find_by_hash_blocking(&project, &digest))
    })
    .await
    .ok()
    .flatten();
    let elapsed = before.elapsed();
    span.record("hit", found.is_some());
    match &found {
        Some(path) => tracing::debug!(path, elapsed_ms = elapsed.as_millis() as u64, "de-dupe hit"),
        None => tracing::debug!(elapsed_ms = elapsed.as_millis() as u64, "de-dupe miss"),
    }
    found
}

/// The body of [`find_by_hash`], synchronous and runtime-free: one call into the index.
fn find_by_hash_blocking(project: &Project, digest: &str) -> Option<String> {
    hash_index::find_by_hash(project, digest)
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;
    use sha2::{Digest, Sha256};

    use super::{
        find_by_hash, find_by_hash_blocking, sanitize, write_pin, write_pin_blocking,
        write_pin_exact, write_pin_exact_blocking,
    };
    use crate::Project;

    fn project() -> (Project, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (project, dir)
    }

    /// A file under pins/ written outside the writers, so a test can arrange a folder the
    /// server never produced — a file edited by hand, a corrupt index, a dotfile.
    fn seed(project: &Project, name: &str, bytes: &[u8]) {
        let pins = project.pins();
        std::fs::create_dir_all(&pins).expect("mkdir");
        std::fs::write(pins.join(name).expect("join"), bytes).expect("seed");
    }

    /// The names under pins/ that are pins: dotfiles (the hash index, a temp file) excluded.
    fn pin_names(project: &Project) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(project.pins())
            .expect("read_dir")
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| !n.starts_with('.'))
            .collect();
        names.sort();
        names
    }

    /// The sha256 of `bytes` as lowercase hex — the digest a lookup is asked for.
    fn digest_of(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    #[rstest]
    #[case::plain("a.txt", "a.txt")]
    #[case::path("../evil.txt", "evil.txt")]
    #[case::encoded("..%2Fevil.txt", "_2Fevil.txt")]
    #[case::doubled("....//....//evil.txt", "evil.txt")]
    #[case::backslash("..\\evil.txt", "evil.txt")]
    #[case::spaces("  x  ", "x")]
    #[case::dots("...", "")]
    #[case::unicode("café.md", "caf_.md")]
    fn sanitize_follows_the_python(#[case] input: &str, #[case] expected: &str) {
        // Given a raw name.
        // When sanitising it.
        let got = sanitize(input);

        // Then it is the Python's SAFE_NAME result, or None when nothing survives.
        assert_eq!(got.as_deref(), (!expected.is_empty()).then_some(expected));
    }

    #[rstest]
    fn write_pin_suffixes_a_collision() {
        // Given a project with pins/dup.txt already.
        let (project, _dir) = project();
        write_pin_blocking(&project, "dup.txt", b"one");

        // When writing another dup.txt.
        let written = write_pin_blocking(&project, "dup.txt", b"two");

        // Then it lands as "dup (1).txt" and the first is untouched.
        assert_eq!(written, Some(("pins/dup (1).txt".into(), 3)));
        assert_eq!(
            std::fs::read(project.pins().join("dup.txt").expect("join")).expect("read"),
            b"one"
        );
    }

    #[rstest]
    fn write_pin_exact_overwrites_in_place() {
        // Given a project with pins/x.txt.
        let (project, _dir) = project();
        write_pin_blocking(&project, "x.txt", b"old");

        // When writing x.txt exactly.
        let written = write_pin_exact_blocking(&project, "x.txt", b"new!");

        // Then it is the same path, with the new bytes, and no sibling.
        assert_eq!(written, Some(("pins/x.txt".into(), 4)));
        assert_eq!(
            std::fs::read(project.pins().join("x.txt").expect("join")).expect("read"),
            b"new!"
        );
        // And the only pin is x.txt: the hash index is a dotfile, not a pin.
        assert_eq!(pin_names(&project), vec!["x.txt"]);
    }

    #[rstest]
    fn an_empty_name_is_none() {
        // Given a project.
        let (project, _dir) = project();

        // When writing with a name that sanitises to nothing.
        let written = write_pin_blocking(&project, "...", b"x");

        // Then nothing is written.
        assert!(written.is_none());
    }

    #[rstest]
    fn find_by_hash_finds_the_first_match_in_sorted_order() {
        // Given two files with different bytes.
        let (project, _dir) = project();
        write_pin_blocking(&project, "collide.bin", b"AAA");
        write_pin_blocking(&project, "collide.bin", b"BBB");

        // When looking up the hash of AAA.
        let digest = digest_of(b"AAA");
        let found = find_by_hash_blocking(&project, &digest);

        // Then it is the first one.
        assert_eq!(found.as_deref(), Some("pins/collide.bin"));
    }

    #[rstest]
    fn find_by_hash_ignores_a_symlink_outside_pins() {
        // Given a board.json in the root and a symlink in pins/ pointing at it.
        let (project, dir) = project();
        std::fs::write(project.board(), b"sentinel").expect("write");
        let pins = project.pins();
        std::fs::create_dir_all(&pins).expect("mkdir");
        std::os::unix::fs::symlink(project.board(), pins.join("sneaky.txt").expect("join"))
            .expect("symlink");

        // When looking up the board's hash.
        let digest = digest_of(b"sentinel");
        let found = find_by_hash_blocking(&project, &digest);

        // Then it is a miss: the target is outside pins/.
        assert!(found.is_none());
        let _ = dir;
    }

    // The async wrappers are what the handlers call; each is proven to reach its body.

    #[rstest]
    #[tokio::test]
    async fn write_pin_awaits_the_blocking_write() {
        // Given a project.
        let (project, _dir) = project();

        // When writing through the async wrapper.
        let written = write_pin(&project, "a.txt", b"body".to_vec()).await;

        // Then the file is on disk with its bytes and the path is the one returned.
        assert_eq!(written, Some(("pins/a.txt".into(), 4)));
        assert_eq!(
            std::fs::read(project.pins().join("a.txt").expect("join")).expect("read"),
            b"body"
        );
    }

    #[rstest]
    #[tokio::test]
    async fn write_pin_exact_awaits_the_blocking_write() {
        // Given a project.
        let (project, _dir) = project();

        // When writing through the async wrapper.
        let written = write_pin_exact(&project, "b.txt", b"new".to_vec()).await;

        // Then the file is on disk under that exact name.
        assert_eq!(written, Some(("pins/b.txt".into(), 3)));
        assert_eq!(
            std::fs::read(project.pins().join("b.txt").expect("join")).expect("read"),
            b"new"
        );
    }

    #[rstest]
    #[tokio::test]
    async fn find_by_hash_awaits_the_blocking_scan() {
        // Given a file under pins/.
        let (project, _dir) = project();
        seed(&project, "c.txt", b"find me");

        // When looking up its hash through the async wrapper.
        let found = find_by_hash(&project, &digest_of(b"find me")).await;

        // Then it is found at its pins/ path.
        assert_eq!(found.as_deref(), Some("pins/c.txt"));
    }

    #[rstest]
    #[tokio::test]
    async fn find_by_hash_answers_a_miss_for_an_empty_pins() {
        // Given a project with no pins/ at all.
        let (project, _dir) = project();

        // When looking up any digest.
        let found = find_by_hash(&project, &digest_of(b"nothing")).await;

        // Then it is a miss, never an error.
        assert!(found.is_none());
    }

    #[rstest]
    fn a_stored_name_is_slash_separated() {
        // Given a project and a name that survives sanitising.
        let (project, _dir) = project();

        // When a file is written through the writers.
        let (stored, _) = write_pin_blocking(&project, "a b.txt", b"x").expect("written");

        // Then the stored name is `pins/`-prefixed with a forward slash and no backslash,
        // so the browser can fetch it as a URL on any platform.
        assert_eq!(stored, "pins/a b.txt");
        assert!(!stored.contains('\\'), "{stored}");
    }
}
