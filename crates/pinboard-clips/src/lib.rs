//! `import-clips`: a reaction clip list, verified against its transcripts, laid out as a
//! ready-to-open pinboard project.
//!
//! The clip list is source and the board is its compilation. Every clip is checked — the
//! file exists and is a video, a transcript sits beside it, the times parse, the quote
//! really occurs inside the clip, the clip ends before the file does — and ONE rejected
//! clip means NO board: a partial board is a wrong show. `--check` is the same verification
//! with the write left out, so a loop that writes a list, checks it, and fixes it never
//! touches the disk until the list is clean.
//!
//! The command is synchronous end to end: it is a build tool, not a server, so there is no
//! request thread to keep responsive. The file work lives in `*_blocking` functions, which
//! is the one shape `scripts/check_blocking_fs.mjs` reads as "runs on the pool by contract";
//! the only async step is the one `ffprobe` call per source, borrowed from the import slice
//! because it is already the server's probe.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod board;
pub mod clips;
pub mod json;
pub mod layout;
pub mod report;
pub mod srt;
pub mod time;
pub mod verify;
pub mod write;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// What the command was asked to do.
#[derive(Debug, Clone)]
pub struct ImportClips {
    /// The clip list, as a path.
    pub clips: PathBuf,
    /// The project folder to write into.
    pub dir: PathBuf,
    /// Verify and report only; write nothing.
    pub check: bool,
    /// The window the per-tab cameras frame, `(width, height)` in screen pixels.
    pub viewport: (u32, u32),
}

/// The exit codes, by meaning. Every refusal before verification is 2, the usage-error
/// code the server's command line already uses; a rejected clip is 1, a build failure.
pub mod exit {
    /// Every clip verified; the board was written (or `--check` passed).
    pub const OK: u8 = 0;
    /// At least one clip was rejected, or nothing was placed. Nothing was written.
    pub const REJECTED: u8 = 1;
    /// The command could not run: unreadable list, a regular file where a pin goes, a
    /// write that failed.
    pub const REFUSED: u8 = 2;
}

/// Run `import-clips`. Returns the process exit code; the report is on stdout and every
/// refusal on stderr, as the server's own command line does.
#[expect(
    clippy::print_stdout,
    reason = "the report is the command's output, and the CLI test reads it"
)]
#[expect(
    clippy::print_stderr,
    reason = "a refusal goes to stderr, where a shell looks for it"
)]
pub fn run(ask: &ImportClips) -> ExitCode {
    let text = match read_list_blocking(&ask.clips) {
        Ok(text) => text,
        Err(refusal) => {
            eprintln!("pinboard: {refusal}");
            return ExitCode::from(exit::REFUSED);
        }
    };
    let list = match clips::parse(&text) {
        Ok(list) => list,
        Err(refusal) => {
            eprintln!("pinboard: {refusal}");
            return ExitCode::from(exit::REJECTED);
        }
    };
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let outcome = verify::verify(&list, &cwd);
    print!("{}", report::render(&outcome));
    if !outcome.rejected.is_empty() || outcome.placed == 0 {
        return ExitCode::from(exit::REJECTED);
    }
    if ask.check {
        return ExitCode::from(exit::OK);
    }
    let built = board::build(&outcome, ask.viewport);
    match write::write_blocking(&ask.dir, &built) {
        Ok(()) => {
            eprintln!("wrote {}", ask.dir.join("board.json").display());
            ExitCode::from(exit::OK)
        }
        Err(refusal) => {
            eprintln!("pinboard: {refusal}");
            ExitCode::from(exit::REFUSED)
        }
    }
}

/// The clip list as text, or the refusal naming the path.
///
/// # Errors
///
/// An unreadable path, or a file that is not UTF-8.
fn read_list_blocking(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path)
        .map_err(|e| format!("{}: could not read the clip list: {e}", path.display()))?;
    String::from_utf8(bytes)
        .map_err(|_e| format!("{}: the clip list is not UTF-8 text", path.display()))
}
