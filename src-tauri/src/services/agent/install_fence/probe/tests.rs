use super::*;

/// A probe run in a temp state dir: the probe home and the work folder under
/// it as the app lays them out, the install root beside them, a home of the
/// user's own elsewhere, and a few private files the mask must hide.
fn run_in(dir: &Path) -> ProbeRun {
    let state = dir.join("state");
    let home = state.join("agent-homes").join("probe.cli");
    let work = state.join("agent-cron");
    let root = crate::services::agent_install::install_root_in(&state);
    for d in [&home, &work, &root, &state.join("sessions"), &state.join("agent-homes").join("scope-a")] {
        std::fs::create_dir_all(d).unwrap();
    }
    std::fs::write(state.join("settings.json"), "{}").unwrap();
    let user = dir.join("user");
    std::fs::create_dir_all(&user).unwrap();
    ProbeRun::new(&state, &user, &home, &work)
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn index_of(argv: &[String], needle: &[&str]) -> Option<usize> {
    argv.windows(needle.len()).position(|w| w.iter().map(String::as_str).eq(needle.iter().copied()))
}

// ── the refusal ─────────────────────────────────────────────────────────

#[test]
fn a_missing_fence_is_refused_in_words_that_name_the_sandbox_not_the_cli() {
    let linux = refusal_for("bubblewrap", Some("sudo apt install bubblewrap"), false);
    assert!(is_refusal(&linux) && linux.contains("was not run") && linux.contains("`sudo apt install bubblewrap`"), "{linux}");
    assert!(refusal_for("bubblewrap", None, false).contains("package manager"));
    let mac = refusal_for("sandbox-exec", None, true);
    assert!(is_refusal(&mac) && !mac.contains("package manager"), "{mac}");
    // None of the phrases the callers read as "the CLI is not there".
    for text in [&linux, &mac] {
        assert!(!text.contains("not installed") && !text.contains("unknown agent"), "{text}");
        assert!(!text.contains("no known non-interactive mode"), "{text}");
    }
    assert!(!is_refusal("Claude Code did not answer within 5s"));
}

// ── what the wrapped command keeps ──────────────────────────────────────

#[test]
fn a_wrapped_probe_keeps_the_environment_changes_and_the_directory_of_the_original() {
    let mut original = Command::new("claude");
    original
        .env("HOME", "/probe/home")
        .env_remove("CLAUDE_CONFIG_DIR")
        .env("DISABLE_AUTOUPDATER", "1")
        .current_dir("/the/work");
    let mut fenced = Command::new("/bin/sh");
    carry_over(&original, &mut fenced, Path::new("/fallback"));
    let envs: std::collections::BTreeMap<_, _> = fenced.get_envs().collect();
    assert_eq!(envs.get(std::ffi::OsStr::new("HOME")), Some(&Some(std::ffi::OsStr::new("/probe/home"))));
    assert_eq!(envs.get(std::ffi::OsStr::new("DISABLE_AUTOUPDATER")), Some(&Some(std::ffi::OsStr::new("1"))));
    // A removal stays a removal: the wrapped program must not see it either.
    assert_eq!(envs.get(std::ffi::OsStr::new("CLAUDE_CONFIG_DIR")), Some(&None));
    assert_eq!(fenced.get_current_dir(), Some(Path::new("/the/work")));
    // Nothing the host merely has is copied: the fence inherits it as a process does.
    assert_eq!(envs.len(), 3);

    let mut bare = Command::new("/bin/sh");
    carry_over(&Command::new("claude"), &mut bare, Path::new("/fallback"));
    assert_eq!(bare.get_current_dir(), Some(Path::new("/fallback")));
}

// ── bubblewrap argv (Linux shape, checked everywhere) ───────────────────

#[test]
fn the_probe_home_is_writable_the_install_root_read_only_and_no_other_state_path_is_visible() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let (home, work, root) = (s(&run.home), s(&run.work), s(&run.root));
    let state = s(&run.state_dir);
    let user = s(&run.user_home);
    let argv = bwrap_argv(&run, "/opt/cli/claude", &["--version".into()], &["/opt/node".into()], vec![], &[]);

    // The user's home is an empty tmpfs; the state dir another, with the three
    // mounts bound back after it, in that order of trust.
    assert!(index_of(&argv, &["--tmpfs", &user]).is_some(), "{argv:?}");
    let mask = index_of(&argv, &["--tmpfs", &state]).expect("state mask");
    for (flag, path) in [("--bind", &home), ("--bind", &work), ("--ro-bind", &root)] {
        let at = argv.windows(3).rposition(|w| w == [flag, path, path]).unwrap_or_else(|| panic!("{flag} {path}: {argv:?}"));
        assert!(at > mask, "{path} is bound after the state mask: {argv:?}");
    }

    // Writable: the probe home and the work folder, nothing else. Read-only
    // inside the state dir: the install root, plus /dev/null over private files.
    for (i, word) in argv.iter().enumerate() {
        if word == "--bind" || word == "--bind-try" {
            assert!(argv[i + 2] == home || argv[i + 2] == work, "only the probe home and work are writable: {argv:?}");
        }
        if word == "--ro-bind" || word == "--ro-bind-try" {
            let (src, dst) = (&argv[i + 1], Path::new(&argv[i + 2]));
            if dst.starts_with(&run.state_dir) || dst.starts_with(&run.user_home) {
                assert!(src == "/dev/null" || argv[i + 2] == root || argv[i + 2] == "/opt/node", "{argv:?}");
            }
        }
    }
    // The other scope's home, the sessions and the settings are masked, never bound.
    assert!(!argv.iter().any(|a| a.contains("scope-a")), "{argv:?}");
    assert!(!argv.iter().any(|a| a.ends_with("crash.log")));
    // The toolchain hop is shown read-only; the run starts in the work folder.
    assert!(index_of(&argv, &["--ro-bind-try", "/opt/node", "/opt/node"]).is_some());
    assert!(index_of(&argv, &["--chdir", &work]).is_some());
    // The reap relies on these: bwrap dies with its parent, and so does its subtree.
    assert!(argv.contains(&"--unshare-pid".to_string()) && argv.contains(&"--die-with-parent".to_string()));
    // The network is shared; the command comes last.
    assert!(!argv.iter().any(|a| a == "--unshare-net" || a == "--unshare-all"));
    assert_eq!(&argv[argv.len() - 3..], ["--", "/opt/cli/claude", "--version"]);
}

#[test]
fn a_work_folder_inside_the_probe_home_is_not_mounted_twice() {
    let dir = tempfile::tempdir().unwrap();
    let mut run = run_in(dir.path());
    run.work = run.home.join("cron");
    std::fs::create_dir_all(&run.work).unwrap();
    let mounts = run.mounts();
    assert_eq!(mounts.len(), 2, "{mounts:?}");
    assert!(mounts[0].src == s(&run.home) && !mounts[0].read_only);
    assert!(mounts[1].src == s(&run.root) && mounts[1].read_only);
    let argv = bwrap_argv(&run, "claude", &[], &[], vec![], &[]);
    assert!(index_of(&argv, &["--chdir", &s(&run.work)]).is_some());
}

#[test]
fn a_cargo_credential_file_and_a_locked_project_are_masked_in_a_probe_too() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let creds = dir.path().join("credentials.toml");
    std::fs::write(&creds, "token").unwrap();
    let locked = dir.path().join("locked-project");
    let argv = bwrap_argv(&run, "claude", &[], &[], vec![s(&creds)], std::slice::from_ref(&locked));
    let hidden = index_of(&argv, &["--ro-bind", "/dev/null", &s(&creds)]).expect("credentials masked");
    assert!(hidden < argv.iter().position(|a| a == "--").unwrap());
    assert!(index_of(&argv, &["--tmpfs", &s(&locked)]).is_some());
}

// ── the Seatbelt profile (macOS shape, checked everywhere) ──────────────

#[test]
fn the_seatbelt_profile_writes_the_probe_home_and_work_and_shows_the_install_root_read_only() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let readable = vec![format!("{}/.nvm", s(&run.user_home))];
    // As the profile quotes them: a Windows path's `\` doubled (`sbpl_string`).
    let sb = |p: &Path| s(p).replace('\\', "\\\\");
    let (home, work, root) = (sb(&run.home), sb(&run.work), sb(&run.root));
    let (state, user) = (sb(&run.state_dir), sb(&run.user_home));
    let inputs = seatbelt_inputs(&run, readable, vec![], &[], Some("/var/folders/ab/xyz/T/"));
    let profile = crate::services::agent_fence::sandbox_exec_profile(&inputs);

    // Writes are denied first; the grants are the probe home, the work folder
    // and the shared temp dirs, never the install root.
    let deny_all = profile.find("(deny file-write*)\n").expect("blanket write denial");
    let allows: Vec<&str> = profile.lines().filter(|l| l.starts_with("(allow file-read* file-write*") || l.starts_with("(allow file-write*")).collect();
    assert!(!allows.is_empty());
    for line in &allows {
        let granted = line.contains(&home) || line.contains(&work) || line.contains("/dev/") || line.contains("/tmp");
        assert!(granted, "an allowed write outside the probe home, work and temp: {line}");
        assert!(!line.contains(&root) && !line.contains(&state) || line.contains(&home) || line.contains(&work), "{line}");
    }
    assert!(allows.iter().any(|l| l.contains(&format!("\"{home}\""))));
    assert!(allows.iter().any(|l| l.contains(&format!("\"{work}\""))));

    // The state dir and the user's home are hidden; the three paths come back
    // after the denials, the install root for reading only.
    let hide_state = profile.find(&format!("(deny file-read* file-write* (subpath \"{state}\"))")).expect("state hidden");
    assert!(profile.contains(&format!("(deny file-read* (subpath \"{user}\"))")));
    let show_root = profile.rfind(&format!("(allow file-read* (subpath \"{root}\"))")).expect("root shown");
    let show_home = profile.rfind(&format!("(allow file-read* file-write* (subpath \"{home}\"))")).expect("home allowed");
    assert!(deny_all < show_root && hide_state < show_root && hide_state < show_home, "restored after the state is hidden");
    assert!(!profile.contains(&format!("(allow file-read* file-write* (subpath \"{root}\"))")), "the root is never writable");
    // Of the app's own commands only Claude's `security` shim is shown.
    let shims = run.state_dir.join("bin");
    let show_shim = profile.rfind(&format!("(allow file-read* (subpath \"{}\"))", sb(&shims.join("probe")))).expect("shim shown");
    assert!(hide_state < show_shim && !profile.contains(&format!("(subpath \"{}\")", sb(&shims))));
    // Another scope's home is not named anywhere, so it stays under the state denial.
    assert!(!profile.contains("scope-a"));
    // The user's own $TMPDIR is hidden and the toolchain stays readable.
    assert!(profile.contains("(subpath \"/var/folders/ab/xyz/T\")"), "{profile}");
    assert!(profile.contains(&format!("(allow file-read* (subpath \"{user}/.nvm\"))")), "{profile}");
    // Gap 175: the probe writes the shared `/tmp`, never the ssh folder in it.
    crate::services::agent_fence::seatbelt_tests::assert_ssh_masters_are_out_of_reach(&inputs);
    // Gap 196: nor the default tmux server's folder.
    crate::services::agent_fence::seatbelt_tests::assert_tmux_sockets_are_out_of_reach(&inputs);
}

// ── reaping a fenced probe (Unix) ───────────────────────────────────────

/// The probe's leader is the fence (bubblewrap, or the `sh` that execs it) and
/// the CLI is its grandchild. `reap_child_subtree` from the leader's pid must
/// take the grandchild too, as the warm-up's timeout and `kill_on_drop` need.
#[cfg(target_os = "linux")]
#[test]
fn reaping_from_the_leader_pid_takes_the_whole_subtree_below_it() {
    use std::os::unix::process::CommandExt;
    let dir = tempfile::tempdir().unwrap();
    let pidfile = dir.path().join("grandchild.pid");
    let mut leader = Command::new("sh");
    leader
        .arg("-c")
        .arg(format!("sleep 60 & echo $! > '{}'; wait", pidfile.display()))
        .process_group(0)
        .stdin(std::process::Stdio::null());
    let mut child = leader.spawn().unwrap();
    let grandchild: u32 = loop {
        if let Some(pid) = std::fs::read_to_string(&pidfile).ok().and_then(|t| t.trim().parse().ok()) {
            break pid;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    };
    let alive = |pid: u32| {
        // A zombie awaiting its reaper is dead for this purpose.
        std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .ok()
            .and_then(|t| t.rsplit(')').next().map(|rest| !rest.trim_start().starts_with('Z')))
            .unwrap_or(false)
    };
    assert!(alive(grandchild));
    crate::terminal::reap_child_subtree(child.id(), crate::terminal::ReapMode::Immediate);
    let _ = child.kill();
    let _ = child.wait();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while alive(grandchild) && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(!alive(grandchild), "the grandchild outlived its leader's reap");
}

// ── a real fence (Linux, where bubblewrap can nest) ─────────────────────

/// Run `script` with `sh -c` through [`wrap_probe`] in a temp state dir, the
/// way a probe is: `HOME` is the probe home. `None`, with the reason printed,
/// where the fence cannot start here: no bubblewrap, or this test already runs
/// inside a fence that forbids a nested one (an agent tab does).
#[cfg(target_os = "linux")]
fn fenced_probe_sh(script: impl FnOnce(&ProbeRun) -> String) -> Option<String> {
    if !crate::services::agent_fence::bwrap_available() {
        eprintln!("skipped: bubblewrap cannot start a sandbox here (missing, or this test runs inside one)");
        return None;
    }
    // Not under /tmp: the fence's own /tmp is a tmpfs that would hide the dirs.
    let Ok(dir) = tempfile::Builder::new().prefix("probe-fence-").tempdir_in("/var/tmp") else {
        eprintln!("skipped: /var/tmp is not writable");
        return None;
    };
    let run = run_in(dir.path());
    std::fs::write(run.root.join("marker"), "install").unwrap();
    let mut sh = Command::new("sh");
    sh.arg("-c").arg(script(&run)).env("HOME", &run.home).env("PROBE_TEST_VAR", "kept").current_dir(&run.work);
    let out = match wrap_probe(sh, &run).and_then(|mut c| c.output().map_err(|e| e.to_string())) {
        Ok(out) => out,
        Err(e) => {
            eprintln!("skipped: the probe fence did not start: {e}");
            return None;
        }
    };
    let stderr = String::from_utf8_lossy(&out.stderr);
    if stderr.contains("bwrap:") {
        eprintln!("skipped: bubblewrap could not run nested here: {stderr}");
        return None;
    }
    Some(format!(
        "home-ok={} work-ok={} root-planted={}\n{}{stderr}",
        run.home.join("ok").is_file(),
        run.work.join("ok").is_file(),
        run.root.join("planted").exists(),
        String::from_utf8_lossy(&out.stdout),
    ))
}

#[cfg(target_os = "linux")]
#[test]
fn a_fenced_probe_writes_its_home_and_work_reads_the_install_root_and_sees_nothing_else() {
    let script = |run: &ProbeRun| {
        format!(
            "touch \"$HOME/ok\"; touch '{work}/ok'; cat '{root}/marker'; \
             touch '{root}/planted' 2>/dev/null && echo root-written; \
             touch '{user}/x' 2>/dev/null && echo user-home-written; \
             touch '{state}/planted' 2>/dev/null && echo state-written; \
             cat '{state}/settings.json' 2>/dev/null && echo settings-read; \
             ls '{state}/agent-homes' 2>/dev/null; \
             echo \"var=$PROBE_TEST_VAR home=$HOME\"; true",
            work = run.work.display(),
            root = run.root.display(),
            user = run.user_home.display(),
            state = run.state_dir.display(),
        )
    };
    let Some(out) = fenced_probe_sh(script) else { return };
    assert!(out.starts_with("home-ok=true work-ok=true root-planted=false"), "{out}");
    assert!(out.contains("install"), "the install root is readable: {out}");
    for bad in ["root-written", "user-home-written", "state-written", "settings-read", "scope-a"] {
        assert!(!out.contains(bad), "{bad} in {out}");
    }
    // Only the probe home is listed under the masked agent-homes.
    assert!(out.contains("probe.cli"), "{out}");
    assert!(out.contains("var=kept home=") && out.contains("probe.cli"), "the probe's environment is kept: {out}");
}
