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
fn a_platform_nobody_measured_gets_a_reason_and_package_managers_are_never_offered() {
    let arm = Platform { os: Os::Linux, x64: false };
    for kind in [RuntimeKind::LlamaServer, RuntimeKind::Lemonade] {
        assert_eq!(plan_for(kind, arm, &root()), Answer::unsupported(WHY_INSTALL_UNMEASURED), "{kind:?}");
        // `brew install` / `winget install` write outside any root: not an install this app can fence.
        for os in [Os::Macos, Os::Windows, Os::Other] {
            assert_eq!(plan_for(kind, Platform { os, x64: true }, &root()), Answer::unsupported(WHY_INSTALL_UNMEASURED), "{kind:?} {os:?}");
        }
    }
    assert_eq!(plan_for(RuntimeKind::OpenAiCompat, LINUX, &root()), Answer::unsupported(WHY_NO_INSTALL));
    assert_eq!(install_dir(RuntimeKind::OpenAiCompat, &root()), None);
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
    // And the source: the only spawn in `run` is the wrapped command.
    let source = include_str!("../install.rs");
    let body = &source[source.find("pub fn run(").unwrap()..source.find("fn capped(").unwrap()];
    assert!(body.find("install_fence::wrap(").unwrap() < body.find(".spawn()").unwrap(), "wrapped before it is spawned");
    assert_eq!(body.matches(".spawn()").count(), 1);
    assert!(body.contains("fence_run(&state_dir"), "the run is the runtime root's");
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
