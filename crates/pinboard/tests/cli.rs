//! The command line, exercised the way `test/test_cli.py` exercised it: the real binary as
//! a subprocess, talked to over HTTP. The pure parse is tested beside `args.rs`; these
//! prove the process edge — the banner, the exit codes, and that `--dir` really is the
//! project every write lands in.

#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]
#![allow(clippy::panic, reason = "a failed arrangement is a failed test")]
#![allow(
    clippy::indexing_slicing,
    reason = "a test reads the JSON keys it arranged for by name"
)]

use std::ffi::OsStr;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Barrier, Mutex};

use reqwest::StatusCode;
use sha2::{Digest, Sha256};

/// A running server: the process, the address and port it was asked for, and its stdout so
/// far. The address is `127.0.0.1` unless the test launched with `--bind`, because a server
/// bound elsewhere does not answer there, and polling the wrong address is a five-second wait
/// and a "did not come up" for a server that is up.
struct Running {
    child: Child,
    address: String,
    port: u16,
    stdout: Arc<Mutex<Vec<String>>>,
    /// A page holding the leader's seat, opened by [`Running::with_leader`]. It lives on
    /// its own thread until the server does; dropping the join handle would detach it, so
    /// the server's death ends the thread and never the other way round.
    leader: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Running {
    fn url(&self, path: &str) -> String {
        let host = match self.address.parse::<std::net::IpAddr>() {
            Ok(std::net::IpAddr::V6(ip)) => format!("[{ip}]"),
            _ => self.address.clone(),
        };
        format!("http://{host}:{}{path}", self.port)
    }

    /// Open the board as its one page, which makes this the leader — what a browser
    /// opening the board is. Only the leader's save is written, so a test that saves needs
    /// one. The page's token, which its saves must name, is what comes back.
    fn with_leader(mut self) -> (Self, String) {
        let host = match self.address.parse::<std::net::IpAddr>() {
            Ok(std::net::IpAddr::V6(ip)) => format!("[{ip}]"),
            _ => self.address.clone(),
        };
        let client = reqwest::blocking::Client::new();
        let folder = client
            .head(self.url("/ping"))
            .send()
            .expect("HEAD ping")
            .headers()
            .get("x-pinboard-folder")
            .expect("the ping names the folder")
            .to_str()
            .expect("utf8")
            .to_owned();
        let token = "the-one-page".to_owned();
        let url = format!("ws://{host}:{}/sync?folder={folder}&t={token}", self.port);
        let (ready, is_ready) = std::sync::mpsc::channel::<()>();
        let leader = std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("runtime");
            rt.block_on(async move {
                use futures_util::StreamExt as _;
                let (mut socket, _response) = tokio_tungstenite::connect_async(url)
                    .await
                    .expect("open /sync");
                let hello = socket.next().await.expect("a frame").expect("ok");
                assert!(
                    matches!(hello, tokio_tungstenite::tungstenite::Message::Text(_)),
                    "the first frame is the hello"
                );
                // Held open, reading whatever comes so the server's writes never block.
                let _ = ready.send(());
                while let Some(Ok(_frame)) = socket.next().await {}
            });
        });
        is_ready
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("the leader page came up");
        self.leader = Some(leader);
        (self, token)
    }

    /// Every captured line, stdout and stderr alike, that contains `needle`.
    fn lines_containing(&self, needle: &str) -> Vec<String> {
        self.stdout
            .lock()
            .expect("stdout lock")
            .iter()
            .filter(|l| l.contains(needle))
            .cloned()
            .collect()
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
/// line it prints so a test can read the banner. Polls `127.0.0.1`, the default bind.
fn launch(args: &[&str], cwd: &Path, port: u16) -> Running {
    launch_on(args, cwd, "127.0.0.1", port)
}

/// As [`launch`], for a server started with `--bind <address>`: it waits until `/` answers
/// on that address, and not before.
fn launch_on(args: &[&str], cwd: &Path, address: &str, port: u16) -> Running {
    launch_with_env(args, cwd, address, port, &[])
}

/// As [`launch_on`], with the environment variables `env` set for the child, and its
/// stderr captured beside its stdout: the configuration file's warnings go to stderr, so
/// a test that asserts on them must keep the stream.
fn launch_with_env(
    args: &[&str],
    cwd: &Path,
    address: &str,
    port: u16,
    env: &[(&str, &str)],
) -> Running {
    let mut command = Command::new(env!("CARGO_BIN_EXE_pinboard"));
    command
        .args(args)
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // The config directory is the scratch folder unless a test names another: the binary
    // writes its default pinboard.toml there on first start, and that must never be the
    // developer's own config directory, which every later test would then read.
    let config = env
        .iter()
        .find(|(key, _)| *key == "XDG_CONFIG_HOME")
        .map_or_else(
            || cwd.join("xdg-config").into_os_string(),
            |(_, value)| OsStr::new(value).to_os_string(),
        );
    command.env("XDG_CONFIG_HOME", &config);
    for (key, value) in env {
        command.env(key, value);
    }
    let mut child = command.spawn().expect("spawn pinboard");
    let stdout = child.stdout.take().expect("stdout");
    let stderr = child.stderr.take().expect("stderr");
    let lines = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&lines);
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            sink.lock().expect("stdout lock").push(line);
        }
    });
    let sink = Arc::clone(&lines);
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            sink.lock().expect("stderr lock").push(line);
        }
    });
    let host = match address.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V6(ip)) => format!("[{ip}]"),
        _ => address.to_owned(),
    };
    let url = format!("http://{host}:{port}/");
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
                address: address.to_owned(),
                port,
                stdout: lines,
                leader: None,
            };
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    panic!("pinboard did not come up on {address}:{port}");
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
    // The save is the leader's: a browser opening the board is what makes one.
    let (running, page) = running.with_leader();
    client
        .post(running.url(&format!("/save?folder={folder}&page={page}")))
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

/// The script element's body in `page`: the JSON the configuration is carried as.
fn config_json(page: &str) -> serde_json::Value {
    let open = "<script id=\"pinboard-config\" type=\"application/json\">";
    let start = page.find(open).expect("the configuration script") + open.len();
    let (_, rest) = page.split_at(start);
    let end = rest.find("</script>").expect("the script closes");
    let (body, _) = rest.split_at(end);
    serde_json::from_str(body).expect("the script is JSON")
}

/// Launch the binary over `proj` with `XDG_CONFIG_HOME` at `config`, and GET `/`.
fn document_under(config: &Path, proj: &Path, port: u16) -> (Running, serde_json::Value) {
    let running = launch_with_env(
        &[&port.to_string()],
        proj,
        "127.0.0.1",
        port,
        &[("XDG_CONFIG_HOME", config.to_str().expect("utf8"))],
    );
    let page = reqwest::blocking::get(running.url("/"))
        .expect("GET /")
        .text()
        .expect("the page");
    (running, config_json(&page))
}

#[rstest::rstest]
fn without_a_config_file_the_document_carries_the_defaults() {
    // Given a config directory with no pinboard file in it.
    let tmp = tempfile::tempdir().expect("tempdir");
    let config = tmp.path().join("config");
    std::fs::create_dir_all(&config).expect("mkdir config");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts and / is read.
    let (_running, json) = document_under(&config, &proj, port);

    // Then the document carries the defaults, the step being the old per-notch amount.
    assert_eq!(json["zoomStep"], (100_f64 * 0.0015).exp());
    assert_eq!(json["zoomDuration"], 150);
    assert_eq!(json["gridAngle"], 35);
    assert_eq!(json["interactModifier"], "alt");
}

#[rstest::rstest]
fn a_first_start_writes_the_config_file_with_the_defaults() {
    // Given a config directory with no pinboard file in it.
    let tmp = tempfile::tempdir().expect("tempdir");
    let config = tmp.path().join("config");
    std::fs::create_dir_all(&config).expect("mkdir config");
    let file = config.join("pinboard").join("pinboard.toml");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts over a project.
    let _running = launch_with_env(
        &[&port.to_string()],
        &proj,
        "127.0.0.1",
        port,
        &[("XDG_CONFIG_HOME", config.to_str().expect("utf8"))],
    );

    // Then the file is on disk, with every key at its default.
    let written = std::fs::read_to_string(&file).expect("the file was written");
    for line in [
        "zoomStep = 1.161834242728283",
        "zoomDuration = 150",
        "gridAngle = 35",
        "interactModifier = \"alt\"",
    ] {
        assert!(written.contains(line), "{line:?} missing from:\n{written}");
    }
}

#[rstest::rstest]
fn a_second_start_reads_the_file_the_first_one_wrote() {
    // Given a config directory where a first start wrote the default file.
    let tmp = tempfile::tempdir().expect("tempdir");
    let config = tmp.path().join("config");
    std::fs::create_dir_all(&config).expect("mkdir config");
    let proj = empty_project(&tmp);
    let port = free_port();
    let env: &[(&str, &str)] = &[("XDG_CONFIG_HOME", config.to_str().expect("utf8"))];
    let first = launch_with_env(&[&port.to_string()], &proj, "127.0.0.1", port, env);
    drop(first);
    // And the user then edited one key in it.
    let file = config.join("pinboard").join("pinboard.toml");
    let written = std::fs::read_to_string(&file).expect("the file was written");
    let edited = written.replace("zoomStep = 1.161834242728283", "zoomStep = 2.5");
    std::fs::write(&file, &edited).expect("edit");

    // When the binary starts again over the same project.
    let running = launch_with_env(&[&port.to_string()], &proj, "127.0.0.1", port, env);

    // Then the document carries the edited value, and the file is the user's edit, not rewritten.
    let page = reqwest::blocking::get(running.url("/"))
        .expect("GET /")
        .text()
        .expect("the page");
    assert_eq!(config_json(&page)["zoomStep"], 2.5);
    assert_eq!(
        std::fs::read_to_string(&file).expect("read"),
        edited,
        "the file was rewritten over the user's edit"
    );
}

#[rstest::rstest]
fn a_config_file_reaches_the_document() {
    // Given a pinboard.toml naming all four keys.
    let tmp = tempfile::tempdir().expect("tempdir");
    let config = tmp.path().join("config");
    let file = config.join("pinboard").join("pinboard.toml");
    std::fs::create_dir_all(file.parent().expect("parent")).expect("mkdir");
    std::fs::write(
        &file,
        "zoomStep = 2.0\nzoomDuration = 400\ngridAngle = 55\ninteractModifier = \"ctrl\"\n",
    )
    .expect("write config");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts and / is read.
    let (running, json) = document_under(&config, &proj, port);

    // Then the document carries each of the file's values, and nothing was warned.
    assert_eq!(json["zoomStep"], 2.0);
    assert_eq!(json["zoomDuration"], 400);
    assert_eq!(json["gridAngle"], 55);
    assert_eq!(json["interactModifier"], "ctrl");
    assert!(
        running.lines_containing("WARN").is_empty(),
        "a clean file warns nothing: {:?}",
        running.lines_containing("WARN")
    );
}

#[rstest::rstest]
fn a_bad_config_key_is_warned_once_and_serves_its_default() {
    // Given a pinboard.toml with one good key and one bad.
    let tmp = tempfile::tempdir().expect("tempdir");
    let config = tmp.path().join("config");
    let file = config.join("pinboard").join("pinboard.toml");
    std::fs::create_dir_all(file.parent().expect("parent")).expect("mkdir");
    std::fs::write(&file, "zoomStep = 3.0\nzoomDuration = \"x\"\n").expect("write config");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts and / is read.
    let (running, json) = document_under(&config, &proj, port);

    // Then the good key applies, the bad one is its default, and one warning names the
    // file and the key.
    assert_eq!(json["zoomStep"], 3.0);
    assert_eq!(json["zoomDuration"], 150);
    let warnings = running.lines_containing("WARN");
    let warnings: Vec<&String> = warnings
        .iter()
        .filter(|l| l.contains("pinboard.toml"))
        .collect();
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert!(warnings[0].contains("zoomDuration"), "{}", warnings[0]);
    assert!(
        warnings[0].contains(&file.display().to_string()),
        "{}",
        warnings[0]
    );
}

#[rstest::rstest]
fn help_lists_the_flags_and_exits_0() {
    // Given --help.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, stdout, _) = run_to_exit(&["--help"], tmp.path());

    // Then it exits 0 and stdout names every flag.
    assert_eq!(code, 0);
    for needle in ["-p PORT", "--port", "-d DIR", "--dir", "default: 8765"] {
        assert!(
            stdout.contains(needle),
            "help is missing {needle:?}:\n{stdout}"
        );
    }
}

/// A second loopback address, so a `--bind` test proves the server is on the address it was
/// given and not on the default: `127.0.0.2` is this machine, needs no interface, and is not
/// where a server without `--bind` listens.
const OTHER_LOOPBACK: &str = "127.0.0.2";

#[rstest::rstest]
fn bind_serves_on_the_address_it_names() {
    // Given an empty project and --bind on a second loopback address.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts with --bind.
    let running = launch_on(
        &["--bind", OTHER_LOOPBACK, "--port", &port.to_string()],
        &proj,
        OTHER_LOOPBACK,
        port,
    );

    // Then / answers on that address, and the same port on the default address does not.
    let response = reqwest::blocking::get(running.url("/")).expect("GET / on the bind address");
    assert_eq!(response.status(), StatusCode::OK);
    let elsewhere = reqwest::blocking::get(format!("http://127.0.0.1:{port}/"));
    assert!(
        elsewhere.is_err(),
        "the server answered on 127.0.0.1, so --bind did not move it"
    );
}

#[rstest::rstest]
fn a_port_on_the_bind_sets_both() {
    // Given an empty project and --bind carrying its own port.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts with it.
    let running = launch_on(
        &["--bind", &format!("{OTHER_LOOPBACK}:{port}")],
        &proj,
        OTHER_LOOPBACK,
        port,
    );

    // Then / answers on that address and that port.
    let response = reqwest::blocking::get(running.url("/")).expect("GET /");
    assert_eq!(response.status(), StatusCode::OK);
}

#[rstest::rstest]
fn a_bind_with_a_port_beside_another_port_exits_2() {
    // Given a port on --bind and --port as well.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, stdout, stderr) = run_to_exit(
        &[
            "--bind",
            &format!("{OTHER_LOOPBACK}:8935"),
            "--port",
            "8936",
        ],
        tmp.path(),
    );

    // Then it exits 2 before binding anything, saying the port was given twice.
    assert_eq!(code, 2);
    assert!(stderr.contains("give the port once"), "stderr: {stderr}");
    assert!(
        !stdout.contains("serving"),
        "a refused command line printed a banner: {stdout}"
    );
}

#[rstest::rstest]
fn a_bind_on_a_port_beside_a_bare_port_exits_2() {
    // Given a port on --bind and a bare port as well.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, _, stderr) = run_to_exit(
        &["--bind", &format!("{OTHER_LOOPBACK}:8935"), "8936"],
        tmp.path(),
    );

    // Then it exits 2, with the same sentence.
    assert_eq!(code, 2);
    assert!(stderr.contains("give the port once"), "stderr: {stderr}");
}

#[rstest::rstest]
fn a_hostname_is_refused() {
    // Given --bind with a name rather than an address.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, stdout, stderr) = run_to_exit(&["--bind", "localhost"], tmp.path());

    // Then it exits 2 without binding, and the refusal names the value it was given.
    assert_eq!(code, 2);
    assert!(stderr.contains("--bind localhost"), "stderr: {stderr}");
    assert!(
        !stdout.contains("serving"),
        "a refused command line printed a banner: {stdout}"
    );
}

#[rstest::rstest]
fn an_address_this_machine_does_not_have_exits_1() {
    // Given --bind on an address no interface owns. 192.0.2.0/24 is assigned to nobody, by
    // the standard, so it is not this machine's on any network.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);

    // When the binary is run.
    let (code, stdout, stderr) = run_to_exit(&["--bind", "192.0.2.1"], &proj);

    // Then it exits 1, naming the address and port, and prints no banner.
    assert_eq!(code, 1);
    assert!(stderr.contains("192.0.2.1"), "stderr: {stderr}");
    assert!(
        !stdout.contains("serving"),
        "a failed bind printed a banner: {stdout}"
    );
}

#[rstest::rstest]
fn the_banner_names_the_address_that_was_bound() {
    // Given --bind on a second loopback address.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts.
    let running = launch_on(
        &["--bind", OTHER_LOOPBACK, "--port", &port.to_string()],
        &proj,
        OTHER_LOOPBACK,
        port,
    );

    // Then the banner's URL is that address and port, and never localhost.
    let banner = running
        .line_starting("pinboard: serving ")
        .expect("a banner");
    assert!(
        banner.ends_with(&format!("at http://{OTHER_LOOPBACK}:{port}/")),
        "banner: {banner}"
    );
    assert!(!banner.contains("localhost"), "banner: {banner}");
}

#[rstest::rstest]
fn the_default_banner_is_unchanged() {
    // Given no --bind.
    let tmp = tempfile::tempdir().expect("tempdir");
    let proj = empty_project(&tmp);
    let port = free_port();

    // When the binary starts.
    let running = launch(&["--port", &port.to_string()], &proj, port);

    // Then the banner says localhost, as it always has, and the server answers there.
    let banner = running
        .line_starting("pinboard: serving ")
        .expect("a banner");
    assert!(
        banner.ends_with(&format!("at http://localhost:{port}/")),
        "banner: {banner}"
    );
    let response = reqwest::blocking::get(format!("http://localhost:{port}/")).expect("GET /");
    assert_eq!(response.status(), StatusCode::OK);
}

#[rstest::rstest]
fn the_help_names_the_bind_flag() {
    // Given --help.
    let tmp = tempfile::tempdir().expect("tempdir");

    // When the binary is run.
    let (code, stdout, _) = run_to_exit(&["--help"], tmp.path());

    // Then it exits 0 and names the flag, what it takes, and the default address.
    assert_eq!(code, 0);
    for needle in ["--bind ADDR", "192.168.1.5", "default: 127.0.0.1"] {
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
