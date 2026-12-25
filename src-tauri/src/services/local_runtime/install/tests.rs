use super::*;
use crate::services::install_fence;

const LINUX: Platform = Platform { os: Os::Linux, x64: true };

fn root() -> PathBuf {
    PathBuf::from("state dir").join("local-runtimes").join("install")
}

fn plan(kind: RuntimeKind, platform: Platform) -> InstallPlan {
    match plan_for(kind, platform, &root()) {
        Answer::Known(plan) => plan,
        Answer::Unsupported(why) => panic!("no plan for {kind:?}: {why}"),
    }
}

#[test]
fn the_archives_are_pinned_checked_before_unpacking_and_land_in_a_versioned_folder_of_the_install_root() {
    for (kind, url, sha, leaf, version, binary) in [
        (RuntimeKind::LlamaServer, LLAMA_URL, LLAMA_SHA256, "llama.cpp", LLAMA_TAG, "llama-server"),
        (RuntimeKind::Lemonade, LEMONADE_URL, LEMONADE_SHA256, "lemonade", LEMONADE_VERSION, "lemond"),
    ] {
        let p = plan(kind, LINUX);
        // `<runtime install root>/<leaf>/<version>`, built per component.
        assert_eq!(p.dir, root().join(leaf).join(version), "{kind:?}");
        assert_eq!(p.version.as_deref(), Some(version));
        assert!(p.script.contains(&format!("'{url}'")), "{}", p.script);
        assert!(url.starts_with("https://github.com/") && url.contains(version));
        assert_eq!(sha.len(), 64);
        assert!(sha.bytes().all(|b| b.is_ascii_hexdigit()));
        let check = p.script.find("sha256sum -c").expect("checksum step");
        assert!(p.script.find("tar xzf").unwrap() > check, "unpacked only after the check: {}", p.script);
        assert!(p.script.contains(sha));
        assert!(p.script.starts_with("set -e; D='"), "stops at the first failure: {}", p.script);
        assert!(p.script.contains("state dir"), "the destination is one quoted word: {}", p.script);
        // Moved into place only once it is whole and holds the program.
        assert!(p.script.find(&format!("test -x \"$P/{binary}\"")).unwrap() < p.script.find("mv \"$P\" \"$D\"").unwrap());
        // The download goes to the run's own temp dir, never a path of the user's.
        assert!(p.script.contains("${TMPDIR:-$P}"));
        assert!(!p.script.contains("sudo") && !p.script.contains("brew") && !p.script.contains("winget"), "{}", p.script);
    }
}

#[test]
fn lm_studio_runs_its_own_script_with_the_install_root_as_home_and_edits_no_profile() {
    for os in [Os::Linux, Os::Macos] {
        let p = plan(RuntimeKind::LmStudio, Platform { os, x64: false });
        assert_eq!(p.script, "curl -fsSL https://lmstudio.ai/install.sh | bash -s -- --no-modify-path");
        // With `HOME` the install root (the fence's own environment), it lands here.
        assert_eq!(p.dir, root().join(".lmstudio"));
    }
    assert_eq!(plan_for(RuntimeKind::LmStudio, Platform { os: Os::Windows, x64: true }, &root()), Answer::unsupported(WHY_INSTALL_UNMEASURED));
}

#[test]
fn lm_studio_is_not_offered_on_an_intel_mac() {
    let intel = Platform { os: Os::Macos, x64: true };
    assert_eq!(plan_for(RuntimeKind::LmStudio, intel, &root()), Answer::unsupported(WHY_INTEL_MAC));
    assert_eq!(offer_for(RuntimeKind::LmStudio, intel, &root(), true), Answer::unsupported(WHY_INTEL_MAC));
    // Apple silicon and Linux keep the offer.
    plan(RuntimeKind::LmStudio, Platform { os: Os::Macos, x64: false });
    plan(RuntimeKind::LmStudio, Platform { os: Os::Linux, x64: true });
}

#[test]
fn a_platform_nobody_measured_gets_a_reason_and_package_managers_are_never_offered() {
    let arm = Platform { os: Os::Linux, x64: false };
    for kind in [RuntimeKind::LlamaServer, RuntimeKind::Lemonade] {
        assert_eq!(plan_for(kind, arm, &root()), Answer::unsupported(WHY_INSTALL_UNMEASURED), "{kind:?}");
        // `brew install` / `winget install` write outside any root: not an install this app can fence.
        for os in [Os::Macos, Os::Windows, Os::Other] {
            assert_eq!(plan_for(kind, Platform { os, x64: true }, &root()), Answer::unsupported(WHY_INSTALL_UNMEASURED), "{kind:?} {os:?}");
        }
    }
    for kind in [RuntimeKind::Omlx, RuntimeKind::OpenAiCompat] {
        for os in [Os::Linux, Os::Macos, Os::Windows] {
            assert_eq!(plan_for(kind, Platform { os, x64: false }, &root()), Answer::unsupported(WHY_NO_INSTALL));
        }
        assert_eq!(install_dir(kind, &root()), None);
    }
}

#[test]
fn without_the_install_fence_there_is_no_offer_never_an_unfenced_install() {
    for kind in [RuntimeKind::LlamaServer, RuntimeKind::Lemonade, RuntimeKind::LmStudio] {
        assert_eq!(offer_for(kind, LINUX, &root(), false), Answer::unsupported(WHY_FENCE_UNAVAILABLE), "{kind:?}");
        assert!(matches!(offer_for(kind, LINUX, &root(), true), Answer::Known(_)), "{kind:?}");
    }
    // The first reason that applies wins: a kind with no install says so, fence or not.
    assert_eq!(offer_for(RuntimeKind::OpenAiCompat, LINUX, &root(), false), Answer::unsupported(WHY_NO_INSTALL));
    assert_eq!(
        offer_for(RuntimeKind::LlamaServer, LINUX, &root(), true),
        Answer::Known(InstallOffer { version: Some(LLAMA_TAG.to_string()) })
    );
}

#[test]
fn the_script_goes_through_the_install_fence_with_the_root_as_the_one_writable_tree_and_home() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let root = install_root_of(&state);
    std::fs::create_dir_all(&root).unwrap();
    let p = match plan_for(RuntimeKind::LlamaServer, LINUX, &root) {
        Answer::Known(p) => p,
        Answer::Unsupported(why) => panic!("{why}"),
    };
    let tmp = install_fence::RunTmp::create(&root).unwrap();
    let run = fence_run(&state, &dir.path().join("user-home"), &tmp, std::ffi::OsString::from("/usr/bin"));
    assert_eq!(run.root, root);
    let argv = install_fence::bwrap_argv(&run, "sh", &["-c".to_string(), p.script.clone()], &[], Vec::new(), &[]);
    let root_text = root.to_string_lossy().into_owned();
    let bound = argv.windows(3).any(|w| w[0] == "--bind" && w[1] == root_text && w[2] == root_text);
    assert!(bound, "the install root is the writable bind: {argv:?}");
    assert!(argv.contains(&p.script), "the script is the fenced command's argument");
    // The environment of the run: `HOME` is the install root, never the user's.
    let env = install_fence::command_env(&run, |_| None);
    let home = env.iter().find(|(k, _)| k == "HOME").map(|(_, v)| PathBuf::from(v));
    assert_eq!(home, Some(root));
    // And the source: the only spawn of `run` and `update` is the wrapped command
    // (`run_fenced`, which both go through).
    let source = include_str!("../install.rs");
    let body = &source[source.find("pub fn run(").unwrap()..source.find("fn capped(").unwrap()];
    assert!(body.find("install_fence::wrap(").unwrap() < body.find(".spawn()").unwrap(), "wrapped before it is spawned");
    assert_eq!(body.matches(".spawn()").count(), 1);
    assert_eq!(body.matches("run_fenced(kind, &plan, ").count(), 2, "the install and the update both run through it");
    assert!(body.contains("fence_run(state_dir"), "the run is the runtime root's");
    assert!(!body.contains("InstallRun::new("), "never the agents' install root");
    assert!(!body.contains("agent_launch_path") && !body.contains("bin_dirs"), "the installer's PATH is the host's");
}

/// How `path` is reached in the fence of `argv`: the last mount whose
/// destination is `path` or a parent of it decides, as bubblewrap applies them
/// in order. `--tmpfs` (the state mask) means hidden; `None`, not mounted.
fn reach(argv: &[String], path: &Path) -> Option<String> {
    let mut last = None;
    for (i, op) in argv.iter().enumerate() {
        let dst = match op.as_str() {
            "--bind" | "--ro-bind" => argv.get(i + 2),
            "--tmpfs" => argv.get(i + 1),
            _ => None,
        };
        if dst.is_some_and(|d| path.starts_with(d)) {
            last = Some(op.clone());
        }
    }
    last
}

/// The user's 2026-12-04 decision: runtimes have an install root of their own.
/// A runtime binary runs on the host unfenced, so no agent-CLI installer may
/// be able to write it, and a runtime installer must not write (or read) the
/// agents' installs and logins.
#[test]
fn the_runtime_install_root_is_its_own_and_only_a_runtime_install_fence_writes_it() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let runtimes = install_root_of(&state);
    let agents = crate::services::agent_install::install_root_in(&state);
    for d in [&runtimes, &agents, &state.join("agent-homes").join("probe")] {
        std::fs::create_dir_all(d).unwrap();
    }
    assert!(!runtimes.starts_with(&agents) && !agents.starts_with(&runtimes), "{runtimes:?} {agents:?}");
    assert!(runtimes.starts_with(&state), "inside the state dir, so every state mask hides it");
    let user = dir.path().join("user-home");
    let path = std::ffi::OsString::from("/usr/bin");
    let state_s = state.to_string_lossy().into_owned();
    let masked = |argv: &[String]| argv.windows(2).any(|w| w[0] == "--tmpfs" && w[1] == state_s);

    // An agent CLI's install fence: the agents' root writable, the runtimes' not even visible.
    let agent_tmp = install_fence::RunTmp::create(&agents).unwrap();
    let agent_run = install_fence::InstallRun::new(&state, &user, &agent_tmp, path.clone());
    let argv = install_fence::bwrap_argv(&agent_run, "npm", &["install".to_string()], &[], Vec::new(), &[]);
    assert!(masked(&argv), "{argv:?}");
    assert_eq!(reach(&argv, &runtimes).as_deref(), Some("--tmpfs"), "an agent-CLI installer reaches no runtime binary");
    assert_eq!(reach(&argv, &agents).as_deref(), Some("--bind"));
    let env = install_fence::command_env(&agent_run, |_| None);
    assert!(env.iter().all(|(_, v)| !Path::new(v).starts_with(&runtimes)), "{env:?}");

    // A runtime's install fence: the runtimes' root writable, the agents' root and logins hidden.
    let tmp = install_fence::RunTmp::create(&runtimes).unwrap();
    let run = fence_run(&state, &user, &tmp, path);
    let argv = install_fence::bwrap_argv(&run, "sh", &["-c".to_string(), "true".to_string()], &[], Vec::new(), &[]);
    assert!(masked(&argv), "{argv:?}");
    assert_eq!(reach(&argv, &runtimes).as_deref(), Some("--bind"), "{argv:?}");
    assert_eq!(reach(&argv, &agents).as_deref(), Some("--tmpfs"), "a runtime installer reaches no agent CLI");
    assert_eq!(reach(&argv, &state.join("agent-homes").join("probe")).as_deref(), Some("--tmpfs"), "nor the agents' logins");
    let env = install_fence::command_env(&run, |_| None);
    assert!(env.iter().all(|(_, v)| !Path::new(v).starts_with(&agents)), "{env:?}");

    // macOS: the same split in the Seatbelt inputs (written to is `own_home` only).
    let agent_sb = install_fence::seatbelt_inputs(&agent_run, Vec::new(), Vec::new(), &[], None);
    assert_eq!(agent_sb.own_home.as_deref(), Some(agents.to_string_lossy().as_ref()));
    let sb = install_fence::seatbelt_inputs(&run, Vec::new(), Vec::new(), &[], None);
    assert_eq!(sb.own_home.as_deref(), Some(runtimes.to_string_lossy().as_ref()));
    for inputs in [&agent_sb, &sb] {
        assert!(inputs.hidden.contains(&state_s), "the state dir is hidden but for the run's root");
        assert!(inputs.restored_rw.is_empty() && inputs.restored_ro.is_empty(), "nothing else is let back in");
    }
}

/// The version probe sees the runtimes' root read-only and nothing of the agents'.
#[test]
fn the_version_probe_reads_the_runtime_root_read_only_and_not_the_agents_root() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let runtimes = install_root_of(&state);
    let agents = crate::services::agent_install::install_root_in(&state);
    let probe_home = super::super::version::probe_dir(&state);
    for d in [&runtimes, &agents, &probe_home] {
        std::fs::create_dir_all(d).unwrap();
    }
    let run = super::super::version::probe_run(&state, &dir.path().join("user-home"));
    assert_eq!(run.root, runtimes);
    let argv = install_fence::probe_bwrap_argv(&run, "llama-server", &["--version".to_string()], &[], Vec::new(), &[]);
    let runtimes_s = runtimes.to_string_lossy().into_owned();
    assert_eq!(reach(&argv, &runtimes).as_deref(), Some("--ro-bind"), "{argv:?}");
    assert!(!argv.windows(3).any(|w| w[0] == "--bind" && runtimes.starts_with(&w[2])), "never writable: {argv:?}");
    assert_eq!(reach(&argv, &agents).as_deref(), Some("--tmpfs"));
    assert!(!probe_home.starts_with(&runtimes), "the probe's writable home is not in the root it reads");
    let sb = install_fence::probe_seatbelt_inputs(&run, Vec::new(), Vec::new(), &[], None);
    assert_eq!(sb.restored_ro, [runtimes_s]);
    assert!(sb.restored_rw.iter().all(|p| !runtimes.starts_with(p) && !Path::new(p).starts_with(&runtimes)), "{:?}", sb.restored_rw);
}

#[test]
fn nothing_of_a_runtime_install_is_on_an_agent_path_or_the_host_path() {
    let state = PathBuf::from("state");
    let root = install_root_of(&state);
    // `paths::agent_launch_path` and the agent CLI lookup read exactly these dirs.
    for windows in [false, true] {
        for dir in crate::services::agent_install::bin_dirs_for(windows, &state) {
            for kind in [RuntimeKind::LlamaServer, RuntimeKind::Lemonade] {
                let dir_of_kind = install_dir(kind, &root).unwrap();
                let versions = runtimes_dir(kind, &root).unwrap();
                assert!(!dir.starts_with(&versions) && !dir_of_kind.starts_with(&dir), "{dir:?}");
            }
            assert!(!dir.starts_with(&root) && !root.starts_with(&dir), "the agents' launch dirs and the runtime root are apart: {dir:?}");
            assert!(!dir.starts_with(root.join(".lmstudio")), "{dir:?}");
            assert!(!dir.starts_with(root.join(".cache").join("lm-studio")), "{dir:?}");
        }
    }
    // And the search path no app spawn resolves on never names them: the whole tree is fenced off from it.
    let process = include_str!("../process.rs");
    assert!(!process.contains("agent_launch_path") && !process.contains("effective_path"), "a runtime binary is found by absolute path only");
}

// ── Updates ─────────────────────────────────────────────────────────────────

/// A state dir with a runtime install root in a temp dir.
fn state_with_root() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let root = install_root_of(&state);
    std::fs::create_dir_all(&root).unwrap();
    (dir, state, root)
}

/// The program of `kind` in the version folder `version` of `root`.
fn plant(kind: RuntimeKind, root: &Path, version: &str) -> PathBuf {
    let name = match kind {
        RuntimeKind::LlamaServer => "llama-server",
        RuntimeKind::Lemonade => "lemond",
        _ => unreachable!(),
    };
    let name = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    let folder = runtimes_dir(kind, root).unwrap().join(version);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(&name), b"").unwrap();
    folder.join(name)
}

#[test]
fn an_update_is_offered_only_for_an_app_installed_copy_older_than_the_pin() {
    for (kind, pin) in [(RuntimeKind::LlamaServer, LLAMA_TAG), (RuntimeKind::Lemonade, LEMONADE_VERSION)] {
        let (_dir, state, root) = state_with_root();
        let offer = || update_offer_for(kind, LINUX, &state, true);
        assert_eq!(offer(), Answer::unsupported(super::super::process::WHY_NOT_INSTALLED), "{kind:?}: no copy, the install's job");
        // Only an older pin's folder: that is what a start uses, and the pin is offered.
        plant(kind, &root, "0.0.1-old");
        assert_eq!(offer(), Answer::Known(UpdateOffer { installed: Some("0.0.1-old".into()), target: Some(pin.into()) }), "{kind:?}");
        // A half-unpacked pinned folder is not an install: still the old one.
        let partial = runtimes_dir(kind, &root).unwrap().join(format!("{pin}.partial"));
        std::fs::create_dir_all(&partial).unwrap();
        std::fs::write(partial.join(if kind == RuntimeKind::LlamaServer { "llama-server" } else { "lemond" }), b"").unwrap();
        assert_eq!(offer(), Answer::Known(UpdateOffer { installed: Some("0.0.1-old".into()), target: Some(pin.into()) }), "{kind:?}: .partial ignored");
        // The pinned folder beside it: found first, nothing to do.
        plant(kind, &root, pin);
        assert_eq!(offer(), Answer::unsupported(WHY_UP_TO_DATE), "{kind:?}: both present");
        // Only the pinned folder.
        std::fs::remove_dir_all(runtimes_dir(kind, &root).unwrap().join("0.0.1-old")).unwrap();
        assert_eq!(offer(), Answer::unsupported(WHY_UP_TO_DATE), "{kind:?}");
        // Without the fence: the install offer's reason, never an unfenced run.
        assert_eq!(update_offer_for(kind, LINUX, &state, false), Answer::unsupported(WHY_FENCE_UNAVAILABLE), "{kind:?}");
        // A platform with no measured install: the same reason the install offer gives.
        assert_eq!(update_offer_for(kind, Platform { os: Os::Macos, x64: true }, &state, true), Answer::unsupported(WHY_INSTALL_UNMEASURED));
    }
}

#[test]
fn lm_studio_is_offered_its_installer_again_whenever_the_app_has_a_copy() {
    let (_dir, state, root) = state_with_root();
    let offer = |fence_ok| update_offer_for(RuntimeKind::LmStudio, LINUX, &state, fence_ok);
    assert_eq!(offer(true), Answer::unsupported(super::super::process::WHY_NOT_INSTALLED));
    let bin = root.join(".lmstudio").join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join(if cfg!(windows) { "lms.exe" } else { "lms" }), b"").unwrap();
    assert_eq!(offer(true), Answer::Known(UpdateOffer { installed: None, target: None }), "no pin: no versions to name");
    assert_eq!(offer(false), Answer::unsupported(WHY_FENCE_UNAVAILABLE));
    assert_eq!(update_offer_for(RuntimeKind::OpenAiCompat, LINUX, &state, true), Answer::unsupported(WHY_NO_INSTALL));
    // The shape the renderer reads.
    let json = serde_json::to_value(UpdateOffer { installed: Some("b1".into()), target: Some("b2".into()) }).unwrap();
    assert_eq!(json, serde_json::json!({ "installed": "b1", "target": "b2" }));
}

#[test]
fn the_update_offer_reads_folder_names_only() {
    let source = include_str!("../install.rs");
    let body = &source[source.find("fn version_folder(").unwrap()..source.find("/// The shell text that removes").unwrap()];
    for needle in [".spawn(", "Command", "command_no_window", "run_bounded", "http", "curl", "wrap(", "wrap_probe", "version::", "installed_version"] {
        assert!(!body.contains(needle), "no process and no request in the update offer: {needle}");
    }
    // The fence check is the install offer's (`fence_available`, as `offer` has it).
    assert!(body.contains("fence_available()"));
}

#[test]
fn an_update_installs_the_pin_then_removes_only_that_kinds_other_folders_in_the_same_fenced_script() {
    for (kind, pin) in [(RuntimeKind::LlamaServer, LLAMA_TAG), (RuntimeKind::Lemonade, LEMONADE_VERSION)] {
        let install = plan(kind, LINUX);
        let update = match update_plan_for(kind, LINUX, &root()) {
            Answer::Known(p) => p,
            Answer::Unsupported(why) => panic!("{why}"),
        };
        assert_eq!((&update.dir, &update.version), (&install.dir, &install.version), "{kind:?}");
        // The install first, unchanged; the removal after it, in the one `set -e` script.
        assert!(update.script.starts_with(&install.script), "{kind:?}: {}", update.script);
        let tail = &update.script[install.script.len()..];
        assert_eq!(tail, format!("; {}", prune_script(&runtimes_dir(kind, &root()).unwrap(), pin)));
        assert!(update.script.find("rm -rf -- ").unwrap() > update.script.find("mv \"$P\" \"$D\"").unwrap());
        let versions = crate::quote::posix(&runtimes_dir(kind, &root()).unwrap().to_string_lossy());
        assert!(tail.contains(&format!("V={versions}; K='{pin}';")), "{tail}");
        assert!(tail.contains("for o in \"$V\"/*;") && tail.contains("!= \"$V/$K\""), "only entries of the kind's folder, never the pin: {tail}");
    }
    // LM Studio's update is its installer, as is.
    let lms = match update_plan_for(RuntimeKind::LmStudio, LINUX, &root()) {
        Answer::Known(p) => p,
        Answer::Unsupported(why) => panic!("{why}"),
    };
    assert_eq!(lms, plan(RuntimeKind::LmStudio, LINUX));
    assert_eq!(update_plan_for(RuntimeKind::OpenAiCompat, LINUX, &root()), Answer::unsupported(WHY_NO_INSTALL));
}

#[test]
fn the_update_script_goes_through_the_runtime_install_fence_with_the_root_the_only_writable_bind() {
    let (dir, state, root) = state_with_root();
    let p = match update_plan_for(RuntimeKind::LlamaServer, LINUX, &root) {
        Answer::Known(p) => p,
        Answer::Unsupported(why) => panic!("{why}"),
    };
    let tmp = install_fence::RunTmp::create(&root).unwrap();
    let run = fence_run(&state, &dir.path().join("user-home"), &tmp, std::ffi::OsString::from("/usr/bin"));
    let argv = install_fence::bwrap_argv(&run, "sh", &["-c".to_string(), p.script.clone()], &[], Vec::new(), &[]);
    let writable: Vec<&String> = argv.windows(3).filter(|w| w[0] == "--bind").map(|w| &w[2]).collect();
    assert!(!writable.is_empty());
    for dst in &writable {
        assert!(Path::new(dst.as_str()).starts_with(&root), "only the runtime root is writable: {dst} in {argv:?}");
    }
    assert!(argv.contains(&p.script));
    let env = install_fence::command_env(&run, |_| None);
    assert_eq!(env.iter().find(|(k, _)| k == "HOME").map(|(_, v)| PathBuf::from(v)), Some(root));
}

#[test]
fn an_update_is_refused_while_a_runtime_of_the_kind_runs_under_any_id() {
    use super::super::process::{remember, RuntimeKey, KindUpdate, Owned, own_list_for_test};
    let _guard = own_list_for_test();
    let (_dir, state, root) = state_with_root();
    plant(RuntimeKind::LlamaServer, &root, "b1");
    plant(RuntimeKind::Lemonade, &root, "0.0.1");
    let lines = std::cell::RefCell::new(Vec::<String>::new());
    let emit = |l: &str| lines.borrow_mut().push(l.to_string());
    // Another saved runtime of the kind runs the one installed binary.
    remember("rt-updother", Owned::Process { pid: 4_000_001, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of("k") });
    let refused = update_in(RuntimeKind::LlamaServer, LINUX, &state, true, &emit);
    assert_eq!(refused, Ok(Answer::unsupported(WHY_STOP_FIRST)));
    // An LM Studio entry is LM Studio's kind, never llama.cpp's.
    remember("rt-updother", Owned::LmStudio { lms: PathBuf::from("lms"), home: PathBuf::from("home"), daemon: false });
    let bin = root.join(".lmstudio").join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join(if cfg!(windows) { "lms.exe" } else { "lms" }), b"").unwrap();
    assert_eq!(update_in(RuntimeKind::LmStudio, LINUX, &state, true, &emit), Ok(Answer::unsupported(WHY_STOP_FIRST)));
    assert!(!super::super::process::owns_kind(RuntimeKind::LlamaServer), "the llama.cpp entry was replaced");
    super::super::process::forget_for_test("rt-updother");
    // A second update of one kind at once is refused before anything runs.
    let held = KindUpdate::claim(RuntimeKind::Lemonade).unwrap();
    let busy = update_in(RuntimeKind::Lemonade, LINUX, &state, true, &emit).unwrap_err();
    assert!(busy.starts_with(super::super::process::BUSY), "{busy}");
    drop(held);
    assert!(lines.borrow().is_empty(), "nothing ran: {:?}", lines.borrow());
    // The old folders are untouched.
    assert!(runtimes_dir(RuntimeKind::LlamaServer, &root).unwrap().join("b1").is_dir());
}

/// The update script run for real (without the fence, which a test cannot
/// count on), with a stub `curl` that copies a local archive: no network. The
/// same shape `update_plan_for` builds (asserted above), over a local archive
/// and its own hash. Linux only, like the install.
#[cfg(target_os = "linux")]
#[test]
fn a_failed_update_leaves_the_old_version_and_a_good_one_removes_only_the_kinds_older_folders() {
    use sha2::Digest;
    use std::os::unix::fs::PermissionsExt;
    let (dir, state, root) = state_with_root();
    let kind = RuntimeKind::LlamaServer;
    let versions = runtimes_dir(kind, &root).unwrap();
    let pinned = install_dir(kind, &root).unwrap();
    let old = plant(kind, &root, "b1");
    std::fs::create_dir_all(versions.join("b0.partial")).unwrap();
    let lemond = plant(RuntimeKind::Lemonade, &root, "0.0.1");
    let outside = dir.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("keep.txt"), b"mine").unwrap();
    std::os::unix::fs::symlink(&outside, versions.join("link")).unwrap();

    // The archive: one top folder holding the program, as the release has it.
    let pkg = dir.path().join("pkg").join("top");
    std::fs::create_dir_all(&pkg).unwrap();
    std::fs::write(pkg.join("llama-server"), b"#!/bin/sh\n").unwrap();
    std::fs::set_permissions(pkg.join("llama-server"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let archive = dir.path().join("fixture.tgz");
    let made = std::process::Command::new("tar").arg("czf").arg(&archive).arg("-C").arg(dir.path().join("pkg")).arg("top").status().unwrap();
    assert!(made.success());
    let sha = format!("{:x}", sha2::Sha256::digest(std::fs::read(&archive).unwrap()));
    // `curl -fL --proto '=https' -o <file> '<url>'`: copy the archive, or fail when asked to.
    let stubs = dir.path().join("stubs");
    std::fs::create_dir_all(&stubs).unwrap();
    std::fs::write(
        stubs.join("curl"),
        "#!/bin/sh\n[ -n \"$FAIL\" ] && exit 22\nwhile [ $# -gt 0 ]; do [ \"$1\" = -o ] && { out=\"$2\"; shift; }; shift; done\ncp \"$FIXTURE\" \"$out\"\n",
    )
    .unwrap();
    std::fs::set_permissions(stubs.join("curl"), std::fs::Permissions::from_mode(0o755)).unwrap();
    let tmp = dir.path().join("tmp");
    std::fs::create_dir_all(&tmp).unwrap();
    let run = |sha: &str, fail: bool| {
        let script = format!("{}; {}", archive_script(&pinned, "https://example.invalid/llama.tgz", sha, "llama-server"), prune_script(&versions, LLAMA_TAG));
        let mut cmd = std::process::Command::new("sh");
        cmd.arg("-c").arg(format!("{script} 2>&1")).env_clear();
        cmd.env("PATH", format!("{}:/usr/bin:/bin", stubs.display())).env("TMPDIR", &tmp).env("FIXTURE", &archive).env("HOME", &root);
        if fail {
            cmd.env("FAIL", "1");
        }
        let out = cmd.output().unwrap();
        (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned())
    };
    let still_old = || {
        assert!(old.is_file() && !pinned.exists(), "the old version is in place");
        assert_eq!(super::super::process::find_binary_in(kind, &state), Some(old.clone()), "and is what a start uses");
    };

    // A download that fails, and an archive whose hash does not match: nothing is removed.
    assert!(!run(&sha, true).0);
    still_old();
    let (ok, out) = run(&"0".repeat(64), false);
    assert!(!ok, "{out}");
    still_old();

    // The good one: the pin is in place and found first; every other entry of the
    // kind's folder is gone (a link as a link); nothing outside it is touched.
    let (ok, out) = run(&sha, false);
    assert!(ok, "{out}");
    assert_eq!(super::super::process::find_binary_in(kind, &state), Some(pinned.join("llama-server")));
    let left: Vec<String> = std::fs::read_dir(&versions).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(left, [LLAMA_TAG.to_string()], "{out}");
    assert!(out.contains("Removed the older version b1"), "{out}");
    assert_eq!(std::fs::read(outside.join("keep.txt")).unwrap(), b"mine", "the link's target is not followed");
    assert!(lemond.is_file(), "another kind's folder is not this update's");
    // Run again: only the pin is there, so nothing more is removed.
    let (ok, out) = run(&sha, false);
    assert!(ok && !out.contains("Removed"), "{out}");
}
