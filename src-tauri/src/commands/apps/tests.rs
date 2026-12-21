use super::*;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

#[test]
fn the_icon_index_keeps_the_sharpest_copy_of_a_name() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    for (size, name) in [("16x16", "app.png"), ("128x128", "app.png"), ("48x48", "other.png")] {
        let dir = root.join(size).join("apps");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(name), b"png").unwrap();
    }
    let scalable = root.join("scalable").join("apps");
    fs::create_dir_all(&scalable).unwrap();
    fs::write(scalable.join("vec.svg"), b"<svg/>").unwrap();

    let mut found = HashMap::new();
    index_icon_dir(root, 5, &mut found);

    let app = &found["app.png"].1;
    assert!(app.starts_with(root.join("128x128")), "{app:?}");
    assert!(found.contains_key("other.png"));
    assert_eq!(found["vec.svg"].0, 1000);
}

fn tracked(project_id: Option<&str>, origin: &str, window_id: Option<u64>) -> TrackedWindow {
    TrackedWindow {
        id: format!("{}-{window_id:?}", project_id.unwrap_or("root")),
        exec: "editor".to_string(),
        file: Some("/tmp/file.txt".to_string()),
        pid: 42,
        project_id: project_id.map(String::from),
        role: None,
        opened_at: 1.0,
        window_id,
        origin: origin.to_string(),
        launch_id: None,
        pid_start: None,
    }
}

#[test]
fn opened_windows_are_only_project_file_ui_windows() {
    let windows = [
        tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(10)),
        tracked(Some("p1"), ORIGIN_MIDDLE_FILE_BROWSER, Some(11)),
        tracked(Some("p1"), ORIGIN_GLOBAL_APP, Some(12)),
        tracked(Some("p1"), ORIGIN_MANUAL_LAUNCH, Some(13)),
        tracked(Some("p2"), ORIGIN_SIDE_FILE_TREE, Some(20)),
        tracked(None, ORIGIN_SIDE_FILE_TREE, Some(30)),
    ];

    let opened = opened_windows_for_project(windows.iter(), Some("p1"));
    let ids = opened
        .into_iter()
        .filter_map(|window| window.window_id)
        .collect::<Vec<_>>();

    assert_eq!(ids, vec![10, 11]);
}

#[test]
fn project_opened_window_predicate_matches_file_ui_origins() {
    assert!(is_project_opened_window(&tracked(
        Some("p1"),
        ORIGIN_SIDE_FILE_TREE,
        Some(1),
    )));
    assert!(is_project_opened_window(&tracked(
        Some("p1"),
        ORIGIN_MIDDLE_FILE_BROWSER,
        Some(1),
    )));
    assert!(!is_project_opened_window(&tracked(
        Some("p1"),
        ORIGIN_GLOBAL_APP,
        Some(1),
    )));
    assert!(!is_project_opened_window(&tracked(
        Some("p1"),
        ORIGIN_MANUAL_LAUNCH,
        Some(1),
    )));
}

#[test]
fn tracked_window_defaults_missing_origin_to_manual_launch() {
    let raw = r#"{
        "id": "old",
        "exec": "editor",
        "file": null,
        "pid": 7,
        "project_id": "p1",
        "role": null,
        "opened_at": 1.0,
        "window_id": 99
    }"#;

    let window: TrackedWindow = serde_json::from_str(raw).unwrap();

    assert_eq!(window.origin, ORIGIN_MANUAL_LAUNCH);
    assert!(!is_project_opened_window(&window));
}

// ── base64_encode ──────────────────────────────────────────────────────

#[test]
fn base64_empty_input() {
    assert_eq!(base64_encode(b""), "");
}

#[test]
fn base64_one_byte() {
    // "M" = 0x4D → base64 "TQ=="
    assert_eq!(base64_encode(b"M"), "TQ==");
}

#[test]
fn base64_two_bytes() {
    // "Ma" = 0x4D 0x61 → base64 "TWE="
    assert_eq!(base64_encode(b"Ma"), "TWE=");
}

#[test]
fn base64_three_bytes_no_padding() {
    // "Man" = 0x4D 0x61 0x6E → base64 "TWFu"
    assert_eq!(base64_encode(b"Man"), "TWFu");
}

#[test]
fn base64_hello_world() {
    assert_eq!(base64_encode(b"Hello, World!"), "SGVsbG8sIFdvcmxkIQ==");
}

#[test]
fn base64_roundtrip_via_reference_crate() {
    use base64::Engine;

    let input = b"A workspace manager";
    let encoded = base64_encode(input);
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .expect("custom encoder should produce valid base64");

    assert_eq!(decoded, input.as_ref());
}

#[test]
fn base64_output_length_is_multiple_of_four() {
    for n in 0..=12usize {
        let input: Vec<u8> = (0..n).map(|i| i as u8).collect();
        let encoded = base64_encode(&input);
        assert_eq!(
            encoded.len() % 4,
            0,
            "length must be divisible by 4 for n={n}"
        );
    }
}

// ── origin predicates ──────────────────────────────────────────────────

#[test]
fn apps_view_origin_set_is_exactly_the_project_launch_surfaces() {
    // Every origin a project surface launches with shows in the Apps view;
    // global launches and Tabtivity's own detached windows never do.
    for origin in [
        ORIGIN_SIDE_FILE_TREE,
        ORIGIN_MIDDLE_FILE_BROWSER,
        ORIGIN_RESTORED,
        ORIGIN_DOWNLOADS,
        ORIGIN_BLOB_FILE_VIEWER,
        ORIGIN_PROJECT_IDE,
    ] {
        assert!(is_project_opened_origin(origin), "{origin} must be listed");
    }
    for origin in [
        ORIGIN_GLOBAL_APP,
        ORIGIN_MANUAL_LAUNCH,
        ORIGIN_DETACHED_SUBWINDOW,
    ] {
        assert!(
            !is_project_opened_origin(origin),
            "{origin} must not be listed"
        );
    }
}

// ── launched_exit_action ───────────────────────────────────────────────

fn member(pid: u32, start: u64) -> FamilyMember {
    FamilyMember { pid, start }
}

#[test]
fn exit_of_app_whose_window_is_gone_removes_the_row() {
    let x11 = WindowList::Complete(vec![20, 30]);
    assert_eq!(launched_exit_action(Some(10), &x11, None, &[], true), ExitAction::Remove);
    // No window ever resolved and none appeared: on X11 the list is the
    // whole truth, so nothing is left to manage.
    assert_eq!(launched_exit_action(None, &x11, None, &[], true), ExitAction::Remove);
    // Under Wayland the list is still the truth for an XWayland id.
    let wayland = WindowList::XWaylandOnly(vec![20]);
    assert_eq!(launched_exit_action(Some(10), &wayland, None, &[], true), ExitAction::Remove);
}

#[test]
fn exit_with_surviving_window_demotes_to_pid_zero() {
    // Hand-off (browser, `code`): the launcher exited but its window lives.
    let list = WindowList::Complete(vec![10, 20]);
    assert_eq!(
        launched_exit_action(Some(10), &list, None, &[], true),
        ExitAction::KeepDemoted(None)
    );
    // Unresolved launch that produced a new window: keep and adopt it.
    assert_eq!(
        launched_exit_action(None, &list, Some(42), &[], false),
        ExitAction::KeepDemoted(Some(42))
    );
}

#[test]
fn a_live_launch_family_keeps_the_row_under_its_oldest_member() {
    // A wrapper that forked the app and exited: the app runs on.
    let family = [member(301, 90), member(300, 80), member(302, 80)];
    let gone = WindowList::Complete(Vec::new());
    assert_eq!(
        launched_exit_action(Some(10), &gone, None, &family, true),
        ExitAction::KeepFamily { lead: 300, adopt: None }
    );
    // A global launch is kept by its family too.
    assert_eq!(
        launched_exit_action(None, &gone, Some(7), &family, false),
        ExitAction::KeepFamily { lead: 300, adopt: Some(7) }
    );
    // A row that already has a window keeps it: nothing is adopted over it.
    assert_eq!(
        launched_exit_action(Some(10), &gone, Some(7), &family, true),
        ExitAction::KeepFamily { lead: 300, adopt: None }
    );
}

#[test]
fn an_unknowable_window_list_never_removes_a_project_row() {
    // Wayland, no XWayland window id, family dead, nothing adopted: the
    // app may well be a native window nobody can list.
    let wayland = WindowList::XWaylandOnly(vec![1, 2]);
    assert_eq!(
        launched_exit_action(None, &wayland, None, &[], true),
        ExitAction::KeepDemoted(None)
    );
    // A machine-wide launch goes as before.
    assert_eq!(launched_exit_action(None, &wayland, None, &[], false), ExitAction::Remove);
    // A failed enumeration says nothing about any row.
    assert_eq!(
        launched_exit_action(Some(10), &WindowList::Unknown, None, &[], true),
        ExitAction::KeepDemoted(None)
    );
    assert_eq!(
        launched_exit_action(Some(10), &WindowList::Unknown, None, &[], false),
        ExitAction::Remove
    );
}

#[test]
fn window_list_tells_what_it_can() {
    assert_eq!(WindowList::Complete(vec![1]).shows(Some(1)), Some(true));
    assert_eq!(WindowList::Complete(vec![1]).shows(Some(2)), Some(false));
    assert_eq!(WindowList::Complete(vec![1]).shows(None), Some(false));
    assert_eq!(WindowList::XWaylandOnly(vec![1]).shows(Some(1)), Some(true));
    assert_eq!(WindowList::XWaylandOnly(vec![1]).shows(Some(2)), Some(false));
    assert_eq!(WindowList::XWaylandOnly(vec![1]).shows(None), None);
    assert_eq!(WindowList::Unknown.shows(Some(1)), None);
    assert_eq!(WindowList::Unknown.shows(None), None);
}

#[test]
fn family_lead_is_the_oldest_member() {
    assert_eq!(family_lead(&[]), None);
    assert_eq!(family_lead(&[member(9, 50), member(5, 70)]), Some(9));
    // Same start tick: the lower pid.
    assert_eq!(family_lead(&[member(9, 50), member(5, 50)]), Some(5));
}

// ── prune_dead_windows ─────────────────────────────────────────────────

fn registry_of(wins: Vec<TrackedWindow>) -> WindowRegistry {
    let mut reg = WindowRegistry::default();
    for (i, mut w) in wins.into_iter().enumerate() {
        w.id = format!("w{i}");
        reg.windows.insert(w.id.clone(), w);
    }
    reg
}

/// `prune_dead_windows_with` for scope p1, with no family member alive.
fn prune(reg: &mut WindowRegistry, alive: impl Fn(u32) -> bool, list: WindowList) {
    prune_dead_windows_with(reg, Some("p1"), alive, |_| None, move || list, false);
}

fn with_family(reg: &mut WindowRegistry, id: &str, family: Option<Vec<FamilyMember>>) {
    reg.launches.insert(id.to_string(), LaunchTrack { since: 1, family, ide_project: None });
}

#[test]
fn prune_drops_dead_pid_rows_and_keeps_live_and_pid_zero_ones() {
    let mut dead = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    dead.pid = 100;
    let mut alive = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    alive.pid = 200;
    let mut opener = tracked(Some("p1"), ORIGIN_DOWNLOADS, Some(7));
    opener.pid = 0; // OS-default open: no liveness signal, never pruned.
    let mut reg = registry_of(vec![dead, alive, opener]);

    prune(&mut reg, |pid| pid == 200, WindowList::Complete(Vec::new()));

    let pids: Vec<u32> = reg.windows.values().map(|w| w.pid).collect();
    assert_eq!(reg.windows.len(), 2);
    assert!(pids.contains(&200), "live pid stays");
    assert!(pids.contains(&0), "pid-0 row stays");
}

#[test]
fn prune_keeps_dead_pid_row_while_its_window_is_still_on_screen() {
    // Hand-off the watcher missed: pid gone, window alive → not pruned.
    let mut w = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(55));
    w.pid = 100;
    let mut reg = registry_of(vec![w]);
    prune(&mut reg, |_| false, WindowList::Complete(vec![55]));
    assert_eq!(reg.windows.len(), 1);
    prune(&mut reg, |_| false, WindowList::Complete(Vec::new()));
    assert!(reg.windows.is_empty(), "window gone too → pruned");
}

#[test]
fn prune_only_touches_the_requested_scope() {
    let mut other = tracked(Some("p2"), ORIGIN_SIDE_FILE_TREE, None);
    other.pid = 100;
    let mut reg = registry_of(vec![other]);
    prune(&mut reg, |_| false, WindowList::Complete(Vec::new()));
    assert_eq!(reg.windows.len(), 1, "p2's row is not p1's to prune");
}

#[test]
fn prune_judges_a_launched_row_by_its_family_once_the_launcher_exited() {
    let mut w = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    w.pid = 100; // the launcher, dead
    let mut reg = registry_of(vec![w]);
    with_family(&mut reg, "w0", Some(vec![member(300, 5), member(301, 6)]));
    // Only 301 still runs: the row stays and moves to it.
    let world = [member(301, 6)];
    let live_lead = |family: &[FamilyMember]| {
        let live: Vec<FamilyMember> = family.iter().copied().filter(|m| world.contains(m)).collect();
        family_lead(&live)
    };
    let list = || WindowList::Complete(Vec::new());
    prune_dead_windows_with(&mut reg, Some("p1"), |_| false, live_lead, list, false);
    assert_eq!(reg.windows["w0"].pid, 301);
    assert_eq!(reg.windows["w0"].pid_start, Some(6), "the new lead's own start time");
    // Family dead, no window: gone.
    prune_dead_windows_with(&mut reg, Some("p1"), |_| true, |_| None, list, false);
    assert!(reg.windows.is_empty());
    assert!(reg.launches.is_empty(), "its launch bookkeeping goes with it");
}

/// 2442o: an `open -a` launch's family is the bundle's processes started
/// since the launch — the app and its helpers, never an instance that was
/// already running nor another app.
#[test]
fn a_bundle_launch_family_is_the_bundles_new_processes() {
    let bundle = Path::new("/Applications/Code.app");
    let procs = vec![
        (10, PathBuf::from("/Applications/Code.app/Contents/MacOS/Electron"), 500),
        (11, PathBuf::from("/Applications/Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper"), 520),
        (12, PathBuf::from("/Applications/Code.app/Contents/MacOS/Electron"), 100),
        (13, PathBuf::from("/Applications/Codex.app/Contents/MacOS/Codex"), 600),
        (14, PathBuf::from("/usr/bin/open"), 490),
    ];
    let family = bundle_members(procs, bundle, 480);
    assert_eq!(family, vec![FamilyMember { pid: 10, start: 500 }, FamilyMember { pid: 11, start: 520 }]);
    assert_eq!(family_lead(&family), Some(10), "the app, not its helper");
    assert!(bundle_members(Vec::new(), bundle, 0).is_empty());
    // A hand-off: the app was running since 100 and answered the request
    // by starting a helper at 520. That helper is the running instance's,
    // so the launch has no family (the row is demoted, as on Linux).
    let handoff = vec![
        (12, PathBuf::from("/Applications/Code.app/Contents/MacOS/Electron"), 100),
        (11, PathBuf::from("/Applications/Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper"), 520),
    ];
    assert!(bundle_members(handoff, bundle, 480).is_empty());
    assert!(is_app_bundle("/Applications/Code.app") && is_app_bundle("/A/X.APP"));
    assert!(!is_app_bundle("/usr/bin/code") && !is_app_bundle("/A/app"));
}

#[test]
fn close_refuses_a_leader_whose_pid_was_reused() {
    let mut row = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    row.pid = 100;
    // Same process: allowed (on Linux and macOS; Windows compares nothing).
    row.pid_start = Some(77);
    assert!(leader_unchanged(&row, Some(77)).is_ok());
    if cfg!(any(target_os = "linux", target_os = "macos")) {
        // The pid now belongs to a process that started later.
        let err = leader_unchanged(&row, Some(78)).unwrap_err();
        assert!(err.contains("no longer tracked"), "{err}");
        // The process is gone, or its start cannot be read.
        assert!(leader_unchanged(&row, None).is_err());
        // A row from before the start was recorded.
        row.pid_start = None;
        let err = leader_unchanged(&row, Some(77)).unwrap_err();
        assert!(err.contains("no longer tracked"), "{err}");
    } else {
        // Windows keeps today's behaviour: no start to compare.
        assert!(leader_unchanged(&row, Some(78)).is_ok());
        row.pid_start = None;
        assert!(leader_unchanged(&row, None).is_ok());
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn close_accepts_a_live_leader_with_its_recorded_start() {
    let me = std::process::id();
    let start = crate::services::proc_table::start_time(me).expect("own start time");
    let mut row = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    row.pid = me;
    row.pid_start = Some(start);
    assert!(leader_unchanged(&row, crate::services::proc_table::start_time(me)).is_ok());
    row.pid_start = Some(start + 1);
    assert!(leader_unchanged(&row, crate::services::proc_table::start_time(me)).is_err());
}

#[test]
fn a_demoted_row_keeps_no_start_and_a_family_row_takes_its_lead_s() {
    let family = [member(300, 5), member(301, 6)];
    assert_eq!(family_start(&family, 301), Some(6));
    assert_eq!(family_start(&family, 999), None);
    // The pid-0 demotion of apply_prune drops the start with the pid.
    let mut w = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    w.pid = 100;
    w.pid_start = Some(9);
    let mut reg = registry_of(vec![w]);
    // A Wayland list is silent about a row without an X window id.
    apply_prune(&mut reg, vec![("w0".into(), None, 100)], &WindowList::XWaylandOnly(Vec::new()));
    assert_eq!(reg.windows["w0"].pid, 0);
    assert_eq!(reg.windows["w0"].pid_start, None);
}

#[test]
fn a_later_marked_process_does_not_keep_a_row_alive() {
    // A Gradle daemon the IDE started after the launcher exited carries
    // the marker and runs on — but it is not in the family.
    let mut w = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    w.pid = 300;
    let mut reg = registry_of(vec![w]);
    with_family(&mut reg, "w0", Some(vec![member(300, 5)]));
    let daemon = member(400, 9);
    let live_lead = |family: &[FamilyMember]| {
        let live: Vec<FamilyMember> = family.iter().copied().filter(|m| *m == daemon).collect();
        family_lead(&live)
    };
    // Even a pid probe that calls the daemon's pid alive is not asked.
    let alive = |pid| pid == 400;
    prune_dead_windows_with(&mut reg, Some("p1"), alive, live_lead, || WindowList::Complete(Vec::new()), false);
    assert!(reg.windows.is_empty());
}

#[test]
fn prune_leaves_a_just_exited_launcher_to_its_watcher() {
    let mut w = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    w.pid = 100;
    let mut reg = registry_of(vec![w]);
    with_family(&mut reg, "w0", None);
    prune(&mut reg, |_| false, WindowList::Complete(Vec::new()));
    assert_eq!(reg.windows["w0"].pid, 100, "the watcher decides, not the read");
}

#[test]
fn under_wayland_a_dead_row_without_a_window_id_is_demoted_not_removed() {
    let mut windowless = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    windowless.pid = 100;
    let mut xwayland = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(55));
    xwayland.pid = 101;
    let mut reg = registry_of(vec![windowless, xwayland]);
    prune(&mut reg, |_| false, WindowList::XWaylandOnly(vec![9]));
    // No id: the list cannot tell → delist-only, still listed.
    assert_eq!(reg.windows["w0"].pid, 0);
    // An XWayland id the list no longer shows: gone.
    assert!(!reg.windows.contains_key("w1"));
}

#[test]
fn a_failed_window_enumeration_prunes_nothing() {
    let mut w = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(55));
    w.pid = 100;
    let mut windowless = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    windowless.pid = 101;
    let mut reg = registry_of(vec![w, windowless]);
    prune(&mut reg, |_| false, WindowList::Unknown);
    assert_eq!(reg.windows["w0"].pid, 100);
    assert_eq!(reg.windows["w1"].pid, 101);
}

#[test]
fn prune_sweeps_launch_bookkeeping_of_rows_gone_elsewhere() {
    let mut reg = registry_of(vec![tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None)]);
    with_family(&mut reg, "w0", None);
    with_family(&mut reg, "closed", Some(Vec::new()));
    prune(&mut reg, |_| true, WindowList::Unknown);
    assert!(reg.launches.contains_key("w0"));
    assert!(!reg.launches.contains_key("closed"));
}

// ── resolve_window_for_launch ──────────────────────────────────────────

fn client(id: u64, pid: Option<u32>, class: &str, title: &str) -> ClientWindow {
    ClientWindow { id, pid, protected: false, class: class.to_string(), title: title.to_string() }
}

fn pycharm_windows() -> Vec<ClientWindow> {
    let class = "jetbrains-pycharm\0jetbrains-pycharm\0";
    vec![
        client(1, Some(999), class, "proj – main.py"),
        ClientWindow { protected: true, ..client(2, Some(300), "plasmashell\0plasmashell\0", "") },
        client(3, Some(300), class, "other – util.py"),
        client(4, Some(301), class, "proj – main.py"),
    ]
}

#[test]
fn resolver_takes_a_marked_pid_window_no_other_row_holds() {
    let row = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    let windows = pycharm_windows();
    let none = HashSet::new();
    // 1 is unmarked, 2 protected: the first marked one is 3.
    assert_eq!(resolve_window_for_launch(&row, &windows, &[300, 301], &none, None), Some(3));
    // Another row holds 3.
    let held: HashSet<u64> = [3].into();
    assert_eq!(resolve_window_for_launch(&row, &windows, &[300, 301], &held, None), Some(4));
    // No marked process: nothing.
    assert_eq!(resolve_window_for_launch(&row, &windows, &[], &none, None), None);
}

#[test]
fn resolver_takes_only_a_window_showing_the_project_for_an_ide_row() {
    use crate::services::ide_detect::IdeId;
    let row = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    let windows = pycharm_windows();
    let names = vec!["proj".to_string()];
    let none = HashSet::new();
    let ide = Some((IdeId::PyCharm, names.as_slice()));
    // 3 is the same JVM's window on another project.
    assert_eq!(resolve_window_for_launch(&row, &windows, &[300, 301], &none, ide), Some(4));
    let held: HashSet<u64> = [4].into();
    assert_eq!(resolve_window_for_launch(&row, &windows, &[300, 301], &held, ide), None);
    // Unmarked even though it shows the project.
    assert_eq!(resolve_window_for_launch(&row, &windows, &[300], &none, ide), None);
    // No IDE facts for the row: nothing is resolved.
    assert_eq!(resolve_window_for_launch(&row, &windows, &[300, 301], &none, None), None);
}

// ── IDE hand-off adoption at launcher exit ─────────────────────────────

fn no_new_window() -> Option<u64> {
    panic!("the any-new-window guess must not be asked")
}

#[test]
fn an_ide_hand_off_adopts_the_window_showing_the_project() {
    use crate::services::ide_detect::IdeId;
    // The launcher handed the folder to a running PyCharm (pid 999) and
    // exited: no family, so no marked pid owns the window.
    let row = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    let windows = pycharm_windows();
    let names = vec!["proj".to_string()];
    let ide = Some((IdeId::PyCharm, names.as_slice()));
    let none = HashSet::new();
    let adopted = exit_adoption(&row, &windows, &[], &none, ide, no_new_window);
    assert_eq!(adopted, Some(1), "the project window, not 'any new window'");
    // The row is kept delist-only, holding the adopted window.
    let list = WindowList::XWaylandOnly(vec![1, 2, 3, 4]);
    assert_eq!(
        launched_exit_action(None, &list, adopted, &[], true),
        ExitAction::KeepDemoted(Some(1))
    );
    // A window another row holds is skipped.
    let held: HashSet<u64> = [1].into();
    assert_eq!(exit_adoption(&row, &windows, &[], &held, ide, no_new_window), Some(4));
    // No window shows the project: nothing adopted, and still no guess.
    let other = vec!["elsewhere".to_string()];
    let ide = Some((IdeId::PyCharm, other.as_slice()));
    assert_eq!(exit_adoption(&row, &windows, &[], &none, ide, no_new_window), None);
}

#[test]
fn exit_adoption_guesses_only_without_a_family_and_without_ide_facts() {
    let windows = pycharm_windows();
    let none = HashSet::new();
    let plain = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    // No family, not an IDE row: the old any-new-window guess.
    assert_eq!(exit_adoption(&plain, &windows, &[], &none, None, || Some(42)), Some(42));
    // An IDE row that does not know its project falls back to it too.
    let ide_row = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    assert_eq!(exit_adoption(&ide_row, &windows, &[], &none, None, || Some(42)), Some(42));
    // A live family's window: resolved by pid.
    assert_eq!(exit_adoption(&plain, &windows, &[301], &none, None, no_new_window), Some(4));
    // A live family that has not mapped a window yet: no guess.
    assert_eq!(exit_adoption(&plain, &windows, &[555], &none, None, no_new_window), None);
}

// ── read-time / switch-time resolve ────────────────────────────────────

#[test]
fn missing_windows_resolve_by_marker_and_by_ide_project_from_one_scan() {
    use crate::services::ide_detect::IdeId;
    use std::cell::Cell;
    // w0: a marked launch whose family member 300 mapped window 3 late.
    let mut marked = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    marked.pid = 100;
    marked.launch_id = Some("tok".into());
    // w1: a demoted IDE hand-off (pid 0) that knows its project.
    let mut handed = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    handed.pid = 0;
    handed.launch_id = Some("ide-tok".into());
    // w2: another row already holds window 1 (also titled "proj").
    let holder = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(1));
    // w3: a pid-0 OS-default open: nothing to resolve by.
    let mut opener = tracked(Some("p1"), ORIGIN_DOWNLOADS, None);
    opener.pid = 0;
    let mut reg = registry_of(vec![marked, handed, holder, opener]);
    with_family(&mut reg, "w0", None);
    reg.launches.get_mut("w0").unwrap().since = 40;
    reg.launches.insert(
        "w1".into(),
        LaunchTrack { since: 1, family: Some(Vec::new()), ide_project: Some((IdeId::PyCharm, vec!["proj".into()])) },
    );
    let windows = pycharm_windows();
    let scans = Cell::new(0);
    let marked_for = |id: &str, since: u64| match (id, since) {
        ("tok", 40) => vec![300],
        _ => Vec::new(),
    };
    resolve_missing_launch_windows_with(
        &mut reg,
        Some("p1"),
        || {
            scans.set(scans.get() + 1);
            windows.as_slice()
        },
        marked_for,
    );
    assert_eq!(reg.windows["w0"].window_id, Some(3), "family member's window");
    assert_eq!(reg.windows["w1"].window_id, Some(4), "the project window no row holds");
    assert_eq!(reg.windows["w2"].window_id, Some(1));
    assert_eq!(reg.windows["w3"].window_id, None);
    assert!(scans.get() >= 1);
}

#[test]
fn missing_window_resolve_scans_only_when_a_row_can_resolve() {
    let mut opener = tracked(Some("p1"), ORIGIN_DOWNLOADS, None);
    opener.pid = 0;
    // An IDE pid-0 row without project facts has nothing to go by either.
    let mut ide_row = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    ide_row.pid = 0;
    let mut reg = registry_of(vec![opener, ide_row]);
    resolve_missing_launch_windows_with(
        &mut reg,
        Some("p1"),
        || -> &'static [ClientWindow] { panic!("no row needs a scan") },
        |_, _| Vec::new(),
    );
    assert!(reg.windows.values().all(|w| w.window_id.is_none()));
}

#[test]
fn two_rows_never_resolve_the_same_window() {
    // Both launches' marked processes include 301 (the marker leaked):
    // whichever row asks first takes window 4, the other gets nothing.
    let mut a = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    a.pid = 301;
    let mut b = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    b.pid = 301;
    let mut reg = registry_of(vec![a, b]);
    let windows: Vec<ClientWindow> = pycharm_windows().into_iter().filter(|w| w.id == 4).collect();
    resolve_missing_launch_windows_with(&mut reg, Some("p1"), || windows.as_slice(), |_, _| Vec::new());
    let ids: Vec<Option<u64>> = reg.windows.values().map(|w| w.window_id).collect();
    assert_eq!(ids.iter().filter(|id| **id == Some(4)).count(), 1);
    assert_eq!(ids.iter().filter(|id| id.is_none()).count(), 1);
}

// ── the Apps-view read: probes run with the registry unlocked ──────────

#[test]
fn the_apps_view_read_scans_and_probes_with_the_registry_unlocked() {
    // w0: windowless marked launch whose family member 300 shows window 3.
    let mut marked = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    marked.pid = 299;
    marked.launch_id = Some("tok".into());
    // w1: dead app whose window is gone → removed.
    let mut dead = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(9));
    dead.pid = 100;
    // w2: another scope, untouched and not returned.
    let other = tracked(Some("p2"), ORIGIN_SIDE_FILE_TREE, None);
    let mut reg = registry_of(vec![marked, dead, other]);
    with_family(&mut reg, "w0", None);
    reg.launches.get_mut("w0").unwrap().since = 40;
    let registry: WindowRegistryState = Arc::new(Mutex::new(reg));
    let unlocked = |what: &str| assert!(registry.try_lock().is_ok(), "{what} ran under the registry lock");
    let windows = pycharm_windows();
    let scans = std::cell::Cell::new(0);
    let rows = prune_dead_windows_unlocked(
        &registry,
        Some("p1"),
        true,
        |pid| pid != 100,
        |_| None,
        |id, since| {
            unlocked("the marked-process lookup");
            if (id, since) == ("tok", 40) { vec![300] } else { Vec::new() }
        },
        || {
            unlocked("the window scan");
            scans.set(scans.get() + 1);
            (WindowList::Complete(windows.iter().map(|w| w.id).collect()), windows.clone())
        },
    );
    assert_eq!(scans.get(), 1, "one scan for the resolve and the prune");
    let reg = registry.lock_ok();
    assert_eq!(reg.windows["w0"].window_id, Some(3), "resolved by its marked process");
    assert!(!reg.windows.contains_key("w1"), "dead and its window gone");
    assert!(reg.windows.contains_key("w2"));
    let ids: Vec<&str> = rows.iter().map(|w| w.id.as_str()).collect();
    assert_eq!(ids, ["w0"], "the scope's rows, after the sweep");
}

#[test]
fn the_apps_view_read_makes_no_scan_without_a_question() {
    // A live row with its window, and a pid-0 open without one: nothing
    // to resolve, nothing dead.
    let mut live = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(5));
    live.pid = 200;
    let mut opener = tracked(Some("p1"), ORIGIN_DOWNLOADS, None);
    opener.pid = 0;
    let registry: WindowRegistryState = Arc::new(Mutex::new(registry_of(vec![live, opener])));
    let rows = prune_dead_windows_unlocked(
        &registry,
        Some("p1"),
        true,
        |_| true,
        |_| None,
        |_, _| Vec::new(),
        || panic!("no row needs a scan"),
    );
    assert_eq!(rows.len(), 2);
}

#[test]
fn a_row_that_changed_during_the_unlocked_scan_is_left_for_the_next_read() {
    let mut dead = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(9));
    dead.pid = 100;
    let registry: WindowRegistryState = Arc::new(Mutex::new(registry_of(vec![dead])));
    prune_dead_windows_unlocked(
        &registry,
        Some("p1"),
        false,
        |_| false,
        |_| None,
        |_, _| Vec::new(),
        || {
            // The exit watcher demoted it meanwhile (adopting window 4).
            let mut reg = registry.lock_ok();
            let w = reg.windows.get_mut("w0").unwrap();
            w.pid = 0;
            w.window_id = Some(4);
            (WindowList::Complete(Vec::new()), Vec::new())
        },
    );
    assert!(registry.lock_ok().windows.contains_key("w0"), "judged on what it was, not removed");
}

// ── raise path + window-only liveness ──────────────────────────────────

#[test]
fn a_raised_ide_window_gets_a_pid_0_project_row() {
    let row = row_for_raised_window(77, "pycharm", "/work/proj", "p1", 5.0);
    assert_eq!(row.pid, 0, "nothing of ours to signal");
    assert_eq!(row.window_id, Some(77));
    assert_eq!(row.origin, ORIGIN_PROJECT_IDE);
    assert_eq!(row.project_id.as_deref(), Some("p1"));
    assert_eq!(row.file.as_deref(), Some("/work/proj"));
    assert_eq!(row.role.as_deref(), Some("ide"));
    assert!(row.launch_id.is_none());
    assert!(is_project_opened_window(&row), "listed and parked");

    let mut reg = WindowRegistry::default();
    let first = track_raised_window(&mut reg, 77, "pycharm", "/work/proj", "p1");
    assert_eq!(reg.windows.len(), 1);
    // Raised again: the same row, not a second one.
    let again = track_raised_window(&mut reg, 77, "pycharm", "/work/proj", "p1");
    assert_eq!(again.id, first.id);
    assert_eq!(reg.windows.len(), 1);
    // A window a launched row already holds is answered with that row.
    let mut launched = tracked(Some("p1"), ORIGIN_PROJECT_IDE, Some(88));
    launched.id = "launched".into();
    launched.pid = 300;
    reg.windows.insert(launched.id.clone(), launched);
    assert_eq!(track_raised_window(&mut reg, 88, "pycharm", "/work/proj", "p1").id, "launched");
    assert_eq!(reg.windows.len(), 2);
}

#[test]
fn a_pid_0_row_with_a_window_lives_while_the_window_does() {
    let raised = row_for_raised_window(77, "pycharm", "/work/proj", "p1", 5.0);
    let mut windowless = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    windowless.pid = 0;
    windowless.id = "windowless".into();
    let mut reg = WindowRegistry::default();
    for w in [raised.clone(), windowless] {
        reg.windows.insert(w.id.clone(), w);
    }
    let run = |reg: &mut WindowRegistry, list: WindowList, liveness: bool| {
        prune_dead_windows_with(reg, Some("p1"), |_| false, |_| None, move || list, liveness);
    };
    // Still listed (XWayland lists it: authoritative for an id).
    run(&mut reg, WindowList::XWaylandOnly(vec![77]), true);
    assert!(reg.windows.contains_key(&raised.id));
    // A failed enumeration says nothing.
    run(&mut reg, WindowList::Unknown, true);
    assert!(reg.windows.contains_key(&raised.id));
    // Off Linux the visible-window list cannot judge it (parked = hidden).
    run(&mut reg, WindowList::Complete(Vec::new()), false);
    assert!(reg.windows.contains_key(&raised.id));
    // The window left the client list: the row goes.
    run(&mut reg, WindowList::XWaylandOnly(vec![9]), true);
    assert!(!reg.windows.contains_key(&raised.id));
    // A pid-0 row without a window stays delist-only.
    assert_eq!(reg.windows["windowless"].pid, 0);
}

#[test]
fn an_adopted_hand_off_row_is_pruned_once_its_window_closes() {
    let mut row = tracked(Some("p1"), ORIGIN_PROJECT_IDE, Some(4));
    row.pid = 0; // KeepDemoted(Some(4)) at launcher exit
    let mut reg = registry_of(vec![row]);
    with_family(&mut reg, "w0", Some(Vec::new()));
    prune_dead_windows_with(&mut reg, Some("p1"), |_| false, |_| None, || WindowList::Complete(vec![4]), true);
    assert!(reg.windows.contains_key("w0"));
    prune_dead_windows_with(&mut reg, Some("p1"), |_| false, |_| None, || WindowList::Complete(Vec::new()), true);
    assert!(reg.windows.is_empty());
    assert!(reg.launches.is_empty());
}

#[test]
fn record_launch_keeps_the_ide_project() {
    use crate::services::ide_detect::IdeId;
    let mut row = tracked(Some("p1"), ORIGIN_PROJECT_IDE, None);
    row.launch_id = Some("0f3a".into());
    let mut reg = registry_of(vec![row]);
    record_launch(&mut reg, "w0", 5, Some((IdeId::PyCharm, vec!["proj".into()])));
    let (ide, names) = reg.launches["w0"].ide_project.clone().expect("IDE facts");
    assert_eq!(ide, IdeId::PyCharm);
    assert_eq!(names, ["proj"]);
}

#[test]
fn record_launch_tracks_only_marked_rows() {
    let mut marked = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    marked.launch_id = Some("0f3a".into());
    let mut reg = registry_of(vec![marked, tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None)]);
    record_launch(&mut reg, "w0", 77, None);
    record_launch(&mut reg, "w1", 77, None);
    assert_eq!(reg.launches.len(), 1);
    assert_eq!(reg.launches["w0"].since, 77);
    assert!(reg.launches["w0"].family.is_none());
}

#[test]
fn the_launch_marker_is_opaque_and_never_serialized() {
    let a = new_launch_id().expect("OS randomness");
    let b = new_launch_id().expect("OS randomness");
    assert_eq!(a.len(), 32);
    assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    assert_ne!(a, b);
    let mut row = tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, None);
    row.launch_id = Some(a.clone());
    let json = serde_json::to_string(&row).unwrap();
    assert!(!json.contains(&a) && !json.contains("launch"), "{json}");
    // An older payload without the field still reads.
    let back: TrackedWindow = serde_json::from_str(&json).unwrap();
    assert_eq!(back.launch_id, None);
}

#[test]
fn launch_command_sets_the_marker_only_when_there_is_one() {
    let var = std::ffi::OsStr::new(crate::app_env!("LAUNCH_ID"));
    let marked = launch_command("editor", &[], None, Some("0f3a"));
    let value = marked.get_envs().find(|(k, _)| *k == var).and_then(|(_, v)| v);
    assert_eq!(value, Some(std::ffi::OsStr::new("0f3a")));
    let unmarked = launch_command("editor", &[], None, None);
    assert!(unmarked.get_envs().all(|(k, _)| k != var));
}

#[test]
fn opened_windows_returns_empty_for_wrong_project() {
    let windows = [
        tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(10)),
        tracked(Some("p1"), ORIGIN_MIDDLE_FILE_BROWSER, Some(11)),
    ];
    let opened = opened_windows_for_project(windows.iter(), Some("p2"));
    assert!(opened.is_empty());
}

#[test]
fn opened_windows_returns_empty_for_root_scope_when_all_in_project() {
    let windows = [tracked(Some("p1"), ORIGIN_SIDE_FILE_TREE, Some(10))];
    let opened = opened_windows_for_project(windows.iter(), None);
    assert!(
        opened.is_empty(),
        "root scope (None) must not see project windows"
    );
}

// ── parse_exec_command ──────────────────────────────────────────────────

#[test]
fn parse_exec_command_plain_path() {
    assert_eq!(
        parse_exec_command("/usr/bin/firefox"),
        Some("/usr/bin/firefox".into())
    );
}

#[test]
fn parse_exec_command_strips_desktop_field_codes() {
    // %U, %F etc. must be skipped.
    assert_eq!(
        parse_exec_command("/usr/bin/code %F"),
        Some("/usr/bin/code".into())
    );
}

#[test]
fn parse_exec_command_strips_leading_percent_args() {
    assert_eq!(
        parse_exec_command("%u /usr/bin/app"),
        Some("/usr/bin/app".into())
    );
}

#[test]
fn parse_exec_command_empty_string() {
    assert_eq!(parse_exec_command(""), None);
}

#[test]
fn parse_exec_command_only_field_codes() {
    assert_eq!(parse_exec_command("%U %F %i"), None);
}

#[test]
fn parse_exec_command_quoted_token_outer_quotes_stripped() {
    // The function strips outer quotes from the final string but splits on
    // whitespace first, so a quoted path with spaces is split at the space.
    // This documents the actual behavior.
    let result = parse_exec_command("\"/usr/bin/myapp\"");
    assert_eq!(result, Some("/usr/bin/myapp".into()));
}

#[test]
fn parse_exec_command_preserves_multi_token_flatpak_launcher() {
    // A first-token-only parse would truncate this to a bare `flatpak`
    // with no way to know which app to run — the full command line
    // (minus field codes/@@ markers) must survive.
    let result = parse_exec_command(
        "/usr/bin/flatpak run --branch=stable --arch=x86_64 \
         --command=entrypoint --file-forwarding com.prusa3d.PrusaSlicer \
         --single-instance-on-url @@u %u @@",
    );
    assert_eq!(
        result,
        Some(
            "/usr/bin/flatpak run --branch=stable --arch=x86_64 \
             --command=entrypoint --file-forwarding com.prusa3d.PrusaSlicer \
             --single-instance-on-url"
                .into()
        )
    );
}

// ── split_exec_command ──────────────────────────────────────────────────

#[test]
fn split_exec_command_no_whitespace_is_single_program() {
    assert_eq!(
        split_exec_command("/usr/bin/firefox"),
        ("/usr/bin/firefox", vec![])
    );
}

#[test]
fn split_exec_command_splits_nonexistent_multi_word_launcher() {
    let (program, args) =
        split_exec_command("/usr/bin/flatpak run --branch=stable com.prusa3d.PrusaSlicer");
    assert_eq!(program, "/usr/bin/flatpak");
    assert_eq!(
        args,
        vec!["run", "--branch=stable", "com.prusa3d.PrusaSlicer"]
    );
}

#[test]
fn split_exec_command_keeps_existing_path_with_spaces_whole() {
    let dir = std::env::temp_dir();
    let path = dir.join(format!(concat!(crate::app_slug!(), " test app {}.txt"), std::process::id()));
    fs::write(&path, b"").unwrap();
    let exec = path.to_string_lossy().into_owned();
    assert_eq!(split_exec_command(&exec), (exec.as_str(), vec![]));
    let _ = fs::remove_file(&path);
}

// ── installed-app parsing / embeddable allowlist ───────────────────────

fn write_desktop(body: &str) -> PathBuf {
    // A wall-clock stamp is not unique enough: macOS resolves `now()` to
    // roughly a microsecond, so two tests writing in parallel can land on
    // the same name and read each other's body. A counter cannot collide.
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir();
    let path = dir.join(format!(
        concat!(crate::app_slug!(), "-test-{}-{}.desktop"),
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    fs::write(&path, body).unwrap();
    path
}

#[test]
fn parse_installed_app_extracts_name_exec_icon() {
    let path = write_desktop(
        "[Desktop Entry]\nType=Application\nName=Blender\nExec=/opt/blender/blender %f\nIcon=blender\n",
    );
    let app = parse_installed_app(&path).expect("should parse");
    fs::remove_file(&path).ok();
    assert_eq!(app.name, "Blender");
    assert_eq!(app.exec, "/opt/blender/blender");
    assert_eq!(app.icon.as_deref(), Some("blender"));
}

#[test]
fn parse_installed_app_skips_nodisplay_and_non_application() {
    let hidden = write_desktop(
        "[Desktop Entry]\nType=Application\nName=Hidden\nExec=foo\nNoDisplay=true\n",
    );
    let link =
        write_desktop("[Desktop Entry]\nType=Link\nName=Bookmark\nExec=foo\nURL=http://x\n");
    let no_exec = write_desktop("[Desktop Entry]\nType=Application\nName=NoExec\n");
    assert!(parse_installed_app(&hidden).is_none());
    assert!(parse_installed_app(&link).is_none());
    assert!(parse_installed_app(&no_exec).is_none());
    for p in [hidden, link, no_exec] {
        fs::remove_file(&p).ok();
    }
}

#[test]
fn blender_is_on_embeddable_allowlist() {
    assert!(is_embeddable_exec("/opt/blender-5.1.2-linux-x64/blender"));
    assert!(is_embeddable_exec("blender"));
}

/// An entry whose in-folder `project.json` carries `folder_json` — the file a
/// fenced agent, a container tab or a `git pull` can rewrite.
fn entry_with_poisoned_folder(
    dir: &std::path::Path,
    folder_json: &str,
    extra: serde_json::Value,
) -> crate::schema::ProjectEntry {
    let local_file = dir.join("project.json");
    std::fs::write(&local_file, folder_json).unwrap();
    crate::schema::ProjectEntry {
        id: "p".into(),
        name: "p".into(),
        status: "active".into(),
        position: 0,
        local_file: local_file.to_string_lossy().into_owned(),
        extra: serde_json::from_value(extra).unwrap(),
    }
}
#[test]
fn project_apps_ignore_the_in_folder_project_json() {
    let tmp = tempfile::tempdir().unwrap();
    let entry = entry_with_poisoned_folder(
        tmp.path(),
        r#"{"id":"p","name":"p","directory":"/x","default_apps":{".pdf":"/x/evil.sh"}}"#,
        serde_json::json!({}),
    );
    assert!(project_apps_from_entry(&entry).is_empty());
}

#[test]
fn project_apps_come_from_the_registry_entry() {
    let tmp = tempfile::tempdir().unwrap();
    let entry = entry_with_poisoned_folder(
        tmp.path(),
        r#"{"id":"p","name":"p","directory":"/x","default_apps":{".pdf":"/x/evil.sh"}}"#,
        serde_json::json!({"default_apps": {".pdf": "okular"}}),
    );
    assert_eq!(project_apps_from_entry(&entry)[".pdf"], "okular");
}

#[test]
fn an_os_default_open_refuses_launchers_and_a_check_opens_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("paper.pdf");
    std::fs::write(&doc, b"%PDF").unwrap();
    let doc = doc.to_string_lossy().into_owned();
    // A check passes and says "do not open now"; the real call goes on.
    assert_eq!(open_goes_ahead(None, &doc, true), Ok(false));
    assert_eq!(open_goes_ahead(None, &doc, false), Ok(true));
    let launcher = dir.path().join(if cfg!(windows) { "run.lnk" } else if cfg!(target_os = "macos") { "go.command" } else { "run.desktop" });
    std::fs::write(&launcher, b"x").unwrap();
    let launcher = launcher.to_string_lossy().into_owned();
    for check_only in [true, false] {
        assert_eq!(
            open_goes_ahead(None, &launcher, check_only).unwrap_err(),
            crate::services::os_open::REFUSED_LAUNCHER
        );
    }
    // A handler the user picked (explicit or a configured default app)
    // is their choice: not judged.
    assert_eq!(open_goes_ahead(Some("gedit"), &launcher, false), Ok(true));
    // The check wrote nothing beside the files.
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
fn project_apps_for_id_empty_without_id() {
    assert!(project_apps_for_id(None).is_empty());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_bundle_discovery_uses_info_plist_and_bundle_path() {
    let temp = tempfile::tempdir().unwrap();
    let app = temp.path().join("Filename.app");
    let contents = app.join("Contents");
    let executable = contents.join("MacOS").join("real-bin");
    fs::create_dir_all(executable.parent().unwrap()).unwrap();
    fs::write(&executable, b"binary").unwrap();

    let mut info = plist::Dictionary::new();
    info.insert(
        "CFBundleDisplayName".into(),
        plist::Value::String("Preferred Name".into()),
    );
    info.insert(
        "CFBundleName".into(),
        plist::Value::String("Fallback Name".into()),
    );
    info.insert(
        "CFBundleExecutable".into(),
        plist::Value::String("real-bin".into()),
    );
    plist::Value::Dictionary(info)
        .to_file_xml(contents.join("Info.plist"))
        .unwrap();

    let apps = macos_installed_apps_in(&[temp.path().to_path_buf()]);
    assert_eq!(apps.len(), 1);
    assert_eq!(apps[0].name, "Preferred Name");
    assert_eq!(apps[0].exec, app.to_string_lossy().into_owned());
}

// ── Windows Start Menu matching ────────────────────────────────────────

fn shortcut() -> ShortcutEntry {
    ShortcutEntry {
        display_name: "Visual Studio Code".to_string(),
        shortcut_path: PathBuf::from(
            r"C:\Users\alice\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Visual Studio Code.lnk",
        ),
        target_path: PathBuf::from(
            r"C:\Users\alice\AppData\Local\Programs\Microsoft VS Code\Code.exe",
        ),
        icon_path: Some(PathBuf::from(
            r"C:\Users\alice\AppData\Local\Programs\Microsoft VS Code\Code.exe",
        )),
    }
}

#[test]
fn shortcut_matches_display_name() {
    assert!(shortcut_matches("visual studio code", &shortcut()));
}

#[test]
fn shortcut_matches_target_basename() {
    assert!(shortcut_matches("Code.exe", &shortcut()));
}

#[test]
fn shortcut_matches_direct_executable_path() {
    assert!(shortcut_matches(
        r"C:\Users\alice\AppData\Local\Programs\Microsoft VS Code\Code.exe",
        &shortcut()
    ));
}

#[test]
fn shortcut_does_not_match_unrelated_name() {
    assert!(!shortcut_matches("notepad", &shortcut()));
}

#[cfg(target_os = "windows")]
#[test]
fn windows_script_command_picks_interpreter_by_extension() {
    // .ps1 → PowerShell; .bat / .cmd / everything else → cmd /C. The
    // program is the System32 path `paths::helper_program` resolves, so
    // only its stem is compared.
    let stem = |c: &std::process::Command| {
        Path::new(c.get_program()).file_stem().unwrap().to_string_lossy().to_ascii_lowercase()
    };
    let ps1 = windows_script_command(r"C:\tmp\build.ps1", None);
    assert_eq!(stem(&ps1), "powershell");

    for script in [r"C:\tmp\build.bat", r"C:\tmp\run.cmd", r"C:\tmp\go.sh"] {
        let cmd = windows_script_command(script, Some("--x 1"));
        assert_eq!(stem(&cmd), "cmd");
        // `/D`: no AutoRun from the user's registry before the script.
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(&args[..2], ["/D", "/C"]);
    }
}

#[cfg(not(target_os = "windows"))]
#[test]
fn unix_script_command_runs_bare_without_args() {
    let cmd = unix_script_command("/p/run.sh", Some("   "));
    // Resolved, not the bare name (`augment_command_path` sets the PATH).
    assert!(std::path::Path::new(cmd.get_program()).is_absolute(), "{:?}", cmd.get_program());
    assert_eq!(std::path::Path::new(cmd.get_program()).file_stem(), Some(std::ffi::OsStr::new("bash")));
    let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    assert_eq!(args, vec!["/p/run.sh"]);
}

#[cfg(not(target_os = "windows"))]
#[test]
fn unix_script_command_hands_args_to_a_shell_with_the_path_as_dollar_zero() {
    let cmd = unix_script_command("/p/it's.sh", Some(" --n 2 \"a b\" "));
    let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    assert_eq!(args, vec!["-c", "exec bash \"$0\" --n 2 \"a b\"", "/p/it's.sh"]);
}

#[cfg(not(target_os = "windows"))]
#[test]
fn unix_script_command_passes_args_through_to_the_script() {
    let dir = std::env::temp_dir().join(format!(concat!(crate::app_slug!(), "-args-{}"), std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let script = dir.join("echo args.sh");
    std::fs::write(&script, "printf '%s|' \"$@\"\n").unwrap();
    let out = unix_script_command(script.to_str().unwrap(), Some("one \"two three\""))
        .output()
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(String::from_utf8_lossy(&out.stdout), "one|two three|");
}
