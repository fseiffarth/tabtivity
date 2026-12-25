use super::*;
use std::fs;

#[test]
fn omlx_low_disk_counts_the_image_and_the_copy_made_from_it() {
    for build in [SEQUOIA, TAHOE] {
        // Both are on the disk while the copy runs: over 2 GB, not 400 MB.
        let both = build.bytes + build.unpacked;
        assert!(both > 2_100_000_000);
        for short in [build.bytes, build.unpacked, both] {
            assert_eq!(check_space(build, Some((u64::MAX, short))).unwrap_err(), LOW_DISK);
        }
        assert!(check_space(build, Some((u64::MAX, both + SPACE_MARGIN))).is_ok());
        assert!(check_space(build, None).is_ok());
    }
}

#[test]
fn omlx_release_is_selected_by_hardware_and_major_os() {
    for (major, release) in [("15.6.1", SEQUOIA), ("26.0", TAHOE), ("27.1\n", TAHOE)] {
        assert_eq!(select("1\n", major), Some(release));
        assert_eq!(select("0", major), None);
        assert_eq!(select("", major), None);
    }
    for os in ["14.7", "16", "28", "150.0", ""] {
        assert_eq!(select("1", os), None);
    }
    assert_ne!(SEQUOIA.digest, TAHOE.digest);
}

#[test]
fn omlx_staging_is_separate_from_external_install_offers() {
    use super::super::{offer_for, Os, Platform, WHY_NO_INSTALL};
    let tmp = tempfile::tempdir().unwrap();
    let mac = Platform {
        os: Os::Macos,
        x64: false,
    };
    assert_eq!(
        offer_for(RuntimeKind::Omlx, mac, tmp.path(), true),
        Answer::unsupported(WHY_NO_INSTALL)
    );
    assert!(process::find_binary_in(RuntimeKind::Omlx, tmp.path()).is_none());
    if !cfg!(target_os = "macos") {
        assert!(matches!(
            install_in(tmp.path(), &|_| panic!("install ran")),
            Ok(Answer::Unsupported(_))
        ));
        assert!(!install_root_of(tmp.path()).exists());
    }
}

#[test]
fn omlx_both_downloads_are_pinned_checked_and_assessed_inside_staging() {
    for release in [SEQUOIA, TAHOE] {
        let dir = Path::new("a user's stage");
        let install = plan(release, dir);
        assert_eq!(install.dir, dir);
        assert_eq!(install.version.as_deref(), Some(VERSION));
        assert_eq!(release.digest.len(), 64);
        assert!(release.digest.bytes().all(|b| b.is_ascii_hexdigit()));
        let script = install.script;
        assert!(script.contains(&format!("/v{VERSION}/oMLX-{VERSION}-{}.dmg", release.variant)));
        assert!(script.contains("--proto-redir '=https'"));
        let mut tail = script.as_str();
        for step in [
            "/usr/bin/curl -q",
            "/usr/bin/shasum -a 256",
            release.digest,
            "/usr/bin/hdiutil attach -readonly",
            "trap ",
            "/usr/bin/ditto ",
            "release\n",
            "/usr/bin/codesign --verify --deep --strict -R='identifier \"app.omlx\" and anchor apple generic and ",
            "certificate leaf[subject.OU] = \"PSK5Q5T46L\"' ",
            "/usr/sbin/spctl --assess",
        ] {
            tail = tail.split_once(step).unwrap_or_else(|| panic!("missing step {step}")).1;
        }
        assert!(!script.contains("/Applications") && !script.contains("sudo"));
    }
}

fn bundle_at(stage: &Path) -> PathBuf {
    let resources = stage.join("oMLX.app").join("Contents").join("Resources");
    let layers = resources.join("Python");
    let bin = layers.join("cpython-3.11").join("bin");
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir_all(resources.join("omlx")).unwrap();
    fs::create_dir_all(
        layers
            .join("framework-mlx-base")
            .join("lib")
            .join("python3.11")
            .join("site-packages"),
    )
    .unwrap();
    let python = bin.join("python3");
    fs::write(&python, []).unwrap();
    python
}

#[test]
fn omlx_cli_uses_only_the_embedded_interpreter_and_imports() {
    let stage = tempfile::tempdir().unwrap();
    assert!(Bundle::inspect(stage.path()).is_err());
    let python = bundle_at(stage.path());
    let bundle = Bundle::inspect(stage.path()).unwrap();
    let work = stage.path().join("probe");
    let cmd = bundle.command(&work);
    assert_eq!(Path::new(cmd.get_program()), python.canonicalize().unwrap());
    assert_eq!(cmd.get_current_dir(), Some(work.as_path()));
    assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["-P", "-s", "-B", "-m", "omlx.cli"]);
    let imports = std::env::split_paths(&bundle.imports).collect::<Vec<_>>();
    assert_eq!(imports.len(), 2);
    assert!(imports
        .iter()
        .all(|p| p.starts_with(stage.path().canonicalize().unwrap())));
    assert!(cmd
        .get_envs()
        .all(|(key, _)| matches!(key.to_str(), Some("PATH" | "HOME" | "PYTHONHOME" | "PYTHONPATH"))));
}

#[cfg(unix)]
#[test]
fn omlx_rejects_an_interpreter_that_leaves_the_bundle() {
    let stage = tempfile::tempdir().unwrap();
    let python = bundle_at(stage.path());
    let other = stage.path().join("external");
    fs::rename(&python, &other).unwrap();
    std::os::unix::fs::symlink(&other, &python).unwrap();
    assert!(Bundle::inspect(stage.path()).is_err());
}

/// The real shell control flow, the network and the Mac tools replaced by
/// local functions: whether it succeeded, and which tools it ran.
#[cfg(target_os = "linux")]
fn run_staging(stage: &Path, failure: &str) -> (bool, String) {
    let mut script = plan(SEQUOIA, stage).script.replace("/bin/sleep 1\n", "/bin/sleep 0.02\n");
    for (program, mock) in [
        ("/usr/bin/curl", "download"),
        ("/usr/bin/shasum", "digest"),
        ("/usr/bin/hdiutil", "image_tool"),
        ("/usr/bin/ditto", "copy"),
        ("/usr/bin/codesign", "sign"),
        ("/usr/sbin/spctl", "assess"),
    ] {
        assert!(script.contains(program), "{program}");
        script = script.replace(program, mock);
    }
    let mocks = r#"
step_of() {
    echo "$1" >> "$TMPDIR/events"
    if test "$FAIL" = "cancel-$1"; then : > "$TMPDIR/.cancel"; test "$1" = attach || exec /bin/sleep 60; fi
    test "$FAIL" != "$1"
}
download() { step_of download && : > "$image"; }
digest() { step_of digest && echo "$EXPECTED  -" || echo "wrong  -"; }
image_tool() {
    if test "$1" = detach; then
        test "$2" = "$mount" && test "$3" = -force || exit 9
        if test "$FAIL" = busy && test ! -e "$TMPDIR/was-busy"; then
            : > "$TMPDIR/was-busy"; echo busy >> "$TMPDIR/events"; return 16
        fi
        rm -rf "$mount/oMLX.app"
    fi
    step_of "$1" || return 1
    if test "$1" = attach; then mkdir "$mount/oMLX.app"; fi
}
copy() { mkdir "$2"; step_of copy; }
sign() { step_of sign; }
assess() { step_of assess; }
"#;
    let result = std::process::Command::new("sh")
        .arg("-c")
        .arg(format!("{mocks}\n{script}"))
        .env("TMPDIR", stage)
        .env("FAIL", failure)
        .env("EXPECTED", SEQUOIA.digest)
        .output()
        .unwrap();
    let events = fs::read_to_string(stage.join("events")).unwrap();
    assert!(!stage.join("image").join("oMLX.app").exists(), "{failure}: still attached");
    (result.status.success(), events.lines().collect::<Vec<_>>().join(" "))
}

#[test]
#[cfg(target_os = "linux")]
fn omlx_staging_aborts_on_each_failed_step_and_always_detaches() {
    let root = tempfile::tempdir().unwrap();
    for (failure, expected) in [
        ("download", "download"),
        ("digest", "download digest"),
        // Attached or not is unknown after a failure, so it is detached too.
        ("attach", "download digest attach detach"),
        ("copy", "download digest attach copy detach"),
        ("sign", "download digest attach copy detach sign"),
        ("assess", "download digest attach copy detach sign assess"),
        ("", "download digest attach copy detach sign assess"),
        ("busy", "download digest attach copy busy detach sign assess"),
        // Cancelled inside a step that would run on for a minute.
        ("cancel-download", "download"),
        ("cancel-attach", "download digest attach detach"),
        ("cancel-copy", "download digest attach copy detach"),
        ("cancel-sign", "download digest attach copy detach sign"),
        ("cancel-assess", "download digest attach copy detach sign assess"),
    ] {
        let stage = tempfile::Builder::new()
            .prefix("Mac user's ")
            .tempdir_in(root.path())
            .unwrap();
        let started = std::time::Instant::now();
        let (ok, events) = run_staging(stage.path(), failure);
        assert_eq!(ok, matches!(failure, "" | "busy"), "{failure}");
        assert_eq!(events, expected, "{failure}");
        assert!(started.elapsed() < Duration::from_secs(40), "{failure} waited for its tool");
        // The copy is made: the image no longer takes 400 MB beside it.
        assert!(!events.contains("sign") || !stage.path().join("package.dmg").exists());
    }
}

#[test]
#[cfg(target_os = "linux")]
fn omlx_staging_ends_a_tool_that_hangs() {
    let stage = tempfile::tempdir().unwrap();
    let plan = plan(SEQUOIA, stage.path()).script;
    let step = plan.split_once("step() {").unwrap().1.split_once("\n}\n").unwrap().0;
    let script = format!("set -eu\ncancellable=no\nstep() {{{step}\n}}\nstep 1 /bin/sleep 60\necho after\n");
    let started = std::time::Instant::now();
    let out = std::process::Command::new("sh").arg("-c").arg(script).env("TMPDIR", stage.path()).output().unwrap();
    assert!(!out.status.success());
    assert!(!String::from_utf8_lossy(&out.stdout).contains("after"));
    assert!(started.elapsed() < Duration::from_secs(40));
}

#[test]
fn omlx_leftover_builds_are_removed_and_nothing_else() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let active = format!("{GENERATION_PREFIX}Active");
    let stale = root.join(format!("{GENERATION_PREFIX}Broken"));
    for dir in [root.join(&active), stale.join("oMLX.app"), root.join("llama.cpp"), root.join(".lmstudio")] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(root.join(ACTIVE), &active).unwrap();
    #[cfg(unix)]
    let link = {
        let link = root.join(format!("{GENERATION_PREFIX}Linked"));
        std::os::unix::fs::symlink(root.join("llama.cpp"), &link).unwrap();
        link
    };
    prune(root, Some(&active));
    assert!(!stale.exists());
    assert!(root.join(&active).is_dir() && root.join(ACTIVE).is_file());
    assert!(root.join("llama.cpp").is_dir() && root.join(".lmstudio").is_dir());
    #[cfg(unix)]
    assert!(link.symlink_metadata().is_ok());
}

#[test]
fn omlx_install_and_server_share_one_lease_between_windows() {
    use crate::storage::FileLock;
    let state = tempfile::tempdir().unwrap();
    let path = crate::services::process_lease::path_in(state.path(), "managed-omlx");
    // A second descriptor conflicts as another process's lock does.
    let other = FileLock::try_exclusive(&path).unwrap().unwrap();
    assert!(Lease::claim(state.path()).unwrap_err().starts_with(process::BUSY));
    drop(other);
    let lease = Lease::claim(state.path()).unwrap();
    assert!(FileLock::try_exclusive(&path).unwrap().is_none());
    // A shorter claim in this process (a refused start beside an install)
    // must not give up what the longer one still needs.
    drop(Lease::claim(state.path()).unwrap());
    assert!(FileLock::try_exclusive(&path).unwrap().is_none());
    drop(lease);
    assert!(FileLock::try_exclusive(&path).unwrap().is_some());
}

#[test]
#[cfg(unix)]
fn omlx_activation_preserves_previous_generation_on_cancel_and_refuses_stale_pointer() {
    fn candidate(state: &Path) -> Candidate {
        let root = install_root_of(state);
        fs::create_dir_all(&root).unwrap();
        let directory = tempfile::Builder::new()
            .prefix(GENERATION_PREFIX)
            .tempdir_in(root)
            .unwrap();
        bundle_at(directory.path());
        Candidate {
            directory,
            _lease: Lease::claim(state).unwrap(),
            _update: process::KindUpdate::claim(RuntimeKind::Omlx).unwrap(),
        }
    }

    let state = tempfile::tempdir().unwrap();
    let state = state.path();
    assert_eq!(active_bundle_in(state).unwrap(), None);
    let cancel = AtomicBool::new(false);
    let first = publish(candidate(state), state, &cancel).unwrap();
    assert_eq!(active_bundle_in(state).unwrap().as_ref(), Some(&first));
    assert_eq!(installed_version_in(state).unwrap().as_deref(), Some(VERSION));
    let interrupted = candidate(state);
    let interrupted_path = interrupted.path().to_owned();
    cancel.store(true, Ordering::Release);
    assert!(publish(interrupted, state, &cancel).is_err());
    assert!(!interrupted_path.exists());
    assert_eq!(active_bundle_in(state).unwrap().as_ref(), Some(&first));
    cancel.store(false, Ordering::Release);
    let broken = candidate(state);
    let broken_path = broken.path().to_owned();
    fs::remove_dir_all(broken_path.join("oMLX.app")).unwrap();
    assert!(publish(broken, state, &cancel).is_err());
    assert!(!broken_path.exists());
    assert_eq!(active_bundle_in(state).unwrap().as_ref(), Some(&first));
    let second = publish(candidate(state), state, &cancel).unwrap();
    assert_ne!(first, second);
    assert_eq!(active_bundle_in(state).unwrap().as_ref(), Some(&second));
    // Every failed attempt above left the working build in place. Once its
    // successor is the active one, it goes.
    assert!(!first.exists());
    fs::write(second.join("verified-version"), "0.8.8\nuntrusted").unwrap();
    assert!(installed_version_in(state).is_err());
    fs::remove_dir_all(&second).unwrap();
    assert!(active_bundle_in(state).is_err());
    fs::write(install_root_of(state).join(ACTIVE), "../invalid/install").unwrap();
    assert!(active_bundle_in(state).is_err());
}

#[test]
#[ignore = "opt-in Mac diagnostic installs and starts a release in temporary state"]
fn stage_omlx_on_mac() {
    if std::env::var("LIVE_OMLX_INSTALL").as_deref() != Ok("1") {
        eprintln!("LIVE_OMLX_INSTALL=1 required, no download attempted");
        return;
    }
    let state = tempfile::tempdir().unwrap();
    let state = state.path();
    let Answer::Known(path) = install_in(state, &|line| println!("{line}")).unwrap() else {
        panic!("no supported Mac build or install fence");
    };
    assert!(path.starts_with(install_root_of(state)));
    assert_eq!(active_bundle_in(state).unwrap().as_ref(), Some(&path));
    assert!(process::find_binary_in(RuntimeKind::Omlx, state).is_none());
    let instance = crate::services::local_runtime::managed_omlx::create_in(state).unwrap();
    use crate::services::local_runtime::omlx_models;
    let test_model = omlx_models::catalog()[0].id;
    omlx_models::pull(&instance, test_model, &AtomicBool::new(false), |_, _| {}).unwrap();
    assert!(omlx_models::installed(&instance, test_model).unwrap());
    assert!(matches!(start(&instance).unwrap(), Answer::Known(())));
    assert!(running(&instance));
    assert!(omlx_models::remove(&instance, test_model, true).is_err());
    assert!(matches!(stop(&instance).unwrap(), Answer::Known(())));
    assert!(!running(&instance));
    omlx_models::remove(&instance, test_model, true).unwrap();
    assert!(!omlx_models::installed(&instance, test_model).unwrap());
    assert!(fs::read_dir(state)
        .unwrap()
        .all(|entry| { !entry.unwrap().file_name().to_string_lossy().starts_with(".omlx-trial-") }));
}
