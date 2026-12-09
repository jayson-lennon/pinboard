//! The pinboard server binary's library half: the command line as a pure function, and the
//! composition root. In a lib target so the integration tests under `tests/` can reach
//! them; `main.rs` is a thin shell over this.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod args;
pub mod compose;
pub mod log;

use std::process::ExitCode;

use marked_path::MarkedPathAccess as _;
use pinboard_host::Project;

/// The default port, as the Python's `DEFAULT_PORT`.
pub const DEFAULT_PORT: u16 = 8765;

/// Run the server over the given argument words. Returns the process exit code; every
/// message goes to stderr/stdout exactly where the Python's went: the banner on stdout,
/// every refusal on stderr. The process edge is the one place a print belongs.
#[expect(
    clippy::print_stdout,
    reason = "the startup banner is the Python's, on stdout, and the CLI test reads it"
)]
#[expect(
    clippy::print_stderr,
    reason = "a refusal before serving is the Python's stderr line"
)]
pub fn run(words: &[String]) -> ExitCode {
    let parsed = match args::parse(words) {
        Ok(parsed) => parsed,
        Err(error) => {
            eprintln!("pinboard: {error}");
            return ExitCode::from(2);
        }
    };
    if let Some(help) = &parsed.help {
        print!("{help}");
        return ExitCode::SUCCESS;
    }

    let project = match open_project(parsed.dir.as_deref()) {
        Ok(project) => project,
        Err(message) => {
            eprintln!("pinboard: {message}");
            return ExitCode::from(1);
        }
    };

    init_logging(parsed.verbosity);

    // Multi-threaded on purpose. Handlers do file work, and a single-threaded runtime would
    // park the one thread on a long read or hash — and with it the heartbeat's `/ping`,
    // which the browser reads as "server offline". With a worker per core, a handler that
    // blocks pins only its own worker; `lint-blocking-fs` keeps that from becoming a habit.
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("pinboard: could not start the async runtime: {error}");
            return ExitCode::from(1);
        }
    };
    match runtime.block_on(serve(project, parsed.port)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("pinboard: {message}");
            ExitCode::from(1)
        }
    }
}

/// Install the subscriber under the parsed `-v`. A thin seam so `run` reads in order and
/// the tests can bypass it: a test process runs many servers, and the global subscriber
/// may be set only once.
fn init_logging(verbosity: clap_verbosity_flag::Verbosity<clap_verbosity_flag::InfoLevel>) {
    if std::env::var_os("PINBOARD_NO_TRACING").is_none() {
        log::init(verbosity);
    }
}

/// The project folder: `--dir` when given (which must be a folder), else the current
/// directory. Either way canonicalised once, as the Python's `realpath` did.
fn open_project(dir: Option<&std::path::Path>) -> Result<Project, String> {
    let root = match dir {
        Some(dir) => {
            if !dir.is_dir() {
                return Err(format!("--dir {} is not a folder", dir.display()));
            }
            dir.to_path_buf()
        }
        None => std::env::current_dir()
            .map_err(|e| format!("cannot read the current directory: {e}"))?,
    };
    Project::open(&root).map_err(|e| format!("{} is not a folder: {e}", root.display()))
}

/// Bind and serve until interrupted. A port already in use is named, with the next port
/// suggested — the Python's message, so a user who reads it knows what to do.
#[expect(
    clippy::print_stdout,
    reason = "the serving banner is the Python's, on stdout, and the CLI test reads it"
)]
async fn serve(project: Project, port: u16) -> Result<(), String> {
    let router = compose::compose(project.clone());
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AddrInUse {
                format!(
                    "port {port} is already in use. Is another pinboard running? Try: pinboard {}",
                    port.saturating_add(1)
                )
            } else {
                format!("could not bind 127.0.0.1:{port}: {e}")
            }
        })?;
    // The banner the CLI test reads from stdout, and the same line at info for the log:
    // a server's first line should say where it is, in both channels.
    println!(
        "pinboard: serving {} at http://localhost:{port}/",
        project.root().as_path().display()
    );
    tracing::info!(root = %project.root().as_path().display(), port, "serving");
    axum::serve(listener, router)
        .await
        .map_err(|e| format!("server stopped: {e}"))
}
