//! The project folder: the one root every path in the server resolves against.
//!
//! `server.py` held four module globals — `PROJECT`, `BUILD`, `MEDIA`, `BOARD` — realpath'd
//! once at startup and read by every handler. [`Project`] is the same facts as one immutable
//! value, cloned cheaply into each handler's state. Its root is a [`CanonicalPath`], so "is
//! this path inside the project?" is a prefix test on canonical paths and never a string
//! comparison a `..` can fool, and the compiler keeps an absolute root, a file inside the
//! project, and a stored relative name from being mixed.
//!
//! The server never writes outside it. [`Project::root`] is the base every writer joins
//! onto, and the static slice re-canonicalises a request path and refuses one that leaves it.

use std::path::Path;

use marked_path::{
    Absolute, CanonicalPath, MarkedPath, MarkedPathAccess as _, MarkedPathBuf, Relative,
};

/// The response header every `/ping` answer carries: the served folder's
/// [`Project::folder_token`]. A page records it at boot and compares it on each later answer,
/// so a page loaded from one project can tell that the server now serves another.
pub const FOLDER_HEADER: &str = "x-pinboard-folder";

/// The query key `POST /save` carries the folder token under. A save naming any other folder
/// (or none at all) is refused, so a page the server has moved out from under cannot write.
pub const FOLDER_QUERY: &str = "folder";

/// The folder holding a project's files, where every dropped, picked and pasted file lands.
const PINS_DIR: &str = "pins";

/// The stored `src` prefix every file-backed item carries: `pins/<name>`. A string, not a
/// marked path: the client holds it as a URL-shaped name and the separator check is textual.
const PINS_PREFIX: &str = "pins/";

/// The folder being served, canonicalised once. Cloned per request; cheap (`Arc` inside).
#[derive(Debug, Clone)]
pub struct Project {
    root: CanonicalPath,
    folder: String,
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
    pub fn open<P: AsRef<Path>>(dir: P) -> Result<Self, marked_path::PathError> {
        let root = CanonicalPath::from_path(dir)?;
        let folder = encode_folder(root.as_path());
        Ok(Self { root, folder })
    }

    /// The canonical root.
    pub fn root(&self) -> &CanonicalPath {
        &self.root
    }

    /// The root as an ASCII-safe token: the canonical path's bytes in lowercase hex. It is
    /// computed once at [`Project::open`], because the folder cannot change while the server
    /// runs. Hex rather than the path itself because a header and a query value must be
    /// ASCII, and a project may live at a path that is not. A non-UTF-8 path is read
    /// lossily; both sides compare this one string, so the comparison is always consistent.
    pub fn folder_token(&self) -> &str {
        &self.folder
    }

    /// `board.json` in the project.
    pub fn board(&self) -> MarkedPathBuf<Absolute> {
        self.file("board.json")
    }

    /// The `pins/` folder, where every imported file lands.
    pub fn pins(&self) -> MarkedPathBuf<Absolute> {
        self.file(PINS_DIR)
    }

    /// The `themes/` folder, where a user drops a theme beside the embedded set.
    pub fn themes(&self) -> MarkedPathBuf<Absolute> {
        self.file("themes")
    }

    /// `singlefile.json`, the per-project override of the capture options.
    pub fn singlefile_config(&self) -> MarkedPathBuf<Absolute> {
        self.file("singlefile.json")
    }

    /// `pins/.hashes.json`, the de-dupe lookup's cache of every file's sha256. A dotfile so
    /// it reads as infrastructure, not as something the show needs; rebuilt from scratch
    /// whenever it is missing or unreadable.
    ///
    /// # Panics
    ///
    /// Never: the name is a literal relative segment joined onto an absolute folder.
    #[expect(
        clippy::expect_used,
        reason = "a relative literal joined onto an absolute folder is absolute by construction"
    )]
    pub fn hash_index(&self) -> MarkedPathBuf<Absolute> {
        self.pins()
            .join(".hashes.json")
            .expect("a dotfile name joined onto pins/ is absolute")
    }

    /// A name in the project as an absolute path. The name is a literal this module owns
    /// and never an absolute path, so the join cannot leave the root: `join` fails only
    /// when the result is not absolute, which a relative segment cannot cause.
    #[expect(
        clippy::expect_used,
        reason = "a relative literal joined onto an absolute root is absolute by construction"
    )]
    fn file(&self, name: &str) -> MarkedPathBuf<Absolute> {
        self.root
            .clone()
            .into_marked()
            .join(name)
            .expect("a literal relative name joined onto the root is absolute")
    }

    /// `stored`, a relative name under `pins/`, as an absolute path on this host.
    pub fn from_stored(&self, stored: &MarkedPath<Relative>) -> MarkedPathBuf<Absolute> {
        self.root.clone().into_marked().join_relative(stored)
    }

    /// The absolute path of the file a stored `src` names, or `None` when it is not a file
    /// under `pins/`.
    pub fn file_of(&self, src: &str) -> Option<MarkedPathBuf<Absolute>> {
        let stored = stored_path(src)?;
        Some(self.from_stored(&stored.as_marked_path()))
    }
}

/// The hex token for a canonical root: one `{:02x}` per byte of its UTF-8 (lossy) form.
fn encode_folder(path: &Path) -> String {
    use std::fmt::Write as _;
    let text = path.to_string_lossy();
    let mut out = String::with_capacity(text.len() * 2);
    for byte in text.as_bytes() {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// The stored `pins/<name>` a request names, as a typed relative path, or `None` when it is
/// not a file under `pins/`.
///
/// The URL-shaped check is a string check, deliberately: [`MarkedPathBuf::<Relative>::new`]
/// normalizes `/` to the platform's separator, so `pins/a.mp4` becomes `pins\a.mp4` on
/// Windows and a prefix test after the conversion would silently fail there.
pub fn stored_path(src: &str) -> Option<MarkedPathBuf<Relative>> {
    if !src.starts_with(PINS_PREFIX) || src.contains("..") {
        return None;
    }
    MarkedPathBuf::<Relative>::new(src).ok()
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use marked_path::MarkedPathAccess as _;
    use rstest::rstest;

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
        assert_eq!(
            root.as_path(),
            std::fs::canonicalize(dir.path()).expect("canonical")
        );
    }

    #[rstest::rstest]
    fn a_missing_dir_is_an_error() {
        // Given a path to a folder that does not exist.
        let dir = tempfile::tempdir().expect("tempdir");

        // When opening it as a project.
        let result = Project::open(dir.path().join("nope"));

        // Then it is an error, not a project rooted at a non-existent path.
        assert!(result.is_err());
    }

    #[rstest::rstest]
    fn the_pins_folder_is_the_stored_prefix() {
        // Given a project.
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");

        // When asking for the pins folder and a stored file inside it.
        let pins = project.pins();
        let file = project.file_of("pins/a.txt").expect("a pins file");

        // Then the folder is `<root>/pins` and the file sits directly in it.
        assert_eq!(
            pins.as_path(),
            std::fs::canonicalize(dir.path())
                .expect("canonical")
                .join("pins")
        );
        assert_eq!(file.as_path(), pins.as_path().join("a.txt"));
    }

    #[rstest]
    #[case::outside("clips/a.mp4", false)]
    #[case::traversal("pins/../board.json", false)]
    #[case::plain("pins/a.mp4", true)]
    fn only_a_pins_path_is_a_stored_file(#[case] src: &str, #[case] expected: bool) {
        // Given a stored src.
        // When asking whether it names a file under pins/.
        let file = super::stored_path(src);

        // Then it does only for a path that starts with `pins/` and has no `..`.
        assert_eq!(file.is_some(), expected);
    }
}
