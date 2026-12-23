/// The detail payload's `terminals` field comes from the session mux, and
/// the host's own answer is the one `live_tmux` short-circuits on: a Windows
/// build (no session host yet) says `unsupported` and lists no session, every
/// other says `tmux`; `native` waits for the session host.
#[test]
fn terminals_support_names_tmux_or_unsupported() {
    use crate::services::session_mux::MuxKind;
    // tmux answers `tmux` without asking whether it is installed (`tmux -V`
    // has no deadline): a Unix build without tmux still says `tmux`.
    assert_eq!(super::terminals_support_on(MuxKind::Tmux, || panic!("tmux is never probed")), super::TERMINALS_TMUX);
    assert_eq!(super::terminals_support_on(MuxKind::WinHost, || false), super::TERMINALS_UNSUPPORTED);
    assert_eq!(super::terminals_support_on(MuxKind::WinHost, || true), super::TERMINALS_NATIVE);
    // Windows has no session host yet: today's answer is unchanged.
    let expected = if cfg!(target_os = "windows") { super::TERMINALS_UNSUPPORTED } else { super::TERMINALS_TMUX };
    assert_eq!(super::terminals_support(), expected);
    for value in [super::TERMINALS_TMUX, super::TERMINALS_UNSUPPORTED] {
        let row = serde_json::json!({ "shells": false, "terminals": value });
        assert_eq!(row["terminals"].as_str(), Some(value));
    }
    if cfg!(target_os = "windows") {
        assert!(super::live_tmux().is_ok_and(|live| live.is_empty()));
    }
}

/// A saved tab keeps the session name it was created with, and a remote
/// session keeps running across an update: the name an older build
/// minted still matches its tab, and is counted.
#[test]
fn a_session_minted_under_the_old_prefix_still_matches_its_tab() {
    use crate::brand::{Name, LEGACY};
    use crate::services::brand_migration::{hits, testing::RENAMED};
    let _ = hits::taken();
    let old = format!("{}p1--agent-123456789", LEGACY.name(Name::TMUX_PREFIX));
    assert!(super::expected_tmux_for(&RENAMED, "p1", "agent", &old));
    assert_eq!(hits::taken(), ["tmux-prefix"]);
    assert!(super::expected_tmux_for(&RENAMED, "p1", "agent", "newname-p1--agent-123456789"));
    assert!(!super::expected_tmux_for(&RENAMED, "p2", "agent", &old));
    assert!(!super::expected_tmux_for(&RENAMED, "p1", "agent", "other-p1--agent-123456789"));
}

/// The serde keys are literals in the attributes; this ties them to the
/// brand module so they cannot drift.
#[test]
fn the_mobile_access_key_is_the_brand_constant() {
    let key = crate::brand::MOBILE_ACCESS_KEY;
    let project: super::ProjectRecord =
        serde_json::from_str(&format!(r#"{{"id":"p","name":"P","status":"active","{key}":true}}"#)).unwrap();
    assert!(project.app_mobile_access);
    let b: super::BoxRecord = serde_json::from_str(&format!(r#"{{"id":"b","name":"B","{key}":true}}"#)).unwrap();
    assert!(b.app_mobile_access);
}

/// The per-phone list's serde key is a literal too, and it is read
/// leniently: absent is every phone, a list is those ids, anything else
/// is no phone — and never a parse error for the record.
#[test]
fn the_mobile_devices_key_is_the_brand_constant_and_read_leniently() {
    let key = crate::brand::MOBILE_DEVICES_KEY;
    let project = |value: &str| -> super::ProjectRecord {
        let extra = if value.is_empty() { String::new() } else { format!(r#","{key}":{value}"#) };
        serde_json::from_str(&format!(r#"{{"id":"p","name":"P","status":"active"{extra}}}"#)).unwrap()
    };
    assert_eq!(project("").app_mobile_devices, None);
    assert_eq!(project(r#"["d1","d2"]"#).app_mobile_devices, Some(vec!["d1".to_string(), "d2".to_string()]));
    for malformed in ["[]", "null", r#""d1""#, r#"["d1",2]"#, "{}"] {
        assert_eq!(project(malformed).app_mobile_devices, Some(vec![]), "{malformed}");
    }
    let b: super::BoxRecord = serde_json::from_str(&format!(r#"{{"id":"b","name":"B","{key}":7}}"#)).unwrap();
    assert_eq!(b.app_mobile_devices, Some(vec![]));
}

/// The phone's access is read under the current key only. A key an older
/// build left behind must not open a project the window (which reads the
/// current key) shows as closed; and a record with both keys still parses.
#[test]
fn a_leftover_old_access_key_opens_nothing() {
    if !crate::brand::PAIR.renamed() {
        return;
    }
    let old = crate::brand::LEGACY_MOBILE_ACCESS_KEY;
    let new = crate::brand::MOBILE_ACCESS_KEY;
    let project: super::ProjectRecord =
        serde_json::from_str(&format!(r#"{{"id":"p","name":"P","status":"active","{old}":true}}"#)).unwrap();
    assert!(!project.app_mobile_access);
    let b: super::BoxRecord =
        serde_json::from_str(&format!(r#"{{"id":"b","name":"B","{old}":true,"{new}":false}}"#)).unwrap();
    assert!(!b.app_mobile_access);
}

use crate::brand::SLUG;
use super::*;
use super::super::host_live::HostReach;

#[test]
fn agent_counts_keep_working_question_and_done_and_skip_the_rest() {
    let mut counts = AgentCounts::default();
    assert!(!counts.any());
    for status in ["working", "question", "done", "done", "interrupted", "bogus"] {
        counts.add(status);
    }
    assert_eq!(counts, AgentCounts { working: 1, question: 1, done: 2 });
    assert!(counts.any());
    assert_eq!(
        serde_json::to_value(counts).unwrap(),
        serde_json::json!({ "working": 1, "question": 1, "done": 2 })
    );
}

#[test]
fn tmux_ls_runs_through_app_path() {
    let command = crate::services::session_mux::tmux::TmuxMux::default().list_command();
    let path = command
        .get_envs()
        .find(|(key, _)| *key == "PATH")
        .and_then(|(_, value)| value)
        .expect("PATH is set on the tmux ls spawn");
    let first = std::env::split_paths(path).next().expect("non-empty PATH");
    assert_eq!(first, crate::paths::extra_path_dirs()[0]);
}

#[test]
fn opaque_ids_are_domain_separated_and_stable() {
    let key = [7u8; 32];
    assert_eq!(
        key_id(&key, "project", &["a"]),
        key_id(&key, "project", &["a"])
    );
    assert_ne!(key_id(&key, "project", &["a"]), key_id(&key, "tab", &["a"]));
    assert!(!key_id(&key, "project", &["secret-project"]).contains("secret"));
}

#[test]
fn mobile_protocol_domains_are_accepted_but_arbitrary_ones_are_not() {
    for domain in [
        "agent", "request", "task", "mail", "calendar", "event", "project", "subtask",
        "worktree", "alert", "chat",
    ] {
        assert!(valid_opaque_control_domain(domain), "{domain}");
    }
    assert!(!valid_opaque_control_domain("filesystem_path"));
}

/// Every `.ts`/`.tsx` file of the desktop frontend (`src/`, its tests left
/// out) that names the command or its wrapper, with its text.
fn minting_files() -> Vec<(std::path::PathBuf, String)> {
    let mut files = Vec::new();
    let mut todo = vec![Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("src")];
    while let Some(dir) = todo.pop() {
        for entry in fs::read_dir(&dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display())) {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                if !path.ends_with("__tests__") {
                    todo.push(path);
                }
            } else if path.extension().is_some_and(|ext| ext == "ts" || ext == "tsx") {
                let text = fs::read_to_string(&path).expect("source file");
                if text.contains("\"mobile_opaque_id\"") || text.contains("opaqueId(\"") {
                    files.push((path, text));
                }
            }
        }
    }
    files
}

/// Every literal domain the desktop bridge mints an opaque id under must be
/// on the allow list. The bridge swallows the command's error in places
/// (the ＋ sheet's worktrees, the alert strip), and vitest mocks `invoke`, so
/// a missing domain otherwise fails silently in production only. The files are
/// found, not listed, so a mint in a new one is held to the list too; give that
/// file a `CROSS_READS` row in `scripts/lib/changed.sh`.
#[test]
fn every_domain_the_bridge_mints_is_allowed() {
    let files = minting_files();
    for known in ["MobileBridgeHost.tsx", "localRuntimeChoices.ts"] {
        assert!(files.iter().any(|(path, _)| path.ends_with(known)), "scan found no mint in {known}");
    }
    let source: String = files.iter().map(|(_, text)| text.as_str()).collect::<Vec<_>>().join("\n");
    let mut seen = Vec::new();
    // `invoke("mobile_opaque_id", { domain: "<x>", … })`
    for (at, _) in source.match_indices("\"mobile_opaque_id\"") {
        let rest = source[at + "\"mobile_opaque_id\"".len()..]
            .trim_start_matches(|c: char| c == ',' || c == '{' || c.is_whitespace());
        if let Some(after) = rest.strip_prefix("domain:") {
            if let Some(literal) = after.trim_start().strip_prefix('"') {
                let domain = &literal[..literal.find('"').expect("closed literal")];
                seen.push(domain.to_string());
            }
        }
    }
    // `opaqueId("<x>", …)`, the bridge's own wrapper
    for (at, _) in source.match_indices("opaqueId(\"") {
        let literal = &source[at + "opaqueId(\"".len()..];
        seen.push(literal[..literal.find('"').expect("closed literal")].to_string());
    }
    for domain in ["worktree", "alert", "request", "task", "agent", "chat"] {
        assert!(seen.iter().any(|d| d == domain), "scan found no {domain:?} call: {seen:?}");
    }
    for domain in &seen {
        assert!(valid_opaque_control_domain(domain), "the bridge mints {domain:?} ids");
    }
}

#[test]
fn exact_session_names_only() {
    assert!(expected_tmux("p1", "shell", concat!(crate::app_slug!(), "-p1--shell-123456789")));
    assert!(!expected_tmux("p1", "shell", concat!(crate::app_slug!(), "-p2--shell-123456789")));
    assert!(!expected_tmux("p1", "shell", concat!(crate::app_slug!(), "-p1--agent-123456789")));
}

#[test]
fn one_corrupt_session_file_costs_that_project_its_tabs_not_the_whole_catalog() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let root_a = state.join("a");
    let root_b = state.join("b");
    fs::create_dir_all(&root_a).expect("root a");
    fs::create_dir_all(&root_b).expect("root b");
    let project = |id: &str, name: &str, root: &Path| {
        serde_json::json!({
            "id": id,
            "name": name,
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        })
    };
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([
            project("p-a", "A", &root_a),
            project("p-b", "B", &root_b),
        ]))
        .expect("projects"),
    )
    .expect("write projects");
    let sessions = state.join("sessions");
    fs::create_dir_all(sessions.join("p-a")).expect("session a");
    fs::create_dir_all(sessions.join("p-b")).expect("session b");
    fs::write(
        sessions.join("p-a").join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({
            "tabLayout": [{
                "label": "Shell",
                "cmd": "bash",
                "cwd": root_a.to_string_lossy(),
                "kind": "shell",
                "tmuxSession": concat!(crate::app_slug!(), "-p-a--shell-123456789"),
            }]
        }))
        .expect("session"),
    )
    .expect("write session a");
    fs::write(sessions.join("p-b").join("terminals.json"), b"{ not json").expect("corrupt b");

    let catalog = Catalog::load(state, &[7; 32])
        .expect("one unreadable session file must not fail the whole catalog");
    assert_eq!(catalog.projects.len(), 2);
    let a = catalog.projects.iter().find(|p| p.raw_id == "p-a").expect("A");
    let b = catalog.projects.iter().find(|p| p.raw_id == "p-b").expect("B");
    assert_eq!(a.tabs.len(), 1, "the healthy project keeps its tabs");
    assert!(b.tabs.is_empty(), "the corrupt one has none, and is still listed");
}

/// The cache is what keeps an idle phone from forking `tmux ls` twice a
/// second, and it is also what could answer a poll with a tab the reader
/// has just closed: the desktop rewrites the session file before it says
/// "closed", so the only stale thing left is the snapshot's remaining TTL.
/// The close route drops it (`invalidate`) and the next read goes to disk.
#[test]
fn an_invalidated_cache_re_reads_within_the_ttl() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let root = state.join("p");
    fs::create_dir_all(&root).expect("root dir");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "p-1",
            "name": "P",
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        }]))
        .expect("projects"),
    )
    .expect("write projects");
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    let write_tabs = |tabs: serde_json::Value| {
        fs::write(
            sessions.join("terminals.json"),
            serde_json::to_vec(&serde_json::json!({ "tabLayout": tabs })).expect("session"),
        )
        .expect("write session");
    };
    write_tabs(serde_json::json!([{
        "label": "Shell",
        "cmd": "bash",
        "cwd": root.to_string_lossy(),
        "kind": "shell",
        "tmuxSession": concat!(crate::app_slug!(), "-p-1--shell-123456789"),
    }]));

    let mut cache = CatalogCache::default();
    let tabs = |catalog: &Catalog| catalog.projects[0].tabs.len();
    assert_eq!(tabs(&cache.load(state, &[7; 32]).expect("first read")), 1);

    // The close: the tab leaves the session file the catalog is read from.
    write_tabs(serde_json::json!([]));
    assert_eq!(
        tabs(&cache.load(state, &[7; 32]).expect("cached read")),
        1,
        "the snapshot is still young, so the closed tab is still in it"
    );
    cache.invalidate();
    assert_eq!(
        tabs(&cache.load(state, &[7; 32]).expect("re-read")),
        0,
        "an invalidated cache reads the file the close rewrote"
    );
}

/// A tab colour (#264) is published as the palette id the desktop stored, so
/// the phone resolves it to the same hex — and an id this build does not have
/// is dropped rather than passed on for the phone to guess at, which is the
/// same posture `clean_tab_color` takes on the way in.
#[test]
fn a_tab_publishes_a_palette_colour_and_drops_anything_else() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let root = state.join("p");
    fs::create_dir_all(&root).expect("root dir");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "p-1",
            "name": "P",
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        }]))
        .expect("projects"),
    )
    .expect("write projects");
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    let tab = |suffix: &str, color: serde_json::Value| {
        serde_json::json!({
            "label": format!("Shell {suffix}"),
            "cmd": "bash",
            "cwd": root.to_string_lossy(),
            "kind": "shell",
            "tmuxSession": format!("{SLUG}-p-1--shell-10000000{suffix}"),
            "color": color,
        })
    };
    fs::write(
        sessions.join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({
            "tabLayout": [
                tab("1", serde_json::json!("teal")),
                tab("2", serde_json::json!("chartreuse")),
                tab("3", serde_json::Value::Null),
            ]
        }))
        .expect("session"),
    )
    .expect("write session");

    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let project = catalog.projects.first().expect("project");
    let colors: Vec<Option<&str>> = project
        .tabs
        .iter()
        .map(|t| t.public.color.as_deref())
        .collect();
    assert_eq!(colors, vec![Some("teal"), None, None]);
}

/// The root console reaches the phone by its own switch and gate only
/// (`root_open`) — never through a `projects.json` record hand-edited to
/// take the root scope's id (and with it `sessions/root/`).
#[test]
fn the_root_scope_is_listed_by_its_switch_and_gate_alone() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let root = state.join("root");
    fs::create_dir_all(&root).expect("root dir");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "root",
            "name": "Borrowed",
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        }]))
        .expect("projects"),
    )
    .expect("write projects");
    fs::create_dir_all(state.join("sessions").join("root")).expect("session dir");
    fs::write(
        state.join("sessions").join("root").join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({
            "tabLayout": [{
                "label": "Claude",
                "cmd": "claude",
                "cwd": root.to_string_lossy(),
                "kind": "agent",
                "sessionId": "s1",
                "tmuxSession": concat!(crate::app_slug!(), "-root--agent-123456789"),
            }]
        }))
        .expect("session"),
    )
    .expect("write session");
    let fenced = RootEnv { dir: root.clone(), fenced: || true };
    let unfenced = RootEnv { dir: root.clone(), fenced: || false };
    let load = |settings: Option<serde_json::Value>, env: &RootEnv| {
        match settings {
            Some(mut value) => {
                // The assistant (on by default) would list a scope of its own;
                // this test is about root.
                if let Some(object) = value.as_object_mut() {
                    object.entry("assistant").or_insert(false.into());
                }
                fs::write(state.join("settings.json"), value.to_string()).expect("settings")
            }
            None => { let _ = fs::remove_file(state.join("settings.json")); }
        }
        Catalog::load_with(state, &[7; 32], env, &HashMap::new(), &HostLive::default(), true).expect("catalog").projects
    };
    let host = |on: bool| serde_json::json!({ "enabled": true, "root_access": on });

    // No settings, or the switch unset/off: the borrowed record is refused
    // and nothing else lists root.
    assert!(load(None, &fenced).is_empty());
    assert!(load(Some(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): { "enabled": true } })), &fenced).is_empty());
    assert!(load(Some(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): host(false) })), &fenced).is_empty());

    // Switched on, default review, fenced: one Root row — the gate's, not
    // the borrowed record's — with its tab and a pending count.
    let listed = load(Some(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): host(true) })), &fenced);
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].public.kind, ScopeKind::Root);
    assert_eq!(listed[0].public.label, "Root");
    assert_eq!(listed[0].raw_id, "root");
    assert_eq!(listed[0].tabs.len(), 1);
    assert_eq!(listed[0].public.pending_reviews, Some(0));
    // An unknown review value reads as `all`, as it does for the tools.
    assert_eq!(load(Some(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): host(true), "root_mcp_review": "later" })), &fenced).len(), 1);

    // Tools on but writes not staged behind a fence: closed.
    assert!(load(Some(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): host(true) })), &unfenced).is_empty());
    for level in ["destructive", "off"] {
        assert!(
            load(Some(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): host(true), "root_mcp_review": level })), &fenced).is_empty(),
            "{level}"
        );
    }
    // Tools off: a root agent holds nothing extra, so neither matters.
    assert_eq!(
        load(Some(serde_json::json!({ concat!(crate::app_slug!(), "_mobile_host"): host(true), "root_mcp": false, "root_mcp_review": "off" })), &unfenced).len(),
        1
    );
    // Unreadable settings refuse.
    fs::write(state.join("settings.json"), b"{").expect("corrupt settings");
    assert!(Catalog::load_with(state, &[7; 32], &fenced, &HashMap::new(), &HostLive::default(), true).expect("catalog").projects.is_empty());

    assert!(is_root_scope_id("root"));
    assert!(!is_root_scope_id("rooted"));
}

const CHAT_A: &str = "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10";
const CHAT_B: &str = "1c9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a11";

/// One saved assistant tab: `launch` is the strict block, `cwd` the folder.
fn chat_tab(uid: &str, cwd: &Path, launch: serde_json::Value, tmux_tail: &str) -> serde_json::Value {
    serde_json::json!({
        "label": "Claude", "cmd": "claude", "cwd": cwd.to_string_lossy(), "kind": "agent",
        "sessionId": uid, "assistant": launch,
        "tmuxSession": format!("{}assistant--agent-{tmux_tail}", crate::brand::TMUX_PREFIX),
    })
}

fn assistant_state(settings: Option<serde_json::Value>, tabs: Vec<serde_json::Value>) -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    fs::write(state.join("projects.json"), "[]").expect("projects");
    if let Some(settings) = settings {
        fs::write(state.join("settings.json"), settings.to_string()).expect("settings");
    }
    let sessions = state.join("sessions").join("assistant");
    fs::create_dir_all(&sessions).expect("session dir");
    fs::write(sessions.join("terminals.json"), serde_json::json!({ "tabLayout": tabs }).to_string()).expect("session");
    dir
}

fn load_assistant(state: &Path) -> Vec<ResolvedProject> {
    let env = RootEnv { dir: state.join("root"), fenced: || true };
    Catalog::load_with(state, &[7; 32], &env, &HashMap::new(), &HostLive::default(), true).expect("catalog").projects
}

/// Decision D9 (gap 57): the assistant scope has a per-phone list like a
/// project or box. Absent reaches every phone; a list only those; an empty
/// or malformed one, none. The catalog, the per-phone view (`for_device`)
/// and the checks a phone's prompt or schedule faces (`ScopeAccess`) agree.
#[test]
fn the_assistant_scope_has_a_per_phone_list_absent_is_every_phone_empty_is_none() {
    let host = crate::brand::MOBILE_HOST_KEY;
    let settings = |devices: Option<serde_json::Value>| {
        let mut block = serde_json::json!({ "enabled": true });
        if let Some(devices) = devices {
            block["assistant_devices"] = devices;
        }
        serde_json::json!({ "assistant": true, host: block })
    };
    let reaching = |devices: Option<serde_json::Value>, phone: &str| {
        let dir = assistant_state(Some(settings(devices)), vec![]);
        let env = RootEnv { dir: dir.path().join("root"), fenced: || true };
        let catalog = Catalog::load_with(dir.path(), &[7; 32], &env, &HashMap::new(), &HostLive::default(), true).expect("catalog");
        let listed = catalog.projects.iter().any(|p| p.raw_id == "assistant");
        let seen = catalog.for_device(phone, true).projects.iter().any(|p| p.raw_id == "assistant");
        let access = ScopeAccess::load_with(dir.path(), &env).expect("access").reaches("assistant", phone);
        (listed, seen, access)
    };
    // Absent: every phone, those paired later too.
    assert_eq!(reaching(None, "d1"), (true, true, Ok(true)));
    assert_eq!(reaching(None, "d9"), (true, true, Ok(true)));
    // A list: those phones only. The scope stays in the snapshot.
    let list = Some(serde_json::json!(["d1", "d2"]));
    assert_eq!(reaching(list.clone(), "d1"), (true, true, Ok(true)));
    assert_eq!(reaching(list, "d3"), (true, false, Ok(false)));
    // Empty, or anything that is not a list of strings: no phone.
    for none in [serde_json::json!([]), serde_json::json!("d1"), serde_json::json!(["d1", 2]), serde_json::Value::Null] {
        assert_eq!(reaching(Some(none.clone()), "d1"), (true, false, Ok(false)), "{none}");
    }
    // The list narrows the switch; it never opens a closed one.
    let dir = assistant_state(
        Some(serde_json::json!({ "assistant": true, host: { "assistant_access": false, "assistant_devices": ["d1"] } })),
        vec![],
    );
    assert!(load_assistant(dir.path()).is_empty());
    // Unreadable settings are no phone either.
    let dir = tempfile::tempdir().expect("state dir");
    fs::write(dir.path().join("settings.json"), b"{").expect("corrupt");
    assert_eq!(assistant_devices(dir.path()), Some(Vec::new()));
}

/// Root's per-phone list is opt-in, unlike every other scope's: with the
/// switch on and no list, no phone has root — a phone paired later is off it
/// until the user ticks it. A list names the phones; an empty or malformed
/// one, or unreadable settings, none. The catalog, the per-phone view and
/// `ScopeAccess` (what a phone's prompt or schedule faces) agree.
#[test]
fn the_root_scope_is_off_for_every_phone_until_the_list_names_it() {
    let host = crate::brand::MOBILE_HOST_KEY;
    let reaching = |devices: Option<serde_json::Value>, phone: &str| {
        let mut block = serde_json::json!({ "enabled": true, "root_access": true });
        if let Some(devices) = devices {
            block["root_devices"] = devices;
        }
        let dir = assistant_state(Some(serde_json::json!({ "assistant": false, host: block })), vec![]);
        fs::create_dir_all(dir.path().join("root")).expect("root dir");
        let env = RootEnv { dir: dir.path().join("root"), fenced: || true };
        let catalog = Catalog::load_with(dir.path(), &[7; 32], &env, &HashMap::new(), &HostLive::default(), true).expect("catalog");
        let listed = catalog.projects.iter().any(|p| p.raw_id == "root");
        let seen = catalog.for_device(phone, true).projects.iter().any(|p| p.raw_id == "root");
        let access = ScopeAccess::load_with(dir.path(), &env).expect("access").reaches("root", phone);
        (listed, seen, access)
    };
    // Absent: the scope is there, no phone reaches it.
    assert_eq!(reaching(None, "d1"), (true, false, Ok(false)));
    // A list: those phones only.
    let list = Some(serde_json::json!(["d1", "d2"]));
    assert_eq!(reaching(list.clone(), "d1"), (true, true, Ok(true)));
    assert_eq!(reaching(list, "d3"), (true, false, Ok(false)));
    // Empty, or anything that is not a list of strings: no phone.
    for none in [serde_json::json!([]), serde_json::json!("d1"), serde_json::json!(["d1", 2]), serde_json::Value::Null] {
        assert_eq!(reaching(Some(none.clone()), "d1"), (true, false, Ok(false)), "{none}");
    }
    // The list narrows the switch; it never opens a closed one.
    let dir = assistant_state(
        Some(serde_json::json!({ "assistant": false, host: { "enabled": true, "root_access": false, "root_devices": ["d1"] } })),
        vec![],
    );
    assert!(load_assistant(dir.path()).is_empty());
    // Unreadable settings are no phone either.
    let dir = tempfile::tempdir().expect("state dir");
    fs::write(dir.path().join("settings.json"), b"{").expect("corrupt");
    assert!(root_devices(dir.path()).is_empty());
}

/// The chat assistant reaches the phone by its switch and gate alone
/// (`assistant_open`), as a scope of its own kind rooted in the work
/// folder: listed before its folder exists (so the phone can start the
/// first chat), with only the tabs that carry a valid launch and live in
/// their own `work/<uid>` folder.
#[test]
fn the_assistant_scope_is_listed_by_its_gate_alone_and_keeps_only_chats() {
    let on = serde_json::json!({ "assistant": true });
    let work = |state: &Path| crate::services::assistant::work_root(state);
    let valid = serde_json::json!({ "cli": "claude" });

    // Off: the flag written false, or the Mobile switch off, or no settings,
    // or an unreadable file. (Unset is on.)
    assert!(!load_assistant(assistant_state(Some(serde_json::json!({})), vec![]).path()).is_empty());
    for settings in [
        None,
        Some(serde_json::json!({ "assistant": false })),
        Some(serde_json::json!({ "assistant": true, crate::brand::MOBILE_HOST_KEY: { "assistant_access": false } })),
    ] {
        let dir = assistant_state(settings, vec![]);
        assert!(load_assistant(dir.path()).is_empty());
    }
    let dir = assistant_state(None, vec![]);
    fs::write(dir.path().join("settings.json"), b"{").expect("corrupt");
    assert!(load_assistant(dir.path()).is_empty());

    // On, no work folder yet: one assistant row, no tab.
    let dir = assistant_state(Some(on.clone()), vec![]);
    let listed = load_assistant(dir.path());
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].public.kind, ScopeKind::Assistant);
    assert_eq!(listed[0].public.label, crate::brand::ASSISTANT_NAME);
    assert_eq!(listed[0].raw_id, "assistant");
    assert!(listed[0].tabs.is_empty());
    assert_eq!(listed[0].public.pending_reviews, None);
    assert_eq!(serde_json::to_value(&listed[0].public).unwrap()["kind"], "assistant");

    // Chats: A is good, the rest are each wrong in one way.
    let dir = assistant_state(Some(on.clone()), vec![]);
    let state = dir.path();
    let (a, b) = (work(state).join(CHAT_A), work(state).join(CHAT_B));
    fs::create_dir_all(&a).expect("chat a");
    fs::create_dir_all(&b).expect("chat b");
    let outside = state.join("elsewhere");
    fs::create_dir_all(&outside).expect("outside");
    let mut local = chat_tab(CHAT_A, &a, serde_json::json!({ "cli": "opencode_local", "model": "qwen3:8b" }), "ccccccccc1");
    local["cmd"] = "opencode".into();
    let mut shell = chat_tab(CHAT_A, &a, valid.clone(), "ccccccccc2");
    shell["kind"] = "shell".into();
    let mut local_launch = chat_tab(CHAT_A, &a, valid.clone(), "ccccccccc3");
    local_launch["localLaunch"] = serde_json::json!({ "driver": "claude", "model": "m", "args": [] });
    let mut sign_in = chat_tab(CHAT_A, &a, valid.clone(), "ccccccccc4");
    sign_in["signIn"] = true.into();
    let mut wrong_bin = chat_tab(CHAT_A, &a, valid.clone(), "ccccccccc5");
    wrong_bin["cmd"] = "codex".into();
    let mut no_block = chat_tab(CHAT_A, &a, valid.clone(), "ccccccccc6");
    no_block.as_object_mut().unwrap().remove("assistant");
    let tabs = vec![
        chat_tab(CHAT_A, &a, valid.clone(), "bbbbbbbbb1"),
        local,
        shell,
        local_launch,
        sign_in,
        wrong_bin,
        no_block,
        // An unknown key in the block, a bad model, an unoffered cli.
        chat_tab(CHAT_A, &a, serde_json::json!({ "cli": "claude", "args": ["--x"] }), "ddddddddd1"),
        chat_tab(CHAT_A, &a, serde_json::json!({ "cli": "claude", "model": "--evil" }), "ddddddddd2"),
        chat_tab(CHAT_A, &a, serde_json::json!({ "cli": "gemini" }), "ddddddddd3"),
        // Not uuid-shaped, another chat's folder, a folder elsewhere, a project folder.
        chat_tab("not-a-uuid", &a, valid.clone(), "eeeeeeeee1"),
        chat_tab(CHAT_A, &b, valid.clone(), "eeeeeeeee2"),
        chat_tab(CHAT_A, &outside, valid.clone(), "eeeeeeeee3"),
        chat_tab(CHAT_A, &work(state), valid.clone(), "eeeeeeeee4"),
        // A tmux name of another scope.
        {
            let mut other = chat_tab(CHAT_B, &b, valid.clone(), "fffffffff1");
            other["tmuxSession"] = format!("{}p1--agent-fffffffff1", crate::brand::TMUX_PREFIX).into();
            other
        },
        chat_tab(CHAT_B, &b, valid, "bbbbbbbbb2"),
    ];
    fs::write(
        state.join("sessions").join("assistant").join("terminals.json"),
        serde_json::json!({ "tabLayout": tabs }).to_string(),
    )
    .expect("session");
    let listed = load_assistant(state);
    assert_eq!(listed.len(), 1);
    let kept: Vec<_> = listed[0].tabs.iter().map(|t| (t.session_id.as_deref().unwrap(), t.cmd.as_str(), t.local_model)).collect();
    assert_eq!(kept, [(CHAT_A, "claude", false), (CHAT_A, "opencode", true), (CHAT_B, "claude", false)]);
    assert!(listed[0].tabs.iter().all(|t| t.public.kind == "agent"));
    // Each chat names its launch by the id `launch-options` lists for it.
    use crate::services::assistant::AssistantCli;
    let launches: Vec<_> = listed[0].tabs.iter().map(|t| t.public.assistant_launch.clone()).collect();
    assert_eq!(
        launches,
        [
            Some(super::super::assistant::launch_handle(&[7; 32], AssistantCli::Claude, None)),
            Some(super::super::assistant::launch_handle(&[7; 32], AssistantCli::OpenCodeLocal, Some("qwen3:8b"))),
            Some(super::super::assistant::launch_handle(&[7; 32], AssistantCli::Claude, None)),
        ]
    );
    assert_eq!(listed[0].root, work(state).canonicalize().unwrap());

    // A symlinked chat folder that points out is not "below" the work folder.
    #[cfg(unix)]
    {
        let link = work(state).join("1d9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a12");
        std::os::unix::fs::symlink(&outside, &link).expect("link");
        let linked = chat_tab("1d9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a12", &link, serde_json::json!({ "cli": "claude" }), "ggggggggg1");
        let mut tabs = tabs.clone();
        tabs.push(linked);
        fs::write(state.join("sessions").join("assistant").join("terminals.json"), serde_json::json!({ "tabLayout": tabs }).to_string()).expect("session");
        assert_eq!(load_assistant(state)[0].tabs.len(), 3);
    }
}

/// Tabby is one chat per device: a chat carries the phone it was made for
/// (`assistantDevice`), the desktop's carry none, and each phone's view of the
/// catalog lists its own chats alone, with the row's counts to match. A
/// malformed device reads as the desktop's chat.
#[test]
fn each_phone_sees_only_its_own_tabby_chats() {
    let dir = assistant_state(Some(serde_json::json!({ "assistant": true })), vec![]);
    let state = dir.path();
    let work = crate::services::assistant::work_root(state);
    let (a, b) = (work.join(CHAT_A), work.join(CHAT_B));
    fs::create_dir_all(&a).expect("chat a");
    fs::create_dir_all(&b).expect("chat b");
    let valid = serde_json::json!({ "cli": "claude" });
    let (one, two) = ("phoneoneAAAAAAAAAAAAAAAAAAA", "phonetwoBBBBBBBBBBBBBBBBBBB");
    let owned = |uid: &str, dir: &Path, tail: &str, device: serde_json::Value| {
        let mut tab = chat_tab(uid, dir, valid.clone(), tail);
        tab["assistantDevice"] = device;
        tab
    };
    let tabs = vec![
        chat_tab(CHAT_A, &a, valid.clone(), "aaaaaaaa01"),
        owned(CHAT_A, &a, "aaaaaaaa02", one.into()),
        owned(CHAT_B, &b, "aaaaaaaa03", two.into()),
        owned(CHAT_B, &b, "aaaaaaaa04", "../not-a-device".into()),
    ];
    fs::write(state.join("sessions").join("assistant").join("terminals.json"), serde_json::json!({ "tabLayout": tabs }).to_string())
        .expect("session");
    let listed = load_assistant(state);
    let devices: Vec<_> = listed[0].tabs.iter().map(|t| t.assistant_device.as_deref()).collect();
    assert_eq!(devices, [None, Some(one), Some(two), None]);
    let catalog = Catalog { projects: listed };
    let seen = |device: &str| {
        let view = catalog.clone().for_device(device, true);
        let tabs: Vec<_> = view.projects[0].tabs.iter().map(|t| t.tmux_name.clone()).collect();
        assert_eq!(view.projects[0].public.inactive_sessions + view.projects[0].public.live_sessions, tabs.len());
        tabs
    };
    let tail = |name: &str| name.rsplit('-').next().unwrap_or_default().to_string();
    assert_eq!(seen(one).iter().map(|n| tail(n)).collect::<Vec<_>>(), ["aaaaaaaa02"]);
    assert_eq!(seen(two).iter().map(|n| tail(n)).collect::<Vec<_>>(), ["aaaaaaaa03"]);
    assert!(seen("phonethreeCCCCCCCCCCCCCCCCC").is_empty(), "a phone with no chat sees none, not the desktop's");
    // Another phone's chat is not a tab this phone can reach by id.
    let theirs = catalog.projects[0].tabs[2].public.id.clone();
    assert!(catalog.clone().for_device(one, true).tab(&theirs).is_none());
    assert!(catalog.for_device(two, true).tab(&theirs).is_some());
}

/// The raw-JSON gate and `Settings::assistant_phone_open` are one rule:
/// every combination of the flag, Debug mode, the explicit marker and the
/// Mobile switch, and a value of the wrong type (which fails the typed
/// parse, so reads as off, and closes this reader too).
#[test]
fn the_raw_json_gate_agrees_with_the_typed_settings() {
    let dir = tempfile::tempdir().expect("state dir");
    let agree = |settings: serde_json::Value| {
        fs::write(dir.path().join("settings.json"), settings.to_string()).expect("settings");
        let typed = serde_json::from_value::<crate::schema::Settings>(settings.clone())
            .map(|s| s.assistant_phone_open())
            .unwrap_or(false);
        assert_eq!(assistant_open(dir.path()), typed, "{settings}");
        typed
    };
    let states = [None, Some(true), Some(false)];
    let mut opened = 0;
    for flag in states {
        for debug in states {
            for explicit in states {
                for access in states {
                    let mut settings = serde_json::Map::new();
                    for (key, value) in [("assistant", flag), ("debug", debug), ("experimental_explicit", explicit)] {
                        if let Some(value) = value {
                            settings.insert(key.into(), value.into());
                        }
                    }
                    let mut host = serde_json::Map::from_iter([("enabled".to_string(), true.into())]);
                    if let Some(access) = access {
                        host.insert("assistant_access".into(), access.into());
                    }
                    settings.insert(crate::brand::MOBILE_HOST_KEY.into(), host.into());
                    opened += usize::from(agree(settings.into()));
                }
            }
        }
    }
    assert!(opened > 0 && opened < 81);
    // No Mobile block at all.
    assert!(agree(serde_json::json!({ "assistant": true })));
    // On by default, Debug mode or not; only an explicit `false` closes it.
    assert!(agree(serde_json::json!({})));
    assert!(agree(serde_json::json!({ "debug": true, "experimental_explicit": true })));
    assert!(!agree(serde_json::json!({ "assistant": false })));
    // Wrong types close both.
    for bad in [
        serde_json::json!({ "assistant": "yes" }),
        serde_json::json!({ "assistant": true, "debug": 1 }),
        serde_json::json!({ "assistant": true, crate::brand::MOBILE_HOST_KEY: { "assistant_access": "no" } }),
    ] {
        assert!(!agree(bad));
    }
    // Missing and unreadable files refuse.
    fs::remove_file(dir.path().join("settings.json")).expect("remove");
    assert!(!assistant_open(dir.path()));
}

/// A phone-made prompt or schedule is checked against the same gate
/// (`phone_origin`): the assistant scope reaches every paired phone while
/// open, none once either switch is off, and is unknown (`Err`) while the
/// settings file cannot be read. Spellings of its id never reach a project.
#[test]
fn scope_access_follows_the_assistant_gate() {
    let dir = assistant_state(Some(serde_json::json!({ "assistant": true })), vec![]);
    let env = RootEnv { dir: dir.path().join("root"), fenced: || true };
    let access = ScopeAccess::load_with(dir.path(), &env).expect("access");
    assert_eq!(access.reaches("assistant", "PHONE"), Ok(true));
    assert_eq!(access.reaches("Assistant", "PHONE"), Ok(false), "only the scope's own spelling is a scope id");
    fs::write(dir.path().join("settings.json"), serde_json::json!({ "assistant": true, crate::brand::MOBILE_HOST_KEY: { "assistant_access": false } }).to_string()).expect("off");
    let access = ScopeAccess::load_with(dir.path(), &env).expect("access");
    assert_eq!(access.reaches("assistant", "PHONE"), Ok(false));
    fs::write(dir.path().join("settings.json"), b"{").expect("corrupt");
    let access = ScopeAccess::load_with(dir.path(), &env).expect("access");
    assert!(access.reaches("assistant", "PHONE").is_err());
    assert!(is_assistant_scope_id("assistant") && is_assistant_scope_id(" Assistant ") && !is_assistant_scope_id("assistants"));
    assert!(valid_opaque_control_domain("assistant"));
}

/// An open chat terminal is granted by the catalog while the gate is open
/// and loses the grant at the next load once either switch goes off —
/// which is what `pty_bridge`'s five-second re-check closes it on
/// (`recheck`: a catalog that no longer lists the tab is `access_revoked`).
#[test]
fn an_open_chat_loses_its_grant_when_the_gate_closes() {
    let tmux = format!("{}assistant--agent-bbbbbbbbb1", crate::brand::TMUX_PREFIX);
    let dir = assistant_state(Some(serde_json::json!({ "assistant": true })), vec![]);
    let state = dir.path();
    let chat = crate::services::assistant::work_root(state).join(CHAT_A);
    fs::create_dir_all(&chat).expect("chat folder");
    fs::write(
        state.join("sessions").join("assistant").join("terminals.json"),
        serde_json::json!({ "tabLayout": [chat_tab(CHAT_A, &chat, serde_json::json!({ "cli": "claude" }), "bbbbbbbbb1")] }).to_string(),
    )
    .expect("session");
    let live = HashMap::from([(tmux.clone(), LiveTmux { activity: 5, cwd: chat.canonicalize().unwrap() })]);
    let env = RootEnv { dir: state.join("root"), fenced: || true };
    let load = || Catalog::load_with(state, &[7; 32], &env, &live, &HostLive::default(), true).expect("catalog");
    let open = load();
    let tab_id = open.projects[0].tabs[0].public.id.clone();
    assert!(open.grants(&tab_id, &tmux));
    assert!(open.projects[0].tabs[0].public.available);
    for off in [
        serde_json::json!({ "assistant": false }),
        serde_json::json!({ "assistant": true, crate::brand::MOBILE_HOST_KEY: { "assistant_access": false } }),
    ] {
        fs::write(state.join("settings.json"), off.to_string()).expect("off");
        let closed = load();
        assert!(!closed.grants(&tab_id, &tmux), "{off}");
        assert!(closed.projects.is_empty());
    }
}

/// A `projects.json` record that takes the chat assistant's id — or root's
/// in another spelling — is listed by nobody: the catalog has no such
/// source (until the assistant's own switch lists it), and the record does
/// not borrow its session folder.
#[test]
fn a_project_record_cannot_borrow_a_reserved_scope() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let folder = state.join("folder");
    fs::create_dir_all(&folder).expect("folder");
    let records: Vec<serde_json::Value> = ["assistant", "Assistant", "assistant ", "ASSISTANT", "Root"]
        .iter()
        .map(|id| {
            serde_json::json!({
                "id": id, "name": "Borrowed", "status": "active",
                "directory": folder.to_string_lossy(),
                concat!(crate::app_slug!(), "_mobile_access"): true,
            })
        })
        .chain(std::iter::once(serde_json::json!({
            "id": "p1", "name": "Real", "status": "active",
            "directory": folder.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        })))
        .collect();
    fs::write(state.join("projects.json"), serde_json::to_vec(&records).expect("projects")).expect("write projects");
    let env = RootEnv { dir: folder, fenced: || true };
    let sources = scope_sources(state, &env).expect("sources");
    assert_eq!(sources.iter().map(|s| s.raw_id.as_str()).collect::<Vec<_>>(), ["p1"]);
}

/// A tab a headless create stamped reads only sessions begun since its
/// launch; one started on `--continue`, or never stamped, reads the
/// folder's newest.
#[test]
fn a_fresh_tab_reads_since_its_launch_unless_continued() {
    let saved = |args: Value, launched_at: Option<Value>| {
        serde_json::from_value::<SavedTab>(serde_json::json!({
            "label": "OpenCode", "cmd": "opencode", "cwd": "/p", "kind": "agent",
            "args": args, "launchedAt": launched_at,
        }))
        .expect("saved tab")
    };
    assert_eq!(fresh_since(&saved(serde_json::json!([]), Some(serde_json::json!(1_700_000_000_123_i64)))), Some(1_700_000_000_123));
    assert_eq!(fresh_since(&saved(serde_json::json!(["--continue"]), Some(serde_json::json!(5)))), None);
    for args in [serde_json::json!(["--resume", "latest"]), serde_json::json!(["-r", "latest"]), serde_json::json!(["-c"])] {
        assert_eq!(fresh_since(&saved(args, Some(serde_json::json!(5)))), None);
    }
    assert_eq!(fresh_since(&saved(serde_json::json!([]), None)), None);
    // An odd shape is no stamp, never a file that fails to parse.
    assert_eq!(fresh_since(&saved(serde_json::json!("x"), Some(serde_json::json!("soon")))), None);
}

/// The phone learns which agent a tab runs from the registry, not from the
/// tab's label, so a renamed tab still says "Claude"; an unlisted agent
/// keeps its label, and the command itself is never what is published.
#[test]
fn agent_label_names_the_cli_not_the_tab() {
    let tab = |label: &str, cmd: &str| SavedTab {
        id: None,
        label: label.to_string(),
        cmd: cmd.to_string(),
        cwd: String::new(),
        kind: "agent".to_string(),
        session_id: None,
        resume_args: None,
        tmux_session: None,
        tmux_attach: None,
        location: None,
        ephemeral: false,
        color: None,
        local_launch: None,
        local_runtime: None,
        host_model: None,
        schedule_target_id: None,
        sign_in: false,
        cloud: false,
        args: None,
        launched_at: None,
        assistant: None,
        assistant_device: None,
        auto_label: None,
        task_name: None,
        last_used_at: None,
    };
    assert_eq!(agent_label_of(&tab("release review", "claude")), "Claude");
    assert_eq!(agent_label_of(&tab("Codex", "codex")), "Codex");
    assert_eq!(agent_label_of(&tab("My bot", "/opt/bot --x")), "My bot");
    // A local-model tab names its driver's CLI, not `ollama`.
    let mut local = tab("qwen3:8b · Claude Code", "ollama");
    local.local_launch = Some(serde_json::json!({ "driver": "claude" }));
    assert_eq!(agent_label_of(&local), "Claude");
}

/// A local-model tab driving OpenCode reads its transcript as `opencode`
/// (found by folder); the other drivers keep `ollama`, whose Claude or
/// Codex transcript needs a launch id the tab never has.
#[test]
fn a_local_opencode_tab_reads_as_opencode() {
    let local = |driver: &str| {
        serde_json::from_value::<SavedTab>(serde_json::json!({
            "label": "m · OpenCode", "cmd": "ollama", "cwd": "/p", "kind": "local_agent",
            "localLaunch": { "driver": driver, "model": "m", "args": ["launch", driver, "--model", "m"] },
        }))
        .expect("saved tab")
    };
    assert_eq!(transcript_cmd_of(&local("opencode")), "opencode");
    assert_eq!(transcript_cmd_of(&local("claude")), "ollama");
    let mut agent = local("opencode");
    agent.kind = "agent".into();
    assert_eq!(transcript_cmd_of(&agent), "ollama", "only a local-model tab is remapped");
}

/// Local-model tabs reach the phone as agent tabs (#31bl): Mistral's by its
/// resumable session, the other drivers by a `localLaunch` line Tabtivity
/// builds — never by one it does not, and never without the `agent` token
/// every agent tab's tmux name carries.
#[test]
fn local_model_tabs_are_listed_as_agent_tabs() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let root = state.join("p");
    fs::create_dir_all(&root).expect("root dir");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "p-1",
            "name": "P",
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        }]))
        .expect("projects"),
    )
    .expect("write projects");
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    let tab = |n: &str, cmd: &str, extra: serde_json::Value| {
        let mut row = serde_json::json!({
            "label": format!("Local {n}"),
            "cmd": cmd,
            "cwd": root.to_string_lossy(),
            "kind": "local_agent",
            "tmuxSession": format!("{SLUG}-p-1--agent-10000000{n}"),
        });
        row.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        row
    };
    let launch = |args: serde_json::Value| {
        serde_json::json!({ "localLaunch": { "driver": "claude", "model": "qwen3:8b", "args": args } })
    };
    // The wrong token.
    let mut wrong_token = tab("5", "vibe", serde_json::json!({ "sessionId": "s5" }));
    wrong_token["tmuxSession"] = serde_json::json!(concat!(crate::app_slug!(), "-p-1--local_agent-100000005"));
    fs::write(
        sessions.join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({
            "tabLayout": [
                tab("1", "vibe", serde_json::json!({ "sessionId": "s1" })),
                tab("2", "ollama", launch(serde_json::json!(["launch", "claude", "--model", "qwen3:8b"]))),
                // Not a line Tabtivity builds.
                tab("3", "ollama", launch(serde_json::json!(["serve"]))),
                // Neither resumable nor relaunchable.
                tab("4", "ollama", serde_json::json!({})),
                wrong_token,
            ]
        }))
        .expect("session"),
    )
    .expect("write session");

    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let tabs = &catalog.projects.first().expect("project").tabs;
    let listed: Vec<(&str, &str, Option<&str>)> = tabs
        .iter()
        .map(|t| (t.public.label.as_str(), t.public.kind.as_str(), t.public.agent_label.as_deref()))
        .collect();
    assert_eq!(
        listed,
        vec![("Local 1", "agent", Some("Mistral")), ("Local 2", "agent", Some("Claude"))]
    );
    // Flagged as local, so the phone shows the model and offers no list —
    // and no worktree move, which the desktop offers none of either.
    for listed in tabs {
        let row = serde_json::to_value(&listed.public).expect("row");
        assert_eq!(row["local_model"], serde_json::json!(true));
        assert!(row.get("worktree_movable").is_none(), "{row}");
    }
    // Mistral is a chat CLI; a local Claude Code (read as `ollama`) is not.
    let no_chat: Vec<bool> = tabs.iter().map(|t| t.public.no_chat).collect();
    assert_eq!(no_chat, vec![false, true]);
}

/// A local-model tab on a runtime other than Ollama (`localLaunch.runtimeId`)
/// reaches the phone only with that runtime's own direct line and only while
/// the runtime is still saved in `settings.json`, read raw here as the sidecar
/// reads it (`docs/local_runtimes_plan.md`, decision 8).
#[test]
fn a_runtime_tab_is_listed_only_while_its_runtime_is_saved() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let root = state.join("p");
    fs::create_dir_all(&root).expect("root dir");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "p-1",
            "name": "P",
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        }]))
        .expect("projects"),
    )
    .expect("write projects");
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    let tab = |n: &str, launch: serde_json::Value| {
        serde_json::json!({
            "label": format!("Local {n}"),
            "cmd": "opencode",
            "cwd": root.to_string_lossy(),
            "kind": "local_agent",
            "tmuxSession": format!("{SLUG}-p-1--agent-10000000{n}"),
            "localLaunch": launch,
        })
    };
    let line = serde_json::json!(["--model", "rt-abcd1234/qwen3:8b"]);
    fs::write(
        sessions.join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({
            "tabLayout": [
                tab("1", serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": line, "runtimeId": "rt-abcd1234" })),
                // Its runtime was removed.
                tab("2", serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": ["--model", "rt-gone0001/qwen3:8b"], "runtimeId": "rt-gone0001" })),
                // A runtime line with no runtime is no line Tabtivity builds.
                tab("3", serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": line })),
                // An address on the argv.
                tab("4", serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": ["--model", "rt-abcd1234/qwen3:8b", "http://127.0.0.1:1/v1"], "runtimeId": "rt-abcd1234" })),
                // A runtime id that is not a string.
                tab("5", serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": line, "runtimeId": 7 })),
            ]
        }))
        .expect("session"),
    )
    .expect("write session");
    let listed = |settings: serde_json::Value| {
        fs::write(state.join("settings.json"), settings.to_string()).expect("settings");
        let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
        // (A settings file opens the root console and the assistant too.)
        let project = catalog.projects.iter().find(|p| p.raw_id == "p-1").expect("project");
        project.tabs.iter().map(|t| t.public.label.clone()).collect::<Vec<_>>()
    };
    let saved = serde_json::json!({ "local_runtimes": [{ "id": "rt-abcd1234", "kind": "lmstudio", "base_url": "http://127.0.0.1:1234" }] });
    assert_eq!(listed(saved), vec!["Local 1".to_string()]);
    assert!(listed(serde_json::json!({})).is_empty(), "removed: not listed");
    let remote = serde_json::json!({ "local_runtimes": [{ "id": "rt-abcd1234", "kind": "lmstudio", "base_url": "http://gpu-box.example:1234" }] });
    assert!(listed(remote).is_empty(), "a record that no longer validates");
}

/// A runtime tab with a session id — Claude Code keyed with `--session-id`,
/// OpenCode keyed by its uid, Mistral, which has no launch line and names its
/// runtime only in the top-level `localRuntime` — is resumable by its CLI
/// alone, yet is listed only while its runtime is saved: with the runtime gone
/// a `claude` tab would come back on the cloud with the home's login.
#[test]
fn a_keyed_runtime_tab_vanishes_with_its_runtime() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let root = state.join("p");
    fs::create_dir_all(&root).expect("root dir");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "p-1",
            "name": "P",
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        }]))
        .expect("projects"),
    )
    .expect("write projects");
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    let tab = |n: &str, cmd: &str, extra: serde_json::Value| {
        let mut tab = serde_json::json!({
            "label": format!("Local {n}"),
            "cmd": cmd,
            "cwd": root.to_string_lossy(),
            "kind": "local_agent",
            "sessionId": format!("0b9f6a52-3c1d-4e2f-8a7b-00000000000{n}"),
            "tmuxSession": format!("{SLUG}-p-1--agent-10000000{n}"),
        });
        tab.as_object_mut().expect("object").extend(extra.as_object().expect("object").clone());
        tab
    };
    let rt = "rt-abcd1234";
    let claude = serde_json::json!({ "driver": "claude", "model": "qwen3:8b", "args": ["--model", "qwen3:8b"], "runtimeId": rt });
    let opencode = serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": ["--model", "rt-abcd1234/qwen3:8b"], "runtimeId": rt });
    fs::write(
        sessions.join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({
            "tabLayout": [
                tab("1", "claude", serde_json::json!({ "localRuntime": rt, "localLaunch": claude })),
                tab("2", "opencode", serde_json::json!({ "localRuntime": rt, "localLaunch": opencode })),
                tab("3", "vibe", serde_json::json!({ "localRuntime": rt })),
                // Only the top-level field, its line gone: a `claude` with no line.
                tab("4", "claude", serde_json::json!({ "localRuntime": rt })),
                // Two runtimes that disagree, and one that is no string.
                tab("5", "claude", serde_json::json!({ "localRuntime": "rt-other0001", "localLaunch": claude })),
                tab("6", "vibe", serde_json::json!({ "localRuntime": 7 })),
            ]
        }))
        .expect("session"),
    )
    .expect("write session");
    let listed = |settings: serde_json::Value| {
        fs::write(state.join("settings.json"), settings.to_string()).expect("settings");
        let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
        let project = catalog.projects.iter().find(|p| p.raw_id == "p-1").expect("project");
        project.tabs.iter().map(|t| t.public.label.clone()).collect::<Vec<_>>()
    };
    let saved = serde_json::json!({ "local_runtimes": [
        { "id": rt, "kind": "lmstudio", "base_url": "http://127.0.0.1:1234" },
        { "id": "rt-other0001", "kind": "lmstudio", "base_url": "http://127.0.0.1:1235" },
    ] });
    assert_eq!(listed(saved), ["Local 1", "Local 2", "Local 3"]);
    assert!(listed(serde_json::json!({})).is_empty(), "removed: none is listed");
}

/// Chat is offered only for the verified chat CLIs: any other agent — Gemini,
/// whose store is read for other uses, among them — is flagged for the
/// phone to keep in Terminal.
#[test]
fn only_the_verified_chat_clis_offer_a_chat() {
    use crate::services::agent_transcript::chat_offered;
    for cmd in ["claude", "codex", "opencode", "copilot", "muse", "vibe", "agy", "cursor-agent"] {
        assert!(chat_offered(cmd), "{cmd}");
    }
    for cmd in ["gemini", "qwen", "ollama", ""] {
        assert!(!chat_offered(cmd), "{cmd}");
    }
}

/// The phone's ⎇ chip moves exactly the tabs the desktop Reader's does: a
/// resumable agent of a local project (`worktreeMoveDir`) — never a
/// shell, nor a remote project's agent.
#[test]
fn a_local_resumable_agent_is_flagged_movable_between_worktrees() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let (local, remote) = (state.join("p"), state.join("r"));
    fs::create_dir_all(&local).expect("local dir");
    fs::create_dir_all(&remote).expect("remote dir");
    let access = concat!(crate::app_slug!(), "_mobile_access");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([
            { "id": "p-1", "name": "P", "status": "active", "directory": local.to_string_lossy(), access: true },
            { "id": "r-1", "name": "R", "status": "active", "directory": state.join("r-state").to_string_lossy(), access: true,
              "remote": { "host": "h" }, "mirror": remote.to_string_lossy() },
        ]))
        .expect("projects"),
    )
    .expect("write projects");
    let session = |id: &str, root: &Path, tabs: serde_json::Value| {
        let dir = state.join("sessions").join(id);
        fs::create_dir_all(&dir).expect("session dir");
        let rows: Vec<serde_json::Value> = tabs.as_array().unwrap().iter().map(|t| {
            let mut row = t.clone();
            row["cwd"] = serde_json::json!(root.to_string_lossy());
            row
        }).collect();
        fs::write(dir.join("terminals.json"), serde_json::to_vec(&serde_json::json!({ "tabLayout": rows })).expect("json"))
            .expect("write session");
    };
    session("p-1", &local, serde_json::json!([
        { "label": "Claude", "cmd": "claude", "kind": "agent", "sessionId": "s1", "tmuxSession": format!("{SLUG}-p-1--agent-100000001") },
    ]));
    session("r-1", &remote, serde_json::json!([
        { "label": "Claude", "cmd": "claude", "kind": "agent", "sessionId": "s2", "tmuxSession": format!("{SLUG}-r-1--agent-100000002") },
    ]));

    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let movable = |raw: &str| {
        catalog
            .projects
            .iter()
            .find(|p| p.raw_id == raw)
            .map(|p| p.tabs.iter().map(|t| t.public.worktree_movable).collect::<Vec<_>>())
    };
    assert_eq!(movable("p-1"), Some(vec![true]));
    assert_eq!(movable("r-1"), Some(vec![false]));
}

/// A sign-in tab and a cloud session have no session to resume, yet the
/// phone that asked for one has to attach: the desktop saves it (flagged
/// `signIn` / `cloud`) while it runs, and the catalog lists it. Both
/// flags reach the phone: a sign-in tab opens on its sign-in sheet, a
/// cloud tab on its screen. An agent tab with neither stays unlisted.
#[test]
fn sign_in_and_cloud_tabs_are_listed_without_a_session() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let root = state.join("p");
    fs::create_dir_all(&root).expect("root dir");
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "p-1",
            "name": "P",
            "status": "active",
            "directory": root.to_string_lossy(),
            concat!(crate::app_slug!(), "_mobile_access"): true,
        }]))
        .expect("projects"),
    )
    .expect("write projects");
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    let tab = |n: &str, marker: serde_json::Value| {
        let mut row = serde_json::json!({
            "label": format!("Tab {n}"),
            "cmd": "claude",
            "cwd": root.to_string_lossy(),
            "kind": "agent",
            "tmuxSession": format!("{SLUG}-p-1--agent-10000000{n}"),
        });
        row.as_object_mut().unwrap().extend(marker.as_object().unwrap().clone());
        row
    };
    fs::write(
        sessions.join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({ "tabLayout": [
            tab("1", serde_json::json!({ "signIn": true })),
            tab("2", serde_json::json!({ "cloud": true })),
            tab("3", serde_json::json!({ "signIn": false })),
        ] }))
        .expect("session"),
    )
    .expect("write session");

    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let tabs = &catalog.projects.first().expect("project").tabs;
    let listed: Vec<(&str, Option<&str>, bool, bool)> = tabs
        .iter()
        .map(|t| (t.public.label.as_str(), t.public.agent_label.as_deref(), t.public.sign_in, t.public.cloud))
        .collect();
    assert_eq!(
        listed,
        vec![("Tab 1", Some("Claude"), true, false), ("Tab 2", Some("Claude"), false, true)]
    );
    let json = serde_json::to_value(&tabs[1].public).expect("public tab");
    assert!(json.get("sign_in").is_none(), "an unset flag is left out");
    assert_eq!(json.get("cloud"), Some(&serde_json::json!(true)));
    let json = serde_json::to_value(&tabs[0].public).expect("public tab");
    assert!(json.get("cloud").is_none(), "an unset flag is left out");
}

/// A mobile-enabled box is a scope of its own (#31aa): listed as `kind:
/// box` under its own opaque id, with tabs from `sessions/box_<id>/` whose
/// cwd is the box folder OR a member's phone folder. Its switch is the only
/// consent consulted — a member's own Mobile bit is not — and every member
/// contributes its folder (a remote member its mirror), except a VM
/// without a mirror, which has none; a box with the bit off or no folder
/// is not listed at all.
#[test]
fn a_mobile_enabled_box_is_a_scope_with_the_folder_and_member_roots() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let folder = state.join("boxes").join("paper");
    let member = state.join("lib");
    let remote_mirror = state.join("mirror");
    for d in [&folder, &member, &remote_mirror] {
        fs::create_dir_all(d).expect("dir");
    }
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([
            // The member has Mobile OFF itself: the box's switch covers it.
            { "id": "p-lib", "name": "Lib", "status": "inactive",
              "directory": member.to_string_lossy() },
            { "id": "p-remote", "name": "Remote", "status": "active",
              "directory": state.join("remote-projects").join("p-remote").to_string_lossy(),
              "remote": { "host": "h" }, "mirror": remote_mirror.to_string_lossy() },
            // A VM project without a mirror has no folder to give.
            { "id": "p-vm", "name": "Vm", "status": "active",
              "directory": state.join("remote-projects").join("p-vm").to_string_lossy(),
              "remote": { "host": "h" }, "vm": { "enabled": true } },
        ]))
        .expect("projects"),
    )
    .expect("write projects");
    fs::write(
        state.join("boxes.json"),
        serde_json::to_vec(&serde_json::json!([
            { "id": "b1", "name": "Paper", "member_ids": ["p-lib", "p-remote", "p-vm", "p-gone"],
              "folder": folder.to_string_lossy(), concat!(crate::app_slug!(), "_mobile_access"): true },
            { "id": "b2", "name": "Off", "folder": folder.to_string_lossy() },
            { "id": "b3", "name": "Unopened", concat!(crate::app_slug!(), "_mobile_access"): true },
        ]))
        .expect("boxes"),
    )
    .expect("write boxes");
    let sessions = state.join("sessions").join("box_b1");
    fs::create_dir_all(&sessions).expect("session dir");
    let tab = |label: &str, cwd: &Path, tmux: &str| {
        serde_json::json!({
            "label": label, "cmd": "bash", "kind": "shell",
            "cwd": cwd.to_string_lossy(), "tmuxSession": tmux,
        })
    };
    fs::write(
        sessions.join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({ "tabLayout": [
            tab("Box shell", &folder, concat!(crate::app_slug!(), "-box_b1--shell-123456789")),
            tab("Lib shell", &member, concat!(crate::app_slug!(), "-box_b1--shell-223456789")),
            tab("Remote shell", &remote_mirror, concat!(crate::app_slug!(), "-box_b1--shell-323456789")),
            tab("Foreign", &folder, concat!(crate::app_slug!(), "-p-lib--shell-423456789")),
        ]}))
        .expect("session"),
    )
    .expect("write session");

    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    assert_eq!(catalog.projects.len(), 1, "only the enabled, opened box is listed");
    let b = &catalog.projects[0];
    assert_eq!(b.raw_id, "box:b1");
    assert_eq!(b.public.kind, ScopeKind::Box);
    assert_eq!(b.public.label, "Paper");
    assert_eq!(b.public.status, "active");
    assert_eq!(b.root, folder.canonicalize().unwrap());
    assert_eq!(b.roots.len(), 3, "the folder, the local member and the remote member's mirror: {:?}", b.roots);
    assert!(b.roots.contains(&remote_mirror.canonicalize().unwrap()));
    assert_eq!((b.host, b.folder, b.create), (ProjectHost::Local, true, CreateVerdict::All));
    let labels: Vec<&str> = b.tabs.iter().map(|t| t.public.label.as_str()).collect();
    assert_eq!(labels, vec!["Box shell", "Lib shell", "Remote shell"]);
    assert!(!b.public.id.contains("b1"), "the opaque id must not carry the box id");
    // Every member, as the id its own row would carry; the list narrows them
    // per phone (`host::projects`).
    let ids: Vec<String> = ["p-lib", "p-remote", "p-vm", "p-gone"].iter().map(|id| key_id(&[7; 32], "project", &[id])).collect();
    assert_eq!(b.public.members.as_deref(), Some(ids.as_slice()));
}

/// A box holding one member of each kind, for the tests of which member a tab
/// runs in and which are places: `p-lib` (local), `p-nest` (local, a folder
/// below `p-lib`), `p-cont` (container), `p-copy` (remote, default mirror that
/// exists), `p-nomirror` (remote, mirror not on disk), `p-vm` (VM with an
/// opted-in mirror), `p-locked` (Local models only), `p-pinned` (remote-only).
/// Returns the state dir's box folder and the member directories by id.
struct BoxFixture {
    folder: PathBuf,
    dirs: std::collections::HashMap<&'static str, PathBuf>,
}

fn write_box_fixture(state: &Path, folder_value: Option<&str>) -> BoxFixture {
    let folder = state.join("boxes").join("paper");
    let mut dirs = std::collections::HashMap::new();
    for id in ["p-lib", "p-cont", "p-locked", "p-vm-mirror"] {
        dirs.insert(id, state.join("dirs").join(id));
    }
    dirs.insert("p-nest", state.join("dirs").join("p-lib").join("nested"));
    dirs.insert("p-copy", crate::services::remote_sync::default_mirror_dir_in(state, "p-copy"));
    for dir in dirs.values().chain([&folder]) {
        fs::create_dir_all(dir).expect("dir");
    }
    let record = |id: &str, extra: serde_json::Value| {
        let mut record = serde_json::json!({
            "id": id, "name": format!("N-{}", id.trim_start_matches("p-")), "status": "inactive",
            "directory": state.join("dirs").join(id).to_string_lossy(),
        });
        for (key, value) in extra.as_object().expect("object") {
            record[key] = value.clone();
        }
        record
    };
    fs::write(
        state.join("projects.json"),
        serde_json::to_vec(&serde_json::json!([
            record("p-lib", serde_json::json!({})),
            record("p-nest", serde_json::json!({ "directory": dirs["p-nest"].to_string_lossy() })),
            record("p-cont", serde_json::json!({ "sandbox": { "enabled": true } })),
            record("p-copy", serde_json::json!({ "remote": { "host": "h", "remote_path": "/srv/a" } })),
            record("p-nomirror", serde_json::json!({ "remote": { "host": "h", "remote_path": "/srv/b" } })),
            record("p-vm", serde_json::json!({
                "remote": { "host": "h", "remote_path": "/srv/c" }, "vm": { "enabled": true },
                "mirror": dirs["p-vm-mirror"].to_string_lossy(),
            })),
            record("p-locked", serde_json::json!({ "agent_privacy": { "local_models_only": true } })),
            record("p-pinned", serde_json::json!({ "remote": { "host": "h", "remote_path": "/srv/d", "remote_only": true } })),
        ]))
        .expect("projects"),
    )
    .expect("write projects");
    let folder_value = folder_value.map(str::to_string).unwrap_or_else(|| folder.to_string_lossy().into_owned());
    write_boxes(state, "b1", &["p-lib", "p-nest", "p-cont", "p-copy", "p-nomirror", "p-vm", "p-locked", "p-pinned"], &folder_value);
    BoxFixture { folder, dirs }
}

fn write_boxes(state: &Path, id: &str, members: &[&str], folder: &str) {
    fs::write(
        state.join("boxes.json"),
        serde_json::to_vec(&serde_json::json!([
            { "id": id, "name": "Paper", "member_ids": members, "folder": folder,
              concat!(crate::app_slug!(), "_mobile_access"): true },
        ]))
        .expect("boxes"),
    )
    .expect("write boxes");
}

fn write_box_tabs(state: &Path, box_id: &str, tabs: &[(&str, &Path)]) {
    let sessions = state.join("sessions").join(format!("box_{box_id}"));
    fs::create_dir_all(&sessions).expect("session dir");
    let layout: Vec<serde_json::Value> = tabs
        .iter()
        .enumerate()
        .map(|(n, (label, cwd))| {
            serde_json::json!({
                "label": label, "cmd": "bash", "kind": "shell", "cwd": cwd.to_string_lossy(),
                "tmuxSession": format!("{}-box_{box_id}--shell-{n}23456789", crate::app_slug!()),
            })
        })
        .collect();
    fs::write(sessions.join("terminals.json"), serde_json::to_vec(&serde_json::json!({ "tabLayout": layout })).expect("session"))
        .expect("write session");
}

/// The roots a box lists tabs under follow the desktop's (`compute_box_allowed_roots`):
/// a Local-models-only member, a VM's opted-in mirror and a remote-only member
/// contribute none, a container its directory, a remote member its mirror when
/// that is on disk; and a folder that is relative or climbs through `..` makes
/// the box list nothing at all.
#[test]
fn a_box_lists_roots_by_the_desktops_table_and_refuses_an_unusable_folder() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let fixture = write_box_fixture(state, None);
    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let b = &catalog.projects[0];
    let canon = |p: &Path| p.canonicalize().expect("canonical");
    let want: Vec<PathBuf> = [&fixture.folder, &fixture.dirs["p-lib"], &fixture.dirs["p-nest"], &fixture.dirs["p-cont"], &fixture.dirs["p-copy"]]
        .into_iter()
        .map(|p| canon(p))
        .collect();
    assert_eq!(b.roots, want);
    // A tab sitting in a locked member's or the VM mirror's folder is not listed.
    write_box_tabs(
        state,
        "b1",
        &[("Locked", &fixture.dirs["p-locked"]), ("VM", &fixture.dirs["p-vm-mirror"]), ("Lib", &fixture.dirs["p-lib"])],
    );
    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let labels: Vec<&str> = catalog.projects[0].tabs.iter().map(|t| t.public.label.as_str()).collect();
    assert_eq!(labels, vec!["Lib"]);
    let root_env = state.join("rootdir");

    for bad in ["", "   ", "relative/box", "../escape", "/a/../b"] {
        write_boxes(state, "b1", &["p-lib"], bad);
        let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
        assert!(catalog.projects.is_empty(), "folder {bad:?} must list nothing");
        // The folder a drop sweep walks follows the same rule.
        let sweep = drop_box_roots(state, &root_env);
        assert!(sweep.iter().all(|root| root.has_root() && !root.as_os_str().is_empty()), "{bad:?}: {sweep:?}");
    }
}

/// A box tab's member is the one whose root holds its canonical cwd (the
/// deepest wins, the box folder wins a tie); only the member's name crosses;
/// places are the startable members (not the container, not a copy whose
/// mirror is missing), the rest only counted.
#[test]
fn a_box_tab_names_its_member_and_the_box_lists_its_places() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let fixture = write_box_fixture(state, None);
    let nested = fixture.dirs["p-nest"].join("src");
    fs::create_dir_all(&nested).expect("nested");
    write_box_tabs(
        state,
        "b1",
        &[
            ("In box", &fixture.folder),
            ("In lib", &fixture.dirs["p-lib"]),
            ("In nested", &nested),
            ("In container", &fixture.dirs["p-cont"]),
            ("In copy", &fixture.dirs["p-copy"]),
        ],
    );
    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let b = &catalog.projects[0];
    let named: Vec<(&str, Option<&str>)> = b.tabs.iter().map(|t| (t.public.label.as_str(), t.public.member.as_deref())).collect();
    assert_eq!(
        named,
        vec![
            ("In box", None),
            ("In lib", Some("N-lib")),
            ("In nested", Some("N-nest")),
            ("In container", Some("N-cont")),
            ("In copy", Some("N-copy")),
        ]
    );
    let canon = |p: &Path| p.canonicalize().expect("canonical");
    assert_eq!(b.tabs[0].home, canon(&fixture.folder));
    assert_eq!(b.tabs[2].home, canon(&fixture.dirs["p-nest"]), "the deepest root holds it");
    assert_eq!(b.tabs[1].home, canon(&fixture.dirs["p-lib"]));
    // Places: the local members and the copy; the container is listed for its
    // tabs but not offered, the other four members only counted.
    let places: Vec<(&str, bool)> = b.public.places.iter().map(|p| (p.name.as_str(), p.copy)).collect();
    assert_eq!(places, vec![("N-lib", false), ("N-nest", false), ("N-copy", true)]);
    assert_eq!(b.public.places_hidden, 5, "container, no-mirror copy, VM, locked, remote-only");
    let startable: Vec<&str> = b.members.iter().filter(|m| m.startable).map(|m| m.raw_id.as_str()).collect();
    assert_eq!(startable, vec!["p-lib", "p-nest", "p-copy"]);
    // The wire: names and opaque ids, no raw id or path.
    let wire = serde_json::to_string(&(&b.public, b.tabs.iter().map(|t| &t.public).collect::<Vec<_>>())).expect("wire");
    for raw in ["p-lib", "p-nest", "p-cont", "p-copy", "p-vm", "p-locked", "p-pinned", "\"b1\"", "box:b1"] {
        assert!(!wire.contains(raw), "{raw} leaked: {wire}");
    }
    assert!(!wire.contains(&state.to_string_lossy().into_owned()), "a path leaked: {wire}");
    // A project scope never carries either.
    let project_wire = serde_json::to_value(&b.tabs[0].public).expect("tab");
    assert_eq!(project_wire.get("member"), None);
}

/// The members of a box and the roots they give are the window's list
/// (`boxMembersOfScope`), pinned to it by one fixture both sides read
/// (`src/__tests__/mobile/boxPlaces.fixture.json`): local, a remote member with
/// and without its own `mirror`, a container, a VM, a Local-models-only and a
/// remote-only one. The window lists a container (with a warning); the sidecar
/// lists its tabs too but does not offer it as a place (`startable`).
#[test]
fn a_boxs_members_and_roots_match_the_windows_table() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let text = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/__tests__/mobile/boxPlaces.fixture.json"));
    let fixture: serde_json::Value = serde_json::from_str(&text.replace("{state}", &state.to_string_lossy().replace('\\', "/"))).expect("fixture");
    let members = fixture["members"].as_array().expect("members");
    for member in members {
        fs::create_dir_all(member["dir"].as_str().unwrap()).expect("member dir");
    }
    fs::create_dir_all(fixture["box"]["folder"].as_str().unwrap()).expect("box folder");
    // The VM's opted-in mirror exists too: it must still not be a root.
    fs::create_dir_all(state.join("mirrors").join("p-vm")).expect("vm mirror");
    fs::write(state.join("projects.json"), serde_json::to_vec(&fixture["projects"]).unwrap()).expect("projects");
    let mut record = fixture["box"].clone();
    record[concat!(crate::app_slug!(), "_mobile_access")] = serde_json::json!(true);
    fs::write(state.join("boxes.json"), serde_json::to_vec(&serde_json::json!([record])).unwrap()).expect("boxes");

    let catalog = Catalog::load(state, &[7; 32]).expect("catalog");
    let b = &catalog.projects[0];
    let canon = |path: &str| Path::new(path).canonicalize().expect("canonical");
    let got: Vec<(String, PathBuf, bool)> = b.members.iter().map(|m| (m.raw_id.clone(), m.root.clone(), m.startable)).collect();
    let want: Vec<(String, PathBuf, bool)> = members
        .iter()
        .map(|m| (m["id"].as_str().unwrap().to_string(), canon(m["dir"].as_str().unwrap()), m["startable"].as_bool().unwrap()))
        .collect();
    assert_eq!(got, want);
    let mut roots = vec![canon(fixture["box"]["folder"].as_str().unwrap())];
    roots.extend(want.iter().map(|(_, root, _)| root.clone()));
    assert_eq!(b.roots, roots);
}

/// Two boxes holding one member mint different place ids for it, and the id is
/// a keyed hash of the host key: another host's differs.
#[test]
fn a_place_id_is_bound_to_its_box_and_host() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let _ = write_box_fixture(state, None);
    let other = state.join("boxes").join("other");
    fs::create_dir_all(&other).expect("folder");
    let access = concat!(crate::app_slug!(), "_mobile_access");
    fs::write(
        state.join("boxes.json"),
        serde_json::to_vec(&serde_json::json!([
            { "id": "b1", "name": "One", "member_ids": ["p-lib"], "folder": state.join("boxes").join("paper").to_string_lossy(), access: true },
            { "id": "b2", "name": "Two", "member_ids": ["p-lib"], "folder": other.to_string_lossy(), access: true },
        ]))
        .expect("boxes"),
    )
    .expect("write boxes");
    let a = Catalog::load(state, &[7; 32]).expect("catalog");
    let place = |c: &Catalog, raw: &str| c.projects.iter().find(|p| p.raw_id == raw).expect("box").public.places[0].id.clone();
    assert_ne!(place(&a, "box:b1"), place(&a, "box:b2"));
    let b = Catalog::load(state, &[8; 32]).expect("catalog");
    assert_ne!(place(&a, "box:b1"), place(&b, "box:b1"));
    assert_eq!(place(&a, "box:b1"), key_id(&[7; 32], "member", &["box:b1", "p-lib"]));
}

/// One project record per host type, each with Mobile on.
fn typed_projects(state: &Path) -> Vec<serde_json::Value> {
    let access = crate::brand::MOBILE_ACCESS_KEY;
    let record = |id: &str, extra: serde_json::Value| {
        let mut record = serde_json::json!({
            "id": id, "name": id, "status": "active",
            "directory": state.join("dirs").join(id).to_string_lossy(), access: true,
        });
        for (key, value) in extra.as_object().expect("object") {
            record[key] = value.clone();
        }
        record
    };
    vec![
        record("p-local", serde_json::json!({})),
        record("p-box", serde_json::json!({ "sandbox": { "enabled": true } })),
        record("p-remote", serde_json::json!({ "remote": { "host": "h" } })),
        record(
            "p-moved",
            serde_json::json!({ "remote": { "host": "h" }, "mirror": state.join("moved").to_string_lossy() }),
        ),
        record("p-vm", serde_json::json!({ "remote": { "host": "h" }, "vm": { "enabled": true } })),
        record(
            "p-vm-mirror",
            serde_json::json!({
                "remote": { "host": "h" }, "vm": { "enabled": true },
                "mirror": state.join("vm-mirror").to_string_lossy(),
            }),
        ),
    ]
}

fn load_all(state: &Path, live: &HashMap<String, LiveTmux>) -> Vec<ResolvedProject> {
    let env = RootEnv { dir: state.join("root"), fenced: || true };
    Catalog::load_with(state, &[7; 32], &env, live, &HostLive::default(), true).expect("catalog").projects
}

fn tab_json(label: &str, kind: &str, cwd: &Path, tmux: &str, extra: serde_json::Value) -> serde_json::Value {
    let mut tab = serde_json::json!({
        "label": label, "cmd": if kind == "shell" { "bash" } else { "claude" }, "kind": kind,
        "cwd": cwd.to_string_lossy(), "tmuxSession": tmux, "signIn": kind == "agent",
    });
    for (key, value) in extra.as_object().expect("object") {
        tab[key] = value.clone();
    }
    tab
}

fn write_session(state: &Path, id: &str, tabs: Vec<serde_json::Value>) {
    let sessions = state.join("sessions").join(id);
    fs::create_dir_all(&sessions).expect("session dir");
    fs::write(sessions.join("terminals.json"), serde_json::json!({ "tabLayout": tabs }).to_string())
        .expect("write session");
}

/// No project type is special (plan step 1): a local, container, remote
/// and VM project each opted in are listed, with the folder their type
/// gives the phone — the entry's `directory` for a local or container
/// project, the mirror for a remote one (the default under the state dir,
/// or the entry's `mirror`), a VM's only if it has opted into one — and
/// the create verdict their type allows.
#[test]
fn every_project_type_is_listed_with_its_own_folder() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let default_mirror = crate::services::remote_sync::default_mirror_dir_in(state, "p-remote");
    for d in [
        state.join("dirs").join("p-local"),
        state.join("dirs").join("p-box"),
        default_mirror.clone(),
        state.join("moved"),
        state.join("vm-mirror"),
    ] {
        fs::create_dir_all(d).expect("dir");
    }
    fs::write(state.join("projects.json"), serde_json::to_vec(&typed_projects(state)).expect("projects"))
        .expect("write projects");
    let listed = load_all(state, &HashMap::new());
    let row = |id: &str| listed.iter().find(|p| p.raw_id == id).unwrap_or_else(|| panic!("{id} is listed"));
    let canon = |p: &Path| p.canonicalize().expect("canonical");

    let local = row("p-local");
    assert_eq!((local.host, local.folder, local.create), (ProjectHost::Local, true, CreateVerdict::All));
    assert_eq!(local.root, canon(&state.join("dirs").join("p-local")));
    let container = row("p-box");
    assert_eq!((container.host, container.folder, container.create), (ProjectHost::Container, true, CreateVerdict::None));
    assert_eq!(container.root, canon(&state.join("dirs").join("p-box")));
    let remote = row("p-remote");
    assert_eq!((remote.host, remote.folder, remote.create), (ProjectHost::Remote, true, CreateVerdict::Agents));
    assert_eq!(remote.root, canon(&default_mirror), "not the entry's directory");
    let moved = row("p-moved");
    assert_eq!(moved.root, canon(&state.join("moved")), "an explicit mirror wins over the default");
    let vm = row("p-vm");
    assert_eq!((vm.host, vm.folder, vm.create), (ProjectHost::Vm, false, CreateVerdict::None));
    assert!(vm.roots.is_empty() && vm.tabs.is_empty());
    assert!(!vm.root.exists(), "a folder-less project's root names nothing that exists");
    let vm_mirror = row("p-vm-mirror");
    assert_eq!((vm_mirror.host, vm_mirror.folder, vm_mirror.create), (ProjectHost::Vm, true, CreateVerdict::None));
    assert_eq!(vm_mirror.root, canon(&state.join("vm-mirror")));
    assert_eq!(listed.len(), 6);

    // The per-phone check agrees with the catalog, for every type.
    let env = RootEnv { dir: state.join("root"), fenced: || true };
    let access = ScopeAccess::load_with(state, &env).expect("access");
    for id in ["p-local", "p-box", "p-remote", "p-moved", "p-vm", "p-vm-mirror"] {
        assert_eq!(access.reaches(id, "any-phone"), Ok(true), "{id}");
    }
}

/// A remote project whose mirror is not there yet (never opened on the
/// desktop) and a VM project without one are listed, with no tab and no
/// folder, so the Mobile switch shows on the phone. A local project whose
/// folder is gone is still dropped.
#[test]
fn a_remote_project_without_a_mirror_is_listed_empty() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    fs::write(state.join("projects.json"), serde_json::to_vec(&typed_projects(state)).expect("projects"))
        .expect("write projects");
    // Saved tabs exist, but nothing can be checked against a missing root.
    let tmux = concat!(crate::app_slug!(), "-p-remote--agent-123456789");
    write_session(state, "p-remote", vec![tab_json("Agent", "agent", &state.join("dirs").join("p-remote"), tmux, serde_json::json!({}))]);
    let listed = load_all(state, &HashMap::new());
    let mut ids: Vec<&str> = listed.iter().map(|p| p.raw_id.as_str()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["p-moved", "p-remote", "p-vm", "p-vm-mirror"], "the local and container folders are missing: dropped");
    for p in &listed {
        assert!(!p.folder && !p.has_folder() && p.tabs.is_empty(), "{}", p.raw_id);
        assert_eq!(p.create, CreateVerdict::None, "{}", p.raw_id);
    }
    let remote = listed.iter().find(|p| p.raw_id == "p-remote").unwrap();
    assert_eq!(remote.root, crate::services::remote_sync::default_mirror_dir_in(state, "p-remote"));
}

/// A remote project's desktop-made agent is saved with `cwd` = the entry's
/// state-dir `directory` (the window swaps the mirror in only at spawn):
/// it is listed, and read as running in the mirror. Any other cwd must lie
/// below the mirror; one that does not is dropped.
#[test]
fn a_remote_tab_saved_with_the_project_directory_is_read_in_the_mirror() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let mirror = crate::services::remote_sync::default_mirror_dir_in(state, "p-remote");
    let directory = state.join("dirs").join("p-remote");
    for d in [&mirror, &directory, &mirror.join("src"), &state.join("elsewhere")] {
        fs::create_dir_all(d).expect("dir");
    }
    let projects = typed_projects(state).into_iter().filter(|p| p["id"] == "p-remote").collect::<Vec<_>>();
    fs::write(state.join("projects.json"), serde_json::to_vec(&projects).expect("projects")).expect("write projects");
    let name = |n: u32| format!("{}-p-remote--agent-{n}23456789", crate::app_slug!());
    write_session(
        state,
        "p-remote",
        vec![
            tab_json("Window made", "agent", &directory, &name(1), serde_json::json!({})),
            tab_json("In the mirror", "agent", &mirror.join("src"), &name(2), serde_json::json!({})),
            tab_json("Elsewhere", "agent", &state.join("elsewhere"), &name(3), serde_json::json!({})),
        ],
    );
    let listed = load_all(state, &HashMap::new());
    let remote = &listed[0];
    let tabs: Vec<(&str, PathBuf)> = remote.tabs.iter().map(|t| (t.public.label.as_str(), PathBuf::from(&t.cwd))).collect();
    assert_eq!(
        tabs,
        [
            ("Window made", remote.root.clone()),
            ("In the mirror", mirror.join("src")),
        ],
    );
}

/// A record from before `directory` was persisted names its folder only
/// through `local_file` (`<dir>/project.json`), as the window's
/// `resolveProjectDirectory` reads it: a remote project's window-made agent
/// (saved with that folder as its `cwd`) is still read in the mirror, and a
/// local one's root is that folder. A `local_file` that is not a
/// `project.json` gives nothing.
#[test]
fn a_legacy_record_without_a_directory_key_still_names_its_folder() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let mirror = crate::services::remote_sync::default_mirror_dir_in(state, "p-remote");
    let remote_dir = state.join("dirs").join("p-remote");
    let local_dir = state.join("dirs").join("p-local");
    for d in [&mirror, &remote_dir, &local_dir] {
        fs::create_dir_all(d).expect("dir");
    }
    let legacy = |id: &str, folder: &Path, extra: serde_json::Value| {
        let mut row = serde_json::json!({
            "id": id, "name": id, "status": "active",
            "local_file": folder.join("project.json").to_string_lossy(),
            crate::brand::MOBILE_ACCESS_KEY: true,
        });
        row.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        row
    };
    let projects = [
        legacy("p-remote", &remote_dir, serde_json::json!({ "remote": { "host": "h.invalid" } })),
        legacy("p-local", &local_dir, serde_json::json!({})),
    ];
    fs::write(state.join("projects.json"), serde_json::to_vec(&projects).expect("projects")).expect("write projects");
    write_session(
        state,
        "p-remote",
        vec![tab_json("Window made", "agent", &remote_dir, &format!("{}-p-remote--agent-123456789", crate::app_slug!()), serde_json::json!({}))],
    );
    let listed = load_all(state, &HashMap::new());
    let by_id = |id: &str| listed.iter().find(|p| p.raw_id == id).unwrap_or_else(|| panic!("{id} not listed"));
    let canon = |p: &Path| p.canonicalize().expect("canonical");
    let remote = by_id("p-remote");
    let cwds: Vec<PathBuf> = remote.tabs.iter().map(|t| PathBuf::from(&t.cwd)).collect();
    assert_eq!(cwds.len(), 1);
    assert_eq!(cwds[0], remote.root);
    assert_eq!(remote.root, canon(&mirror));
    assert_eq!(by_id("p-local").root, canon(&local_dir));
    // Only a `project.json` names a folder; a bare file name has no parent to give.
    let record = |local_file: &str| -> ProjectRecord {
        serde_json::from_value(serde_json::json!({ "id": "p", "name": "P", "status": "active", "local_file": local_file })).unwrap()
    };
    assert_eq!(record("/a/b/project.json").directory(), Some(PathBuf::from("/a/b")));
    for odd in ["/a/b/notes.json", "project.json", "/project.json", ""] {
        assert_eq!(record(odd).directory(), None, "{odd}");
    }
}

/// On a remote or VM project the catalog lists only the tabs the window
/// runs locally: a location-less shell is remote, a `host:w1` or `remote`
/// agent is on a host, a location-less agent is local. A container project
/// drops what runs in the container — every agent, and a shell while the
/// spec's scope is `all` — and lists a scope-`agents` spec's shells.
#[test]
fn only_tabs_with_a_local_session_are_listed_on_remote_vm_and_container_projects() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    allow_shells(state);
    let mut projects = typed_projects(state);
    projects.push(serde_json::json!({
        "id": "p-agents", "name": "p-agents", "status": "active",
        "directory": state.join("dirs").join("p-agents").to_string_lossy(),
        crate::brand::MOBILE_ACCESS_KEY: true,
        "sandbox": { "enabled": true, "scope": "agents" },
    }));
    fs::write(state.join("projects.json"), serde_json::to_vec(&projects).expect("projects")).expect("write projects");
    let dirs = state.join("dirs");
    let roots = [
        ("p-local", dirs.join("p-local")),
        ("p-box", dirs.join("p-box")),
        ("p-agents", dirs.join("p-agents")),
        ("p-vm-mirror", state.join("vm-mirror")),
        ("p-remote", crate::services::remote_sync::default_mirror_dir_in(state, "p-remote")),
    ];
    for (id, root) in &roots {
        fs::create_dir_all(root).expect("root");
        let n = |kind: &str, i: u32| format!("{}-{id}--{kind}-{i}23456789", crate::app_slug!());
        let tabs = vec![
            tab_json("agent", "agent", root, &n("agent", 1), serde_json::json!({})),
            tab_json("agent remote", "agent", root, &n("agent", 2), serde_json::json!({ "location": "remote" })),
            tab_json("agent w1", "agent", root, &n("agent", 3), serde_json::json!({ "location": "host:w1" })),
            tab_json("shell", "shell", root, &n("shell", 4), serde_json::json!({})),
            tab_json("shell local", "shell", root, &n("shell", 5), serde_json::json!({ "location": "local" })),
        ];
        write_session(state, id, tabs);
    }
    let listed = load_all(state, &HashMap::new());
    let labels = |id: &str| -> Vec<String> {
        listed.iter().find(|p| p.raw_id == id).unwrap_or_else(|| panic!("{id}")).tabs.iter().map(|t| t.public.label.clone()).collect()
    };
    assert_eq!(labels("p-local"), ["agent", "agent remote", "agent w1", "shell", "shell local"], "a local project is unfiltered");
    assert_eq!(labels("p-remote"), ["agent", "shell local"]);
    assert!(labels("p-vm-mirror").is_empty(), "a VM project is pinned to the VM");
    assert!(labels("p-box").is_empty(), "scope all: agents and shells run in the container");
    assert_eq!(labels("p-agents"), ["shell", "shell local"], "scope agents leaves the shells on the host");
}

/// The tab-locality rule is the window's `effectiveTabLocation`, pinned
/// to it by one table both sides read
/// (`src/__tests__/mobile/tabLocality.fixture.json`).
#[test]
fn the_tab_locality_rule_matches_the_windows_table() {
    let table: Vec<serde_json::Value> = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../src/__tests__/mobile/tabLocality.fixture.json"
    )))
    .expect("fixture");
    assert!(table.len() > 10);
    for row in table {
        let (kind, location, pinned) = (row["kind"].as_str().unwrap(), row["location"].as_str(), row["pinned"].as_bool().unwrap());
        assert_eq!(tab_is_local(kind, location, pinned), row["local"].as_bool().unwrap(), "{row}");
    }
}

/// The project-type table the window's `projectTabHost` reads too
/// (`src/__tests__/mobile/projectHostReach.fixture.json`): the host word,
/// whether a tab of a kind and location runs on this machine, and the
/// create verdict of a project with a folder (a remote-only one: with a
/// machine to start on). The pin is read off the record ([`host_pinned`]),
/// as the window's `isHostPinned` reads it.
#[test]
fn the_project_host_table_matches_the_windows() {
    let table: Vec<serde_json::Value> = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../src/__tests__/mobile/projectHostReach.fixture.json"
    )))
    .expect("fixture");
    assert!(table.len() > 50);
    for row in table {
        let mut record = serde_json::json!({ "id": "p", "name": "P", "status": "active" });
        for (key, value) in row["record"].as_object().expect("record") {
            record[key] = value.clone();
        }
        let project: ProjectRecord = serde_json::from_value(record).expect("record");
        let host = project_host(&project);
        let pinned = host_pinned(&project);
        assert_eq!(serde_json::to_value(host).unwrap(), row["host"], "{row}");
        let reach = runs_on_this_machine(host, pinned, container_shells(&project), row["kind"].as_str().unwrap(), row["location"].as_str());
        assert_eq!(reach, row["reach"].as_bool().unwrap(), "{row}");
        let lists = phone_lists_tab(host, pinned, container_shells(&project), row["kind"].as_str().unwrap(), row["location"].as_str());
        assert_eq!(lists, row["lists"].as_bool().unwrap(), "{row}");
        assert_eq!(serde_json::to_value(create_verdict(host, true, pinned, true)).unwrap(), row["create"], "{row}");
    }
}

/// A remote project with Mobile on: its primary host, worker `w1`, and its
/// tabs as the window saved them — `persist_sessions` as given.
fn host_tab_state(persist: Option<bool>, vm: bool) -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let mut remote = serde_json::json!({ "user": "alice", "host": "primary.example", "remote_path": "/srv/p" });
    if let Some(persist) = persist {
        remote["persist_sessions"] = persist.into();
    }
    let mut record = serde_json::json!({
        "id": "p-host", "name": "Host project", "status": "active",
        "directory": state.join("dirs").join("p-host").to_string_lossy(),
        crate::brand::MOBILE_ACCESS_KEY: true,
        "remote": remote,
        "compute_hosts": [{ "id": "w1", "user": "alice", "host": "w1.example", "remote_path": "/srv/w" }],
    });
    if vm {
        record["vm"] = serde_json::json!({ "enabled": true });
    }
    fs::write(state.join("projects.json"), serde_json::to_vec(&[record]).unwrap()).unwrap();
    let name = |kind: &str, n: u32| format!("{}-p-host--{kind}-{n}23456789", crate::app_slug!());
    let cwd = state.join("dirs").join("p-host");
    let agent = |label: &str, n: u32, extra: serde_json::Value| {
        let mut tab = tab_json(label, "agent", &cwd, &name("agent", n), serde_json::json!({ "signIn": false, "sessionId": format!("sess-{n}") }));
        tab.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        tab
    };
    write_session(
        state,
        "p-host",
        vec![
            agent("on primary", 1, serde_json::json!({ "location": "remote" })),
            agent("on the worker", 2, serde_json::json!({ "location": "host:w1" })),
            agent("on a gone worker", 3, serde_json::json!({ "location": "host:w9" })),
            agent("local, no mirror", 4, serde_json::json!({})),
            agent("sign-in", 5, serde_json::json!({ "location": "remote", "signIn": true })),
            agent("cloud", 6, serde_json::json!({ "location": "remote", "cloud": true })),
            agent("ephemeral", 7, serde_json::json!({ "location": "remote", "ephemeral": true })),
            agent("attached", 8, serde_json::json!({ "location": "remote", "tmuxAttach": "foreign" })),
            agent("no session id", 9, serde_json::json!({ "location": "remote", "sessionId": null })),
            tab_json("host shell", "shell", &cwd, &name("shell", 10), serde_json::json!({})),
            tab_json("foreign name", "shell", &cwd, "someone-elses-session", serde_json::json!({})),
        ],
    );
    (dir, name("agent", 1))
}

fn load_hosts(state: &Path, hosts: &HostLive, host_tabs: bool) -> ResolvedProject {
    let env = RootEnv { dir: state.join("root"), fenced: || true };
    let mut listed = Catalog::load_with(state, &[7; 32], &env, &HashMap::new(), hosts, host_tabs).expect("catalog").projects;
    assert_eq!(listed.len(), 1);
    listed.remove(0)
}

fn spec_of(host: &str) -> RemoteSpec {
    serde_json::from_value(serde_json::json!({ "user": "alice", "host": host, "remote_path": "/x" })).unwrap()
}

/// The machines a phone-made agent may start on: the primary then each
/// worker, under the window's location words — and none where a tab
/// started there would never be listed (no tmux on the host, no host
/// tabs in this build, a VM).
#[test]
fn a_remote_project_offers_its_machines_only_where_host_tabs_are_listed() {
    let (dir, _) = host_tab_state(None, false);
    let project = load_hosts(dir.path(), &HostLive::default(), true);
    let machines: Vec<_> = project.machines.iter().map(|m| (m.location.as_str(), m.label.as_str(), m.primary, m.runnable)).collect();
    assert_eq!(machines, [("remote", "primary.example", true, true), ("host:w1", "w1.example", false, true)]);
    assert!(load_hosts(dir.path(), &HostLive::default(), false).machines.is_empty(), "no host tabs in this build");
    let (off, _) = host_tab_state(Some(false), false);
    assert!(load_hosts(off.path(), &HostLive::default(), true).machines.is_empty(), "persist_sessions off");
    let (vm, _) = host_tab_state(None, true);
    assert!(load_hosts(vm.path(), &HostLive::default(), true).machines.is_empty(), "a VM project");
}

/// A worker's own label names it; one that neither shares the primary's
/// folder nor keeps a synced copy has no tree to run in.
#[test]
fn a_machine_is_named_by_its_label_and_runnable_only_with_the_code() {
    let worker = |extra: serde_json::Value| {
        let mut host = serde_json::json!({ "id": "w2", "user": "alice", "host": "w2.example", "remote_path": "/srv/w" });
        host.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value::<ComputeHost>(host).unwrap()
    };
    let hosts = ProjectHosts {
        primary: Some(serde_json::from_value(serde_json::json!({ "host": "p.example", "remote_path": "/x", "label": " gpu-1 " })).unwrap()),
        workers: vec![
            worker(serde_json::json!({ "label": "gpu-2" })),
            worker(serde_json::json!({ "sync_code": false })),
            worker(serde_json::json!({ "sync_code": false, "shared_fs": true })),
        ],
        persist: true,
        pinned: false,
    };
    let machines: Vec<_> = hosts.machines().into_iter().map(|m| (m.label, m.runnable)).collect();
    assert_eq!(
        machines,
        [("gpu-1".to_string(), true), ("gpu-2".to_string(), true), ("w2.example".to_string(), false), ("w2.example".to_string(), true)]
    );
    // A remote-only project has no mirror to feed a synced copy (D4): only
    // the primary and a worker on its folder hold the code.
    let pinned = ProjectHosts { pinned: true, ..hosts };
    let runnable: Vec<_> = pinned.machines().into_iter().map(|m| m.runnable).collect();
    assert_eq!(runnable, [true, false, false, true]);
}

/// Plan step 2: a remote project's host tabs are listed off the session
/// file with no mirror on disk — a resumable agent on the primary or on a
/// worker the record names, and a shell behind `shell_tabs` — and nothing
/// else (a gone worker, sign-in, cloud, ephemeral, attached, unresumable,
/// foreign-named). They are available only by the host snapshot, carry
/// no cwd, and cross as `on_host` with nothing raw.
#[test]
fn remote_host_tabs_are_listed_by_the_record_and_reached_through_the_snapshot() {
    let (dir, primary_session) = host_tab_state(None, false);
    let state = dir.path();
    let labels = |p: &ResolvedProject| p.tabs.iter().map(|t| t.public.label.clone()).collect::<Vec<_>>();

    let project = load_hosts(state, &HostLive::default(), true);
    assert!(!project.folder, "no mirror on disk");
    assert_eq!(labels(&project), ["on primary", "on the worker"]);
    for tab in &project.tabs {
        assert!(tab.public.on_host && tab.place.on_host() && tab.cwd.is_empty(), "{}", tab.public.label);
        assert!(!tab.public.available, "no master known: {}", tab.public.label);
        assert!(tab.public.host_down, "no master known: {}", tab.public.label);
        assert!(tab.place.host_ssh().is_none());
    }
    assert_eq!((project.public.live_sessions, project.public.inactive_sessions), (0, 2));

    allow_shells(state);
    assert_eq!(labels(&load_hosts(state, &HostLive::default(), true)), ["on primary", "on the worker", "host shell"]);

    // The primary's master is up with no session list (no window, or an
    // HPC host); w1's tmux answered without the tab's session.
    let mut hosts = HostLive::default();
    let socket = std::env::temp_dir().join("cm-primary");
    hosts.insert(&spec_of("primary.example"), HostReach { control_path: socket.clone(), sessions: None });
    let listed: std::collections::HashSet<String> = [primary_session.clone()].into();
    hosts.insert(&spec_of("w1.example"), HostReach { control_path: std::env::temp_dir().join("cm-w1"), sessions: Some(listed) });
    let project = load_hosts(state, &hosts, true);
    let by_label = |label: &str| project.tabs.iter().find(|t| t.public.label == label).unwrap_or_else(|| panic!("{label}"));
    assert!(by_label("on primary").public.available);
    assert!(by_label("host shell").public.available, "a location-less shell is on the primary");
    assert!(!by_label("on the worker").public.available, "w1's tmux does not hold it");
    // The master answers, so the session ended on the host: not host_down.
    assert!(project.tabs.iter().all(|t| !t.public.host_down));
    let ssh = by_label("on primary").place.host_ssh().expect("rides the primary's master");
    assert_eq!((ssh.spec.host.as_str(), ssh.control_path.clone()), ("primary.example", socket));
    assert!(by_label("on the worker").place.host_ssh().is_some(), "w1's master is up; its session is not");
    assert_eq!((project.public.live_sessions, project.public.inactive_sessions), (2, 1), "the worker's tab is listed, not running");

    let wire = serde_json::to_string(&project.tabs.iter().map(|t| &t.public).collect::<Vec<_>>()).unwrap();
    assert!(wire.contains(r#""on_host":true"#), "{wire}");
    // Each tab is named by the machine it runs on, and nothing else of it crosses.
    assert_eq!(by_label("on primary").public.host_label.as_deref(), Some("primary.example"));
    assert_eq!(by_label("on the worker").public.host_label.as_deref(), Some("w1.example"));
    for raw in ["/srv/", "cm-", &primary_session, "sess-1", "alice"] {
        assert!(!wire.contains(raw), "{raw} crossed: {wire}");
    }
}

/// The locality chip's facts: a host tab knows the location word it runs at
/// (never on the wire), and a plain resumable agent of a remote project with
/// a second place to go is `location_movable` — where host tabs are listed
/// at all, never in a VM project.
#[test]
fn a_remote_projects_agent_tabs_know_their_location_and_may_move() {
    let (dir, _) = host_tab_state(None, false);
    let project = load_hosts(dir.path(), &HostLive::default(), true);
    let rows: Vec<_> = project.tabs.iter().map(|t| (t.public.label.as_str(), t.location.as_str(), t.public.location_movable)).collect();
    assert_eq!(rows, [("on primary", "remote", true), ("on the worker", "host:w1", true)]);
    let wire = serde_json::to_string(&project.tabs.iter().map(|t| &t.public).collect::<Vec<_>>()).unwrap();
    assert!(wire.contains(r#""location_movable":true"#) && !wire.contains("host:w1"), "{wire}");
    assert!(load_hosts(dir.path(), &HostLive::default(), false).tabs.iter().all(|t| !t.public.location_movable));
}

/// No host session exists for a minted name while the project does not
/// persist sessions; a VM project keeps its rule (pinned to the VM, out of
/// scope here); a Windows build lists no host tab.
#[test]
fn host_tabs_need_persisted_sessions_a_non_vm_project_and_tmux_terminals() {
    let (dir, _) = host_tab_state(Some(false), false);
    assert!(load_hosts(dir.path(), &HostLive::default(), true).tabs.is_empty());
    let (dir, _) = host_tab_state(Some(true), false);
    assert_eq!(load_hosts(dir.path(), &HostLive::default(), true).tabs.len(), 2);
    let (dir, _) = host_tab_state(None, true);
    assert!(load_hosts(dir.path(), &HostLive::default(), true).tabs.is_empty(), "a VM project lists no host tab");
    assert!(!host_tabs_on(true), "Windows");
    assert!(host_tabs_on(false));
    let (dir, _) = host_tab_state(None, false);
    assert!(load_hosts(dir.path(), &HostLive::default(), host_tabs_on(true)).tabs.is_empty());
}

/// [`host_tab_state`] for a remote-only project (`remote.remote_only`):
/// the same record and tabs, plus a stale `mirror` key and a leftover
/// default mirror folder on disk (neither makes it a folder), an agent and
/// a shell saved `"local"`, and a local-model tab.
fn remote_only_state(persist: Option<bool>) -> (tempfile::TempDir, String) {
    let (dir, primary) = host_tab_state(persist, false);
    let state = dir.path();
    let path = state.join("projects.json");
    let mut records: Vec<serde_json::Value> = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let stale = state.join("old-mirror");
    fs::create_dir_all(&stale).unwrap();
    records[0]["remote"]["remote_only"] = true.into();
    records[0]["mirror"] = stale.to_string_lossy().into();
    fs::write(&path, serde_json::to_vec(&records).unwrap()).unwrap();
    fs::create_dir_all(crate::services::remote_sync::default_mirror_dir_in(state, "p-host")).unwrap();
    let session = state.join("sessions").join("p-host").join("terminals.json");
    let mut layout: serde_json::Value = serde_json::from_slice(&fs::read(&session).unwrap()).unwrap();
    let cwd = state.join("dirs").join("p-host");
    let name = |kind: &str, n: u32| format!("{}-p-host--{kind}-{n}23456789", crate::app_slug!());
    let tabs = layout["tabLayout"].as_array_mut().unwrap();
    tabs.push(tab_json("saved local", "agent", &cwd, &name("agent", 11), serde_json::json!({ "signIn": false, "sessionId": "sess-11", "location": "local" })));
    tabs.push(tab_json("shell saved local", "shell", &cwd, &name("shell", 12), serde_json::json!({ "location": "local" })));
    tabs.push(tab_json("local model", "local_agent", &cwd, &name("agent", 13), serde_json::json!({ "signIn": false, "sessionId": "sess-13", "location": "local" })));
    fs::write(&session, layout.to_string()).unwrap();
    (dir, primary)
}

/// A remote-only project (E7) has no folder on the phone — not its stale
/// `mirror` key, not a leftover default folder — and runs nothing here:
/// every agent and shell is on its host, one saved `"local"` or with no
/// location on the primary (the window's pinned locality), and the
/// local-model tab is not listed at all (D11). Its primary and machines are
/// filled, so the phone may start agents there; the row says `remote_only`
/// and nothing raw.
#[test]
fn a_remote_only_project_runs_everything_on_its_host() {
    let (dir, _) = remote_only_state(None);
    let state = dir.path();
    allow_shells(state);
    let records: Vec<ProjectRecord> = serde_json::from_slice(&fs::read(state.join("projects.json")).unwrap()).unwrap();
    assert!(host_pinned(&records[0]));
    assert_eq!(project_host(&records[0]), ProjectHost::Remote, "the browser word stays remote");
    assert_eq!(mobile_root(state, &records[0]), None);

    let project = load_hosts(state, &HostLive::default(), true);
    assert!(project.pinned && !project.folder && !project.has_folder());
    assert!(project.public.remote_only);
    assert_eq!(project.host, ProjectHost::Remote);
    assert_eq!(project.create, CreateVerdict::Agents, "agents on its machines");
    assert_eq!(project.primary_host.as_ref().map(|spec| spec.host.as_str()), Some("primary.example"));
    let machines: Vec<_> = project.machines.iter().map(|m| (m.location.as_str(), m.runnable)).collect();
    assert_eq!(machines, [("remote", true), ("host:w1", false)], "w1 keeps a synced copy, which nothing feeds (D4)");
    let mut labels: Vec<_> = project.tabs.iter().map(|t| t.public.label.as_str()).collect();
    labels.sort_unstable();
    assert_eq!(labels, ["host shell", "local, no mirror", "on primary", "on the worker", "saved local", "shell saved local"]);
    for tab in &project.tabs {
        assert!(tab.public.on_host && tab.place.on_host() && tab.cwd.is_empty(), "{}", tab.public.label);
    }
    let wire = serde_json::to_string(&project.public).unwrap();
    assert!(wire.contains(r#""remote_only":true"#), "{wire}");
    for raw in ["primary.example", "old-mirror", "p-host", "/srv/", "alice"] {
        assert!(!wire.contains(raw), "{raw} crossed: {wire}");
    }

    // Every tab of it, whatever its kind or saved location, starts nowhere here.
    for kind in ["agent", "shell", "local_agent"] {
        for location in [None, Some("local"), Some("remote"), Some("host:w1")] {
            assert_eq!(launch_place(state, "p-host", kind, location), LaunchPlace::NotAttachable, "{kind} {location:?}");
        }
    }
    // The refresher probes its hosts, as the catalog lists tabs on them.
    if host_tabs_here() {
        let mut hosts: Vec<String> = host_probe_targets(state).into_iter().map(|spec| spec.host).collect();
        hosts.sort();
        assert_eq!(hosts, ["primary.example", "w1.example"]);
    }
}

/// The phone's project row says whether the project is Local models only and whether
/// its network is cut, as two plain flags read with the backend's own rule
/// (`agent_privacy::privacy_of_value`): an unset project reads false and carries
/// neither key, a malformed record reads as locked, and the setting itself, the id
/// and the folder never cross.
#[test]
fn a_project_row_carries_the_local_models_only_flags_and_nothing_else() {
    let wire_of = |privacy: Option<serde_json::Value>| {
        let (dir, _) = host_tab_state(None, false);
        let path = dir.path().join("projects.json");
        let mut records: Vec<serde_json::Value> = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        if let Some(value) = privacy {
            records[0]["agent_privacy"] = value;
        }
        fs::write(&path, serde_json::to_vec(&records).unwrap()).unwrap();
        let project = load_hosts(dir.path(), &HostLive::default(), true);
        let flags = (project.public.local_models_only, project.public.cut_network);
        (flags, serde_json::to_string(&project.public).unwrap())
    };
    let (flags, wire) = wire_of(None);
    assert_eq!(flags, (false, false));
    assert!(!wire.contains("local_models_only") && !wire.contains("cut_network"), "an unlocked project says nothing: {wire}");
    assert_eq!(wire_of(Some(serde_json::Value::Null)).0, (false, false));
    assert_eq!(wire_of(Some(serde_json::json!({}))).0, (false, false));
    assert_eq!(wire_of(Some(serde_json::json!({ "local_models_only": false, "cut_network": false }))).0, (false, false));
    let (flags, wire) = wire_of(Some(serde_json::json!({ "local_models_only": true, "cut_network": false })));
    assert_eq!(flags, (true, false));
    assert!(wire.contains(r#""local_models_only":true"#) && !wire.contains("cut_network"), "{wire}");
    let (flags, wire) = wire_of(Some(serde_json::json!({ "local_models_only": true, "cut_network": true, "future": 1 })));
    assert_eq!(flags, (true, true));
    assert!(wire.contains(r#""cut_network":true"#) && !wire.contains("future") && !wire.contains("agent_privacy"), "{wire}");
    // Cut network means something only beneath Local models only.
    assert_eq!(wire_of(Some(serde_json::json!({ "cut_network": true }))).0, (false, false));
    // A record of another shape reads as locked, as the gate reads it.
    assert_eq!(wire_of(Some(serde_json::json!("yes"))).0, (true, false));
}

/// With no machine a phone-made agent may start on (host sessions not
/// persisted, or a build that lists no host tab), a remote-only project
/// takes nothing from the phone; a plain remote project's row carries no
/// `remote_only` at all.
#[test]
fn a_remote_only_project_without_machines_creates_nothing() {
    let (dir, _) = remote_only_state(Some(false));
    let project = load_hosts(dir.path(), &HostLive::default(), true);
    assert!(project.machines.is_empty());
    assert_eq!(project.create, CreateVerdict::None);
    let (dir, _) = remote_only_state(None);
    assert_eq!(load_hosts(dir.path(), &HostLive::default(), false).create, CreateVerdict::None, "no host tabs here");
    let (dir, _) = host_tab_state(None, false);
    let plain = load_hosts(dir.path(), &HostLive::default(), true);
    assert!(!plain.pinned && !plain.public.remote_only);
    assert!(!serde_json::to_string(&plain.public).unwrap().contains("remote_only"));
}

/// The pin is the backend's `RemoteSpec::is_remote_only` read off the loose
/// record (a VM outranks a `false`), and only a real `true` pins.
#[test]
fn the_pin_matches_the_specs_posture() {
    let record = |extra: serde_json::Value| -> ProjectRecord {
        let mut record = serde_json::json!({ "id": "p", "name": "P", "status": "active" });
        for (key, value) in extra.as_object().unwrap() {
            record[key] = value.clone();
        }
        serde_json::from_value(record).unwrap()
    };
    for (remote, vm_record, pinned) in [
        (serde_json::json!({ "host": "h" }), false, false),
        (serde_json::json!({ "host": "h", "remote_only": true }), false, true),
        (serde_json::json!({ "host": "h", "remote_only": false }), false, false),
        (serde_json::json!({ "host": "h", "vm": true }), false, true),
        (serde_json::json!({ "host": "h", "vm": true, "remote_only": false }), false, true),
        (serde_json::json!({ "host": "h", "remote_only": "yes" }), false, false),
        (serde_json::json!({ "host": "h" }), true, true),
    ] {
        let mut extra = serde_json::json!({ "remote": remote.clone() });
        if vm_record {
            extra["vm"] = serde_json::json!({ "enabled": true });
        }
        assert_eq!(host_pinned(&record(extra)), pinned, "{remote} vm={vm_record}");
        if let Ok(spec) = serde_json::from_value::<RemoteSpec>(remote.clone()) {
            if !vm_record {
                assert_eq!(spec.is_remote_only(), pinned, "{remote}");
            }
        }
    }
    assert!(!host_pinned(&record(serde_json::json!({}))), "a local project");
}

/// The refresher probes exactly the hosts the catalog would list a tab
/// on, each once; a project without listable host tabs adds none.
#[test]
fn the_probe_targets_are_the_hosts_of_listable_host_tabs() {
    let (dir, _) = host_tab_state(None, false);
    let hosts = |state: &Path| {
        let mut names: Vec<String> = host_probe_targets(state).into_iter().map(|spec| spec.host).collect();
        names.sort();
        names
    };
    if !host_tabs_here() {
        assert!(hosts(dir.path()).is_empty());
        return;
    }
    assert_eq!(hosts(dir.path()), ["primary.example", "w1.example"], "the gone worker w9 is not probed");
    let (dir, _) = host_tab_state(Some(false), false);
    assert!(hosts(dir.path()).is_empty());
    let (dir, _) = host_tab_state(None, true);
    assert!(hosts(dir.path()).is_empty());
}

/// The `mirror` key is read leniently: a string is the folder, anything
/// else is none, and a record with an odd one still parses.
#[test]
fn the_mirror_key_is_read_leniently() {
    let project = |value: &str| -> ProjectRecord {
        serde_json::from_str(&format!(r#"{{"id":"p","name":"P","status":"active","mirror":{value}}}"#)).unwrap()
    };
    assert_eq!(project(r#""/m""#).mirror.as_deref(), Some("/m"));
    for odd in ["7", "null", "[]", r#"{"a":1}"#, "true"] {
        assert_eq!(project(odd).mirror, None, "{odd}");
    }
    let absent: ProjectRecord = serde_json::from_str(r#"{"id":"p","name":"P","status":"active"}"#).unwrap();
    assert_eq!(absent.mirror, None);
    // A blank mirror is no mirror: the default stands in.
    let blank = project(r#""  ""#);
    let state = Path::new("state");
    assert_eq!(mobile_root(state, &blank), None, "a local record keeps its directory rule");
    let remote = ProjectRecord { remote: Some(serde_json::json!({ "host": "h" })), ..blank };
    assert_eq!(mobile_root(state, &remote), Some(crate::services::remote_sync::default_mirror_dir_in(state, "p")));
}

/// The tags (`categories`) are read leniently and cleaned the desktop's way:
/// string entries only, whitespace collapsed, case-insensitive repeats and
/// blanks dropped, capped in count and length; an odd value is no tags and
/// the record still parses.
#[test]
fn the_tags_are_read_leniently_and_capped() {
    let project = |value: &str| -> ProjectRecord {
        serde_json::from_str(&format!(r#"{{"id":"p","name":"P","status":"active","categories":{value}}}"#)).unwrap()
    };
    assert_eq!(project(r#"["work", " client   x ", "Work", "", 3, null]"#).categories, ["work", "client x"]);
    for odd in ["7", "null", r#""work""#, r#"{"a":1}"#, "true"] {
        assert!(project(odd).categories.is_empty(), "{odd}");
    }
    let absent: ProjectRecord = serde_json::from_str(r#"{"id":"p","name":"P","status":"active"}"#).unwrap();
    assert!(absent.categories.is_empty());
    let many: Vec<String> = (0..30).map(|i| format!("t{i}")).collect();
    assert_eq!(project(&serde_json::to_string(&many).unwrap()).categories.len(), MAX_PHONE_TAGS);
    let long = project(&serde_json::to_string(&["x".repeat(200)]).unwrap());
    assert_eq!(long.categories[0].chars().count(), MAX_PHONE_TAG_CHARS);
}

/// The per-phone list, end to end through a load: absent reaches every
/// phone, a list only its ids, an empty or malformed one none — and a
/// malformed value costs that scope alone, never the rest of the file. A
/// list on a scope whose switch is off opens nothing.
#[test]
fn a_scope_with_a_device_list_reaches_only_those_phones() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let devices = crate::brand::MOBILE_DEVICES_KEY;
    let access = crate::brand::MOBILE_ACCESS_KEY;
    let folder = state.join("boxes").join("paper");
    fs::create_dir_all(&folder).expect("box folder");
    let mut projects = Vec::new();
    for id in ["p-all", "p-one", "p-empty", "p-bad", "p-off"] {
        let root = state.join(id);
        fs::create_dir_all(&root).expect("root");
        let mut record = serde_json::json!({
            "id": id, "name": id, "status": "active",
            "directory": root.to_string_lossy(), access: id != "p-off",
        });
        match id {
            "p-one" | "p-off" => record[devices] = serde_json::json!(["d1"]),
            "p-empty" => record[devices] = serde_json::json!([]),
            "p-bad" => record[devices] = serde_json::json!("d1"),
            _ => {}
        }
        projects.push(record);
    }
    fs::write(state.join("projects.json"), serde_json::to_vec(&projects).expect("projects"))
        .expect("write projects");
    fs::write(
        state.join("boxes.json"),
        serde_json::to_vec(&serde_json::json!([
            { "id": "b-all", "name": "All", "folder": folder.to_string_lossy(), access: true },
            { "id": "b-two", "name": "Two", "folder": folder.to_string_lossy(), access: true,
              devices: ["d2"] },
            { "id": "b-bad", "name": "Bad", "folder": folder.to_string_lossy(), access: true,
              devices: [1] },
        ]))
        .expect("boxes"),
    )
    .expect("write boxes");

    let catalog = Catalog::load(state, &[7; 32]).expect("a malformed list must not fail the load");
    let ids = |catalog: &Catalog| {
        let mut ids: Vec<String> = catalog.projects.iter().map(|p| p.raw_id.clone()).collect();
        ids.sort();
        ids
    };
    assert_eq!(
        ids(&catalog),
        ["box:b-all", "box:b-bad", "box:b-two", "p-all", "p-bad", "p-empty", "p-one"],
        "the unfiltered snapshot lists every opted-in scope"
    );
    assert_eq!(ids(&catalog.clone().for_device("d1", true)), ["box:b-all", "p-all", "p-one"]);
    assert_eq!(ids(&catalog.clone().for_device("d2", true)), ["box:b-all", "box:b-two", "p-all"]);
    assert_eq!(ids(&catalog.clone().for_device("d3", true)), ["box:b-all", "p-all"]);
    // A filtered-out scope answers like an unknown one.
    let one = catalog.projects.iter().find(|p| p.raw_id == "p-one").expect("p-one").public.id.clone();
    assert!(catalog.clone().for_device("d1", true).project(&one).is_some());
    assert!(catalog.for_device("d2", true).project(&one).is_none());
}

#[test]
fn no_tmux_server_is_an_answer_and_any_other_failure_is_not() {
    let live_from_ls = |success: bool, stdout: &[u8], stderr: &[u8]| {
        crate::services::session_mux::tmux::list_answer(success, stdout, stderr).map(live_of)
    };
    // tmux's ways of saying "no server", i.e. zero sessions.
    for stderr in [
        "no server running on /tmp/tmux-1000/default",
        "error connecting to /tmp/tmux-1000/default (No such file or directory)",
        "error connecting to /tmp/tmux-1000/default (Connection refused)",
        "failed to connect to server: Connection refused",
    ] {
        let live = live_from_ls(false, b"", stderr.as_bytes());
        assert!(live.is_ok_and(|live| live.is_empty()), "{stderr}");
    }
    // tmux not answering: never "zero sessions".
    for stderr in [
        "error connecting to /tmp/tmux-1000/default (Permission denied)",
        "error connecting to /tmp/tmux-1000/default (Resource temporarily unavailable)",
        "server exited unexpectedly",
        "lost server",
        "",
    ] {
        assert!(live_from_ls(false, b"", stderr.as_bytes()).is_err(), "{stderr:?}");
    }
    // An answer: its rows, and a malformed one costs only itself.
    let live = live_from_ls(
        true,
        concat!(crate::app_slug!(), "-p--shell-1	1	1600000000	0	1700000000	bash	/home/u/p
broken row
work	1	5	1	5	vim	/tmp
").as_bytes(),
        b"",
    )
    .expect("listing");
    assert_eq!(live.len(), 2);
    assert_eq!(live[concat!(crate::app_slug!(), "-p--shell-1")].activity, 1_700_000_000);
    assert_eq!(live["work"].cwd, PathBuf::from("/tmp"));
    assert!(live_from_ls(true, b"", b"").expect("empty listing").is_empty());
    // Decided, not an accident: the listing goes through `ssh_exec::parse_tmux_ls`
    // (the remote path's parser), which trims the cwd — a folder whose name ends
    // in a space reads without it, and so matches no tab's folder.
    let live = live_from_ls(true, "spaced\t1\t5\t0\t5\tbash\t/home/u/p \n".as_bytes(), b"").expect("listing");
    assert_eq!(live["spaced"].cwd, PathBuf::from("/home/u/p"));
}

#[cfg(unix)]
#[test]
fn a_command_that_hangs_is_killed_at_its_deadline() {
    use crate::paths::output_within;
    use std::process::Command;
    let mut hung = Command::new("sleep");
    hung.arg("30");
    let started = Instant::now();
    let error = output_within(hung, Duration::from_millis(150)).expect_err("deadline");
    assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
    assert!(started.elapsed() < Duration::from_secs(10), "returned at the deadline, not the child's exit");

    // One that answers in time is read whole, both pipes and its status.
    let mut quick = Command::new("sh");
    quick.args(["-c", "printf out; printf err >&2; exit 3"]);
    let out = output_within(quick, Duration::from_secs(10)).expect("output");
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(out.stdout, b"out");
    assert_eq!(out.stderr, b"err");

    let missing = Command::new("no-such-binary-for-this-test");
    let error = output_within(missing, Duration::from_secs(1)).expect_err("spawn");
    assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
}

#[test]
fn shell_tabs_are_off_the_phone_unless_switched_on() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let (live, _) = live_tab_fixture(state);
    let kinds = |state: &Path| {
        Catalog::load_with(state, &[7; 32], &RootEnv { dir: state.join("root"), fenced: || true }, &live, &HostLive::default(), true)
            .expect("catalog")
            .projects
            .iter()
            .flat_map(|p| p.tabs.iter().map(|t| t.public.kind.clone()))
            .collect::<Vec<_>>()
    };
    assert_eq!(kinds(state), vec!["shell"]);
    for settings in [
        serde_json::json!({ crate::brand::MOBILE_HOST_KEY: { "enabled": true } }),
        serde_json::json!({ crate::brand::MOBILE_HOST_KEY: { "enabled": true, "shell_tabs": false } }),
    ] {
        fs::write(state.join("settings.json"), settings.to_string()).expect("settings");
        assert!(kinds(state).is_empty(), "{settings}");
    }
    fs::write(state.join("settings.json"), b"{").expect("corrupt settings");
    assert!(kinds(state).is_empty(), "unreadable settings refuse");
    fs::remove_file(state.join("settings.json")).expect("remove");
    assert!(kinds(state).is_empty(), "no settings is the default");
}

/// Shell tabs are off the phone by default; the fixtures that list them
/// switch them on.
fn allow_shells(state: &Path) {
    fs::write(
        state.join("settings.json"),
        // The assistant is on by default and would add its own scope; these
        // fixtures are about project tabs.
        serde_json::json!({ "assistant": false, crate::brand::MOBILE_HOST_KEY: { "enabled": true, "shell_tabs": true } }).to_string(),
    )
    .expect("settings");
}

/// One project with one shell tab, and the tmux row that makes it live.
fn live_tab_fixture(state: &Path) -> (HashMap<String, LiveTmux>, impl Fn(bool) + '_) {
    const TMUX: &str = concat!(crate::app_slug!(), "-p-1--shell-123456789");
    allow_shells(state);
    let root = state.join("p");
    fs::create_dir_all(&root).expect("root dir");
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    fs::write(
        sessions.join("terminals.json"),
        serde_json::to_vec(&serde_json::json!({ "tabLayout": [{
            "label": "Shell",
            "cmd": "bash",
            "cwd": root.to_string_lossy(),
            "kind": "shell",
            "tmuxSession": TMUX,
        }] }))
        .expect("session"),
    )
    .expect("write session");
    let live = HashMap::from([(TMUX.to_string(), LiveTmux { activity: 7, cwd: root.clone() })]);
    let write_project = move |access: bool| {
        fs::write(
            state.join("projects.json"),
            serde_json::to_vec(&serde_json::json!([{
                "id": "p-1",
                "name": "P",
                "status": "active",
                "directory": root.to_string_lossy(),
                crate::brand::MOBILE_ACCESS_KEY: access,
            }]))
            .expect("projects"),
        )
        .expect("write projects");
    };
    write_project(true);
    (live, write_project)
}

#[test]
fn a_tmux_that_cannot_be_asked_changes_no_tabs_availability() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let (live, write_project) = live_tab_fixture(state);
    const TMUX: &str = concat!(crate::app_slug!(), "-p-1--shell-123456789");
    let key = [7u8; 32];
    let mut cache = CatalogCache::default();
    let available = |catalog: &Catalog| catalog.projects[0].tabs[0].public.available;

    let first = cache
        .load_fresh_with(state, &key, || Ok(live.clone()))
        .expect("tmux answered");
    assert!(available(&first));
    let tab_id = first.projects[0].tabs[0].public.id.clone();
    assert!(first.grants(&tab_id, TMUX));
    assert!(!first.grants(&tab_id, concat!(crate::app_slug!(), "-p-1--shell-other6789")), "another session");
    assert!(!first.grants("no-such-tab", TMUX));

    // The fork failed, or the server hung: the tab is still what tmux last
    // said it was — and an open terminal on it is still granted.
    let next = cache
        .load_fresh_with(state, &key, || Err("tmux ls: timed out".into()))
        .expect("carried forward");
    assert!(available(&next));
    assert!(next.grants(&tab_id, TMUX));

    // Inside the retry window tmux is not asked again at all…
    let again = cache
        .load_fresh_with(state, &key, || panic!("asked a tmux that just failed"))
        .expect("carried forward");
    assert!(available(&again));
    // …but the files are still read: switching phone access off revokes
    // on time, wedged tmux or not.
    write_project(false);
    let revoked = cache
        .load_fresh_with(state, &key, || panic!("asked a tmux that just failed"))
        .expect("load");
    assert!(revoked.projects.is_empty());
    assert!(!revoked.grants(&tab_id, TMUX));
    write_project(true);

    // Once it may be asked again, its answer stands — including "no
    // sessions", which is an answer.
    cache.tmux_failed_at = None;
    let gone = cache
        .load_fresh_with(state, &key, || Ok(HashMap::new()))
        .expect("tmux answered");
    assert!(!available(&gone));
    assert!(!gone.grants(&tab_id, TMUX));
}

#[test]
fn with_no_tmux_answer_yet_the_load_fails_rather_than_listing_every_session_as_gone() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let (live, _write_project) = live_tab_fixture(state);
    let mut cache = CatalogCache::default();
    assert!(cache
        .load_fresh_with(state, &[7; 32], || Err("tmux ls: timed out".into()))
        .is_err());
    // The failure is not pinned past the retry window.
    cache.tmux_failed_at = None;
    let catalog = cache
        .load_fresh_with(state, &[7; 32], || Ok(live))
        .expect("tmux answered");
    assert!(catalog.projects[0].tabs[0].public.available);
}

#[test]
fn cache_retains_last_valid_snapshot_during_partial_write() {
    let dir = tempfile::tempdir().expect("state dir");
    fs::write(dir.path().join("projects.json"), b"[]").expect("projects");
    let mut cache = CatalogCache::default();
    assert!(cache.load(dir.path(), &[7; 32]).is_ok());
    fs::write(dir.path().join("projects.json"), b"[").expect("partial projects");
    assert!(cache.load(dir.path(), &[7; 32]).is_ok());
    assert!(cache.load_fresh(dir.path(), &[7; 32]).is_ok());
    assert!(cache.load_reach(dir.path(), &[7; 32]).is_ok());
    cache.age(CATALOG_TTL);
    assert!(cache.load(dir.path(), &[7; 32]).is_err(), "no longer than the TTL");
}

#[test]
fn repeat_loads_inside_the_ttl_do_not_build_anew() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    open_scopes_fixture(state);
    let mut cache = CatalogCache::default();
    let built = cache.load(state, &[7; 32]).expect("first load").projects.len();
    // Neither the tab that is new since nor the registry that is gone since is
    // looked for: a build would list the one and fail on the other.
    label_shell_tab(state, "Renamed");
    let label = |catalog: &Catalog| catalog.projects.iter().find(|p| p.raw_id == "p-1").expect("p-1").tabs[0].public.label.clone();
    assert_eq!(label(&cache.load(state, &[7; 32]).expect("unchanged")), "Shell");
    fs::remove_file(state.join("projects.json")).expect("remove");
    let kept = cache.load(state, &[7; 32]).expect("the TTL absorbs it");
    assert_eq!((label(&kept).as_str(), kept.projects.len()), ("Shell", built));
}

/// Every way an access file cannot be read, by file.
fn unreadable() -> [(&'static str, Option<&'static str>); 6] {
    [("projects.json", None), ("projects.json", Some("[")), ("projects.json", Some("")), ("projects.json", Some("{}")), ("boxes.json", Some("[")), ("settings.json", Some("{"))]
}

fn spoil(state: &Path, file: &str, with: Option<&str>) {
    match with {
        Some(text) => fs::write(state.join(file), text).expect("tear"),
        None => fs::remove_file(state.join(file)).expect("remove"),
    }
}

/// The three ways a phone's request or terminal asks the cache.
type Ask = fn(&mut CatalogCache, &Path) -> Result<Catalog, String>;
const ASKS: [(&str, Ask); 3] = [
    ("load", |cache, state| cache.load(state, &[7; 32])),
    ("fresh", |cache, state| cache.load_fresh(state, &[7; 32])),
    ("reach", |cache, state| cache.load_reach(state, &[7; 32])),
];

/// The snapshot from before it stands in until it is `CATALOG_TTL` old, counted
/// from its build: asking meanwhile, or a phone's own change (`invalidate`),
/// does not make it last longer. A file that reads again counts at once.
#[test]
fn a_registry_that_cannot_be_read_is_an_error_once_the_snapshot_before_it_is_old() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    let ids = |catalog: Catalog| catalog.projects.into_iter().map(|project| project.raw_id).collect::<Vec<_>>();
    for (file, with) in unreadable() {
        open_scopes_fixture(state);
        let mut cache = CatalogCache::default();
        let before = ids(cache.load(state, &[7; 32]).expect("built"));
        assert_eq!(before.len(), 4);
        let good = fs::read_to_string(state.join(file)).expect("read");
        spoil(state, file, with);
        for step in 0..2 {
            for (how, ask) in ASKS {
                assert_eq!(ask(&mut cache, state).map(ids), Ok(before.clone()), "{file} {with:?}, {how}: young ({step})");
            }
            cache.invalidate();
            cache.age(CATALOG_TTL / 3);
        }
        cache.age(CATALOG_TTL / 3);
        for _ in 0..2 {
            for (how, ask) in ASKS {
                assert!(ask(&mut cache, state).is_err(), "{file} {with:?}, {how}: old");
            }
        }
        let closed = good.replace("\"d1\"", "\"d2\"");
        fs::write(state.join(file), closed).expect("whole again");
        let left = ids(cache.load(state, &[7; 32]).expect("readable again").for_device("d1", true));
        assert!(left.len() < before.len(), "{file}: what it says now, {left:?}");
    }
}

/// A file that does read, and says something else, is known to have changed:
/// the snapshot does not stand in for the one that cannot be read then.
#[test]
fn a_change_that_can_be_read_is_not_hidden_by_a_file_that_cannot() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    open_scopes_fixture(state);
    let mut cache = CatalogCache::default();
    assert!(cache.load(state, &[7; 32]).is_ok());
    let registry = state.join("projects.json");
    let text = fs::read_to_string(&registry).expect("read").replace("\"d1\"", "\"d2\"");
    fs::write(&registry, text).expect("off the list");
    spoil(state, "settings.json", Some("{"));
    for (how, ask) in ASKS {
        assert!(ask(&mut cache, state).is_err(), "{how}");
    }
}

/// With nothing good before it, a registry that cannot be read is an error at
/// once, and what failed is not kept: it is an error again, and the build after
/// it is the first snapshot.
#[test]
fn a_first_load_that_cannot_read_the_registry_is_an_error_and_is_not_kept() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    for (file, with) in unreadable() {
        open_scopes_fixture(state);
        let good = fs::read_to_string(state.join(file)).expect("read");
        spoil(state, file, with);
        let mut cache = CatalogCache::default();
        for (how, ask) in ASKS.into_iter().chain(ASKS) {
            assert!(ask(&mut cache, state).is_err(), "{file} {with:?}, {how}");
        }
        assert!(cache.last_valid.is_none() && cache.stamp.is_none(), "{file} {with:?}: nothing kept");
        fs::write(state.join(file), good).expect("whole again");
        assert_eq!(reached_by_d1(&mut cache, state).len(), 4, "{file}: first build");
    }
}

/// A state dir with one open project, one open box, root and the assistant,
/// each open to the phone `d1`, and a shell tab in the project.
fn open_scopes_fixture(state: &Path) {
    let folder = |name: &str| {
        let folder = state.join(name);
        fs::create_dir_all(&folder).expect("folder");
        folder.to_string_lossy().into_owned()
    };
    let access = crate::brand::MOBILE_ACCESS_KEY;
    let devices = crate::brand::MOBILE_DEVICES_KEY;
    let write = |name: &str, value: serde_json::Value| fs::write(state.join(name), value.to_string()).expect(name);
    write("projects.json", serde_json::json!([{ "id": "p-1", "name": "P", "status": "active", "directory": folder("p"), access: true, devices: ["d1"] }]));
    write("boxes.json", serde_json::json!([{ "id": "b-1", "name": "B", "folder": folder("b"), access: true, devices: ["d1"] }]));
    write("settings.json", serde_json::json!({
        "root_mcp": false,
        crate::brand::MOBILE_HOST_KEY: { "root_access": true, "root_devices": ["d1"], "assistant_devices": ["d1"], "shell_tabs": true },
    }));
    label_shell_tab(state, "Shell");
}

/// Rewrite `p-1`'s session file: one shell tab, called `label`.
fn label_shell_tab(state: &Path, label: &str) {
    let sessions = state.join("sessions").join("p-1");
    fs::create_dir_all(&sessions).expect("session dir");
    let tab = serde_json::json!({
        "label": label, "cmd": "bash", "cwd": state.join("p").to_string_lossy(), "kind": "shell",
        "tmuxSession": concat!(crate::app_slug!(), "-p-1--shell-123456789"),
    });
    fs::write(sessions.join("terminals.json"), serde_json::json!({ "tabLayout": [tab] }).to_string()).expect("write session");
}

/// The raw scope ids `d1` reaches in what the cache answers now.
fn reached_by_d1(cache: &mut CatalogCache, state: &Path) -> Vec<String> {
    let catalog = cache.load(state, &[7; 32]).expect("load").for_device("d1", true);
    catalog.projects.into_iter().map(|project| project.raw_id).collect()
}

/// Every file that decides what a phone reaches is looked at on each read of
/// the cache: a scope closed, a phone taken off a list, in any of them, counts
/// at once, and so does putting it back.
#[test]
fn a_change_in_any_access_file_is_seen_inside_the_ttl() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    open_scopes_fixture(state);
    let mut cache = CatalogCache::default();
    let all = ["root", "assistant", "p-1", "box:b-1"];
    assert_eq!(reached_by_d1(&mut cache, state), all);

    let access = format!("\"{}\":true", crate::brand::MOBILE_ACCESS_KEY);
    let off = access.replace("true", "false");
    for (file, from, to, lost) in [
        ("projects.json", access.as_str(), off.as_str(), "p-1"),
        ("projects.json", "\"d1\"", "\"d2\"", "p-1"),
        ("boxes.json", access.as_str(), off.as_str(), "box:b-1"),
        ("boxes.json", "\"d1\"", "\"d2\"", "box:b-1"),
        ("settings.json", "\"root_access\":true", "\"root_access\":false", "root"),
        ("settings.json", "\"root_devices\":[\"d1\"]", "\"root_devices\":[]", "root"),
        ("settings.json", "\"assistant_devices\":[\"d1\"]", "\"assistant_devices\":[]", "assistant"),
    ] {
        let path = state.join(file);
        let before = fs::read_to_string(&path).expect("read");
        assert_eq!(before.matches(from).count(), 1, "{file}: {from}");
        fs::write(&path, before.replace(from, to)).expect("write");
        let left: Vec<&str> = all.into_iter().filter(|id| *id != lost).collect();
        assert_eq!(reached_by_d1(&mut cache, state), left, "{file}: {to}");
        fs::write(&path, before).expect("restore");
        assert_eq!(reached_by_d1(&mut cache, state), all, "{file}: back");
    }

    // The host-wide shell switch too.
    let shells = |cache: &mut CatalogCache| cache.load(state, &[7; 32]).expect("load").projects.iter().map(|p| p.tabs.len()).sum::<usize>();
    assert_eq!(shells(&mut cache), 1);
    let settings = fs::read_to_string(state.join("settings.json")).expect("read");
    fs::write(state.join("settings.json"), settings.replace("\"shell_tabs\":true", "\"shell_tabs\":false")).expect("write");
    assert_eq!(shells(&mut cache), 0);

    // A file that is gone closes what it opened (both are optional).
    fs::remove_file(state.join("boxes.json")).expect("remove");
    fs::remove_file(state.join("settings.json")).expect("remove");
    assert_eq!(reached_by_d1(&mut cache, state), ["p-1"]);
}

/// A write a file's length and time do not show is seen all the same: the list
/// is changed in place, to another phone's id of the same length, and the file
/// is given back the time it had, as two writes in one tick of a coarse clock
/// leave it.
#[test]
fn a_change_within_one_tick_of_the_files_clock_is_seen() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    open_scopes_fixture(state);
    let mut cache = CatalogCache::default();
    assert!(reached_by_d1(&mut cache, state).contains(&"p-1".to_string()));

    let path = state.join("projects.json");
    let facts = || fs::metadata(&path).map(|meta| (meta.len(), meta.modified().expect("mtime"))).expect("metadata");
    let before = facts();
    let text = fs::read_to_string(&path).expect("read").replace("\"d1\"", "\"d2\"");
    fs::write(&path, text).expect("write");
    fs::OpenOptions::new().write(true).open(&path).and_then(|file| file.set_modified(before.1)).expect("set the time back");
    assert_eq!(facts(), before, "length and time say nothing changed");
    assert!(!reached_by_d1(&mut cache, state).contains(&"p-1".to_string()));
}

/// A poll does not rebuild: while the access files read the same (a rewrite
/// with the same words included), the snapshot is the one built before, which
/// the session file's new label is not in yet.
#[test]
fn the_snapshot_is_reused_while_the_access_files_read_the_same() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    open_scopes_fixture(state);
    let mut cache = CatalogCache::default();
    let label = |cache: &mut CatalogCache| {
        let catalog = cache.load(state, &[7; 32]).expect("load");
        catalog.projects.iter().find(|p| p.raw_id == "p-1").expect("p-1").tabs[0].public.label.clone()
    };
    assert_eq!(label(&mut cache), "Shell");
    label_shell_tab(state, "Renamed");
    for _ in 0..3 {
        assert_eq!(label(&mut cache), "Shell", "reused");
    }
    let registry = state.join("projects.json");
    let same = fs::read(&registry).expect("read");
    fs::write(&registry, &same).expect("same words");
    assert_eq!(label(&mut cache), "Shell", "a rewrite that changes nothing");
    fs::write(&registry, [same.as_slice(), b"\n"].concat()).expect("other bytes");
    assert_eq!(label(&mut cache), "Renamed", "built anew");
}

/// What an open terminal asks every second is about reach alone: past the TTL
/// it is answered off the snapshot there is, without a build, and still sees
/// any access file change.
#[test]
fn a_reach_look_builds_only_when_an_access_file_changed() {
    let dir = tempfile::tempdir().expect("state dir");
    let state = dir.path();
    open_scopes_fixture(state);
    let mut cache = CatalogCache::default();
    let label = |catalog: Catalog| catalog.projects.iter().find(|p| p.raw_id == "p-1").map(|p| p.tabs[0].public.label.clone());
    assert_eq!(label(cache.load_reach(state, &[7; 32]).expect("the first builds")).as_deref(), Some("Shell"));
    label_shell_tab(state, "Renamed");
    cache.invalidate();
    assert_eq!(label(cache.load_reach(state, &[7; 32]).expect("look")).as_deref(), Some("Shell"), "no build");

    let registry = fs::read_to_string(state.join("projects.json")).expect("read");
    let off = registry.replace(&format!("\"{}\":true", crate::brand::MOBILE_ACCESS_KEY), &format!("\"{}\":false", crate::brand::MOBILE_ACCESS_KEY));
    fs::write(state.join("projects.json"), off).expect("off");
    assert_eq!(label(cache.load_reach(state, &[7; 32]).expect("look")), None);
    fs::write(state.join("projects.json"), registry).expect("on");
    assert_eq!(label(cache.load_reach(state, &[7; 32]).expect("look")).as_deref(), Some("Renamed"), "built anew");
}

/// The phone names an agent tab by its first prompt while the tab still holds
/// the label Tabtivity gave it; a tab the user renamed shows that name.
#[test]
fn public_label_is_the_task_name_until_renamed() {
    let tab = |value: serde_json::Value| -> SavedTab { serde_json::from_value(value).expect("saved tab") };
    let named = tab(serde_json::json!({
        "label": "Claude", "cmd": "claude", "cwd": "", "kind": "agent",
        "autoLabel": "Claude", "autoNamed": true, "taskName": "Fix the settings scrollbar",
    }));
    assert_eq!(public_label_of(&named), "Fix the settings scrollbar");
    let renamed = tab(serde_json::json!({
        "label": "Mine", "cmd": "claude", "cwd": "", "kind": "agent",
        "autoLabel": "Claude", "taskName": "Fix the settings scrollbar",
    }));
    assert_eq!(public_label_of(&renamed), "Mine");
    let unnamed = tab(serde_json::json!({ "label": "Claude", "cmd": "claude", "cwd": "", "kind": "agent", "autoLabel": "Claude" }));
    assert_eq!(public_label_of(&unnamed), "Claude");
    let odd = tab(serde_json::json!({ "label": "Claude", "cmd": "claude", "cwd": "", "kind": "agent", "autoLabel": "Claude", "taskName": 5 }));
    assert_eq!(public_label_of(&odd), "Claude");
}

/// The phone's age bar reads the saved last-use mark: a positive number of
/// ms, whole or not; any other shape is no mark (and never drops the file).
#[test]
fn saved_last_used_at_takes_only_a_positive_number() {
    let tab = |at: serde_json::Value| -> SavedTab {
        serde_json::from_value(serde_json::json!({
            "label": "Claude", "cmd": "claude", "cwd": "", "kind": "agent", "lastUsedAt": at,
        }))
        .expect("saved tab")
    };
    assert_eq!(saved_last_used_at(&tab(serde_json::json!(1_765_000_000_000_u64))), Some(1_765_000_000_000));
    assert_eq!(saved_last_used_at(&tab(serde_json::json!(1_765_000_000_000.5))), Some(1_765_000_000_000));
    assert_eq!(saved_last_used_at(&tab(serde_json::json!(0))), None);
    assert_eq!(saved_last_used_at(&tab(serde_json::json!(-5))), None);
    assert_eq!(saved_last_used_at(&tab(serde_json::json!("soon"))), None);
    assert_eq!(saved_last_used_at(&tab(serde_json::Value::Null)), None);
}

/// A catalog load asks tmux always, and the session host whenever it may
/// hold sessions — its setting off included, so a live session stays listed
/// (and an open terminal's re-check keeps it) until it ends.
#[test]
fn live_sessions_are_listed_whenever_the_backend_may_hold_them() {
    use crate::services::session_mux::MuxKind;
    assert!(super::lists_sessions_on(MuxKind::Tmux, || panic!("tmux is never probed")));
    assert!(super::lists_sessions_on(MuxKind::WinHost, || true));
    assert!(!super::lists_sessions_on(MuxKind::WinHost, || false));
}

/// Dissolving a box ends the sessions its saved tabs minted: each tab's own,
/// never one it only attached to, never a name the app would not have given a
/// tab of that scope and kind, and none at all for a scope with no saved tabs.
#[test]
fn a_scopes_saved_tabs_name_the_sessions_to_end_with_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    let state = dir.path();
    let sessions = state.join("sessions").join("box_b1");
    fs::create_dir_all(&sessions).expect("sessions");
    let own = format!("{}box_b1--agent-123456789", crate::brand::TMUX_PREFIX);
    let shell = format!("{}box_b1--shell-123456789", crate::brand::TMUX_PREFIX);
    let tab = |kind: &str, session: &str, attach: Option<&str>| {
        serde_json::json!({
            "label": kind, "cmd": "", "cwd": "/b", "kind": kind,
            "tmuxSession": session, "tmuxAttach": attach,
        })
    };
    let tabs = serde_json::json!([
        tab("agent", &own, None),
        tab("shell", &shell, Some("someone-elses")),
        tab("shell", "not-ours--shell-123456789", None),
        tab("agent", &format!("{}box_b2--agent-123456789", crate::brand::TMUX_PREFIX), None),
        { "label": "files", "cmd": "", "cwd": "/b", "kind": "files" },
    ]);
    fs::write(sessions.join("terminals.json"), serde_json::json!({ "tabLayout": tabs }).to_string()).expect("session");
    assert_eq!(saved_scope_sessions(state, "box:b1"), vec![own]);
    assert!(saved_scope_sessions(state, "box:none").is_empty());
}

/// A phone without shells of its own gets the snapshot without its shell
/// tabs, and the row's counts without them too; with shells it keeps them.
#[test]
fn for_device_without_shells_drops_the_shell_tabs_and_their_counts() {
    let mut scope = super::fixture_scope("agent-tab", "tmux-agent", None);
    let mut shell = scope.tabs[0].clone();
    shell.public.id = "shell-tab".into();
    shell.public.kind = "shell".into();
    shell.public.last_activity = Some(99);
    shell.tmux_name = "tmux-shell".into();
    scope.tabs[0].public.last_activity = Some(5);
    scope.tabs.push(shell);
    scope.public.live_sessions = 2;
    scope.public.last_activity = Some(99);
    let catalog = Catalog { projects: vec![scope] };

    let with = catalog.clone().for_device("d1", true);
    assert!(with.grants("shell-tab", "tmux-shell"));
    assert_eq!((with.projects[0].public.live_sessions, with.projects[0].public.last_activity), (2, Some(99)));

    let without = catalog.for_device("d1", false);
    assert!(!without.grants("shell-tab", "tmux-shell") && without.tab("shell-tab").is_none());
    assert!(without.grants("agent-tab", "tmux-agent"));
    assert_eq!((without.projects[0].public.live_sessions, without.projects[0].public.last_activity), (1, Some(5)));
    assert_eq!(without.projects[0].public.inactive_sessions, 0);
}
