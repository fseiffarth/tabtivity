use super::*;
use std::collections::HashMap;

/// Elevation takes both programs from the resolver, by absolute path, and
/// refuses when either is missing rather than handing pkexec a bare name.
#[test]
fn elevated_argv_never_falls_back_to_a_bare_name() {
    let root = if cfg!(windows) { Path::new(r"C:\sys") } else { Path::new("/sys-bin") };
    let argv = elevated_argv("kill", |bin: &str| Some(root.join(bin))).unwrap();
    assert_eq!(argv, [root.join("pkexec"), root.join("kill")]);
    assert_eq!(elevated_argv("kill", |bin: &str| (bin != "pkexec").then(|| root.join(bin))).unwrap_err(), "pkexec");
    assert_eq!(elevated_argv("kill", |bin: &str| (bin != "kill").then(|| root.join(bin))).unwrap_err(), "kill");
}

fn env<'a>(values: &'a [(&str, &str)]) -> impl FnMut(&str) -> Option<String> + 'a {
    let map = values.iter().copied().collect::<HashMap<_, _>>();
    move |key| map.get(key).map(|value| (*value).to_string())
}

#[test]
fn windows_home_prefers_userprofile() {
    let home = home_dir_for(
        OsKind::Windows,
        env(&[
            ("USERPROFILE", r"C:\Users\alice"),
            ("HOMEDRIVE", "D:"),
            ("HOMEPATH", r"\Users\bob"),
        ]),
    );
    assert_eq!(home, PathBuf::from(r"C:\Users\alice"));
}

#[test]
fn windows_home_uses_homedrive_and_homepath() {
    let home = home_dir_for(
        OsKind::Windows,
        env(&[("HOMEDRIVE", "D:"), ("HOMEPATH", r"\Users\bob")]),
    );
    assert_eq!(home, PathBuf::from(r"D:\Users\bob"));
}

#[test]
fn windows_home_has_stable_fallback() {
    let home = home_dir_for(OsKind::Windows, env(&[]));
    assert_eq!(home, PathBuf::from(r"C:\Users\Default"));
}

#[test]
fn unix_home_uses_home() {
    let home = home_dir_for(OsKind::Unix, env(&[("HOME", "/home/alice")]));
    assert_eq!(home, PathBuf::from("/home/alice"));
}

#[test]
fn unix_home_falls_back_to_root() {
    let home = home_dir_for(OsKind::Unix, env(&[]));
    assert_eq!(home, PathBuf::from("/root"));
}

#[test]
fn path_finder_is_where_on_windows_which_elsewhere() {
    assert_eq!(path_finder(OsKind::Windows), "where");
    assert_eq!(path_finder(OsKind::Macos), "which");
    assert_eq!(path_finder(OsKind::Unix), "which");
}

/// The install tree's launcher dirs (`agent_install::bin_dirs`) are never
/// on the host PATH: an installer that left a `git` there would otherwise
/// run at the app's next `git` (gap 1's class). They lead only an agent's.
#[test]
fn the_install_tree_is_on_the_agent_path_only() {
    let state = crate::storage::state_dir();
    let install = crate::services::agent_install::bin_dirs_in(&state);
    let host = extra_path_dirs();
    assert!(install.iter().all(|dir| !host.contains(dir)), "{host:?}");
    let host_path = effective_path().unwrap_or_default();
    assert!(std::env::split_paths(&host_path).all(|dir| !install.contains(&dir)));
    // The agent PATH: the shims first, then every install dir that exists.
    let agent: Vec<PathBuf> = std::env::split_paths(&agent_launch_path().unwrap_or_default()).collect();
    assert_eq!(agent.first(), Some(&crate::services::agent_bin::bin_dir()));
    for (at, dir) in crate::services::agent_install::bin_dirs().iter().enumerate() {
        assert_eq!(agent.get(at + 1), Some(dir));
    }
}

/// Only an agent CLI's own name is looked up in the install tree: a planted
/// `git` there is not what a host lookup finds, the CLI is.
#[test]
fn only_an_agent_name_resolves_into_the_install_tree() {
    let install = tempfile::tempdir().unwrap();
    let host = tempfile::tempdir().unwrap();
    for name in ["git", "claude"] {
        fs::write(install.path().join(name), "").unwrap();
    }
    fs::write(host.path().join("git"), "").unwrap();
    let host_dirs = [host.path().to_path_buf()];
    let install_dirs = || vec![install.path().to_path_buf()];
    let resolve = |bin: &str| {
        let dirs = with_install_dirs_if(is_agent_cli_name(bin), install_dirs, &host_dirs);
        resolve_executable_in_dirs(OsKind::Unix, &dirs, bin, None, &|p| p.is_file())
    };
    assert_eq!(resolve("git"), Some(host.path().join("git")));
    assert_eq!(resolve("claude"), Some(install.path().join("claude")));
    assert_eq!(resolve("sh"), None);
    // Not even read for a name that is no agent's.
    let dirs = with_install_dirs_if(false, || panic!("read for a host tool"), &host_dirs);
    assert_eq!(dirs, host_dirs);
}

/// An app started from its own agent tab inherits the agent PATH; the host
/// PATH drops every dir inside the install tree from it.
#[test]
fn the_inherited_path_loses_the_install_tree() {
    let root = Path::new("/state").join("agents").join("install");
    let dirs = [root.join(".local").join("bin"), PathBuf::from("/usr/bin"), root.join("npm").join("bin"), PathBuf::from("/state/bin")];
    assert_eq!(without_install_tree(dirs, &root), [PathBuf::from("/usr/bin"), PathBuf::from("/state/bin")]);
}

#[test]
fn agent_cli_names_take_a_windows_launcher_extension() {
    assert!(is_agent_cli_name("claude"));
    assert!(is_agent_cli_name("claude.exe"));
    assert!(is_agent_cli_name("codex.CMD"));
    assert!(!is_agent_cli_name("git"));
    assert!(!is_agent_cli_name("git.exe"));
    assert!(!is_agent_cli_name("claude.sh"));
    assert!(!is_agent_cli_name(""));
}

#[test]
fn resolve_in_dirs_finds_extensionless_match() {
    let dirs = vec![
        PathBuf::from("/opt/bin"),
        PathBuf::from("/home/a/.local/bin"),
    ];
    let present = PathBuf::from("/home/a/.local/bin/vibe");
    let found = resolve_in_dirs(&dirs, "vibe", &[], &|p| p == present);
    assert_eq!(found, Some(present));
}

#[test]
fn resolve_in_dirs_expands_windows_extensions_in_order() {
    let dirs = vec![PathBuf::from(r"C:\Users\a\.local\bin")];
    // Build the expected path via `join` (as `resolve_in_dirs` does) so the
    // separator is correct on every OS: a hardcoded backslash literal only
    // equals `dir.join(..)` on Windows, so it failed on the Linux CI runner.
    let present = dirs[0].join("vibe.exe");
    let found = resolve_in_dirs(&dirs, "vibe", &["exe", "cmd", "bat"], &|p| p == present);
    assert_eq!(found, Some(present));
}

#[test]
fn resolve_in_dirs_prefers_a_windows_extension_over_the_bare_shim_script() {
    let dirs = vec![PathBuf::from("npm")];
    let bare = dirs[0].join("codex");
    let cmd = dirs[0].join("codex.cmd");
    let found = resolve_in_dirs(&dirs, "codex", &["exe", "cmd"], &|p| p == bare || p == cmd);
    assert_eq!(found, Some(cmd));
}

#[test]
fn verbatim_prefixes_are_stripped_only_where_the_plain_spelling_works() {
    assert_eq!(strip_verbatim_prefix(r"\\?\C:\Users\a").as_deref(), Some(r"C:\Users\a"));
    assert_eq!(strip_verbatim_prefix(r"\\?\UNC\srv\share\x").as_deref(), Some(r"\\srv\share\x"));
    assert_eq!(strip_verbatim_prefix(r"C:\Users\a"), None);
    assert_eq!(strip_verbatim_prefix(r"\\?\GLOBALROOT\Device"), None);
    let long = format!(r"\\?\C:\{}", r"dir\".repeat(80));
    assert_eq!(strip_verbatim_prefix(&long), None);
}

#[test]
fn resolve_in_dirs_returns_none_when_absent() {
    let dirs = vec![PathBuf::from("/opt/bin")];
    let found = resolve_in_dirs(&dirs, "nope", &["exe"], &|_| false);
    assert_eq!(found, None);
}

#[test]
fn path_lookup_keeps_search_order_and_skips_what_is_not_a_file() {
    let tmp = tempfile::tempdir().unwrap();
    let (missing, folder, first, second) = (
        tmp.path().join("missing"),
        tmp.path().join("folder"),
        tmp.path().join("first"),
        tmp.path().join("second"),
    );
    // A directory that merely has the binary's name doesn't count.
    fs::create_dir_all(folder.join("tool")).unwrap();
    for dir in [&first, &second] {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("tool"), "").unwrap();
    }
    let lookup = PathLookup::over(vec![missing, folder, first.clone(), second], None);
    assert_eq!(lookup.resolve("tool"), Some(first.join("tool")));
    assert_eq!(lookup.resolve("nope"), None);
    assert!(lookup.exists(&first.join("tool")));
    assert!(!lookup.exists(&first.join("nope")));
}

#[test]
fn path_lookup_stats_only_what_a_listing_holds() {
    const PATHEXT: &str = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";
    let tmp = tempfile::tempdir().unwrap();
    let dirs: Vec<PathBuf> = (0..40).map(|i| tmp.path().join(i.to_string())).collect();
    for dir in &dirs {
        fs::create_dir_all(dir).unwrap();
    }
    let installed = dirs[39].join("claude.cmd");
    fs::write(&installed, "").unwrap();
    let bins: Vec<String> =
        std::iter::once("claude".to_string()).chain((0..29).map(|i| format!("cli{i}"))).collect();

    let stats = std::cell::Cell::new(0);
    let is_file = |path: &Path| {
        stats.set(stats.get() + 1);
        path == installed
    };
    // What one registry list cost before: 29 misses over every candidate.
    for bin in &bins {
        resolve_executable_in_dirs(OsKind::Windows, &dirs, bin, Some(OsStr::new(PATHEXT)), &is_file);
    }
    assert!(stats.get() > 29 * 40 * 12, "stats: {}", stats.get());

    stats.set(0);
    let lookup = PathLookup::over(dirs.clone(), Some(PATHEXT.into()));
    let found: Vec<_> = bins.iter().filter_map(|bin| lookup.resolve_for(OsKind::Windows, bin, &is_file)).collect();
    assert_eq!(found, std::slice::from_ref(&installed));
    assert_eq!(stats.get(), 1);
}

#[test]
fn path_lookup_matches_a_name_in_any_case() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(tmp.path().join("TOOL.CMD"), "").unwrap();
    let lookup = PathLookup::over(vec![tmp.path().to_path_buf()], Some(".EXE;.CMD".into()));
    // Windows' stat ignores case; the listing must not be stricter than it.
    let want = tmp.path().join("tool.cmd");
    assert_eq!(lookup.resolve_for(OsKind::Windows, "tool", &|path| path == want), Some(want));
}

#[test]
fn path_lookup_leaves_a_cwd_relative_candidate_to_the_stat() {
    let lookup = PathLookup::over(vec![PathBuf::new()], None);
    let found = lookup.resolve_for(OsKind::Unix, "tool", &|path| path == Path::new("tool"));
    assert_eq!(found, Some(PathBuf::from("tool")));
}

#[cfg(unix)]
#[test]
fn path_lookup_stats_in_a_directory_it_cannot_list() {
    use std::os::unix::fs::PermissionsExt;

    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("search-only");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("tool"), "").unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o111)).unwrap();
    let found = PathLookup::over(vec![dir.clone()], None).resolve("tool");
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(found, Some(dir.join("tool")));
}

#[test]
fn parse_node_version_reads_node_and_nvm_spellings() {
    assert_eq!(parse_node_version("v22.22.1\n"), Some((22, 22, 1)));
    assert_eq!(parse_node_version("24.19.0"), Some((24, 19, 0)));
    assert_eq!(parse_node_version("24"), Some((24, 0, 0)));
    assert_eq!(parse_node_version("lts/*"), None);
    assert_eq!(parse_node_version("node"), None);
}

#[test]
fn nvm_default_alias_resolution() {
    let installed: Vec<String> = ["v20.11.0", "v22.22.2", "v24.9.0", "v24.19.0"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let aliases = |name: &str| match name {
        "lts/*" => Some("lts/jod".to_string()),
        "lts/jod" => Some("v22.22.2".to_string()),
        _ => None,
    };
    let pick = |default: Option<&str>| resolve_nvm_version(default, &aliases, &installed);
    // A major prefix takes the newest install of that line (numerically).
    assert_eq!(pick(Some("24")).as_deref(), Some("v24.19.0"));
    assert_eq!(pick(Some("v20.11.0")).as_deref(), Some("v20.11.0"));
    // Aliases chain through nvm's alias files.
    assert_eq!(pick(Some("lts/*")).as_deref(), Some("v22.22.2"));
    // No alias, or one naming nothing installed → the newest install.
    assert_eq!(pick(None).as_deref(), Some("v24.19.0"));
    assert_eq!(pick(Some("node")).as_deref(), Some("v24.19.0"));
    assert_eq!(pick(Some("18")).as_deref(), Some("v24.19.0"));
    // `system` means the OS Node: nvm contributes nothing.
    assert_eq!(pick(Some("system")), None);
    assert_eq!(resolve_nvm_version(None, &aliases, &[]), None);
}

/// 2442y: the version managers a Finder-launched app cannot see, each at
/// its default home or the one its variable names.
#[test]
fn version_manager_dirs_follow_each_managers_home() {
    let home = Path::new("/Users/alice");
    let none = version_manager_dirs(home, &|_| None);
    for rel in [
        ".volta/bin",
        ".bun/bin",
        "Library/pnpm",
        "Library/Application Support/fnm/aliases/default/bin",
        ".local/share/fnm/aliases/default/bin",
        ".fnm/aliases/default/bin",
        ".local/share/mise/shims",
        ".asdf/shims",
        ".pyenv/shims",
        ".rbenv/shims",
    ] {
        let want = rel.split('/').fold(home.to_path_buf(), |p, c| p.join(c));
        assert!(none.contains(&want), "{rel}: {none:?}");
    }
    let set = |name: &str| match name {
        "VOLTA_HOME" => Some(std::ffi::OsString::from("/v")),
        "FNM_DIR" => Some(std::ffi::OsString::from("/f")),
        "PYENV_ROOT" => Some(std::ffi::OsString::from("/py")),
        "ASDF_DATA_DIR" => Some(std::ffi::OsString::new()),
        _ => None,
    };
    let custom = version_manager_dirs(home, &set);
    assert!(custom.contains(&Path::new("/v").join("bin")));
    assert!(custom.contains(&Path::new("/py").join("shims")));
    assert!(custom.contains(&Path::new("/f").join("aliases").join("default").join("bin")));
    assert!(!custom.iter().any(|d| d.starts_with(home.join(".fnm"))), "FNM_DIR replaces the defaults");
    // An empty variable is the default, not the current directory.
    assert!(custom.contains(&home.join(".asdf").join("shims")));
}

#[test]
fn supplemental_paths_cover_all_supported_os_families() {
    let home = Path::new("/home/alice");
    let unix = supplemental_path_dirs_for(OsKind::Unix, home, None, None, None);
    assert!(unix.contains(&home.join(".local/bin")));
    assert!(unix.contains(&home.join(".cargo/bin")));
    assert!(unix.contains(&home.join(".opencode/bin")));
    assert!(unix.contains(&home.join(".openclaw/bin")));

    let mac = supplemental_path_dirs_for(OsKind::Macos, home, None, None, None);
    assert!(mac.contains(&PathBuf::from("/opt/homebrew/bin")));
    assert!(mac.contains(&PathBuf::from("/Library/TeX/texbin")));
    assert!(mac.contains(&home.join(".docker").join("bin")));
    assert!(mac.contains(&home.join(".orbstack").join("bin")));
    assert!(mac.contains(&PathBuf::from("/Applications/Docker.app/Contents/Resources/bin")));
    assert!(mac.contains(&PathBuf::from(MACOS_OLLAMA_CLI_DIR)));
    assert!(!unix.contains(&PathBuf::from(MACOS_OLLAMA_CLI_DIR)));
    // The container dirs are the Mac's alone: Linux keeps its list unchanged.
    assert!(!unix.contains(&home.join(".docker").join("bin")));
    assert!(!unix.contains(&home.join(".orbstack").join("bin")));

    let windows = supplemental_path_dirs_for(
        OsKind::Windows,
        Path::new(r"C:\Users\alice"),
        Some(OsStr::new(r"C:\Users\alice\AppData\Local")),
        Some(OsStr::new(r"C:\Users\alice\AppData\Roaming")),
        Some(OsStr::new(r"C:\Program Files")),
    );
    assert!(windows
        .iter()
        .any(|path| path.ends_with(Path::new("Microsoft/WindowsApps"))));
    assert!(windows.iter().any(|path| path.ends_with(Path::new("npm"))));
    assert!(windows
        .iter()
        .any(|path| path.ends_with(Path::new("Programs/Ollama"))));
    assert!(windows
        .iter()
        .any(|path| path.ends_with(Path::new("Programs/MiKTeX/miktex/bin/x64"))));
    assert!(windows
        .iter()
        .any(|path| path.ends_with(Path::new("Programs/OpenAI/Codex/bin"))));
    assert!(windows.iter().any(|path| {
        path.starts_with(r"C:\Program Files")
            && path.ends_with(Path::new("MiKTeX/miktex/bin/x64"))
    }));
    assert!(windows.iter().any(|path| path.ends_with(Path::new("Microsoft/WinGet/Links"))));
    assert!(windows.iter().any(|path| path.ends_with(Path::new("Docker/Docker/resources/bin"))));
    assert!(windows.iter().any(|path| path.ends_with(Path::new("OpenVPN/bin"))));
}

#[test]
fn winget_node_is_searched_after_path_on_windows_only() {
    let pf = OsStr::new(r"C:\Program Files");
    assert_eq!(
        fallback_path_dirs_for(OsKind::Windows, Some(pf)),
        vec![PathBuf::from(pf).join("nodejs")]
    );
    assert!(fallback_path_dirs_for(OsKind::Windows, None).is_empty());
    assert!(fallback_path_dirs_for(OsKind::Macos, Some(pf)).is_empty());
    assert!(fallback_path_dirs_for(OsKind::Unix, Some(pf)).is_empty());
    // Never ahead of PATH: a version manager's Node keeps winning.
    let ahead = supplemental_path_dirs_for(OsKind::Windows, Path::new(r"C:\Users\alice"), None, None, Some(pf));
    assert!(!ahead.iter().any(|d| d.ends_with("nodejs")));
}

#[test]
fn windows_resolution_honors_pathext() {
    let dir = PathBuf::from("tools");
    for (ext, expected) in [
        ("EXE", "fmt.exe"),
        ("CMD", "fmt.cmd"),
        ("BAT", "fmt.bat"),
        ("PS1", "fmt.ps1"),
    ] {
        let present = dir.join(expected);
        let pathext = format!(".{ext}");
        let found = resolve_executable_in_dirs(
            OsKind::Windows,
            std::slice::from_ref(&dir),
            "fmt",
            Some(OsStr::new(&pathext)),
            &|path| path == present,
        );
        assert_eq!(found, Some(present));
    }
    let script = dir.join("fmt.ps1");
    let found = resolve_executable_in_dirs(
        OsKind::Windows,
        std::slice::from_ref(&dir),
        "fmt",
        Some(OsStr::new(".EXE;.CMD")),
        &|path| path == script,
    );
    assert_eq!(found, Some(script));
}

#[test]
fn windows_scripts_dispatch_through_their_interpreters() {
    let cmd = command_for_program_for(OsKind::Windows, Path::new(r"C:\tools\fmt.cmd"));
    assert_eq!(cmd.get_program(), "cmd.exe");
    assert!(cmd
        .get_args()
        .any(|arg| arg == OsStr::new(r"C:\tools\fmt.cmd")));

    let ps = command_for_program_for(OsKind::Windows, Path::new(r"C:\tools\fmt.ps1"));
    assert_eq!(ps.get_program(), "powershell.exe");
    assert!(ps
        .get_args()
        .any(|arg| arg == OsStr::new(r"C:\tools\fmt.ps1")));

    let exe = command_for_program_for(OsKind::Windows, Path::new(r"C:\tools\fmt.exe"));
    assert_eq!(exe.get_program(), OsStr::new(r"C:\tools\fmt.exe"));
}

/// `command_for_program` sets the child's `PATH`, which would make a bare
/// name a `fork` of the whole app: the name is resolved first.
#[cfg(unix)]
#[test]
fn a_bare_program_is_resolved_before_its_path_is_set() {
    let cmd = command_for_program(Path::new("sh"));
    assert!(Path::new(cmd.get_program()).is_absolute(), "{:?}", cmd.get_program());
    assert_eq!(Path::new(cmd.get_program()).file_name(), Some(OsStr::new("sh")));
    let kept = command_for_program(Path::new("/no/such/dir/tool"));
    assert_eq!(kept.get_program(), OsStr::new("/no/such/dir/tool"));
}

#[cfg(unix)]
#[test]
fn spawn_reaped_then_reports_the_exit_to_the_callback() {
    for (bin, want) in [("true", true), ("false", false)] {
        let (tx, rx) = std::sync::mpsc::channel();
        let pid = spawn_reaped_then(Command::new(bin), move |ok| {
            let _ = tx.send(ok);
        })
        .expect("spawn");
        assert!(pid > 0);
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(10)), Ok(want), "{bin}");
    }
}

/// `ssh` runs a config's `Match exec` in a child of its own: a deadline
/// that killed `ssh` alone would leave that child running, and the
/// child's open pipe would hold the readers. The whole group goes.
#[cfg(target_os = "linux")]
#[test]
fn output_within_kills_the_childs_own_children_at_the_deadline() {
    let dir = tempfile::tempdir().unwrap();
    let pid_file = dir.path().join("pid");
    let mut hung = Command::new("sh");
    hung.arg("-c").arg(format!("sleep 300 & echo $! > '{}'; wait", pid_file.display()));
    let started = std::time::Instant::now();
    let error = output_within(hung, std::time::Duration::from_millis(300)).expect_err("deadline");
    assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
    assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
    let pid: u32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
    // Dead: gone from the table, or a zombie (`Z`) or dying (`X`) task
    // waiting for its new parent. A loaded CI runner (the whole suite
    // in parallel) can take seconds to schedule the killed task's exit,
    // so the wait is generous; a live state is reported on failure.
    let state = |pid: u32| {
        std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .ok()
            .and_then(|stat| stat.rsplit(") ").next().and_then(|rest| rest.chars().next()))
    };
    let gone = |pid: u32| state(pid).is_none_or(|s| matches!(s, 'Z' | 'X' | 'x'));
    let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while !gone(pid) && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert!(gone(pid), "the backgrounded sleep {pid} outlived the deadline (state {:?})", state(pid));
}

/// A bare name is spawned by the path `execvp` would pick, so the
/// standard library can `posix_spawn` it instead of forking the whole app
/// (`command_on_path`); the child still sees the bare name as `argv[0]`.
#[cfg(target_os = "linux")]
#[test]
fn command_no_window_spawns_a_bare_name_by_its_path() {
    let mut cmd = command_no_window("sh");
    assert!(Path::new(cmd.get_program()).is_absolute(), "{:?}", cmd.get_program());
    assert_eq!(Path::new(cmd.get_program()).file_stem(), Some(OsStr::new("sh")));
    let out = cmd.args(["-c", "cat /proc/$$/cmdline"]).output().expect("sh");
    assert!(out.stdout.starts_with(b"sh\0-c\0"), "{:?}", String::from_utf8_lossy(&out.stdout));
}

/// `execvp`'s answer, or none: first executable regular file wins; a
/// non-executable file, a directory, a name with a separator and a PATH
/// with a relative entry (cwd-dependent) all leave the lookup to the child.
#[cfg(unix)]
#[test]
fn program_on_path_answers_what_execvp_would_run() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let (plain, dirs, exec) = (root.path().join("plain"), root.path().join("dirs"), root.path().join("exec"));
    for dir in [&plain, &dirs, &exec] {
        fs::create_dir(dir).unwrap();
    }
    fs::write(plain.join("tool"), "").unwrap();
    fs::create_dir(dirs.join("tool")).unwrap();
    fs::write(exec.join("tool"), "").unwrap();
    fs::set_permissions(exec.join("tool"), fs::Permissions::from_mode(0o755)).unwrap();
    let path = std::env::join_paths([&plain, &dirs, &exec]).unwrap();
    assert_eq!(program_on_path(OsStr::new("tool"), &path), Some(exec.join("tool")));
    assert_eq!(program_on_path(OsStr::new("missing"), &path), None);
    assert_eq!(program_on_path(OsStr::new("exec/tool"), &path), None);
    assert_eq!(program_on_path(OsStr::new(""), &path), None);
    let relative = std::env::join_paths([PathBuf::from("bin"), exec.clone()]).unwrap();
    assert_eq!(program_on_path(OsStr::new("tool"), &relative), None);
}

/// `setpriv` arms the death signal and then execs the program, so the
/// child is armed once its name is the program's: a thread that ended
/// before that would leave nothing to signal.
#[cfg(target_os = "linux")]
pub(crate) fn wait_until_armed(child: &std::process::Child, comm: &str) {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while std::fs::read_to_string(format!("/proc/{}/comm", child.id())).is_ok_and(|name| name.trim() != comm) {
        assert!(std::time::Instant::now() < until, "the wrapper never exec'd {comm}");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

/// A missing program is still the spawn's `NotFound`, not a `setpriv`
/// exit status; one that is there is wrapped.
#[cfg(target_os = "linux")]
#[test]
fn die_with_parent_wraps_only_a_program_that_is_there() {
    if spawn_wrapper("setpriv").is_none() {
        eprintln!("skipped: no setpriv");
        return;
    }
    for missing in ["no-such-binary-for-this-test", "/no/such/dir/tool"] {
        let mut kept = die_with_parent(Command::new(missing));
        assert_eq!(kept.get_program(), OsStr::new(missing));
        assert_eq!(kept.spawn().expect_err("spawn").kind(), std::io::ErrorKind::NotFound);
    }
    let wrapped = die_with_parent(Command::new("sh"));
    assert_eq!(Path::new(wrapped.get_program()).file_name(), Some(OsStr::new("setpriv")));
}

/// The death signal still holds without `pre_exec`: a child started
/// through `die_with_parent` is killed once its spawning thread is gone.
#[cfg(target_os = "linux")]
#[test]
fn a_die_with_parent_child_dies_with_its_spawning_thread() {
    if spawn_wrapper("setpriv").is_none() {
        eprintln!("skipped: no setpriv");
        return;
    }
    let mut child = std::thread::spawn(|| {
        let mut cmd = Command::new("sleep");
        cmd.arg("30").env("DIE_WITH_PARENT_PROBE", "1");
        let child = die_with_parent(cmd).spawn().unwrap();
        wait_until_armed(&child, "sleep");
        child
    })
    .join()
    .unwrap();
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            use std::os::unix::process::ExitStatusExt;
            assert_eq!(status.signal(), Some(libc::SIGKILL), "{status:?}");
            return;
        }
        assert!(std::time::Instant::now() < until, "the child outlived its spawning thread");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

/// Source scan: a `pre_exec` hook makes `Command::spawn` `fork` the whole
/// app, which on a multi-GB process stalls every other thread (the window
/// included) for up to seconds per spawn (`command_on_path`). App-process
/// code spawns without one; the allowed files run in a small process of
/// their own or say where they do it why they still need it. A pty
/// slave's `spawn_command` is one too (`portable-pty` runs a hook in it):
/// `terminal::pty_child` is the one way to start a program in a pty.
#[test]
fn no_pre_exec_in_app_process_code() {
    const PRE_EXEC_ALLOWED: &[&str] = &[
        // The shell-tab shim is its own small process.
        "agent_shim.rs",
    ];
    const SPAWN_COMMAND_ALLOWED: &[&str] = &["pty_child.rs"];
    let (mut pre_exec, mut spawn_command) = (Vec::new(), Vec::new());
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut todo = vec![manifest.join("src"), manifest.join("..").join("src-core").join("src")];
    while let Some(dir) = todo.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().and_then(OsStr::to_str).unwrap_or_default().to_string();
            if path.is_dir() {
                if name != "tests" {
                    todo.push(path);
                }
                continue;
            }
            if !name.ends_with(".rs") || name == "tests.rs" {
                continue;
            }
            let text = fs::read_to_string(&path).unwrap();
            // Production code only: stop at the file's test module.
            let body = text.split("#[cfg(test)]").next().unwrap_or_default();
            let body = body.split("#[cfg(all(test").next().unwrap_or_default();
            if body.contains(".pre_exec(") && !PRE_EXEC_ALLOWED.contains(&name.as_str()) {
                pre_exec.push(path.display().to_string());
            }
            if body.contains(".spawn_command(") && !SPAWN_COMMAND_ALLOWED.contains(&name.as_str()) {
                spawn_command.push(path.display().to_string());
            }
        }
    }
    assert!(pre_exec.is_empty(), "pre_exec in app-process code (forks the whole app): {pre_exec:?}");
    assert!(spawn_command.is_empty(), "a pty spawn outside terminal::pty_child (forks the whole app): {spawn_command:?}");
}

/// A process that leaves the group and keeps a pipe open cannot hold a
/// call whose child has already answered.
#[cfg(target_os = "linux")]
#[test]
fn output_within_does_not_wait_on_a_pipe_a_runaway_holds() {
    let mut quick = Command::new("sh");
    quick.args(["-c", "printf out; setsid sleep 6 & exit 0"]);
    let started = std::time::Instant::now();
    let out = output_within(quick, std::time::Duration::from_secs(10)).expect("output");
    assert!(out.status.success());
    assert_eq!(out.stdout, b"out", "what came before the grace is kept");
    assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
}

#[cfg(unix)]
#[test]
fn fire_and_forget_children_are_reaped() {
    let mut cmd = command_no_window("sh");
    cmd.args(["-c", "exit 0"]);
    let pid = spawn_reaped(cmd).expect("spawn");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while std::time::Instant::now() < deadline {
        let result =
            unsafe { libc::waitpid(pid as libc::pid_t, std::ptr::null_mut(), libc::WNOHANG) };
        if result == -1 {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    panic!("background waiter did not reap pid {pid}");
}

#[test]
fn cross_device_is_recognized_by_kind_on_every_os() {
    let e = std::io::Error::from(std::io::ErrorKind::CrossesDevices);
    assert!(is_cross_device(&e));
    let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    assert!(!is_cross_device(&denied));
}

#[cfg(unix)]
#[test]
fn cross_device_raw_codes_on_unix() {
    // EXDEV.
    assert!(is_cross_device(&std::io::Error::from_raw_os_error(18)));
    // EEXIST — the code Windows uses for ERROR_NOT_SAME_DEVICE. Treating it as
    // cross-device here would copy over an existing destination.
    assert!(!is_cross_device(&std::io::Error::from_raw_os_error(17)));
    // ENOTEMPTY / EACCES.
    assert!(!is_cross_device(&std::io::Error::from_raw_os_error(39)));
    assert!(!is_cross_device(&std::io::Error::from_raw_os_error(13)));
}

#[cfg(windows)]
#[test]
fn cross_device_raw_codes_on_windows() {
    let not_same_device = std::io::Error::from_raw_os_error(17);
    assert!(is_cross_device(&not_same_device));
    // Checks std's own mapping on the windows-latest job.
    assert_eq!(not_same_device.kind(), std::io::ErrorKind::CrossesDevices);
    // ERROR_SHARING_VIOLATION: a file inside is open — must surface.
    assert!(!is_cross_device(&std::io::Error::from_raw_os_error(32)));
}

#[test]
fn resolve_offpath_binary_ignores_qualified_names() {
    // A name carrying a path separator is already explicit — leave it alone.
    assert_eq!(resolve_offpath_binary("/usr/bin/vibe"), None);
    assert_eq!(resolve_offpath_binary(r"C:\tools\vibe.exe"), None);
    assert_eq!(resolve_offpath_binary(""), None);
}

/// #861: a helper planted in a user-writable dir listed first never wins
/// over the trusted system copy, and a qualified name is not looked up.
#[test]
fn a_planted_user_helper_never_shadows_the_system_copy() {
    let tmp = tempfile::tempdir().unwrap();
    let user = tmp.path().join("home/.local/bin");
    let system = tmp.path().join("usr/bin");
    for dir in [&user, &system] {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("git"), "#!/bin/sh\n").unwrap();
    }
    let trusted = |p: &Path| p.starts_with(&system) && p.is_file();
    let dirs = [user.clone(), system.clone()];
    assert_eq!(first_trusted_in(&dirs, "git", &trusted), Some(system.join("git")));
    assert_eq!(first_trusted_in(&dirs, "bwrap", &trusted), None);
    assert_eq!(first_trusted_in(&dirs, "../usr/bin/git", &trusted), None);
    assert_eq!(first_trusted_in(&dirs, "", &trusted), None);
}

#[test]
fn windows_helpers_are_looked_up_in_the_admin_dirs_in_order() {
    let pf = Path::new(r"C:\Program Files");
    let sys = Path::new(r"C:\Windows").join("System32");
    assert_eq!(
        windows_system_bin_dirs(Some(OsStr::new(r"C:\Program Files")), Some(OsStr::new(r"C:\Windows"))),
        vec![
            pf.join("Git").join("cmd"),
            pf.join("Git").join("bin"),
            sys.join("OpenSSH"),
            sys.join("WindowsPowerShell").join("v1.0"),
            sys.clone(),
        ]
    );
    // An unset or empty variable drops its dirs; it never means "here".
    assert_eq!(windows_system_bin_dirs(None, Some(OsStr::new(""))), Vec::<PathBuf>::new());
    assert_eq!(windows_system_bin_dirs(Some(OsStr::new("")), Some(OsStr::new(r"C:\Windows"))).len(), 3);
}

/// NixOS: `pkexec` elevates only as its setuid wrapper, so the wrappers
/// are looked in before the system profile's plain store copy.
#[cfg(unix)]
#[test]
fn nixos_setuid_wrappers_come_before_the_system_profile() {
    let at = |dir: &str| SYSTEM_BIN_DIRS.iter().position(|d| *d == dir).unwrap();
    assert!(at("/run/wrappers/bin") < at("/run/current-system/sw/bin"));
}

#[cfg(unix)]
#[test]
fn helpers_come_from_root_owned_system_dirs_only() {
    use std::os::unix::fs::MetadataExt;
    // Not a helper: left to the ordinary PATH lookup.
    assert_eq!(helper_program(OsStr::new("claude")), None);
    assert_eq!(helper_program(OsStr::new("/usr/bin/git")), None);
    // A file this (non-root) user owns is never trusted, wherever it sits.
    let tmp = tempfile::tempdir().unwrap();
    let planted = tmp.path().join("git");
    std::fs::write(&planted, "#!/bin/sh\n").unwrap();
    if std::fs::metadata(&planted).unwrap().uid() != 0 {
        assert!(!root_owned_file(&planted));
    }
    // Whatever the host has: a hit is under a system dir, never home, and
    // the spawned program is that absolute path.
    for bin in TRUSTED_HELPERS.iter().chain(&["bwrap"]) {
        if let Some(found) = system_executable(bin) {
            assert!(SYSTEM_BIN_DIRS.iter().any(|d| found.starts_with(d)), "{found:?}");
            assert!(!found.starts_with(home_dir()), "{found:?}");
            if TRUSTED_HELPERS.contains(bin) {
                assert_eq!(command_no_window(bin).get_program(), found.as_os_str());
            }
        }
    }
}

#[test]
fn app_home_for_honors_override() {
    let dir = app_home_for(|key| {
        (key == crate::app_env!("HOME")).then(|| concat!("/tmp/", crate::app_slug!(), "-sandbox").to_string())
    });
    assert_eq!(dir, PathBuf::from(concat!("/tmp/", crate::app_slug!(), "-sandbox")));
}

/// The leaf this machine's home tree has: the current name, or the old
/// one where an install made before the rename still keeps its tree there
/// (the resolution rule itself is tested on a temp home below).
fn home_tree_leaf() -> String {
    let tree = app_home_in(&crate::brand::PAIR, |_| None, &home_dir());
    let leaf = tree.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    assert!(leaf == crate::brand::HOME_DIR_NAME || leaf == crate::brand::LEGACY_HOME_DIR_NAME, "{tree:?}");
    leaf
}

#[test]
fn app_home_for_ignores_empty_override() {
    // An empty override means unset, same as the state dir's rule.
    let dir = app_home_for(|key| (key == crate::app_env!("HOME")).then(String::new));
    assert_eq!(dir, home_dir().join(home_tree_leaf()));
}

/// A fresh machine gets the tree under the current name; an install made
/// under the old name keeps its tree where it is (moving the user's
/// projects is a step only the user starts); once both exist the current
/// one wins unless it holds no file and the old one does; and the old
/// variable still redirects it.
#[test]
fn the_home_tree_is_the_current_name_unless_only_the_old_one_exists() {
    let pair = crate::brand::PAIR;
    let home = tempfile::tempdir().unwrap();
    let current = home.path().join(crate::brand::HOME_DIR_NAME);
    assert_eq!(app_home_in(&pair, |_| None, home.path()), current);
    if !pair.renamed() {
        return;
    }
    let old = home.path().join(crate::brand::LEGACY_HOME_DIR_NAME);
    std::fs::create_dir(&old).unwrap();
    assert_eq!(app_home_in(&pair, |_| None, home.path()), old);
    std::fs::create_dir(&current).unwrap();
    assert_eq!(app_home_in(&pair, |_| None, home.path()), current);
    // A fileless current tree (a stray `mkdir`, an empty `root/`, a box
    // farm's symlink) loses to an old tree with the user's files in it.
    std::fs::create_dir_all(old.join("projects").join("p")).unwrap();
    std::fs::write(old.join("projects").join("p").join("notes.md"), "x").unwrap();
    std::fs::create_dir_all(current.join("root")).unwrap();
    std::fs::create_dir_all(current.join("boxes")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(old.join("projects").join("p").join("notes.md"), current.join("boxes").join("p")).unwrap();
    assert_eq!(app_home_in(&pair, |_| None, home.path()), old);
    // One real file in it and the current tree wins again.
    std::fs::write(current.join("root").join("todo.txt"), "x").unwrap();
    assert_eq!(app_home_in(&pair, |_| None, home.path()), current);
    let old_var = crate::brand::LEGACY.env_name("HOME");
    assert_eq!(
        app_home_in(&pair, |key| (key == old_var).then(|| "/elsewhere".to_string()), home.path()),
        PathBuf::from("/elsewhere")
    );
}

#[test]
fn boxes_root_ends_with_boxes_under_app() {
    let dir = boxes_root();
    let last = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    assert_eq!(last, "boxes", "boxes_root must end in 'boxes': {dir:?}");
    let parent = dir
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("");
    assert_eq!(parent, home_tree_leaf(), "boxes_root sits in the home tree");
}

#[test]
fn archive_root_ends_with_archive_under_app() {
    let dir = archive_root();
    let last = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    assert_eq!(
        last, "archive",
        "archive_root must end in 'archive': {dir:?}"
    );
    let parent = dir
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("");
    assert_eq!(parent, home_tree_leaf(), "archive_root sits in the home tree");
}

/// A Node install the way Homebrew and the nodejs.org package lay it out.
fn fake_node(prefix: &Path, major: u32) -> PathBuf {
    let bin = prefix.join("bin");
    let include = prefix.join("include").join("node");
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir_all(&include).unwrap();
    fs::write(bin.join("node"), "").unwrap();
    let header = format!("#ifndef V\n#define NODE_MAJOR_VERSION {major}\n#define NODE_MINOR_VERSION 1\n");
    fs::write(include.join("node_version.h"), header).unwrap();
    bin
}

#[test]
fn a_mac_prefers_nvm_only_over_an_older_system_node() {
    let tmp = tempfile::tempdir().unwrap();
    let system = [fake_node(&tmp.path().join("usr-local"), 22)];
    let nvm = |version: &str| Some(tmp.path().join(version).join("bin"));
    let pick = |os, version: &str| newer_nvm_bin(os, nvm(version), &system);

    assert_eq!(pick(OsKind::Macos, "v24.19.0"), nvm("v24.19.0"));
    assert_eq!(pick(OsKind::Macos, "v22.9.0"), None);
    assert_eq!(pick(OsKind::Macos, "v18.20.0"), None);
    assert_eq!(pick(OsKind::Unix, "v24.19.0"), None);
    assert_eq!(pick(OsKind::Windows, "v24.19.0"), None);
    // No system Node, or one whose version cannot be read: the order stays.
    let bare = tmp.path().join("bare").join("bin");
    fs::create_dir_all(&bare).unwrap();
    assert_eq!(newer_nvm_bin(OsKind::Macos, nvm("v24.19.0"), std::slice::from_ref(&bare)), None);
    fs::write(bare.join("node"), "").unwrap();
    assert_eq!(newer_nvm_bin(OsKind::Macos, nvm("v24.19.0"), &[bare]), None);
}

/// Homebrew's `bin/node` is a link into the Cellar, where the header is.
#[cfg(unix)]
#[test]
fn a_linked_node_reports_the_version_of_its_target() {
    let tmp = tempfile::tempdir().unwrap();
    let cellar = fake_node(&tmp.path().join("Cellar").join("node@22").join("22.1.0"), 22);
    let linked = tmp.path().join("opt").join("bin");
    fs::create_dir_all(&linked).unwrap();
    std::os::unix::fs::symlink(cellar.join("node"), linked.join("node")).unwrap();
    assert_eq!(node_major_in(&[linked]), Some(22));
}

#[test]
fn the_preferred_node_goes_ahead_of_the_fixed_mac_dirs_only() {
    let user = PathBuf::from("user-bin");
    let brew = PathBuf::from(MACOS_EXTRA_DIRS[0]);
    let nvm = PathBuf::from("nvm-bin");
    let before = vec![user.clone(), brew.clone(), nvm.clone()];
    let after = vec![user.clone(), nvm.clone(), brew.clone()];
    assert_eq!(ahead_of_mac_dirs(before.clone(), &nvm), after);

    // Lookups: only the Node toolchain moves.
    let look = |bin: &str| with_node_preference(bin, before.clone(), || Some(nvm.clone()));
    for bin in NODE_TOOL_NAMES {
        assert_eq!(look(bin), after, "{bin}");
    }
    for bin in ["codex", "claude", "git", "prettier"] {
        assert_eq!(look(bin), before, "{bin}");
    }
    assert_eq!(with_node_preference("node", before.clone(), || None), before);
    // Without the Mac's dirs (Linux) nothing moves.
    let linux = vec![user, nvm.clone(), PathBuf::from("usr-bin")];
    assert_eq!(ahead_of_mac_dirs(linux.clone(), &nvm), linux);
}
