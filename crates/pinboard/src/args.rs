//! The command line: clap owns the surface, the Python's resolver owns the port.
//!
//! Clap (`Parser`) gives the flag surface — `-p/--port`, `-d/--dir`, a bare positional
//! port, `-h/--help`, `-v/-q` — and the `-v` the tracing filter reads. The port *rule*
//! stays a hand-written port of argparse's, because three of its behaviours are asserted
//! verbatim by the CLI tests and clap cannot express them: both `--port` and a bare number
//! is "not both"; a port out of range is "port must be 1-65535"; a bare `0` falls through
//! to the default while `--port 0` is kept and refused. So [`parse`] runs clap, then
//! resolves the two port sources the way the Python did.

use std::path::PathBuf;

use clap::Parser;
use clap_verbosity_flag::{InfoLevel, Verbosity};

/// The command line, as clap reads it. Every error clap raises is a usage error (exit 2),
/// as argparse's were; the two messages a test asserts on are produced by [`parse`].
#[derive(Debug, Parser)]
#[command(
    name = "pinboard",
    version,
    about = "Serve a pinboard project folder: it holds board.json and media/.",
    // --help prints the Python's argparse text below, not clap's rendering: a user's notes
    // (and the CLI test) read `default: 8765` and `-p PORT`. --version is ours for symmetry.
    disable_help_flag = true,
    disable_version_flag = true,
)]
pub struct Cli {
    /// Show the help and exit.
    #[arg(short = 'h', long = "help", exclusive = true)]
    pub help: bool,

    /// Show the version and exit.
    #[arg(short = 'V', long = "version", exclusive = true)]
    pub version: bool,

    /// Port to listen on (default: 8765). Either this or a bare number, not both.
    #[arg(
        short = 'p',
        long = "port",
        value_name = "PORT",
        allow_hyphen_values = true
    )]
    pub port: Option<String>,

    /// Project folder to serve (default: the current folder).
    #[arg(short = 'd', long = "dir", value_name = "DIR")]
    pub dir: Option<PathBuf>,

    /// A bare number is also accepted as the port: pinboard 9000
    #[arg(value_name = "port", allow_hyphen_values = true)]
    pub bare_port: Option<String>,

    /// More output: -v is debug, -vv trace. Only the pinboard crates rise; dependencies
    /// stay at warn. -q quiets them too; -qq is silent. RUST_LOG overrides all of it.
    #[command(flatten)]
    pub verbosity: Verbosity<InfoLevel>,
}

/// The resolved command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
    /// The port to listen on.
    pub port: u16,
    /// `--dir`: the project folder. `None` means the current directory.
    pub dir: Option<PathBuf>,
    /// `--help` or `--version`: the text to print instead of starting.
    pub help: Option<String>,
    /// `-v`/`-q`, for the tracing filter.
    pub verbosity: Verbosity<InfoLevel>,
}

/// Why the command line was refused. `Display` is what the user sees on stderr.
#[derive(Debug, thiserror::Error)]
pub enum ArgError {
    /// Both `--port` and a bare port were given.
    #[error("give the port once: either --port or a bare number, not both")]
    PortGivenTwice,
    /// A port outside 1..=65535.
    #[error("port must be 1-65535")]
    PortOutOfRange,
    /// Clap refused the surface: an unknown flag, a malformed value. Its own sentence,
    /// and exit 2 — argparse's exit code for the same.
    #[error("{0}")]
    Clap(String),
    /// `--port` with no value after it. The Python's argparse named both spellings.
    #[error("argument -p/--port: expected one argument")]
    MissingPortValue,
    /// `--dir` with no value after it.
    #[error("argument -d/--dir: expected one argument")]
    MissingDirValue,
}

/// The `--help` text. Argparse's layout, trimmed to the lines a test or a user reads.
pub fn help_text() -> String {
    format!(
        "usage: pinboard [-h] [-p PORT] [-d DIR] [port]\n\
         \n\
         Serve a pinboard project folder. The folder it serves is the project: it holds\n\
         board.json and media/.\n\
         \n\
         positional arguments:\n\
         \x20 port                 port to listen on (default: {DEFAULT_PORT})\n\
         \n\
         options:\n\
         \x20 -h, --help            show this help message and exit\n\
         \x20 -p PORT, --port PORT  port to listen on (default: {DEFAULT_PORT})\n\
         \x20 -d DIR, --dir DIR    project folder to serve (default: the current folder)\n\
         \n\
         A bare number is also accepted as the port:  pinboard 9000\n"
    )
}

/// The default port, as the Python's `DEFAULT_PORT`.
pub const DEFAULT_PORT: u16 = 8765;

/// Parse the argument words (without the program name).
///
/// # Errors
///
/// Clap's usage errors (exit 2), then the Python's two: a port given twice, a port out of
/// range. The error's `Display` is the sentence the Python printed.
pub fn parse(words: &[String]) -> Result<Args, ArgError> {
    let cli =
        Cli::try_parse_from(std::iter::once("pinboard".to_owned()).chain(words.iter().cloned()))
            .map_err(|error| {
                // A flag left without its value is reworded to argparse's sentence, which the
                // CLI test pins: clap's own says "--port <PORT>" where a user's notes say
                // "-p/--port". Everything else is clap's, verbatim.
                if error.kind() == clap::error::ErrorKind::InvalidValue
                    || error.kind() == clap::error::ErrorKind::MissingRequiredArgument
                {
                    let text = error.to_string();
                    if text.contains("--port") || text.contains("-p ") {
                        return ArgError::MissingPortValue;
                    }
                    if text.contains("--dir") || text.contains("-d ") {
                        return ArgError::MissingDirValue;
                    }
                }
                ArgError::Clap(error.to_string())
            })?;
    // The help is the Python's argparse text, not clap's rendering: a user's notes (and the
    // CLI test) read `default: 8765` and `-p PORT`, which clap would print differently.
    if cli.help {
        return Ok(Args {
            port: DEFAULT_PORT,
            dir: None,
            help: Some(help_text()),
            verbosity: cli.verbosity,
        });
    }
    if cli.version {
        return Ok(Args {
            port: DEFAULT_PORT,
            dir: None,
            help: Some(format!("pinboard {}\n", env!("CARGO_PKG_VERSION"))),
            verbosity: cli.verbosity,
        });
    }

    // The two port sources argparse kept apart: `--port` and the bare positional. Both read
    // as `type=int` — any integer — and range-checked only at the end, because the Python
    // resolved the default between the two steps.
    let flag_port: Option<i64> = cli.port.as_deref().map(parse_int).transpose()?;
    let bare_port: Option<i64> = cli.bare_port.as_deref().map(parse_int).transpose()?;
    if flag_port.is_some() && bare_port.is_some() {
        return Err(ArgError::PortGivenTwice);
    }
    // The Python, verbatim: `args.port if args.port is not None else (positional_port or
    // DEFAULT_PORT)`. A `--port 0` is kept (0 is not None) and refused below; a bare 0 is
    // falsy and falls through to the default. Both reproduced, because users saw both.
    let resolved: i64 = match flag_port {
        Some(p) => p,
        None => bare_port
            .filter(|p| *p != 0)
            .unwrap_or(i64::from(DEFAULT_PORT)),
    };
    let port = u16::try_from(resolved)
        .ok()
        .filter(|p| *p != 0)
        .ok_or(ArgError::PortOutOfRange)?;
    Ok(Args {
        port,
        dir: cli.dir,
        help: None,
        verbosity: cli.verbosity,
    })
}

/// A port word as argparse's `type=int` read it: any integer. The range check is the
/// caller's, at the end, because the Python ran it after resolving the default.
fn parse_int(value: &str) -> Result<i64, ArgError> {
    value.parse().map_err(|error| {
        tracing::debug!(%error, value, "port: not a number");
        ArgError::PortOutOfRange
    })
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use clap_verbosity_flag::Verbosity;

    use super::{ArgError, Args, DEFAULT_PORT, parse};

    fn words(s: &str) -> Vec<String> {
        s.split_whitespace().map(str::to_owned).collect()
    }

    fn parse_str(s: &str) -> Result<Args, ArgError> {
        parse(&words(s))
    }

    #[rstest::rstest]
    fn no_arguments_is_the_default_port() {
        // Given no arguments.
        // When parsing.
        let args = parse(&[]).expect("parses");

        // Then the port is the default and the project is the current directory.
        assert_eq!(
            args,
            Args {
                port: DEFAULT_PORT,
                dir: None,
                help: None,
                verbosity: Verbosity::default(),
            }
        );
    }

    #[rstest::rstest]
    #[case::long("--port 9000", 9000)]
    #[case::short("-p 9001", 9001)]
    #[case::bare("9002", 9002)]
    fn a_port_in_any_of_its_three_forms(#[case] line: &str, #[case] port: u16) {
        // Given a port spelled one of the three ways the Python accepted.
        // When parsing.
        let args = parse_str(line).expect("parses");

        // Then it is the port.
        assert_eq!(args.port, port);
    }

    #[rstest::rstest]
    #[case::long_short("--port 8935 8936")]
    #[case::bare_then_flag("8936 --port 8935")]
    fn the_port_given_twice_is_an_error(#[case] line: &str) {
        // Given a port given twice.
        // When parsing.
        let error = parse_str(line).expect_err("refused");

        // Then the error says so in the Python's words.
        assert_eq!(
            error.to_string(),
            "give the port once: either --port or a bare number, not both"
        );
    }

    #[rstest::rstest]
    #[case::too_large("99999")]
    #[case::negative("-1")]
    #[case::negative_flag("--port -1")]
    #[case::zero_flag("--port 0")]
    #[case::not_a_number("abc")]
    fn a_port_out_of_range_is_an_error(#[case] line: &str) {
        // Given a port outside 1-65535.
        // When parsing.
        let error = parse_str(line).expect_err("refused");

        // Then the error names the range, as the Python's did.
        assert_eq!(error.to_string(), "port must be 1-65535");
    }

    #[rstest::rstest]
    fn dir_takes_a_value() {
        // Given --dir with a folder.
        // When parsing.
        let args = parse_str("--dir /tmp/show").expect("parses");

        // Then the folder is the project.
        assert_eq!(args.dir.as_deref(), Some(std::path::Path::new("/tmp/show")));
    }

    #[rstest::rstest]
    #[case::dir_long("--dir")]
    #[case::dir_short("-d")]
    fn dir_without_a_value_is_an_error(#[case] flag: &str) {
        // Given --dir with no folder after it.
        // When parsing.
        let error = parse(&[flag.to_owned()]).expect_err("refused");

        // Then the error is argparse's, naming both spellings.
        assert_eq!(
            error.to_string(),
            "argument -d/--dir: expected one argument"
        );
    }

    #[rstest::rstest]
    #[case::port_long("--port")]
    #[case::port_short("-p")]
    fn port_without_a_value_is_an_error(#[case] flag: &str) {
        // Given --port with no number after it.
        // When parsing.
        let error = parse(&[flag.to_owned()]).expect_err("refused");

        // Then the error is argparse's, naming both spellings.
        assert_eq!(
            error.to_string(),
            "argument -p/--port: expected one argument"
        );
    }

    #[rstest::rstest]
    fn a_bare_zero_falls_through_to_the_default_port() {
        // Given a bare 0, which the Python's `positional_port or DEFAULT_PORT` treated as absent.
        // When parsing.
        let args = parse_str("0").expect("parses");

        // Then the port is the default, as it was.
        assert_eq!(args.port, DEFAULT_PORT);
    }

    #[rstest::rstest]
    fn help_names_every_flag() {
        // Given --help.
        // When parsing.
        let args = parse_str("--help").expect("parses");

        // Then the help text names each flag and the default port, as the Python's did.
        let help = args.help.expect("help text");
        for needle in ["-p PORT", "--port", "-d DIR", "--dir", "default: 8765"] {
            assert!(help.contains(needle), "help is missing {needle:?}:\n{help}");
        }
    }
}
