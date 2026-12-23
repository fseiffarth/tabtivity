use super::*;

/// A plain id keeps the folder it always had; anything else stays one level
/// under `remote-projects/`, wherever it tried to point.
#[test]
fn a_project_id_cannot_leave_remote_projects() {
    let state = Path::new("state");
    let root = state.join("remote-projects");
    for id in ["0b9d8f3e-2c1a", "with.dot", "with space", "a..b"] {
        assert_eq!(remote_project_dir_in(state, id), root.join(id), "{id:?}");
    }
    for id in ["", ".", "..", "../x", "../../etc", "a/b", "a\\b", "a/", "/abs", "\\abs", "C:x", "a\0b"] {
        let dir = remote_project_dir_in(state, id);
        assert_eq!(dir.parent(), Some(root.as_path()), "{id:?}");
        let name = dir.file_name().and_then(|name| name.to_str()).unwrap();
        assert!(!name.contains(['/', '\\', '\0']) && name != "..", "{id:?}");
    }
}

// ── FileLock ───────────────────────────────────────────────────────────

/// The error a file system with no advisory locks gives, per OS.
fn no_locks_here() -> std::io::Error {
    #[cfg(unix)]
    {
        std::io::Error::from_raw_os_error(libc::ENOLCK)
    }
    #[cfg(windows)]
    {
        std::io::Error::from_raw_os_error(50) // ERROR_NOT_SUPPORTED
    }
    #[cfg(not(any(unix, windows)))]
    {
        std::io::Error::from(std::io::ErrorKind::Unsupported)
    }
}

#[test]
fn a_failed_lock_is_an_error_and_only_a_lockless_file_system_falls_back() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.json");
    let broken = || std::io::Error::other("the lock call failed");

    // The plain locks propagate every failure, lockless or not.
    assert!(FileLock::take(&path, |_| Err(broken())).is_err());
    assert!(FileLock::take(&path, |_| Err(no_locks_here())).is_err());

    // The explicit fallback lets through only "no locks here".
    assert!(or_unlocked(&path, FileLock::take(&path, |_| Err(broken()))).is_err());
    assert!(or_unlocked(&path, FileLock::take(&path, |_| Err(no_locks_here()))).unwrap().is_none());
    let unsupported = std::io::Error::from(std::io::ErrorKind::Unsupported);
    assert!(or_unlocked(&path, FileLock::take(&path, |_| Err(unsupported))).unwrap().is_none());

    // A file system that has locks still takes them through the fallback.
    let held = FileLock::exclusive_or_unlocked(&path).unwrap().expect("locked");
    assert!(FileLock::try_exclusive(&path).unwrap().is_none(), "held");
    drop(held);
    assert!(FileLock::shared_or_unlocked(&path).unwrap().is_some());
}

#[test]
fn lock_unsupported_names_only_the_lockless_errors() {
    assert!(lock_unsupported(&no_locks_here()));
    assert!(lock_unsupported(&std::io::Error::from(std::io::ErrorKind::Unsupported)));
    assert!(!lock_unsupported(&std::io::Error::other("x")));
    assert!(!lock_unsupported(&std::io::Error::from(std::io::ErrorKind::PermissionDenied)));
    #[cfg(unix)]
    {
        assert!(lock_unsupported(&std::io::Error::from_raw_os_error(libc::EOPNOTSUPP)));
        assert!(lock_unsupported(&std::io::Error::from_raw_os_error(libc::ENOSYS)));
        assert!(!lock_unsupported(&std::io::Error::from_raw_os_error(libc::EIO)));
        assert!(!lock_unsupported(&std::io::Error::from_raw_os_error(libc::EBADF)));
    }
}

// ── rewrite_path_prefix ────────────────────────────────────────────────

#[test]
fn rewrite_path_prefix_follows_whole_components_only() {
    let mut v = serde_json::json!({
        "directory": "/p/foo",
        "tabs": [{ "cwd": "/p/foo/sub", "embedPath": "/p/foobar/x.md" }],
        "python": "/p/foo\\venv\\python.exe",
        "n": 3,
    });
    assert!(rewrite_path_prefix(&mut v, "/p/foo", "/p/bar"));
    assert_eq!(v["directory"], "/p/bar");
    assert_eq!(v["tabs"][0]["cwd"], "/p/bar/sub");
    assert_eq!(v["tabs"][0]["embedPath"], "/p/foobar/x.md");
    assert_eq!(v["python"], "/p/bar\\venv\\python.exe");
    assert_eq!(v["n"], 3);
    assert!(!rewrite_path_prefix(&mut v, "/p/foo", "/p/bar"));
    assert!(!rewrite_path_prefix(&mut v, "", "/x"));
}

// ── today_utc ──────────────────────────────────────────────────────────

#[test]
fn today_utc_has_date_format() {
    let s = today_utc();
    assert_eq!(s.len(), 10, "expected YYYY-MM-DD");
    let parts: Vec<&str> = s.split('-').collect();
    assert_eq!(parts.len(), 3);
    let y: u32 = parts[0].parse().expect("year numeric");
    let m: u32 = parts[1].parse().expect("month numeric");
    let d: u32 = parts[2].parse().expect("day numeric");
    assert!(y >= 2024, "year sanity");
    assert!((1..=12).contains(&m), "month range");
    assert!((1..=31).contains(&d), "day range");
}

#[test]
fn today_utc_is_deterministic_within_same_day() {
    assert_eq!(today_utc(), today_utc());
}

// ── hour_utc ───────────────────────────────────────────────────────────

#[test]
fn hour_utc_has_hour_stamp_format() {
    let s = hour_utc();
    assert_eq!(s.len(), 13, "expected YYYY-MM-DDTHH, got {s}");
    let (date, hour) = s.split_once('T').expect("T separator");
    assert_eq!(date.len(), 10);
    let h: u32 = hour.parse().expect("hour numeric");
    assert!(h <= 23, "hour range: {h}");
}

#[test]
fn hour_utc_is_prefixed_by_today_utc() {
    // net_usage derives the day bucket from the hour stamp's first ten
    // chars, so a divergence here would silently misfile every byte.
    let hour = hour_utc();
    let today = today_utc();
    assert_eq!(
        &hour[..10],
        today,
        "hour_utc must carry today_utc's date: hour={hour} today={today}"
    );
}

// ── iso_now ────────────────────────────────────────────────────────────

#[test]
fn iso_now_has_utc_offset() {
    let s = iso_now();
    assert!(s.ends_with("+00:00"), "must end with +00:00, got: {s}");
}

/// The stamp older files carry (`+00:00`, written by the hand-rolled
/// formatter this replaced) and the `Z` form the crash log used to carry
/// both parse back, to the same instant, and `iso_now` reads back to now.
#[test]
fn iso_now_round_trips_in_both_spellings() {
    let parse = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().timestamp();
    assert_eq!(parse("2024-06-03T11:34:56+00:00"), 1717414496);
    assert_eq!(parse("2024-06-03T11:34:56Z"), 1717414496);
    let before = crate::clock::now_secs() as i64;
    let now = iso_now();
    let after = crate::clock::now_secs() as i64;
    assert_eq!(now.len(), "2024-06-03T11:34:56+00:00".len(), "{now}");
    assert!((before..=after).contains(&parse(&now)), "{now}");
    assert_eq!(parse(&now.replace("+00:00", "Z")), parse(&now));
}

#[test]
fn epoch_to_utc_matches_chrono_formatting_over_the_leap_years() {
    for secs in [0u64, 86_399, 951_782_400, 1_078_099_199, 1_709_164_800, 4_107_542_400, 32_503_680_000] {
        let (y, mo, d, h, mi, s) = epoch_to_utc(secs);
        let want = chrono::DateTime::from_timestamp(secs as i64, 0).unwrap().format("%Y-%m-%dT%H:%M:%S").to_string();
        assert_eq!(format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}"), want);
    }
}

#[test]
fn iso_now_contains_t_separator() {
    let s = iso_now();
    assert!(s.contains('T'), "ISO 8601 requires T separator: {s}");
}

#[test]
fn iso_now_year_matches_today() {
    let today = today_utc();
    let now = iso_now();
    let year = &today[..4];
    assert!(
        now.starts_with(year),
        "iso_now year must match today: now={now} today={today}"
    );
}

// ── epoch_to_utc ───────────────────────────────────────────────────────

#[test]
fn epoch_zero_is_unix_epoch() {
    let (y, mo, d, h, m, s) = epoch_to_utc(0);
    assert_eq!((y, mo, d, h, m, s), (1970, 1, 1, 0, 0, 0));
}

#[test]
fn epoch_midnight_jan_2_1970() {
    let (y, mo, d, h, m, s) = epoch_to_utc(86400);
    assert_eq!((y, mo, d, h, m, s), (1970, 1, 2, 0, 0, 0));
}

#[test]
fn epoch_end_of_1970() {
    // Dec 31 1970 23:59:59 = 86400*365 - 1 = 31535999
    let (y, mo, d, ..) = epoch_to_utc(31535999);
    assert_eq!((y, mo, d), (1970, 12, 31));
}

#[test]
fn epoch_jan_1_2000() {
    // 2000-01-01T00:00:00Z = 946684800
    let (y, mo, d, h, m, s) = epoch_to_utc(946684800);
    assert_eq!((y, mo, d, h, m, s), (2000, 1, 1, 0, 0, 0));
}

#[test]
fn epoch_feb_29_leap_year() {
    // 2000-02-29T00:00:00Z = 951782400
    let (y, mo, d, ..) = epoch_to_utc(951782400);
    assert_eq!((y, mo, d), (2000, 2, 29));
}

#[test]
fn epoch_time_components_are_correct() {
    // 1717414496 = 2024-06-03T11:34:56Z (verified: 1717372800 + 41696)
    let (y, mo, d, h, m, s) = epoch_to_utc(1717414496);
    assert_eq!((y, mo, d), (2024, 6, 3));
    assert_eq!((h, m, s), (11, 34, 56));
}

#[test]
fn epoch_seconds_wrap_at_60() {
    let (_, _, _, _, _, s) = epoch_to_utc(59);
    assert_eq!(s, 59);
    let (_, _, _, _, _, s2) = epoch_to_utc(60);
    assert_eq!(s2, 0);
}

#[test]
fn epoch_minutes_wrap_at_60() {
    let (_, _, _, _, m, _) = epoch_to_utc(3599); // 59m59s
    assert_eq!(m, 59);
    let (_, _, _, _, m2, _) = epoch_to_utc(3600); // 1h0m0s
    assert_eq!(m2, 0);
}

#[test]
fn today_and_iso_now_agree_on_the_date() {
    let today = today_utc();
    let now = iso_now();
    assert!(
        now.starts_with(&today),
        "iso_now must share today_utc's date: now={now} today={today}"
    );
}

// ── state_dir ─────────────────────────────────────────────────────────

#[test]
fn state_dir_ends_with_app() {
    let dir = state_dir();
    let last = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    // The current name — or the old one on a machine whose state dir has
    // not been moved yet (a developer's, whose installed build predates
    // the rename): the lookup falls back to it rather than start empty.
    let base = state_dir_base();
    let expected = if state_dir_override().is_none()
        && !base.join(crate::brand::STATE_DIR_NAME).exists()
        && base.join(crate::brand::LEGACY_STATE_DIR_NAME).exists()
    {
        crate::brand::LEGACY_STATE_DIR_NAME
    } else {
        crate::brand::STATE_DIR_NAME
    };
    assert_eq!(last, expected, "state_dir must end in '{expected}': {dir:?}");
}

// ── private state files ───────────────────────────────────────────────

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[cfg(unix)]
#[test]
fn make_private_dir_creates_and_tightens_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let fresh = tmp.path().join("a").join(crate::app_slug!());
    make_private_dir(&fresh);
    assert_eq!(mode_of(&fresh), 0o700);

    let loose = tmp.path().join("loose");
    fs::create_dir(&loose).unwrap();
    fs::set_permissions(&loose, fs::Permissions::from_mode(0o775)).unwrap();
    make_private_dir(&loose);
    assert_eq!(mode_of(&loose), 0o700);
}

#[cfg(unix)]
#[test]
fn write_json_file_creates_private_files_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let private = tmp.path().join("settings.json");
    write_json_file(&private, &serde_json::json!({"a": 1}), true).unwrap();
    assert_eq!(mode_of(&private), 0o600);
    let back: serde_json::Value = read_json(&private).unwrap();
    assert_eq!(back["a"], 1);

    // A project-folder file keeps the umask, like any plain `fs::write`.
    let shared = tmp.path().join("project.json");
    write_json_file(&shared, &serde_json::json!({}), false).unwrap();
    let plain = tmp.path().join("plain");
    fs::write(&plain, "").unwrap();
    assert_eq!(mode_of(&shared), mode_of(&plain));

    // Rewriting a shared file truncates it in place and leaves its mode
    // alone.
    fs::set_permissions(&shared, fs::Permissions::from_mode(0o640)).unwrap();
    write_json_file(&shared, &serde_json::json!({"b": 2}), false).unwrap();
    assert_eq!(mode_of(&shared), 0o640);
    let back: serde_json::Value = read_json(&shared).unwrap();
    assert_eq!(back, serde_json::json!({"b": 2}));

    // Rewriting a private file replaces it whole, owner-only, even one an
    // older build left wider; no staging file is left beside it.
    fs::set_permissions(&private, fs::Permissions::from_mode(0o644)).unwrap();
    write_json_file(&private, &serde_json::json!({"c": 3}), true).unwrap();
    assert_eq!(mode_of(&private), 0o600);
    let back: serde_json::Value = read_json(&private).unwrap();
    assert_eq!(back, serde_json::json!({"c": 3}));
    let mut left: Vec<_> = fs::read_dir(tmp.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    left.sort();
    assert_eq!(left, ["plain", "project.json", "settings.json"]);
}

/// A project folder's `project.json` is the project's: a link there
/// (`project.json -> ~/.bashrc`) is refused, never written through, and a
/// FIFO is refused without waiting for a reader.
#[cfg(unix)]
#[test]
fn a_shared_json_file_is_never_written_through_a_link() {
    let tmp = tempfile::tempdir().unwrap();
    let victim = tmp.path().join("victim");
    fs::write(&victim, "precious\n").unwrap();
    let linked = tmp.path().join("project.json");
    std::os::unix::fs::symlink(&victim, &linked).unwrap();
    assert!(write_json_file(&linked, &serde_json::json!({}), false).is_err());
    assert_eq!(fs::read_to_string(&victim).unwrap(), "precious\n");

    let dangling = tmp.path().join("other.json");
    let elsewhere = tmp.path().join("elsewhere");
    std::os::unix::fs::symlink(&elsewhere, &dangling).unwrap();
    assert!(write_json_file(&dangling, &serde_json::json!({}), false).is_err());
    assert!(!elsewhere.exists());

    let fifo = tmp.path().join("fifo.json");
    crate::services::home_io::mkfifo(&fifo);
    assert!(crate::services::home_io::within_deadline(move || {
        write_json_file(&fifo, &serde_json::json!({}), false).map_err(|e| e.to_string())
    })
    .is_err());
}

/// `write_json_in` writes a file of a held project folder in place (mode
/// kept), creates a missing one, and refuses a link or FIFO at the name
/// without following or waiting on it.
#[cfg(unix)]
#[test]
fn a_json_file_in_a_held_folder_is_written_in_place_and_never_through_a_link() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let held = crate::services::mobile_control::files::ProjectDir::open_root(tmp.path()).unwrap();
    write_json_in(&held, "a.json", &serde_json::json!({"a": 1})).unwrap();
    fs::set_permissions(tmp.path().join("a.json"), fs::Permissions::from_mode(0o640)).unwrap();
    write_json_in(&held, "a.json", &serde_json::json!({"b": 2})).unwrap();
    let back: serde_json::Value = read_json(&tmp.path().join("a.json")).unwrap();
    assert_eq!(back, serde_json::json!({"b": 2}));
    assert_eq!(mode_of(&tmp.path().join("a.json")), 0o640);

    let victim = tmp.path().join("victim");
    fs::write(&victim, "precious\n").unwrap();
    std::os::unix::fs::symlink(&victim, tmp.path().join("linked.json")).unwrap();
    assert!(write_json_in(&held, "linked.json", &serde_json::json!({})).is_err());
    assert_eq!(fs::read_to_string(&victim).unwrap(), "precious\n");
    std::os::unix::fs::symlink(tmp.path().join("nowhere"), tmp.path().join("dangling.json")).unwrap();
    assert!(write_json_in(&held, "dangling.json", &serde_json::json!({})).is_err());
    assert!(!tmp.path().join("nowhere").exists());

    crate::services::home_io::mkfifo(&tmp.path().join("fifo.json"));
    assert!(crate::services::home_io::within_deadline(move || {
        write_json_in(&held, "fifo.json", &serde_json::json!({}))
    })
    .is_err());
}

/// `read_tree_json` reads a project folder's JSON: `None` only when
/// nothing is there; a link, a FIFO, an over-cap or unparsable file is an
/// error.
#[cfg(unix)]
#[test]
fn a_tree_json_read_refuses_links_fifos_and_oversized_files() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("p.json");
    assert_eq!(read_tree_json::<serde_json::Value>(&file).unwrap(), None);
    fs::write(&file, r#"{"a":1}"#).unwrap();
    assert_eq!(read_tree_json::<serde_json::Value>(&file).unwrap(), Some(serde_json::json!({"a": 1})));
    fs::write(&file, "{ nope").unwrap();
    assert!(read_tree_json::<serde_json::Value>(&file).is_err());
    fs::File::create(&file).unwrap().set_len(MAX_TREE_JSON_BYTES + 1).unwrap();
    assert!(read_tree_json_text(&file).is_err());

    let linked = tmp.path().join("linked.json");
    std::os::unix::fs::symlink(tmp.path().join("nowhere"), &linked).unwrap();
    assert!(read_tree_json_text(&linked).is_err(), "a dangling link is not \"nothing there\"");
    let fifo = tmp.path().join("fifo.json");
    crate::services::home_io::mkfifo(&fifo);
    assert!(crate::services::home_io::within_deadline(move || read_tree_json_text(&fifo)).is_err());
}

// ── reserved scopes ───────────────────────────────────────────────────

#[test]
fn reserved_scopes_are_root_assistant_and_host_under_any_spelling() {
    for id in ["root", "assistant", "Assistant", "ROOT", " assistant ", "assistant\n"] {
        assert!(is_reserved_scope(id), "{id:?}");
    }
    // The Host session's home key: a project `host` would share the
    // unfenced Host session's home (screen 2026-11-12 H2).
    for id in ["host", "Host", "HOST", " host ", "host\n"] {
        assert!(is_reserved_scope(id), "{id:?}");
    }
    for id in ["", "assistants", "my-assistant", "root2", "p1", "assistant/x", "box:assistant", "hosts", "box:host"] {
        assert!(!is_reserved_scope(id), "{id:?}");
    }
    assert_eq!(project_key(ASSISTANT_SCOPE), ASSISTANT_SCOPE, "the id names its own directory");
}

// ── root_work_dir ─────────────────────────────────────────────────────

#[test]
fn root_work_dir_ends_with_root() {
    let dir = root_work_dir();
    let last = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    assert_eq!(last, "root", "root_work_dir must end in 'root': {:?}", dir);
}

#[test]
fn root_work_dir_parent_is_app() {
    let dir = root_work_dir();
    let parent = dir
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("");
    // The home tree: the current name, or the old one where an install
    // made before the rename keeps it.
    assert!(
        parent == crate::brand::HOME_DIR_NAME || parent == crate::brand::LEGACY_HOME_DIR_NAME,
        "{dir:?}"
    );
}

// ── write_json / read_json ─────────────────────────────────────────────

#[test]
fn write_json_creates_parent_dirs() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("deep/nested/dir/data.json");
    write_json(&path, &vec![1u32, 2, 3]).unwrap();
    assert!(path.exists());
}

#[test]
fn write_read_json_roundtrip_vec() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("list.json");
    let data = vec!["alpha".to_string(), "beta".to_string(), "gamma".to_string()];
    write_json(&path, &data).unwrap();
    let back: Vec<String> = read_json(&path).unwrap();
    assert_eq!(back, data);
}

#[test]
fn write_read_json_roundtrip_map() {
    use std::collections::HashMap;
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("map.json");
    let mut m = HashMap::new();
    m.insert("key".to_string(), 42u32);
    write_json(&path, &m).unwrap();
    let back: HashMap<String, u32> = read_json(&path).unwrap();
    assert_eq!(back["key"], 42);
}

#[test]
fn read_json_error_on_missing_file() {
    let result: Result<Vec<String>, _> =
        read_json(std::path::Path::new("/nonexistent/file.json"));
    assert!(result.is_err());
}

#[test]
fn read_json_error_on_invalid_json() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("bad.json");
    std::fs::write(&path, b"not valid json{{{").unwrap();
    let result: Result<Vec<String>, _> = read_json(&path);
    assert!(result.is_err());
}

#[test]
fn write_json_overwrites_existing_content() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("overwrite.json");
    write_json(&path, &vec!["first"]).unwrap();
    write_json(&path, &vec!["second", "third"]).unwrap();
    let back: Vec<String> = read_json(&path).unwrap();
    assert_eq!(back, vec!["second", "third"]);
}

// ── write_json_atomic ─────────────────────────────────────────────────

#[test]
fn write_json_atomic_roundtrips() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("atomic.json");
    write_json_atomic(&path, &vec![7u32, 8, 9]).unwrap();
    let back: Vec<u32> = read_json(&path).unwrap();
    assert_eq!(back, vec![7, 8, 9]);
}

#[test]
fn write_json_atomic_creates_parent_dirs() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("deep/nested/atomic.json");
    write_json_atomic(&path, &vec![1u32]).unwrap();
    assert!(path.exists());
}

#[test]
fn write_json_atomic_overwrites_and_leaves_no_temp_behind() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("data.json");
    write_json_atomic(&path, &vec!["first"]).unwrap();
    write_json_atomic(&path, &vec!["second"]).unwrap();
    let back: Vec<String> = read_json(&path).unwrap();
    assert_eq!(back, vec!["second"]);
    // The rename must have consumed the temp file; a leftover would
    // accumulate one stale sibling per write.
    let strays: Vec<_> = std::fs::read_dir(tmp.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.ends_with(".tmp"))
        .collect();
    assert!(strays.is_empty(), "temp files left behind: {strays:?}");
}

/// #172: the staged bytes are flushed, then renamed into place, then the
/// parent directory's entries are flushed — and all of it before the write
/// returns. Observed through the `durability` seam rather than a crash rig.
#[test]
fn write_json_atomic_syncs_file_then_persists_then_syncs_parent_dir() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let path = dir.join("durable.json");
    write_json_atomic(&path, &vec![1u32]).unwrap();

    let steps = durability::steps_under(&dir);
    let kinds: Vec<DurabilityStep> = steps.iter().map(|(step, _)| *step).collect();
    assert_eq!(
        kinds,
        vec![
            DurabilityStep::FileSynced,
            DurabilityStep::Persisted,
            DurabilityStep::DirSynced
        ],
        "steps recorded: {steps:?}"
    );
    // The file sync is of the *staged* sibling, not the target; the
    // directory sync is of the target's parent.
    let (_, staged) = &steps[0];
    assert_eq!(staged.parent(), Some(dir.as_path()));
    assert_ne!(staged, &path);
    assert_eq!(steps[1].1, path);
    assert_eq!(steps[2].1, dir);
}

#[test]
fn patch_json_refuses_to_replace_corrupt_existing_file() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("data.json");
    std::fs::write(&path, b"{broken").unwrap();

    let result = patch_json(&path, Vec::<u32>::new(), |values| {
        values.push(7);
        Ok(())
    });

    assert!(result.is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"{broken");
}

#[test]
fn patch_json_starts_an_empty_file_from_the_default() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("data.json");
    std::fs::write(&path, b"").unwrap();

    patch_json(&path, Vec::<u32>::new(), |values| {
        values.push(7);
        Ok(())
    })
    .unwrap();

    assert_eq!(read_json::<Vec<u32>>(&path).unwrap(), vec![7]);
}

/// A private patch lands a whole, owner-only file — a protected DACL on
/// Windows, not the folder's inherited ACL — and refuses a corrupt one.
#[test]
fn patch_private_json_writes_owner_only_and_keeps_a_corrupt_file() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("hosts.json");
    patch_private_json(&path, Vec::<String>::new(), |hosts| {
        hosts.push("a.example".into());
        Ok(())
    })
    .unwrap();
    assert_eq!(read_json::<Vec<String>>(&path).unwrap(), vec!["a.example"]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
    #[cfg(windows)]
    assert!(crate::services::private_file::dacl_is_protected(&path), "{}", path.display());

    std::fs::write(&path, b"[\"a.ex").unwrap();
    assert!(patch_private_json(&path, Vec::<String>::new(), |_| Ok(())).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"[\"a.ex");
}

/// What identifies one written file: a rewrite goes through a fresh temp
/// file, so the inode moves even when the clock is too coarse to move mtime.
#[cfg(unix)]
fn file_identity(path: &Path) -> (u64, std::time::SystemTime) {
    use std::os::unix::fs::MetadataExt;
    let meta = fs::metadata(path).unwrap();
    (meta.ino(), meta.modified().unwrap())
}

#[cfg(unix)]
#[test]
fn patch_json_skips_the_write_when_nothing_changed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("list.json");
    // A missing file is created even by a patch that changes nothing.
    patch_json(&path, vec![1_u32, 2], |_| Ok(())).unwrap();
    assert_eq!(read_json::<Vec<u32>>(&path).unwrap(), vec![1, 2]);
    let before = file_identity(&path);
    let steps = durability::steps_under(dir.path()).len();

    let seen = patch_json(&path, Vec::<u32>::new(), |values| Ok(values.len())).unwrap();
    assert_eq!(seen, 2, "the patch still runs and answers");
    assert_eq!(file_identity(&path), before, "a no-op patch rewrote the file");
    assert_eq!(durability::steps_under(dir.path()).len(), steps, "a no-op patch fsynced");

    patch_json(&path, Vec::<u32>::new(), |values| {
        values.push(3);
        Ok(())
    })
    .unwrap();
    assert_ne!(file_identity(&path).0, before.0, "a real patch must replace the file");
    assert_eq!(read_json::<Vec<u32>>(&path).unwrap(), vec![1, 2, 3]);
    assert_eq!(
        durability::steps_under(dir.path()).len(),
        steps + 3,
        "a real patch keeps the synced → persisted → dir-synced order",
    );
}

#[cfg(unix)]
#[test]
fn patch_json_rewrites_a_file_in_another_layout() {
    // Same value, different bytes (compact, no trailing newline — what a
    // hand edit or `write_json` leaves): normalised as it always was.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("map.json");
    fs::write(&path, r#"{"b":1,"a":[2]}"#).unwrap();
    let before = file_identity(&path);
    patch_json(&path, serde_json::Value::Null, |_| Ok(())).unwrap();
    assert_ne!(file_identity(&path).0, before.0);
    let value: serde_json::Value = read_json(&path).unwrap();
    assert_eq!(value, serde_json::json!({ "b": 1, "a": [2] }));
    // …and from then on an unchanged patch leaves it alone.
    let settled = file_identity(&path);
    patch_json(&path, serde_json::Value::Null, |_| Ok(())).unwrap();
    assert_eq!(file_identity(&path), settled);
}

#[test]
fn patch_json_serializes_concurrent_read_modify_write() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("counter.json");
    write_json_atomic(&path, &0_u32).unwrap();
    let path = std::sync::Arc::new(path);
    let mut threads = Vec::new();
    for _ in 0..8 {
        let path = path.clone();
        threads.push(std::thread::spawn(move || {
            for _ in 0..25 {
                patch_json(path.as_ref(), 0_u32, |counter| {
                    *counter += 1;
                    Ok(())
                })
                .unwrap();
            }
        }));
    }
    for thread in threads {
        thread.join().unwrap();
    }

    assert_eq!(read_json::<u32>(path.as_ref()).unwrap(), 200);
}

/// The owner-only writer: the bytes land whole, the file is `0600` on
/// Unix even when it replaces a world-readable one (a new inode, never a
/// chmod after the fact), and no staging sibling is left behind.
#[test]
fn write_private_atomic_lands_owner_only_and_leaves_no_staging_file() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("nested").join("token");
    write_private_atomic(&path, b"first").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"first");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    }
    write_private_atomic(&path, b"second").unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"second");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "a replaced shared file comes back owner-only");
    }
    let names: Vec<String> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec!["token".to_string()]);
}

/// A replacement goes through a sibling: the target keeps its old bytes
/// until the rename, which comes after the staged bytes are synced.
#[test]
fn write_private_atomic_replaces_through_a_synced_sibling() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let path = dir.join("key");
    fs::write(&path, b"old").unwrap();
    write_private_atomic(&path, b"new").unwrap();
    let steps = durability::steps_under(&dir);
    let kinds: Vec<DurabilityStep> = steps.iter().map(|(step, _)| *step).collect();
    assert_eq!(
        kinds,
        vec![DurabilityStep::FileSynced, DurabilityStep::Persisted, DurabilityStep::DirSynced],
        "steps recorded: {steps:?}"
    );
    assert_ne!(steps[0].1, path, "the bytes are synced in a sibling, not the target");
    assert_eq!(steps[0].1.parent(), Some(dir.as_path()));
    assert_eq!(steps[1].1, path);
    assert_eq!(fs::read(&path).unwrap(), b"new");
}

#[cfg(unix)]
#[test]
fn write_private_atomic_mode_applies_the_requested_mode() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("read-only.key");
    write_private_atomic_mode(&path, b"k", 0o400).unwrap();
    assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o400);
    assert_eq!(fs::read(&path).unwrap(), b"k");
}

/// The no-clobber form lands once; a second writer finds the file taken,
/// leaves its bytes alone and leaves nothing behind.
#[test]
fn create_private_atomic_never_replaces_an_existing_file() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("web.token");
    assert!(create_private_atomic(&path, b"winner").unwrap());
    assert!(!create_private_atomic(&path, b"loser").unwrap());
    assert_eq!(fs::read(&path).unwrap(), b"winner");
    assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1, "no staging file left");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

/// A changed script lands whole and runnable, with no staging file left, and
/// the shell already reading the old one reads it to its end.
#[test]
fn write_script_replaces_a_changed_script_and_never_the_file_being_read() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("bin").join("shim");
    super::write_script(&script, b"#!/bin/sh\necho old\nexit 0\n").unwrap();
    #[cfg(unix)]
    let mut running = std::fs::File::open(&script).unwrap();
    super::write_script(&script, b"new").unwrap();
    assert_eq!(std::fs::read(&script).unwrap(), b"new");
    assert_eq!(std::fs::read_dir(script.parent().unwrap()).unwrap().count(), 1, "a staging file is left");
    #[cfg(unix)]
    {
        use std::io::Read;
        use std::os::unix::fs::PermissionsExt;
        let mut rest = String::new();
        running.read_to_string(&mut rest).unwrap();
        assert_eq!(rest, "#!/bin/sh\necho old\nexit 0\n");
        assert_eq!(std::fs::metadata(&script).unwrap().permissions().mode() & 0o777, 0o755);
    }
}

/// An unchanged script is left as it is, but for a mode that was lost.
#[test]
fn write_script_leaves_an_unchanged_script_alone() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("shim");
    let writes = || super::durability::steps_under(dir.path()).len();
    super::write_script(&script, b"same").unwrap();
    let before = writes();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o644)).unwrap();
    }
    super::write_script(&script, b"same").unwrap();
    assert_eq!(writes(), before);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&script).unwrap().permissions().mode() & 0o777, 0o755);
    }
}

/// A write that cannot be staged says so and leaves the old script whole.
#[cfg(unix)]
#[test]
fn write_script_that_fails_leaves_the_old_script() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("shim");
    super::write_script(&script, b"old").unwrap();
    let chmod = |mode| std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(mode)).unwrap();
    chmod(0o555);
    let refused = std::fs::write(dir.path().join("probe"), "").is_err(); // root writes anywhere
    let result = super::write_script(&script, b"new");
    chmod(0o755);
    if refused {
        assert!(result.is_err());
        assert_eq!(std::fs::read(&script).unwrap(), b"old");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}

/// Every agent shim changes at each start of an AppImage, on the thread the
/// window waits for: a script is renamed into place and not flushed to disk.
#[test]
fn write_script_waits_for_no_disk() {
    let dir = tempfile::tempdir().unwrap();
    super::write_script(&dir.path().join("shim"), b"new").unwrap();
    let steps: Vec<_> = super::durability::steps_under(dir.path()).into_iter().map(|(step, _)| step).collect();
    assert_eq!(steps, [super::DurabilityStep::Persisted]);
}
