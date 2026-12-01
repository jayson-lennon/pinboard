//! The project folder: the one root every path in the server resolves against.
//!
//! `server.py` held four module globals — `PROJECT`, `BUILD`, `MEDIA`, `BOARD` — realpath'd
//! once at startup and read by every handler. [`Project`] is the same four facts as one
//! immutable value, cloned cheaply into each handler's state. Its root is canonical, so
//! "is this path inside the project?" is a prefix test on canonical paths and never a
//! string comparison a `..` can fool.
//!
//! The server never writes outside it. [`Project::inside`] is the one check every writer
//! calls before a file lands; the Python did the same with `os.path.commonpath` over
//! `realpath`s, and the Rust does it with `canonicalize` and `starts_with`.

use std::path::{Path, PathBuf};

/// The folder being served, canonicalised once. Cloned per request; cheap (`Arc` inside).
#[derive(Debug, Clone)]
pub struct Project {
    root: PathBuf,
}

impl Project {
    /// Open the folder at `dir`, canonicalising it. The folder must exist: the binary
    /// checks `--dir` before this is called, and `cwd` exists by construction.
    ///
    /// # Errors
    ///
    /// When the folder cannot be canonicalised — it does not exist, or a component of the
    /// path is not a directory. The binary turns this into its `--dir … is not a folder`
    /// exit, naming the path.
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        Ok(Self {
            root: std::fs::canonicalize(dir)?,
        })
    }

    /// The canonical root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// `board.json` in the project.
    pub fn board(&self) -> PathBuf {
        self.root.join("board.json")
    }

    /// The `media/` folder, where every imported file lands.
    pub fn media(&self) -> PathBuf {
        self.root.join("media")
    }

    /// The `themes/` folder, where a user drops a theme beside the embedded set.
    pub fn themes(&self) -> PathBuf {
        self.root.join("themes")
    }

    /// `singlefile.json`, the per-project override of the capture options.
    pub fn singlefile_config(&self) -> PathBuf {
        self.root.join("singlefile.json")
    }

    /// Resolve a request path against the root and ask whether it stays inside. Mirrors
    /// `server.py`'s `_inside_project` over `realpath`s: a path that does not exist
    /// resolves lexically (so a not-yet-written file can be tested), one that does is
    /// canonicalised (so a symlink pointing out is refused). `None` when the path escapes.
    pub fn resolve_inside(&self, relative: &str) -> Option<PathBuf> {
        let joined = self.root.join(relative);
        let canonical = std::fs::canonicalize(&joined).unwrap_or(joined.clone());
        canonical.starts_with(&self.root).then_some(joined)
    }

    /// Whether `path` (which must exist) is a regular file inside the project. The Python
    /// returned 404 for a symlink whose target lay outside the root; this does the same.
    pub fn is_file_inside(&self, path: &Path) -> bool {
        match std::fs::canonicalize(path) {
            Ok(c) => c.is_file() && c.starts_with(&self.root),
            Err(_) => false,
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use super::Project;

    #[rstest::rstest]
    fn the_root_is_canonical() {
        // Given a project opened through a path with `..` in it.
        let dir = tempfile::tempdir().expect("tempdir");
        let roundabout = dir.path().join("sub/..");
        std::fs::create_dir_all(dir.path().join("sub")).expect("mkdir");
        let project = Project::open(&roundabout).expect("open");

        // When asking for the root.
        let root = project.root();

        // Then it is the canonical path, with the `..` resolved away.
        assert_eq!(root, std::fs::canonicalize(dir.path()).expect("canonical"));
    }

    #[rstest::rstest]
    fn a_missing_dir_is_an_error() {
        // Given a path to a folder that does not exist.
        let dir = tempfile::tempdir().expect("tempdir");

        // When opening it as a project.
        let result = Project::open(&dir.path().join("nope"));

        // Then it is an error, not a project rooted at a non-existent path.
        assert!(result.is_err());
    }

    #[rstest::rstest]
    fn resolve_inside_accepts_a_path_that_stays() {
        // Given a project and a relative path under it.
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");

        // When resolving it.
        let resolved = project.resolve_inside("media/x.txt");

        // Then it is the joined path, inside the root.
        assert_eq!(resolved, Some(dir.path().join("media/x.txt")));
    }

    #[rstest::rstest]
    fn resolve_inside_refuses_a_path_that_escapes() {
        // Given a project and a relative path with enough `..` to leave it.
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");

        // When resolving it.
        let resolved = project.resolve_inside("../../etc/passwd");

        // Then it is refused.
        assert!(resolved.is_none());
    }

    #[rstest::rstest]
    fn is_file_inside_refuses_a_symlink_out_of_the_project() {
        // Given a project whose media/ holds a symlink to a file outside it.
        let dir = tempfile::tempdir().expect("tempdir");
        let outside = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        std::fs::write(outside.path().join("secret"), b"x").expect("write");
        std::fs::create_dir_all(project.media()).expect("mkdir");
        std::os::unix::fs::symlink(outside.path().join("secret"), project.media().join("link"))
            .expect("symlink");

        // When asking whether the symlink is a file inside the project.
        let inside = project.is_file_inside(&project.media().join("link"));

        // Then it is not: the target is outside, exactly as the Python's realpath check said.
        assert!(!inside);
    }
}
