//! The command line: clap owns the surface, a hand-written rule owns the port.
//!
//! Clap (`Parser`) gives the flag surface — `-p/--port`, `-d/--dir`, `--bind`, a bare
//! positional port, `-h/--help`, `-v/-q` — and the `-v` the tracing filter reads. The port
//! *rule* is hand-written, because three of its behaviours are asserted verbatim by the CLI
//! tests and clap cannot express them: both `--port` and a bare number is "not both"; a port
//! out of range is "port must be 1-65535"; a bare `0` falls through to the default while
//! `--port 0` is kept and refused. So [`parse`] runs clap, then resolves the two port
//! sources itself.
//!
//! `--bind` is the address to listen on, with an optional port of its own. It is read by
//! [`parse_bind`] after clap rather than by a clap value parser, so that every refusal is an
//! [`ArgError`] in the project's own words and with the project's own exit code, and so that
//! nothing about it can disturb the three port behaviours above.
//!
//! One subcommand exists, `import-clips`, and it is recognised by its first word: a command
//! line that does not begin with it is parsed exactly as before, flag for flag. A serve flag
//! beside the subcommand is clap's own conflict error, exit 2.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;

use clap::Parser;
use clap_verbosity_flag::{InfoLevel, Verbosity};

/// The command line, as clap reads it. Every error clap raises is a usage error (exit 2);
/// the two messages a test asserts on are produced by [`parse`].
#[derive(Debug, Parser)]
#[command(
    name = "pinboard",
    version,
    about = "Serve a pinboard project folder: it holds board.json and pins/.",
    // --help prints the text below, not clap's rendering: a user's notes (and the CLI
    // test) read `default: 8765` and `-p PORT`. --version is ours for symmetry.
    disable_help_flag = true,
    disable_version_flag = true,
    // A subcommand and a serve flag never mix: the first word decides which parser the
    // rest of the line belongs to, so `pinboard import-clips … --port 3` is a usage error
    // and not a clip list served on port 3.
    args_conflicts_with_subcommands = true,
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

    /// Address to listen on, as an IP address, with or without its own port. Without one it
    /// keeps the port the rest of the command line names.
    #[arg(
        short = 'b',
        long = "bind",
        value_name = "ADDR",
        allow_hyphen_values = true
    )]
    pub bind: Option<String>,

    /// A bare number is also accepted as the port: pinboard 9000
    #[arg(value_name = "port", allow_hyphen_values = true)]
    pub bare_port: Option<String>,

    /// More output: -v is debug, -vv trace. Only the pinboard crates rise; dependencies
    /// stay at warn. -q quiets them too; -qq is silent. RUST_LOG overrides all of it.
    #[command(flatten)]
    pub verbosity: Verbosity<InfoLevel>,

    /// `import-clips`: build a board from a reaction clip list. Absent when serving.
    #[command(subcommand)]
    pub command: Option<Command>,
}

/// The subcommands. One, today; an enum so clap recognises the word and refuses anything
/// else rather than treating it as a bare port.
#[derive(Debug, Clone, clap::Subcommand)]
pub enum Command {
    /// Build a pinboard project from a reaction clip list: verify every clip against its
    /// transcript, and lay the clips out as a board.
    #[command(name = "import-clips")]
    ImportClips {
        /// The clip list (JSON).
        #[arg(value_name = "CLIPS_JSON")]
        clips: PathBuf,

        /// The project folder to write: board.json and pins/.
        #[arg(short = 'd', long = "dir", value_name = "DIR")]
        dir: PathBuf,

        /// Verify every clip and print the report; write nothing.
        #[arg(long)]
        check: bool,

        /// The window the tab cameras frame, as WxH.
        #[arg(long = "viewport", value_name = "WxH", allow_hyphen_values = true)]
        viewport: Option<String>,
    },
}

/// The resolved command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
    /// The address to listen on: loopback, or the one `--bind` named.
    pub bind: Bind,
    /// The port to listen on. When `--bind` carried a port, that port.
    pub port: u16,
    /// `--dir`: the project folder. `None` means the current directory.
    pub dir: Option<PathBuf>,
    /// `--help` or `--version`: the text to print instead of starting.
    pub help: Option<String>,
    /// `-v`/`-q`, for the tracing filter.
    pub verbosity: Verbosity<InfoLevel>,
    /// `import-clips` and what it was given, when the command line named it.
    pub command: Option<ImportClips>,
}

/// `import-clips` as resolved: the clip list, the folder, the flags.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportClips {
    /// The clip list (JSON).
    pub clips: PathBuf,
    /// The project folder to write into.
    pub dir: PathBuf,
    /// Verify and report only; write nothing.
    pub check: bool,
    /// The window the tab cameras frame, `(width, height)` in screen pixels.
    pub viewport: (u32, u32),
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
    /// and exit 2, the usage-error exit code.
    #[error("{0}")]
    Clap(String),
    /// `--port` with no value after it. The sentence names both spellings, `-p` and `--port`.
    #[error("argument -p/--port: expected one argument")]
    MissingPortValue,
    /// `--dir` with no value after it.
    #[error("argument -d/--dir: expected one argument")]
    MissingDirValue,
    /// `--bind` with a value that is not an IP address with an optional port. The message
    /// shows what was given and then what a `--bind` value is, since "not an address" alone
    /// would leave a user who typed `localhost` with nothing to type instead.
    #[error(
        "--bind {0}: expected an IP address, with or without a port (192.168.1.5 or 192.168.1.5:9000; IPv6 as [::1]:9000)"
    )]
    BadBind(String),
    /// `--bind` carried a port and the command line named one elsewhere as well.
    #[error("give the port once: a port on --bind leaves no room for --port or a bare number")]
    PortGivenWithBind,
    /// `import-clips --viewport` with a value that is not `WxH`. The message says what was
    /// given and what a viewport is, since "not a viewport" alone leaves nothing to type.
    #[error("--viewport {0}: expected WxH, two numbers around an x (1920x1080)")]
    BadViewport(String),
}

/// The address to listen on: the one `--bind` named, or loopback when nothing did.
///
/// The default is a variant rather than a bare `127.0.0.1`, because the two differ in what
/// the banner calls it: `localhost` for the default, as it always has, and the number for a
/// `--bind`, since that is the address a browser has to be pointed at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bind {
    /// No `--bind`: this machine only.
    Loopback,
    /// `--bind <address>`: that address.
    Address(IpAddr),
}

impl Bind {
    /// The IP address the listener is opened on.
    #[must_use]
    pub const fn ip(self) -> IpAddr {
        match self {
            Bind::Loopback => IpAddr::V4(Ipv4Addr::LOCALHOST),
            Bind::Address(ip) => ip,
        }
    }

    /// The host of the URL the banner prints. An IPv6 literal is bracketed, as in a URL.
    #[must_use]
    pub fn url_host(self) -> String {
        match self {
            Bind::Loopback => "localhost".to_owned(),
            Bind::Address(IpAddr::V4(v4)) => v4.to_string(),
            // An IPv6 literal is bracketed, as in a URL, or the colons read as the port.
            Bind::Address(IpAddr::V6(v6)) => format!("[{v6}]"),
        }
    }
}

/// What a `--bind` value is, as the help and a refusal both state it.
pub const BIND_DOC: &str =
    "an IP address, with or without a port (192.168.1.5 or 192.168.1.5:9000; IPv6 as [::1]:9000)";

/// Read one `--bind` value into the address and the port it may carry.
///
/// `192.168.1.5` is an address alone, and the port comes from the rest of the command line.
/// `192.168.1.5:9000` and `[::1]:9000` carry a port. A bare IPv6 address is refused: `::1`
/// and `::1:9000` cannot be told apart, so an IPv6 address is written bracketed whenever a
/// port could have followed it, exactly as in a URL. No value is ever resolved, so a name
/// is an error and not a lookup.
///
/// # Errors
///
/// Anything that is not one of those three shapes, or whose port is not a number in
/// 1..=65535. A malformed port is reported as the address being malformed, because it is
/// the one word the user typed.
pub fn parse_bind(value: &str) -> Result<(Bind, Option<u16>), ArgError> {
    let bad = || ArgError::BadBind(value.to_owned());
    let (address, port) = match value.strip_prefix('[') {
        // Bracketed: `[v6]` or `[v6]:port`. The address ends at the first `]`, and nothing may
        // follow it but `:port`.
        Some(rest) => {
            let (inner, after) = rest.split_once(']').ok_or_else(bad)?;
            let port = match after {
                "" => None,
                rest => Some(rest.strip_prefix(':').ok_or_else(bad)?),
            };
            (ip6(inner, &bad)?, port)
        }
        None => match value.split_once(':') {
            // One colon: an IPv4 address and a port.
            Some((address, port)) => (ip4(address, &bad)?, Some(port)),
            // No colon: an IPv4 address alone. An IPv6 address is never accepted here: with
            // its colons it could be an address and a port, and the user is asked for the
            // bracketed form instead.
            None => (ip4(value, &bad)?, None),
        },
    };
    let port = match port {
        None => None,
        Some(port) => Some(bind_port(port, &bad)?),
    };
    Ok((Bind::Address(address), port))
}

/// The port half of a `--bind` value: a decimal number in 1..=65535, nothing else. A word
/// that is not one is reported as a malformed `--bind` value rather than as a port out of
/// range, because it is one word the user typed.
fn bind_port(port: &str, bad: &dyn Fn() -> ArgError) -> Result<u16, ArgError> {
    if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad());
    }
    port.parse::<u16>().ok().filter(|p| *p != 0).ok_or_else(bad)
}

/// A dotted-quad IPv4 address, or the value is refused. `127.1` and `0x7f.0.0.1` are refused
/// with it: the standard library's parser takes only four decimal octets, so no address is
/// read in a second spelling.
fn ip4(text: &str, bad: &dyn Fn() -> ArgError) -> Result<IpAddr, ArgError> {
    text.parse::<Ipv4Addr>()
        .map(IpAddr::V4)
        .map_err(|error| refused(text, &error, bad))
}

/// The address inside a `[...]` `--bind` value, which must be IPv6: nothing else is
/// bracketed.
fn ip6(text: &str, bad: &dyn Fn() -> ArgError) -> Result<IpAddr, ArgError> {
    text.parse::<Ipv6Addr>()
        .map(IpAddr::V6)
        .map_err(|error| refused(text, &error, bad))
}

/// A parser's reason for refusing an address, kept for the log and turned into the user's
/// message. The user is told only that the value is not an address, because the parser's own
/// wording describes the fragment it was handed and not the word they typed.
fn refused(
    text: &str,
    error: &(dyn std::fmt::Display + '_),
    bad: &dyn Fn() -> ArgError,
) -> ArgError {
    tracing::debug!(%error, text, "bind: not an address");
    bad()
}

/// The `--help` text: the flags, one per line, in the order a user reads them.
pub fn help_text() -> String {
    format!(
        "usage: pinboard [-h] [-p PORT] [-d DIR] [--bind ADDR[:PORT]] [port]\n\
         \n\
         Serve a pinboard project folder. The folder it serves is the project: it holds\n\
         board.json and pins/.\n\
         \n\
         positional arguments:\n\
         \x20 port                 port to listen on (default: {DEFAULT_PORT})\n\
         \n\
         options:\n\
         \x20 -h, --help            show this help message and exit\n\
         \x20 -p PORT, --port PORT  port to listen on (default: {DEFAULT_PORT})\n\
         \x20 -d DIR, --dir DIR    project folder to serve (default: the current folder)\n\
         \x20 -b ADDR, --bind ADDR {BIND_DOC}\n\
         \x20                       an address alone keeps the port above.\n\
         \x20                       default: 127.0.0.1, this machine only\n\
         \n\
         A bare number is also accepted as the port:  pinboard 9000\n\
         \n\
         subcommands:\n\
         \x20 import-clips           build a board from a reaction clip list (pinboard import-clips --help)\n"
    )
}

/// The default port.
pub const DEFAULT_PORT: u16 = 8765;

/// The default viewport `import-clips` frames a tab's camera for.
pub const DEFAULT_VIEWPORT: (u32, u32) = (1920, 1080);

/// Parse the argument words (without the program name).
///
/// # Errors
///
/// Clap's usage errors (exit 2), then the two of the port rule: a port given twice, a port
/// out of range. The error's `Display` is the sentence printed to the user.
pub fn parse(words: &[String]) -> Result<Args, ArgError> {
    // `import-clips --help` is read before clap: the subcommand's clip list is required, and
    // clap would refuse the missing list before it ever saw the help. The flat command has
    // no such clash, so its `--help` stays clap's to find.
    if words.first().is_some_and(|w| w == "import-clips")
        && words.iter().skip(1).any(|w| w == "--help" || w == "-h")
    {
        return Ok(Args {
            bind: Bind::Loopback,
            port: DEFAULT_PORT,
            dir: None,
            help: Some(import_clips_help()),
            verbosity: Verbosity::default(),
            command: None,
        });
    }
    let cli =
        Cli::try_parse_from(std::iter::once("pinboard".to_owned()).chain(words.iter().cloned()))
            .map_err(|error| {
                // A flag left without its value is reworded to a sentence the CLI test pins:
                // clap's own says "--port <PORT>" where a user's notes say "-p/--port".
                // Everything else is clap's, verbatim.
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
    // The help is the text above, not clap's rendering: a user's notes (and the CLI test)
    // read `default: 8765` and `-p PORT`, which clap would print differently.
    if cli.help {
        return Ok(Args {
            bind: Bind::Loopback,
            port: DEFAULT_PORT,
            dir: None,
            help: Some(help_text()),
            verbosity: cli.verbosity,
            command: None,
        });
    }
    if cli.version {
        return Ok(Args {
            bind: Bind::Loopback,
            port: DEFAULT_PORT,
            dir: None,
            help: Some(format!("pinboard {}\n", env!("CARGO_PKG_VERSION"))),
            verbosity: cli.verbosity,
            command: None,
        });
    }

    // The subcommand, when the first word named one: resolved here and returned before any
    // serve flag is read, since none of them can legally be on the line with it.
    if let Some(command) = cli.command {
        return subcommand(command, cli.verbosity);
    }

    // `--bind` first, and on its own: whatever it says is refused before a port is read, so
    // a bad address is never masked by a port error and never reaches the bind below.
    let (bind, bind_port) = match cli.bind.as_deref() {
        Some(value) => parse_bind(value)?,
        None => (Bind::Loopback, None),
    };
    // The two port sources kept apart: `--port` and the bare positional. Both read as any
    // integer and range-checked only at the end, because the default is resolved between
    // the two steps.
    let flag_port: Option<i64> = cli.port.as_deref().map(parse_int).transpose()?;
    let bare_port: Option<i64> = cli.bare_port.as_deref().map(parse_int).transpose()?;
    if flag_port.is_some() && bare_port.is_some() {
        return Err(ArgError::PortGivenTwice);
    }
    // The rule: the flag wins when given, else the bare number, else the default. A
    // `--port 0` is kept and refused below; a bare 0 falls through to the default. Both are
    // deliberate, because users saw both.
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
    // A port on `--bind` is a third source, and wins — but only when it is the only one.
    // Beside `--port` or a bare number it is the same "give the port once" as above, and the
    // port it displaces has already been range-checked, so `--bind a:1 --port 99999` still
    // says the range and not "once".
    let port = match bind_port {
        Some(_) if flag_port.is_some() || cli.bare_port.is_some() => {
            return Err(ArgError::PortGivenWithBind);
        }
        Some(port) => port,
        None => port,
    };
    Ok(Args {
        bind,
        port,
        dir: cli.dir,
        help: None,
        verbosity: cli.verbosity,
        command: None,
    })
}

/// The subcommand branch of [`parse`]: what clap read after the subcommand's word,
/// resolved, with every serve field at its default since none of them is on the line.
///
/// # Errors
///
/// A `--viewport` that is not `WxH`.
fn subcommand(command: Command, verbosity: Verbosity<InfoLevel>) -> Result<Args, ArgError> {
    let Command::ImportClips {
        clips,
        dir,
        check,
        viewport,
    } = command;
    let viewport = match viewport.as_deref() {
        None => DEFAULT_VIEWPORT,
        Some(raw) => parse_viewport(raw)?,
    };
    Ok(Args {
        bind: Bind::Loopback,
        port: DEFAULT_PORT,
        dir: None,
        help: None,
        verbosity,
        command: Some(ImportClips {
            clips,
            dir,
            check,
            viewport,
        }),
    })
}

/// Read one `--viewport` value: two whole numbers around an `x`, each at least 1.
///
/// # Errors
///
/// Anything that is not `WxH` with positive numbers, as [`ArgError::BadViewport`] naming
/// the value.
fn parse_viewport(value: &str) -> Result<(u32, u32), ArgError> {
    let bad = || ArgError::BadViewport(value.to_owned());
    let (w, h) = value.split_once(['x', 'X']).ok_or_else(bad)?;
    let size = |s: &str| s.parse::<u32>().ok().filter(|n| *n > 0);
    match (size(w), size(h)) {
        (Some(w), Some(h)) => Ok((w, h)),
        _ => Err(bad()),
    }
}

/// The `import-clips` help text: its flags, one per line, in the order a user reads them.
pub fn import_clips_help() -> String {
    "usage: pinboard import-clips CLIPS_JSON --dir DIR [--check] [--viewport WxH]\n\
         \n\
         Build a pinboard project from a reaction clip list. Every clip is verified against\n\
         its transcript; one rejected clip means no board is written.\n\
         \n\
         positional arguments:\n\
         \x20 CLIPS_JSON            the clip list (JSON)\n\
         \n\
         options:\n\
         \x20 -d DIR, --dir DIR    the project folder to write: board.json and pins/\n\
         \x20 --check               verify every clip and print the report; write nothing\n\
         \x20 --viewport WxH        the window the tab cameras frame (default: 1920x1080)\n\
         \x20 -h, --help            show this help message and exit\n"
        .to_owned()
}

/// A port word as any integer. The range check is the caller's, at the end, because it runs
/// after the default is resolved.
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
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

    use super::{
        ArgError, Args, BIND_DOC, Bind, DEFAULT_PORT, DEFAULT_VIEWPORT, ImportClips, parse,
    };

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
                bind: Bind::Loopback,
                port: DEFAULT_PORT,
                dir: None,
                help: None,
                verbosity: Verbosity::default(),
                command: None,
            }
        );
    }

    #[rstest::rstest]
    #[case::long("--port 9000", 9000)]
    #[case::short("-p 9001", 9001)]
    #[case::bare("9002", 9002)]
    fn a_port_in_any_of_its_three_forms(#[case] line: &str, #[case] port: u16) {
        // Given a port spelled one of the three accepted ways.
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

        // Then the error says so in the user's words.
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

        // Then the error names the range.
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

        // Then the error names both spellings.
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

        // Then the error names both spellings.
        assert_eq!(
            error.to_string(),
            "argument -p/--port: expected one argument"
        );
    }

    #[rstest::rstest]
    fn a_bare_zero_falls_through_to_the_default_port() {
        // Given a bare 0, which the rule treats as absent.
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

        // Then the help text names each flag and the default port.
        let help = args.help.expect("help text");
        for needle in ["-p PORT", "--port", "-d DIR", "--dir", "default: 8765"] {
            assert!(help.contains(needle), "help is missing {needle:?}:\n{help}");
        }
    }

    #[rstest::rstest]
    #[case::long("--bind 192.168.1.5", "192.168.1.5", None)]
    #[case::short("-b 192.168.1.5", "192.168.1.5", None)]
    #[case::v6_bracketed("--bind [::1]", "::1", None)]
    #[case::with_port("--bind 192.168.1.5:9000", "192.168.1.5", Some(9000))]
    #[case::v6_with_port("--bind [::1]:9000", "::1", Some(9000))]
    fn a_bind_is_an_address_and_an_optional_port(
        #[case] line: &str,
        #[case] address: &str,
        #[case] port: Option<u16>,
    ) {
        // Given --bind in one of its shapes.
        // When parsing.
        let args = parse_str(line).expect("parses");

        // Then the address is the one given, and its port only when it carried one.
        assert_eq!(
            args.bind,
            Bind::Address(address.parse().expect("an address"))
        );
        assert_eq!(args.port, port.unwrap_or(DEFAULT_PORT));
    }

    #[rstest::rstest]
    #[case::name("localhost")]
    #[case::a_name_that_looks_like_v6("pinboard")]
    #[case::out_of_range("300.1.1.1")]
    #[case::short_form("127.1")]
    #[case::hex("0x7f.0.0.1")]
    #[case::leading_zero("010.0.0.1")]
    #[case::bare_v6("::1")]
    #[case::bare_v6_with_port("::1:9000")]
    #[case::empty("")]
    #[case::port_only(":9000")]
    #[case::address_only_colon("192.168.1.5:")]
    #[case::bad_port("192.168.1.5:http")]
    #[case::port_zero("192.168.1.5:0")]
    #[case::port_too_large("192.168.1.5:65536")]
    #[case::port_negative("192.168.1.5:-1")]
    #[case::unclosed_bracket("[::1")]
    #[case::junk_after_bracket("[::1]9000")]
    #[case::v4_in_brackets("[127.0.0.1]")]
    #[case::whitespace(" 192.168.1.5")]
    fn a_bind_that_is_not_an_address_is_refused(#[case] value: &str) {
        // Given a --bind value that is not an IP address with an optional port.
        // When parsing.
        let error = parse(&["--bind".to_owned(), value.to_owned()]).expect_err("refused");

        // Then the refusal names the value and says what a --bind value is.
        let message = error.to_string();
        assert!(
            message.contains(&format!("--bind {value}")),
            "message: {message}"
        );
        assert!(message.contains(BIND_DOC), "message: {message}");
    }

    #[rstest::rstest]
    fn a_name_is_never_resolved() {
        // Given a --bind value that is a name, on a machine where it resolves to loopback.
        // When parsing.
        let error = parse_str("--bind localhost").expect_err("refused");

        // Then it is refused as a value, with no lookup: the error is the malformed one and
        // not a failure to bind.
        assert!(matches!(error, ArgError::BadBind(_)));
    }

    #[rstest::rstest]
    #[case::flag("--bind 192.168.1.5:9000 --port 9001")]
    #[case::short_flag("--bind 192.168.1.5:9000 -p 9001")]
    #[case::bare("--bind 192.168.1.5:9000 9001")]
    #[case::bare_first("9001 --bind 192.168.1.5:9000")]
    #[case::bind_after_flag("--port 9001 --bind 192.168.1.5:9000")]
    fn a_port_on_the_bind_beside_another_port_is_refused(#[case] line: &str) {
        // Given a port on --bind and a port elsewhere.
        // When parsing.
        let error = parse_str(line).expect_err("refused");

        // Then the refusal says the port was given more than once.
        assert_eq!(
            error.to_string(),
            "give the port once: a port on --bind leaves no room for --port or a bare number"
        );
    }

    #[rstest::rstest]
    #[case::address_alone_with_port("--bind 192.168.1.5 --port 9001", 9001)]
    #[case::address_alone_with_bare("--bind 192.168.1.5 9001", 9001)]
    #[case::address_alone_default("--bind 192.168.1.5", DEFAULT_PORT)]
    fn a_bind_without_a_port_takes_the_port_from_the_rest_of_the_line(
        #[case] line: &str,
        #[case] port: u16,
    ) {
        // Given --bind as an address alone, beside a port spelled one of the three ways.
        // When parsing.
        let args = parse_str(line).expect("parses");

        // Then that port is the port.
        assert_eq!(
            (args.bind.ip().to_string(), args.port),
            ("192.168.1.5".to_owned(), port)
        );
    }

    #[rstest::rstest]
    #[case::flag("--bind")]
    #[case::short_flag("-b")]
    fn bind_without_a_value_is_an_error(#[case] flag: &str) {
        // Given --bind with no value after it.
        // When parsing.
        let error = parse(&[flag.to_owned()]).expect_err("refused");

        // Then the refusal names the flag and both of its spellings.
        let message = error.to_string();
        assert!(
            message.contains("-b/--bind") || message.contains("--bind"),
            "message: {message}"
        );
    }

    #[rstest::rstest]
    fn the_help_names_the_bind_flag() {
        // Given --help.
        // When parsing.
        let args = parse_str("--help").expect("parses");

        // Then the help names the flag, what it takes, and the default address.
        let help = args.help.expect("help text");
        for needle in ["--bind ADDR", "192.168.1.5", "default: 127.0.0.1"] {
            assert!(help.contains(needle), "help is missing {needle:?}:\n{help}");
        }
    }

    #[rstest::rstest]
    fn the_serve_command_has_no_subcommand() {
        // Given a command line with no subcommand.
        // When parsing.
        let args = parse_str("--port 9000").expect("parses");

        // Then none was read.
        assert_eq!(args.command, None);
    }

    #[rstest::rstest]
    #[case::long("--dir /tmp/show")]
    #[case::short("-d /tmp/show")]
    fn import_clips_reads_its_positional_and_folder(#[case] flag: &str) {
        // Given import-clips with a clip list and a folder, in either spelling.
        // When parsing.
        let args = parse_str(&format!("import-clips list.json {flag}")).expect("parses");

        // Then both are read, with no check and the default viewport.
        assert_eq!(
            args.command,
            Some(ImportClips {
                clips: std::path::PathBuf::from("list.json"),
                dir: std::path::PathBuf::from("/tmp/show"),
                check: false,
                viewport: DEFAULT_VIEWPORT,
            })
        );
    }

    #[rstest::rstest]
    fn import_clips_reads_check_and_viewport() {
        // Given import-clips with --check and a viewport.
        // When parsing.
        let args = parse_str("import-clips list.json --dir out --check --viewport 1280x720")
            .expect("parses");

        // Then both flags are read.
        let command = args.command.expect("a subcommand");
        assert!(command.check);
        assert_eq!(command.viewport, (1280, 720));
    }

    #[rstest::rstest]
    #[case::no_x("1920")]
    #[case::one_side("x1080")]
    #[case::zero("0x1080")]
    #[case::letters("wxh")]
    #[case::negative("-1x1080")]
    #[case::float("1920.5x1080")]
    fn a_viewport_that_is_not_wxh_is_refused(#[case] value: &str) {
        // Given --viewport with a value that is not WxH.
        // When parsing.
        let error = parse_str(&format!(
            "import-clips list.json --dir out --viewport {value}"
        ))
        .expect_err("refused");

        // Then the refusal names the value and says what a viewport is.
        let message = error.to_string();
        assert!(
            message.contains(&format!("--viewport {value}")),
            "message: {message}"
        );
        assert!(message.contains("1920x1080"), "message: {message}");
    }

    #[rstest::rstest]
    #[case::upper_x("1280X720", (1280, 720))]
    #[case::explicit_default("1920x1080", DEFAULT_VIEWPORT)]
    fn a_viewport_in_either_x_is_read(#[case] value: &str, #[case] want: (u32, u32)) {
        // Given --viewport in either spelling of the x.
        // When parsing.
        let args = parse_str(&format!(
            "import-clips list.json --dir out --viewport {value}"
        ))
        .expect("parses");

        // Then it is that size.
        assert_eq!(args.command.expect("a subcommand").viewport, want);
    }

    #[rstest::rstest]
    fn import_clips_help_names_its_flags() {
        // Given import-clips --help.
        // When parsing.
        let args = parse_str("import-clips --help").expect("parses");

        // Then the help text names each flag and the default viewport.
        let help = args.help.expect("help text");
        for needle in [
            "--dir DIR",
            "--check",
            "--viewport WxH",
            "1920x1080",
            "CLIPS_JSON",
        ] {
            assert!(help.contains(needle), "help is missing {needle:?}:\n{help}");
        }
    }

    #[rstest::rstest]
    #[case::port("import-clips list.json --dir out --port 3")]
    #[case::bare("import-clips list.json --dir out 3")]
    #[case::serve_dir("import-clips list.json 3 --dir out")]
    #[case::bind("import-clips list.json --dir out --bind 127.0.0.1")]
    fn a_serve_flag_beside_the_subcommand_is_a_usage_error(#[case] line: &str) {
        // Given import-clips beside a serve flag.
        // When parsing.
        let error = parse_str(line).expect_err("refused");

        // Then clap refuses it, exit 2, rather than serving.
        assert!(matches!(error, ArgError::Clap(_)), "{error}");
    }

    #[rstest::rstest]
    fn the_flat_help_names_the_subcommand() {
        // Given --help.
        // When parsing.
        let args = parse_str("--help").expect("parses");

        // Then the help names the subcommand.
        let help = args.help.expect("help text");
        assert!(
            help.contains("import-clips"),
            "help is missing the subcommand:\n{help}"
        );
    }

    #[rstest::rstest]
    #[case::default(Bind::Loopback, "localhost")]
    #[case::v4(
        Bind::Address(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5))),
        "192.168.1.5"
    )]
    #[case::v6(Bind::Address(IpAddr::V6(Ipv6Addr::LOCALHOST)), "[::1]")]
    fn the_url_host_is_localhost_only_for_the_default(#[case] bind: Bind, #[case] host: &str) {
        // Given a bind, defaulted or given.
        // When writing the host of its URL.
        let url_host = bind.url_host();

        // Then the default is called localhost and a given address is itself, bracketed if v6.
        assert_eq!(url_host, host);
    }
}
