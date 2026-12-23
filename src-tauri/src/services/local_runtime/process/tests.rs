use super::*;
use crate::schema::settings::LocalRuntimeSetting;

fn record_of(id: &str, kind: &str, url: &str) -> RuntimeRecord {
    let setting = LocalRuntimeSetting { id: id.into(), kind: kind.into(), base_url: url.into(), listener_uid: None, label: None, parallel: None, extra: Default::default() };
    super::super::validate_record(&setting, false).unwrap_or_else(|e| panic!("{e:?}"))
}

fn state() -> PathBuf {
    PathBuf::from("state").join("dir")
}

fn launch_of(plan: Plan) -> Launch {
    match plan {
        Plan::Process(l) => l,
        other => panic!("not a process: {other:?}"),
    }
}

fn keys() -> StartKeys {
    StartKeys { api: RuntimeKey::of("api0123456789abcdef"), admin: RuntimeKey::of("admin0123456789abcdef") }
}

/// `plan` with the fixed test [`keys`].
fn plan_of(rec: &RuntimeRecord, bin: &Path, state_dir: &Path) -> Result<Plan, &'static str> {
    plan(rec, bin, state_dir, &keys())
}

fn env_of(launch: &Launch, name: &str) -> Option<String> {
    launch.env.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone())
}

fn path_text(p: PathBuf) -> String {
    p.to_string_lossy().into_owned()
}

// ── The start argv of each kind ─────────────────────────────────────────────

#[test]
fn llama_server_starts_as_a_loopback_router_with_a_window_and_one_slot() {
    let rec = record_of("rt-abcd1", "llama_server", "http://127.0.0.1:18080");
    let bin = PathBuf::from("bin").join("llama-server");
    let launch = launch_of(plan_of(&rec, &bin, &state()).unwrap());
    let own = state().join("local-runtimes").join("rt-abcd1");
    let models = path_text(own.join("models"));
    assert_eq!(launch.program, bin);
    assert_eq!(
        launch.args,
        ["--models-dir", models.as_str(), "--host", "127.0.0.1", "--port", "18080", "-c", "32768", "-np", "1"],
        "router mode (no -m), the record's port, loopback bind, an explicit window and one slot"
    );
    assert_eq!(launch.dir, own);
    assert_eq!(env_of(&launch, "LD_LIBRARY_PATH"), None, "a binary outside the install root needs no library path");
    assert_eq!(launch.folders, [own.join("models"), own.join("cache")]);
}

/// `-c` is the context of all slots together, so it grows with them: each
/// request keeps the window a single one gets.
#[test]
fn llama_server_with_parallel_requests_gets_a_window_for_each() {
    let mut rec = record_of("rt-abcd1", "llama_server", "http://127.0.0.1:18080");
    rec.parallel = 4;
    let launch = launch_of(plan_of(&rec, &PathBuf::from("llama-server"), &state()).unwrap());
    let at = launch.args.iter().position(|a| a == "-c").unwrap();
    assert_eq!(launch.args[at..], ["-c", "131072", "-np", "4"]);
}

/// Gap 163: the router demands the start's key (from its environment, which
/// the children it starts per model inherit), answers its own origin only, and
/// downloads into the runtime's folder, never `~/.cache`.
#[test]
fn llama_server_demands_the_starts_key_from_its_environment_same_origin_only() {
    let rec = record_of("rt-abcd1", "llama_server", "http://127.0.0.1:18080");
    let launch = launch_of(plan_of(&rec, &PathBuf::from("llama-server"), &state()).unwrap());
    let cache = path_text(state().join("local-runtimes").join("rt-abcd1").join("cache"));
    assert_eq!(env_of(&launch, "LLAMA_API_KEY").as_deref(), Some("api0123456789abcdef"));
    assert_eq!(env_of(&launch, "LLAMA_ARG_CORS_ORIGINS").as_deref(), Some("localhost"), "same-origin only");
    assert_eq!(env_of(&launch, "LLAMA_CACHE"), Some(cache.clone()));
    assert_eq!(env_of(&launch, "HF_HUB_CACHE"), Some(cache));
    assert!(launch.args.iter().all(|a| !a.contains("api0123") && a != "--api-key"), "never on the argv `ps` shows: {:?}", launch.args);
    assert!(launch.env.iter().all(|(_, v)| !v.contains("admin0123")), "llama-server has no admin key");
}

#[test]
fn an_archive_installed_by_the_app_finds_its_libraries_beside_itself() {
    let rec = record_of("rt-abcd1", "llama_server", "http://127.0.0.1:18080");
    let folder = install_dir(RuntimeKind::LlamaServer, &install_root_of(&state())).unwrap();
    let bin = folder.join("llama-server");
    let launch = launch_of(plan_of(&rec, &bin, &state()).unwrap());
    if cfg!(target_os = "linux") {
        assert_eq!(env_of(&launch, "LD_LIBRARY_PATH"), Some(path_text(folder)));
    } else {
        assert_eq!(env_of(&launch, "LD_LIBRARY_PATH"), None);
    }
}

#[test]
fn lemonade_starts_loopback_with_discovery_off_and_its_own_folders() {
    let rec = record_of("rt-abcd2", "lemonade", "http://localhost:13305");
    let launch = launch_of(plan_of(&rec, &PathBuf::from("lemond"), &state()).unwrap());
    let own = state().join("local-runtimes").join("rt-abcd2");
    let (cache, config) = (path_text(own.join("cache")), path_text(own.join("config")));
    assert_eq!(
        launch.args,
        ["--port", "13305", "--host", "127.0.0.1", "--no-broadcast", cache.as_str(), config.as_str()],
        "its cache and config folders are the runtime's own, not the user's Lemonade's"
    );
    assert_eq!(env_of(&launch, "HF_HUB_CACHE"), Some(path_text(own.join("huggingface"))));
    assert_eq!(launch.folders, [own.join("cache"), own.join("config"), own.join("huggingface")]);
}

/// Gap 163: Lemonade demands the start's key, and its admin key is a second
/// one nobody is given (unset, it would be the API key itself, which a runtime
/// tab holds).
#[test]
fn lemonade_demands_the_starts_key_and_an_admin_key_nobody_holds() {
    let rec = record_of("rt-abcd2", "lemonade", "http://127.0.0.1:13305");
    let launch = launch_of(plan_of(&rec, &PathBuf::from("lemond"), &state()).unwrap());
    assert_eq!(env_of(&launch, "LEMONADE_API_KEY").as_deref(), Some("api0123456789abcdef"));
    assert_eq!(env_of(&launch, "LEMONADE_ADMIN_API_KEY").as_deref(), Some("admin0123456789abcdef"));
    assert!(launch.args.iter().all(|a| !a.contains("0123456789abcdef") && a != "--api-key"), "{:?}", launch.args);
}

#[test]
fn every_start_draws_a_new_unguessable_key() {
    let (a, b) = (StartKeys::fresh().unwrap(), StartKeys::fresh().unwrap());
    for key in [&a.api, &a.admin, &b.api] {
        assert_eq!(key.as_str().len(), 64);
        assert!(key.as_str().bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "fit for a header, a variable and TOML");
    }
    assert_ne!(a.api, b.api);
    assert_ne!(a.api, a.admin, "the admin key is not the API key");
    assert!(!format!("{a:?}").contains(a.api.as_str()), "Debug never shows a key");
}

/// The app's own requests to a runtime this run started carry its key; LM
/// Studio's and a runtime the user started carry none.
#[test]
fn the_apps_requests_carry_the_key_of_the_process_this_run_started() {
    let _guard = own_list_for_test();
    let rec = record_of("rt-key01", "llama_server", "http://127.0.0.1:18091");
    assert_eq!(rec.target().runtime_key, None, "a runtime the user started: no key");
    remember("rt-key01", Owned::Process { pid: 4_242_425, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("feed01") });
    assert_eq!(rec.target().runtime_key, Some(RuntimeKey::of("feed01")));
    assert_eq!(runtime_key("rt-key02"), None);
    remember("rt-key01", Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: false });
    assert_eq!(rec.target().runtime_key, None, "LM Studio's server has no key");
    forget_for_test("rt-key01");
    assert_eq!(runtime_key("rt-key01"), None, "a stopped runtime's key is gone with it");
}

#[test]
fn a_process_start_probes_only_after_it_recorded_its_key() {
    let source = include_str!("../process.rs");
    let body = &source[source.find("fn start_process(").unwrap()..source.find("/// Record the process `pid` and the key").unwrap()];
    let recorded = body.find("record_unless_gone(").unwrap();
    let probed = body.find("wait_ready(record.runtime()").expect("the probe's runtime is built after the entry");
    assert!(recorded < probed);
    assert!(!body.contains("runtime: &dyn LocalRuntime"), "no runtime built before the key existed");
}

#[test]
fn lm_studio_starts_its_server_on_the_records_port_bound_to_loopback() {
    let rec = record_of("rt-abcd3", "lmstudio", "http://[::1]:1234");
    match plan_of(&rec, &PathBuf::from("lms"), &state()).unwrap() {
        Plan::LmStudio { lms, home, server_start } => {
            assert_eq!(lms, PathBuf::from("lms"));
            assert_eq!(home, install_root_of(&state()), "every lms run has the install root as HOME, never the user's");
            assert_eq!(server_start, ["server", "start", "--port", "1234", "--bind", "::1"]);
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn no_start_argument_carries_an_address_or_anything_the_renderer_sent() {
    for (kind, url) in [("llama_server", "http://127.0.0.1:9931"), ("lemonade", "http://127.0.0.1:13305"), ("lmstudio", "http://127.0.0.1:1234")] {
        let rec = record_of("rt-abcd4", kind, url);
        let args = match plan_of(&rec, &PathBuf::from("bin"), &state()).unwrap() {
            Plan::Process(l) => l.args,
            Plan::LmStudio { server_start, .. } => server_start,
        };
        assert!(args.iter().all(|a| !a.contains("://") && a != "0.0.0.0"), "{kind}: {args:?}");
    }
}

#[test]
fn only_a_loopback_address_without_a_path_is_started() {
    let why = |kind: &str, url: &str, allow_remote: bool| {
        let setting = LocalRuntimeSetting { id: "rt-abcd5".into(), kind: kind.into(), base_url: url.into(), listener_uid: None, label: None, parallel: None, extra: Default::default() };
        let rec = super::super::validate_record(&setting, allow_remote).unwrap();
        plan_of(&rec, &PathBuf::from("bin"), &state()).unwrap_err()
    };
    assert_eq!(why("openai_compat", "http://127.0.0.1:8080", false), WHY_NO_START);
    assert_eq!(why("llama_server", "http://gpu-box.example:8080", true), WHY_NOT_LOCAL_ADDRESS);
    assert_eq!(why("llama_server", "http://127.0.0.2:8080", false), WHY_NOT_LOCAL_ADDRESS, "a bind to 127.0.0.1 would not be where the record dials");
    assert_eq!(why("lemonade", "http://127.0.0.1:8080/engines", false), WHY_NOT_LOCAL_ADDRESS);
}

// ── Finding the binary ──────────────────────────────────────────────────────

#[test]
fn only_a_binary_the_app_installed_under_the_install_root_is_found() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let root = install_root_of(&state_dir);
    std::fs::create_dir_all(&root).unwrap();
    let touch = |p: PathBuf| {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, b"").unwrap();
        p
    };
    for kind in RuntimeKind::ALL {
        assert_eq!(find_binary_in(kind, &state_dir), None, "{kind:?}: nothing installed");
    }
    // What a user installed themselves, in the places the old lookup read: a binary on
    // the search path (a folder beside the state dir), their own `~/.lmstudio`
    // and `~/.cache/lm-studio`, and the old `<state>/runtimes/llama-server` tab target.
    let home = dir.path().join("home");
    touch(home.join(".lmstudio").join("bin").join(exe("lms")));
    touch(home.join(".cache").join("lm-studio").join("bin").join(exe("lms")));
    touch(dir.path().join("usr").join("bin").join(exe("llama-server")));
    touch(dir.path().join("usr").join("bin").join(exe("lemond")));
    touch(state_dir.join("runtimes").join("llama-server").join(exe("llama-server")));
    // And the agents' install root, where step D first put runtimes: every agent-CLI
    // install fence writes it, so nothing there is started (user, 2026-12-04).
    let agents = crate::services::agent_install::install_root_in(&state_dir);
    touch(agents.join("runtimes").join("llama.cpp").join(crate::services::local_runtime::install::LLAMA_TAG).join(exe("llama-server")));
    touch(agents.join("runtimes").join("lemonade").join(crate::services::local_runtime::install::LEMONADE_VERSION).join(exe("lemond")));
    touch(agents.join(".lmstudio").join("bin").join(exe("lms")));
    touch(agents.join(".cache").join("lm-studio").join("bin").join(exe("lms")));
    assert!(!root.starts_with(&agents) && !agents.starts_with(&root), "two roots apart");
    for kind in RuntimeKind::ALL {
        assert_eq!(find_binary_in(kind, &state_dir), None, "{kind:?}: a copy the user has is connect-only, never started");
    }
    // The app's own install: the pinned folder, by absolute path under the root.
    let llama = touch(install_dir(RuntimeKind::LlamaServer, &root).unwrap().join(exe("llama-server")));
    assert_eq!(find_binary_in(RuntimeKind::LlamaServer, &state_dir), Some(llama.clone()));
    assert!(llama.starts_with(&root) && llama.is_absolute() == root.is_absolute());
    let lemond = touch(install_dir(RuntimeKind::Lemonade, &root).unwrap().join(exe("lemond")));
    assert_eq!(find_binary_in(RuntimeKind::Lemonade, &state_dir), Some(lemond));
    let lms = touch(root.join(".lmstudio").join("bin").join(exe("lms")));
    assert_eq!(find_binary_in(RuntimeKind::LmStudio, &state_dir), Some(lms));
    assert_eq!(find_binary_in(RuntimeKind::OpenAiCompat, &state_dir), None);
    // An older pin's folder still counts once the pinned one is gone (the newest of them).
    std::fs::remove_dir_all(install_dir(RuntimeKind::LlamaServer, &root).unwrap()).unwrap();
    let older = touch(runtimes_dir(RuntimeKind::LlamaServer, &root).unwrap().join("b1000").join(exe("llama-server")));
    let newer = touch(runtimes_dir(RuntimeKind::LlamaServer, &root).unwrap().join("b2000").join(exe("llama-server")));
    assert_eq!(find_binary_in(RuntimeKind::LlamaServer, &state_dir), Some(newer.clone()));
    let _ = older;
    // A half-unpacked run (`<dir>.partial`, left by an install that failed after `tar`
    // wrote the program) is never started, though it sorts after the whole folder.
    touch(runtimes_dir(RuntimeKind::LlamaServer, &root).unwrap().join("b2000.partial").join(exe("llama-server")));
    touch(runtimes_dir(RuntimeKind::Lemonade, &root).unwrap().join(format!("{}.partial", crate::services::local_runtime::install::LEMONADE_VERSION)).join(exe("lemond")));
    assert_eq!(find_binary_in(RuntimeKind::LlamaServer, &state_dir), Some(newer));
    std::fs::remove_dir_all(install_dir(RuntimeKind::Lemonade, &root).unwrap()).unwrap();
    assert_eq!(find_binary_in(RuntimeKind::Lemonade, &state_dir), None, "only a partial copy is left");
}

#[cfg(unix)]
#[test]
fn a_link_in_the_install_root_toward_the_users_own_copy_is_not_ours() {
    let dir = tempfile::tempdir().unwrap();
    let state_dir = dir.path().join("state");
    let root = install_root_of(&state_dir);
    let theirs = dir.path().join("theirs").join("lms");
    std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
    std::fs::write(&theirs, b"").unwrap();
    let bin = root.join(".lmstudio").join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(&theirs, bin.join("lms")).unwrap();
    assert_eq!(find_binary_in(RuntimeKind::LmStudio, &state_dir), None);
}

#[test]
fn no_lookup_reads_a_search_path_or_the_users_home() {
    let source = include_str!("../process.rs");
    let body = &source[source.find("pub fn find_binary_in").unwrap()..source.find("// ── State ──").unwrap()];
    for needle in ["resolve_executable", "effective_path", "agent_launch_path", "home_dir", "which", "PATH"] {
        assert!(!body.contains(needle), "the binary is found under the install root only: {needle}");
    }
}

// ── What this run started ───────────────────────────────────────────────────

#[test]
fn only_a_runtime_this_run_started_is_stopped_and_it_is_never_a_user_started_one() {
    let _guard = own_list_for_test();
    assert_eq!(stop("rt-notmine").unwrap(), Answer::unsupported(WHY_NOT_STARTED_HERE), "nothing is killed for an id this run never started");
    assert!(!is_owned("rt-notmine"));
}

#[test]
fn the_pid_this_run_spawned_is_the_owner_gates_trusted_pid_for_that_runtime_only() {
    let _guard = own_list_for_test();
    let rec = record_of("rt-trust1", "llama_server", "http://127.0.0.1:18081");
    let other = record_of("rt-trust2", "llama_server", "http://127.0.0.1:18082");
    assert!(rec.target().trusted_pids.is_empty(), "a runtime the user started has none");
    remember("rt-trust1", Owned::Process { pid: 4_242_424, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") });
    assert_eq!(rec.target().trusted_pids, [4_242_424]);
    assert!(other.target().trusted_pids.is_empty());
    assert_eq!(rec.target().addr, "127.0.0.1:18081");
    remember("rt-trust1", Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: false });
    assert!(rec.target().trusted_pids.is_empty(), "LM Studio's daemonized server has no pid to trust");
    forget_process("rt-trust1", 4_242_424);
    assert!(is_owned("rt-trust1"), "a pid that does not match forgets nothing");
    lock(&OWNED).retain(|(i, _)| i != "rt-trust1");
}

#[test]
fn the_exit_teardown_reaches_every_started_runtime_once_and_empties_the_list() {
    let _guard = own_list_for_test();
    remember("rt-exit1", Owned::Process { pid: 11, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") });
    remember("rt-exit2", Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: true });
    remember("rt-exit1", Owned::Process { pid: 12, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") });
    let mut seen = Vec::new();
    shutdown_with(&mut |id, owned| seen.push((id, owned)));
    seen.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        seen,
        [
            ("rt-exit1".to_string(), Owned::Process { pid: 12, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") }),
            ("rt-exit2".to_string(), Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: true }),
        ],
        "a runtime started twice is recorded once, by its live process"
    );
    assert!(!is_owned("rt-exit1") && !is_owned("rt-exit2"));
    shutdown_with(&mut |id, _| panic!("{id} reached twice"));
}

#[test]
fn the_quit_arm_of_the_app_calls_the_runtime_teardown() {
    let events = include_str!("../../../desktop/run_events.rs");
    let exit = events.find("if let tauri::RunEvent::Exit = event").expect("the exit arm");
    let arm = &events[exit..];
    let ollama = arm.find("commands::ollama::shutdown_owned_server()").expect("ollama's teardown");
    let ours = arm.find("services::local_runtime::process::shutdown_all()").expect("the runtimes' teardown is in the exit arm");
    assert!(ours > ollama && ours - ollama < 1200, "beside Ollama's");
}

#[cfg(unix)]
#[test]
fn a_real_process_and_its_child_are_gone_after_the_teardown() {
    let _guard = own_list_for_test();
    let mut cmd = std::process::Command::new("sh");
    cmd.args(["-c", "sleep 60 & wait"]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    let pid = crate::paths::spawn_reaped(cmd).unwrap();
    remember("rt-real1", Owned::Process { pid, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") });
    let alive = |pid: u32| {
        // SAFETY: signal 0 only asks whether the pid exists.
        unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
    };
    assert!(alive(pid));
    shutdown_all();
    let deadline = Instant::now() + Duration::from_secs(5);
    while alive(pid) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(!alive(pid), "the process is gone");
    assert!(!is_owned("rt-real1"));
}

#[test]
fn a_second_start_stop_or_download_of_one_runtime_is_refused_while_one_runs() {
    let first = Busy::claim("rt-busy1").unwrap();
    assert!(Busy::claim("rt-busy1").unwrap_err().starts_with(BUSY));
    Busy::claim("rt-busy2").expect("another runtime is free");
    drop(first);
    Busy::claim("rt-busy1").expect("released on drop");
}

#[test]
fn the_state_says_what_the_panel_can_offer() {
    let _guard = own_list_for_test();
    let generic = record_of("rt-state1", "openai_compat", "http://127.0.0.1:8080");
    assert_eq!(state_of(&generic), ProcessState { start: Answer::unsupported(WHY_NO_START), owned: false });
    let far = record_of("rt-state2", "lmstudio", "http://127.0.0.1:1234/engines");
    assert_eq!(state_of(&far).start, Answer::unsupported(WHY_NOT_LOCAL_ADDRESS));
    remember("rt-state3", Owned::Process { pid: 5, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") });
    let ours = record_of("rt-state3", "llama_server", "http://127.0.0.1:9931");
    assert_eq!(state_of(&ours), ProcessState { start: Answer::Known(()), owned: true });
    lock(&OWNED).retain(|(i, _)| i != "rt-state3");
}

#[test]
fn the_daemon_is_taken_down_only_when_it_was_seen_down_first() {
    assert!(daemon_down("llmster is not running"));
    assert!(!daemon_down("llmster v0.1.2+1 is running"));
    assert!(!daemon_down("something nobody measured"), "unknown words count as up: never stopped");
}

#[test]
fn an_error_tail_is_one_short_clean_line() {
    let long = format!("line one\n\x1b[31m{}\nend", "x".repeat(600));
    let shown = tail(&long);
    assert!(shown.chars().count() <= 240 && !shown.contains('\n') && !shown.contains('\x1b'), "{shown:?}");
    assert!(shown.ends_with("end"));
}

#[test]
fn an_lm_studio_server_that_stopped_by_itself_is_forgotten_not_kept_as_ours() {
    let _guard = own_list_for_test();
    let live = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let up = record_of("rt-stale1", "lmstudio", &format!("http://127.0.0.1:{}", live.local_addr().unwrap().port()));
    let (_held, free) = super::super::http_local::closed_port();
    let gone = record_of("rt-stale2", "lmstudio", &format!("http://127.0.0.1:{free}"));
    for id in ["rt-stale1", "rt-stale2"] {
        remember(id, Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: false });
    }
    assert!(state_of(&up).owned, "still answering: still ours");
    assert!(!state_of(&gone).owned, "nothing answers: forgotten");
    assert!(!is_owned("rt-stale2"));
    assert_eq!(stop_saved(&gone).unwrap(), Answer::unsupported(WHY_NOT_STARTED_HERE), "already forgotten by the state read");
    remember("rt-stale2", Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: false });
    assert_eq!(stop_saved(&gone).unwrap(), Answer::Known(()), "a stop of a server that is already gone is done, not a failure");
    // A process entry is never judged by its port: it forgets itself when it exits.
    remember("rt-stale3", Owned::Process { pid: 77, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") });
    assert!(!prune_stale(&record_of("rt-stale3", "llama_server", &format!("http://127.0.0.1:{free}"))));
    assert!(is_owned("rt-stale3"));
    lock(&OWNED).retain(|(i, _)| !i.starts_with("rt-stale"));
}

// ── A quit while a start runs ──────────────────────────────────────────────

#[test]
fn an_lm_studio_start_is_recorded_before_its_daemon_and_server_come_up() {
    // A quit during `lms daemon up` / `lms server start` (a minute each at most)
    // must find the entry, or `llmster` outlives the app.
    let source = include_str!("../process.rs");
    let body = &source[source.find("fn start_lm_studio(").unwrap()..source.find("/// Poll `runtime` until").unwrap()];
    let remembered = body.find("remember(&record.id").expect("recorded");
    assert!(remembered < body.find("\"daemon\", \"up\"").unwrap() && remembered < body.find("server_start.iter()").unwrap());
    assert_eq!(body.matches("quit_began()").count(), 2, "checked after each step that brings something up");
    let process = &source[source.find("fn start_process(").unwrap()..source.find("/// Record the process `pid` and the key").unwrap()];
    assert!(process.find("record_unless_gone(").unwrap() < process.find("quit_began()").unwrap(), "checked once recorded");
}

#[test]
fn a_start_in_flight_is_not_pruned_as_stale_and_no_start_follows_the_quit() {
    let _guard = own_list_for_test();
    // Recorded, its port not open yet, a start holding the claim: kept.
    let (_held, free) = super::super::http_local::closed_port();
    let rec = record_of("rt-quit1", "lmstudio", &format!("http://127.0.0.1:{free}"));
    remember("rt-quit1", Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: true });
    let claim = Busy::claim("rt-quit1").unwrap();
    assert!(!prune_stale(&rec) && is_owned("rt-quit1"), "a start in flight is not stale");
    drop(claim);
    assert!(prune_stale(&rec) && !is_owned("rt-quit1"), "once it is over, a closed port is");
    // After the teardown began, a start is refused before anything runs.
    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    let late = record_of("rt-quit2", "llama_server", "http://127.0.0.1:9");
    let refused = start(&late);
    QUITTING.store(false, std::sync::atomic::Ordering::SeqCst);
    let err = refused.unwrap_err();
    assert!(err.starts_with(START_FAILED) && err.contains("quitting"), "{err}");
    assert!(!is_owned("rt-quit2"));
}

#[test]
fn the_exit_takes_an_lm_studio_daemon_down_even_when_its_server_did_not_stop() {
    let steps = |daemon: bool, at_exit: bool, server_ok: bool| {
        let mut ran: Vec<String> = Vec::new();
        let result = lm_studio_stop_steps(daemon, at_exit, &mut |args| {
            ran.push(args.join(" "));
            Ok((args[0] != "server" || server_ok, "said no".to_string()))
        });
        (result.is_ok(), ran)
    };
    assert_eq!(steps(true, false, true), (true, vec!["server stop".to_string(), "daemon down".to_string()]));
    assert_eq!(steps(false, false, true), (true, vec!["server stop".to_string()]), "a daemon it did not bring up stays");
    assert_eq!(steps(true, false, false), (false, vec!["server stop".to_string()]), "a user's Stop that failed keeps it for a retry");
    assert_eq!(steps(true, true, false), (false, vec!["server stop".to_string(), "daemon down".to_string()]), "nothing comes after the quit");
    assert_eq!(steps(false, true, false).1, ["server stop"]);
}
