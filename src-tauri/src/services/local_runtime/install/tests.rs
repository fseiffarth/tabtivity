use super::*;
use crate::services::install_fence;

const LINUX: Platform = Platform { os: Os::Linux, x64: true };

fn root() -> PathBuf {
    PathBuf::from("state").join("agents dir").join("install")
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
        // `<install root>/runtimes/<leaf>/<version>`, built per component.
        assert_eq!(p.dir, root().join("runtimes").join(leaf).join(version), "{kind:?}");
        assert_eq!(p.version.as_deref(), Some(version));
        assert!(p.script.contains(&format!("'{url}'")), "{}", p.script);
        assert!(url.starts_with("https://github.com/") && url.contains(version));
        assert_eq!(sha.len(), 64);
        assert!(sha.bytes().all(|b| b.is_ascii_hexdigit()));
        let check = p.script.find("sha256sum -c").expect("checksum step");
        assert!(p.script.find("tar xzf").unwrap() > check, "unpacked only after the check: {}", p.script);
        assert!(p.script.contains(sha));
        assert!(p.script.starts_with("set -e; D='"), "stops at the first failure: {}", p.script);
        assert!(p.script.contains("agents dir"), "the destination is one quoted word: {}", p.script);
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
    let state = PathBuf::from("state");
    let root = install_root_of(&state);
    let p = match plan_for(RuntimeKind::LlamaServer, LINUX, &root) {
        Answer::Known(p) => p,
        Answer::Unsupported(why) => panic!("{why}"),
    };
    let tmp = root.join(".tmp").join("run-test");
    let run = install_fence::InstallRun {
        root: root.clone(),
        tmp: tmp.clone(),
        path: std::ffi::OsString::from("/usr/bin"),
        state_dir: state.clone(),
        home: PathBuf::from("user-home"),
    };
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
    assert!(!body.contains("agent_launch_path") && !body.contains("bin_dirs"), "the installer's PATH is the host's");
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
            assert!(!dir.starts_with(root.join(".lmstudio")), "{dir:?}");
            assert!(!dir.starts_with(root.join(".cache").join("lm-studio")), "{dir:?}");
        }
    }
    // And the search path no app spawn resolves on never names them: the whole tree is fenced off from it.
    let process = include_str!("../process.rs");
    assert!(!process.contains("agent_launch_path") && !process.contains("effective_path"), "a runtime binary is found by absolute path only");
}
