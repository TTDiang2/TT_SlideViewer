//! JSON stores in the app data directory: annotations, stitch tables,
//! settings and remembered views.
//!
//! These files hold work the user cannot get back, so two properties matter
//! more than anything else:
//!
//! * A write either replaces the whole file or leaves the old one untouched.
//!   The new bytes go to a temporary file that is flushed to disk and then
//!   renamed over the target; the previous version is kept as `.bak`.
//! * A file that exists but cannot be parsed is never taken for an empty one.
//!   It is moved aside (`<name>.corrupt-<timestamp>`) and reported, so the
//!   next write starts from defaults instead of silently destroying it.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde::de::DeserializeOwned;

/// Unique suffix for temporary files and quarantine names.
static COUNTER: AtomicU64 = AtomicU64::new(0);
static QUARANTINE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Per-path in-process lock registry, so two threads saving the same store
/// never race each other's temporary file or rename.
static PATH_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();

fn path_lock(path: &Path) -> Arc<Mutex<()>> {
    // Canonicalise the parent directory (which already exists) rather than
    // the file itself so the lock key is identical before and after creation.
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|d| d.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    let normalized = match (abs.parent(), abs.file_name()) {
        (Some(parent), Some(name)) => {
            let p = fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
            p.join(name)
        }
        _ => abs,
    };
    let key = PathBuf::from(crate::slide::strip_extended_prefix(
        &normalized.to_string_lossy(),
    ));
    let registry = PATH_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = registry.lock().unwrap_or_else(|e| e.into_inner());
    map.entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

/// What a store read found.
#[derive(Debug)]
pub struct Loaded<T> {
    pub value: T,
    /// Set when an unreadable file was found and moved aside.
    pub recovered_from: Option<PathBuf>,
}

/// Read a JSON store.
///
/// A missing file is the default value and no cause for alarm. A file that is
/// there but unreadable is quarantined, and the default is returned with
/// `recovered_from` pointing at the quarantined copy.
pub fn read_json<T: DeserializeOwned + Default>(path: &Path) -> io::Result<Loaded<T>> {
    let lock = path_lock(path);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(Loaded {
                value: T::default(),
                recovered_from: None,
            });
        }
        Err(e) => return Err(e),
    };
    match serde_json::from_str::<T>(&text) {
        Ok(value) => Ok(Loaded {
            value,
            recovered_from: None,
        }),
        Err(_) => {
            // A writer may be midway through a replace; give it a moment and
            // re-read once before treating the file as corrupt.
            thread::sleep(Duration::from_millis(25));
            match fs::read_to_string(path) {
                Ok(again) => {
                    if let Ok(value) = serde_json::from_str::<T>(&again) {
                        return Ok(Loaded {
                            value,
                            recovered_from: None,
                        });
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    return Ok(Loaded {
                        value: T::default(),
                        recovered_from: None,
                    });
                }
                Err(_) => {}
            }
            let aside = quarantine_path(path, SystemTime::now());
            rename_patiently(path, &aside)?;
            Ok(Loaded {
                value: T::default(),
                recovered_from: Some(aside),
            })
        }
    }
}

/// Replace `path` with `bytes`, or leave it exactly as it was.
///
/// With `backup` the previous version is first copied to `<name>.bak`. The
/// target always exists in one piece: it is only ever swapped by the final
/// rename.
pub fn write_atomic(path: &Path, bytes: &[u8], backup: bool) -> io::Result<()> {
    let lock = path_lock(path);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let tmp_name = format!(
        ".{}.{}.tmp",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let tmp = path
        .parent()
        .map(|p| p.join(&tmp_name))
        .unwrap_or_else(|| PathBuf::from(&tmp_name));
    let bak = sibling(path, ".bak");

    match write_synced(&tmp, bytes).and_then(|()| {
        if backup && path.exists() {
            // Not managing to keep the old version is no reason to fail.
            let _ = fs::remove_file(&bak);
            let _ = fs::copy(path, &bak);
        }
        rename_patiently(&tmp, path)
    }) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Serialise `value` and write it with [`write_atomic`], keeping a backup.
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    let text = serde_json::to_string_pretty(value).map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
    write_atomic(path, text.as_bytes(), true)
}

/// Check that text coming from the frontend is JSON before it is trusted to a store.
pub fn parse_json(text: &str) -> Result<serde_json::Value, serde_json::Error> {
    serde_json::from_str(text)
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

/// Rename `from` onto `to`, waiting briefly when something else still has
/// the file open.
///
/// On Windows a virus scanner opens a file for a moment after it was
/// written, and a rename in that moment fails with a sharing violation or
/// "access denied". Those clear up by themselves, so they are retried for
/// about a third of a second; any other error is returned at once.
fn rename_patiently(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        // access denied, sharing violation, lock violation
        const TRANSIENT: [i32; 3] = [5, 32, 33];
        const WAITS: [u64; 5] = [10, 20, 40, 80, 160];
        let mut next = 0;
        loop {
            match fs::rename(from, to) {
                Err(e) if matches!(e.raw_os_error(), Some(raw) if TRANSIENT.contains(&raw)) => {
                    if next == WAITS.len() {
                        return Err(e);
                    }
                    thread::sleep(Duration::from_millis(WAITS[next]));
                    next += 1;
                }
                other => return other,
            }
        }
    }
    #[cfg(not(windows))]
    fs::rename(from, to)
}

/// Create, write and flush; the file is closed before the result is returned.
fn write_synced(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create(path)?;
    let result = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    result
}

/// `<name>.corrupt-<yyyymmdd-hhmmss>-<mmm>-<counter>`, next to the original.
fn quarantine_path(path: &Path, now: SystemTime) -> PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "store.json".to_string());
    let dur = now.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = dur.as_secs() as i64;
    let millis = dur.subsec_millis();
    let (year, month, day, hour, minute, second) = utc_calendar(secs);
    let n = QUARANTINE_COUNTER.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!(
        "{name}.corrupt-{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}-{millis:03}-{n}"
    ))
}

/// Calendar date and time of a unix timestamp (UTC): Howard Hinnant's
/// `civil_from_days`, so no date library is needed for a file name.
fn utc_calendar(secs: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (
        if month <= 2 { year + 1 } else { year },
        month as u32,
        day as u32,
        (rem / 3_600) as u32,
        (rem % 3_600 / 60) as u32,
        (rem % 60) as u32,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::fs;

    use crate::testutil::TempDir;

    #[derive(Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
    struct Sample {
        #[serde(default)]
        name: String,
        #[serde(default)]
        count: u32,
    }

    #[test]
    fn missing_file_is_the_default_and_no_warning() {
        let dir = TempDir::new();
        let path = dir.path("missing.json");
        let loaded = read_json::<Sample>(&path).expect("read");
        assert_eq!(loaded.value, Sample::default());
        assert_eq!(loaded.recovered_from, None);
    }

    #[test]
    fn well_formed_file_is_returned() {
        let dir = TempDir::new();
        let path = dir.path("ok.json");
        fs::write(&path, r#"{"name":"a","count":3}"#).expect("write");
        let loaded = read_json::<Sample>(&path).expect("read");
        assert_eq!(loaded.value, Sample { name: "a".into(), count: 3 });
        assert_eq!(loaded.recovered_from, None);
    }

    #[test]
    fn truncated_file_is_moved_aside_not_overwritten() {
        let dir = TempDir::new();
        let path = dir.path("broken.json");
        // what a crash in the middle of a write used to leave behind
        fs::write(&path, r#"{"name":"a","cou"#).expect("write");

        let loaded = read_json::<Sample>(&path).expect("read");
        assert_eq!(loaded.value, Sample::default(), "starts from defaults");
        let aside = loaded.recovered_from.expect("the broken file is reported");

        assert!(!path.exists(), "the broken file no longer sits at the store path");
        assert_eq!(
            fs::read_to_string(&aside).expect("quarantined copy"),
            r#"{"name":"a","cou"#,
            "its bytes are kept for manual recovery"
        );
        let name = aside
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        assert!(name.starts_with("broken.json.corrupt-"), "named after the original: {name}");

        // Writing now creates a fresh file instead of clobbering the old one.
        write_json(&path, &Sample { name: "new".into(), count: 1 }).expect("write");
        let again = read_json::<Sample>(&path).expect("re-read");
        assert_eq!(again.value.name, "new");
        assert_eq!(again.recovered_from, None);
        assert!(aside.exists(), "the quarantined copy survives the new write");
    }

    #[test]
    fn wrong_shape_counts_as_unreadable() {
        let dir = TempDir::new();
        let path = dir.path("shape.json");
        fs::write(&path, "[1,2,3]").expect("write");
        let loaded = read_json::<Sample>(&path).expect("read");
        assert!(loaded.recovered_from.is_some());
    }

    #[test]
    fn write_replaces_and_keeps_the_previous_version() {
        let dir = TempDir::new();
        let path = dir.path("store.json");
        write_json(&path, &Sample { name: "first".into(), count: 1 }).expect("write");
        write_json(&path, &Sample { name: "second".into(), count: 2 }).expect("write");

        assert_eq!(read_json::<Sample>(&path).expect("read").value.name, "second");
        let backup = read_json::<Sample>(&dir.path("store.json.bak")).expect("bak");
        assert_eq!(backup.value.name, "first");
        assert!(!dir.path("store.json.tmp").exists(), "no temporary file is left behind");
    }

    #[test]
    fn write_without_backup_leaves_no_bak() {
        let dir = TempDir::new();
        let path = dir.path("export.png");
        fs::write(&path, b"old").expect("write");
        write_atomic(&path, b"new", false).expect("write");
        assert_eq!(fs::read(&path).expect("read"), b"new");
        assert!(!dir.path("export.png.bak").exists());
    }

    #[test]
    fn failed_write_keeps_the_old_file_intact() {
        let dir = TempDir::new();
        // A directory in the place of the file: the temporary file can still be
        // written, but nothing can be renamed onto the directory.
        let path = dir.path("target");
        fs::create_dir(&path).expect("mkdir");

        assert!(write_atomic(&path, b"new", true).is_err());
        assert!(path.is_dir(), "the target was not replaced");
        assert!(!dir.path("target.tmp").exists(), "no temporary file is left behind");
    }

    #[cfg(windows)]
    #[test]
    fn rename_waits_for_a_file_that_something_else_still_has_open() {
        use std::os::windows::fs::OpenOptionsExt;
        use std::time::Duration;

        let dir = TempDir::new();
        let from = dir.path("from");
        let to = dir.path("to");
        fs::write(&from, b"x").expect("write");

        // What a virus scanner does: hold the new file for a moment in a way
        // that forbids renaming it. It has the file before the rename starts.
        let held = from.clone();
        let holding = std::sync::Arc::new(std::sync::Barrier::new(2));
        let holding2 = std::sync::Arc::clone(&holding);
        let scanner = std::thread::spawn(move || {
            let handle = fs::OpenOptions::new()
                .read(true)
                .share_mode(1) // FILE_SHARE_READ: no renames while this is open
                .open(&held)
                .expect("hold the file");
            holding2.wait();
            std::thread::sleep(Duration::from_millis(40));
            drop(handle);
        });
        holding.wait();

        let result = rename_patiently(&from, &to);
        scanner.join().expect("scanner thread");
        result.expect("the rename went through once the file was released");
        assert_eq!(fs::read(&to).expect("read"), b"x");
    }

    #[test]
    fn quarantine_names_use_the_utc_calendar() {
        assert_eq!(utc_calendar(0), (1970, 1, 1, 0, 0, 0));
        assert_eq!(utc_calendar(951_868_800), (2000, 3, 1, 0, 0, 0));
        // the last second of 29 February 2024, a leap day
        assert_eq!(utc_calendar(1_709_251_199), (2024, 2, 29, 23, 59, 59));
        assert_eq!(utc_calendar(1_709_164_799), (2024, 2, 28, 23, 59, 59));
        assert_eq!(utc_calendar(1_733_572_800), (2024, 12, 7, 12, 0, 0));
    }

    #[test]
    fn any_valid_json_is_accepted_for_frontend_managed_stores() {
        assert!(parse_json(r#"{"a":1}"#).is_ok());
        assert!(parse_json("[]").is_ok());
        assert!(parse_json("{").is_err());
        assert!(parse_json("").is_err());
    }

    #[test]
    fn concurrent_saves_to_the_same_file_do_not_collide() {
        use std::sync::Arc;

        let dir = TempDir::new();
        let path = Arc::new(dir.path("annotations.json"));
        let mut handles = Vec::new();
        for t in 0..8u32 {
            let path = Arc::clone(&path);
            handles.push(std::thread::spawn(move || {
                for i in 0..20u32 {
                    let sample = Sample {
                        name: format!("t{t}-i{i}"),
                        count: t * 100 + i,
                    };
                    write_json(&path, &sample).expect("concurrent write");
                }
            }));
        }
        for h in handles {
            h.join().expect("writer thread");
        }
        let loaded = read_json::<Sample>(&path).expect("read after concurrent writes");
        assert_eq!(loaded.recovered_from, None);
        assert!(loaded.value.name.starts_with('t'), "value: {:?}", loaded.value);
        // No temporary files left behind.
        let leftovers: Vec<String> = fs::read_dir(&dir.0)
            .expect("read dir")
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "leftover temp files: {leftovers:?}");
    }

    #[test]
    fn two_corruptions_in_the_same_second_get_distinct_quarantine_names() {
        let dir = TempDir::new();
        let path = dir.path("store.json");

        fs::write(&path, "{not json").expect("write corrupt 1");
        let first = read_json::<Sample>(&path)
            .expect("read 1")
            .recovered_from
            .expect("quarantined 1");
        fs::write(&path, "{still not json").expect("write corrupt 2");
        let second = read_json::<Sample>(&path)
            .expect("read 2")
            .recovered_from
            .expect("quarantined 2");

        assert_ne!(first, second, "quarantine names must not collide");
        assert!(first.exists() && second.exists());
        assert_eq!(fs::read_to_string(&first).expect("first bytes"), "{not json");
        assert_eq!(fs::read_to_string(&second).expect("second bytes"), "{still not json");

        // The path helper itself is also unique for an identical timestamp.
        let now = UNIX_EPOCH + std::time::Duration::from_millis(1_709_251_199_123);
        assert_ne!(quarantine_path(&path, now), quarantine_path(&path, now));
    }
}
