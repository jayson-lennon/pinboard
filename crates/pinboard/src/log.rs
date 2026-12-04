//! The tracing subscriber: what gets logged, and where.
//!
//! A server's terminal is its log, so every event goes to stderr through the stock
//! formatter — no file layer, no compact-span renderer (those exist in jinn because a TUI
//! cannot write to its own screen and because actor hops nest a dozen deep; neither is
//! true here). What is kept from jinn is the filter contract, which is the part a user
//! feels:
//!
//! * no `RUST_LOG` → a global `warn` floor keeps third-party warnings and errors visible,
//!   while `pinboard={v}` is the only thing `-v`/`-q` touch;
//! * `-q` steps the floor down to `error` (quiet quiets dependencies too); `-qq` is `off`;
//! * any `RUST_LOG` → used verbatim; the user has taken manual control of everything.
//!
//! The default level for the app's own crates is `info`, so a capture job's phases and one
//! line per request are on without a flag — the Python's console, kept. That is why the
//! verbosity is `Verbosity<InfoLevel>` (default info, `-v` debug, `-vv` trace) rather than
//! jinn's `WarnLevel`: a server has something to say at rest; a TUI does not.
//!
//! What each level is for, so the log reads the same way everywhere:
//!
//! * `info` — a thing happened, one line, no span needed: the access log (a request that is
//!   not a poll), a capture's phases, a sheet rendered. Readable at rest.
//! * `debug` — the shape of the work: an `#[instrument]` span per handler and per pipeline
//!   step (the media write, the de-dupe lookup, the probe, the render), nested under the
//!   request's span, each closing with what it produced. `-v`.
//! * `trace` — the client talking to itself: `/ping`, the status and de-dupe polls, and the
//!   `debug` spans' own entry/exit lines when the formatter prints them. `-vv`.

use clap_verbosity_flag::{InfoLevel, Verbosity};

/// The prefix every workspace crate's target starts with, so one directive covers them all.
const APP_PREFIX: &str = "pinboard";

/// The `EnvFilter` directive string for this run. Pure, so the five contracts above are
/// unit-tested without installing a subscriber.
#[must_use]
pub fn filter_for(rust_log: Option<&str>, verbosity: Verbosity<InfoLevel>) -> String {
    match rust_log {
        // Any RUST_LOG is the whole filter — nothing is appended, no floor is injected.
        Some(log) => log.to_owned(),
        None => filter_from_verbosity(verbosity),
    }
}

/// The automatic filter: a floor for dependencies plus the app's own level.
fn filter_from_verbosity(verbosity: Verbosity<InfoLevel>) -> String {
    use clap_verbosity_flag::VerbosityFilter;
    match verbosity.filter() {
        VerbosityFilter::Off => "off".to_owned(),
        VerbosityFilter::Error => format!("error,{APP_PREFIX}=error"),
        // Below info the app is quieted too but dependencies keep their warnings: the
        // floor never rises above warn, so `-q` only ever takes output away.
        VerbosityFilter::Warn => format!("warn,{APP_PREFIX}=warn"),
        level => format!("warn,{APP_PREFIX}={level}"),
    }
}

/// Install the global subscriber: stderr, the stock formatter, the filter from
/// [`filter_for`] over `RUST_LOG` and `-v`.
///
/// # Panics
///
/// Panics if called twice or after another subscriber was set — a startup-ordering bug,
/// not a runtime condition, so it is left to panic.
pub fn init(verbosity: Verbosity<InfoLevel>) {
    let rust_log = std::env::var("RUST_LOG").ok();
    let filter = tracing_subscriber::EnvFilter::new(filter_for(rust_log.as_deref(), verbosity));
    // Colour only when stderr is a terminal: a redirected log (a harness's pipe, a file)
    // must stay greppable, and the stock formatter cannot tell on its own.
    let is_tty = std::io::IsTerminal::is_terminal(&std::io::stderr());
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .with_target(false)
        .with_ansi(is_tty)
        .init();
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use clap_verbosity_flag::Verbosity;
    use rstest::rstest;

    use super::filter_for;

    #[rstest]
    fn filter_without_rust_log_defaults_to_warn_floor_and_info_app() {
        // Given no RUST_LOG and the default verbosity.
        let verbosity = Verbosity::new(0, 0);

        // When building the filter.
        let filter = filter_for(None, verbosity);

        // Then dependencies sit at warn and the app's crates at info — the access log and
        // the capture phases are on without a flag.
        assert_eq!(filter, "warn,pinboard=info");
    }

    #[rstest]
    fn filter_verbosity_raises_only_the_app() {
        // Given no RUST_LOG and -v.
        let verbosity = Verbosity::new(1, 0);

        // When building the filter.
        let filter = filter_for(None, verbosity);

        // Then the app rises to debug while the floor stays at warn.
        assert_eq!(filter, "warn,pinboard=debug");
    }

    #[rstest]
    fn filter_quiet_lowers_the_app_but_keeps_the_floor() {
        // Given no RUST_LOG and -q.
        let verbosity = Verbosity::new(0, 1);

        // When building the filter.
        let filter = filter_for(None, verbosity);

        // Then the app drops to warn and dependencies stay there too — quiet takes away
        // the app's chatter, never a dependency's warning.
        assert_eq!(filter, "warn,pinboard=warn");
    }

    #[rstest]
    fn filter_double_quiet_lowers_floor_to_error() {
        // Given no RUST_LOG and -qq.
        let verbosity = Verbosity::new(0, 2);

        // When building the filter.
        let filter = filter_for(None, verbosity);

        // Then only errors remain, from anything.
        assert_eq!(filter, "error,pinboard=error");
    }

    #[rstest]
    fn filter_triple_quiet_turns_everything_off() {
        // Given no RUST_LOG and -qqq.
        let verbosity = Verbosity::new(0, 3);

        // When building the filter.
        let filter = filter_for(None, verbosity);

        // Then the whole filter is off.
        assert_eq!(filter, "off");
    }

    #[rstest]
    fn filter_rust_log_overrides_entirely() {
        // Given a RUST_LOG and any verbosity.
        let verbosity = Verbosity::new(2, 0);

        // When building the filter.
        let filter = filter_for(Some("pinboard_import=trace,tower_http=debug"), verbosity);

        // Then it is used verbatim — nothing appended, no floor injected.
        assert_eq!(filter, "pinboard_import=trace,tower_http=debug");
    }
}
