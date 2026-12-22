use super::*;

fn tab(key: &str, label: &str) -> TabEntry {
    let mut extra = HashMap::new();
    extra.insert("kind".to_string(), Value::String("shell".to_string()));
    TabEntry {
        key: key.to_string(),
        label: label.to_string(),
        cmd: String::new(),
        cwd: "/tmp".to_string(),
        session_id: None,
        extra,
    }
}

fn ids(tabs: &[TabEntry]) -> Vec<&str> {
    tabs.iter().filter_map(tab_id).collect()
}

fn labels(tabs: &[TabEntry]) -> Vec<&str> {
    tabs.iter().map(|t| t.label.as_str()).collect()
}

fn client(base: u64, tabs: Vec<TabEntry>) -> ClientSync {
    ClientSync { base_version: base, tabs, allow_clear: true, ..Default::default() }
}

fn file() -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sessions").join("p").join("terminals.json");
    (dir, path)
}

#[test]
fn a_legacy_file_is_adopted_once_with_ids_and_version_one() {
    let (_dir, path) = file();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        &path,
        r#"{"tabLayout":[{"key":"k1","label":"A","cmd":"","cwd":"/tmp","kind":"shell"},{"key":"k2","label":"B","cmd":"","cwd":"/tmp"}],"activeTabIndex":1,"tabGroups":{"type":"group","tabKeys":["k1","k2"],"activeKey":"k2"},"openApps":[]}"#,
    )
    .unwrap();
    let snap = snapshot_in(&path).unwrap();
    assert_eq!(snap.version, 1);
    assert_eq!(snap.session.tab_layout.len(), 2);
    assert!(snap.session.tab_layout.iter().all(|t| tab_id(t).is_some()));
    assert_eq!(snap.session.active_tab_index, 1, "the client's layout survived");
    assert!(snap.session.tab_groups.is_some());
    let again = snapshot_in(&path).unwrap();
    assert_eq!(ids(&again.session.tab_layout), ids(&snap.session.tab_layout), "ids are stable");
    assert_eq!(again.version, 1);
    // An absent file is version 0 and grows no file.
    let (_dir, empty) = file();
    assert_eq!(snapshot_in(&empty).unwrap().version, 0);
    assert!(!empty.exists());
}

#[test]
fn a_first_sync_creates_the_tabs_and_hands_back_their_ids() {
    let (_dir, path) = file();
    let out = sync_in(&path, "p", client(0, vec![tab("k1", "A"), tab("k2", "B")])).unwrap();
    assert_eq!(out.version, 2, "adopted (1) then written (2)");
    assert!(!out.stale);
    assert_eq!(out.tabs.iter().map(|t| t.key.as_str()).collect::<Vec<_>>(), ["k1", "k2"]);
    assert!(out.tabs.iter().all(|t| tab_id(t).is_some()));
    assert_eq!(out.ops.iter().filter(|op| matches!(op, Op::Created { .. })).count(), 2);
    // Nothing changed: nothing written, same version.
    let same = sync_in(&path, "p", client(out.version, out.tabs.clone())).unwrap();
    assert_eq!(same.version, out.version);
    assert!(same.ops.is_empty());
}

/// The plan's owner test: two clients rename, reorder and close tabs
/// concurrently, and the final set is the owner's, with no tab lost.
#[test]
fn two_clients_edit_the_same_scope_and_neither_loses_the_others_tabs() {
    let (_dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![tab("a", "A"), tab("b", "B"), tab("c", "C")])).unwrap();
    let base = seeded.version;
    let [a, b, c] = [&seeded.tabs[0], &seeded.tabs[1], &seeded.tabs[2]].map(|t| t.clone());

    // Client 1 (the desktop) renames A, closes B, opens D.
    let mut a1 = a.clone();
    a1.label = "A renamed".into();
    let one = sync_in(&path, "p", client(base, vec![a1.clone(), c.clone(), tab("d", "D")])).unwrap();
    assert_eq!(labels(&one.tabs), ["A renamed", "C", "D"]);
    assert!(one.ops.contains(&Op::Closed { id: tab_id(&b).unwrap().to_string() }));

    // Client 2 (a phone through the sidecar) still holds the seeded set:
    // it reorders C before A, colours C, and opens E — never having seen
    // client 1's changes.
    let mut c2 = c.clone();
    c2.extra.insert("color".into(), Value::String("blue".into()));
    let two = sync_in(&path, "p", client(base, vec![c2, a.clone(), b.clone(), tab("e", "E")])).unwrap();
    assert!(two.stale, "its base was behind");
    let final_labels = labels(&two.tabs);
    assert!(!final_labels.contains(&"B"), "B stays closed: {final_labels:?}");
    assert!(final_labels.contains(&"D"), "D, created by client 1, survives: {final_labels:?}");
    assert!(final_labels.contains(&"E"), "E, created by client 2, lands: {final_labels:?}");
    assert!(
        final_labels.iter().position(|l| *l == "C") < final_labels.iter().position(|l| l.starts_with('A')),
        "client 2's order applies to the tabs it knew: {final_labels:?}"
    );
    let c_now = two.tabs.iter().find(|t| t.label == "C").unwrap();
    assert_eq!(c_now.extra["color"], "blue");
    // Client 2 sent A's old label, but client 1 renamed A after client 2's
    // base: that copy is older knowledge, and the rename stands.
    assert!(final_labels.contains(&"A renamed"), "{final_labels:?}");
    assert_eq!(two.tabs.len(), 4);

    // Both clients converge on the stored set from here.
    let three = sync_in(&path, "p", client(two.version, two.tabs.clone())).unwrap();
    assert!(three.ops.is_empty());
    assert_eq!(three.version, two.version);
}

#[test]
fn a_tab_created_after_the_clients_base_keeps_its_place() {
    let (_dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![tab("a", "A"), tab("b", "B")])).unwrap();
    let base = seeded.version;
    // Someone else inserts X between A and B.
    let mut with_x = seeded.tabs.clone();
    with_x.insert(1, tab("x", "X"));
    sync_in(&path, "p", client(base, with_x)).unwrap();
    // The first client, unaware of X, only renames B.
    let mut renamed = seeded.tabs.clone();
    renamed[1].label = "B2".into();
    let out = sync_in(&path, "p", client(base, renamed)).unwrap();
    assert_eq!(labels(&out.tabs), ["A", "X", "B2"]);
    assert!(out.ops.contains(&Op::Updated { id: tab_id(&seeded.tabs[1]).unwrap().to_string() }));
    assert!(!out.ops.iter().any(|op| matches!(op, Op::Closed { .. })));
}

#[test]
fn an_empty_snapshot_only_clears_when_the_client_vouches_for_it() {
    let (_dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![tab("a", "A")])).unwrap();
    let nothing_loaded = ClientSync { base_version: seeded.version, tabs: vec![], allow_clear: false, ..Default::default() };
    let out = sync_in(&path, "p", nothing_loaded).unwrap();
    assert_eq!(labels(&out.tabs), ["A"]);
    assert_eq!(out.version, seeded.version);
    let out = sync_in(&path, "p", client(seeded.version, vec![])).unwrap();
    assert!(out.tabs.is_empty());
    assert_eq!(out.ops, vec![Op::Closed { id: tab_id(&seeded.tabs[0]).unwrap().to_string() }]);
    let stored = read_session(&path).unwrap();
    assert!(stored.tab_groups.is_none(), "an empty set drops the tree");
    assert_eq!(tombstones(&stored).len(), 1);
}

#[test]
fn a_close_by_another_client_is_not_undone_by_a_stale_snapshot() {
    let (_dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![tab("a", "A"), tab("b", "B")])).unwrap();
    let base = seeded.version;
    sync_in(&path, "p", client(base, vec![seeded.tabs[0].clone()])).unwrap(); // closes B
    // A stale client that still lists B does not bring it back...
    let out = sync_in(&path, "p", client(base, seeded.tabs.clone())).unwrap();
    assert_eq!(labels(&out.tabs), ["A"]);
    // ...but a client that saw the close may deliberately re-open it.
    let out = sync_in(&path, "p", client(out.version, seeded.tabs.clone())).unwrap();
    assert_eq!(labels(&out.tabs), ["A", "B"]);
    assert!(out.ops.iter().any(|op| matches!(op, Op::Created { .. })));
}

#[test]
fn the_whole_snapshot_save_is_refused_once_the_scope_is_owned() {
    let (_dir, path) = file();
    assert!(!is_owned(&read_session(&path).unwrap()));
    sync_in(&path, "p", client(0, vec![tab("a", "A")])).unwrap();
    let stored = read_session(&path).unwrap();
    assert!(is_owned(&stored));
    assert_eq!(version_of(&stored), 2);
}

#[test]
fn a_backend_edit_bumps_the_version_and_tombstones_what_it_dropped() {
    let (_dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![tab("a", "A"), tab("b", "B")])).unwrap();
    let stored = edit_in(&path, "p", |session| {
        session.tab_layout.retain(|t| t.label != "B");
        session.tab_layout.push(tab("n", "New"));
        Ok(())
    })
    .unwrap();
    assert_eq!(version_of(&stored), seeded.version + 1);
    assert_eq!(labels(&stored.tab_layout), ["A", "New"]);
    assert!(stored.tab_layout.iter().all(|t| tab_id(t).is_some()));
    assert_eq!(tombstones(&stored)[0].id, tab_id(&seeded.tabs[1]).unwrap());
    let mut raw = serde_json::to_value(&stored).unwrap();
    bump_raw_version(&mut raw);
    assert_eq!(raw[VERSION_KEY], seeded.version + 2);
}

/// A schedule binding is never minted for the chat assistant's scope, in any
/// spelling of its id (they all name one folder on a case-folding filesystem).
#[test]
fn no_schedule_binding_is_minted_for_any_spelling_of_the_assistant_scope() {
    for scope in ["assistant", "Assistant", " assistant", "ASSISTANT"] {
        let mut chat = tab("c", "Chat");
        chat.extra.insert("kind".to_string(), Value::String("agent".to_string()));
        mint_for_created(scope, &mut chat);
        assert!(extra_str(&chat, SCHEDULE_TARGET_KEY).is_none(), "{scope:?}");
        assert!(extra_str(&chat, TMUX_SESSION_KEY).is_some(), "{scope:?}: the pty tab still gets its session");
    }
    let mut project = tab("c", "Chat");
    project.extra.insert("kind".to_string(), Value::String("agent".to_string()));
    mint_for_created("p1", &mut project);
    assert!(extra_str(&project, SCHEDULE_TARGET_KEY).is_some());
}

fn pty_tab(key: &str, label: &str, tmux: &str) -> TabEntry {
    let mut t = tab(key, label);
    t.extra.insert("tmuxSession".to_string(), Value::String(tmux.to_string()));
    t
}

/// H1b: an edit written by another writer (the sidecar, with no window
/// open) while a window holds an older copy survives that window's next
/// sync — the window's copy is older knowledge, not an edit — and the
/// window's own later edit wins.
#[test]
fn a_change_written_after_the_clients_base_is_kept_over_its_stale_copy() {
    let (_dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![pty_tab("a", "A", concat!(crate::app_slug!(), "-p--shell-1")), pty_tab("b", "B", concat!(crate::app_slug!(), "-p--agent-2"))])).unwrap();
    let base = seeded.version;
    // The other writer renames and colours A and closes B.
    edit_in(&path, "p", |session| {
        let a = session.tab_layout.iter_mut().find(|t| tmux_of(t) == Some(concat!(crate::app_slug!(), "-p--shell-1"))).unwrap();
        a.label = "From the phone".into();
        a.extra.insert("color".into(), Value::String("teal".into()));
        session.tab_layout.retain(|t| tmux_of(t) != Some(concat!(crate::app_slug!(), "-p--agent-2")));
        Ok(())
    })
    .unwrap();
    // The window's debounced save still carries the seeded copies.
    let out = sync_in(&path, "p", client(base, seeded.tabs.clone())).unwrap();
    assert!(out.stale);
    assert_eq!(labels(&out.tabs), ["From the phone"], "B stays closed, A keeps the other writer's name");
    assert_eq!(out.tabs[0].extra["color"], "teal");
    assert!(out.ops.is_empty(), "nothing the window sent was newer: {:?}", out.ops);
    // Having taken the answer, the window renames A itself: that lands.
    let mut mine = out.tabs.clone();
    mine[0].label = "Mine".into();
    let out = sync_in(&path, "p", client(out.version, mine)).unwrap();
    assert_eq!(labels(&out.tabs), ["Mine"]);
    // An edit that changed nothing about a tab leaves its stamp alone.
    let before = updated_version(&out.tabs[0]);
    let stored = edit_in(&path, "p", |_| Ok(())).unwrap();
    assert_eq!(updated_version(&stored.tab_layout[0]), before);
}

/// H1b: the owner mints what a created PTY tab lacks — its tmux name in
/// the shape the sidecar's catalog checks, and an agent's schedule
/// binding — and leaves a name the client minted, an attach, and a pane
/// kind with no PTY alone.
#[test]
fn a_created_pty_tab_is_given_a_tmux_name_and_an_agent_its_schedule_binding() {
    let (_dir, path) = file();
    let mut agent = tab("a", "Claude");
    agent.extra.insert("kind".into(), Value::String("agent".into()));
    let mut local = tab("l", "Local");
    local.extra.insert("kind".into(), Value::String("local_agent".into()));
    let mut attach = tab("t", "Attached");
    attach.extra.insert("tmuxAttach".into(), Value::String("train".into()));
    let mut files = tab("f", "Files");
    files.extra.insert("kind".into(), Value::String("files".into()));
    let out = sync_in(&path, "box:paper", client(0, vec![tab("s", "Shell"), agent, local, attach, files, pty_tab("m", "Mine", concat!(crate::app_slug!(), "-box_paper--shell-mine"))])).unwrap();
    let by_label = |l: &str| out.tabs.iter().find(|t| t.label == l).unwrap().clone();
    let shell = tmux_of(&by_label("Shell")).unwrap().to_string();
    assert!(shell.starts_with(concat!(crate::app_slug!(), "-box_paper--shell-")), "{shell}");
    assert!(shell.len() > concat!(crate::app_slug!(), "-box_paper--shell-").len() + 8);
    assert!(shell.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    assert!(extra_str(&by_label("Shell"), "scheduleTargetId").is_none(), "a shell binds no schedules");
    let agent = by_label("Claude");
    assert!(tmux_of(&agent).unwrap().starts_with(concat!(crate::app_slug!(), "-box_paper--agent-")));
    assert!(extra_str(&agent, "scheduleTargetId").is_some());
    assert!(tmux_of(&by_label("Local")).unwrap().starts_with(concat!(crate::app_slug!(), "-box_paper--agent-")), "a local-model tab carries the agent token");
    assert_eq!(tmux_of(&by_label("Attached")), Some("train"), "an attach is not re-minted");
    assert!(extra_str(&by_label("Attached"), "tmuxSession").is_none());
    assert!(tmux_of(&by_label("Files")).is_none(), "no PTY, no session");
    assert_eq!(tmux_of(&by_label("Mine")), Some(concat!(crate::app_slug!(), "-box_paper--shell-mine")), "the client's own name stands");
    // A sync that changes nothing mints nothing new.
    let again = sync_in(&path, "box:paper", client(out.version, out.tabs.clone())).unwrap();
    assert!(again.ops.is_empty());
    assert_eq!(tmux_of(&again.tabs[0]).unwrap(), shell);
}

/// H1b: the sidecar's create appends one owner-minted tab per request;
/// the same request again answers the tab it already opened.
#[test]
fn a_headless_create_lands_once_per_request_and_moves_the_version() {
    let (_dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![tab("a", "A")])).unwrap();
    let mut spec = tab("", "Claude");
    spec.extra.insert("kind".into(), Value::String("agent".into()));
    spec.extra.insert("mobileRequestHash".into(), Value::String("req-1".into()));
    let created = create_tab_in(&path, "p", spec.clone(), Some("req-1")).unwrap();
    assert!(!created.existed);
    assert!(tab_id(&created.tab).is_some());
    assert!(tmux_of(&created.tab).unwrap().starts_with(concat!(crate::app_slug!(), "-p--agent-")));
    assert_eq!(created_version(&created.tab), seeded.version + 1);
    let again = create_tab_in(&path, "p", spec, Some("req-1")).unwrap();
    assert!(again.existed);
    assert_eq!(tab_id(&again.tab), tab_id(&created.tab));
    let stored = read_session(&path).unwrap();
    assert_eq!(labels(&stored.tab_layout), ["A", "Claude"]);
    assert_eq!(version_of(&stored), seeded.version + 1, "a repeat writes nothing");
    // A window that hydrated before the create merges the tab in rather
    // than overwriting it with its older set.
    let out = sync_in(&path, "p", client(seeded.version, seeded.tabs.clone())).unwrap();
    assert!(out.stale);
    assert_eq!(labels(&out.tabs), ["A", "Claude"]);
}

/// H3: the phone's tab edits with no window open land through the
/// per-tab operations — rename, colour, reorder, close — each one an
/// `edit_in`, so a window's stale copy merges rather than overwrites; a
/// closed agent tab is remembered for a reopen, which comes back as a
/// new tab (fresh id and tmux name, same session id) at the end.
#[test]
fn phone_tab_operations_land_in_the_file_and_a_closed_agent_tab_reopens() {
    let (_dir, path) = file();
    let mut agent = pty_tab("b", "Claude", concat!(crate::app_slug!(), "-p--agent-2"));
    agent.extra.insert("kind".into(), Value::String("agent".into()));
    agent.session_id = Some("uid-1".into());
    agent.extra.insert("scheduleTargetId".into(), Value::String("target-1".into()));
    let seeded = sync_in(&path, "p", client(0, vec![pty_tab("a", "A", concat!(crate::app_slug!(), "-p--shell-1")), agent, pty_tab("c", "C", concat!(crate::app_slug!(), "-p--shell-3"))])).unwrap();
    let base = seeded.version;

    let stored = rename_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--shell-1"), "From the phone").unwrap();
    assert_eq!(stored.tab_layout[0].label, "From the phone");
    assert_eq!(rename_tab_in(&path, "p", "nope", "x").unwrap_err(), TAB_NOT_FOUND);
    let stored = color_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--shell-1"), Some("teal")).unwrap();
    assert_eq!(stored.tab_layout[0].extra["color"], "teal");
    let stored = color_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--shell-1"), None).unwrap();
    assert!(!stored.tab_layout[0].extra.contains_key("color"));
    let stored = reorder_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--shell-3"), concat!(crate::app_slug!(), "-p--shell-1"), false).unwrap();
    assert_eq!(labels(&stored.tab_layout), ["C", "From the phone", "Claude"]);
    let stored = reorder_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--shell-3"), concat!(crate::app_slug!(), "-p--agent-2"), true).unwrap();
    assert_eq!(labels(&stored.tab_layout), ["From the phone", "Claude", "C"]);
    assert_eq!(reorder_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--shell-3"), "nope", true).unwrap_err(), TAB_NOT_FOUND);
    assert_eq!(labels(&read_session(&path).unwrap().tab_layout), ["From the phone", "Claude", "C"], "a refused move changes nothing");

    // Closing hands the record back (the caller ends its session); a shell
    // is forgotten, an agent tab is kept for a reopen.
    let shell = close_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--shell-3"), 1_000).unwrap();
    assert_eq!(shell.label, "C");
    assert!(closed_tabs(&read_session(&path).unwrap()).is_empty());
    let closed = close_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--agent-2"), 2_000).unwrap();
    assert_eq!(closed.label, "Claude");
    let stored = read_session(&path).unwrap();
    assert_eq!(labels(&stored.tab_layout), ["From the phone"]);
    let remembered = closed_tabs(&stored);
    assert_eq!(remembered.len(), 1);
    assert_eq!(remembered[0].closed_at, 2_000);
    assert_eq!(remembered[0].tab.label, "Claude");
    assert_ne!(remembered[0].id, "uid-1", "the closed id is never the session id");
    assert_eq!(close_tab_in(&path, "p", concat!(crate::app_slug!(), "-p--agent-2"), 3_000).unwrap_err(), TAB_NOT_FOUND);

    // A cloud or sign-in tab is a one-shot: closing it keeps nothing, since
    // reopening would run its launch again (a second cloud session).
    for flag in ["cloud", "signIn"] {
        let mut one_shot = tab(&format!("o-{flag}"), "Claude (cloud)");
        one_shot.extra.insert("kind".into(), Value::String("agent".into()));
        one_shot.extra.insert(flag.into(), Value::Bool(true));
        let minted = create_tab_in(&path, "p", one_shot, None).unwrap().tab;
        let tmux = tmux_of(&minted).expect("minted tmux name").to_string();
        assert!(is_one_shot(&minted));
        close_tab_in(&path, "p", &tmux, 2_500).unwrap();
        assert_eq!(closed_tabs(&read_session(&path).unwrap()).len(), 1, "{flag}: only the plain agent is kept");
    }

    // The window's stale snapshot neither resurrects the closed tabs nor
    // undoes the rename.
    let out = sync_in(&path, "p", client(base, seeded.tabs.clone())).unwrap();
    assert_eq!(labels(&out.tabs), ["From the phone"]);

    // Reopening by an unknown id is nothing; the newest comes back as a
    // new tab with a fresh id, a fresh tmux name and its session id.
    assert!(reopen_tab_in(&path, "p", Some("not-a-closed-id")).unwrap().is_none());
    let reopened = reopen_tab_in(&path, "p", None).unwrap().expect("reopened");
    assert_eq!(reopened.label, "Claude");
    assert_eq!(reopened.session_id.as_deref(), Some("uid-1"));
    assert_eq!(reopened.extra["scheduleTargetId"], "target-1", "its schedules follow it");
    assert_ne!(tmux_of(&reopened), Some(concat!(crate::app_slug!(), "-p--agent-2")));
    assert!(tmux_of(&reopened).unwrap().starts_with(concat!(crate::app_slug!(), "-p--agent-")));
    assert_ne!(tab_id(&reopened), tab_id(&closed));
    let stored = read_session(&path).unwrap();
    assert_eq!(labels(&stored.tab_layout), ["From the phone", "Claude"]);
    assert!(closed_tabs(&stored).is_empty());
    assert!(reopen_tab_in(&path, "p", None).unwrap().is_none());
    // A window whose base predates the close keeps the reopened tab: it is
    // a create after its base, not a close it knew of.
    let out = sync_in(&path, "p", client(out.version, out.tabs.clone())).unwrap();
    assert_eq!(labels(&out.tabs), ["From the phone", "Claude"]);
}

/// The owner's reorder moves the saved pane tree with the set, so a
/// window restoring from the tree keeps it; a tab the tree did not place
/// is placed where a restore puts it, and a move between panes is refused.
#[test]
fn a_reorder_moves_the_saved_pane_tree_and_never_crosses_panes() {
    let (_dir, path) = file();
    let tmux = |n: &str| format!("{}-p--shell-{n}", crate::app_slug!());
    let groups = serde_json::json!({
        "type": "split", "dir": "row", "sizes": [0.5, 0.5],
        "children": [
            { "type": "group", "tabKeys": ["a", "b"], "activeKey": "a" },
            { "type": "group", "tabKeys": ["c"], "activeKey": "c" },
        ],
    });
    let tabs = vec![pty_tab("a", "A", &tmux("1")), pty_tab("b", "B", &tmux("2")), pty_tab("c", "C", &tmux("3"))];
    sync_in(&path, "p", ClientSync { groups: Some(groups), ..client(0, tabs) }).unwrap();
    let panes = |session: &TerminalSession| -> Vec<Vec<String>> {
        let mut tree = session.tab_groups.clone().unwrap();
        let mut out = Vec::new();
        pane_keys_mut(&mut tree, &mut out);
        out.iter().map(|p| p.iter().filter_map(Value::as_str).map(str::to_string).collect()).collect()
    };

    let stored = reorder_tab_in(&path, "p", &tmux("2"), &tmux("1"), false).unwrap();
    assert_eq!(labels(&stored.tab_layout), ["B", "A", "C"]);
    assert_eq!(panes(&stored), [vec!["b", "a"], vec!["c"]]);

    let version = version_of(&stored);
    let refused = reorder_tab_in(&path, "p", &tmux("3"), &tmux("1"), false).unwrap();
    assert_eq!(labels(&refused.tab_layout), ["B", "A", "C"], "no slot between panes");
    assert_eq!(panes(&refused), [vec!["b", "a"], vec!["c"]]);
    assert_eq!(version_of(&refused), version, "a refused move writes nothing");

    // Created by the owner after the window saved its tree: unplaced.
    create_tab_in(&path, "p", pty_tab("h", "H", &tmux("4")), None).unwrap();
    let stored = reorder_tab_in(&path, "p", &tmux("4"), &tmux("2"), false).unwrap();
    assert_eq!(labels(&stored.tab_layout), ["H", "B", "A", "C"]);
    assert_eq!(panes(&stored), [vec!["h", "b", "a"], vec!["c"]]);
}

#[test]
fn tombstones_are_bounded() {
    let mut session = TerminalSession::default();
    let stones: Vec<Tombstone> = (0..(MAX_TOMBSTONES as u64 + 10)).map(|i| Tombstone { id: i.to_string(), version: i }).collect();
    set_tombstones(&mut session, stones);
    let kept = tombstones(&session);
    assert_eq!(kept.len(), MAX_TOMBSTONES);
    assert_eq!(kept[0].id, "10", "the oldest fell off");
}

/// A phone close with no window ends only a session the tab minted: an
/// attach tab rides a session someone else started (possibly by hand),
/// so the close hands it back without the right to end it.
#[test]
fn closing_an_attach_tab_does_not_own_the_session_it_rode() {
    let (_dir, path) = file();
    let mut attach = tab("t", "Attached");
    attach.extra.insert("tmuxAttach".into(), Value::String("train".into()));
    sync_in(&path, "box:paper", client(0, vec![attach, pty_tab("m", "Mine", concat!(crate::app_slug!(), "-box_paper--shell-mine"))])).unwrap();

    let closed = close_tab_in(&path, "box:paper", "train", 1).unwrap();
    assert_eq!(closed.label, "Attached");
    assert!(!owns_tmux_session(&closed), "the attached session is not the tab's to end");

    let closed = close_tab_in(&path, "box:paper", concat!(crate::app_slug!(), "-box_paper--shell-mine"), 2).unwrap();
    assert!(owns_tmux_session(&closed), "a minted session ends with its tab");
}
// ── cockpitMeta ownership (docs/cockpit_mcp_extensions_plan.md, decision 2) ──

const META: &str = cockpit_meta::KEY;

fn meta_value(revision: u64, summary: &str) -> Value {
    serde_json::json!({"v":1,"revision":revision,"handoff":{"summary":summary,"checks":"","remaining":"","setAt":7}})
}

/// A scope with tabs `a` and `b`, and `a` holding agent metadata written the
/// way the cockpit lane writes it. Returns the file, the seeded answer and
/// the sync answer a client would hold after adopting that write.
fn with_meta() -> (tempfile::TempDir, std::path::PathBuf, SyncOutcome, SyncOutcome) {
    let (dir, path) = file();
    let seeded = sync_in(&path, "p", client(0, vec![tab("a", "A"), tab("b", "B")])).unwrap();
    let id = tab_id(&seeded.tabs[0]).unwrap().to_string();
    edit_in(&path, "p", |session| {
        let held = session.tab_layout.iter_mut().find(|t| tab_id(t) == Some(id.as_str())).unwrap();
        held.extra.insert(META.into(), meta_value(1, "agent note"));
        Ok(())
    })
    .unwrap();
    let adopted = sync_in(&path, "p", client(0, seeded.tabs.clone())).unwrap();
    (dir, path, seeded, adopted)
}

fn held_meta(out: &SyncOutcome) -> Option<&Value> {
    out.tabs.iter().find(|t| t.label.starts_with('A')).and_then(|t| t.extra.get(META))
}

#[test]
fn a_stale_base_client_sync_keeps_the_agents_metadata() {
    let (_dir, path, seeded, adopted) = with_meta();
    assert!(held_meta(&adopted).is_some());
    // The desktop's copy predates the write and carries no metadata.
    let before = version_of(&read_session(&path).unwrap());
    let out = sync_in(&path, "p", client(seeded.version, seeded.tabs.clone())).unwrap();
    assert_eq!(held_meta(&out), Some(&meta_value(1, "agent note")));
    assert!(out.ops.is_empty(), "a metadata-only difference is not a client edit: {:?}", out.ops);
    assert_eq!(out.version, before, "and writes nothing");
    // A real edit from the same stale client still lands next to the metadata.
    let mut renamed = seeded.tabs.clone();
    renamed[1].label = "B renamed".into();
    let out = sync_in(&path, "p", client(seeded.version, renamed)).unwrap();
    assert_eq!(labels(&out.tabs), ["A", "B renamed"]);
    assert_eq!(held_meta(&out), Some(&meta_value(1, "agent note")));
    assert_eq!(held_meta(&sync_in(&path, "p", client(out.version, out.tabs.clone())).unwrap()), Some(&meta_value(1, "agent note")));
}

#[test]
fn a_current_base_client_sync_keeps_the_agents_metadata_even_with_an_edit_of_its_own() {
    let (_dir, path, _seeded, adopted) = with_meta();
    // The client holds the adopted copy and edits another field: the tab is
    // kept with the client's fields and the held metadata.
    let mut tabs = adopted.tabs.clone();
    tabs[0].extra.insert("color".into(), Value::String("blue".into()));
    let out = sync_in(&path, "p", client(adopted.version, tabs)).unwrap();
    assert_eq!(out.tabs[0].extra["color"], "blue");
    assert_eq!(held_meta(&out), Some(&meta_value(1, "agent note")));
    // A client that never had the key (the desktop's whitelist drops it)
    // and edits: the metadata stays.
    let mut bare = out.tabs.clone();
    bare[0].extra.remove(META);
    bare[0].label = "A2".into();
    let out = sync_in(&path, "p", client(out.version, bare)).unwrap();
    assert_eq!(out.tabs[0].label, "A2");
    assert_eq!(held_meta(&out), Some(&meta_value(1, "agent note")));
}

#[test]
fn a_client_cannot_author_or_alter_the_metadata() {
    let (_dir, path, _seeded, adopted) = with_meta();
    // Alter: a forged copy of the held key, on a current base, with an edit.
    let mut tabs = adopted.tabs.clone();
    tabs[0].extra.insert(META.into(), meta_value(99, "forged"));
    tabs[0].label = "A edited".into();
    let out = sync_in(&path, "p", client(adopted.version, tabs)).unwrap();
    assert_eq!(out.tabs[0].label, "A edited");
    assert_eq!(held_meta(&out), Some(&meta_value(1, "agent note")), "held value wins");
    // Forged alone does nothing at all.
    let mut tabs = out.tabs.clone();
    tabs[0].extra.insert(META.into(), meta_value(5, "forged again"));
    let again = sync_in(&path, "p", client(out.version, tabs)).unwrap();
    assert!(again.ops.is_empty());
    assert_eq!(again.version, out.version);
    // Author: a tab with none cannot be given any.
    let mut tabs = again.tabs.clone();
    tabs[1].extra.insert(META.into(), meta_value(3, "forged on B"));
    let out = sync_in(&path, "p", client(again.version, tabs)).unwrap();
    assert!(!out.tabs[1].extra.contains_key(META));
    assert_eq!(read_session(&path).unwrap().tab_layout[1].extra.get(META), None);
    // Create: a created tab, with or without an id, is stripped.
    let mut forged = tab("c", "C");
    forged.extra.insert(META.into(), meta_value(2, "forged on C"));
    let mut with_id = tab("d", "D");
    with_id.extra.insert(TAB_ID_KEY.into(), Value::String("client-minted".into()));
    with_id.extra.insert(META.into(), meta_value(2, "forged on D"));
    let mut tabs = out.tabs.clone();
    tabs.extend([forged, with_id]);
    let out = sync_in(&path, "p", client(out.version, tabs)).unwrap();
    assert_eq!(out.tabs.len(), 4);
    assert!(out.tabs[2..].iter().all(|t| !t.extra.contains_key(META)));
    // Remove: a client that drops the key cannot clear what the agent wrote.
    let mut tabs = out.tabs.clone();
    tabs[0].extra.remove(META);
    tabs[0].label = "A final".into();
    let out = sync_in(&path, "p", client(out.version, tabs)).unwrap();
    assert_eq!(held_meta(&out), Some(&meta_value(1, "agent note")));
}

#[test]
fn the_hosts_own_writes_stamp_the_tab_and_the_headless_create_strips_forged_metadata() {
    let (_dir, path, seeded, _adopted) = with_meta();
    // The metadata write (an `edit_in`) stamped the tab, so the stale
    // copy of the seeded answer is "older knowledge", never an edit.
    let a = read_session(&path).unwrap().tab_layout[0].clone();
    assert!(updated_version(&a) > seeded.version);
    // The phone's create path never lands metadata.
    let mut forged = pty_tab("k", "Phone", concat!(crate::app_slug!(), "-p--agent-k"));
    forged.extra.insert(META.into(), meta_value(4, "forged"));
    let created = create_tab_in(&path, "p", forged, None).unwrap();
    assert!(!created.tab.extra.contains_key(META));
    assert!(!read_session(&path).unwrap().tab_layout[2].extra.contains_key(META));
    // A rename through the phone's path keeps it.
    let tmux = tmux_of(&created.tab).unwrap().to_string();
    rename_tab_in(&path, "p", &tmux, "Renamed").unwrap();
    assert_eq!(read_session(&path).unwrap().tab_layout[0].extra.get(META), Some(&meta_value(1, "agent note")));
}
