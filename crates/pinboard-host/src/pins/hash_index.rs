//! pool-body: every fn here runs inside spawn_blocking, reached through `pins.rs`.
//!
//! The hash index: `pins/.hashes.json`, the de-dupe lookup's cache.
//!
//! Without it, every lookup read and hashed every file in the show — a new file is always a
//! miss, so the scan never stopped early — which was seconds per gigabyte on the request
//! path. With it, a lookup opens the index, compares each file's `size` and `mtime` against
//! its entry, and hashes only the files that changed. An untouched file is never read again.
//!
//! It is a cache, never the source of truth. A user can edit, replace or delete a file in
//! `pins/` outside pinboard, so every entry carries the `size` and `mtime` it was hashed
//! under and a mismatch re-hashes that one file. A missing or corrupt index costs one full
//! scan and a rewrite, and is never an error the client sees.
//!
//! Users are serialised by one process-wide lock: handlers run in parallel, and two
//! load-scan-write sequences over one file would lose each other's entries.

use std::collections::BTreeMap;
use std::io::Write as _;

use std::sync::{LazyLock, Mutex, PoisonError};

use marked_path::{Absolute, MarkedPathAccess as _, MarkedPathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::relative;
use crate::Project;

/// The one lock every index user holds for its whole load-scan-write sequence.
static INDEX_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

/// Take the index lock. A poisoned lock means a user panicked mid-sequence; the index on
/// disk is either the old one or not yet written, so carrying on is safe — the same
/// reasoning the capture's `Jobs` table applies to its own lock.
fn lock_index() -> std::sync::MutexGuard<'static, ()> {
    INDEX_LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The index file: one entry per pin, keyed by its name under `pins/`, sorted so
/// the file is byte-stable across rewrites.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Index {
    /// The entries, by file name.
    #[serde(flatten)]
    pub entries: BTreeMap<String, Entry>,
}

/// What one file was hashed under. `size` and `mtime` are the validity check: a file whose
/// either differs from its entry is re-hashed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    /// The sha256 of the file's bytes, lowercase hex.
    pub hash: String,
    /// The file's length in bytes when it was hashed.
    pub size: u64,
    /// The file's modification time when it was hashed, as exact seconds and nanoseconds
    /// since the epoch — never a float, so no precision is lost across a rewrite.
    pub mtime: Stamp,
}

/// A `SystemTime` as `(secs, nanos)` since `UNIX_EPOCH`, exact.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Stamp {
    /// Whole seconds since the epoch.
    pub secs: u64,
    /// The nanosecond part, always `< 1_000_000_000`.
    pub nanos: u32,
}

impl Stamp {
    /// The stamp of a metadata's modification time. `None` when the platform reports none,
    /// or reports a time before the epoch — such a file is re-hashed every time.
    pub fn of(modified: SystemTime) -> Option<Self> {
        modified.duration_since(UNIX_EPOCH).ok().map(|d| Self {
            secs: d.as_secs(),
            nanos: d.subsec_nanos(),
        })
    }
}

/// Read the index from disk. A missing file is an empty index; an unreadable or malformed
/// one is too — the caller is told it was `dirty` so the first scan rewrites it.
pub fn load(project: &Project) -> (Index, bool) {
    let path = project.hash_index();
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // A first lookup in a project, or a deleted cache: the scan that follows
            // hashes everything once and writes it. Worth a line — it explains why the
            // first de-dupe lookup of a session is the slow one.
            tracing::debug!("no hash index yet; this lookup hashes every file in pins/");
            return (Index::default(), true);
        }
        Err(error) => {
            tracing::debug!(%error, path = %path, "hash index unreadable; rebuilding");
            return (Index::default(), true);
        }
    };
    match serde_json::from_str::<Index>(&text) {
        Ok(index) => (index, false),
        Err(error) => {
            // One line, at debug: the index is a cache, and the next scan repairs it.
            tracing::debug!(%error, path = %path, "hash index unreadable; rebuilding");
            (Index::default(), true)
        }
    }
}

/// Write the index atomically: a temp file beside it, then a rename, so a crash never
/// leaves a half-written index. A failure to write is silent at debug for the same reason
/// — the next lookup re-hashes whatever the failed write would have recorded.
pub fn save(project: &Project, index: &Index) {
    let path = project.hash_index();
    let written = serde_json::to_string_pretty(index)
        .map_err(|e| e.to_string())
        .and_then(|text| write_renamed(&path, text.as_bytes()));
    if let Err(error) = written {
        tracing::debug!(%error, path = %path, "hash index not written");
    }
}

/// `std::fs::write` + rename through a temp file in the same directory.
fn write_renamed(path: &MarkedPathBuf<Absolute>, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or_else(|| "no parent".to_owned())?;
    let mut tmp = tempfile::Builder::new()
        .prefix(".hashes.")
        .suffix(".tmp")
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    // `persist` hands back the file it moved; the index needs nothing from it.
    tmp.persist(path.as_path())
        .map(|_file| ())
        .map_err(|e| e.error.to_string())
}

/// The entry for a file just written: its hash from the bytes in memory, its `size` and
/// `mtime` read back from disk, since a filesystem may round the latter.
pub fn entry_for(path: &MarkedPathBuf<Absolute>, data: &[u8]) -> Option<(String, Entry)> {
    let meta = std::fs::metadata(path).ok()?;
    let stamp = Stamp::of(meta.modified().ok()?)?;
    let name = path.file_name()?.to_string_lossy().into_owned();
    Some((
        name,
        Entry {
            hash: format!("{:x}", Sha256::digest(data)),
            size: meta.len(),
            mtime: stamp,
        },
    ))
}

/// Record `entry` under `name` and write the index back. Used by the writers, so a file
/// just landed is a cache hit on the very next lookup without ever being re-read.
pub fn record(project: &Project, name: &str, entry: Entry) {
    let _guard = lock_index();
    let (mut index, _dirty) = load(project);
    index.entries.insert(name.to_owned(), entry);
    save(project, &index);
}

/// `pins/<name>` for the first file under `pins/` whose sha256 is `digest`, consulting
/// the index and re-hashing only what changed. Skips dot-prefixed names — the index itself
/// and the writers' temp files — and symlinks and anything not a regular file inside
/// `pins/`. Never fails for the caller: an unreadable `pins/` is a miss.
pub fn find_by_hash(project: &Project, digest: &str) -> Option<String> {
    let _guard = lock_index();
    let (mut index, mut dirty) = load(project);
    let names = pin_names(project)?;
    let mut seen = Vec::with_capacity(names.len());
    let found = scan(project, digest, &names, &mut index, &mut dirty, &mut seen);
    // The prune is persisted on its own, not only when an entry changed: a file deleted
    // with nothing else touched leaves the index otherwise identical, and its stale entry
    // must still go.
    drop_missing(&mut index, &seen);
    if dirty {
        tracing::debug!(
            files = seen.len(),
            indexed = index.entries.len(),
            "hash index changed; writing it back",
        );
    }
    save(project, &index);
    found
}

/// The regular files directly under `pins/` by sorted path. `None` when the folder cannot
/// be read, which the caller treats as a miss.
fn pin_names(project: &Project) -> Option<Vec<MarkedPathBuf<Absolute>>> {
    let pins = project.pins();
    let names = std::fs::read_dir(&pins).ok()?;
    let mut paths: Vec<MarkedPathBuf<Absolute>> = names
        .flatten()
        .filter(|e| !is_dotfile(&e.file_name()))
        .filter_map(|e| MarkedPathBuf::<Absolute>::new(e.path()).ok())
        .collect();
    paths.sort();
    Some(paths)
}

/// A name starting with `.`: the index, a temp file, an editor's swap file. Not a pin.
fn is_dotfile(name: &std::ffi::OsStr) -> bool {
    name.to_str().is_some_and(|n| n.starts_with('.'))
}

/// Walk `names` in order, taking each file's hash from the index when its `size` and
/// `mtime` still match and hashing it otherwise. Stops at the first match — the same early
/// exit the full scan had. Marks `dirty` when an entry was added or changed, and records
/// every visited name in `seen` so stale entries can be dropped afterwards.
fn scan(
    project: &Project,
    digest: &str,
    names: &[MarkedPathBuf<Absolute>],
    index: &mut Index,
    dirty: &mut bool,
    seen: &mut Vec<String>,
) -> Option<String> {
    for path in names {
        let Some(name) = file_name(path) else {
            continue;
        };
        let Some(meta) = regular_inside(project, path) else {
            continue;
        };
        seen.push(name.clone());
        let hash = hash_of(path, &name, &meta, index, dirty);
        if hash.is_some_and(|h| h == digest) {
            return Some(relative(project, path));
        }
    }
    None
}

/// The file's sha256 hex: from the index when its stamp still matches, else freshly
/// computed and recorded. `None` when the file cannot be read or carries no usable mtime —
/// such a file is skipped, exactly as the full scan skipped an unreadable one.
fn hash_of(
    path: &MarkedPathBuf<Absolute>,
    name: &str,
    meta: &std::fs::Metadata,
    index: &mut Index,
    dirty: &mut bool,
) -> Option<String> {
    let stamp = Stamp::of(meta.modified().ok()?)?;
    if let Some(entry) = index.entries.get(name)
        && entry.size == meta.len()
        && entry.mtime == stamp
    {
        // Trace: a hit per file is the common case, and a dozen lines per lookup would
        // bury the one that had to read.
        tracing::trace!(name, "hash from index");
        return Some(entry.hash.clone());
    }
    // The slow path — this is the read that costs. Debug, with the size, so a slow
    // lookup's log shows exactly which file was hashed and why it was not cached.
    let indexed = index.entries.contains_key(name);
    let before = std::time::Instant::now();
    let data = std::fs::read(path).ok()?;
    let entry = Entry {
        hash: format!("{:x}", Sha256::digest(&data)),
        size: meta.len(),
        mtime: stamp,
    };
    let hash = entry.hash.clone();
    index.entries.insert(name.to_owned(), entry);
    *dirty = true;
    tracing::debug!(
        name,
        bytes = meta.len(),
        reason = if indexed {
            "size or mtime changed"
        } else {
            "new to the index"
        },
        elapsed_ms = before.elapsed().as_millis() as u64,
        "file hashed",
    );
    Some(hash)
}

/// The metadata of a regular file that is inside `pins/`. A symlink is refused on its own
/// metadata, and a path whose canonical form leaves `pins/` on its target's: a linked pin
/// is a file shared with somewhere else, so it is never a de-dupe candidate.
fn regular_inside(project: &Project, path: &MarkedPathBuf<Absolute>) -> Option<std::fs::Metadata> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let canonical = std::fs::canonicalize(path).ok()?;
    if !canonical.starts_with(project.pins().as_path()) {
        return None;
    }
    Some(meta)
}

/// Drop every entry whose file was not seen in a full scan — a file deleted or renamed
/// outside pinboard.
fn drop_missing(index: &mut Index, seen: &[String]) {
    index
        .entries
        .retain(|name, _| seen.iter().any(|s| s == name));
}

/// The file name of `path` as a `String`; `None` for a non-UTF-8 name, which the index
/// cannot key and the scan therefore skips.
fn file_name(path: &MarkedPathBuf<Absolute>) -> Option<String> {
    path.file_name()?.to_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        reason = "arranging a test fixture is the test's own claim"
    )]

    use rstest::rstest;
    use sha2::{Digest, Sha256};

    use super::{Entry, Index, Stamp, find_by_hash, record};
    use crate::Project;

    /// A scratch project with a `pins/` already made.
    fn project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join("pins")).expect("mkdir pins");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    /// A file name under the project's pins/ folder.
    fn pin(project: &Project, name: &str) -> std::path::PathBuf {
        project.pins().join(name).expect("join").into_inner()
    }

    /// The sha256 of `bytes` as lowercase hex — the digest a lookup is asked for.
    fn digest(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    /// The index as it sits on disk, parsed; `None` when there is no index file.
    fn on_disk(project: &Project) -> Option<Index> {
        let text = std::fs::read_to_string(project.hash_index()).ok()?;
        serde_json::from_str(&text).ok()
    }

    /// The raw index bytes, for a byte-identical comparison.
    fn raw(project: &Project) -> String {
        std::fs::read_to_string(project.hash_index()).expect("read index")
    }

    #[rstest]
    fn a_dot_directory_under_pins_is_never_a_pin_even_beside_a_real_one() {
        // Given a project with one pin and a dot-directory beside it holding a file.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        let scratch = pin(&project, ".capture-0a1b2c3d4e5f7080");
        std::fs::create_dir_all(&scratch).expect("mkdir");
        std::fs::write(scratch.join("deno-compile-single-file.cache"), b"cache").expect("write");

        // When a lookup scans pins/ for the pin's hash.
        let found = find_by_hash(&project, &digest(b"alpha"));

        // Then the pin is found, and the index names that pin alone.
        assert_eq!(found.as_deref(), Some("pins/a.txt"));
        let names: Vec<String> = on_disk(&project)
            .expect("index")
            .entries
            .keys()
            .cloned()
            .collect();
        assert_eq!(names, ["a.txt"]);
    }

    #[rstest]
    fn the_first_lookup_writes_the_index_and_the_second_leaves_it_identical() {
        // Given a project with no index and one pin.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");

        // When a lookup is made, and then made again.
        find_by_hash(&project, &digest(b"nope"));
        let first = raw(&project);
        find_by_hash(&project, &digest(b"nope"));

        // Then the index exists after the first lookup, and is byte-identical after the second.
        assert_eq!(raw(&project), first);
        assert!(
            on_disk(&project)
                .expect("index")
                .entries
                .contains_key("a.txt")
        );
    }

    #[rstest]
    fn a_deleted_index_is_rebuilt_on_the_next_lookup() {
        // Given a project that was indexed once, whose index is then deleted.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        find_by_hash(&project, &digest(b"alpha"));
        std::fs::remove_file(project.hash_index()).expect("remove index");

        // When a lookup is made for the file's digest.
        let found = find_by_hash(&project, &digest(b"alpha"));

        // Then it is found, and the index is back.
        assert_eq!(found.as_deref(), Some("pins/a.txt"));
        assert!(on_disk(&project).is_some());
    }

    #[rstest]
    fn a_corrupt_index_is_rebuilt_and_the_lookup_still_answers() {
        // Given a project with a pin and an index that is not JSON.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        std::fs::write(project.hash_index(), b"garbage{").expect("write index");

        // When a lookup is made for the file's digest.
        let found = find_by_hash(&project, &digest(b"alpha"));

        // Then it is found, and the index on disk is valid JSON again.
        assert_eq!(found.as_deref(), Some("pins/a.txt"));
        assert!(on_disk(&project).is_some());
    }

    #[rstest]
    fn a_file_untouched_since_it_was_indexed_is_not_hashed_again() {
        // Given two indexed files, one of which is then rewritten with different bytes.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        std::fs::write(pin(&project, "b.txt"), b"beta").expect("write");
        find_by_hash(&project, &digest(b"nope"));
        let before = on_disk(&project).expect("index");
        std::fs::write(pin(&project, "b.txt"), b"BETA!").expect("rewrite");

        // When a lookup is made that walks both.
        find_by_hash(&project, &digest(b"nope"));

        // Then b's entry changed and a's is byte-for-byte what it was: a was never re-read.
        let after = on_disk(&project).expect("index");
        assert_eq!(after.entries.get("a.txt"), before.entries.get("a.txt"));
        assert_ne!(after.entries.get("b.txt"), before.entries.get("b.txt"));
    }

    #[rstest]
    fn a_changed_file_is_rehashed_by_its_new_bytes_and_its_old_hash_misses() {
        // Given an indexed file that is then rewritten with different bytes.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        find_by_hash(&project, &digest(b"alpha"));
        std::fs::write(pin(&project, "a.txt"), b"gamma!").expect("rewrite");

        // When a lookup is made for the new bytes.
        let found = find_by_hash(&project, &digest(b"gamma!"));

        // Then it is found, and a lookup for the old bytes is now a miss.
        assert_eq!(found.as_deref(), Some("pins/a.txt"));
        assert_eq!(find_by_hash(&project, &digest(b"alpha")), None);
    }

    #[rstest]
    fn a_same_size_rewrite_with_a_new_mtime_is_rehashed() {
        // Given an indexed file that is rewritten with same-length different bytes and an
        // mtime explicitly set later, so the size check alone would not notice.
        let (_dir, project) = project();
        let path = pin(&project, "a.txt");
        std::fs::write(&path, b"alpha").expect("write");
        find_by_hash(&project, &digest(b"alpha"));
        std::fs::write(&path, b"alphb").expect("rewrite");
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(100);
        let file = std::fs::File::options()
            .write(true)
            .open(&path)
            .expect("open");
        file.set_modified(later).expect("set mtime");

        // When a lookup is made for the new bytes.
        let found = find_by_hash(&project, &digest(b"alphb"));

        // Then it is found.
        assert_eq!(found.as_deref(), Some("pins/a.txt"));
    }

    #[rstest]
    fn record_puts_an_entry_in_the_index_on_disk() {
        // Given a project with no index and one pin.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");

        // When the file is recorded as the writers record one.
        record(
            &project,
            "a.txt",
            Entry {
                hash: digest(b"alpha"),
                size: 5,
                mtime: Stamp::of(
                    std::fs::metadata(pin(&project, "a.txt"))
                        .expect("meta")
                        .modified()
                        .expect("mtime"),
                )
                .expect("stamp"),
            },
        );

        // Then the index on disk carries the entry, and a lookup answers from it.
        assert!(
            on_disk(&project)
                .expect("index")
                .entries
                .contains_key("a.txt")
        );
        assert_eq!(
            find_by_hash(&project, &digest(b"alpha")).as_deref(),
            Some("pins/a.txt")
        );
    }

    #[rstest]
    fn the_index_itself_is_never_a_scan_candidate() {
        // Given a project whose index exists and whose content happens to be asked for.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        find_by_hash(&project, &digest(b"alpha"));
        let index_bytes = std::fs::read(project.hash_index()).expect("read index");

        // When a lookup is made for the index file's own digest.
        let found = find_by_hash(&project, &digest(&index_bytes));

        // Then it is a miss: the index is infrastructure, not a pin.
        assert_eq!(found, None);
    }

    #[rstest]
    fn a_dotfile_dropped_into_pins_is_not_indexed() {
        // Given a project with a pin and a dotfile beside it.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        std::fs::write(pin(&project, ".hidden"), b"secret").expect("write");

        // When a lookup walks the folder.
        find_by_hash(&project, &digest(b"nope"));

        // Then the index has a's entry and not the dotfile's.
        let index = on_disk(&project).expect("index");
        assert!(index.entries.contains_key("a.txt"));
        assert!(!index.entries.contains_key(".hidden"));
    }

    #[rstest]
    fn an_entry_for_a_file_that_no_longer_exists_is_dropped() {
        // Given two indexed files, one of which is then deleted.
        let (_dir, project) = project();
        std::fs::write(pin(&project, "a.txt"), b"alpha").expect("write");
        std::fs::write(pin(&project, "b.txt"), b"beta").expect("write");
        find_by_hash(&project, &digest(b"nope"));
        std::fs::remove_file(pin(&project, "b.txt")).expect("remove");

        // When a lookup walks the folder.
        find_by_hash(&project, &digest(b"nope"));

        // Then the index holds a's entry and not b's.
        let index = on_disk(&project).expect("index");
        assert!(index.entries.contains_key("a.txt"));
        assert!(!index.entries.contains_key("b.txt"));
    }
}
