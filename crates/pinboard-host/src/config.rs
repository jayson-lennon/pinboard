//! pool-body: every fn here is reached through `spawn_blocking` or at startup before the
//! runtime exists, so the one `std::fs` read is never on a request thread.
//!
//! The user's configuration: one optional TOML file read once when the server starts.
//!
//! The file is `pinboard/pinboard.toml` under the user's configuration directory —
//! `$XDG_CONFIG_HOME` on Linux, `~/Library/Application Support` on macOS, `%APPDATA%` on
//! Windows, each located through the `dirs` crate. It is per-user, never per-project: the
//! project folder is the show, and how far one wheel notch zooms is not part of any show.
//!
//! Four keys are read and no others. Each is validated on its own, so a file with one bad
//! key keeps its three good ones: a value that fails validation leaves that key on its
//! default and produces one warning naming the file and the key. The server never refuses
//! to start over this file — a typo in a preference must not take the board down.
//!
//! The first start with no file writes one (templates/pinboard.toml, every key at its
//! default with a comment beside each), so the file is something a user finds rather than
//! something they have to know to make.
//!
//! The resolved values reach the page through [`Config::script_json`]: the body of the
//! inline `<script>` the document carries ahead of the bundle. The front end's `core` is
//! pure and imported statically, so it cannot fetch; the script is how it learns the values
//! before any slice reads them.

use std::path::{Path, PathBuf};

use toml::Value;

/// The interact modifier: the key held to hand an item to its content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Modifier {
    /// `alt` — the default. Some Wayland window managers grab Alt+drag; those users take
    /// one of the others.
    #[default]
    Alt,
    /// `ctrl`.
    Ctrl,
    /// `shift`.
    Shift,
    /// `meta`.
    Meta,
}

impl Modifier {
    /// The name the file uses, which is also the name the front end's `MOD_LABEL` keys on.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Modifier::Alt => "alt",
            Modifier::Ctrl => "ctrl",
            Modifier::Shift => "shift",
            Modifier::Meta => "meta",
        }
    }

    /// The modifier a file names, or `None` for any other word.
    #[must_use]
    pub fn parse(word: &str) -> Option<Self> {
        match word {
            "alt" => Some(Modifier::Alt),
            "ctrl" => Some(Modifier::Ctrl),
            "shift" => Some(Modifier::Shift),
            "meta" => Some(Modifier::Meta),
            _ => None,
        }
    }
}

/// The file's name under the user's configuration directory.
const FILE_DIR: &str = "pinboard";
/// The file's own name.
const FILE_NAME: &str = "pinboard.toml";

/// The file as pinboard writes it the first time it starts and finds none: every key at its
/// default, each with the comment a person editing the file needs. `include_str!`, so the
/// template is this file in the repo and nothing is generated from the struct — a generated
/// file could carry the values but not the words. A test pins it to [`Config::default`]:
/// the two cannot drift apart unnoticed.
const DEFAULT_FILE: &str = include_str!("../templates/pinboard.toml");

/// The scale one wheel notch multiplies by when the user has set none: `exp(0.15)`, the
/// amount the board has always zoomed per 100 units of `deltaY`. Computed rather than typed
/// so the default is exactly the old `exp(deltaY * 0.0015)` at 100, to the last bit: the e2e
/// tests pin the settled camera to ten decimal places, and a literal rounded to six misses.
#[must_use]
pub fn default_zoom_step() -> f64 {
    // Not a `const`: a const cannot call `exp`, and a typed literal is rounded.
    0.15_f64.exp()
}

/// `zoomStep` as the FILE writes it, and as a person reads it: the percent one notch zooms
/// by. `16.18` is the default, `5` a gentle notch, `100` a doubling. Smaller is less zoom,
/// which a multiplier cannot say — a multiplier of 1.16 and one of 0.86 are the same amount
/// of zoom in opposite directions, and "less" would be a number closer to 1 from above,
/// which nobody wants to type. The page still receives a multiplier; see
/// [`Config::zoom_step`].
#[must_use]
pub fn default_zoom_step_percent() -> f64 {
    percent_of(default_zoom_step())
}

/// The percent a multiplier `step` zooms by: `step = 1 + percent / 100`.
#[must_use]
pub fn percent_of(step: f64) -> f64 {
    (step - 1.0) * 100.0
}

/// The multiplier a `zoomStep` in percent is: the one conversion, so the page's maths and
/// the file's wording never disagree about the unit.
#[must_use]
pub fn multiplier_of(percent: f64) -> f64 {
    1.0 + percent / 100.0
}

/// The glide's length in ms: how long one notch takes to reach its result.
pub const DEFAULT_ZOOM_DURATION: i64 = 150;
/// The lowest glide length that is still a glide; below it the notch lands at once.
const MIN_ZOOM_DURATION: i64 = 0;
/// The highest glide length accepted: above this a zoom is slower than anyone steers.
const MAX_ZOOM_DURATION: i64 = 5000;
/// The grid's rotation in degrees, from horizontal.
pub const DEFAULT_GRID_ANGLE: f64 = 35.0;
/// The lowest grid rotation; a 0° lattice is an unrotated grid, not a rotation.
const MIN_GRID_ANGLE: f64 = 1.0;
/// The highest grid rotation; 90° is the unrotated grid again.
const MAX_GRID_ANGLE: f64 = 89.0;
/// The smallest zoom step accepted, in percent: a tenth of a percent. Below it a notch
/// moves the scale by less than the camera clamps can show, and the wheel would seem dead.
const MIN_ZOOM_STEP_PERCENT: f64 = 0.1;
/// The largest zoom step accepted, in percent: 3100% is a multiplier of 32, so a single notch
/// from 1× reaches the camera's ceiling and no further.
const MAX_ZOOM_STEP_PERCENT: f64 = 3_100.0;

/// The resolved configuration: every value validated, every missing key on its default.
#[derive(Debug, Clone, PartialEq)]
pub struct Config {
    /// The scale multiplier one wheel notch applies (÷ when zooming out). The file's
    /// `zoomStep` is this as a percent; [`multiplier_of`] is the conversion.
    pub zoom_step: f64,
    /// How long one notch's zoom glide takes, in ms. `0` lands it at once.
    pub zoom_duration: i64,
    /// The grid's rotation in degrees, 1 to 89.
    pub grid_angle: f64,
    /// The key held to hand an item to its content.
    pub interact_modifier: Modifier,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            zoom_step: default_zoom_step(),
            zoom_duration: DEFAULT_ZOOM_DURATION,
            grid_angle: DEFAULT_GRID_ANGLE,
            interact_modifier: Modifier::Alt,
        }
    }
}

impl Config {
    /// The JSON for the inline script the document carries: an object with the four keys,
    /// each named exactly as the front end's `CONFIG` names it. Built by hand rather than
    /// through serde so `<` is escaped in every string position: a path or a modifier name
    /// that contained `</script>` would otherwise end the tag early and run as markup.
    #[must_use]
    pub fn script_json(&self) -> String {
        format!(
            "{{\"zoomStep\":{step},\"zoomDuration\":{duration},\"gridAngle\":{angle},\"interactModifier\":\"{modifier}\"}}",
            step = self.zoom_step,
            duration = self.zoom_duration,
            angle = self.grid_angle,
            modifier = self.interact_modifier.as_str(),
        )
    }

    /// The path the file is read from under the user's configuration directory, or `None`
    /// when the platform has no such directory (no home, no `XDG_CONFIG_HOME`).
    #[must_use]
    pub fn file_path() -> Option<PathBuf> {
        dirs::config_dir().map(|dir| dir.join(FILE_DIR).join(FILE_NAME))
    }
}

/// One thing wrong with the file, in the user's words: names the path, and the key when
/// the trouble is one key's. Printed once at startup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigWarning(pub String);

impl std::fmt::Display for ConfigWarning {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// The file as read: the resolved values and one warning per thing wrong with the file.
#[derive(Debug, Default, PartialEq)]
pub struct Loaded {
    /// The configuration to serve.
    pub config: Config,
    /// Empty when the file is absent or clean.
    pub warnings: Vec<ConfigWarning>,
}

/// Read and validate the file at `path`. A missing file is the defaults, and the file is
/// then WRITTEN with them (see [`DEFAULT_FILE`]) so the user has one to edit; a write that
/// fails is a warning, never a refusal to start. A file that exists but cannot be read or
/// parsed is the defaults and one warning; a file that parses is read key by key.
///
/// This blocks on the filesystem: call it at startup before the runtime exists, or inside
/// `spawn_blocking`.
#[must_use]
pub fn load_blocking(path: Option<&Path>) -> Loaded {
    let Some(path) = path else {
        return Loaded::default();
    };
    // "Is there a file?" is asked of the metadata, not inferred from the read's error kind:
    // with a FILE where the folder should be, the read fails with `NotADirectory` rather
    // than `NotFound`, and that state has no file just as surely as a missing path does.
    if std::fs::metadata(path).is_err() {
        return Loaded {
            config: Config::default(),
            warnings: write_default_blocking(path),
        };
    }
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) => {
            return Loaded {
                config: Config::default(),
                warnings: vec![ConfigWarning(format!(
                    "{path}: not read ({error}); using defaults",
                    path = path.display()
                ))],
            };
        }
    };
    parse(&text, &path.display().to_string())
}

/// Write the default file at `path`, making its folder. The one door: the file is created
/// with `create_new`, so a file that appeared between the read and this write is left alone
/// rather than clobbered, and that race is not a warning — the file the user has is the one
/// they wanted. A write that fails for any other reason is one warning naming the path;
/// the server starts on the defaults either way.
fn write_default_blocking(path: &Path) -> Vec<ConfigWarning> {
    let attempt = write_default(path);
    match attempt {
        Ok(()) => {
            tracing::info!(
                path = %path.display(),
                "no configuration file; wrote one with the defaults"
            );
            Vec::new()
        }
        Err(Written::AlreadyThere) => Vec::new(),
        Err(Written::Failed(error)) => {
            vec![ConfigWarning(format!(
                "{path}: could not be written with the defaults ({error}); using defaults",
                path = path.display()
            ))]
        }
    }
}

/// Why writing the default file did not happen.
enum Written {
    /// A file was already there; nothing was written and nothing is wrong.
    AlreadyThere,
    /// The folder could not be made or the file could not be written.
    Failed(std::io::Error),
}

/// The write itself, as a `Result` a test can match on: the folder is made recursively, then
/// the file is created new. `NotFound` from the create means the folder vanished under us
/// (a concurrent cleanup); it is reported as a plain failure.
fn write_default(path: &Path) -> Result<(), Written> {
    let folder = path
        .parent()
        .ok_or_else(|| Written::Failed(std::io::Error::other("the path has no folder")))?;
    std::fs::create_dir_all(folder).map_err(Written::Failed)?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    match options.open(path) {
        Ok(mut file) => {
            use std::io::Write as _;
            file.write_all(DEFAULT_FILE.as_bytes())
                .and_then(|()| file.sync_all())
                .map_err(Written::Failed)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            Err(Written::AlreadyThere)
        }
        Err(error) => Err(Written::Failed(error)),
    }
}

/// Parse the file's text against the defaults. Pure, so every malformed shape is a test
/// with a string. `path` is only for the warnings' wording.
#[must_use]
pub fn parse(text: &str, path: &str) -> Loaded {
    let mut loaded = Loaded::default();
    let root: toml::Table = match toml::from_str(text) {
        Ok(table) => table,
        Err(error) => {
            loaded.warnings.push(ConfigWarning(format!(
                "{path}: not TOML ({error}); using defaults"
            )));
            return loaded;
        }
    };
    let defaults = Config::default();
    let read = &mut loaded.config;
    read.zoom_step = read_zoom_step(
        root.get("zoomStep"),
        defaults.zoom_step,
        path,
        &mut loaded.warnings,
    );
    read.zoom_duration = read_zoom_duration(
        root.get("zoomDuration"),
        defaults.zoom_duration,
        path,
        &mut loaded.warnings,
    );
    read.grid_angle = read_grid_angle(
        root.get("gridAngle"),
        defaults.grid_angle,
        path,
        &mut loaded.warnings,
    );
    read.interact_modifier = read_modifier(
        root.get("interactModifier"),
        defaults.interact_modifier,
        path,
        &mut loaded.warnings,
    );
    loaded
}

/// The value as a finite float: a TOML float, or an integer widened. Anything else is none.
fn as_float(value: &Value) -> Option<f64> {
    match value {
        Value::Float(n) => Some(*n),
        Value::Integer(n) => Some(*n as f64),
        _ => None,
    }
    .filter(|n| n.is_finite())
}

/// A warning that `key` was not accepted, saying what it needs instead.
fn bad(path: &str, key: &str, need: &str) -> ConfigWarning {
    ConfigWarning(format!("{path}: {key} {need}; using the default"))
}

/// `zoomStep`: the percent one notch zooms by, from a tenth of a percent to 3100. The
/// multiplier to serve: the file's when it is one, else the default with a warning. An
/// absent key is the default, silently.
fn read_zoom_step(
    value: Option<&Value>,
    default: f64,
    path: &str,
    warnings: &mut Vec<ConfigWarning>,
) -> f64 {
    let Some(value) = value else {
        return default;
    };
    match as_float(value)
        .filter(|n| (MIN_ZOOM_STEP_PERCENT..=MAX_ZOOM_STEP_PERCENT).contains(n))
        .map(multiplier_of)
    {
        Some(step) => step,
        None => {
            warnings.push(bad(
                path,
                "zoomStep",
                "must be a percentage from 0.1 to 3100 (16.18 is the default; smaller zooms less)",
            ));
            default
        }
    }
}

/// `zoomDuration`: an integer from 0 to 5000 ms. As [`read_zoom_step`] returns it.
fn read_zoom_duration(
    value: Option<&Value>,
    default: i64,
    path: &str,
    warnings: &mut Vec<ConfigWarning>,
) -> i64 {
    let Some(value) = value else {
        return default;
    };
    match value
        .as_integer()
        .filter(|n| (MIN_ZOOM_DURATION..=MAX_ZOOM_DURATION).contains(n))
    {
        Some(duration) => duration,
        None => {
            warnings.push(bad(
                path,
                "zoomDuration",
                "must be a whole number of milliseconds from 0 to 5000",
            ));
            default
        }
    }
}

/// `gridAngle`: a number from 1 to 89 degrees. As [`read_zoom_step`] returns it.
fn read_grid_angle(
    value: Option<&Value>,
    default: f64,
    path: &str,
    warnings: &mut Vec<ConfigWarning>,
) -> f64 {
    let Some(value) = value else {
        return default;
    };
    match as_float(value).filter(|n| (MIN_GRID_ANGLE..=MAX_GRID_ANGLE).contains(n)) {
        Some(angle) => angle,
        None => {
            warnings.push(bad(path, "gridAngle", "must be a number from 1 to 89"));
            default
        }
    }
}

/// `interactModifier`: one of `alt`, `ctrl`, `shift`, `meta`. As [`read_zoom_step`] returns it.
fn read_modifier(
    value: Option<&Value>,
    default: Modifier,
    path: &str,
    warnings: &mut Vec<ConfigWarning>,
) -> Modifier {
    let Some(value) = value else {
        return default;
    };
    match value.as_str().and_then(Modifier::parse) {
        Some(modifier) => modifier,
        None => {
            warnings.push(bad(
                path,
                "interactModifier",
                "must be one of: alt, ctrl, shift, meta",
            ));
            default
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]
    #![allow(
        clippy::indexing_slicing,
        reason = "a test reads the one warning it arranged for by position; an out-of-range index is the failure it is looking for"
    )]

    use super::{
        Config, ConfigWarning, DEFAULT_FILE, Loaded, Modifier, default_zoom_step,
        default_zoom_step_percent, load_blocking, multiplier_of, parse, percent_of,
    };

    const PATH: &str = "/home/u/.config/pinboard/pinboard.toml";

    /// The warnings' text, in order.
    fn texts(loaded: &Loaded) -> Vec<&str> {
        loaded.warnings.iter().map(|w| w.0.as_str()).collect()
    }

    /// The one warning a test arranged for. Fails the test when there is not exactly one.
    fn the_warning(loaded: &Loaded) -> &str {
        let warnings = texts(loaded);
        assert_eq!(
            warnings.len(),
            1,
            "expected exactly one warning: {warnings:?}"
        );
        warnings[0]
    }

    #[rstest::rstest]
    fn the_defaults_are_todays_constants() {
        // Given no file.
        // When the configuration is the default.
        let config = Config::default();

        // Then each value is what the front end shipped before the file existed.
        let step = default_zoom_step();
        assert!((config.zoom_step - step).abs() < f64::EPSILON);
        assert_eq!(config.zoom_duration, 150);
        assert_eq!(config.grid_angle, 35.0);
        assert_eq!(config.interact_modifier, Modifier::Alt);
    }

    #[rstest::rstest]
    fn the_default_zoom_step_is_exactly_the_old_per_notch_amount() {
        // Given the old maths: exp(deltaY * 0.0015) at one notch of 100.
        let old = (100_f64 * 0.0015_f64).exp();

        // When the default step is compared to it.
        let step = default_zoom_step();

        // Then they are equal to the last bit, so no test that pins the settled camera moves.
        assert_eq!(step, old);
    }

    #[rstest::rstest]
    fn every_key_loads_from_the_file() {
        // Given a file naming all four keys.
        let text =
            "zoomStep = 100\nzoomDuration = 400\ngridAngle = 55\ninteractModifier = \"ctrl\"\n";

        // When it is parsed.
        let loaded = parse(text, PATH);

        // Then each value is the file's, with no warning.
        assert_eq!(loaded.config.zoom_step, 2.0);
        assert_eq!(loaded.config.zoom_duration, 400);
        assert_eq!(loaded.config.grid_angle, 55.0);
        assert_eq!(loaded.config.interact_modifier, Modifier::Ctrl);
        assert_eq!(loaded.warnings, Vec::new(), "{loaded:?}");
    }

    #[rstest::rstest]
    fn a_missing_key_keeps_its_default_beside_a_present_one() {
        // Given a file with only zoomDuration.
        // When it is parsed.
        let loaded = parse("zoomDuration = 0\n", PATH);

        // Then that key is the file's and the other three are the defaults.
        assert_eq!(loaded.config.zoom_duration, 0);
        assert_eq!(loaded.config.zoom_step, Config::default().zoom_step);
        assert_eq!(loaded.config.grid_angle, 35.0);
        assert_eq!(loaded.config.interact_modifier, Modifier::Alt);
    }

    #[rstest::rstest]
    fn an_unknown_key_is_ignored_without_a_warning() {
        // Given a file with a key the server does not read.
        // When it is parsed.
        let loaded = parse("palette = [\"#fff\"]\n", PATH);

        // Then nothing is wrong and the defaults stand.
        assert_eq!(loaded.warnings, Vec::new(), "{loaded:?}");
        assert_eq!(loaded.config, Config::default());
    }

    #[rstest::rstest]
    fn an_empty_file_is_the_defaults() {
        // Given an empty file.
        // When it is parsed.
        let loaded = parse("", PATH);

        // Then it is the defaults, with no warning.
        assert_eq!(loaded.config, Config::default());
        assert_eq!(loaded.warnings, Vec::new(), "{loaded:?}");
    }

    #[rstest::rstest]
    fn a_malformed_file_is_the_defaults_with_one_warning_naming_the_path() {
        // Given text that is not TOML.
        // When it is parsed.
        let loaded = parse("zoomStep = [1,\n", PATH);

        // Then every value is the default and one warning names the file.
        assert_eq!(loaded.config, Config::default());
        let warning = the_warning(&loaded);
        assert!(warning.starts_with(PATH), "{warning}");
        assert!(warning.contains("not TOML"), "{warning}");
    }

    #[rstest::rstest]
    fn a_file_whose_root_is_an_array_is_the_defaults_with_one_warning() {
        // Given a file whose top level is not a table.
        // When it is parsed.
        let loaded = parse("[1, 2]\n", PATH);

        // Then it is refused as a whole, in one warning.
        assert_eq!(loaded.config, Config::default());
        assert_eq!(texts(&loaded).len(), 1);
    }

    #[rstest::rstest]
    #[case::a_string("zoomStep = \"16\"")]
    #[case::zero("zoomStep = 0")]
    #[case::negative("zoomStep = -5")]
    #[case::below_the_floor("zoomStep = 0.05")]
    #[case::above_the_ceiling("zoomStep = 3100.5")]
    #[case::not_a_number("zoomStep = nan")]
    #[case::infinite("zoomStep = inf")]
    fn a_bad_zoom_step_is_the_default_with_one_warning(#[case] line: &str) {
        // Given a zoomStep that is not a usable percentage.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then the default stands and the warning names the key and the file.
        assert_eq!(loaded.config.zoom_step, default_zoom_step());
        let warning = the_warning(&loaded);
        assert!(warning.starts_with(PATH), "{warning}");
        assert!(warning.contains("zoomStep"), "{warning}");
    }

    #[rstest::rstest]
    #[case::at_the_floor("zoomStep = 0.1", 1.001)]
    #[case::a_gentle_notch("zoomStep = 5", 1.05)]
    #[case::a_tenth_of_the_default("zoomStep = 1.618_342_427_282_83", 1.016_183_424_272_828_3)]
    #[case::an_integer("zoomStep = 16", 1.16)]
    #[case::doubling("zoomStep = 100", 2.0)]
    #[case::at_the_ceiling("zoomStep = 3100", 32.0)]
    fn a_zoom_step_across_the_range_is_accepted(#[case] line: &str, #[case] expected: f64) {
        // Given a zoomStep somewhere in the accepted range, floor to ceiling.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then it is used as its multiplier, with no warning.
        assert!((loaded.config.zoom_step - expected).abs() < 1e-12);
        assert_eq!(loaded.warnings, Vec::new(), "{loaded:?}");
    }

    #[rstest::rstest]
    fn the_default_as_a_percent_converts_back_to_the_default_multiplier() {
        // Given the default expressed the way the file writes it.
        let percent = default_zoom_step_percent();

        // When it is converted to the multiplier.
        let step = multiplier_of(percent);

        // Then it is the default multiplier to the last bit, so a first start's written
        // file — which holds this percent — changes nothing on the next start.
        assert_eq!(step.to_bits(), default_zoom_step().to_bits());
    }

    #[rstest::rstest]
    fn percent_and_multiplier_are_each_other_s_inverse() {
        // Given a multiplier.
        let step = 1.25;

        // When it is written as a percent and read back as a multiplier.
        let back = multiplier_of(percent_of(step));

        // Then it is the same multiplier, to within one rounding.
        assert!((back - step).abs() < 1e-15);
    }

    #[rstest::rstest]
    #[case::a_float("zoomDuration = 150.5")]
    #[case::negative("zoomDuration = -1")]
    #[case::too_long("zoomDuration = 5001")]
    #[case::a_string("zoomDuration = \"150\"")]
    fn a_bad_zoom_duration_is_the_default_with_one_warning(#[case] line: &str) {
        // Given a zoomDuration that is not a usable number of milliseconds.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then the default stands and the warning names the key and the file.
        assert_eq!(loaded.config.zoom_duration, 150);
        let warning = the_warning(&loaded);
        assert!(warning.starts_with(PATH), "{warning}");
        assert!(warning.contains("zoomDuration"), "{warning}");
    }

    #[rstest::rstest]
    #[case::zero_lands_at_once("zoomDuration = 0", 0)]
    #[case::the_longest("zoomDuration = 5000", 5000)]
    fn a_zoom_duration_on_the_edges_is_accepted(#[case] line: &str, #[case] expected: i64) {
        // Given a zoomDuration at either end of the accepted range.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then it is used, with no warning.
        assert_eq!(loaded.config.zoom_duration, expected);
        assert_eq!(loaded.warnings, Vec::new(), "{loaded:?}");
    }

    #[rstest::rstest]
    #[case::zero("gridAngle = 0")]
    #[case::ninety("gridAngle = 90")]
    #[case::negative("gridAngle = -10")]
    #[case::a_string("gridAngle = \"35\"")]
    fn a_bad_grid_angle_is_the_default_with_one_warning(#[case] line: &str) {
        // Given a gridAngle outside 1 to 89.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then the default stands and the warning names the key and the file.
        assert_eq!(loaded.config.grid_angle, 35.0);
        let warning = the_warning(&loaded);
        assert!(warning.starts_with(PATH), "{warning}");
        assert!(warning.contains("gridAngle"), "{warning}");
    }

    #[rstest::rstest]
    #[case::one("gridAngle = 1", 1.0)]
    #[case::eighty_nine("gridAngle = 89", 89.0)]
    #[case::fractional("gridAngle = 45.5", 45.5)]
    fn a_grid_angle_on_the_edges_is_accepted(#[case] line: &str, #[case] expected: f64) {
        // Given a gridAngle at either end of the accepted range, or between.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then it is used, with no warning.
        assert_eq!(loaded.config.grid_angle, expected);
        assert_eq!(loaded.warnings, Vec::new(), "{loaded:?}");
    }

    #[rstest::rstest]
    #[case::a_typo("interactModifier = \"control\"")]
    #[case::capitalised("interactModifier = \"Alt\"")]
    #[case::a_number("interactModifier = 1")]
    fn a_bad_modifier_is_the_default_with_one_warning(#[case] line: &str) {
        // Given an interactModifier that is not one of the four words.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then the default stands and the warning names the key, the file and the choices.
        assert_eq!(loaded.config.interact_modifier, Modifier::Alt);
        let warning = the_warning(&loaded);
        assert!(warning.starts_with(PATH), "{warning}");
        assert!(warning.contains("interactModifier"), "{warning}");
        assert!(warning.contains("alt, ctrl, shift, meta"), "{warning}");
    }

    #[rstest::rstest]
    #[case::alt("interactModifier = \"alt\"", Modifier::Alt)]
    #[case::ctrl("interactModifier = \"ctrl\"", Modifier::Ctrl)]
    #[case::shift("interactModifier = \"shift\"", Modifier::Shift)]
    #[case::meta("interactModifier = \"meta\"", Modifier::Meta)]
    fn each_modifier_word_is_accepted(#[case] line: &str, #[case] expected: Modifier) {
        // Given an interactModifier naming one of the four keys.
        // When it is parsed.
        let loaded = parse(line, PATH);

        // Then it is the one named, with no warning.
        assert_eq!(loaded.config.interact_modifier, expected);
        assert_eq!(loaded.warnings, Vec::new(), "{loaded:?}");
    }

    #[rstest::rstest]
    fn one_bad_key_leaves_the_good_ones_applied() {
        // Given a file with three good keys and one bad.
        let text =
            "zoomStep = 100\nzoomDuration = \"x\"\ngridAngle = 55\ninteractModifier = \"meta\"\n";

        // When it is parsed.
        let loaded = parse(text, PATH);

        // Then the three apply, the bad one is its default, and there is one warning.
        assert_eq!(loaded.config.zoom_step, 2.0);
        assert_eq!(loaded.config.zoom_duration, 150);
        assert_eq!(loaded.config.grid_angle, 55.0);
        assert_eq!(loaded.config.interact_modifier, Modifier::Meta);
        let warning = the_warning(&loaded);
        assert!(warning.contains("zoomDuration"), "{warning}");
    }

    #[rstest::rstest]
    fn every_bad_key_gets_its_own_warning() {
        // Given a file whose four keys are all bad.
        let text = "zoomStep = 0\nzoomDuration = -1\ngridAngle = 0\ninteractModifier = \"x\"\n";

        // When it is parsed.
        let loaded = parse(text, PATH);

        // Then there are four warnings, one per key, and the defaults stand.
        assert_eq!(loaded.config, Config::default());
        let warnings = texts(&loaded);
        assert_eq!(warnings.len(), 4);
        for key in ["zoomStep", "zoomDuration", "gridAngle", "interactModifier"] {
            assert!(
                warnings.iter().any(|w| w.contains(key)),
                "no warning for {key}: {warnings:?}"
            );
        }
    }

    #[rstest::rstest]
    fn the_script_json_names_the_keys_as_the_front_end_does() {
        // Given a configuration with values that differ from the defaults.
        let config = Config {
            zoom_step: 2.0,
            zoom_duration: 400,
            grid_angle: 55.5,
            interact_modifier: Modifier::Ctrl,
        };

        // When the script body is written.
        let json = config.script_json();

        // Then it is the object the front end reads, with the four camelCase keys.
        let value: serde_json::Value = serde_json::from_str(&json).expect("valid JSON");
        assert_eq!(value["zoomStep"], 2.0);
        assert_eq!(value["zoomDuration"], 400);
        assert_eq!(value["gridAngle"], 55.5);
        assert_eq!(value["interactModifier"], "ctrl");
    }

    #[rstest::rstest]
    fn the_script_json_of_the_defaults_round_trips_the_step_to_the_last_bit() {
        // Given the default configuration.
        // When the script body is written and read back as JSON.
        let json = Config::default().script_json();
        let value: serde_json::Value = serde_json::from_str(&json).expect("valid JSON");

        // Then the step survives the round trip exactly, as the front end needs it to.
        assert_eq!(
            value["zoomStep"].as_f64(),
            Some(Config::default().zoom_step)
        );
    }

    #[rstest::rstest]
    fn the_script_json_holds_only_the_four_validated_words() {
        // Given the default configuration.
        // When the script body is written.
        let json = Config::default().script_json();

        // Then nothing in it can end the tag: no angle bracket, no slash.
        assert!(!json.contains('<'), "{json}");
        assert!(!json.contains('/'), "{json}");
    }

    #[rstest::rstest]
    fn no_file_is_the_defaults_and_no_warning_and_one_is_written() {
        // Given a path whose file — and folder — do not exist.
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("pinboard").join("pinboard.toml");

        // When the file is loaded.
        let loaded = load_blocking(Some(&path));

        // Then it is the defaults, with no warning, and the file is now on disk.
        assert_eq!(loaded, Loaded::default());
        assert_eq!(
            std::fs::read_to_string(&path).expect("the file was written"),
            DEFAULT_FILE
        );
    }

    #[rstest::rstest]
    fn the_written_file_parses_back_to_the_defaults() {
        // Given the file as written on a first start.
        // When it is parsed.
        let loaded = parse(DEFAULT_FILE, PATH);

        // Then every key is its default and nothing is warned: the template and the
        // defaults cannot have drifted apart.
        assert_eq!(loaded, Loaded::default());
    }

    #[rstest::rstest]
    fn the_written_file_s_step_literal_is_the_default_to_the_last_bit() {
        // Given the template's zoomStep, read as the TOML percent it is written as and
        // converted the way the server converts it.
        let written = parse(DEFAULT_FILE, PATH).config.zoom_step;

        // When compared to the computed default.
        let computed = default_zoom_step();

        // Then they are the same f64: the percent in the file converts back to the default
        // exactly, so a first start's written file changes nothing on the next start.
        assert_eq!(written.to_bits(), computed.to_bits());
    }

    #[rstest::rstest]
    fn an_existing_file_is_never_overwritten() {
        // Given a file the user wrote, with a value of their own.
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("pinboard.toml");
        std::fs::write(&path, "zoomStep = 50\n").expect("write");
        let before = std::fs::metadata(&path)
            .expect("stat")
            .modified()
            .expect("mtime");

        // When the file is loaded.
        let loaded = load_blocking(Some(&path));

        // Then the user's value is used and the file on disk is byte-for-byte what they wrote.
        assert_eq!(loaded.config.zoom_step, 1.5);
        assert_eq!(
            std::fs::read_to_string(&path).expect("read"),
            "zoomStep = 50\n"
        );
        let after = std::fs::metadata(&path)
            .expect("stat")
            .modified()
            .expect("mtime");
        assert_eq!(before, after, "the file was rewritten");
    }

    #[rstest::rstest]
    fn an_empty_existing_file_is_left_empty() {
        // Given an empty file: touched, but never filled in.
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("pinboard.toml");
        std::fs::write(&path, "").expect("write");

        // When the file is loaded.
        let loaded = load_blocking(Some(&path));

        // Then it is the defaults, silently, and the file is still empty — an empty file is
        // the user's choice, not a missing one.
        assert_eq!(loaded, Loaded::default());
        assert_eq!(std::fs::read_to_string(&path).expect("read"), "");
    }

    #[rstest::rstest]
    fn a_file_that_cannot_be_written_is_the_defaults_with_one_warning() {
        // Given a path under a FILE: its folder cannot be made, so the file cannot be written.
        let dir = tempfile::tempdir().expect("tempdir");
        let blocker = dir.path().join("blocker");
        std::fs::write(&blocker, b"").expect("write");
        let path = blocker.join("pinboard").join("pinboard.toml");

        // When the file is loaded.
        let loaded = load_blocking(Some(&path));

        // Then it is the defaults and one warning names the path and says it was not written.
        assert_eq!(loaded.config, Config::default());
        let warning = the_warning(&loaded);
        assert!(
            warning.starts_with(&path.display().to_string()),
            "{warning}"
        );
        assert!(warning.contains("could not be written"), "{warning}");
    }

    #[rstest::rstest]
    fn no_config_directory_is_the_defaults_and_no_warning() {
        // Given no path at all, the platform's answer when it has no config directory.
        // When the file is loaded.
        let loaded = load_blocking(None);

        // Then it is the defaults, silently.
        assert_eq!(loaded, Loaded::default());
    }

    #[rstest::rstest]
    fn an_unreadable_file_is_the_defaults_with_one_warning_naming_the_path() {
        // Given a path that is a directory, which cannot be read as a file.
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("pinboard.toml");
        std::fs::create_dir_all(path.join("inside")).expect("mkdir");

        // When the file is loaded.
        let loaded = load_blocking(Some(&path));

        // Then it is the defaults and one warning names the path.
        assert_eq!(loaded.config, Config::default());
        let warning = the_warning(&loaded);
        assert!(
            warning.starts_with(&path.display().to_string()),
            "{warning}"
        );
        assert!(warning.contains("not read"), "{warning}");
    }

    #[rstest::rstest]
    fn a_file_on_disk_loads_its_values_and_names_its_path_in_a_warning() {
        // Given a file with one good key and one bad.
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("pinboard.toml");
        std::fs::write(&path, "zoomStep = 50\nzoomDuration = -5\n").expect("write");

        // When the file is loaded.
        let loaded = load_blocking(Some(&path));

        // Then the good key applies and the warning names the real path and the bad key.
        assert_eq!(loaded.config.zoom_step, 1.5);
        assert_eq!(
            loaded.warnings,
            vec![ConfigWarning(format!(
                "{}: zoomDuration must be a whole number of milliseconds from 0 to 5000; using the default",
                path.display()
            ))]
        );
    }
}
