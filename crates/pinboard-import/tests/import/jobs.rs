//! `POST /import?url=…&job=1` + `GET /import?job=<id>`. The CLI is a fake runner, so no
//! browser runs; the real capture is proved once in the e2e tier. A fake web on a loopback
//! socket stands in for the site.

use axum::http::StatusCode;
use serde_json::json;

use super::common::{
    BlockingRunner, Captured, Handles, PAGE, Serve, Web, capture_tracing, encode, error_of,
    json_of, path_of,
};
use std::sync::{Arc, Mutex};

/// The first eight characters of a job id, as a log line names it.
fn short(job: &str) -> String {
    job.chars().take(8).collect()
}

/// A `Serve` with the web's request log wired in.
async fn arranged() -> (Serve, Handles, Web) {
    let (serve, handles) = Serve::fake();
    let web = Web::start(handles.requests.clone()).await;
    (serve, handles, web)
}

/// Wait until no job is running, for a test that never reads the reply. Waits on the
/// runner's call count, which only moves once the job is done.
async fn wait_for_idle(serve: &Serve, handles: &Handles, min_calls: usize) {
    let mut polls = 0u32;
    while handles.calls.lock().expect("calls").len() < min_calls {
        polls += 1;
        assert!(polls < 2_000, "job never called the runner");
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    // The call is recorded before the answer returns; one more tick for the job to finish.
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    let _ = serve;
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_url_is_captured_and_the_runner_gets_the_url_and_options() {
    // Given a web serving an HTML page.
    let (serve, handles, web) = arranged().await;

    // When starting a capture of it.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is done as a page, written under the capture's title, and the runner got the
    // URL, the defaults (scripts blocked), and no browser.
    assert_eq!(reply["status"], "done");
    assert_eq!(reply["kind"], "page");
    assert_eq!(reply["type"], "text/html");
    assert_eq!(reply["path"], "pins/Fake Capture.html");
    assert_eq!(
        String::from_utf8(serve.read("pins/Fake Capture.html")).expect("utf8"),
        handles
            .runner_result
            .lock()
            .expect("result")
            .clone()
            .expect("page")
    );
    let calls = handles.calls.lock().expect("calls");
    assert_eq!(calls.len(), 1);
    let (url, opts, executable, scratch) = &calls[0];
    assert_eq!(url.as_str(), web.url("/page"));
    assert_eq!(
        opts.get("blockScripts"),
        Some(&json!(true)),
        "scripts are blocked by default: a snapshot, not a live app"
    );
    assert_eq!(opts.get("insertMetaCSP"), Some(&json!(true)));
    assert_eq!(opts.get("loadDeferredContent"), Some(&json!(true)));
    assert_eq!(executable.as_deref(), None);
    // And the scratch directory it was handed is `pb-<job id>` directly under the OS temp
    // dir, never under the project.
    assert_eq!(
        Some(scratch.as_path()),
        Some(std::env::temp_dir().join(format!("pb-{job}")).as_path()),
        "{scratch:?}"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn the_answer_comes_at_once_and_the_job_is_running_first() {
    // Given a web serving a file.
    let (serve, _handles, web) = arranged().await;

    // When starting a file job and reading its status at once.
    let job = serve.start(&web.url("/noext?id=7"), None, false).await;
    let (status, body) = serve.get(&format!("/import?job={job}")).await;

    // Then the answer is already there, in one of the three states, and it ends done.
    assert_eq!(status, StatusCode::OK);
    let reply = json_of(&body);
    let state = reply["status"].as_str().expect("status");
    assert!(["running", "done", "error"].contains(&state), "{reply}");
    let final_reply = if state == "running" {
        serve.wait(&job).await
    } else {
        reply
    };
    assert_eq!(final_reply["status"], "done", "{final_reply}");
}

#[rstest::rstest]
#[tokio::test]
async fn an_image_url_is_downloaded_and_the_runner_is_never_called() {
    // Given a web serving a JPEG with no extension in its path.
    let (serve, handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/noext?id=7"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is downloaded as a file with the type's extension, and the runner never ran.
    assert_eq!(reply["status"], "done");
    assert_eq!(reply["kind"], "file");
    assert_eq!(reply["type"], "image/jpeg");
    assert_eq!(reply["path"], "pins/noext.jpg");
    assert_eq!(serve.read("pins/noext.jpg"), b"\xff\xd8 jpeg");
    assert!(handles.calls.lock().expect("calls").is_empty());
}

#[rstest::rstest]
#[tokio::test]
async fn a_video_url_is_downloaded_as_a_file() {
    // Given a web serving a video.
    let (serve, _handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/clip.mp4"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is a file of that type under the URL's name.
    assert_eq!(reply["kind"], "file");
    assert_eq!(reply["type"], "video/mp4");
    assert_eq!(reply["path"], "pins/clip.mp4");
}

#[rstest::rstest]
#[tokio::test]
async fn a_matroska_url_is_downloaded_as_a_file_under_the_url_s_name() {
    // Given a web serving a Matroska video.
    let (serve, _handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/clip.mkv"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is a file of that type under the URL's own name, and — as for every captured
    // video — the reply is the capture's {path, kind, type}: no fps and no strip.
    assert_eq!(reply["status"], "done");
    assert_eq!(reply["kind"], "file");
    assert_eq!(reply["type"], "video/x-matroska");
    assert_eq!(reply["path"], "pins/clip.mkv");
    assert!(reply.get("fps").is_none(), "no fps on a capture reply");
    assert!(reply.get("strip").is_none(), "no strip on a capture reply");
}

#[rstest::rstest]
#[tokio::test]
async fn a_matroska_url_with_no_extension_lands_with_the_mkv_name() {
    // Given a web serving a Matroska video at an address with no extension in its path.
    let (serve, _handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/nomkv?id=7"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then the file gets the MIME type's extension — .mkv, which the registry claims — rather
    // than the fallback .img that no type could place.
    assert_eq!(reply["status"], "done");
    assert_eq!(reply["path"], "pins/nomkv.mkv");
    assert!(
        serve.path("pins/nomkv.mkv").is_file(),
        "the file is on disk"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_pdf_suffix_forces_a_pdf_download_even_when_the_server_says_html() {
    // Given a web that labels /x.pdf as HTML.
    let (serve, handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/x.pdf"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is downloaded as a PDF — the suffix wins — and the page capture never ran.
    assert_eq!(reply["kind"], "file");
    assert_eq!(reply["type"], "application/pdf");
    assert!(
        handles.calls.lock().expect("calls").is_empty(),
        "the page capture must not run for a .pdf path"
    );
    assert_eq!(serve.read("pins/x.pdf"), PAGE);
}

#[rstest::rstest]
#[tokio::test]
async fn a_real_pdf_is_downloaded() {
    // Given a web serving a PDF.
    let (serve, _handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/doc.pdf"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is a file with the PDF's bytes.
    assert_eq!(reply["kind"], "file");
    assert_eq!(serve.read("pins/doc.pdf"), b"%PDF-1.4 fake");
}

#[rstest::rstest]
#[tokio::test]
async fn head_refused_falls_back_to_get() {
    // Given a web that refuses HEAD on /nohead with 405.
    let (serve, handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/nohead"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then the probe asked with HEAD first and GET after, and the page was captured.
    assert_eq!(reply["status"], "done");
    assert_eq!(reply["kind"], "page");
    let methods: Vec<String> = handles
        .requests
        .lock()
        .expect("requests")
        .iter()
        .filter(|(_, p)| p.starts_with("/nohead"))
        .map(|(m, _)| m.clone())
        .collect();
    assert_eq!(methods[0], "HEAD");
    assert!(methods.contains(&"GET".to_owned()), "{methods:?}");
}

#[rstest::rstest]
#[tokio::test]
async fn the_page_probe_uses_head() {
    // Given a web serving a page.
    let (serve, handles, web) = arranged().await;

    // When starting a job on it and letting it finish.
    serve.start(&web.url("/page"), None, false).await;
    wait_for_idle(&serve, &handles, 1).await;

    // Then the first request the site saw was a HEAD.
    assert_eq!(
        handles.requests.lock().expect("requests")[0],
        ("HEAD".to_owned(), "/page".to_owned())
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_runner_failure_is_an_error_reply() {
    // Given a runner that will fail.
    let (serve, handles, web) = arranged().await;
    *handles.runner_result.lock().expect("result") = Err("boom".into());

    // When starting a capture.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is an error carrying the runner's words, and nothing was written.
    assert_eq!(reply["status"], "error");
    assert!(reply["error"].as_str().expect("error").contains("boom"));
    assert!(!serve.path("pins/Fake Capture.html").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn an_empty_capture_is_an_error() {
    // Given a runner that returns only whitespace.
    let (serve, handles, web) = arranged().await;
    *handles.runner_result.lock().expect("result") = Ok("   ".into());

    // When starting a capture.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is "empty capture".
    assert_eq!(reply["status"], "error");
    assert_eq!(reply["error"], "empty capture");
}

#[rstest::rstest]
#[tokio::test]
async fn an_unreachable_url_is_an_error_not_a_crash() {
    // Given a port nothing listens on.
    let port = {
        use std::net::TcpListener as Std;
        let socket = Std::bind("127.0.0.1:0").expect("bind");
        socket.local_addr().expect("addr").port()
    };
    let (serve, handles, _web) = arranged().await;

    // When starting a job on it.
    let job = serve
        .start(&format!("http://127.0.0.1:{port}/page"), None, false)
        .await;
    let reply = serve.wait(&job).await;

    // Then it is an error, and the runner was never called.
    assert_eq!(reply["status"], "error");
    assert!(
        handles.calls.lock().expect("calls").is_empty(),
        "nothing is captured for an unreachable URL"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_404_is_an_error() {
    // Given a web that 404s /miss.
    let (serve, _handles, web) = arranged().await;

    // When starting a job on it.
    let job = serve.start(&web.url("/miss"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then the error names the status.
    assert_eq!(reply["status"], "error");
    assert!(reply["error"].as_str().expect("error").contains("404"));
}

#[rstest::rstest]
#[tokio::test]
async fn a_job_logs_its_phases() {
    // Given a web serving a page and the capturing subscriber installed.
    let (serve, _handles, web) = arranged().await;
    let _captured = capture_tracing();

    // When a capture runs to completion.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;
    assert_eq!(reply["status"], "done");

    // Then the job's lines name its phases in order, every one under the job's id.
    let lines = Captured::lines_with(&short(&job));
    assert_eq!(
        phases_of(&lines),
        ["start", "probing", "running", "done"],
        "{lines:?}"
    );
    assert!(lines[1].contains("page"), "{lines:?}");
    assert!(lines[3].contains("pins/"), "{lines:?}");

    // And a failed job logs start then failed, with the reason.
    let job = serve.start(&web.url("/miss"), None, false).await;
    serve.wait(&job).await;
    let lines = Captured::lines_with(&short(&job));
    assert_eq!(phases_of(&lines), ["start", "failed"], "{lines:?}");
    assert!(lines[1].contains("404"), "{lines:?}");
}

/// The phase word of each line: the word after `capture`, or `running` for the longer one.
fn phases_of(lines: &[String]) -> Vec<&str> {
    lines
        .iter()
        .map(|line| line.split_whitespace().nth(1).unwrap_or(""))
        .collect()
}

#[rstest::rstest]
#[case::file("file:///etc/passwd")]
#[case::ftp("ftp://example.com/x.png")]
#[tokio::test]
async fn a_non_http_scheme_is_rejected_before_any_job(#[case] bad: &str) {
    // Given a scratch project.
    let (serve, _handles, _web) = arranged().await;

    // When starting a job on a non-http(s) URL.
    let (status, body) = serve
        .post(&format!("/import?url={}&job=1", encode(bad)), b"")
        .await;

    // Then it is 400 "unsupported scheme".
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    assert_eq!(error_of(&body), "unsupported scheme", "{bad}");
}

#[rstest::rstest]
#[tokio::test]
async fn the_one_shot_image_import_is_untouched() {
    // Given a web serving an image and a page.
    let (serve, handles, web) = arranged().await;

    // When importing the image without `job=1`, then the page.
    let (status, body) = serve
        .post(
            &format!("/import?url={}", encode(&web.url("/noext?id=7"))),
            b"",
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_of(&body)["path"], "pins/noext.jpg");
    let (status, _body) = serve
        .post(&format!("/import?url={}", encode(&web.url("/page"))), b"")
        .await;

    // Then the page is 415 and the runner never ran.
    assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert!(handles.calls.lock().expect("calls").is_empty());
}

#[rstest::rstest]
#[tokio::test]
async fn a_redownload_with_a_name_overwrites_that_file_and_never_suffixes() {
    // Given an existing pins/Example.html.
    let (serve, handles, web) = arranged().await;
    std::fs::create_dir_all(serve.path("pins")).expect("mkdir");
    std::fs::write(serve.path("pins/Example.html"), b"old").expect("write");

    // When re-downloading the page under that name.
    let job = serve
        .start(&web.url("/page"), Some("Example.html"), false)
        .await;
    let reply = serve.wait(&job).await;

    // Then it is the same path, with the new bytes, and no sibling was made.
    assert_eq!(reply["path"], "pins/Example.html");
    assert_eq!(
        String::from_utf8(serve.read("pins/Example.html")).expect("utf8"),
        handles
            .runner_result
            .lock()
            .expect("result")
            .clone()
            .expect("page")
    );
    let siblings: Vec<String> = std::fs::read_dir(serve.path("pins"))
        .expect("read_dir")
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with("Example"))
        .collect();
    assert_eq!(siblings, ["Example.html"]);
}

#[rstest::rstest]
#[tokio::test]
async fn a_file_redownload_overwrites_in_place() {
    // Given an existing pins/noext.jpg.
    let (serve, _handles, web) = arranged().await;
    std::fs::create_dir_all(serve.path("pins")).expect("mkdir");
    std::fs::write(serve.path("pins/noext.jpg"), b"old").expect("write");

    // When re-downloading the file under that name.
    let job = serve
        .start(&web.url("/noext?id=7"), Some("noext.jpg"), false)
        .await;
    let reply = serve.wait(&job).await;

    // Then it is the same path with the new bytes.
    assert_eq!(reply["path"], "pins/noext.jpg");
    assert_eq!(serve.read("pins/noext.jpg"), b"\xff\xd8 jpeg");
}

#[rstest::rstest]
#[tokio::test]
async fn a_finished_job_is_answered_once_then_404() {
    // Given a job that has finished and been read once.
    let (serve, _handles, web) = arranged().await;
    let job = serve.start(&web.url("/noext?id=7"), None, false).await;
    serve.wait(&job).await;

    // When reading it again.
    let (status, _) = serve.get(&format!("/import?job={job}")).await;

    // Then it is 404: a finished job is handed out once.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
#[tokio::test]
async fn an_unknown_job_is_404() {
    // Given a scratch project.
    let (serve, _handles, _web) = arranged().await;

    // When asking for a job that never existed.
    let (status, _) = serve.get("/import?job=nope").await;

    // Then it is 404.
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_without_a_title_is_named_by_its_host() {
    // Given a runner whose page has no title.
    let (serve, handles, web) = arranged().await;
    *handles.runner_result.lock().expect("result") =
        Ok("<html><body>no title</body></html>".into());

    // When starting a capture.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then the file is named by the host, sanitised.
    let expected = format!("pins/127.0.0.1_{}.html", web.port);
    assert_eq!(reply["path"], expected);
}

#[rstest::rstest]
#[tokio::test]
async fn a_page_capture_is_never_written_over_a_pdf_items_file() {
    // Given a real PDF under pins/doc.pdf.
    let (serve, _handles, web) = arranged().await;
    std::fs::create_dir_all(serve.path("pins")).expect("mkdir");
    std::fs::write(serve.path("pins/doc.pdf"), b"%PDF-1.4 the real thing").expect("write");

    // When capturing a page under that name.
    let job = serve.start(&web.url("/page"), Some("doc.pdf"), false).await;
    let reply = serve.wait(&job).await;

    // Then it is refused "not a PDF" and the PDF is untouched.
    assert_eq!(reply["status"], "error");
    assert_eq!(reply["error"], "not a PDF");
    assert_eq!(serve.read("pins/doc.pdf"), b"%PDF-1.4 the real thing");
}

#[rstest::rstest]
#[tokio::test]
async fn a_file_labelled_pdf_whose_bytes_are_not_a_pdf_is_an_error() {
    // Given a web whose /x.pdf says PDF (by suffix) but serves HTML bytes.
    let (serve, _handles, web) = arranged().await;

    // When downloading it under a .pdf name.
    let job = serve
        .start(&web.url("/x.pdf"), Some("doc.pdf"), false)
        .await;
    let reply = serve.wait(&job).await;

    // Then it is refused "not a PDF" and nothing was written.
    assert_eq!(reply["status"], "error");
    assert_eq!(reply["error"], "not a PDF");
    assert!(!serve.path("pins/doc.pdf").exists());
}

#[rstest::rstest]
#[tokio::test]
async fn scripts_1_keeps_the_pages_scripts_for_that_job_only() {
    // Given a web serving a page.
    let (serve, handles, web) = arranged().await;

    // When starting a capture with scripts=1.
    serve.start(&web.url("/page"), None, true).await;
    wait_for_idle(&serve, &handles, 1).await;

    // Then the runner saw scripts kept for that call.
    let calls = handles.calls.lock().expect("calls");
    assert_eq!(calls[0].1.get("blockScripts"), Some(&json!(false)));
}

#[rstest::rstest]
#[tokio::test]
async fn scripts_1_wins_over_an_options_file_that_blocks_them() {
    // Given a singlefile.json that blocks scripts, and a capture with scripts=1.
    let (serve, handles, web) = arranged().await;
    std::fs::write(serve.path("singlefile.json"), r#"{"blockScripts": true}"#).expect("write");

    // When the job runs.
    serve.start(&web.url("/page"), None, true).await;
    wait_for_idle(&serve, &handles, 1).await;

    // Then scripts are kept: the item's choice wins over the file for that one capture.
    let calls = handles.calls.lock().expect("calls");
    assert_eq!(calls[0].1.get("blockScripts"), Some(&json!(false)));
}

#[rstest::rstest]
#[tokio::test]
async fn an_options_file_naming_the_browser_is_honoured_by_the_job() {
    // Given a singlefile.json naming a browser that exists (a file stands in).
    let (serve, handles, web) = arranged().await;
    let browser = tempfile::NamedTempFile::new().expect("tempfile");
    let path = browser.path().to_string_lossy().into_owned();
    std::fs::write(
        serve.path("singlefile.json"),
        format!(r#"{{"browserExecutablePath": {path:?}}}"#),
    )
    .expect("write");

    // When the job runs.
    serve.start(&web.url("/page"), None, false).await;
    wait_for_idle(&serve, &handles, 1).await;

    // Then the runner was told to drive that browser.
    let calls = handles.calls.lock().expect("calls");
    assert_eq!(calls[0].2.as_deref(), Some(path.as_str()));
}

#[rstest::rstest]
#[tokio::test]
async fn a_configured_browser_that_is_missing_fails_the_job_with_its_path() {
    // Given a singlefile.json naming a browser that exists nowhere.
    let (serve, _handles, web) = arranged().await;
    std::fs::write(
        serve.path("singlefile.json"),
        r#"{"browserExecutablePath": "/nonexistent/chromium"}"#,
    )
    .expect("write");

    // When the job runs.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is an error naming the path.
    assert_eq!(reply["status"], "error");
    assert_eq!(
        reply["error"],
        "browserExecutablePath is not a file: /nonexistent/chromium"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn cli_missing_is_an_error_by_name() {
    // Given the real runner with no CLI found.
    let dir = tempfile::tempdir().expect("tempdir");
    let project = std::sync::Arc::new(pinboard_host::Project::open(dir.path()).expect("open"));
    let runner = std::sync::Arc::new(pinboard_import::capture::SingleFile::with_bin(
        None, &project,
    ));
    let (serve, handles) = Serve::with_dir_and_runner(dir, runner);
    let web = Web::start(handles.requests.clone()).await;

    // When starting a capture.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is "single-file is not installed", by name.
    assert_eq!(reply["status"], "error");
    assert_eq!(reply["error"], "single-file is not installed");
}

// The CLI escapes every `</` in a classic script body; the job repairs it before writing.
// The fixture is the one line that breaks: a regex literal ending in `<`.

const ESCAPED_PAGE: &str = "<html><head><title>Escaped</title></head><body><script>var s = 'x<\\/y'; s = s.replace(/<\\/g, '&lt;');</script></body></html>";

#[rstest::rstest]
#[tokio::test]
async fn a_captured_page_is_written_with_its_classic_script_bodies_unescaped() {
    // Given a runner whose page escaped a regex literal ending in `<`.
    let (serve, handles, web) = arranged().await;
    *handles.runner_result.lock().expect("result") = Ok(ESCAPED_PAGE.into());

    // When the page is captured.
    let job = serve.start(&web.url("/page"), None, true).await;
    let reply = serve.wait(&job).await;

    // Then the file on disk holds the regex the author wrote, so it parses.
    assert_eq!(reply["status"], "done");
    assert_eq!(
        String::from_utf8(serve.read("pins/Escaped.html")).expect("utf8"),
        ESCAPED_PAGE.replace("<\\/", "</")
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_script_blocked_capture_is_written_byte_for_byte() {
    // Given a runner whose page escaped a classic body, with scripts blocked.
    let (serve, handles, web) = arranged().await;
    *handles.runner_result.lock().expect("result") = Ok(ESCAPED_PAGE.into());

    // When the page is captured with scripts blocked.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then the file is the CLI's bytes, unchanged: nothing escaped a body worth repairing.
    assert_eq!(reply["status"], "done");
    assert_eq!(
        String::from_utf8(serve.read("pins/Escaped.html")).expect("utf8"),
        ESCAPED_PAGE
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_data_block_body_is_written_byte_for_byte_beside_a_repaired_one() {
    // Given a page carrying a classic body and a JSON-LD block, both with a literal `<\/`.
    let (serve, handles, web) = arranged().await;
    *handles.runner_result.lock().expect("result") = Ok(
        "<html><head><title>Mixed</title></head><body><script>a<\\/b</script><script type=application/ld+json>{\"x\":\"a<\\/b\"}</script></body></html>".into(),
    );

    // When it is captured with scripts kept.
    let job = serve.start(&web.url("/page"), None, true).await;
    let reply = serve.wait(&job).await;

    // Then only the classic body is unescaped: the data block keeps the author's backslash.
    assert_eq!(reply["status"], "done");
    assert_eq!(
        String::from_utf8(serve.read("pins/Mixed.html")).expect("utf8"),
        "<html><head><title>Mixed</title></head><body><script>a</b</script><script type=application/ld+json>{\"x\":\"a<\\/b\"}</script></body></html>"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn a_hand_imported_html_file_is_written_byte_for_byte() {
    // Given an HTML file uploaded by hand, with an escaped classic body.
    let (serve, _handles) = Serve::fake();

    // When it is imported by name.
    let (status, body) = serve
        .post("/import?name=hand.html", ESCAPED_PAGE.as_bytes())
        .await;

    // Then it lands under pins/ with every byte as uploaded: import is not a capture.
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        String::from_utf8(serve.read(&path_of(&body))).expect("utf8"),
        ESCAPED_PAGE
    );
}

/// The job id a scratch directory is named for: `pb-<id>`, and the id is the one the job
/// answers under.
fn scratch_name(job: &str) -> String {
    format!("pb-{job}")
}

#[rstest::rstest]
#[tokio::test]
async fn the_capture_scratch_directory_exists_while_the_runner_runs_and_is_gone_afterwards() {
    // Given a runner that blocks until released, so the job is caught in flight.
    let dir = tempfile::tempdir().expect("tempdir");
    let release = Arc::new(tokio::sync::Notify::new());
    let calls = Arc::new(Mutex::new(Vec::new()));
    let runner = Arc::new(BlockingRunner {
        calls: Arc::clone(&calls),
        release: Arc::clone(&release),
    });
    let (serve, _handles) = Serve::with_dir_and_runner(dir, runner);
    let web = Web::start(Arc::default()).await;

    // When starting a page capture and waiting until the runner has been called.
    let job = serve.start(&web.url("/page"), None, false).await;
    let mut polls = 0u32;
    while calls.lock().expect("calls").is_empty() {
        polls += 1;
        assert!(polls < 2_000, "job never called the runner");
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }

    // Then the directory the runner was handed is named for the job, directly under the OS
    // temp dir and nowhere near the project, and it is on disk at that moment — the CLI's
    //  must exist before the CLI starts.
    let scratch = {
        let calls = calls.lock().expect("calls");
        calls[0].3.clone()
    };
    assert_eq!(
        scratch.parent(),
        Some(std::env::temp_dir().as_path()),
        "{scratch:?}"
    );
    assert_eq!(
        scratch.file_name().and_then(|n| n.to_str()),
        Some(scratch_name(&job).as_str()),
        "{scratch:?}"
    );
    assert!(
        scratch.is_dir(),
        "{scratch:?} should exist while the runner runs"
    );

    // And once the job is done, it is gone, and the project holds only the capture.
    release.notify_waiters();
    let reply = serve.wait(&job).await;
    assert_eq!(reply["status"], "done", "{reply}");
    assert!(
        !scratch.exists(),
        "{scratch:?} should be gone once the job is done"
    );
    assert!(serve.path("pins/Fake Capture.html").is_file());
}

#[rstest::rstest]
#[tokio::test]
async fn the_socket_path_a_scratch_directory_yields_fits_the_kernel_cap() {
    // Given the longest socket path Chromium binds under a scratch it is handed: its own
    // 40-byte directory name and the 15-byte socket name under a `pb-` scratch of a
    // full-length job id (16 hex characters).
    let longest_id = "f".repeat(16);
    let socket = std::env::temp_dir()
        .join(scratch_name(&longest_id))
        .join("org.chromium.Chromium.XXXXXX")
        .join("SingletonSocket");

    // When the path is measured as the kernel measures it: bytes, without the NUL.
    let bytes = socket.as_os_str().len();

    // Then it is under 107 bytes, the most an AF_UNIX address holds, with room to spare
    // for a temp dir deeper than `/tmp`.
    assert!(
        bytes + 24 <= 107,
        "{bytes} bytes for {socket:?}: the kernel caps an AF_UNIX path at 108"
    );
}

#[rstest::rstest]
#[tokio::test]
async fn no_scratch_directory_is_left_after_a_failed_capture() {
    // Given a runner that fails — which is also what a timed-out CLI looks like to the job.
    let (serve, handles, web) = arranged().await;
    *handles.runner_result.lock().expect("result") = Err("boom".into());

    // When starting a capture and waiting for it to end.
    let job = serve.start(&web.url("/page"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is an error, and the job's scratch directory is gone.
    assert_eq!(reply["status"], "error", "{reply}");
    assert!(!std::env::temp_dir().join(scratch_name(&job)).exists());
}

#[rstest::rstest]
#[tokio::test]
async fn no_scratch_directory_is_made_when_the_job_never_spawns_the_cli() {
    // Given a web that answers 404 for the page, so the probe fails before the runner.
    let (serve, handles, web) = arranged().await;

    // When starting a capture of it.
    let job = serve.start(&web.url("/miss"), None, false).await;
    let reply = serve.wait(&job).await;

    // Then it is an error, the runner was never called, and no scratch was ever made.
    assert_eq!(reply["status"], "error", "{reply}");
    assert!(handles.calls.lock().expect("calls").is_empty());
    assert!(!std::env::temp_dir().join(scratch_name(&job)).exists());
}

#[rstest::rstest]
#[tokio::test]
async fn two_captures_at_once_get_distinct_scratch_directories() {
    // Given a runner that blocks until released.
    let dir = tempfile::tempdir().expect("tempdir");
    let release = Arc::new(tokio::sync::Notify::new());
    let calls = Arc::new(Mutex::new(Vec::new()));
    let runner = Arc::new(BlockingRunner {
        calls: Arc::clone(&calls),
        release: Arc::clone(&release),
    });
    let (serve, _handles) = Serve::with_dir_and_runner(dir, runner);
    let web = Web::start(Arc::default()).await;

    // When starting two captures before either is released.
    let first = serve.start(&web.url("/page"), None, false).await;
    let second = serve.start(&web.url("/page"), None, false).await;
    let mut polls = 0u32;
    while calls.lock().expect("calls").len() < 2 {
        polls += 1;
        assert!(polls < 2_000, "both jobs never reached the runner");
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }

    // Then each was handed its own directory, named for its own job, both present at once.
    let (a, b) = {
        let calls = calls.lock().expect("calls");
        (calls[0].3.clone(), calls[1].3.clone())
    };
    assert_ne!(a, b);
    let (want_first, want_second) = (
        std::env::temp_dir().join(scratch_name(&first)),
        std::env::temp_dir().join(scratch_name(&second)),
    );
    assert!(
        (a == want_first && b == want_second) || (a == want_second && b == want_first),
        "{a:?} {b:?} vs {want_first:?} {want_second:?}"
    );
    assert!(a.is_dir() && b.is_dir(), "{a:?} {b:?}");

    // And after both finish, both are gone.
    release.notify_waiters();
    assert_eq!(serve.wait(&first).await["status"], "done");
    assert_eq!(serve.wait(&second).await["status"], "done");
    assert!(!a.exists() && !b.exists(), "{a:?} {b:?}");
}
