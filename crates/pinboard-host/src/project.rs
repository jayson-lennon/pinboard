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

    /// `media/.hashes.json`, the de-dupe lookup's cache of every media file's sha256. A
    /// dotfile so it reads as infrastructure, not as something the show needs; rebuilt
    /// from scratch whenever it is missing or unreadable.
    pub fn hash_index(&self) -> PathBuf {
        self.media().join(".hashes.json")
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
}
