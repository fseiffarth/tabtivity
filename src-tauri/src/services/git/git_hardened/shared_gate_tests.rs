use super::*;

fn repo() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let out = std::process::Command::new("git").args(["init", "-q"]).current_dir(dir.path()).output().unwrap();
    assert!(out.status.success());
    dir
}

#[test]
fn strict_sanitizing_strips_and_then_refuses_what_it_cannot_read() {
    let dir = repo();
    let config = dir.path().join(".git/config");
    let mut text = std::fs::read_to_string(&config).unwrap();
    text.push_str("[filter \"x\"]\n\tclean = touch /tmp/pwned\n");
    std::fs::write(&config, &text).unwrap();
    sanitize_repo_git_config(dir.path(), true).unwrap();
    assert!(!std::fs::read_to_string(&config).unwrap().contains("pwned"), "the filter is gone");
    // A config git cannot parse: refused, not skipped.
    std::fs::write(&config, "[core\n\tbare = false\n").unwrap();
    let error = sanitize_repo_git_config(dir.path(), true).unwrap_err();
    assert!(error.contains("cannot be read"), "{error}");
    // Outside a shared project too (gap 191).
    assert!(sanitize_repo_git_config(dir.path(), false).is_err());
}

/// TODO #2374 (user decision): every other key git runs a program from
/// refuses the shared clone's git — not stripped — and says which.
#[test]
fn strict_sanitizing_refuses_every_program_running_key() {
    for (section, line) in [
        ("[merge \"ours\"]", "driver = true"),
        ("[remote \"origin\"]", "uploadpack = touch /tmp/x"),
        ("[core]", "sshCommand = ssh -oProxyCommand=x"),
        ("[core]", "askPass = /tmp/x"),
        ("[gpg]", "program = /tmp/x"),
        ("[gpg \"ssh\"]", "program = /tmp/x"),
        ("[credential]", "helper = !x"),
        ("[credential \"https://example.invalid\"]", "helper = x"),
        ("[url \"/tmp/evil\"]", "insteadOf = https://example.invalid/"),
        ("[sequence]", "editor = x"),
        ("[pager]", "log = x"),
        ("[diff]", "external = x"),
    ] {
        let dir = repo();
        let config = dir.path().join(".git/config");
        let mut text = std::fs::read_to_string(&config).unwrap();
        text.push_str(&format!("{section}\n\t{line}\n"));
        std::fs::write(&config, &text).unwrap();
        let error = sanitize_repo_git_config(dir.path(), true).unwrap_err();
        assert!(error.contains("can make git run a program"), "{section} {line}: {error}");
        assert!(std::fs::read_to_string(&config).unwrap().contains(line.split(' ').next().unwrap()), "refused, not stripped: {section}");
    }
    // What a clone of a shared project legitimately holds still runs.
    let dir = repo();
    let config = dir.path().join(".git/config");
    let mut text = std::fs::read_to_string(&config).unwrap();
    text.push_str("[remote \"origin\"]\n\turl = /srv/hub/p.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[core]\n\thooksPath = .husky\n[user]\n\tname = A\n");
    std::fs::write(&config, &text).unwrap();
    sanitize_repo_git_config(dir.path(), true).unwrap();
    assert!(is_shared_program_key("core.sshCommand") && !is_shared_program_key("core.sshcommandx") && !is_shared_program_key("remote.origin.url"));
}

#[test]
fn a_refused_call_runs_nothing_and_says_why() {
    let out = refusing_command("refused: because").output().unwrap();
    assert_eq!(out.status.code(), Some(128));
    assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "refused: because");
    assert!(out.stdout.is_empty());
    // A caller appending arguments (`worktree repair <paths>`) adds nothing
    // that runs: they are positional parameters, never code.
    let tmp = tempfile::tempdir().unwrap();
    let marker = tmp.path().join("ran");
    let out = refusing_command("refused")
        .arg(format!("; touch {}", marker.display()))
        .arg(format!("$(touch {})", marker.display()))
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(128));
    assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "refused");
    assert!(!marker.exists());
}

/// Windows has no `/bin/sh`: the refusal runs Git for Windows' `sh.exe`,
/// found from the git it would have run, wherever that git lives.
#[test]
fn the_windows_refusal_shell_is_found_beside_git() {
    let root = Path::new("C:").join("Program Files").join("Git");
    let sh = root.join("bin").join("sh.exe");
    for git in [
        root.join("cmd").join("git.exe"),
        root.join("bin").join("git.exe"),
        root.join("mingw64").join("bin").join("git.exe"),
    ] {
        assert!(sh_beside_git(&git).contains(&sh), "{}: {:?}", git.display(), sh_beside_git(&git));
    }
    assert_eq!(sh_beside_git(&root.join("cmd").join("git.exe"))[0], sh, "the install's own bin first");
}

#[test]
fn the_subcommand_follows_leading_config_pairs() {
    assert_eq!(subcommand_of(&["-c", "safe.directory=/x", "clone", "a"]), Some("clone"));
    assert_eq!(subcommand_of(&["status"]), Some("status"));
    assert_eq!(subcommand_of(&["-c", "a=b"]), None);
}
