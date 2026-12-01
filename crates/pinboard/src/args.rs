//! The command line, as a pure function over the argument words.
//!
//! A port of the Python's `parse_args`: `--port`/`-p`, `--dir`/`-d`, a bare number as the
//! port, and `--help`. The two error messages a test asserts on are kept verbatim —
//! "give the port once" and "port must be 1-65535" — and `--help` prints the same flags
//! the Python's argparse output named, so a user's notes still apply.

use std::path::PathBuf;

/// The parsed command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
    /// The port to listen on.
    pub port: u16,
    /// `--dir`: the project folder. `None` means the current directory.
    pub dir: Option<PathBuf>,
    /// `--help`: the text to print instead of starting.
    pub help: Option<String>,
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
    /// A flag that is not one of ours, or a positional that is not a number.
    #[error("unrecognized argument: {0}")]
    Unrecognized(String),
    /// `--port` or `--dir` with no value after it. The Python's argparse named both spellings.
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
/// Every shape the Python's argparse refused: a port given twice, a port out of range, an
/// unknown flag, a flag without its value. The error's `Display` is the Python's sentence.
pub fn parse(words: &[String]) -> Result<Args, ArgError> {
    // The two port sources argparse kept apart: `--port` and the bare positional. Both read
    // as `type=int` — any integer — and range-checked only at the end, because the Python
    // resolved the default between the two steps.
    let mut flag_port: Option<i64> = None;
    let mut bare_port: Option<i64> = None;
    let mut dir: Option<PathBuf> = None;
    let mut words = words.iter().cloned();
    while let Some(word) = words.next() {
        match word.as_str() {
            "-h" | "--help" => {
                return Ok(Args {
                    port: DEFAULT_PORT,
                    dir: None,
                    help: Some(help_text()),
                });
            }
            "-p" | "--port" => {
                let value = words.next().ok_or(ArgError::MissingPortValue)?;
                if flag_port.is_some() || bare_port.is_some() {
                    return Err(ArgError::PortGivenTwice);
                }
                flag_port = Some(parse_int(&value)?);
            }
            "-d" | "--dir" => {
                let value = words.next().ok_or(ArgError::MissingDirValue)?;
                dir = Some(PathBuf::from(value));
            }
            _ => {
                // argparse reads a negative number as the positional port, not a flag, and
                // the range check then refuses it with the port message — not "unrecognized".
                let is_number = word.strip_prefix('-').is_some_and(|rest| {
                    !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit())
                });
                if word.starts_with('-') && !is_number {
                    return Err(ArgError::Unrecognized(word));
                }
                if flag_port.is_some() || bare_port.is_some() {
                    return Err(ArgError::PortGivenTwice);
                }
                bare_port = Some(parse_int(&word)?);
            }
        }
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
        dir,
        help: None,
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
                help: None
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
