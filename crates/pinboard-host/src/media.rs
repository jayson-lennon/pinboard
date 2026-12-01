//! The `media/` writers: every file the project holds lands here.
//!
//! Two behaviours, exactly the Python's two:
//!
//! - [`write_media`] — a collision gets `" (n)"` before the extension, so an upload named
//!   `dup.txt` beside an existing one becomes `dup (1).txt`. The bytes are written whole.
//! - [`write_media_exact`] — the name is taken as given and any existing file is REPLACED,
//!   through a temp file and a rename, so a reader never sees a half-written page. A
//!   re-download must land on the file every item already references.
//!
//! Both sanitise the name the same way: path components dropped, anything outside
//! `[A-Za-z0-9._ -]` replaced by `_`, and leading/trailing spaces and dots stripped. Both
//! return the project-relative path (`media/<name>`) and the byte count, or `None` when the
//! name sanitises to nothing.

use std::io::Write as _;
use std::path::{Path, PathBuf};

use regex::Regex;
use sha2::{Digest, Sha256};

use crate::project::Project;

/// The Python's `SAFE_NAME`: every run of characters outside this set becomes one `_`.
/// Compiled once; a static pattern that fails to compile is a programming error, and the
/// one `expect` on it is at initialisation where the test suite would catch it.
#[expect(
    clippy::expect_used,
    reason = "a static regex that does not compile is a bug the tests catch"
)]
static SAFE_NAME: std::sync::LazyLock<Regex> =
    std::sync::LazyLock::new(|| Regex::new(r"[^A-Za-z0-9._ -]+").expect("a static pattern"));

/// A sanitised media/ file name: the basename, with unsafe runs replaced and the edges
/// trimmed. `None` when nothing survives.
pub fn sanitize(name: &str) -> Option<String> {
    // `os.path.basename(name.replace("\\", "/"))`: backslashes are separators too.
    let base = name.replace('\\', "/");
    let base = base.rsplit('/').next().unwrap_or("");
    let replaced = SAFE_NAME.replace_all(base, "_").into_owned();
    let trimmed = replaced.trim_matches([' ', '.']).to_owned();
    (!trimmed.is_empty()).then_some(trimmed)
}

/// Write `data` under `media/` as `name`, a collision getting `" (n)"`. Returns the
/// project-relative path and byte count; `None` when the name sanitises to nothing.
pub fn write_media(project: &Project, name: &str, data: &[u8]) -> Option<(String, usize)> {
    let name = sanitize(name)?;
    std::fs::create_dir_all(project.media()).ok()?;
    let (stem, ext) = split_ext(&name);
    let mut candidate = project.media().join(&name);
    let mut i = 1u32;
    while candidate.exists() {
        candidate = project.media().join(format!("{stem} ({i}){ext}"));
        i += 1;
    }
    std::fs::write(&candidate, data).ok()?;
    Some((relative(project, &candidate), data.len()))
}

/// Write `data` to `media/<name>` under that exact name, overwriting, through a temp file
/// and a rename with an fsync. `None` when the name sanitises to nothing.
pub fn write_media_exact(project: &Project, name: &str, data: &[u8]) -> Option<(String, usize)> {
    let name = sanitize(name)?;
    std::fs::create_dir_all(project.media()).ok()?;
    let final_path = project.media().join(&name);
    let mut tmp = tempfile::Builder::new()
        .prefix(".media.")
        .suffix(".tmp")
        .tempfile_in(project.media())
        .ok()?;
    tmp.write_all(data).ok()?;
    tmp.as_file().sync_all().ok()?;
    tmp.persist(&final_path).ok()?;
    Some((relative(project, &final_path), data.len()))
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

/// The project-relative, `/`-separated path, as every item stores it.
fn relative(project: &Project, path: &Path) -> String {
    path.strip_prefix(project.root())
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// `media/<name>` for the first file under `media/` whose SHA-256 is `digest`, or `None`.
/// Scans on demand — no index file — in sorted name order, skipping symlinks and anything
/// that is not a regular file inside `media/`. Never fails for the caller: an unreadable
/// `media/` is simply a miss.
pub fn find_by_hash(project: &Project, digest: &str) -> Option<String> {
    let names = std::fs::read_dir(project.media()).ok()?;
    let mut paths: Vec<PathBuf> = names.flatten().map(|e| e.path()).collect();
    paths.sort();
    paths
        .into_iter()
        .find_map(|path| matches_hash(project, &path, digest))
}

/// Whether `path` is a regular file inside `media/` whose bytes hash to `digest`.
fn matches_hash(project: &Project, path: &Path, digest: &str) -> Option<String> {
    // A symlink is skipped: its target may lie outside media/, and the Python's
    // `islink` check skipped it before ever opening it.
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let canonical = std::fs::canonicalize(path).ok()?;
    if !canonical.starts_with(project.media()) {
        return None;
    }
    let data = std::fs::read(path).ok()?;
    let actual = Sha256::digest(&data);
    (format!("{actual:x}") == digest).then(|| relative(project, path))
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;
    use sha2::{Digest, Sha256};

    use super::{find_by_hash, sanitize, write_media, write_media_exact};
    use crate::Project;

    fn project() -> (Project, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (project, dir)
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
    fn write_media_suffixes_a_collision() {
        // Given a project with media/dup.txt already.
        let (project, _dir) = project();
        write_media(&project, "dup.txt", b"one");

        // When writing another dup.txt.
        let written = write_media(&project, "dup.txt", b"two");

        // Then it lands as "dup (1).txt" and the first is untouched.
        assert_eq!(written, Some(("media/dup (1).txt".into(), 3)));
        assert_eq!(
            std::fs::read(project.media().join("dup.txt")).expect("read"),
            b"one"
        );
    }

    #[rstest]
    fn write_media_exact_overwrites_in_place() {
        // Given a project with media/x.txt.
        let (project, _dir) = project();
        write_media(&project, "x.txt", b"old");

        // When writing x.txt exactly.
        let written = write_media_exact(&project, "x.txt", b"new!");

        // Then it is the same path, with the new bytes, and no sibling.
        assert_eq!(written, Some(("media/x.txt".into(), 4)));
        assert_eq!(
            std::fs::read(project.media().join("x.txt")).expect("read"),
            b"new!"
        );
        assert_eq!(
            std::fs::read_dir(project.media())
                .expect("read_dir")
                .count(),
            1
        );
    }

    #[rstest]
    fn an_empty_name_is_none() {
        // Given a project.
        let (project, _dir) = project();

        // When writing with a name that sanitises to nothing.
        let written = write_media(&project, "...", b"x");

        // Then nothing is written.
        assert!(written.is_none());
    }

    #[rstest]
    fn find_by_hash_finds_the_first_match_in_sorted_order() {
        // Given two files with different bytes.
        let (project, _dir) = project();
        write_media(&project, "collide.bin", b"AAA");
        write_media(&project, "collide.bin", b"BBB");

        // When looking up the hash of AAA.
        let digest = format!("{:x}", Sha256::digest(b"AAA"));
        let found = find_by_hash(&project, &digest);

        // Then it is the first one.
        assert_eq!(found.as_deref(), Some("media/collide.bin"));
    }

    #[rstest]
    fn find_by_hash_ignores_a_symlink_outside_media() {
        // Given a board.json in the root and a symlink in media/ pointing at it.
        let (project, dir) = project();
        std::fs::write(project.board(), b"sentinel").expect("write");
        std::fs::create_dir_all(project.media()).expect("mkdir");
        std::os::unix::fs::symlink(project.board(), project.media().join("sneaky.txt"))
            .expect("symlink");

        // When looking up the board's hash.
        let digest = format!("{:x}", Sha256::digest(b"sentinel"));
        let found = find_by_hash(&project, &digest);

        // Then it is a miss: the target is outside media/.
        assert!(found.is_none());
        let _ = dir;
    }
}
