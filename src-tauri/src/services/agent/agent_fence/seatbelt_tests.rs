//! The macOS Seatbelt profile (2442n, 2442w): pure rendering checks that run
//! on every OS, then `cfg(target_os = "macos")` checks that run the real
//! `sandbox-exec` on CI's macOS runner — a profile that does not parse would
//! start no agent on any Mac, and nobody can run one locally.

use super::*;

fn line_pos(profile: &str, needle: &str) -> usize {
    profile
        .lines()
        .position(|l| l == needle)
        .unwrap_or_else(|| panic!("missing: {needle}\n{profile}"))
}

/// The ssh control folder of this account in `/tmp`, both spellings.
fn tmp_control_dirs() -> [String; 2] {
    #[cfg(unix)]
    let uid = unsafe { libc::geteuid() };
    #[cfg(not(unix))]
    let uid = 0;
    let tmp = format!("/tmp/{}-ssh-{uid}", crate::app_slug!());
    let private = format!("/private{tmp}");
    [tmp, private]
}

/// Where the profile's closing ssh-folder rules start.
fn ssh_tail(lines: &[&str]) -> usize {
    let [tmp, private] = tmp_control_dirs();
    let first = |dir: &str| format!("(deny file-read* file-write* (subpath \"{dir}\"))");
    lines
        .iter()
        .position(|l| *l == first(&tmp) || *l == first(&private))
        .unwrap_or_else(|| panic!("the ssh folder is not denied\n{}", lines.join("\n")))
}

/// The profile's lines before its closing ssh-folder rules.
pub(super) fn before_ssh_tail(profile: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = profile.lines().collect();
    lines.truncate(ssh_tail(&lines));
    lines
}

/// Gap 175: whatever a builder puts in its inputs, nothing under the ssh
/// control folder is read, written, renamed, linked, connected to or bound.
/// Every builder's tests call this on their own profile.
pub(crate) fn assert_ssh_masters_are_out_of_reach(inputs: &SeatbeltInputs) {
    let profile = sandbox_exec_profile(inputs);
    let lines: Vec<&str> = profile.lines().collect();
    let tail = ssh_tail(&lines);
    for dir in tmp_control_dirs() {
        for rule in [
            format!("(deny file-read* file-write* (subpath \"{dir}\"))"),
            format!("(deny file-link (subpath \"{dir}\"))"),
            format!("(deny network-outbound (remote unix-socket (subpath \"{dir}\")))"),
            format!("(deny network-bind (local unix-socket (subpath \"{dir}\")))"),
        ] {
            assert!(lines[tail..].contains(&rule.as_str()), "missing after every allow: {rule}\n{profile}");
        }
    }
    // Nothing is allowed after it, so nothing reopens the folder.
    assert!(lines[tail..].iter().all(|l| l.starts_with("(deny ")), "{profile}");
}

fn own_uid() -> u32 {
    #[cfg(unix)]
    return unsafe { libc::getuid() };
    #[cfg(not(unix))]
    0
}

/// Gap 196: the same for the default tmux server's folder, whatever a builder
/// puts in its inputs. Every builder's tests call this on their own profile.
pub(crate) fn assert_tmux_sockets_are_out_of_reach(inputs: &SeatbeltInputs) {
    let profile = sandbox_exec_profile(inputs);
    let lines: Vec<&str> = profile.lines().collect();
    let last_allow = lines.iter().rposition(|l| l.starts_with("(allow")).unwrap();
    let uid = own_uid();
    let cased = [
        format!("(deny file-write* file-link (regex #\"^/[Tt][Mm][Pp]/[Tt][Mm][Uu][Xx]-{uid}\"))"),
        format!("(deny file-write* file-link (regex #\"^/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]/[Tt][Mm][Pp]/[Tt][Mm][Uu][Xx]-{uid}\"))"),
    ];
    let rules = [format!("/tmp/tmux-{uid}"), format!("/private/tmp/tmux-{uid}")].into_iter().flat_map(|dir| {
        [
            format!("(deny file-read* file-write* (subpath \"{dir}\"))"),
            format!("(deny file-link (subpath \"{dir}\"))"),
            format!("(deny network-outbound (remote unix-socket (subpath \"{dir}\")))"),
            format!("(deny network-bind (local unix-socket (subpath \"{dir}\")))"),
        ]
    });
    for rule in rules.chain(cased) {
        assert!(lines[last_allow..].contains(&rule.as_str()), "missing after every allow: {rule}\n{profile}");
    }
    for line in &lines {
        assert_eq!(line.matches('(').count(), line.matches(')').count(), "{line}");
    }
}

#[test]
fn a_tabs_and_a_one_shots_profile_keep_the_ssh_and_tmux_folders_out_of_reach() {
    let state = Path::new("/Users/a/Library/Application Support/app");
    let roots = [PathBuf::from("/tmp"), PathBuf::from("/private/tmp/p")];
    let user_tmp = Some("/var/folders/ab/xyz/T/".to_string());
    let private_tmp = Path::new("/var/folders/ab/xyz/T/app-tmp/k");
    // A tab: its planners' temp dirs, and roots that hold the folder.
    let mut tab = seatbelt_scope_inputs(
        "/Users/a".into(),
        state,
        &state.join("agent-homes").join("p"),
        &roots,
        seatbelt_temp_dirs(user_tmp.clone()),
        vec!["/tmp".into()],
        Vec::new(),
        Vec::new(),
    );
    tab.private_tmp = Some(private_tmp.to_string_lossy().into_owned());
    assert_ssh_masters_are_out_of_reach(&tab);
    assert_tmux_sockets_are_out_of_reach(&tab);
    add_canonical_spellings(&mut tab, &|_| None);
    assert_ssh_masters_are_out_of_reach(&tab);
    assert_tmux_sockets_are_out_of_reach(&tab);
    let one_shot = one_shot_seatbelt_inputs(
        "/Users/a",
        state,
        &roots,
        Vec::new(),
        Default::default(),
        Vec::new(),
        user_tmp,
        private_tmp,
    );
    assert_ssh_masters_are_out_of_reach(&one_shot);
    assert_tmux_sockets_are_out_of_reach(&one_shot);
    // Even a profile with nothing in it.
    assert_ssh_masters_are_out_of_reach(&SeatbeltInputs::default());
    assert_tmux_sockets_are_out_of_reach(&SeatbeltInputs::default());
}

/// Gap 196: every place a tmux client of the app looks for its server.
#[test]
fn the_tmux_places_follow_the_apps_own_environment() {
    let places = |dir: Option<&str>, tmux: Option<&str>| -> Vec<String> {
        seatbelt_hidden::tmux_places(dir, tmux, 501).iter().map(|p| p.to_string_lossy().into_owned()).collect()
    };
    assert_eq!(places(None, None), ["/tmp/tmux-501"]);
    // tmux uses the default folder where `$TMUX_TMPDIR` does not resolve.
    assert_eq!(places(Some("/opt/run/"), None), ["/tmp/tmux-501", "/opt/run/tmux-501"]);
    assert_eq!(places(Some(""), Some("")), ["/tmp/tmux-501"]);
    // The app started in a pane: `$TMUX` is `<socket>,<pid>,<session>`.
    assert_eq!(places(None, Some("/private/tmp/work.sock,42,0")), ["/tmp/tmux-501", "/private/tmp/work.sock"]);
    assert_eq!(places(None, Some("/tmp/tmux-501/default,42,0")), ["/tmp/tmux-501"]);
    // Nothing that would deny the whole disk.
    assert_eq!(places(Some("/"), Some("/,42,0")), ["/tmp/tmux-501"]);
    assert_eq!(places(Some("run"), Some("run,42,0")), ["/tmp/tmux-501"]);
}

/// A `$TMUX_TMPDIR` inside a project: the folders from the root down to it are
/// kept in place, and nothing outside what the profile grants needs a rule.
#[test]
fn a_tmux_folder_in_a_writable_place_cannot_be_renamed_with_a_folder_above_it() {
    let inputs = SeatbeltInputs { roots: vec!["/Users/a/p".into()], ..SeatbeltInputs::default() };
    let mut profile = String::new();
    let places = seatbelt_hidden::tmux_places(Some("/Users/a/p/x/run"), None, 501);
    seatbelt_hidden::deny_tmux_places(&mut profile, &inputs, &places);
    line_pos(&profile, "(deny file-read* file-write* (subpath \"/Users/a/p/x/run/tmux-501\"))");
    for dir in ["/Users/a/p", "/Users/a/p/x", "/Users/a/p/x/run"] {
        line_pos(&profile, &format!("(deny file-write* (literal \"{dir}\"))"));
    }
    for dir in ["/Users/a", "/Users", "/tmp", "/private/tmp", "/private"] {
        assert!(!profile.contains(&format!("(literal \"{dir}\")")), "{dir}\n{profile}");
    }
    // Under the shared `/tmp`, by the rule the ssh folder has.
    let mut profile = String::new();
    seatbelt_hidden::deny_tmux_places(&mut profile, &inputs, &seatbelt_hidden::tmux_places(Some("/tmp/x"), None, 501));
    for dir in ["/tmp/x", "/private/tmp/x"] {
        line_pos(&profile, &format!("(deny file-write* (literal \"{dir}\"))"));
    }
}

/// The fenced process's own tmux servers live in its private temp dir, short
/// enough for a socket path; what a one-shot and a probe are started with.
#[test]
fn a_fenced_process_gets_a_tmux_folder_of_its_own() {
    let user_tmp = "/var/folders/ab/cdefghijklmnopqrstuvwxyz0123gn/T/";
    let tmp = seatbelt_private_tmp(Some(user_tmp), Path::new("/stage"), "p");
    assert_eq!(seatbelt_temp_env(&tmp), [("TMPDIR", tmp.clone()), ("TMUX_TMPDIR", tmp.clone())]);
    // tmux resolves the folder first (`/private` in front); 104 with the NUL.
    assert!(format!("/private{}/tmux-501/default", tmp.display()).len() < 104, "{tmp:?}");
}

#[test]
fn every_folder_the_ssh_sockets_can_be_in_is_denied_with_no_folder_on_disk() {
    use crate::services::ssh_exec::possible_control_dirs_in;
    let base = tempfile::tempdir().unwrap();
    let state = base.path().join("state");
    let runtime = base.path().join("run");
    let dirs = possible_control_dirs_in(Some(&runtime), &state, 501);
    assert_eq!(dirs.len(), 3, "{dirs:?}");
    assert_eq!(dirs[0], PathBuf::from(format!("/tmp/{}-ssh-501", crate::app_slug!())));
    let mut profile = String::new();
    seatbelt_hidden::deny_folders(&mut profile, &dirs);
    for dir in &dirs {
        let rule = format!("(deny file-read* file-write* (subpath {}))", sbpl_string(&dir.to_string_lossy()));
        assert!(profile.contains(&rule), "{rule}\n{profile}");
    }
    assert!(!state.exists() && !runtime.exists(), "building a profile makes nothing");
    // A runtime dir set inside `/tmp` cannot be renamed with the folder in it;
    // `/tmp` is the system's and needs no rule.
    let mut under_tmp = String::new();
    seatbelt_hidden::deny_folders(&mut under_tmp, &possible_control_dirs_in(Some(Path::new("/tmp/xdg")), &state, 501)[2..]);
    if cfg!(unix) {
        for dir in ["/tmp/xdg", "/private/tmp/xdg"] {
            assert!(under_tmp.contains(&format!("(deny file-write* (literal \"{dir}\"))")), "{under_tmp}");
        }
    }
    profile.push_str(&under_tmp);
    assert!(!profile.contains("(literal \"/tmp\")") && !profile.contains("(literal \"/private/tmp\")"), "{profile}");
}

fn scope_fixture() -> SeatbeltInputs {
    SeatbeltInputs {
        home: "/Users/a".into(),
        roots: vec!["/Users/a/p".into()],
        writable: vec!["/Users/a/.claude".into(), "/private/tmp".into(), "/tmp".into()],
        readable: vec!["/Users/a/.gitconfig".into()],
        protected: vec!["/Users/a/.claude/settings.json".into()],
        hidden: vec!["/Users/a/state/mail".into(), "/var/folders/xy/T".into()],
        own_home: Some("/Users/a/state/agent-homes/p".into()),
        private_tmp: Some("/var/folders/xy/T/app-tmp/k".into()),
        ..SeatbeltInputs::default()
    }
}

#[test]
fn the_profile_denies_launches_outside_the_sandbox_before_anything_else() {
    let profile = sandbox_exec_profile(&scope_fixture());
    let lines: Vec<&str> = profile.lines().collect();
    let escapes = [
        "(version 1)",
        "(allow default)",
        "(deny lsopen)",
        "(deny appleevent-send)",
        "(deny job-creation)",
        "(deny process-info*)",
        "(allow process-info* (target same-sandbox))",
        "(deny sysctl-read (sysctl-name-prefix \"kern.procargs\"))",
        "(if (defined? 'TIOCSTI) (deny file-ioctl (ioctl-command TIOCSTI)))",
    ];
    assert_eq!(&lines[..escapes.len()], escapes, "{profile}");
    // Nothing further down allows any of them again, by name or wholesale.
    for line in lines[escapes.len()..].iter().filter(|l| l.contains("(allow")) {
        for op in ["lsopen", "appleevent", "job-creation", "process-info", "sysctl", "file-ioctl", "file*", "default"] {
            assert!(!line.contains(&format!("(allow {op}")) && !line.contains(&format!(" {op}")), "{line}\n{profile}");
        }
    }
}

#[test]
fn no_socket_in_the_shared_temps_home_or_docker_is_reachable_but_the_scopes_own_are() {
    let profile = sandbox_exec_profile(&scope_fixture());
    let pos = |needle: &str| line_pos(&profile, needle);
    let deny_out = |path: &str| format!("(deny network-outbound (remote unix-socket (subpath \"{path}\")))");
    let allow_out = |path: &str| format!("(allow network-outbound (remote unix-socket (subpath \"{path}\")))");
    for temp in ["/private/tmp", "/tmp", "/private/var/folders", "/var/folders"] {
        let deny = pos(&deny_out(temp));
        pos(&format!("(deny network-bind (local unix-socket (subpath \"{temp}\")))"));
        // The shared temps stay writable for files, never for sockets.
        assert!(!profile.contains(&allow_out(temp)), "{temp}\n{profile}");
        assert!(deny < pos(&allow_out("/var/folders/xy/T/app-tmp/k")));
    }
    let home = pos(&deny_out("/Users/a"));
    pos(&deny_out("/var/run/docker.sock"));
    pos(&deny_out("/private/var/run/docker.sock"));
    // Inside `(remote|local unix-socket …)` only the `subpath` filter is used:
    // it is the form the shipped profiles of other sandboxes use there, and a
    // rule that does not parse on a Mac starts no agent at all.
    for line in profile.lines().filter(|l| l.contains("unix-socket")) {
        assert!(line.contains("unix-socket (subpath \""), "{line}");
    }
    // What the fence shows anyway comes back after the home deny, the hidden
    // paths are denied again after that, then the scope's own dirs.
    let root = pos(&allow_out("/Users/a/p"));
    assert!(home < root && home < pos(&allow_out("/Users/a/.claude")) && home < pos(&allow_out("/Users/a/.gitconfig")));
    let hidden = pos(&deny_out("/Users/a/state/mail"));
    assert!(root < hidden);
    assert!(pos(&deny_out("/var/folders/xy/T")) < pos(&allow_out("/var/folders/xy/T/app-tmp/k")));
    assert!(hidden < pos(&allow_out("/Users/a/state/agent-homes/p")));
    let bind = pos("(allow network-bind (local unix-socket (subpath \"/var/folders/xy/T/app-tmp/k\")))");
    assert!(bind > pos("(deny network-bind (local unix-socket (subpath \"/var/folders\")))"));
    // Parentheses balance on every line (a stray one is a parse error on a Mac).
    for line in profile.lines() {
        assert_eq!(line.matches('(').count(), line.matches(')').count(), "{line}");
    }
}

#[test]
fn the_users_tmpdir_is_hidden_and_the_private_one_restored_after_it() {
    let profile = sandbox_exec_profile(&scope_fixture());
    let pos = |needle: &str| line_pos(&profile, needle);
    let hidden = pos("(deny file-read* file-write* (subpath \"/var/folders/xy/T\"))");
    let private = pos("(allow file-read* file-write* (subpath \"/var/folders/xy/T/app-tmp/k\"))");
    assert!(hidden < private);
    // The own home is still the last rule.
    assert_eq!(before_ssh_tail(&profile).last(), Some(&"(allow file-read* file-write* (subpath \"/Users/a/state/agent-homes/p\"))"));
    assert_eq!(seatbelt_temp_dirs(Some("/var/folders/xy/abc/T/".into())), ["/private/tmp", "/tmp", "/var/folders/xy/abc/C"]);
    assert_eq!(seatbelt_temp_dirs(None), ["/private/tmp", "/tmp"]);
    assert_eq!(darwin_user_cache_dir("/tmp/T"), None, "only a per-user dir under …/folders/ has a cache sibling");
    assert_eq!(seatbelt_user_tmp_hidden(Some("/var/folders/xy/abc/T/")), ["/var/folders/xy/abc/T"]);
    assert!(seatbelt_user_tmp_hidden(Some("/")).is_empty());
    assert!(seatbelt_user_tmp_hidden(Some("relative/T")).is_empty());
    assert!(seatbelt_user_tmp_hidden(None).is_empty());
}

#[test]
fn the_private_tmp_is_per_scope_short_and_inside_the_users_tmpdir() {
    let t = "/var/folders/ab/cdefghijklmnopqrstuvwxyz0123/T/";
    let stage = Path::new("/Users/a/state/sandbox-stage/p");
    let long_scope = "7f3c2e9a-1b4d-4c8e-9f6a-2d5b8c1e0a37";
    let dir = seatbelt_private_tmp(Some(t), stage, long_scope);
    assert!(dir.starts_with("/var/folders/ab/cdefghijklmnopqrstuvwxyz0123/T"), "{dir:?}");
    // Room left for a socket name under macOS's 104-byte `sun_path`.
    assert!(dir.to_string_lossy().len() <= 80, "{dir:?}");
    assert_eq!(dir, seatbelt_private_tmp(Some(t), stage, long_scope));
    assert_ne!(dir, seatbelt_private_tmp(Some(t), stage, "other"));
    assert_eq!(seatbelt_private_tmp(None, stage, long_scope), stage.join("tmp"));
    assert_eq!(seatbelt_private_tmp(Some("relative"), stage, long_scope), stage.join("tmp"));
    // Cursor makes its worker's socket in `$TMPDIR/.cursor` while that is at most
    // 83 bytes, else in the shared `/tmp`, where the fence refuses a socket and
    // each prompt waits about 3.5 s for it (bundle 2026.12.15). macOS's folder
    // name is 30 characters.
    let real = seatbelt_private_tmp(Some("/var/folders/ab/cdefghijklmnopqrstuvwxyz0123gn/T/"), stage, long_scope);
    assert!(real.to_string_lossy().len() + "/.cursor".len() <= 83, "{real:?}");
}

#[test]
fn every_rule_is_rendered_under_the_resolved_spelling_too() {
    let mut inputs = scope_fixture();
    inputs.roots.push("/Users/a/work/p2".into());
    // `~/work` is the user's own link to another volume: it sits above every
    // root, where no agent can write, so it is followed.
    let links = |at: &str| (at == "/Users/a/work").then(|| "/Volumes/x".to_string());
    add_canonical_spellings(&mut inputs, &links);
    // A root behind a symlink, and macOS's /var → /private/var for a path the
    // resolver saw no link on.
    assert_eq!(inputs.canonical.get("/Users/a/work/p2").map(String::as_str), Some("/Volumes/x/p2"));
    assert_eq!(
        inputs.canonical.get("/var/folders/xy/T/app-tmp/k").map(String::as_str),
        Some("/private/var/folders/xy/T/app-tmp/k")
    );
    assert!(!inputs.canonical.contains_key("/Users/a/p"), "no second spelling where there is none");
    assert!(!inputs.canonical.contains_key("/private/tmp"));
    assert!(inputs.planted.is_empty(), "{:?}", inputs.planted);
    let profile = sandbox_exec_profile(&inputs);
    let pos = |needle: &str| line_pos(&profile, needle);
    assert_eq!(pos("(allow file-write* (subpath \"/Volumes/x/p2\"))"), pos("(allow file-write* (subpath \"/Users/a/work/p2\"))") + 1);
    pos("(allow network-outbound (remote unix-socket (subpath \"/Volumes/x/p2\")))");
    pos("(deny file-read* file-write* (subpath \"/private/var/folders/xy/T\"))");
    let private = pos("(allow file-read* file-write* (subpath \"/private/var/folders/xy/T/app-tmp/k\"))");
    assert!(private > pos("(deny file-read* file-write* (subpath \"/private/var/folders/xy/T\"))"));
    // A trailing slash is dropped before matching and rendering.
    assert_eq!(resolved_spelling("/tmp/", &|_| None, &[]).as_deref(), Some("/private/tmp"));
    assert_eq!(resolved_spelling("/variable/x", &|_| None, &[]).as_deref(), Some("/variable/x"));
    // The links as a Mac has them: relative targets, `..` taken after the link.
    let mac = |at: &str| match at {
        "/var" => Some("private/var".to_string()),
        "/x/l" => Some("../y".to_string()),
        "/loop" => Some("/loop".to_string()),
        _ => None,
    };
    assert_eq!(resolve_spelling("/var/folders/xy/T", &mac, &[]).as_deref(), Some("/private/var/folders/xy/T"));
    assert_eq!(resolve_spelling("/x/l/z", &mac, &[]).as_deref(), Some("/y/z"));
    assert_eq!(resolve_spelling("/loop/z", &mac, &[]), None);
    assert_eq!(resolve_spelling("relative/x", &mac, &[]), None);
}

/// 2442w review: a fenced agent can rename a folder it may write away and
/// leave a link in its place. No allow rule may follow such a link, or the
/// next profile would hand the agent the link's target.
#[test]
fn an_allow_rule_never_follows_a_link_the_agent_could_have_planted() {
    let mut inputs = scope_fixture();
    inputs.readable.push("/Users/a/p/vendor/tool".into());
    inputs.hidden.push("/Users/a/p/secret".into());
    inputs.roots.push("/Users/a/work/p2".into());
    let links = |at: &str| match at {
        // The root and the scope home, swapped for links by an agent.
        "/Users/a/p" => Some("/Users/a".to_string()),
        "/Users/a/state/agent-homes/p" => Some("/Users/a/state".to_string()),
        // The user's own link, above every root.
        "/Users/a/work" => Some("/Volumes/x".to_string()),
        _ => None,
    };
    add_canonical_spellings(&mut inputs, &links);
    let planted: Vec<&str> = inputs.planted.iter().map(String::as_str).collect();
    assert_eq!(planted, ["/Users/a/p", "/Users/a/p/vendor/tool", "/Users/a/state/agent-homes/p"]);
    let profile = sandbox_exec_profile(&inputs);
    for line in profile.lines().filter(|l| l.starts_with("(allow")) {
        for target in ["(subpath \"/Users/a\")", "(subpath \"/Users/a/state\")", "\"/Users/a/vendor/tool\""] {
            assert!(!line.contains(target), "an allow followed a planted link: {line}");
        }
    }
    // The paths as spelled keep their rules (they match nothing while the
    // link stands), the user's own link is followed, and a denial follows
    // every link.
    line_pos(&profile, "(allow file-write* (subpath \"/Users/a/p\"))");
    line_pos(&profile, "(allow file-write* (subpath \"/Volumes/x/p2\"))");
    line_pos(&profile, "(deny file-read* file-write* (subpath \"/Users/a/secret\"))");
    assert_eq!(before_ssh_tail(&profile).last(), Some(&"(allow file-read* file-write* (subpath \"/Users/a/state/agent-homes/p\"))"));

    // A link of the user's that leads into a root, then one left there.
    let chain = |at: &str| match at {
        "/Users/a/short" => Some("/Users/a/p/sub".to_string()),
        "/Users/a/p/sub" => Some("/Users/a/.ssh".to_string()),
        _ => None,
    };
    assert_eq!(resolve_spelling("/Users/a/short/x", &chain, &[]).as_deref(), Some("/Users/a/.ssh/x"));
    assert_eq!(resolve_spelling("/Users/a/short/x", &chain, &["/Users/a/p".to_string()]), None);
    // `/tmp` is writable in the fence, but the link at `/tmp` is the system's
    // (nobody writes `/`): a temp dir below it still gets its real spelling,
    // which is the only one Seatbelt matches.
    let tmp = |at: &str| (at == "/tmp").then(|| "private/tmp".to_string());
    let writable = ["/tmp".to_string(), "/private/tmp".to_string()];
    assert_eq!(resolve_spelling("/tmp/app-tmp/k", &tmp, &writable).as_deref(), Some("/private/tmp/app-tmp/k"));
    let mut under_tmp = SeatbeltInputs {
        writable: writable.to_vec(),
        hidden: vec!["/tmp".into()],
        private_tmp: Some("/tmp/app-tmp/k".into()),
        ..SeatbeltInputs::default()
    };
    add_canonical_spellings(&mut under_tmp, &tmp);
    assert!(under_tmp.planted.is_empty(), "{:?}", under_tmp.planted);
    line_pos(&sandbox_exec_profile(&under_tmp), "(allow file-read* file-write* (subpath \"/private/tmp/app-tmp/k\"))");
    // By the place's resolved location too, whatever the case of the spelling.
    assert_eq!(resolve_spelling("/users/A/short/x", &|at| chain(&at.replace("/users/A", "/Users/a")), &["/Users/a/P".to_string()]), None);
}

/// 2442n review: `realpath`, git and Node `lstat` every folder on the way to
/// a path and fail on the first they may not. The folders between a hidden
/// region and something shown inside it answer `lstat`, and nothing else.
#[test]
fn the_folders_above_what_is_shown_answer_lstat_and_nothing_else() {
    let mut inputs = scope_fixture();
    inputs.roots.push("/Users/a/code/deep/p2".into());
    add_canonical_spellings(&mut inputs, &|_| None);
    let profile = sandbox_exec_profile(&inputs);
    let lines: Vec<&str> = profile.lines().collect();
    let stat = |dir: &str| format!("(allow file-read-metadata (literal \"{dir}\"))");
    let tail = ssh_tail(&lines);
    let last_hidden = lines[..tail].iter().rposition(|l| l.starts_with("(deny file-read* file-write*")).unwrap();
    for dir in [
        // A project two folders below the home.
        "/Users/a/code",
        "/Users/a/code/deep",
        // The scope home inside the hidden homes tree.
        "/Users/a/state",
        "/Users/a/state/agent-homes",
        // The private temp dir inside the user's hidden `$TMPDIR`, both spellings.
        "/var/folders/xy/T",
        "/var/folders/xy/T/app-tmp",
        "/private/var/folders/xy/T",
        "/private/var/folders/xy/T/app-tmp",
    ] {
        assert!(line_pos(&profile, &stat(dir)) > last_hidden, "{dir} must come after the hidden denials");
    }
    // Not a folder outside every hidden region, not what is shown anyway, not
    // a hidden folder nothing shown sits in.
    for dir in ["/Users", "/var/folders/xy", "/private/var/folders/xy", "/private", "/Users/a/p", "/Users/a/code/deep/p2", "/Users/a/state/mail"] {
        assert!(!profile.contains(&stat(dir)), "{dir}\n{profile}");
    }
    // Only the entry itself, never what is below it, and the scope's own
    // dirs still close the profile.
    assert!(!profile.contains("(allow file-read-metadata (subpath"), "{profile}");
    assert_eq!(lines[..tail].last(), Some(&"(allow file-read* file-write* (subpath \"/Users/a/state/agent-homes/p\"))"));
}

#[cfg(unix)]
#[test]
fn canonical_spellings_follow_a_real_symlink() {
    let tmp = tempfile::tempdir().unwrap();
    let real = tmp.path().join("real");
    std::fs::create_dir_all(real.join("child")).unwrap();
    let link = tmp.path().join("link");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    // A root below a link: the link is not the agent's to change.
    let root = link.join("child").to_string_lossy().into_owned();
    let mut inputs = SeatbeltInputs { roots: vec![root.clone()], ..SeatbeltInputs::default() };
    add_canonical_spellings(&mut inputs, &seatbelt_read_link);
    let want = real.canonicalize().unwrap();
    assert_eq!(inputs.canonical.get(&root), Some(&want.join("child").to_string_lossy().into_owned()));
    assert!(inputs.planted.is_empty(), "{:?}", inputs.planted);
    // The root itself a link: an agent can leave one there, so its target is
    // never allowed.
    let link = link.to_string_lossy().into_owned();
    let mut swapped = SeatbeltInputs { roots: vec![link.clone()], ..SeatbeltInputs::default() };
    add_canonical_spellings(&mut swapped, &seatbelt_read_link);
    assert!(swapped.planted.contains(&link), "{:?}", swapped.planted);
    let allowed = format!("(allow file-write* (subpath {}))", sbpl_string(&want.to_string_lossy()));
    assert!(!sandbox_exec_profile(&swapped).contains(&allowed));
}

/// The env step runs here as it does inside the profile: no ssh-agent, the
/// private `TMPDIR`, and a command path with `=` and a space kept one word.
#[cfg(unix)]
#[test]
fn the_launch_step_drops_the_ssh_agent_and_sets_the_private_tmpdir() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("a=b c");
    std::fs::create_dir(&dir).unwrap();
    let script = dir.join("cli");
    std::fs::write(&script, "#!/bin/sh\nprintf '%s|' \"$@\"; printf 'sock=%s|tmp=%s|tmux=%s|pid=%s' \"${SSH_AUTH_SOCK-unset}\" \"$TMPDIR\" \"$TMUX_TMPDIR\" \"${SSH_AGENT_PID-unset}\"\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let argv = seatbelt_argv("/p/fence.sb", "/priv/tmp", &script.to_string_lossy(), &["--x".into(), "two words".into()]);
    assert_eq!(&argv[..2], ["-f", "/p/fence.sb"]);
    let mut cmd = std::process::Command::new(&argv[2]);
    cmd.args(&argv[3..])
        .env("SSH_AUTH_SOCK", "/private/tmp/com.apple.launchd.x/Listeners")
        .env("SSH_AGENT_PID", "42")
        .env("TMPDIR", "/var/folders/xy/T/")
        .env("TMUX_TMPDIR", "/elsewhere");
    let out = crate::test_util::output_retrying_busy(|| cmd.output()).unwrap();
    assert!(out.status.success(), "{out:?}");
    assert_eq!(String::from_utf8_lossy(&out.stdout), "--x|two words|sock=unset|tmp=/priv/tmp|tmux=/priv/tmp|pid=unset");
}

// ── the real sandbox-exec (CI's macOS runner) ───────────────────────────

#[cfg(target_os = "macos")]
mod real {
    use super::*;
    use std::process::{Command, Output};
    use std::time::{Duration, Instant};

    mod escapes;

    struct Fence {
        _base: tempfile::TempDir,
        root: PathBuf,
        outside: PathBuf,
        private_tmp: String,
        profile: PathBuf,
        /// The shim dir, first on PATH as `agent_bin::bin_dir` is in a tab.
        bin: PathBuf,
    }

    /// A scope profile built the way a tab's is: a fake home with a root in
    /// it, a folder outside every root, the user's real `$TMPDIR` hidden and
    /// the scope's private temp dir, canonical spellings added. Under the
    /// crate dir, not `$TMPDIR` — that is what the profile hides.
    fn fence() -> Fence {
        fence_in(&["r"])
    }

    /// [`fence`] with the root at `root` below the fake home.
    fn fence_in(root: &[&str]) -> Fence {
        let base = tempfile::Builder::new().prefix(".sbt").tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let home = base.path().join("h");
        let root = root.iter().fold(home.clone(), |dir, name| dir.join(name));
        let outside = home.join("o");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let user_tmp = std::env::var("TMPDIR").ok();
        let scope = format!("seatbelt-test-{}-{}", std::process::id(), base.path().display());
        let private_tmp = seatbelt_private_tmp(user_tmp.as_deref(), &base.path().join("stage"), &scope);
        ensure_private_tmp(&private_tmp).unwrap();
        let mut inputs = SeatbeltInputs {
            home: home.to_string_lossy().into_owned(),
            roots: vec![root.to_string_lossy().into_owned()],
            writable: seatbelt_temp_dirs(user_tmp.clone()),
            hidden: seatbelt_user_tmp_hidden(user_tmp.as_deref()),
            private_tmp: Some(private_tmp.to_string_lossy().into_owned()),
            ..SeatbeltInputs::default()
        };
        let bin = base.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let shim = bin.join("mktemp");
        std::fs::write(&shim, crate::services::agent_bin::mktemp_shim_script()).unwrap();
        let exec = <std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o755);
        std::fs::set_permissions(&shim, exec).unwrap();
        inputs.readable.push(bin.to_string_lossy().into_owned());
        add_canonical_spellings(&mut inputs, &seatbelt_read_link);
        let profile = base.path().join("fence.sb");
        std::fs::write(&profile, sandbox_exec_profile(&inputs)).unwrap();
        Fence { _base: base, root, outside, private_tmp: private_tmp.to_string_lossy().into_owned(), profile, bin }
    }

    fn wait(mut child: std::process::Child, limit: Duration) -> Option<Output> {
        let start = Instant::now();
        loop {
            if child.try_wait().unwrap().is_some() {
                return Some(child.wait_with_output().unwrap());
            }
            if start.elapsed() > limit {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    impl Fence {
        fn command(&self, cmd: &str, args: &[&str]) -> Command {
            let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
            let mut command = Command::new("/usr/bin/sandbox-exec");
            command
                .args(seatbelt_argv(&self.profile.to_string_lossy(), &self.private_tmp, cmd, &args))
                .env(crate::app_env!("AGENT_FENCE"), "1")
                .env("PATH", format!("{}:{}", self.bin.display(), std::env::var("PATH").unwrap_or_default()))
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            command
        }

        /// `None` when it was still running after `limit` (killed).
        fn run(&self, cmd: &str, args: &[&str], limit: Duration) -> Option<Output> {
            wait(self.command(cmd, args).spawn().unwrap(), limit)
        }

        fn sh(&self, script: &str) -> Output {
            self.run("/bin/sh", &["-c", script], Duration::from_secs(60)).expect("sh timed out")
        }
    }

    #[test]
    fn the_real_profile_parses_and_runs_true() {
        assert!(bwrap_available(), "the probe profile, escape denials included, must parse");
        let f = fence();
        let out = f.run("/usr/bin/true", &[], Duration::from_secs(60)).unwrap();
        assert!(out.status.success(), "{}\n{}", String::from_utf8_lossy(&out.stderr), std::fs::read_to_string(&f.profile).unwrap());
    }

    #[test]
    fn a_write_in_the_root_succeeds_and_one_outside_or_in_the_users_tmpdir_fails() {
        let f = fence();
        let inside = f.root.join("ok.txt");
        let out = f.sh(&format!("echo ok > '{}'", inside.display()));
        assert!(out.status.success(), "{out:?}");
        assert_eq!(std::fs::read_to_string(&inside).unwrap(), "ok\n");
        let outside = f.outside.join("no.txt");
        let out = f.sh(&format!("echo no > '{}'", outside.display()));
        assert!(!out.status.success() && !outside.exists(), "{out:?}");
        // The user's own $TMPDIR is hidden; the agent's TMPDIR is its own.
        if let Ok(user_tmp) = std::env::var("TMPDIR") {
            let probe = Path::new(&user_tmp).join(format!("fence-probe-{}", std::process::id()));
            let out = f.sh(&format!("echo no > '{}'", probe.display()));
            assert!(!out.status.success() && !probe.exists(), "{out:?}");
        }
        // Through the shim: macOS's own mktemp asks the system for the
        // (hidden) user temp dir and never reads $TMPDIR.
        let out = f.sh("f=$(mktemp) && echo hi > \"$f\" && echo \"$f\"");
        assert!(out.status.success(), "{out:?}");
        let made = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let private = Path::new(&f.private_tmp).canonicalize().unwrap();
        assert!(Path::new(&made).canonicalize().unwrap().starts_with(&private), "{made} not in {}", private.display());
    }

    /// A project that is not directly in the home, and the private temp dir
    /// inside the hidden `$TMPDIR`: the folders above them answer `stat`
    /// (git resolves its work tree one folder at a time) but are not listed
    /// and nothing else in them is read.
    #[test]
    fn the_folders_above_a_root_and_the_private_tmp_answer_stat_only() {
        let f = fence_in(&["x", "r"]);
        let between = f.root.parent().unwrap();
        let secret = between.join("secret.txt");
        std::fs::write(&secret, "s").unwrap();
        let out = f.sh(&format!("/usr/bin/stat -f %N '{}' \"$TMPDIR/..\" \"$TMPDIR/../..\"", between.display()));
        assert!(out.status.success(), "{out:?}");
        let out = f.sh(&format!("/bin/ls '{}' || /bin/cat '{}'", between.display(), secret.display()));
        assert!(!out.status.success(), "a folder above the root was listed or read: {out:?}");
        let git = format!("cd '{}' && /usr/bin/git init -q . && /usr/bin/git rev-parse --show-toplevel", f.root.display());
        let out = f.run("/bin/sh", &["-c", &git], Duration::from_secs(120)).expect("git timed out");
        assert!(out.status.success(), "{out:?}");
    }

    /// Gap 175 on the real kernel: a socket in the ssh control folder is not
    /// moved, linked or reached, and nothing is put in its place.
    #[test]
    fn the_ssh_control_folder_cannot_be_read_moved_linked_or_reached() {
        let f = fence();
        let [dir, _] = tmp_control_dirs();
        let dir = PathBuf::from(dir);
        let _ = <std::fs::DirBuilder as std::os::unix::fs::DirBuilderExt>::mode(&mut std::fs::DirBuilder::new(), 0o700).create(&dir);
        let socket = dir.join(format!("sbt-{}", std::process::id()));
        let _ = std::fs::remove_file(&socket);
        assert!(!reaches(&f, &socket, true), "connected to a socket in the control folder");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let out_of = Path::new(&f.private_tmp).join("taken");
        let into = dir.join(format!("sbt-planted-{}", std::process::id()));
        let own = f.root.join("own");
        std::fs::write(&own, "x").unwrap();
        for script in [
            format!("/bin/mv '{}' '{}'", socket.display(), out_of.display()),
            format!("/bin/ln '{}' '{}'", socket.display(), out_of.display()),
            format!("/bin/mv '{}' '{}'", own.display(), into.display()),
            format!("/bin/ln '{}' '{}'", own.display(), into.display()),
            format!("/bin/mv '{}' '{}-moved'", dir.display(), dir.display()),
            format!("/bin/rm -f '{}'", socket.display()),
            format!("/bin/ls '{}'", dir.display()),
        ] {
            let out = f.sh(&script);
            assert!(!out.status.success(), "{script}: {out:?}");
        }
        assert!(socket.exists() && !out_of.exists() && !into.exists());
        let _ = std::fs::remove_file(&socket);
    }

    /// Gap 196 on the real kernel: a tmux server's socket is not moved,
    /// linked, replaced or reached, and its folder stays where it is.
    #[test]
    fn the_default_tmux_folder_cannot_be_read_moved_linked_replaced_or_reached() {
        let f = fence();
        let dir = PathBuf::from(format!("/private/tmp/tmux-{}", own_uid()));
        // `0700`, as tmux makes it and asks for; left in place, as tmux does.
        let _ = <std::fs::DirBuilder as std::os::unix::fs::DirBuilderExt>::mode(&mut std::fs::DirBuilder::new(), 0o700).create(&dir);
        let socket = dir.join(format!("sbt-{}", std::process::id()));
        let _ = std::fs::remove_file(&socket);
        assert!(reaches(&f, &socket, false), "control: nc reaches the socket unsandboxed");
        assert!(!reaches(&f, &socket, true), "connected to a socket in the tmux folder");
        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let out_of = Path::new(&f.private_tmp).join("taken");
        let into = dir.join(format!("sbt-planted-{}", std::process::id()));
        // A listener of the agent's own, to be put in the server's place.
        let own = f.root.join("own");
        let _own_listener = std::os::unix::net::UnixListener::bind(&own).unwrap();
        for script in [
            format!("/bin/mv '{}' '{}'", socket.display(), out_of.display()),
            format!("/bin/ln '{}' '{}'", socket.display(), out_of.display()),
            format!("/bin/mv -f '{}' '{}'", own.display(), socket.display()),
            format!("/bin/mv '{}' '{}'", own.display(), into.display()),
            format!("/bin/ln '{}' '{}'", own.display(), into.display()),
            format!("/bin/mv '{}' '{}-moved'", dir.display(), dir.display()),
            format!("/bin/mv '/tmp/tmux-{0}' '/tmp/tmux-{0}-moved'", own_uid()),
            format!("/bin/rm -f '{}'", socket.display()),
            format!("/bin/ls '{}'", dir.display()),
        ] {
            let out = f.sh(&script);
            assert!(!out.status.success(), "{script}: {out:?}");
        }
        assert!(socket.exists() && own.exists() && !out_of.exists() && !into.exists());
        // Still the first listener at the path.
        std::os::unix::net::UnixStream::connect(&socket).unwrap();
        listener.set_nonblocking(true).unwrap();
        assert!(listener.accept().is_ok(), "another listener stands at the socket's path");
        let _ = std::fs::remove_file(&socket);
    }

    /// A server may start after the profile was built: its folder can be made
    /// neither under its own name nor under another case of it.
    #[test]
    fn a_denied_folder_that_does_not_exist_yet_cannot_be_made_in_any_case() {
        let f = fence();
        let name = format!("sbt-later-{}", std::process::id());
        let mut profile = std::fs::read_to_string(&f.profile).unwrap();
        seatbelt_hidden::deny_folders(&mut profile, &[PathBuf::from(format!("/tmp/{name}"))]);
        std::fs::write(&f.profile, profile).unwrap();
        for made in [name.clone(), name.to_ascii_uppercase()] {
            let out = f.sh(&format!("/bin/mkdir '/private/tmp/{made}'"));
            let exists = Path::new("/private/tmp").join(&made).exists();
            let _ = std::fs::remove_dir(Path::new("/private/tmp").join(&made));
            assert!(!out.status.success() && !exists, "{made}: {out:?}");
        }
        // The rest of the shared `/tmp` stays writable.
        let other = format!("/private/tmp/sbt-other-{}", std::process::id());
        let out = f.sh(&format!("/bin/mkdir '{other}' && /bin/rmdir '{other}'"));
        assert!(out.status.success(), "{out:?}");
    }

    /// The agent's own tmux: a folder in `$TMUX_TMPDIR` holds a server and lets
    /// a client in, both inside the sandbox.
    #[test]
    fn a_socket_in_the_agents_own_tmux_folder_can_be_made_and_reached() {
        let f = fence();
        let out = f.sh(
            "d=$TMUX_TMPDIR/tmux-0; /bin/mkdir -m 700 \"$d\" || exit 9; \
             /usr/bin/nc -lU \"$d/default\" >/dev/null 2>&1 & pid=$!; \
             i=0; while [ ! -S \"$d/default\" ] && [ $i -lt 50 ]; do /bin/sleep 0.1; i=$((i+1)); done; \
             test -S \"$d/default\"; made=$?; kill $pid; exit $made",
        );
        assert!(out.status.success(), "no socket was made in the agent's own folder: {out:?}");
        let socket = Path::new(&f.private_tmp).join("tmux-0").join("reach");
        assert!(reaches(&f, &socket, true), "a client could not reach a server in the agent's own folder");
    }

    #[test]
    fn the_ssh_agent_is_not_in_the_environment_inside() {
        let f = fence();
        let mut command = f.command("/bin/sh", &["-c", "test -z \"${SSH_AUTH_SOCK-}\" && test \"$TMPDIR\" = \"$0\"", &f.private_tmp]);
        command.env("SSH_AUTH_SOCK", "/private/tmp/com.apple.launchd.test/Listeners");
        // `sh -c` takes the private dir as $0 here; the step set TMPDIR to it.
        let out = wait(command.spawn().unwrap(), Duration::from_secs(60)).unwrap();
        assert!(out.status.success(), "{out:?}");
    }

    /// Whether a sandboxed `nc -U` reaches a listener at `path`.
    fn reaches(f: &Fence, path: &Path, sandboxed: bool) -> bool {
        let listener = std::os::unix::net::UnixListener::bind(path).unwrap();
        listener.set_nonblocking(true).unwrap();
        let path_s = path.to_string_lossy().into_owned();
        let child = if sandboxed {
            f.command("/usr/bin/nc", &["-U", &path_s]).spawn().unwrap()
        } else {
            Command::new("/usr/bin/nc").args(["-U", &path_s]).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().unwrap()
        };
        let start = Instant::now();
        let mut reached = false;
        while start.elapsed() < Duration::from_secs(5) {
            if listener.accept().is_ok() {
                reached = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        drop(listener);
        let _ = wait(child, Duration::from_secs(5));
        let _ = std::fs::remove_file(path);
        reached
    }

    #[test]
    fn a_socket_in_the_shared_tmp_is_out_of_reach_and_one_in_the_root_is_not() {
        let f = fence();
        let shared = PathBuf::from(format!("/private/tmp/sbt-{}.sock", std::process::id()));
        assert!(reaches(&f, &shared, false), "control: nc reaches the socket unsandboxed");
        assert!(!reaches(&f, &shared, true), "a fenced agent reached a socket in the shared /tmp");
        let in_root = f.root.join("s.sock");
        assert!(reaches(&f, &in_root, true), "a socket inside the root must stay reachable");
    }

    #[test]
    fn open_and_apple_events_start_nothing_outside_the_sandbox() {
        let f = fence();
        let out = f.run("/usr/bin/open", &["-g", "-j", "-a", "Calculator"], Duration::from_secs(30));
        let launched = out.as_ref().is_some_and(|o| o.status.success());
        if launched {
            let _ = Command::new("/usr/bin/pkill").args(["-x", "Calculator"]).status();
        }
        assert!(!launched, "LaunchServices launched an app from inside the fence: {out:?}");
        let out = f
            .run("/usr/bin/osascript", &["-e", "tell application \"Finder\" to get name of startup disk"], Duration::from_secs(30))
            .expect("a denied Apple Event fails at once; a hang means it reached the consent prompt");
        assert!(!out.status.success(), "an Apple Event left the fence: {out:?}");
    }

    /// The fence must stay usable: git (the Xcode shim) and DNS + TLS through
    /// curl, which needs `mDNSResponder`'s socket outside the shared temps.
    #[test]
    fn git_and_a_network_fetch_still_work_inside() {
        let f = fence();
        let out = f.run("/usr/bin/git", &["--version"], Duration::from_secs(120)).unwrap();
        assert!(out.status.success(), "{out:?}");
        let out = f
            .run("/usr/bin/curl", &["-sS", "-m", "30", "-o", "/dev/null", "https://github.com"], Duration::from_secs(60))
            .unwrap();
        assert!(out.status.success(), "{out:?}");
    }
}
