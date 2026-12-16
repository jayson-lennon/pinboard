//! `POST /import?name=` and `GET /import?hash=`, ported test for test from
//! `test/test_server.py`'s `ImportTest`.

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt as _;
use std::{ffi::OsStr, sync::Arc};

use super::common::{Serve, encode, error_of, json_of, path_of, sha};
use axum::http::StatusCode;

#[rstest::rstest]
#[tokio::test]
async fn import_writes_under_pins() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When uploading "two words.png".
    let (status, body) = serve
        .post("/import?name=two%20words.png", b"\x89PNG fake")
        .await;

    // Then it lands under pins/ with that name and those bytes.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/two words.png");
    assert_eq!(serve.read("pins/two words.png"), b"\x89PNG fake");
}

#[rstest::rstest]
#[tokio::test]
async fn import_accepts_a_body_over_the_axum_default_limit() {
    // Given a scratch project and a body over axum's 2 MB default limit.
    let (serve, _handles) = Serve::fake();
    let big = vec![0u8; 3 * 1024 * 1024];

    // When uploading it as big.bin.
    let (status, body) = serve.post("/import?name=big.bin", &big).await;

    // Then it is 200, lands under pins/, and the whole body is on disk.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/big.bin");
    assert_eq!(serve.read("pins/big.bin").len(), big.len());
}

#[rstest::rstest]
#[tokio::test]
async fn import_collision_gets_suffix() {
    // Given pins/dup.txt already uploaded.
    let (serve, _handles) = Serve::fake();
    serve.post("/import?name=dup.txt", b"one").await;

    // When uploading another dup.txt.
    let (status, body) = serve.post("/import?name=dup.txt", b"two").await;

    // Then the second is "dup (1).txt" and the first is untouched.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/dup (1).txt");
    assert_eq!(serve.read("pins/dup.txt"), b"one");
    assert_eq!(serve.read("pins/dup (1).txt"), b"two");
}

#[rstest::rstest]
#[case::dotdot("../evil.txt")]
#[case::encoded("..%2Fevil.txt")]
#[case::deep("pins/../../evil.txt")]
#[case::absolute("/etc/evil.txt")]
#[case::doubled("....//....//evil.txt")]
#[tokio::test]
async fn import_rejects_traversal(#[case] bad: &str) {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When uploading under a traversing name.
    let (status, body) = serve
        .post(&format!("/import?name={}", encode(bad)), b"x")
        .await;

    // Then the file lands under pins/ and nothing is written outside the project.
    assert_eq!(status, StatusCode::OK);
    let path = path_of(&body);
    assert!(path.starts_with("pins/"), "{bad} -> {path}");
    assert!(!serve.path("evil.txt").exists(), "{bad}");
    assert!(!serve.path("../evil.txt").exists(), "{bad}");
    assert!(!std::path::Path::new("/etc/evil.txt").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn import_missing_name_is_400() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When uploading with no name.
    let (status, body) = serve.post("/import", b"x").await;

    // Then it is 400 "missing filename".
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&body), "missing filename");
}

#[rstest::rstest]
#[tokio::test]
async fn import_never_writes_outside_pins() {
    // Given a saved board.json.
    let (serve, _handles) = Serve::fake();
    serve.seed_board(br#"{"sentinel": true}"#);

    // When uploading under the name "../board.json".
    serve.post("/import?name=../board.json", b"pwn").await;

    // Then board.json is untouched: the name sanitised to a file under pins/.
    assert_ne!(serve.read("board.json"), b"pwn");
}

#[rstest::rstest]
#[tokio::test]
async fn import_same_name_different_bytes_still_suffixes() {
    // Given pins/collide.bin uploaded twice with different bytes.
    let (serve, _handles) = Serve::fake();
    serve.post("/import?name=collide.bin", b"AAA").await;

    // When uploading collide.bin again.
    let (status, body) = serve.post("/import?name=collide.bin", b"BBB").await;

    // Then it is "collide (1).bin", and the lookup finds the first for AAA and nothing for CCC.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/collide (1).bin");
    let (_, hit) = serve.get(&format!("/import?hash={}", sha(b"AAA"))).await;
    assert_eq!(path_of(&hit), "pins/collide.bin");
    let (_, miss) = serve.get(&format!("/import?hash={}", sha(b"CCC"))).await;
    let path: Option<String> = json_of(&miss)
        .get("path")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    assert_eq!(path, None);
}

#[rstest::rstest]
#[tokio::test]
async fn hash_lookup_hit() {
    // Given nothing imported yet.
    let (serve, _handles) = Serve::fake();

    // When looking up a digest before and after importing its bytes.
    let (status, body) = serve
        .get(&format!("/import?hash={}", sha(b"unique-dedupe-bytes")))
        .await;

    // Then the first is 200 with a null path — a miss is never a 404.
    assert_eq!(status, StatusCode::OK);
    assert!(
        json_of(&body)
            .get("path")
            .is_some_and(serde_json::Value::is_null)
    );
    let (_, uploaded) = serve
        .post("/import?name=dedupe-hit.txt", b"unique-dedupe-bytes")
        .await;
    assert_eq!(path_of(&uploaded), "pins/dedupe-hit.txt");
    let (status, body) = serve
        .get(&format!("/import?hash={}", sha(b"unique-dedupe-bytes")))
        .await;

    // And the second is 200 with the path.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/dedupe-hit.txt");
}

#[rstest::rstest]
#[tokio::test]
async fn hash_lookup_miss_is_200_null() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When looking up a digest nothing has.
    let (status, body) = serve
        .get(&format!(
            "/import?hash={}",
            sha(b"never-importednever-importednever-importednever-importednever-imported")
        ))
        .await;

    // Then it is 200 with a null path: a first-time import is always a miss, and a 404
    // would make Chromium log every import as a console error.
    assert_eq!(status, StatusCode::OK);
    assert!(
        json_of(&body)
            .get("path")
            .is_some_and(serde_json::Value::is_null)
    );
}

#[rstest::rstest]
#[case::short("zz")]
#[case::long(
    "abcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabcabc"
)]
#[case::quote("'; drop table")]
#[tokio::test]
async fn hash_lookup_rejects_bad_hash(#[case] bad: &str) {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When looking up a malformed digest.
    let (status, body) = serve.get(&format!("/import?hash={}", encode(bad))).await;

    // Then it is 400 "bad hash" — a malformed digest is never a scan.
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    assert!(String::from_utf8_lossy(&body).contains("bad hash"));
}

#[rstest::rstest]
#[tokio::test]
async fn hash_lookup_accepts_uppercase_hex() {
    // Given pins/upper.txt.
    let (serve, _handles) = Serve::fake();
    serve
        .post("/import?name=upper.txt", b"upper-case-digest")
        .await;

    // When looking up its digest in upper case.
    let (status, body) = serve
        .get(&format!(
            "/import?hash={}",
            sha(b"upper-case-digest").to_uppercase()
        ))
        .await;

    // Then it is found: the digest is normalised first.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/upper.txt");
}

#[rstest::rstest]
#[tokio::test]
async fn hash_lookup_post_with_body_is_upload() {
    // Given a scratch project.
    let (serve, _handles) = Serve::fake();

    // When POSTing with a hash on the query and a name.
    let (status, body) = serve
        .post(
            &format!("/import?hash={}&name=with-body.txt", "0".repeat(64)),
            b"payload",
        )
        .await;

    // Then it is an upload; the hash is ignored.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/with-body.txt");
    assert_eq!(serve.read("pins/with-body.txt"), b"payload");
}

#[rstest::rstest]
#[tokio::test]
async fn hash_lookup_ignores_symlink_outside_pins() {
    // Given board.json and a symlink in pins/ pointing at it.
    let (serve, _handles) = Serve::fake();
    let sentinel = br#"{"sentinel": "hash-symlink"}"#;
    serve.seed_board(sentinel);
    std::fs::create_dir_all(serve.path("pins")).expect("mkdir pins");
    std::os::unix::fs::symlink(serve.path("board.json"), serve.path("pins/sneaky.txt"))
        .expect("symlink");

    // When looking up the board's hash.
    let (status, body) = serve.get(&format!("/import?hash={}", sha(sentinel))).await;

    // Then it is a miss: a path outside pins/ is never handed back.
    assert_eq!(status, StatusCode::OK);
    assert!(
        json_of(&body)
            .get("path")
            .is_some_and(serde_json::Value::is_null)
    );
}

// ---------- the frame-rate probe ----------

/// A directory holding a fake `ffprobe`: a shell script that records it ran (a sentinel
/// beside itself) and answers with the JSON the real tool would for a 29.97 fps file.
fn fake_ffprobe() -> (tempfile::TempDir, Arc<OsStr>) {
    fake_tools(false)
}

/// A directory holding a fake `ffprobe` and, with `with_ffmpeg`, a fake `ffmpeg` beside it.
///
/// The probe answers with the JSON the real tool would for a 29.97 fps, 1920×1080, six-second
/// file, and records each run as a line in a `ran` sentinel. The fake `ffmpeg` records its
/// runs the same way and writes a stand-in sheet to its last argument, so a render ends with
/// a file on disk exactly as a real one would.
fn fake_tools(with_ffmpeg: bool) -> (tempfile::TempDir, Arc<OsStr>) {
    let dir = tempfile::tempdir().expect("tempdir");
    let script = dir.path().join("ffprobe");
    std::fs::write(
        &script,
        "#!/bin/sh\necho run >> \"$(dirname \"$0\")/probe-ran\"\nprintf '%s' '{\"streams\":[{\"avg_frame_rate\":\"30000/1001\",\"r_frame_rate\":\"600/1\",\"width\":\"1920\",\"height\":\"1080\"}],\"format\":{\"duration\":\"6.000000\"}}'\n",
    )
    .expect("write fake");
    let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
    mode.set_mode(0o755);
    std::fs::set_permissions(&script, mode).expect("chmod");
    if with_ffmpeg {
        let script = dir.path().join("ffmpeg");
        // The fake writes a REAL sheet — the 10×2 fixture of 160×90 cells, the geometry a
        // six-second 1920×1080 file renders — because the render reads the cell height from
        // the sheet it produced, and refuses one it cannot read.
        let sheet = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../test/fixtures/sheet-10x2.jpg"
        );
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\necho run >> \"$(dirname \"$0\")/ffmpeg-ran\"\nfor last; do :; done\ncp \"{sheet}\" \"$last\"\n"
            ),
        )
        .expect("write fake ffmpeg");
        let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
        mode.set_mode(0o755);
        std::fs::set_permissions(&script, mode).expect("chmod");
    }
    let path: Arc<OsStr> = Arc::from(dir.path().as_os_str());
    (dir, path)
}

/// Like [`fake_tools`], but the fake `ffprobe` answers a stream with no duration and no rate:
/// what the real tool says about a file it cannot read a length from. The server must still
/// answer for it — `none`, never nothing.
fn fake_tools_no_duration(with_ffmpeg: bool) -> (tempfile::TempDir, Arc<OsStr>) {
    let dir = tempfile::tempdir().expect("tempdir");
    let script = dir.path().join("ffprobe");
    std::fs::write(
        &script,
        "#!/bin/sh\necho run >> \"$(dirname \"$0\")/probe-ran\"\nprintf '%s' '{\"streams\":[{\"width\":\"640\",\"height\":\"360\"}],\"format\":{}}'\n",
    )
    .expect("write fake");
    let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
    mode.set_mode(0o755);
    std::fs::set_permissions(&script, mode).expect("chmod");
    if with_ffmpeg {
        let script = dir.path().join("ffmpeg");
        std::fs::write(
            &script,
            "#!/bin/sh\necho run >> \"$(dirname \"$0\")/ffmpeg-ran\"\nexit 1\n",
        )
        .expect("write fake ffmpeg");
        let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
        mode.set_mode(0o755);
        std::fs::set_permissions(&script, mode).expect("chmod");
    }
    let path: Arc<OsStr> = Arc::from(dir.path().as_os_str());
    (dir, path)
}

/// The `strip` object of an import reply.
fn strip_of(body: &[u8]) -> serde_json::Value {
    json_of(body)
        .get("strip")
        .cloned()
        .expect("strip on the reply")
}

/// Poll `GET /import?strip=<path>` until the sheet is done, and return its status object.
async fn await_strip(serve: &Serve, path: &str) -> serde_json::Value {
    for _ in 0..100 {
        // The path is encoded as a real client encodes it: a collision-suffixed name has a space.
        let (status, body) = serve.get(&format!("/import?strip={}", encode(path))).await;
        assert_eq!(status, StatusCode::OK, "the strip lookup always answers");
        let strip = json_of(&body).get("strip").cloned().expect("strip");
        if strip.get("status").and_then(|s| s.as_str()) != Some("running") {
            return strip;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("the sheet never finished rendering");
}

#[rstest::rstest]
#[tokio::test]
async fn a_video_upload_carries_its_frame_rate() {
    // Given a scratch project whose probe finds a fake ffprobe answering 30000/1001.
    let (_tool_dir, probe_path) = fake_ffprobe();
    let (serve, _handles) = Serve::with_tool_path(Some(probe_path));

    // When uploading "clip.mp4".
    let (status, body) = serve
        .post("/import?name=clip.mp4", b"not really a video")
        .await;

    // Then the file is in pins/ as before, and the reply carries the rate.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/clip.mp4");
    let fps = json_of(&body)
        .get("fps")
        .and_then(serde_json::Value::as_f64)
        .expect("fps");
    assert!((fps - 29.97).abs() < 0.01);
}

#[rstest::rstest]
#[tokio::test]
async fn a_video_upload_without_ffprobe_still_succeeds() {
    // Given a scratch project whose probe searches an empty path: no ffprobe anywhere.
    let empty: Arc<OsStr> = Arc::from(std::ffi::OsString::new());
    let (serve, _handles) = Serve::with_tool_path(Some(empty));

    // When uploading "clip.webm".
    let (status, body) = serve
        .post("/import?name=clip.webm", b"not really a video")
        .await;

    // Then the import succeeded exactly as it would have, with no rate to carry.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/clip.webm");
    assert!(json_of(&body).get("fps").is_none());
    assert_eq!(serve.read("pins/clip.webm"), b"not really a video");
}

#[rstest::rstest]
#[tokio::test]
async fn a_hash_lookup_hit_carries_the_frame_rate() {
    // Given a scratch project whose probe finds a fake ffprobe, with a video already imported.
    let (_tool_dir, probe_path) = fake_ffprobe();
    let (serve, _handles) = Serve::with_tool_path(Some(probe_path));
    serve
        .post("/import?name=clip.mp4", b"same-video-bytes")
        .await;

    // When the client looks the same bytes up — the path a second drop of the file takes.
    let (status, body) = serve
        .get(&format!("/import?hash={}", sha(b"same-video-bytes")))
        .await;

    // Then the hit names the file and carries the rate, so a de-duplicated drop learns it.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/clip.mp4");
    let fps = json_of(&body)
        .get("fps")
        .and_then(serde_json::Value::as_f64)
        .expect("fps");
    assert!((fps - 29.97).abs() < 0.01);
}

#[rstest::rstest]
#[tokio::test]
async fn a_non_video_upload_never_runs_the_probe() {
    // Given a scratch project whose probe would find a fake ffprobe that leaves a sentinel.
    let (tool_dir, probe_path) = fake_ffprobe();
    let (serve, _handles) = Serve::with_tool_path(Some(probe_path));

    // When uploading "song.mp3".
    let (status, body) = serve
        .post("/import?name=song.mp3", b"not really audio")
        .await;

    // Then the import succeeded with no rate, and ffprobe was never run.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/song.mp3");
    assert!(json_of(&body).get("fps").is_none());
    assert!(!tool_dir.path().join("ran").exists());
}

// ---------- .mkv: a registered video on the server, exactly as .mp4 and .webm are ----------

#[rstest::rstest]
#[tokio::test]
async fn an_mkv_upload_runs_the_probe_and_carries_its_frame_rate() {
    // Given a scratch project whose probe finds a fake ffprobe answering 30000/1001.
    let (tool_dir, probe_path) = fake_ffprobe();
    let (serve, _handles) = Serve::with_tool_path(Some(probe_path));

    // When uploading "clip.mkv".
    let (status, body) = serve
        .post("/import?name=clip.mkv", b"not really a matroska")
        .await;

    // Then the file lands under pins/ as before, the reply carries the rate, and the probe ran.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/clip.mkv");
    let fps = json_of(&body)
        .get("fps")
        .and_then(serde_json::Value::as_f64)
        .expect("fps on an .mkv reply");
    assert!((fps - 29.97).abs() < 0.01);
    assert_eq!(
        std::fs::read_to_string(tool_dir.path().join("probe-ran"))
            .expect("sentinel")
            .lines()
            .count(),
        1
    );
}

#[rstest::rstest]
#[tokio::test]
async fn an_mkv_upload_starts_its_sheet_and_it_is_looked_up_done_by_pins_path() {
    // Given a scratch project whose tools are fakes, ffmpeg beside ffprobe.
    let (_tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When uploading "clip.mkv" and then asking for its sheet by pins path.
    let (status, body) = serve
        .post("/import?name=clip.mkv", b"not really a matroska")
        .await;
    assert_eq!(
        strip_of(&body)["status"],
        "running",
        "the sheet is where the test expects it"
    );
    let strip = await_strip(&serve, "pins/clip.mkv").await;

    // Then the reply said running at once, the lookup answers done with the sheet's geometry
    // under the .mkv's own name, and the sheet and its sidecar are on disk.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path_of(&body), "pins/clip.mkv");
    assert_eq!(
        strip["status"], "done",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip["path"], "pins/clip.mkv-strip.jpg",
        "the sheet is where the test expects it"
    );
    assert_eq!(strip["cols"], 10, "the sheet is where the test expects it");
    assert_eq!(strip["rows"], 2, "the sheet is where the test expects it");
    assert_eq!(strip["count"], 12, "the sheet is where the test expects it");
    assert_eq!(strip["w"], 160, "the sheet is where the test expects it");
    assert_eq!(strip["h"], 90, "the sheet is where the test expects it");
    assert!(
        serve.path("pins/clip.mkv-strip.jpg").is_file(),
        "the sheet is on disk"
    );
    assert!(
        serve.path("pins/clip.mkv-strip.json").is_file(),
        "the sidecar is on disk"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_hash_lookup_hit_for_an_mkv_carries_the_frame_rate_and_the_sheet_done() {
    // Given an .mkv uploaded and its sheet rendered.
    let (tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    serve
        .post("/import?name=clip.mkv", b"same-matroska-bytes")
        .await;
    await_strip(&serve, "pins/clip.mkv").await;
    let digest = sha(b"same-matroska-bytes");

    // When the same bytes are dropped again and the client asks the de-dupe lookup, which
    // builds its own reply rather than going through the upload's.
    let (status, body) = serve.get(&format!("/import?hash={digest}")).await;

    // Then the hit names the file, carries the rate, and carries the sheet done — with no
    // second render.
    assert_eq!(
        status,
        StatusCode::OK,
        "the sheet is where the test expects it"
    );
    assert_eq!(
        path_of(&body),
        "pins/clip.mkv",
        "the sheet is where the test expects it"
    );
    let fps = json_of(&body)
        .get("fps")
        .and_then(serde_json::Value::as_f64)
        .expect("fps on a de-dupe hit");
    assert!((fps - 29.97).abs() < 0.01);
    assert_eq!(
        strip_of(&body)["status"],
        "done",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        std::fs::read_to_string(tool_dir.path().join("ffmpeg-ran"))
            .expect("sentinel")
            .lines()
            .count(),
        1
    );
}

#[rstest::rstest]
#[case::upper("clip.MKV")]
#[case::mixed("clip.Mkv")]
#[tokio::test]
async fn an_mkv_in_any_letter_case_is_a_video_to_the_server(#[case] name: &str) {
    // Given a scratch project whose tools are fakes.
    let (_tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When uploading under an upper- or mixed-case .mkv name, then asking for its sheet by
    // the exact path it landed at.
    let (status, body) = serve
        .post(&format!("/import?name={name}"), b"not really a matroska")
        .await;
    let path = path_of(&body);
    let strip = await_strip(&serve, &path).await;

    // Then the probe ran, the sheet was started and rendered — a video to the server, which
    // lower-cases before it asks the list — and the lookup answers done under that same name.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path, format!("pins/{name}"));
    assert_eq!(
        strip_of(&body)["status"],
        "running",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip["status"], "done",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip["path"],
        format!("{path}-strip.jpg"),
        "the sheet is where the test expects it"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_collision_suffixed_mkv_keeps_being_a_video() {
    // Given pins/clip.mkv already uploaded.
    let (_tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    serve.post("/import?name=clip.mkv", b"first clip").await;

    // When a second clip.mkv with different bytes is uploaded, which lands as "clip (1).mkv".
    let (status, body) = serve.post("/import?name=clip.mkv", b"second clip").await;
    let path = path_of(&body);
    let strip = await_strip(&serve, &path).await;

    // Then the suffixed file is still a video: its sheet started on upload and is found done
    // by its own path, because the gate splits on the last dot.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(path, "pins/clip (1).mkv");
    assert_eq!(
        strip_of(&body)["status"],
        "running",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip["status"], "done",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip["path"], "pins/clip (1).mkv-strip.jpg",
        "the sheet is where the test expects it"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn an_mkv_without_a_duration_answers_none_not_nothing() {
    // Given a fake ffprobe that answers no duration at all, beside a fake ffmpeg.
    let (_tool_dir, tool_path) = fake_tools_no_duration(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When uploading "clip.mkv" — a Matroska file ffprobe cannot read a duration from.
    let (status, body) = serve
        .post("/import?name=clip.mkv", b"not really a matroska")
        .await;

    // Then the reply carries a strip object that says none — the client stops asking, exactly
    // as an unreadable .mp4 does — rather than no strip object at all.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        strip_of(&body)["status"],
        "none",
        "the sheet is where the test expects it"
    );
}

// ---------- the thumbnail sheet ----------

#[rstest::rstest]
#[tokio::test]
async fn a_video_upload_starts_its_sheet_and_answers_running() {
    // Given a scratch project whose tools are fakes, ffmpeg beside ffprobe.
    let (_tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When uploading "clip.mp4".
    let (status, body) = serve
        .post("/import?name=clip.mp4", b"not really a video")
        .await;

    // Then the import replied at once, before any render, with the sheet running.
    assert_eq!(
        status,
        StatusCode::OK,
        "the sheet is where the test expects it"
    );
    assert_eq!(
        path_of(&body),
        "pins/clip.mp4",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip_of(&body)["status"],
        "running",
        "the sheet is where the test expects it"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_sheet_renders_in_the_background_and_is_looked_up_done_by_pins_path() {
    // Given a video uploaded, its sheet started.
    let (tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    serve
        .post("/import?name=clip.mp4", b"not really a video")
        .await;

    // When the render has had time to end and the sheet is asked for by pins path.
    let strip = await_strip(&serve, "pins/clip.mp4").await;

    // Then it is done with its geometry, the sheet and its sidecar are on disk, and ffmpeg
    // ran exactly once — the render is off the request's path, and the upload did not wait.
    assert_eq!(
        strip["status"], "done",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip["path"], "pins/clip.mp4-strip.jpg",
        "the sheet is where the test expects it"
    );
    assert_eq!(strip["cols"], 10, "the sheet is where the test expects it");
    assert_eq!(strip["rows"], 2, "the sheet is where the test expects it");
    assert_eq!(strip["count"], 12, "the sheet is where the test expects it");
    assert_eq!(strip["w"], 160, "the sheet is where the test expects it");
    assert_eq!(strip["h"], 90, "the sheet is where the test expects it");
    assert_eq!(
        strip["interval"], 500,
        "the sheet is where the test expects it"
    );
    assert!(
        serve.path("pins/clip.mp4-strip.jpg").is_file(),
        "the sheet is on disk"
    );
    assert!(
        serve.path("pins/clip.mp4-strip.json").is_file(),
        "the sidecar is on disk"
    );
    assert_eq!(
        std::fs::read_to_string(tool_dir.path().join("ffmpeg-ran"))
            .expect("sentinel")
            .lines()
            .count(),
        1
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_sheet_looked_up_twice_is_answered_done_both_times() {
    // Given a sheet already rendered for one video.
    let (_tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    serve
        .post("/import?name=clip.mp4", b"not really a video")
        .await;
    await_strip(&serve, "pins/clip.mp4").await;

    // When the sheet is asked for twice, as a reload and then a remount would.
    let first = await_strip(&serve, "pins/clip.mp4").await;
    let second = await_strip(&serve, "pins/clip.mp4").await;

    // Then both are done — the sheet is a fact about a file, never an event answered once.
    assert_eq!(
        first["status"], "done",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        second["status"], "done",
        "the sheet is where the test expects it"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_hash_lookup_hit_finds_the_sheet_done_without_a_second_render() {
    // Given a video uploaded and its sheet rendered.
    let (tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    serve
        .post("/import?name=clip.mp4", b"not really a video")
        .await;
    await_strip(&serve, "pins/clip.mp4").await;
    let digest = sha(b"not really a video");

    // When the same bytes are dropped again and the client asks the de-dupe lookup.
    let (status, body) = serve.get(&format!("/import?hash={digest}")).await;

    // Then the hit carries the sheet done at once, and ffmpeg ran once in all.
    assert_eq!(
        status,
        StatusCode::OK,
        "the sheet is where the test expects it"
    );
    assert_eq!(
        path_of(&body),
        "pins/clip.mp4",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip_of(&body)["status"],
        "done",
        "the sheet is where the test expects it"
    );
    assert_eq!(
        std::fs::read_to_string(tool_dir.path().join("ffmpeg-ran"))
            .expect("sentinel")
            .lines()
            .count(),
        1
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_video_without_ffmpeg_imports_with_no_sheet_and_no_job() {
    // Given a fake ffprobe but no ffmpeg anywhere on the search path.
    let (_tool_dir, tool_path) = fake_tools(false);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When uploading "clip.mp4".
    let (status, body) = serve
        .post("/import?name=clip.mp4", b"not really a video")
        .await;

    // Then the import succeeded with its frame rate, the reply promised a render it cannot
    // keep — running, from the table's point of view — and no sheet is ever written.
    assert_eq!(
        status,
        StatusCode::OK,
        "the sheet is where the test expects it"
    );
    assert_eq!(
        strip_of(&body)["status"],
        "running",
        "the sheet is where the test expects it"
    );
    let strip = await_strip(&serve, "pins/clip.mp4").await;
    assert_eq!(
        strip["status"], "none",
        "the sheet is where the test expects it"
    );
    assert!(
        !serve.path("pins/clip.mp4-strip.jpg").exists(),
        "no sheet was ever written"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn an_audio_upload_carries_no_sheet() {
    // Given a scratch project with both fakes on the search path.
    let (tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When uploading "song.mp3".
    let (status, body) = serve
        .post("/import?name=song.mp3", b"not really audio")
        .await;

    // Then the reply carries no strip, and ffmpeg never ran.
    assert_eq!(
        status,
        StatusCode::OK,
        "the sheet is where the test expects it"
    );
    assert!(
        json_of(&body).get("strip").is_none(),
        "no strip on the reply"
    );
    assert!(
        !tool_dir.path().join("ffmpeg-ran").exists(),
        "ffmpeg never ran"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_sheet_looked_up_for_a_path_outside_pins_is_none() {
    // Given a scratch project.
    let (_tool_dir, tool_path) = fake_tools(true);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When a sheet is asked for a path that is not a video in pins/.
    let (status, body) = serve.get("/import?strip=etc/passwd.mp4").await;

    // Then it is none, never an error: the client stops asking.
    assert_eq!(
        status,
        StatusCode::OK,
        "the sheet is where the test expects it"
    );
    assert_eq!(
        json_of(&body)["strip"]["status"],
        "none",
        "the sheet is where the test expects it"
    );
}

// ---------- subtitles ----------

/// A directory of fake tools for the subtitle path: an `ffprobe` that answers by which
/// streams it was asked for — the video shape for `v:0`, exactly as [`fake_tools`] does, and
/// `track`'s shape for `s:0` — and, with `ffmpeg_body`, an `ffmpeg` that runs it. Each
/// records its runs as a line in `probe-ran` / `ffmpeg-ran`. The subtitle probe asks a
/// different question than the import's own, so one canned answer cannot serve both.
fn subtitle_tools(track: &str, ffmpeg_body: Option<&str>) -> (tempfile::TempDir, Arc<OsStr>) {
    let dir = tempfile::tempdir().expect("tempdir");
    let script = dir.path().join("ffprobe");
    std::fs::write(
        &script,
        format!(
            "#!/bin/sh\necho run >> \"$(dirname \"$0\")/probe-ran\"\ncase \" $* \" in\n  *\" -select_streams s:0 \"*) printf '%s' '{{\"streams\":[{track}]}}' ;;\n  *) printf '%s' '{{\"streams\":[{{\"avg_frame_rate\":\"30000/1001\",\"r_frame_rate\":\"600/1\",\"width\":\"1920\",\"height\":\"1080\"}}],\"format\":{{\"duration\":\"6.000000\"}}}}' ;;\nesac\n"
        ),
    )
    .expect("write fake");
    let mut mode = std::fs::metadata(&script).expect("metadata").permissions();
    mode.set_mode(0o755);
    std::fs::set_permissions(&script, mode).expect("chmod");
    if let Some(body) = ffmpeg_body {
        std::fs::write(
            dir.path().join("ffmpeg"),
            format!(
                "#!/bin/sh\ncase \" $*\" in *\" -map 0:s:0 \"*) echo run >> \"$(dirname \"$0\")/subs-ran\" ;; esac\n{body}\n"
            ),
        )
        .expect("write fake ffmpeg");
        let mut mode = std::fs::metadata(dir.path().join("ffmpeg"))
            .expect("metadata")
            .permissions();
        mode.set_mode(0o755);
        std::fs::set_permissions(dir.path().join("ffmpeg"), mode).expect("chmod");
    }
    let path: Arc<OsStr> = Arc::from(dir.path().as_os_str());
    (dir, path)
}

/// The subtitle stream's codec the fake probe reports for a text track.
const TEXT_TRACK: &str = r#"{"codec_name":"subrip"}"#;

/// A fake `ffmpeg` body for the subtitle path that writes a one-cue sidecar to its last argument.
const WRITES_SUBS: &str =
    "for last; do :; done\nprintf '1\\n00:00:00,500 --> 00:00:02,000\\nHello.\\n' > \"$last\"";

/// The `subs` object of a `GET /import?subs=` reply.
fn subs_of(body: &[u8]) -> serde_json::Value {
    json_of(body)
        .get("subs")
        .cloned()
        .expect("subs on the reply")
}

/// Poll `GET /import?subs=<path>` until it stops answering `running`, and return its status object.
async fn await_subs(serve: &Serve, path: &str) -> serde_json::Value {
    for _ in 0..100 {
        let (status, body) = serve.get(&format!("/import?subs={}", encode(path))).await;
        assert_eq!(status, StatusCode::OK, "the subs lookup always answers");
        let subs = subs_of(&body);
        if subs.get("status").and_then(|s| s.as_str()) != Some("running") {
            return subs;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("the subtitles never settled");
}

#[rstest::rstest]
#[tokio::test]
async fn a_video_with_a_text_track_gets_its_subs_extracted_and_looked_up_done_by_pins_path() {
    // Given a scratch project whose tools are fakes answering a text subtitle track.
    let (tool_dir, tool_path) = subtitle_tools(TEXT_TRACK, Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When uploading "clip.mp4" — which runs the import's own probe — and then asking for the
    // video's subtitles by pins path, the way a mounting video item does.
    serve
        .post("/import?name=clip.mp4", b"not really a video")
        .await;
    let first = await_subs(&serve, "pins/clip.mp4").await;
    let again = await_subs(&serve, "pins/clip.mp4").await;

    // Then it is done under the .srt name, the sidecar is on disk with what the tool wrote,
    // a second ask is answered the same with no second extraction, and the file is still there.
    assert_eq!(first["status"], "done");
    assert_eq!(first["path"], "pins/clip.mp4.srt");
    assert_eq!(
        serve.read("pins/clip.mp4.srt"),
        b"1\n00:00:00,500 --> 00:00:02,000\nHello.\n"
    );
    assert_eq!(again["status"], "done");
    assert_eq!(
        std::fs::read_to_string(tool_dir.path().join("subs-ran"))
            .expect("sentinel")
            .lines()
            .count(),
        1
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_video_with_no_subtitle_stream_answers_none() {
    // Given a scratch project whose fake probe finds no subtitle stream at all.
    let (tool_dir, tool_path) = subtitle_tools("", Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When the video is asked about and the status settles.
    let subs = await_subs(&serve, "pins/clip.mp4").await;

    // Then it is none, the probe ran exactly once for the file, and ffmpeg never ran.
    assert_eq!(subs["status"], "none");
    assert_eq!(
        std::fs::read_to_string(tool_dir.path().join("probe-ran"))
            .expect("sentinel")
            .lines()
            .count(),
        1
    );
    assert!(!tool_dir.path().join("subs-ran").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn a_seeded_srt_sidecar_is_answered_done_with_no_probe() {
    // Given a `.srt` already beside the video in pins/ — one the user copied in by hand.
    let (tool_dir, tool_path) = subtitle_tools(TEXT_TRACK, Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    std::fs::create_dir_all(serve.path("pins")).expect("mkdir pins");
    std::fs::write(serve.path("pins/clip.mp4.srt"), b"hand written").expect("write");

    // When the video is asked about.
    let (status, body) = serve.get("/import?subs=pins/clip.mp4").await;
    let subs = subs_of(&body);

    // Then it is done under that name at once, no tool ran, and the file is untouched.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(subs["status"], "done");
    assert_eq!(subs["path"], "pins/clip.mp4.srt");
    assert!(!tool_dir.path().join("probe-ran").exists());
    assert_eq!(serve.read("pins/clip.mp4.srt"), b"hand written");
}

#[rstest::rstest]
#[tokio::test]
async fn a_seeded_vtt_sidecar_is_answered_done_under_the_vtt_name() {
    // Given a `.vtt` beside the video and no `.srt`.
    let (tool_dir, tool_path) = subtitle_tools(TEXT_TRACK, Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    std::fs::create_dir_all(serve.path("pins")).expect("mkdir pins");
    std::fs::write(serve.path("pins/clip.mp4.vtt"), b"WEBVTT\n").expect("write");

    // When the video is asked about.
    let (status, body) = serve.get("/import?subs=pins/clip.mp4").await;

    // Then it is 200, done under the .vtt's own name, and no tool ran.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(subs_of(&body)["status"], "done");
    assert_eq!(subs_of(&body)["path"], "pins/clip.mp4.vtt");
    assert!(!tool_dir.path().join("probe-ran").exists());
    assert!(!tool_dir.path().join("subs-ran").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn a_subs_lookup_for_a_path_outside_pins_is_none() {
    // Given a scratch project whose tools are fakes.
    let (_tool_dir, tool_path) = subtitle_tools(TEXT_TRACK, Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When subtitles are asked for a path that is not under pins/.
    let (status, body) = serve.get("/import?subs=etc/passwd.mp4").await;

    // Then it is 200 none, never an error: the client stops asking.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(subs_of(&body)["status"], "none");
}

#[rstest::rstest]
#[case::dotdot("pins/../board.json")]
#[case::no_extension("pins/clip")]
#[tokio::test]
async fn a_subs_lookup_for_a_traversing_or_non_video_path_is_none(#[case] path: &str) {
    // Given a scratch project whose tools are fakes.
    let (tool_dir, tool_path) = subtitle_tools(TEXT_TRACK, Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When subtitles are asked for a path that climbs out of pins/ or names no video.
    let (status, body) = serve.get(&format!("/import?subs={}", encode(path))).await;

    // Then it is 200 none, and no tool ran: the gate refuses before any probe.
    assert_eq!(status, StatusCode::OK, "{path}");
    assert_eq!(subs_of(&body)["status"], "none", "{path}");
    assert!(!tool_dir.path().join("probe-ran").exists(), "{path}");
}

#[rstest::rstest]
#[tokio::test]
async fn a_subs_lookup_without_ffmpeg_answers_none() {
    // Given a fake ffprobe that finds a text track, but no ffmpeg anywhere on the search path.
    let (tool_dir, tool_path) = subtitle_tools(TEXT_TRACK, None);
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When the video is asked about and the status settles.
    let subs = await_subs(&serve, "pins/clip.mp4").await;

    // Then it is none, and the client stops asking. The module resolves ffmpeg before it
    // probes, so a file there is no tool to extract from is never probed at all.
    assert_eq!(subs["status"], "none");
    assert!(!tool_dir.path().join("probe-ran").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn a_subs_lookup_without_ffprobe_answers_none() {
    // Given no ffprobe anywhere on the search path: nothing can be asked about the file.
    let empty: Arc<OsStr> = Arc::from(std::ffi::OsString::new());
    let (serve, _handles) = Serve::with_tool_path(Some(empty));

    // When the video is asked about and the status settles.
    let subs = await_subs(&serve, "pins/clip.mp4").await;

    // Then it is none.
    assert_eq!(subs["status"], "none");
}

// ---------- a dropped subtitle file, as a sidecar ----------

/// Seed a video in pins/ by uploading it, and answer its pins path.
async fn seed_video(serve: &Serve, name: &str) -> String {
    let (status, body) = serve
        .post(&format!("/import?name={name}"), b"not really a video")
        .await;
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    path_of(&body)
}

#[rstest::rstest]
#[tokio::test]
async fn a_dropped_subtitle_file_is_written_as_its_videos_sidecar_under_the_srt_name() {
    // Given a video in pins/ and a subtitle file dropped with it.
    let (tool_dir, tool_path) = subtitle_tools("", Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    seed_video(&serve, "movie.mkv").await;
    let probes_before = tool_runs(&tool_dir, "probe-ran");

    // When the subtitle file is sent as that video's sidecar, under its own .vtt name.
    let (status, body) = serve
        .post(
            "/import?sidecar=pins/movie.mkv&name=movie.vtt",
            b"WEBVTT\n\n00:01.000 --> 00:02.000\nHi.\n",
        )
        .await;

    // Then it is 200 with the video's .srt name, the bytes are on disk under exactly that
    // name with no suffix, and the subtitle lookup answers done for it at once.
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    assert_eq!(path_of(&body), "pins/movie.mkv.srt");
    assert_eq!(
        serve.read("pins/movie.mkv.srt"),
        b"WEBVTT\n\n00:01.000 --> 00:02.000\nHi.\n"
    );
    assert!(!serve.path("pins/movie.vtt").exists());
    assert!(!serve.path("pins/movie.mkv (1).srt").exists());
    let (_, lookup) = serve.get("/import?subs=pins/movie.mkv").await;
    assert_eq!(subs_of(&lookup)["status"], "done");
    assert_eq!(subs_of(&lookup)["path"], "pins/movie.mkv.srt");
    // And no tool ran for it: the video was not probed for a track nor extracted, because
    // the user's file is the whole answer. (The import's own frame-rate probe ran once when
    // the video was seeded; that is what `probes_before` counts.)
    assert_eq!(tool_runs(&tool_dir, "probe-ran"), probes_before);
    assert!(!tool_dir.path().join("subs-ran").exists());
}

/// How many times a fake tool ran, read from its sentinel: zero when it never did.
fn tool_runs(tool_dir: &tempfile::TempDir, sentinel: &str) -> usize {
    std::fs::read_to_string(tool_dir.path().join(sentinel)).map_or(0, |s| s.lines().count())
}

#[rstest::rstest]
#[tokio::test]
async fn a_dropped_subtitle_file_replaces_a_sidecar_already_there() {
    // Given a video with a sidecar extracted before — and a .vtt beside it too.
    let (_tool_dir, tool_path) = subtitle_tools("", Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    seed_video(&serve, "movie.mp4").await;
    std::fs::write(serve.path("pins/movie.mp4.srt"), b"the extracted one").expect("write");
    std::fs::write(serve.path("pins/movie.mp4.vtt"), b"WEBVTT\n").expect("write");

    // When a subtitle file is dropped for that video.
    let (status, _) = serve
        .post(
            "/import?sidecar=pins/movie.mp4&name=movie.srt",
            b"the user's own",
        )
        .await;

    // Then it is 200, the .srt on disk is the user's bytes, and the .vtt is gone.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(serve.read("pins/movie.mp4.srt"), b"the user's own");
    assert!(!serve.path("pins/movie.mp4.vtt").exists());
    let (_, lookup) = serve.get("/import?subs=pins/movie.mp4").await;
    assert_eq!(subs_of(&lookup)["path"], "pins/movie.mp4.srt");
}

#[rstest::rstest]
#[tokio::test]
async fn a_sidecar_for_a_path_that_is_not_a_video_in_pins_is_refused() {
    // Given a scratch project.
    let (_tool_dir, tool_path) = subtitle_tools("", Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));

    // When a subtitle file is sent as the sidecar of a text file.
    let (status, body) = serve
        .post("/import?sidecar=pins/notes.txt&name=notes.srt", b"x")
        .await;

    // Then it is 400 and nothing is written.
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&body), "not a video in pins");
    assert!(!serve.path("pins/notes.txt.srt").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn a_dropped_subtitle_file_alone_finds_the_one_video_with_its_stem() {
    // Given one video in pins/ named movie.mkv, by a different case than the subtitle file.
    let (_tool_dir, tool_path) = subtitle_tools("", Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    seed_video(&serve, "Movie.mkv").await;

    // When a subtitle file is dropped with no video named.
    let (status, body) = serve
        .post(
            "/import?sidecar=&name=movie.SRT",
            b"1\n00:00:00,000 --> 00:00:01,000\nHi\n",
        )
        .await;

    // Then it is 200 under the video's name, whatever the case either side.
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    assert_eq!(path_of(&body), "pins/Movie.mkv.srt");
    assert!(serve.path("pins/Movie.mkv.srt").is_file());
}

#[rstest::rstest]
#[tokio::test]
async fn a_dropped_subtitle_file_alone_with_no_video_of_its_stem_is_a_404_and_nothing_is_written() {
    // Given a video named other.mkv and nothing named movie.*.
    let (_tool_dir, tool_path) = subtitle_tools("", Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    seed_video(&serve, "other.mkv").await;

    // When movie.srt is dropped with no video named.
    let (status, body) = serve.post("/import?sidecar=&name=movie.srt", b"x").await;

    // Then it is 404, the reason names the case, and no sidecar was written under any
    // name the dropped file or a video might have given it.
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(error_of(&body), "no video with that name");
    assert!(!serve.path("pins/movie.srt").exists());
    assert!(!serve.path("pins/movie.mkv.srt").exists());
    assert!(!serve.path("pins/other.mkv.srt").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn a_dropped_subtitle_file_alone_with_several_videos_of_its_stem_is_a_409() {
    // Given two videos with the same stem, different extensions.
    let (_tool_dir, tool_path) = subtitle_tools("", Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    seed_video(&serve, "movie.mkv").await;
    seed_video(&serve, "movie.mp4").await;

    // When movie.srt is dropped with no video named.
    let (status, body) = serve.post("/import?sidecar=&name=movie.srt", b"x").await;

    // Then it is 409 and nothing is written: a guess would put captions under the wrong one.
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error_of(&body), "several videos with that name");
    assert!(!serve.path("pins/movie.mkv.srt").exists());
    assert!(!serve.path("pins/movie.mp4.srt").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn a_sidecar_upload_never_starts_an_extraction_of_its_video() {
    // Given a video whose embedded track the fake tools would extract.
    let (tool_dir, tool_path) = subtitle_tools(TEXT_TRACK, Some(WRITES_SUBS));
    let (serve, _handles) = Serve::with_tool_path(Some(tool_path));
    seed_video(&serve, "clip.mp4").await;

    // When a subtitle file is dropped for it, and then the video is asked about.
    serve
        .post("/import?sidecar=pins/clip.mp4&name=clip.srt", b"mine")
        .await;
    let subs = await_subs(&serve, "pins/clip.mp4").await;

    // Then the lookup answers done with the user's file, and ffmpeg never ran.
    assert_eq!(subs["status"], "done");
    assert_eq!(serve.read("pins/clip.mp4.srt"), b"mine");
    assert!(!tool_dir.path().join("subs-ran").exists());
}
