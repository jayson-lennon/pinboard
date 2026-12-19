//! pool-body: every function here runs on the synchronous `import-clips` command line, which
//! has no request thread to keep responsive — it is a build tool, not a handler.
//! The write: `pins/` links and `board.json`, into the project folder, all-or-nothing.
//!
//! Nothing is written until every target name has been looked at. A regular file or a
//! directory where a pin goes is a hard error — a real file in `pins/` may be the only
//! copy of media other tabs reference, and replacing it would be unrecoverable — and then
//! nothing is touched at all. A symlink is left alone when it already points at the right
//! file and replaced otherwise; replacing it unlinks only the link, never its target.
//! `board.json` lands through a temp file and a rename, as `/save` writes it, so a crash
//! mid-write leaves the previous board intact.

use std::path::{Path, PathBuf};

use crate::board::Built;

/// The project folder's `pins/`.
#[must_use]
fn pins_dir(dir: &Path) -> PathBuf {
    dir.join("pins")
}

/// Write the built board into `dir`. Every error is the user's message, exit 2.
///
/// # Errors
///
/// A regular file or directory where a pin goes (nothing is written), a link that could
/// not be made or replaced, or a `board.json` that could not be written.
pub fn write_blocking(dir: &Path, built: &Built) -> Result<(), String> {
    let pins = pins_dir(dir);
    // Phase 1: look before touching anything.
    let mut wanted: Vec<(PathBuf, &Path)> = Vec::new();
    for pin in &built.videos {
        wanted.push((pins.join(&pin.name), pin.target.as_path()));
    }
    for pin in &built.transcripts {
        wanted.push((pins.join(&pin.name), pin.target.as_path()));
    }
    for (link, _) in &wanted {
        match std::fs::symlink_metadata(link) {
            Ok(meta) if meta.file_type().is_symlink() => {}
            Ok(_) => {
                return Err(format!(
                    "{} already exists and is not a symlink; remove it yourself",
                    link.display()
                ));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{}: {e}", link.display())),
        }
    }
    // Phase 2: write. The folder is created here and not before, so `--check` and a
    // refused write never leave an empty project behind.
    std::fs::create_dir_all(&pins)
        .map_err(|e| format!("{}: could not create pins/: {e}", dir.display()))?;
    for (link, target) in &wanted {
        let canonical =
            std::fs::canonicalize(target).map_err(|e| format!("{}: {e}", target.display()))?;
        let already = std::fs::read_link(link)
            .is_ok_and(|existing| std::fs::canonicalize(&existing).is_ok_and(|c| c == canonical));
        if already {
            continue;
        }
        if std::fs::symlink_metadata(link).is_ok() {
            std::fs::remove_file(link)
                .map_err(|e| format!("{}: could not replace the link: {e}", link.display()))?;
        }
        symlink(&canonical, link).map_err(|e| {
            format!(
                "{}: could not link to {}: {e}",
                link.display(),
                canonical.display()
            )
        })?;
    }
    write_board_atomically(dir, built.board_json.as_bytes())?;
    Ok(())
}

/// A symlink, on the platforms that have one.
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link)
    }
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_file(target, link)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (target, link);
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "symlinks are not supported here",
        ))
    }
}

/// Temp file then rename, with the prefix and suffix a stray is recognisable by — the
/// same names `/save` uses.
fn write_board_atomically(dir: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    let mut tmp = tempfile::Builder::new()
        .prefix(".board.")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(|e| format!("{}: could not write board.json: {e}", dir.display()))?;
    // 0644, as every board pinboard has ever saved: the temp file is created 0600 and
    // the rename keeps its mode, so a board another tool should read would be locked out.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = tmp
            .as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o644));
    }
    if let Err(e) = tmp.write_all(bytes).and_then(|()| tmp.as_file().sync_all()) {
        let _ = tmp.close();
        return Err(format!(
            "{}: could not write board.json: {e}",
            dir.display()
        ));
    }
    tmp.persist(dir.join("board.json"))
        .map_err(|e| format!("{}: could not write board.json: {}", dir.display(), e.error))?;
    Ok(())
}
