use super::*;

fn put(root: &Path, parts: &[&str], bytes: usize) -> PathBuf {
    let path = parts.iter().fold(root.to_path_buf(), |p, part| p.join(part));
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, vec![b'x'; bytes]).unwrap();
    path
}

fn home(state: &Path, scope: &str) -> PathBuf {
    let home = agent_home::scope_home_in(state, scope);
    std::fs::create_dir_all(&home).unwrap();
    home
}

/// One look and the start after it, with a 100-byte cap.
fn look_then_start(state: &Path, sessions: &[&str], now: SystemTime) {
    note_due(state, 100, now);
    set_due_aside(state, || Some(sessions.iter().map(|s| s.to_string()).collect()), now);
    agent_home::existing_homes_in(state).iter().for_each(|home| delete_aside(home));
}

#[test]
fn a_home_over_the_cap_loses_its_caches_and_nothing_else() {
    let tmp = tempfile::tempdir().unwrap();
    let full = home(tmp.path(), "p1");
    let gone = [
        put(&full, &[".npm", "_cacache", "content-v2", "a"], 60),
        put(&full, &[".cache", "pip", "a"], 60),
        put(&full, &["Library", "Caches", "ms-playwright", "a"], 1),
        put(&full, &["AppData", "Local", "npm-cache", "_cacache", "a"], 1),
        put(&full, &["go", "pkg", "mod", "m", "a.go"], 1),
    ];
    let kept = [
        put(&full, &[".claude", "projects", "p", "s.jsonl"], 500),
        put(&full, &[".claude", "projects", "p", "memory", "MEMORY.md"], 1),
        put(&full, &[".claude", ".credentials.json"], 1),
        put(&full, &[".codex", "sessions", "s.jsonl"], 1),
        put(&full, &[".local", "bin", "tool"], 500),
        put(&full, &[".npm-global", "lib", "a"], 1),
        put(&full, &["Library", "Caches", "other", "a"], 1),
        put(&full, &["go", "bin", "tool"], 1),
    ];
    let small = put(&home(tmp.path(), "p2"), &[".npm", "_cacache", "a"], 60);

    look_then_start(tmp.path(), &[], SystemTime::now());

    for path in &gone {
        assert!(!path.exists(), "{}", path.display());
    }
    for path in kept.iter().chain([&small]) {
        assert!(path.is_file(), "{}", path.display());
    }
    assert!(!tmp.path().join(DUE_FILE).exists());
    let left = std::fs::read_dir(&full).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains(ASIDE));
    assert_eq!(left.count(), 0);
}

#[test]
fn a_home_unused_for_a_month_loses_its_caches_until_it_is_used() {
    let tmp = tempfile::tempdir().unwrap();
    let cached = put(&home(tmp.path(), "p1"), &[".npm", "_cacache", "a"], 1);
    let later = SystemTime::now() + UNUSED + Duration::from_secs(60);
    assert_eq!(due(tmp.path(), &home(tmp.path(), "p1"), 100, SystemTime::now()), None);

    // Found unused, then used before the next start.
    note_due(tmp.path(), 100, later);
    assert!(tmp.path().join(DUE_FILE).is_file());
    note_use(tmp.path(), &home(tmp.path(), "p1"));
    process_lease::release_at(&lease(tmp.path(), &home(tmp.path(), "p1")));
    set_due_aside(tmp.path(), || Some(Vec::new()), SystemTime::now());
    assert!(cached.is_file());

    look_then_start(tmp.path(), &[], later);
    assert!(!cached.exists());

    // Without a cache an old home is not due at all.
    home(tmp.path(), "p2");
    assert_eq!(due(tmp.path(), &home(tmp.path(), "p2"), 100, later), None);
}

#[test]
fn a_home_a_session_or_another_process_uses_is_left_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let now = SystemTime::now();
    let of = |key: &str| put(&home(tmp.path(), "x").with_file_name(key), &[".npm", "_cacache", "a"], 200);
    let [p1, local, host, p10] = ["p1", "p1.local", "host", "p10"].map(of);
    // Another process: a lock this one does not own.
    let p2 = of("p2");
    let other = storage::FileLock::shared(&lease(tmp.path(), &home(tmp.path(), "p2"))).unwrap();

    look_then_start(tmp.path(), &["p1--agent-1", "root--shell-1"], now);
    for path in [&p1, &local, &host, &p2] {
        assert!(path.is_file(), "{}", path.display());
    }
    assert!(!p10.exists(), "p1's session is not p10's");

    // Nobody can tell what runs: nothing goes, and the note stays.
    note_due(tmp.path(), 100, now);
    set_due_aside(tmp.path(), || None, now);
    assert!(p1.is_file() && tmp.path().join(DUE_FILE).is_file());

    drop(other);
    look_then_start(tmp.path(), &[], now);
    for path in [&p1, &local, &host, &p2] {
        assert!(!path.exists(), "{}", path.display());
    }
}

#[test]
fn a_name_in_the_note_is_never_a_path() {
    let tmp = tempfile::tempdir().unwrap();
    home(tmp.path(), "p1");
    let outside = put(tmp.path(), &["outside", ".cache", "a"], 200);
    let note = [Due { home: "../outside".into(), unused: false }];
    storage::write_json_atomic(&tmp.path().join(DUE_FILE), &note).unwrap();
    set_due_aside(tmp.path(), || Some(Vec::new()), SystemTime::now());
    assert!(outside.is_file());
}

#[cfg(unix)]
#[test]
fn links_are_not_followed_and_read_only_go_modules_go() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let tmp = tempfile::tempdir().unwrap();
    let full = home(tmp.path(), "p1");
    let outside = put(tmp.path(), &["outside", "keep"], 500);
    symlink(tmp.path().join("outside"), full.join(".cache")).unwrap();
    std::fs::create_dir_all(full.join(".npm").join("_cacache")).unwrap();
    symlink(&outside, full.join(".npm").join("_cacache").join("a")).unwrap();
    assert_eq!(due(tmp.path(), &full, 100, SystemTime::now()), None, "what a link names is not the home's");

    let module = put(&full, &["go", "pkg", "mod", "m@v1", "a.go"], 200);
    std::fs::set_permissions(module.parent().unwrap(), std::fs::Permissions::from_mode(0o555)).unwrap();
    look_then_start(tmp.path(), &[], SystemTime::now());
    assert!(outside.is_file());
    assert_eq!(std::fs::read_dir(full.join("go").join("pkg")).unwrap().count(), 0);
}
