//! The command line, exercised the way `test/test_cli.py` exercised it: the real binary as
//! a subprocess, talked to over HTTP. The pure parse is tested beside `args.rs`; these
//! prove the process edge — the banner, the exit codes, and that `--dir` really is the
//! project every write lands in.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Barrier, Mutex};

use reqwest::StatusCode;
use sha2::{Digest, Sha256};

/// A running server: the process, the port it was asked for, and its stdout so far.
struct Running {
    child: Child,
    port: u16,
    stdout: Arc<Mutex<Vec<String>>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Running {
    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    /// The first stdout line starting with `prefix`.
    fn line_starting(&self, prefix: &str) -> Option<String> {
        self.stdout
            .lock()
            .expect("stdout lock")
            .iter()
            .find(|l| l.starts_with(prefix))
            .cloned()
    }
}

/// A project folder under the scratch root.
fn project(root: &Path) -> PathBuf {
    root.join("proj")
}

/// Start the binary over `cwd` with `args`, wait until `/` answers, and keep every stdout
/// line it prints so a test can read the banner.
fn launch(args: &[&str], cwd: &Path, port: u16) -> Running {
    let mut child = Command::new(env!("CARGO_BIN_EXE_pinboard"))
        .args(args)
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn pinboard");
    let stdout = child.stdout.take().expect("stdout");
    let lines = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&lines);
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            sink.lock().expect("stdout lock").push(line);
        }
    });
    let url = format!("http://127.0.0.1:{port}/");
    let client = reqwest::blocking::Client::new();
    for _ in 0..100 {
        // "Up" is a served app, not a bound socket: wait for the 200 on /.
        if client
            .get(&url)
            .send()
            .is_ok_and(|r| r.status() == StatusCode::OK)
        {
            return Running {
                child,
                port,
                stdout: lines,
            };
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    panic!("pinboard did not come up on port {port}");
}

/// Run the binary to completion and return (code, stdout, stderr).
fn run_to_exit(args: &[&str], cwd: &Path) -> (i32, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_pinboard"))
        .args(args)
        .current_dir(cwd)
        .output()
        .expect("run pinboard");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

/// A free loopback port, by binding and releasing one.
fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .expect("bind")
        .local_addr()
        .expect("addr")
        .port()
}

/// An empty project folder under the scratch root.
fn empty_project(tmp: &tempfile::TempDir) -> PathBuf {
    let proj = project(tmp.path());
    std::fs::create_dir_all(&proj).expect("mkdir");
    proj
}

#[rstest::rstest]
fn the_port_flag_binds_the_requested_port() {
    // Given an empty project and --port.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts over it.
    let running = launch(&["--port", &port.to_string()], &proj, port);

    // Then / answers 200.
    let response = reqwest::blocking::get(running.url("/")).expect("GET /");
    assert_eq!(response.status(), StatusCode::OK);
}

#[rstest::rstest]
fn the_short_port_flag_binds() {
    // Given an empty project and -p.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts with the short flag.
    let running = launch(&["-p", &port.to_string()], &proj, port);

    // Then / answers 200.
    let response = reqwest::blocking::get(running.url("/")).expect("GET /");
    assert_eq!(response.status(), StatusCode::OK);
}

#[rstest::rstest]
fn a_bare_port_is_still_accepted() {
    // Given an empty project and a bare port.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts with it.
    let running = launch(&[&port.to_string()], &proj, port);

    // Then / answers 200.
    let response = reqwest::blocking::get(running.url("/")).expect("GET /");
    assert_eq!(response.status(), StatusCode::OK);
}

#[rstest::rstest]
fn dir_serves_another_folder_from_an_unrelated_cwd() {
    // Given a project and an unrelated working directory.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let elsewhere = tmp.path().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).expect("mkdir");
    let port = free_port();

    // When the binary starts with --dir from the unrelated directory.
    let proj_str = proj.to_str().expect("utf8").to_owned();
    let running = launch(
        &["--port", &port.to_string(), "--dir", &proj_str],
        &elsewhere,
        port,
    );

    // Then / answers, and /import and /save land in the --dir project, not in cwd.
    let response = reqwest::blocking::get(running.url("/")).expect("GET /");
    assert_eq!(response.status(), StatusCode::OK);
    let client = reqwest::blocking::Client::new();
    let imported = client
        .post(running.url("/import?name=x.txt"))
        .body("hello")
        .send()
        .expect("POST import");
    let path: serde_json::Value = imported.json().expect("json");
    assert_eq!(
        path.get("path").and_then(serde_json::Value::as_str),
        Some("pins/x.txt")
    );
    assert!(
        proj.join("pins").join("x.txt").is_file(),
        "the file is in the --dir project"
    );
    let folder = client
        .head(running.url("/ping"))
        .send()
        .expect("HEAD ping")
        .headers()
        .get("x-pinboard-folder")
        .expect("the ping names the folder")
        .to_str()
        .expect("utf8")
        .to_owned();
    client
        .post(running.url(&format!("/save?folder={folder}")))
        .body(r#"{"ok": 1}"#)
        .send()
        .expect("POST save");
    assert!(
        proj.join("board.json").is_file(),
        "board.json is in the --dir project"
    );
    assert!(!elsewhere.join("pins").exists(), "nothing landed in cwd");
    assert!(
        !elsewhere.join("board.json").exists(),
        "nothing landed in cwd"
    );

    // And the banner names the served folder.
    let banner = running
        .line_starting("pinboard: serving ")
        .expect("a banner");
    assert!(
        banner.contains(proj.to_str().expect("utf8")),
        "banner: {banner}"
    );
}

#[rstest::rstest]
fn the_port_given_twice_exits_2() {
    // Given --port and a bare port together.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, _, stderr) = run_to_exit(&["--port", "8935", "8936"], tmp.path());

    // Then it exits 2 before binding anything, saying "not both".
    assert_eq!(code, 2);
    assert!(stderr.contains("not both"), "stderr: {stderr}");
}

#[rstest::rstest]
fn a_port_out_of_range_exits_2() {
    // Given a port past 65535.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, _, stderr) = run_to_exit(&["--port", "99999"], tmp.path());

    // Then it exits 2, naming the range.
    assert_eq!(code, 2);
    assert!(stderr.contains("1-65535"), "stderr: {stderr}");
}

#[rstest::rstest]
fn a_missing_dir_exits_1() {
    // Given --dir pointing at a folder that does not exist.
    let tmp = tempfile::tempdir().expect("tempdir");
    let nope = tmp.path().join("nope");

    // When the binary is run.
    let (code, _, stderr) = run_to_exit(&["--dir", nope.to_str().expect("utf8")], tmp.path());

    // Then it exits 1, saying it is not a folder.
    assert_eq!(code, 1);
    assert!(stderr.contains("not a folder"), "stderr: {stderr}");
}

#[rstest::rstest]
fn an_empty_dir_serves_the_app() {
    // Given a project folder with nothing in it — no board.json, no pins/.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts over it.
    let running = launch(&[&port.to_string()], &proj, port);

    // Then / answers 200 with the embedded index.html, and board.json answers 204.
    let response = reqwest::blocking::get(running.url("/")).expect("GET /");
    assert_eq!(response.status(), StatusCode::OK);
    let board = reqwest::blocking::get(running.url("/board.json")).expect("GET board.json");
    assert_eq!(board.status(), StatusCode::NO_CONTENT);
}

#[rstest::rstest]
fn help_lists_the_flags_and_exits_0() {
    // Given --help.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, stdout, _) = run_to_exit(&["--help"], tmp.path());

    // Then it exits 0 and stdout names every flag, as the Python's did.
    assert_eq!(code, 0);
    for needle in ["-p PORT", "--port", "-d DIR", "--dir", "default: 8765"] {
        assert!(
            stdout.contains(needle),
            "help is missing {needle:?}:\n{stdout}"
        );
    }
}

/// A project whose pins/ holds `count` files of `size` bytes of distinct pseudo-random data,
/// so a de-dupe lookup has real bytes to hash. Distinct, because the scan stops at the first
/// match and a lookup for a digest that is not there walks every file.
fn project_with_pins(tmp: &tempfile::TempDir, count: usize, size: usize) -> PathBuf {
    let proj = empty_project(tmp);
    let pins = proj.join("pins");
    std::fs::create_dir_all(&pins).expect("mkdir pins");
    for i in 0..count {
        let mut bytes = vec![0u8; size];
        // xorshift over the buffer: cheap, deterministic, different per file.
        let mut state = (i as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        for chunk in bytes.chunks_mut(8) {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state.wrapping_shl(17);
            for (j, b) in chunk.iter_mut().enumerate() {
                *b = (state >> (8 * j)) as u8;
            }
        }
        std::fs::write(pins.join(format!("old-{i:03}.bin")), &bytes).expect("write pin");
    }
    proj
}

#[rstest::rstest]
fn a_ping_is_answered_while_a_de_dupe_lookup_is_still_scanning() {
    // Given a running server over a project whose pins/ is large enough that a full
    // de-dupe scan takes real time, and a digest no file has (the lookup must miss).
    let tmp = tempfile::tempdir().expect("tempdir");
    // 64 MiB: enough that the first scan takes seconds in a debug build, little enough
    // that seeding it costs the suite nothing. The index makes every later scan instant.
    let proj = project_with_pins(&tmp, 16, 4 * 1024 * 1024);
    let port = free_port();
    let running = launch(&[&port.to_string()], &proj, port);
    let miss = format!("{:x}", Sha256::digest(b"no pin holds these bytes"));
    let lookup_url = running.url(&format!("/import?hash={miss}"));

    // When the lookup is fired on its own thread, and a ping is sent the moment it is in
    // flight. The barrier puts the two requests side by side; the flag records whether the
    // lookup has replied by the time the ping's reply is in hand.
    let lookup_replied = Arc::new(AtomicBool::new(false));
    let both = Arc::new(Barrier::new(2));
    let lookup = std::thread::spawn({
        let replied = Arc::clone(&lookup_replied);
        let both = Arc::clone(&both);
        move || {
            both.wait();
            let status = reqwest::blocking::get(&lookup_url)
                .expect("GET lookup")
                .status();
            replied.store(true, Ordering::SeqCst);
            status
        }
    });
    both.wait();
    let ping = reqwest::blocking::get(running.url("/ping")).expect("GET ping");

    // Then the ping answered 204 while the lookup was still outstanding — the heartbeat
    // was never queued behind the scan — and the lookup itself then completed with a miss.
    assert_eq!(ping.status(), StatusCode::NO_CONTENT);
    assert!(
        !lookup_replied.load(Ordering::SeqCst),
        "the lookup finished before the ping: the scan still holds the server"
    );
    assert_eq!(lookup.join().expect("lookup thread"), StatusCode::OK);
}
