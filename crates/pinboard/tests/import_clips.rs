//! The `import-clips` command, driven through the real binary over a fixture pool. It lives
//! in this crate because `CARGO_BIN_EXE_pinboard` is only set beside the binary.
//!
//! Every test arranges its own pool under a scratch root — a fake video, its transcript,
//! and a fake `ffprobe` first on `PATH` — writes its own clip list, runs the binary, and
//! asserts on the report, the exit code and what is (or is not) on disk. Nothing is shared
//! and nothing is ordered. The pool's names carry a bracketed id because the real pool's
//! do, and the clip list resolves against the working directory, so each test's `cwd` is
//! its own scratch root.

#![forbid(unsafe_code)]
#![allow(
    clippy::expect_used,
    reason = "arranging a test fixture is the test's own claim"
)]

use std::path::PathBuf;
use std::process::Command;

/// The transcript beside the fixture video: three cues, one per clip a good list names.
const SRT: &str = "1\n00:00:01,000 --> 00:00:04,000\nWe think it's unacceptable to take a ten percent chance.\n\n2\n00:00:05,000 --> 00:00:08,000\nThe tools to keep it controlled are not there yet.\n\n3\n00:00:09,000 --> 00:00:12,000\nI said one percent in September.\n\n4\n00:00:13,000 --> 00:00:16,000\nThis cue is past the end of the file.\n";

/// A fake video file: bytes that are not a real video, since the fake ffprobe answers for it.
const VIDEO: &[u8] = b"\x1a\x45\xdf\xa3 fake matroska, labelled";

/// A scratch root with the pool in it and a fake `ffprobe` first on `PATH`.
struct Pool {
    root: tempfile::TempDir,
    tools: tempfile::TempDir,
}

impl Pool {
    /// A pool with one video, `pool/Talk [id].mkv`, its `.srt`, and a fake ffprobe that
    /// reports a 12 s 1920x1080 file.
    fn new() -> Self {
        let root = tempfile::tempdir().expect("root");
        let tools = tempfile::tempdir().expect("tools");
        std::fs::create_dir_all(root.path().join("pool")).expect("mkdir");
        std::fs::write(root.path().join("pool/Talk [id].mkv"), VIDEO).expect("video");
        std::fs::write(root.path().join("pool/Talk [id].srt"), SRT).expect("srt");
        let script = tools.path().join("ffprobe");
        std::fs::write(
            &script,
            "#!/bin/sh\nprintf '%s' '{\"streams\":[{\"avg_frame_rate\":\"30000/1001\",\"r_frame_rate\":\"600/1\",\"width\":\"1920\",\"height\":\"1080\"}],\"format\":{\"duration\":\"12.000000\"}}'\n",
        )
        .expect("ffprobe");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod");
        }
        Self { root, tools }
    }

    /// Run `import-clips` over `list`, in the scratch root, with the fake tools first on
    /// `PATH`. Returns (code, stdout, stderr).
    fn run(&self, list: &str, out: &str, extra: &[&str]) -> (i32, String, String) {
        std::fs::write(self.root.path().join("clips.json"), list).expect("list");
        self.run_written(out, extra)
    }

    /// As [`run`], for a list already on disk (or deliberately not).
    fn run_written(&self, out: &str, extra: &[&str]) -> (i32, String, String) {
        let mut args = vec!["import-clips", "clips.json", "--dir", out];
        args.extend(extra.iter().copied());
        let out = Command::new(env!("CARGO_BIN_EXE_pinboard"))
            .args(&args)
            .current_dir(self.root.path())
            .env(
                "PATH",
                format!(
                    "{}:{}",
                    self.tools.path().display(),
                    std::env::var("PATH").unwrap_or_default()
                ),
            )
            .env("PINBOARD_NO_TRACING", "1")
            .output()
            .expect("run pinboard");
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        )
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.path().join(rel)
    }
}

/// A clip list with one tab and the clips given, each a JSON object literal.
fn list(clips: &[&str]) -> String {
    format!(
        r#"{{"episode":"ep","tabs":[{{"name":"Beat","clips":[{}]}}]}}"#,
        clips.join(",")
    )
}

/// One clip: `Talk [id].mkv` from `start` to `end`, quoting `quote`.
fn clip(start: &str, end: &str, quote: &str) -> String {
    format!(
        r#"{{"source":"pool/Talk [id].mkv","start":"{start}","end":"{end}","quote":"{quote}","note":"n","speaker":"s"}}"#
    )
}

/// The first cue's words, a quote that verifies.
const Q1: &str = "unacceptable to take a ten percent chance";

#[rstest::rstest]
fn a_good_list_builds_a_board_and_links_the_pool() {
    // Given a pool and a list whose every clip verifies.
    let pool = Pool::new();
    let (a, b) = (
        clip("00:00:01,000", "00:00:04,000", Q1),
        clip(
            "00:00:05,000",
            "00:00:08,000",
            "tools to keep it controlled",
        ),
    );
    let list = list(&[&a, &b]);

    // When the command runs.
    let (code, stdout, stderr) = pool.run(&list, "board", &[]);

    // Then it exits 0, reports every clip placed, and wrote the board.
    assert_eq!(code, 0, "stdout:\n{stdout}\nstderr:\n{stderr}");
    assert!(
        stdout.contains("ep: 2 clips placed, 0 rejected, 1 tabs,"),
        "{stdout}"
    );
    assert!(stderr.contains("wrote "), "{stderr}");
    let board = std::fs::read_to_string(pool.path("board/board.json")).expect("board.json");
    // And the header is pinboard's own defaults, with no rail width since the front end
    // owns that default.
    assert!(
        board.starts_with(concat!(
            "{\n",
            "  \"version\": 3,\n",
            "  \"railSide\": \"right\",\n",
            "  \"theme\": \"sonokai\",\n",
            "  \"mode\": \"system\",\n",
            "  \"currentTab\": 0,\n"
        )),
        "{board}"
    );
    assert!(board.contains(r#""src": "pins/Talk [id].mkv""#), "{board}");
    assert!(board.contains(r#""subs": true"#), "{board}");
    assert!(board.contains(r#""notes": true"#), "{board}");
    // And the pins are symlinks: the video to the pool file, the sidecar under pinboard's name.
    #[cfg(unix)]
    {
        let v = pool.path("board/pins/Talk [id].mkv");
        let s = pool.path("board/pins/Talk [id].mkv.srt");
        assert!(v.is_symlink() && s.is_symlink(), "pins are not symlinks");
        assert_eq!(
            std::fs::read_link(&s)
                .expect("target")
                .file_name()
                .and_then(|n| n.to_str()),
            Some("Talk [id].srt")
        );
    }
}

const BAD_TIME: &str =
    r#"{"source":"pool/Talk [id].mkv","start":"00:00:01,000","end":"4","quote":"x"}"#;
const END_BEFORE_START: &str =
    r#"{"source":"pool/Talk [id].mkv","start":"00:00:04,000","end":"00:00:01,000","quote":"x"}"#;
const QUOTE_ELSEWHERE: &str = r#"{"source":"pool/Talk [id].mkv","start":"00:00:09,000","end":"00:00:12,000","quote":"unacceptable to take a ten percent chance"}"#;
const PAST_END: &str = r#"{"source":"pool/Talk [id].mkv","start":"00:00:10,000","end":"00:00:20,000","quote":"past the end of the file"}"#;

#[rstest::rstest]
#[case::no_source(
    r#"{"start":"00:00:01,000","end":"00:00:04,000","quote":"x"}"#,
    "no source"
)]
#[case::missing_file(
    r#"{"source":"pool/Nope [id].mkv","start":"00:00:01,000","end":"00:00:04,000","quote":"x"}"#,
    "source not found: pool/Nope [id].mkv"
)]
#[case::not_a_video(
    r#"{"source":"pool/Talk [id].txt","start":"00:00:01,000","end":"00:00:04,000","quote":"x"}"#,
    "not a video: pool/Talk [id].txt"
)]
#[case::bad_time(
    BAD_TIME,
    "bad timestamp (want HH:MM:SS,mmm): start=00:00:01,000 end=4"
)]
#[case::end_before_start(
    END_BEFORE_START,
    "end is not after start: 00:00:04,000 -> 00:00:01,000"
)]
#[case::no_quote(
    r#"{"source":"pool/Talk [id].mkv","start":"00:00:01,000","end":"00:00:04,000"}"#,
    "no quote"
)]
#[case::quote_elsewhere(
    QUOTE_ELSEWHERE,
    "quote not found between 00:00:09,000 and 00:00:12,000: \"unacceptable to take a ten percent chance\""
)]
#[case::past_end(
    PAST_END,
    "end 00:00:20,000 is past the end of the file (00:00:12,000)"
)]
fn a_rejected_clip_writes_nothing_and_exits_1(#[case] bad: &str, #[case] reason: &str) {
    // Given a pool and a list with one good clip and one that fails a check.
    let pool = Pool::new();
    std::fs::write(pool.path("pool/Talk [id].txt"), "not a video").expect("txt");
    let good = clip("00:00:01,000", "00:00:04,000", Q1);
    let list = list(&[&good, bad]);

    // When the command runs.
    let (code, stdout, stderr) = pool.run(&list, "board", &[]);

    // Then it exits 1, names the reason at its 1-based place, and wrote nothing.
    assert_eq!(code, 1, "stdout:\n{stdout}\nstderr:\n{stderr}");
    assert!(
        stdout.contains(&format!("! Beat: clip 2: {reason}")),
        "{stdout}"
    );
    assert!(!pool.path("board").exists(), "the board folder was written");
}

#[rstest::rstest]
fn no_transcript_beside_the_source_is_a_rejection() {
    // Given a pool whose transcript has been removed.
    let pool = Pool::new();
    std::fs::remove_file(pool.path("pool/Talk [id].srt")).expect("rm");
    let list = list(&[&clip("00:00:01,000", "00:00:04,000", "unacceptable")]);

    // When the command runs.
    let (code, stdout, _) = pool.run(&list, "board", &[]);

    // Then the clip is rejected naming the expected file.
    assert_eq!(code, 1);
    assert!(
        stdout.contains("! Beat: clip 1: no transcript beside source: Talk [id].srt"),
        "{stdout}"
    );
}

#[rstest::rstest]
fn a_transcript_with_no_timing_lines_rejects_its_clips() {
    // Given a transcript that is not one.
    let pool = Pool::new();
    std::fs::write(pool.path("pool/Talk [id].srt"), "just some words").expect("srt");
    let list = list(&[&clip("00:00:01,000", "00:00:04,000", "some words")]);

    // When the command runs.
    let (code, stdout, _) = pool.run(&list, "board", &[]);

    // Then every clip of that source is rejected with the same reason.
    assert_eq!(code, 1);
    assert!(
        stdout.contains("! Beat: clip 1: not a transcript: Talk [id].srt"),
        "{stdout}"
    );
}

#[rstest::rstest]
fn two_sources_with_one_file_name_are_refused() {
    // Given two different files with the same name in two folders.
    let pool = Pool::new();
    std::fs::create_dir_all(pool.path("pool2")).expect("mkdir");
    std::fs::write(pool.path("pool2/Talk [id].mkv"), VIDEO).expect("video");
    std::fs::write(pool.path("pool2/Talk [id].srt"), SRT).expect("srt");
    let c1 = clip("00:00:01,000", "00:00:04,000", Q1);
    let c2 = c1.replace("pool/", "pool2/");
    let list = list(&[&c1, &c2]);

    // When the command runs.
    let (code, stdout, _) = pool.run(&list, "board", &[]);

    // Then the second is refused under the pin-name rule and nothing is written.
    assert_eq!(code, 1);
    assert!(
        stdout.contains("clip 2: another source is already pinned under this name: Talk [id].mkv"),
        "{stdout}"
    );
    assert!(!pool.path("board").exists());
}

#[rstest::rstest]
fn check_writes_nothing_on_a_clean_list() {
    // Given a clean list.
    let pool = Pool::new();
    let c = clip("00:00:01,000", "00:00:04,000", Q1);
    let list = list(&[&c]);

    // When `--check` runs over it.
    let (code, stdout, stderr) = pool.run(&list, "board", &["--check"]);

    // Then it exits 0, reports, and the folder was never created.
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("1 clips placed, 0 rejected"), "{stdout}");
    assert!(!pool.path("board").exists());
}

#[rstest::rstest]
fn a_rebuild_is_byte_identical() {
    // Given a board built once.
    let pool = Pool::new();
    let (a, b) = (
        clip("00:00:01,000", "00:00:04,000", Q1),
        clip(
            "00:00:05,000",
            "00:00:08,000",
            "tools to keep it controlled",
        ),
    );
    let list = list(&[&a, &b]);
    let (code, _, stderr) = pool.run(&list, "board", &[]);
    assert_eq!(code, 0, "{stderr}");
    let first = std::fs::read_to_string(pool.path("board/board.json")).expect("board");

    // When the same list is built again into the same folder.
    let (code, _, stderr) = pool.run(&list, "board", &[]);
    assert_eq!(code, 0, "{stderr}");

    // Then the board is byte for byte the same.
    assert_eq!(
        std::fs::read_to_string(pool.path("board/board.json")).expect("board"),
        first
    );
}

#[rstest::rstest]
fn a_regular_file_where_a_pin_goes_is_a_hard_error() {
    // Given a folder that already holds a real file under the video's pin name.
    let pool = Pool::new();
    std::fs::create_dir_all(pool.path("board/pins")).expect("mkdir");
    std::fs::write(pool.path("board/pins/Talk [id].mkv"), b"the only copy").expect("file");
    let c = clip("00:00:01,000", "00:00:04,000", Q1);
    let list = list(&[&c]);

    // When the command runs.
    let (code, _, stderr) = pool.run(&list, "board", &[]);

    // Then it exits 2, names the path, and touched nothing.
    assert_eq!(code, 2);
    assert!(
        stderr.contains("already exists and is not a symlink"),
        "{stderr}"
    );
    assert_eq!(
        std::fs::read(pool.path("board/pins/Talk [id].mkv")).expect("file"),
        b"the only copy"
    );
    assert!(!pool.path("board/board.json").exists());
}

#[rstest::rstest]
fn a_stale_symlink_is_replaced_and_a_correct_one_is_left_alone() {
    // Given a pins/ with a stale link for the video and a correct one for the sidecar.
    let pool = Pool::new();
    std::fs::create_dir_all(pool.path("board/pins")).expect("mkdir");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            "/nonexistent/old.mkv",
            pool.path("board/pins/Talk [id].mkv"),
        )
        .expect("symlink");
        std::os::unix::fs::symlink(
            pool.path("pool/Talk [id].srt"),
            pool.path("board/pins/Talk [id].mkv.srt"),
        )
        .expect("symlink");
    }
    let c = clip("00:00:01,000", "00:00:04,000", Q1);
    let list = list(&[&c]);

    // When the command runs.
    let (code, _, stderr) = pool.run(&list, "board", &[]);
    assert_eq!(code, 0, "{stderr}");

    // Then the stale link now points at the pool and the correct one was left as it was.
    #[cfg(unix)]
    {
        assert!(
            std::fs::read_link(pool.path("board/pins/Talk [id].mkv"))
                .expect("target")
                .ends_with("Talk [id].mkv")
        );
        assert!(
            std::fs::read_link(pool.path("board/pins/Talk [id].mkv.srt"))
                .expect("target")
                .ends_with("Talk [id].srt")
        );
    }
}

#[rstest::rstest]
fn a_list_that_is_not_json_exits_1_and_writes_nothing() {
    // Given a list that is not JSON.
    let pool = Pool::new();

    // When the command runs.
    let (code, _, stderr) = pool.run("{not json", "board", &[]);

    // Then it exits 1 naming the fault, and wrote nothing.
    assert_eq!(code, 1);
    assert!(stderr.contains("the clip list is not JSON"), "{stderr}");
    assert!(!pool.path("board").exists());
}

#[rstest::rstest]
fn a_list_with_no_clips_exits_1_and_writes_nothing() {
    // Given a list with a tab and no clips.
    let pool = Pool::new();

    // When the command runs.
    let (code, stdout, _) = pool.run(
        r#"{"episode":"ep","tabs":[{"name":"Beat","clips":[]}]}"#,
        "board",
        &[],
    );

    // Then it exits 1 since nothing was placed, and wrote nothing.
    assert_eq!(code, 1);
    assert!(stdout.contains("0 clips placed, 0 rejected"), "{stdout}");
    assert!(!pool.path("board").exists());
}

#[rstest::rstest]
fn the_report_matches_its_format() {
    // Given a clean list of two clips.
    let pool = Pool::new();
    let (a, b) = (
        clip("00:00:01,000", "00:00:04,000", Q1),
        clip(
            "00:00:05,000",
            "00:00:08,000",
            "tools to keep it controlled",
        ),
    );
    let list = list(&[&a, &b]);

    // When `--check` runs.
    let (code, stdout, _) = pool.run(&list, "board", &["--check"]);

    // Then the report is exactly the fixed form.
    assert_eq!(code, 0);
    let want = concat!(
        "ep: 2 clips placed, 0 rejected, 1 tabs, 00:00:06,000 of clip\n",
        "  Beat\n",
        "    00:00:01,000 \u{2013} 00:00:04,000     3.0s  quote at 00:00:01,000 \u{2013} 00:00:04,000  Talk [id].mkv\n",
        "    00:00:05,000 \u{2013} 00:00:08,000     3.0s  quote at 00:00:05,000 \u{2013} 00:00:08,000  Talk [id].mkv\n",
    );
    assert_eq!(stdout, want);
}

#[rstest::rstest]
fn an_unreadable_clip_list_exits_2() {
    // Given a pool with no clip list written.
    let pool = Pool::new();

    // When the command runs.
    let (code, _, stderr) = pool.run_written("board", &[]);

    // Then it exits 2 naming the path.
    assert_eq!(code, 2);
    assert!(stderr.contains("could not read the clip list"), "{stderr}");
}

#[rstest::rstest]
fn the_flat_surface_is_unchanged() {
    // Given the binary run with a bare port and no subcommand.
    let pool = Pool::new();

    // When `--help` is asked for.
    let out = Command::new(env!("CARGO_BIN_EXE_pinboard"))
        .args(["--help"])
        .current_dir(pool.root.path())
        .output()
        .expect("run pinboard");

    // Then the help is the flat one, naming the port, the folder and the subcommand.
    let help = String::from_utf8_lossy(&out.stdout).into_owned();
    assert!(
        help.contains("-p PORT") && help.contains("-d DIR"),
        "{help}"
    );
    assert!(help.contains("import-clips"), "{help}");
}
