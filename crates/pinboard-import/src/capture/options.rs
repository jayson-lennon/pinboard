//! The SingleFile options and which Chromium the CLI drives.
//!
//! A port of `server.py`'s `DEFAULT_CAPTURE`, `load_capture_options` and
//! `resolve_chromium`. The options are kept as a JSON object, not a struct, because the CLI's
//! flag set is open — a `singlefile.json` may carry any option the CLI knows and the
//! `--kebab-case` encoder must pass it through. Only the one key the server itself reads
//! (`blockScripts`) is named here.

use serde_json::{Value, json};

use pinboard_host::Project;

/// The default options: the Python's `DEFAULT_CAPTURE` with one deliberate change.
/// `removeHiddenElements` is off so a node the capture viewport hid — a mobile hamburger
/// behind a width media query — survives as `sf-hidden` and can be shown again when the
/// item is narrow; stripping it made such a page permanently miss its mobile controls. The
/// `browserWaitUntil` choice is the Python's measured one: `networkAlmostIdle` over the
/// CLI's `networkIdle`, which a page with one long-poll never reaches.
///
/// # Panics
pub fn default_capture() -> serde_json::Map<String, Value> {
    json!({
        "removeHiddenElements": false,
        "removeUnusedStyles": true,
        "removeUnusedFonts": true,
        "removeFrames": true,
        "blockScripts": true,
        "blockVideos": true,
        "blockAudios": true,
        "compressHTML": true,
        "compressCSS": false,
        "loadDeferredContent": true,
        "loadDeferredContentMaxIdleTime": 1500,
        "removeAlternativeFonts": true,
        "removeAlternativeMedias": true,
        "removeAlternativeImages": true,
        "groupDuplicateImages": true,
        "saveRawPage": false,
        "includeBOM": false,
        "insertMetaCSP": true,
        "insertSingleFileComment": false,
        "includeInfobar": false,
        "filenameConflictAction": "overwrite",
        "browserWaitUntil": "networkAlmostIdle",
        "browserWaitUntilDelay": 100,
        "browserLoadMaxTime": 30000,
    })
    .as_object()
    .cloned()
    .unwrap_or_default()
}

/// `singlefile.json` in the project folder, applied over the defaults. `(options,
/// browserExecutablePath)`. A malformed file keeps the defaults and says so once on the
/// console; read at job start, so a dropped-in file needs no restart.
pub fn load_capture_options(project: &Project) -> (serde_json::Map<String, Value>, Option<String>) {
    let mut opts = default_capture();
    let path = project.root().join("singlefile.json");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return (opts, None);
    };
    let Ok(user) = serde_json::from_str::<Value>(&text) else {
        tracing::warn!("singlefile.json ignored (not JSON)");
        return (opts, None);
    };
    let Value::Object(user) = user else {
        tracing::warn!("singlefile.json ignored (not an object)");
        return (opts, None);
    };
    let executable = user
        .get("browserExecutablePath")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    for (key, value) in user {
        if key != "browserExecutablePath" {
            opts.insert(key, value);
        }
    }
    (opts, executable)
}

/// The Chromium the CLI should drive: the configured path, else `chrome_path` (the
/// `$CHROME_PATH` the caller read), else `None` (the CLI searches its own default install
/// paths). A configured path that is not a file is an error naming it — silently falling
/// through would hide a typo behind a browser the user did not mean to use.
///
/// # Errors
///
/// `browserExecutablePath is not a file: <path>` when the configured path is not a file.
pub fn resolve_chromium(
    executable: Option<String>,
    chrome_path: Option<String>,
) -> Result<Option<String>, String> {
    if let Some(executable) = executable {
        if !std::path::Path::new(&executable).is_file() {
            return Err(format!("browserExecutablePath is not a file: {executable}"));
        }
        return Ok(Some(executable));
    }
    Ok(chrome_path)
}

/// camelCase → the CLI's kebab-case. A run of capitals is one word (`compressHTML` →
/// `compress-html`, `insertMetaCSP` → `insert-meta-csp`), which a per-letter split would
/// shred.
///
/// The Python used a look-around regex, which the `regex` crate does not support; this is the
/// same rule as a pass over the characters. A capital takes a hyphen before it when the
/// previous character is a lowercase letter (the start of a new word), or when it is
/// followed by a lowercase letter and the previous one is a capital (the last capital of a
/// run starts the next word: `HTML` in `compressHTML`, `CSP` in `insertMetaCSP`).
pub fn kebab(key: &str) -> String {
    let mut out = String::with_capacity(key.len() + 4);
    for (i, c) in key.chars().enumerate() {
        let prev = (i > 0).then(|| key.chars().nth(i - 1)).flatten();
        let next = key.chars().nth(i + 1);
        let starts_word = c.is_ascii_uppercase()
            && (prev.is_some_and(|p| p.is_ascii_lowercase())
                || (prev.is_some_and(|p| p.is_ascii_uppercase())
                    && next.is_some_and(|n| n.is_ascii_lowercase())));
        if starts_word {
            out.push('-');
        }
        out.push(c.to_ascii_lowercase());
    }
    out
}

/// The flag value as the CLI takes it: `true`/`false`, a JSON array, or `to_string`.
pub fn flag_value(value: &Value) -> String {
    match value {
        Value::Bool(b) => b.to_string(),
        Value::Array(_) => value.to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;
    use serde_json::json;

    use super::{default_capture, flag_value, kebab, load_capture_options, resolve_chromium};

    #[rstest]
    fn chromium_resolution_prefers_the_override_then_the_env_then_the_cli() {
        // Given no override and no CHROME_PATH, resolving names no browser.
        assert_eq!(resolve_chromium(None, None).expect("no browser"), None);

        // Given CHROME_PATH set and no override, the env's browser is named.
        assert_eq!(
            resolve_chromium(None, Some("/some/chrome".into())).expect("env browser"),
            Some("/some/chrome".into())
        );

        // Given an override that is a real file (this test binary) and CHROME_PATH set,
        // the override wins over the env.
        let executable = std::env::current_exe().expect("current exe");
        let named = resolve_chromium(
            Some(executable.to_string_lossy().into_owned()),
            Some("/some/chrome".into()),
        )
        .expect("override");
        assert_eq!(named, Some(executable.to_string_lossy().into_owned()));
    }
    use pinboard_host::Project;

    /// Every key of `DEFAULT_CAPTURE` and the awkward shapes around it, checked against the
    /// Python's own `_kebab` output (regenerated by hand from `server.py`; the Python regex
    /// uses look-around, which the `regex` crate does not support, so this is the proof the
    /// character pass is the same rule).
    #[rstest]
    #[case::removehiddenelements("removeHiddenElements", "remove-hidden-elements")]
    #[case::removeunusedstyles("removeUnusedStyles", "remove-unused-styles")]
    #[case::removeunusedfonts("removeUnusedFonts", "remove-unused-fonts")]
    #[case::removeframes("removeFrames", "remove-frames")]
    #[case::blockscripts("blockScripts", "block-scripts")]
    #[case::blockvideos("blockVideos", "block-videos")]
    #[case::blockaudios("blockAudios", "block-audios")]
    #[case::compresshtml("compressHTML", "compress-html")]
    #[case::compresscss("compressCSS", "compress-css")]
    #[case::loaddeferredcontent("loadDeferredContent", "load-deferred-content")]
    #[case::loaddeferredcontentmaxidletime(
        "loadDeferredContentMaxIdleTime",
        "load-deferred-content-max-idle-time"
    )]
    #[case::removealternativefonts("removeAlternativeFonts", "remove-alternative-fonts")]
    #[case::removealternativemedias("removeAlternativeMedias", "remove-alternative-medias")]
    #[case::removealternativeimages("removeAlternativeImages", "remove-alternative-images")]
    #[case::groupduplicateimages("groupDuplicateImages", "group-duplicate-images")]
    #[case::saverawpage("saveRawPage", "save-raw-page")]
    #[case::includebom("includeBOM", "include-bom")]
    #[case::insertmetacsp("insertMetaCSP", "insert-meta-csp")]
    #[case::insertsinglefilecomment("insertSingleFileComment", "insert-single-file-comment")]
    #[case::includeinfobar("includeInfobar", "include-infobar")]
    #[case::filenameconflictaction("filenameConflictAction", "filename-conflict-action")]
    #[case::browserwaituntil("browserWaitUntil", "browser-wait-until")]
    #[case::browserwaituntildelay("browserWaitUntilDelay", "browser-wait-until-delay")]
    #[case::browserloadmaxtime("browserLoadMaxTime", "browser-load-max-time")]
    #[case::compresshtml("compressHTML", "compress-html")]
    #[case::insertmetacsp("insertMetaCSP", "insert-meta-csp")]
    #[case::browserhttpheaders("browserHTTPHeaders", "browser-http-headers")]
    #[case::loaddeferredcontentmaxidletime(
        "loadDeferredContentMaxIdleTime",
        "load-deferred-content-max-idle-time"
    )]
    #[case::htmlall("HTMLAll", "html-all")]
    #[case::ab("aB", "a-b")]
    #[case::ab("AB", "ab")]
    #[case::abcd("ABCd", "ab-cd")]
    #[case::x1y("x1Y", "x1y")]
    #[case::browserwaituntil("browserWaitUntil", "browser-wait-until")]
    #[case::saverawpage("saveRawPage", "save-raw-page")]
    #[case::includebom("includeBOM", "include-bom")]
    #[case::filenameconflictaction("filenameConflictAction", "filename-conflict-action")]
    #[case::blockscripts("blockScripts", "block-scripts")]
    #[case::removeframes("removeFrames", "remove-frames")]
    #[case::private("_private", "_private")]
    #[case::underscore("__underscore", "__underscore")]
    #[case::url("URL", "url")]
    #[case::xab("xaB", "xa-b")]
    fn kebab_matches_the_python(#[case] key: &str, #[case] expected: &str) {
        // Given a camelCase key the CLI must receive as a flag.
        // When kebab-casing it.
        let got = kebab(key);

        // Then it is what the Python's regex produced.
        assert_eq!(got, expected);
    }

    #[rstest]
    #[case::compress("compressHTML", "compress-html")]
    #[case::csp("insertMetaCSP", "insert-meta-csp")]
    #[case::plain("blockScripts", "block-scripts")]
    #[case::two_words(
        "loadDeferredContentMaxIdleTime",
        "load-deferred-content-max-idle-time"
    )]
    fn kebab_follows_the_python_regex(#[case] key: &str, #[case] expected: &str) {
        // Given a camelCase key.
        // When kebab-casing it.
        let got = kebab(key);

        // Then a run of capitals is one word.
        assert_eq!(got, expected);
    }

    #[rstest]
    #[case::yes(serde_json::json!(true), "true")]
    #[case::no(serde_json::json!(false), "false")]
    #[case::number(serde_json::json!(1500), "1500")]
    #[case::string(serde_json::json!("networkAlmostIdle"), "networkAlmostIdle")]
    fn flag_value_renders_scalars(#[case] value: serde_json::Value, #[case] expected: &str) {
        // Given a scalar option.
        // When rendering its flag value.
        let got = flag_value(&value);

        // Then it is the CLI's spelling.
        assert_eq!(got, expected);
    }

    #[rstest]
    fn flag_value_renders_an_array_as_json() {
        // Given an array option.
        let value = json!(["--no-sandbox", "--disable-gpu"]);

        // When rendering its flag value.
        let got = flag_value(&value);

        // Then it is a JSON array, not a debug rendering.
        assert_eq!(got, r#"["--no-sandbox","--disable-gpu"]"#);
    }

    #[rstest]
    fn the_defaults_keep_every_node_the_capture_viewport_hid() {
        // Given no singlefile.json.
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");

        // When loading the options.
        let (opts, executable) = load_capture_options(&project);

        // Then hidden elements are kept, so a mobile control a width media query hid is
        // still in the file for a narrow item; the rest is the Python's.
        assert_eq!(opts.get("removeHiddenElements"), Some(&json!(false)));
        assert_eq!(opts.get("blockScripts"), Some(&json!(true)));
        assert_eq!(
            opts.get("browserWaitUntil"),
            Some(&json!("networkAlmostIdle"))
        );
        assert_eq!(opts.get("browserLoadMaxTime"), Some(&json!(30000)));
        assert_eq!(executable, None);
    }

    #[rstest]
    fn a_user_file_overrides_its_keys_and_names_the_browser() {
        // Given a singlefile.json with one override and a browser path.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(
            dir.path().join("singlefile.json"),
            r#"{"blockScripts": false, "browserExecutablePath": "/usr/bin/chromium"}"#,
        )
        .expect("write");
        let project = Project::open(dir.path()).expect("open");

        // When loading the options.
        let (opts, executable) = load_capture_options(&project);

        // Then the override landed, the browser path is separate, and the rest is default.
        assert_eq!(opts.get("blockScripts"), Some(&json!(false)));
        assert_eq!(opts.get("compressHTML"), Some(&json!(true)));
        assert_eq!(executable.as_deref(), Some("/usr/bin/chromium"));
        assert!(!opts.contains_key("browserExecutablePath"));
    }

    #[rstest]
    fn a_malformed_file_keeps_the_defaults() {
        // Given a singlefile.json that is not JSON.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("singlefile.json"), "{not json").expect("write");
        let project = Project::open(dir.path()).expect("open");

        // When loading the options.
        let (opts, executable) = load_capture_options(&project);

        // Then the defaults stand and no browser is named.
        assert_eq!(opts, default_capture());
        assert!(executable.is_none());
    }

    #[rstest]
    fn a_file_that_is_not_an_object_keeps_the_defaults() {
        // Given a singlefile.json holding an array.
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("singlefile.json"), "[1, 2]").expect("write");
        let project = Project::open(dir.path()).expect("open");

        // When loading the options.
        let (opts, executable) = load_capture_options(&project);

        // Then the defaults stand.
        assert_eq!(opts, default_capture());
        assert!(executable.is_none());
    }

    #[rstest]
    fn a_configured_browser_that_is_not_a_file_is_an_error_naming_it() {
        // Given a browser path that exists nowhere.
        // When resolving Chromium.
        let got = resolve_chromium(Some("/nonexistent/chromium".into()), None);

        // Then the error names the path rather than falling through.
        assert_eq!(
            got,
            Err("browserExecutablePath is not a file: /nonexistent/chromium".into())
        );
    }

    #[rstest]
    fn a_configured_browser_that_is_a_file_is_returned() {
        // Given a file to stand in for Chromium.
        let file = tempfile::NamedTempFile::new().expect("tempfile");
        let path = file.path().to_string_lossy().into_owned();

        // When resolving Chromium.
        let got = resolve_chromium(Some(path.clone()), Some("/from/env/chromium".into()));

        // Then it is the configured one, over the env's.
        assert_eq!(got, Ok(Some(path)));
    }

    #[rstest]
    fn without_a_configured_browser_chrome_path_is_used() {
        // Given $CHROME_PATH set and no configured path.
        // When resolving Chromium.
        let got = resolve_chromium(None, Some("/from/env/chromium".into()));

        // Then it is the env's.
        assert_eq!(got, Ok(Some("/from/env/chromium".into())));
    }

    #[rstest]
    fn without_either_no_browser_is_named() {
        // Given neither a configured path nor $CHROME_PATH.
        // When resolving Chromium.
        let got = resolve_chromium(None, None);

        // Then the CLI searches on its own.
        assert_eq!(got, Ok(None));
    }
}
