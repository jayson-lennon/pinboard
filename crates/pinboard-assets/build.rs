//! Build script: runs the front-end build and embeds its output.
//!
//! The bundle under `build/` is build **output** of `scripts/build.mjs`, never a committed
//! copy. This script produces it rather than reading one: it runs the JS build, copies the
//! result into `OUT_DIR`, and generates the `include_bytes!` table the server embeds. The
//! design is the one property it buys: the embedded bundle cannot be stale, because it is
//! always built from the sources being compiled. There is no committed artifact to drift, no
//! pin to refresh, and no merge conflict on output.
//!
//! The JS build is run as-is and its output copied, rather than given an output-dir flag:
//! `scripts/build.mjs` is part of the behaviour the Rust port is checked against, and the
//! front end's own `just build` must keep producing exactly the same `build/` it always did.
//! The copy costs a few hundred milliseconds on 14 MB.
//!
//! Node and npm are therefore build prerequisites of this crate. A missing `node` fails the
//! build with a message naming the requirement rather than a bare exec error. A failing JS
//! build fails the cargo build by its own output.
//!
//! A build script's panic is its failure channel: every failure fails the build loudly,
//! never quietly produces a binary serving broken bytes.

#![allow(clippy::panic, reason = "build script: panic is the failure channel")]
#![allow(
    clippy::expect_used,
    reason = "build script: env and IO failures are fatal by contract"
)]
#![allow(clippy::print_stdout, reason = "cargo: directives go to stdout")]
#![allow(
    clippy::use_debug,
    reason = "an io::Error in a panic message is the diagnosis; its Display and Debug agree here"
)]
#![allow(
    clippy::disallowed_types,
    reason = "build-script env plumbing is the only way to reach CARGO_MANIFEST_DIR and OUT_DIR"
)]

use std::env;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The repo root: this crate sits at `crates/pinboard-assets`, so the root is two levels up.
fn repo_root() -> PathBuf {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    manifest.join("../..")
}

/// Files over this many bytes carry an `#[expect(clippy::large_include_file)]` on their
/// table row. The lint stays denied workspace-wide; only the rows that are genuinely
/// build output embedded whole get the expect, and each says why.
const LARGE_FILE_BYTES: u64 = 1024 * 1024;

fn main() {
    let root = repo_root();
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));

    rerun_on(&root);

    run_js_build(&root);

    let build_dir = root.join("build");
    assert!(build_dir.is_dir(), "build/ is missing after the JS build");

    let mut files = walk(&build_dir);
    files.sort();
    assert!(!files.is_empty(), "build/ is empty after the JS build");

    // The copy lives under OUT_DIR so `include_bytes!` can name it through `concat!(env!())`
    // — never a rendered absolute path, which would carry backslashes on Windows.
    let bundle_dir = out_dir.join("build");
    if bundle_dir.exists() {
        fs::remove_dir_all(&bundle_dir).expect("clearing OUT_DIR/build");
    }
    fs::create_dir_all(&bundle_dir).expect("creating OUT_DIR/build");

    let table = emit_table(&build_dir, &bundle_dir, &files);
    fs::write(out_dir.join("assets.rs"), table).expect("writing assets.rs into OUT_DIR");
}

/// Declare every input the JS build reads, so a change to any of them re-runs this script.
/// Cargo never sees `node_modules`, so the lock file is listed explicitly: a dependency bump
/// would otherwise leave a cached bundle in place.
fn rerun_on(root: &Path) {
    for rel in [
        "src",
        "themes",
        "vendor/pdfjs",
        "scripts/build.mjs",
        "scripts/styles.mjs",
        "package.json",
        "package-lock.json",
    ] {
        println!("cargo:rerun-if-changed={}", root.join(rel).display());
    }
}

/// Run `node scripts/build.mjs` from the repo root, panicking with its output when it fails.
fn run_js_build(root: &Path) {
    let output = match Command::new("node")
        .arg("scripts/build.mjs")
        .current_dir(root)
        .output()
    {
        Ok(output) => output,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            panic!(
                "`node` was not found: building pinboard embeds the front-end build and needs Node on PATH"
            )
        }
        Err(error) => panic!("running `node scripts/build.mjs`: {error}"),
    };
    if !output.status.success() {
        let mut message = format!("`node scripts/build.mjs` failed ({})", output.status);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if !stdout.trim().is_empty() {
            let _ = write!(message, "\n--- stdout ---\n{}", stdout.trim_end());
        }
        if !stderr.trim().is_empty() {
            let _ = write!(message, "\n--- stderr ---\n{}", stderr.trim_end());
        }
        panic!("{message}");
    }
}

/// Every regular file under `dir`, as `/`-separated paths relative to it, sorted.
fn walk(dir: &Path) -> Vec<String> {
    fn visit(dir: &Path, prefix: &str, out: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            // Follow symlinks, as the copy the Python server served from disk did: what is
            // embedded is the file's bytes, whatever shape the path to them took.
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            if meta.is_dir() {
                visit(&path, &rel, out);
            } else if meta.is_file() {
                out.push(rel);
            } else {
                // Neither a directory nor a regular file: not an asset, not an error.
            }
        }
    }
    let mut out = Vec::new();
    visit(dir, "", &mut out);
    out
}

/// Write the generated table: one `Asset` row per file, the bytes copied into `bundle_dir`
/// and referenced from there. Rows over [`LARGE_FILE_BYTES`] carry the expect attribute.
fn emit_table(build_dir: &Path, bundle_dir: &Path, files: &[String]) -> String {
    let mut table = String::from(
        "// @generated by build.rs from the front-end build output — do not edit.\n\
         // One row per file under build/, in sorted path order.\n\n\
         use crate::Asset;\n\n\
         /// Every embedded asset, in sorted path order. One row per file under build/.\n\
         pub const ASSETS: &[Asset] = &[\n",
    );
    for rel in files {
        let src = build_dir.join(rel);
        let dst = bundle_dir.join(rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)
                .unwrap_or_else(|e| panic!("creating {}: {e}", parent.display()));
        }
        fs::copy(&src, &dst).unwrap_or_else(|e| panic!("copying {rel}: {e}"));
        let size = fs::metadata(&dst)
            .unwrap_or_else(|e| panic!("stat {rel}: {e}"))
            .len();
        let ctype = content_type_for(rel);
        if size > LARGE_FILE_BYTES {
            let _ = writeln!(
                table,
                "    #[expect(clippy::large_include_file, reason = \"build output embedded whole; it is not maintained here\")]"
            );
        }
        let _ = writeln!(
            table,
            "    Asset {{ path: {rel:?}, content_type: {ctype:?}, bytes: include_bytes!(concat!(env!(\"OUT_DIR\"), \"/build/{rel}\")) }},"
        );
    }
    table.push_str("];\n");
    table
}

// The same MIME answer the runtime uses, so the generated table and a project file under
// media/ with the same extension can never disagree. Not a copy: the file is included.
#[path = "src/content_type.rs"]
mod content_type;
use content_type::content_type_for;
