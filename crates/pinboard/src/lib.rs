//! The pinboard server binary's library half: the command line as a pure function, and the
//! composition root. In a lib target so the integration tests under `tests/` can reach
//! them; `main.rs` is a thin shell over this. The one subcommand, `import-clips`, is
//! dispatched from [`run`] into the `pinboard-clips` crate and never reaches the server.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod args;
pub mod compose;
pub mod log;

use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::Arc;

use marked_path::MarkedPathAccess as _;
use pinboard_host::{Config, Project, config};

/// The default port.
pub use args::DEFAULT_PORT;

/// Run the server over the given argument words. Returns the process exit code; every
/// message goes to the stream a shell expects: the banner on stdout, every refusal on
/// stderr. The process edge is the one place a print belongs.
#[expect(
    clippy::print_stdout,
    reason = "the startup banner goes to stdout, and the CLI test reads it"
)]
#[expect(
    clippy::print_stderr,
    reason = "a refusal before serving goes to stderr, where a shell looks for it"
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

    // `import-clips` builds a board and exits; it never opens a project or a listener.
    // Its own logging, since the server's is installed after the project is opened.
    if let Some(command) = &parsed.command {
        init_logging(parsed.verbosity);
        let ask = pinboard_clips::ImportClips {
            clips: command.clips.clone(),
            dir: command.dir.clone(),
            check: command.check,
            viewport: command.viewport,
        };
        return pinboard_clips::run(&ask);
    }

    let project = match open_project(parsed.dir.as_deref()) {
        Ok(project) => project,
        Err(message) => {
            eprintln!("pinboard: {message}");
            return ExitCode::from(1);
        }
    };

    init_logging(parsed.verbosity);

    // The user's configuration, read once: the file is small and read before the runtime
    // exists, exactly where `--dir` is checked above. Each warning names the file and the
    // key it is about; the server starts on the default for that key either way.
    let loaded = config::load_blocking(Config::file_path().as_deref());
    for warning in &loaded.warnings {
        tracing::warn!("{warning}");
    }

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
    let address = SocketAddr::new(parsed.bind.ip(), parsed.port);
    match runtime.block_on(serve(
        project,
        Arc::new(loaded.config),
        address,
        parsed.bind.url_host(),
    )) {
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
/// directory. Either way canonicalised once, so every later path is compared on its real form.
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

/// Serve the project under the user's configuration until interrupted. Every bind failure names the address and port asked for,
/// in the user's words and not the kernel's: the address is the part of it the user chose, so
/// it is the part the message has to show. A port already in use names the port and suggests
/// the next one, so a user who reads it knows what to do.
#[expect(
    clippy::print_stdout,
    reason = "the serving banner goes to stdout, and the CLI test reads it"
)]
async fn serve(
    project: Project,
    config: Arc<Config>,
    address: SocketAddr,
    url_host: String,
) -> Result<(), String> {
    let router = compose::compose(project.clone(), config);
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AddrInUse => format!(
                "port {} is already in use. Is another pinboard running? Try: pinboard {}",
                address.port(),
                address.port().saturating_add(1)
            ),
            // The three ways a bind fails on a healthy machine, each a sentence that says
            // what to change. Anything else is the system's own words, since it is not a
            // case anyone foresaw.
            std::io::ErrorKind::AddrNotAvailable => format!(
                "cannot bind {address}: this machine does not have that address. \
                 Check the address, or leave out --bind for 127.0.0.1"
            ),
            std::io::ErrorKind::PermissionDenied => format!(
                "cannot bind {address}: that port is reserved. \
                 Use a port above 1023, or run with the permission the port needs"
            ),
            _ => format!("could not bind {address}: {e}"),
        })?;
    // The banner the CLI test reads from stdout, and the same line at info for the log:
    // a server's first line should say where it is, in both channels. The address is the one
    // the socket is bound to, so the URL a user copies is one a browser can open.
    println!(
        "pinboard: serving {} at http://{url_host}:{}/",
        project.root().as_path().display(),
        address.port()
    );
    tracing::info!(root = %project.root().as_path().display(), %address, "serving");
    axum::serve(listener, router)
        .await
        .map_err(|e| format!("server stopped: {e}"))
}
