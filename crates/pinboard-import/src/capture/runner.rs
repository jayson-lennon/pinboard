//! The SingleFile CLI runner.
//!
//! The [`CaptureRunner`] trait: the real one spawns the CLI, the tests inject a fake, so
//! every branch is proven without a browser. It is the one place pinboard starts a process;
//! the CLI's command-line flags are stable across its versions, which its programmatic API
//! is not.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use marked_path::MarkedPathAccess as _;
use serde_json::Value;
use tokio::io::AsyncReadExt as _;

use super::options::{flag_value, kebab};

/// How long a capture may run before it is killed.
pub const CAPTURE_TIMEOUT: Duration = Duration::from_secs(120);

/// Run SingleFile over `url` and return the page it prints. The error is the one line the
/// console shows and the client reads: the CLI's own message when it has one.
pub trait CaptureRunner: Send + Sync {
    /// Capture `url` under `opts`, driving `executable` when one is named, and return the
    /// page's HTML. `scratch` is a directory the caller made for this one capture and
    /// removes afterwards; everything the run writes outside the project goes there.
    fn capture<'a>(
        &'a self,
        url: &'a str,
        opts: &'a serde_json::Map<String, Value>,
        executable: Option<&'a str>,
        scratch: &'a Path,
    ) -> futures_util::future::BoxFuture<'a, Result<String, String>>;
}

impl<T: CaptureRunner + ?Sized> CaptureRunner for std::sync::Arc<T> {
    fn capture<'a>(
        &'a self,
        url: &'a str,
        opts: &'a serde_json::Map<String, Value>,
        executable: Option<&'a str>,
        scratch: &'a Path,
    ) -> futures_util::future::BoxFuture<'a, Result<String, String>> {
        (**self).capture(url, opts, executable, scratch)
    }
}

/// The real runner: `single-file <url> --dump-content`, every option a `--kebab-case` flag,
/// stdout captured and stderr inherited, with the project as the working directory.
pub struct SingleFile {
    /// The CLI, resolved once at startup; `None` when it is not installed, which every
    /// capture then reports by name instead of failing with a confusing spawn error.
    bin: Option<std::path::PathBuf>,
    /// The project folder, the capture's `cwd`.
    project: marked_path::CanonicalPath,
}

impl SingleFile {
    /// Resolve `single-file` on `PATH` now, once, for every capture that follows.
    pub fn detect(project: &pinboard_host::Project) -> Self {
        Self {
            bin: which::which("single-file").ok(),
            project: project.root().clone(),
        }
    }

    /// A runner over a fixed binary, for a test that has one.
    pub fn with_bin(bin: Option<std::path::PathBuf>, project: &pinboard_host::Project) -> Self {
        Self {
            bin,
            project: project.root().clone(),
        }
    }
}

impl CaptureRunner for SingleFile {
    fn capture<'a>(
        &'a self,
        url: &'a str,
        opts: &'a serde_json::Map<String, Value>,
        executable: Option<&'a str>,
        scratch: &'a Path,
    ) -> futures_util::future::BoxFuture<'a, Result<String, String>> {
        Box::pin(async move {
            let Some(bin) = &self.bin else {
                return Err("single-file is not installed".into());
            };
            let mut cmd = tokio::process::Command::new(bin);
            cmd.arg(url)
                .arg("--dump-content")
                .arg("--filename-template={page-title}.html")
                .current_dir(self.project.as_path())
                // The CLI's temp dir is the capture's own, never the OS one. SingleFile ends
                // its browser without Chromium's singleton cleanup, so every capture leaves
                // an `org.chromium.Chromium.*` dir behind wherever `$TMPDIR` points — and a
                // Deno compile cache beside it. Pointed at `scratch`, both are the caller's
                // to remove, and a user's temp dir never sees them. The child inherits the
                // rest of the server's environment.
                .env("TMPDIR", scratch)
                .stdout(Stdio::piped())
                // stderr goes to our console as it comes: the CLI's own words are the
                // diagnosis of a slow or failed capture, and a 300-char tail of them lost
                // more than it kept. Only stdout, the page, is captured.
                .stderr(Stdio::inherit());
            for (key, value) in opts {
                cmd.arg(format!("--{}={}", kebab(key), flag_value(value)));
            }
            if let Some(executable) = executable {
                cmd.arg(format!("--browser-executable-path={executable}"));
            }
            run_bounded(cmd, CAPTURE_TIMEOUT).await
        })
    }
}

/// Run `cmd` under `timeout`, returning its stdout. A timeout, a spawn failure, a non-zero
/// exit and a non-UTF-8 page each get their own message.
async fn run_bounded(
    mut cmd: tokio::process::Command,
    timeout: Duration,
) -> Result<String, String> {
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => return Err(format!("could not start single-file: {error}")),
    };
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "could not start single-file: no stdout".to_owned())?;
    let read = async {
        let mut page = Vec::new();
        stdout
            .read_to_end(&mut page)
            .await
            .map_err(|error| format!("could not start single-file: {error}"))?;
        Ok::<Vec<u8>, String>(page)
    };
    tokio::select! {
        result = async {
            let status = child.wait().await.map_err(|error| format!("could not start single-file: {error}"))?;
            let page = read.await?;
            Ok::<_, String>((status, page))
        } => {
            let (status, page) = result?;
            if status.success() {
                String::from_utf8(page).map_err(|error| format!("single-file printed a page that is not UTF-8: {error}"))
            } else {
                Err(format!("single-file exited with {} (its message is above)", code_of(status)))
            }
        }
        // Kill the CLI when the budget is spent. A headless Chromium outlives a parent that
        // is merely dropped, and killing the CLI kills the process, not the tree; the CLI's
        // own shutdown takes its browser with it.
        () = tokio::time::sleep(timeout) => {
            let _ = child.kill().await;
            Err(format!("capture timed out after {}s", timeout.as_secs()))
        }
    }
}

/// The exit code, or the signal's negative number when the process was killed by one.
fn code_of(status: std::process::ExitStatus) -> i32 {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt as _;
        status
            .code()
            .unwrap_or_else(|| status.signal().map_or(1, |s| -s))
    }
    #[cfg(not(unix))]
    {
        status.code().unwrap_or(1)
    }
}
