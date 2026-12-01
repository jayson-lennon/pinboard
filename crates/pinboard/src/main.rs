//! The pinboard server binary. A thin shell: the command line goes in, [`pinboard::run`]
//! decides everything else. Kept free of every tool name, route and slice so the binary has
//! nothing in it a test needs to reach.

#![forbid(unsafe_code)]

fn main() -> std::process::ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    pinboard::run(&words)
}
