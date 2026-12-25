use super::*;

fn os(s: &str) -> OsString {
    OsString::from(s)
}

/// A run in a temp state dir: `<state>/agents/install` as the root, a home
/// beside it, a run temp dir inside the root.
fn run_in(dir: &Path) -> InstallRun {
    let state = dir.join("state");
    let root = crate::services::agent_install::install_root_in(&state);
    let tmp = root.join(TMP_DIR).join("run-test");
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::create_dir_all(state.join("sessions")).unwrap();
    std::fs::write(state.join("settings.json"), "{}").unwrap();
    let home = dir.join("home");
    std::fs::create_dir_all(&home).unwrap();
    InstallRun { root, tmp, path: os("/usr/bin:/bin"), state_dir: state, home }
}

// ── environment ─────────────────────────────────────────────────────────

#[test]
fn only_the_allowlisted_host_variables_reach_an_installer() {
    let host = |name: &str| -> Option<OsString> {
        Some(os(match name {
            "LANG" => "de_DE.UTF-8",
            "LC_ALL" => "C",
            "TERM" => "xterm",
            "https_proxy" => "http://proxy:3128",
            "NO_PROXY" => "localhost",
            "SSL_CERT_FILE" => "/etc/ssl/ca.pem",
            "NVM_DIR" => "/home/u/.nvm",
            // A set variable that is empty is no variable.
            "TZ" => "",
            "GITHUB_TOKEN" | "NPM_TOKEN" | "OPENAI_API_KEY" | "SSH_AUTH_SOCK" | "AWS_SECRET_ACCESS_KEY" | "HOME" | "PATH" => {
                "secret"
            }
            _ => return None,
        }))
    };
    let env = install_env_allowlist(host);
    let names: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(names, ["LANG", "LC_ALL", "TERM", "https_proxy", "NO_PROXY", "SSL_CERT_FILE", "NVM_DIR"]);
    assert!(env.iter().all(|(_, v)| v != "secret"));
    assert_eq!(install_env_allowlist(|_| None), vec![]);
}

#[test]
fn the_run_environment_is_the_allowlist_plus_the_install_home_path_and_tmpdir() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let host = |name: &str| (name == "LANG" || name == "AWS_PROFILE" || name == "HOME").then(|| os("x"));
    let env: std::collections::BTreeMap<_, _> = command_env(&run, host).into_iter().collect();
    assert_eq!(env.get(&os("LANG")), Some(&os("x")));
    // The host's HOME and AWS_PROFILE never pass: HOME is the install root.
    assert_eq!(env.get(&os("HOME")), Some(&run.root.clone().into_os_string()));
    assert!(!env.contains_key(&os("AWS_PROFILE")));
    assert_eq!(env.get(&os("PATH")), Some(&run.path));
    assert_eq!(env.get(&os("TMPDIR")), Some(&run.tmp.clone().into_os_string()));
    assert_eq!(
        env.get(&os("NPM_CONFIG_PREFIX")),
        Some(&run.root.join("npm").into_os_string())
    );
}

/// macOS's `mktemp` ignores `$TMPDIR` without a template, and the folder it
/// uses instead is hidden from the run: the shim leads the PATH, alone.
#[cfg(unix)]
#[test]
fn a_bare_mktemp_of_a_macos_run_lands_in_the_runs_temp_dir() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let shims = run.tmp.join(SHIM_DIR);
    crate::services::agent_bin::install_mktemp_shim(&shims).unwrap();
    let names: Vec<_> = std::fs::read_dir(&shims).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, [os("mktemp")], "no CLI shim comes along");

    let extra = mktemp_shim_env(&run);
    let path = extra.iter().find(|(k, _)| *k == "PATH").unwrap().1.clone();
    assert_eq!(std::env::split_paths(&path).collect::<Vec<_>>(), [shims, "/usr/bin".into(), "/bin".into()]);

    let mut sh = Command::new("/bin/sh");
    sh.args(["-c", "mktemp && mktemp -d && mktemp -t vendor"]).env_clear().envs(command_env(&run, |_| None)).envs(extra);
    let out = sh.output().unwrap();
    assert!(out.status.success(), "{out:?}");
    let made = String::from_utf8(out.stdout).unwrap();
    assert_eq!(made.lines().count(), 3, "{made}");
    for path in made.lines().map(Path::new) {
        assert!(path.exists() && path.parent() == Some(run.tmp.as_path()), "{}", path.display());
    }
}

/// The same through the real profile, for the installs' runs and the runtimes'.
/// Under the crate dir: `$TMPDIR` is what the profile hides.
#[cfg(target_os = "macos")]
#[test]
fn a_bare_mktemp_works_in_a_real_fenced_run() {
    let dir = tempfile::Builder::new().prefix(".ift").tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
    let mut run = run_in(dir.path());
    let tmp = RunTmp::create(&run.root).unwrap();
    run.tmp = tmp.path().to_path_buf();
    let mut sh = Command::new("sh");
    sh.args(["-c", "f=$(mktemp) && echo x > \"$f\" && d=$(mktemp -d) && touch \"$d/y\" && echo \"$f\""]);
    let out = wrap(sh, &run).unwrap().output().unwrap();
    assert!(out.status.success(), "{out:?}");
    let made = String::from_utf8(out.stdout).unwrap();
    assert_eq!(Path::new(made.trim()).parent(), Some(run.tmp.as_path()), "{made}");
}

// ── the refusal ─────────────────────────────────────────────────────────

#[test]
fn a_missing_fence_is_refused_with_the_sentinel_and_a_way_to_fix_it() {
    let linux = unavailable_message_for("bubblewrap", Some("sudo apt install bubblewrap"), false);
    assert!(linux.starts_with(INSTALL_FENCE_UNAVAILABLE), "{linux}");
    assert!(linux.contains("nothing was installed") && linux.contains("`sudo apt install bubblewrap`"), "{linux}");
    let other = unavailable_message_for("bubblewrap", None, false);
    assert!(other.contains("package manager"), "{other}");
    let mac = unavailable_message_for("sandbox-exec", None, true);
    assert!(mac.starts_with(INSTALL_FENCE_UNAVAILABLE) && !mac.contains("package manager"), "{mac}");
    // The app-named marker, never a bare literal.
    assert!(INSTALL_FENCE_UNAVAILABLE.ends_with("INSTALL_FENCE_UNAVAILABLE"));
}

// ── bubblewrap argv (Linux shape, checked everywhere) ───────────────────

fn index_of(argv: &[String], needle: &[&str]) -> Option<usize> {
    argv.windows(needle.len()).position(|w| w.iter().map(String::as_str).eq(needle.iter().copied()))
}

#[test]
fn the_install_root_is_bound_after_the_state_mask_and_nothing_else_of_the_state_or_home_is() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let root = run.root.to_string_lossy().into_owned();
    let state = run.state_dir.to_string_lossy().into_owned();
    let home = run.home.to_string_lossy().into_owned();
    let argv = bwrap_argv(&run, "sh", &["-c".into(), "true".into()], &["/opt/node".into()], vec![], &[]);

    // The home is an empty tmpfs, the state dir another, the root bound after it.
    assert!(index_of(&argv, &["--tmpfs", &home]).is_some(), "{argv:?}");
    let mask = index_of(&argv, &["--tmpfs", &state]).expect("state mask");
    let bind = argv.windows(3).rposition(|w| w == ["--bind", &root, &root]).expect("root bind");
    assert!(bind > mask, "the root is bound after the state mask: {argv:?}");

    // Every read-write bind is the install root; nothing else of the state dir
    // or the home is bound read-write, and nothing of the state dir read-only
    // but the private files /dev/null covers (no diagnostic logs).
    for (i, word) in argv.iter().enumerate() {
        if word == "--bind" || word == "--bind-try" {
            assert_eq!(argv[i + 2], root, "only the install root is writable: {argv:?}");
        }
        if word == "--ro-bind" && argv[i + 1] != "/dev/null" && argv[i + 1] != "/" {
            let dst = Path::new(&argv[i + 2]);
            assert!(
                !dst.starts_with(&run.state_dir) && !dst.starts_with(&run.home) || argv[i + 2] == "/opt/node",
                "{argv:?}"
            );
        }
    }
    // The state mask hides the settings file of the temp state dir too.
    assert!(!argv.iter().any(|a| a.ends_with("crash.log")));
    // The toolchain hop is shown read-only, the working dir is the root.
    assert!(index_of(&argv, &["--ro-bind-try", "/opt/node", "/opt/node"]).is_some());
    assert!(index_of(&argv, &["--chdir", &root]).is_some());
    assert!(argv.contains(&"--unshare-pid".to_string()) && argv.contains(&"--die-with-parent".to_string()));
    // The command comes last, after the separator.
    assert_eq!(&argv[argv.len() - 4..], ["--", "sh", "-c", "true"]);
    // No network namespace is unshared: installers download.
    assert!(!argv.iter().any(|a| a == "--unshare-net" || a == "--unshare-all"));
}

#[test]
fn a_cargo_credential_file_and_a_locked_project_are_masked_after_the_toolchain_binds() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let creds = dir.path().join("credentials.toml");
    std::fs::write(&creds, "token").unwrap();
    let locked = dir.path().join("locked-project");
    let argv = bwrap_argv(
        &run,
        "sh",
        &[],
        &[],
        vec![creds.to_string_lossy().into_owned()],
        std::slice::from_ref(&locked),
    );
    let creds = creds.to_string_lossy().into_owned();
    let hidden = index_of(&argv, &["--ro-bind", "/dev/null", &creds]).expect("credentials masked");
    assert!(hidden < argv.iter().position(|a| a == "--").unwrap());
    assert!(index_of(&argv, &["--tmpfs", &locked.to_string_lossy()]).is_some());
}

#[cfg(unix)]
#[test]
fn the_launcher_hands_bwrap_the_seccomp_filter_behind_landlock_when_there_is_one() {
    let filter = Path::new("/state/agent-fence-seccomp.bpf");
    let argv = vec!["--bind".to_string(), "/r".into(), "/r".into(), "--".into(), "sh".into()];
    let (cmd, args) = launcher("/usr/bin/bwrap", None, filter, argv.clone());
    assert_eq!(cmd, "/bin/sh");
    assert_eq!(args[0], "-c");
    assert_eq!(&args[2..6], ["/usr/bin/bwrap", "/state/agent-fence-seccomp.bpf", "--seccomp", "9"]);
    assert_eq!(&args[6..], &argv[..]);
    // Where this kernel has the scope, its step stands in front of bwrap.
    let (_, args) = launcher("/usr/bin/bwrap", Some("/app/helper".into()), filter, argv);
    assert_eq!(&args[2..7], ["/app/helper", "/state/agent-fence-seccomp.bpf", "--fence-scope", "/usr/bin/bwrap", "--seccomp"]);
}

// ── the Seatbelt profile (macOS shape, checked everywhere) ──────────────

fn profile_of(run: &InstallRun) -> String {
    let readable = vec![format!("{}/.nvm", run.home.to_string_lossy())];
    let inputs = seatbelt_inputs(run, readable, vec![], &[], Some("/var/folders/ab/xyz/T/"));
    crate::services::agent_fence::sandbox_exec_profile(&inputs)
}

#[test]
fn the_seatbelt_profile_writes_only_the_install_root_and_hides_the_home_and_state() {
    let dir = tempfile::tempdir().unwrap();
    let run = run_in(dir.path());
    let profile = profile_of(&run);
    // As the profile quotes them: a Windows path's `\` doubled (`sbpl_string`).
    let sb = |p: &Path| p.to_string_lossy().replace('\\', "\\\\");
    let (root, tmp, home, state) = (sb(&run.root), sb(&run.tmp), sb(&run.home), sb(&run.state_dir));

    // Writes are denied everywhere first.
    let deny_all = profile.find("(deny file-write*)\n").expect("blanket write denial");
    // The only path granted writes is the root (its run dir is inside it);
    // no root, writable support path or /tmp rule precedes the denial's allows.
    let allows: Vec<&str> = profile
        .lines()
        .filter(|l| l.starts_with("(allow file-write*") || l.starts_with("(allow file-read* file-write*"))
        .collect();
    assert!(!allows.is_empty());
    for line in &allows {
        let granted = line.contains(&root) || line.contains(&tmp) || line.contains("/dev/");
        assert!(granted, "an allowed write outside the root and the run dir: {line}");
        assert!(!line.contains("/tmp\"") && !line.contains("/private/tmp"), "{line}");
    }
    assert!(allows.iter().any(|l| l.contains(&format!("\"{root}\""))), "{allows:?}");
    // The home is denied for reads, the state dir hidden, the root shown last.
    assert!(profile.contains(&format!("(deny file-read* (subpath \"{home}\"))")), "{profile}");
    assert!(profile.contains(&format!("(deny file-read* file-write* (subpath \"{state}\"))")), "{profile}");
    let hide_state = profile.find(&format!("(deny file-read* file-write* (subpath \"{state}\"))")).unwrap();
    let show_root = profile.rfind(&format!("(allow file-read* file-write* (subpath \"{root}\"))")).unwrap();
    assert!(deny_all < show_root && hide_state < show_root, "the root is allowed after the state is hidden");
    // The user's own $TMPDIR is hidden; the toolchain stays readable.
    assert!(profile.contains("(subpath \"/var/folders/ab/xyz/T\")"), "{profile}");
    assert!(profile.contains(&format!("(allow file-read* (subpath \"{home}/.nvm\"))")), "{profile}");
    // Gap 175: no ssh master socket either.
    crate::services::agent_fence::seatbelt_tests::assert_ssh_masters_are_out_of_reach(&seatbelt_inputs(&run, vec![], vec![], &[], None));
}

// ── the run's temp dir ──────────────────────────────────────────────────

#[test]
fn a_run_temp_dir_is_inside_the_root_and_gone_when_the_guard_drops() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("install");
    let path = {
        let tmp = RunTmp::create(&root).unwrap();
        assert!(tmp.path().starts_with(root.join(TMP_DIR)) && tmp.path().is_dir());
        std::fs::write(tmp.path().join("download.part"), b"x").unwrap();
        let second = RunTmp::create(&root).unwrap();
        assert_ne!(tmp.path(), second.path(), "one dir per run");
        tmp.path().to_path_buf()
    };
    assert!(!path.exists(), "removed with its contents when the run ended");
    assert!(root.join(TMP_DIR).is_dir(), "the parent stays for the next run");
}

#[test]
fn a_temp_dir_a_dead_app_left_behind_is_swept_but_a_fresh_one_is_not() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().join(TMP_DIR);
    std::fs::create_dir_all(parent.join("run-old")).unwrap();
    std::fs::create_dir_all(parent.join("run-new")).unwrap();
    // Everything is younger than a day: nothing goes.
    sweep_stale(&parent, std::time::Duration::from_secs(24 * 3600));
    assert!(parent.join("run-old").is_dir() && parent.join("run-new").is_dir());
    // With a zero limit both are older than it.
    std::thread::sleep(std::time::Duration::from_millis(20));
    sweep_stale(&parent, std::time::Duration::ZERO);
    assert!(!parent.join("run-old").exists() && !parent.join("run-new").exists());
}

// ── what an installer left in the root is data, not a path to follow ────

/// An installer can replace `<root>/.tmp` with a link to somewhere else (the
/// user's home). The app-side sweep and the next run's temp dir must unlink
/// it, never walk it and delete the folders it points at.
#[cfg(unix)]
#[test]
fn a_tmp_parent_an_installer_turned_into_a_link_is_never_swept_through() {
    let dir = tempfile::tempdir().unwrap();
    let victim = dir.path().join("victim");
    std::fs::create_dir_all(victim.join("run-precious")).unwrap();
    std::fs::create_dir_all(victim.join("documents")).unwrap();
    let root = dir.path().join("install");
    std::fs::create_dir_all(&root).unwrap();
    std::os::unix::fs::symlink(&victim, root.join(TMP_DIR)).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));

    // A zero limit makes every folder "old": through the link they would all go.
    sweep_stale(&root.join(TMP_DIR), std::time::Duration::ZERO);
    assert!(victim.join("run-precious").is_dir() && victim.join("documents").is_dir());

    let tmp = RunTmp::create(&root).unwrap();
    assert!(victim.join("run-precious").is_dir() && victim.join("documents").is_dir());
    let parent = std::fs::symlink_metadata(root.join(TMP_DIR)).unwrap();
    assert!(parent.file_type().is_dir(), "the link was replaced by a real folder");
    assert!(tmp.path().starts_with(root.join(TMP_DIR)));
    assert_eq!(std::fs::read_dir(&victim).unwrap().count(), 2, "nothing was created through the link either");
}

/// Only a run's own `run-*` folders are the sweep's to remove.
#[test]
fn the_sweep_removes_run_folders_only() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().join(TMP_DIR);
    std::fs::create_dir_all(parent.join("run-old")).unwrap();
    std::fs::create_dir_all(parent.join("keep-me")).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    sweep_stale(&parent, std::time::Duration::ZERO);
    assert!(!parent.join("run-old").exists());
    assert!(parent.join("keep-me").is_dir());
}

/// A link planted in the install root by an earlier installer must not make the
/// next run's fence show the folder it points at: the toolchain hops come from
/// the host's own copies of the programs.
#[cfg(unix)]
#[test]
fn a_planted_program_in_the_root_does_not_choose_what_the_next_run_can_read() {
    let dir = tempfile::tempdir().unwrap();
    let mut run = run_in(dir.path());
    let private_dir = run.home.join(".ssh");
    std::fs::create_dir_all(&private_dir).unwrap();
    std::fs::write(private_dir.join("id"), "key").unwrap();
    let planted = run.root.join(".local").join("bin");
    std::fs::create_dir_all(&planted).unwrap();
    std::os::unix::fs::symlink(private_dir.join("id"), planted.join("curl")).unwrap();
    run.path = std::env::join_paths([planted.clone(), PathBuf::from("/usr/bin"), PathBuf::from("/bin")]).unwrap();

    let shown = installer_read_only(&run, "sh");
    assert!(
        shown.iter().all(|path| !Path::new(path).starts_with(&private_dir)),
        "the planted link made {private_dir:?} readable: {shown:?}"
    );
}

#[test]
fn an_installers_own_output_cannot_carry_the_refusal_marker() {
    let said = format!("building…\n{INSTALL_FENCE_UNAVAILABLE} Install sandbox: nothing was installed.");
    let clean = defang(&said);
    assert!(!clean.contains(INSTALL_FENCE_UNAVAILABLE), "{clean}");
    assert!(clean.contains("building…"));
    // The real refusal is built after, never through it.
    assert!(unavailable_message_for("bubblewrap", None, false).starts_with(INSTALL_FENCE_UNAVAILABLE));
}

// ── a real fence (Linux, where bubblewrap can nest) ─────────────────────

/// Run `script` with `sh -c` through [`wrap`] in a temp state dir and home;
/// `None`, with the reason printed, where the fence cannot start here: no
/// bubblewrap, or this test already runs inside a fence that forbids a nested
/// one (an agent tab does). The text is what the run printed, led by what the
/// host side then found on disk.
#[cfg(target_os = "linux")]
fn fenced_sh(script: impl FnOnce(&InstallRun) -> String) -> Option<String> {
    if !crate::services::agent_fence::bwrap_available() {
        eprintln!("skipped: bubblewrap cannot start a sandbox here (missing, or this test runs inside one)");
        return None;
    }
    // Not under /tmp: the fence's own /tmp is a tmpfs that would hide the dirs.
    let Ok(dir) = tempfile::Builder::new().prefix("install-fence-").tempdir_in("/var/tmp") else {
        eprintln!("skipped: /var/tmp is not writable");
        return None;
    };
    let run = run_in(dir.path());
    let mut sh = Command::new("sh");
    sh.arg("-c").arg(script(&run));
    let out = match wrap(sh, &run).and_then(|mut c| c.output().map_err(|e| e.to_string())) {
        Ok(out) => out,
        Err(e) => {
            eprintln!("skipped: the install fence did not start: {e}");
            return None;
        }
    };
    let stderr = String::from_utf8_lossy(&out.stderr);
    if stderr.contains("bwrap:") {
        eprintln!("skipped: bubblewrap could not run nested here: {stderr}");
        return None;
    }
    Some(format!(
        "ok={} home-x={} planted={}\n{}{stderr}",
        run.root.join("ok").is_file(),
        run.home.join("x").exists(),
        run.state_dir.join("planted").exists(),
        String::from_utf8_lossy(&out.stdout),
    ))
}

#[cfg(target_os = "linux")]
#[test]
fn a_fenced_installer_writes_its_home_and_its_tmp_and_nothing_else() {
    let script = |run: &InstallRun| {
        format!(
            "touch \"$HOME/ok\"; touch '{home}/x' 2>/dev/null; touch '{state}/planted' 2>/dev/null; \
             cat '{state}/settings.json' 2>/dev/null && echo state-read; \
             touch \"$TMPDIR/dl\" && echo tmp-written; true",
            home = run.home.display(),
            state = run.state_dir.display(),
        )
    };
    let Some(summary) = fenced_sh(script) else { return };
    assert!(summary.starts_with("ok=true home-x=false planted=false"), "{summary}");
    assert!(summary.contains("tmp-written") && !summary.contains("state-read"), "{summary}");
}

#[cfg(target_os = "linux")]
#[test]
fn a_fenced_installer_sees_only_the_allowlisted_environment() {
    let Some(summary) = fenced_sh(|_| "env | cut -d= -f1 | sort | tr '\\n' ' '".to_string()) else { return };
    let mut allowed: std::collections::HashSet<String> = [
        "HOME", "NPM_CONFIG_PREFIX", "BUN_INSTALL", "UV_TOOL_DIR", "UV_TOOL_BIN_DIR", "PIP_USER", "PYTHONUSERBASE",
        "PATH", "TMPDIR", "PWD", "OLDPWD", "SHLVL", "_",
    ]
    .into_iter()
    .map(str::to_string)
    .collect();
    allowed.extend(install_env_allowlist(|_| Some(os("x"))).into_iter().map(|(k, _)| k));
    let printed = summary.lines().nth(1).unwrap_or_default();
    for name in printed.split_whitespace() {
        assert!(allowed.contains(name), "`{name}` reached the installer: {summary}");
    }
}
