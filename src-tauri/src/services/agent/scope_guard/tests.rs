use super::*;

const PROJECT: &str = r"C:\Users\u\code\app";

fn policy() -> Policy {
    let dir = |path: &str| clean(path, None).unwrap();
    Policy {
        allow: vec![dir(PROJECT), dir(r"C:\Users\u\AppData\Roaming\x\agent-homes\k"), dir(r"C:\Users\u\AppData\Local\Temp")],
        read: vec![dir(r"C:\Windows"), dir(r"C:\Program Files"), dir(r"C:\Users\u\.cargo")],
    }
}

/// A disk with these folders; `link` leads out of the project.
fn disk(path: &str) -> Option<Seen> {
    let folders = [r"c:\", r"c:\users", r"c:\users\u", r"c:\users\u\code", r"c:\users\u\code\app", r"c:\users\u\code\other", r"c:\windows", r"c:\program files", r"d:\", r"d:\data"];
    let link = r"c:\users\u\code\app\link";
    if under(path, link) {
        return Some(Seen { real: path.replacen(link, r"c:\users\u\code\other", 1), existing: link.into() });
    }
    let existing = folders.iter().filter(|dir| under(path, dir)).max_by_key(|dir| dir.len())?;
    Some(Seen { real: path.into(), existing: existing.to_string() })
}

fn call(tool: &str, input: Value) -> Result<(), String> {
    policy().refused(&json!({ "tool_name": tool, "cwd": PROJECT, "tool_input": input }), &disk)
}

fn shell(command: &str) -> bool {
    let bash = call("Bash", json!({ "command": command })).is_ok();
    assert_eq!(bash, call("PowerShell", json!({ "command": command })).is_ok());
    bash
}

#[test]
fn every_spelling_of_a_path_is_one_path() {
    for path in [r"C:\Users\u\code\app", "C:/Users/u/code/app/", "/c/Users/u/code/app", r"\\?\C:\Users\u\code\app", r"c:\USERS\u\code\.\x\..\app", r"C:\Users.\u \code\app"] {
        assert_eq!(clean(path, None).as_deref(), Some(r"c:\users\u\code\app"), "{path}");
    }
    assert_eq!(clean("src/a.rs", Some(PROJECT)).as_deref(), Some(r"c:\users\u\code\app\src\a.rs"));
    assert_eq!(clean("../other", Some(PROJECT)).as_deref(), Some(r"c:\users\u\code\other"));
    assert_eq!(clean(r"C:\..\..\x", None).as_deref(), Some(r"c:\x"));
    for path in ["/usr/bin/env", "/tmp/x", r"\\server\share", "src/a.rs"] {
        assert_eq!(clean(path, None), None, "{path}");
    }
}

#[test]
fn a_folder_with_the_projects_name_in_front_is_another_folder() {
    assert!(under(r"c:\code\app\x", r"c:\code\app"));
    assert!(!under(r"c:\code\app2\x", r"c:\code\app"));
    assert!(under(r"c:\x", r"c:\"));
}

#[test]
fn file_tools_stay_in_the_project() {
    for tool in ["Write", "Edit", "MultiEdit", "Read", "Grep"] {
        let key = if tool == "Grep" { "path" } else { "file_path" };
        assert_eq!(call(tool, json!({ key: r"C:\Users\u\code\app\src\a.rs" })), Ok(()), "{tool}");
        assert_eq!(call(tool, json!({ key: "src/a.rs" })), Ok(()), "{tool}");
        for path in [r"C:\Users\u\code\other\a.rs", "../other/a.rs", "/c/Users/u/.ssh/id_ed25519", r"D:\data\x", r"\\server\share\x", r"C:\Users\u\code\app\link\a.rs"] {
            assert_eq!(call(tool, json!({ key: path })), Err(path.to_string()), "{tool}");
        }
    }
    assert!(call("NotebookEdit", json!({ "notebook_path": r"C:\Users\u\code\other\n.ipynb" })).is_err());
    // Read from the system and the toolchains, never write there.
    assert!(call("Read", json!({ "file_path": r"C:\Users\u\.cargo\registry\x.rs" })).is_ok());
    assert!(call("Edit", json!({ "file_path": r"C:\Users\u\.cargo\config.toml" })).is_err());
    // The agent's home and the temp folder are its own.
    assert!(call("Write", json!({ "file_path": r"C:\Users\u\AppData\Roaming\x\agent-homes\k\.claude\m.md" })).is_ok());
    assert!(call("Write", json!({ "file_path": r"C:\Users\u\AppData\Local\Temp\claude\a" })).is_ok());
    assert!(call("Glob", json!({ "pattern": "C:/Users/u/code/other/**/*.rs" })).is_err());
    assert!(call("Glob", json!({ "pattern": "**/*.rs" })).is_ok());
}

#[test]
fn a_command_that_names_another_folder_is_refused() {
    for command in [
        "cd /c/Users/u/code/other && ls",
        "cd ../other && sh build.sh",
        "cat ./src/../../other/a",
        r#"python x.py "C:\Users\u\code\other\my file""#,
        r"Get-Content 'C:\Users\u\.ssh\id'",
        "P=/c/Users/u/code/other; ls $P",
        "node -e \"require('fs').readFileSync('C:/Users/u/code/other/a')\"",
        "echo x >D:/data/x",
        "tool --out=C:/Users/u/code/other/x",
        "start file:///C:/Users/u/code/other/x.html",
        "echo a\ncp a C:/Users/u/Documents/b",
        r"ls /c/Users/u/My\ Files",
        "ls link/../link/../../other",
        "cat C:/Users/u/code/app/link/a",
    ] {
        assert!(!shell(command), "{command}");
    }
}

#[test]
fn ordinary_commands_run() {
    for command in [
        "npm test -- --reporter=dot 2>&1 | tail -40",
        "cd /c/Users/u/code/app && git status --short",
        r#""C:\Program Files\Git\bin\git.exe" log -1"#,
        "/c/Windows/System32/where.exe git > /dev/null",
        "C:/Users/u/.cargo/bin/cargo build",
        "cp a /tmp/b; ls /usr/bin ~/x $HOME/.claude",
        "curl http://127.0.0.1:8750/c/Users/u/code/other",
        r"sed -E 's/c/d/; s#\\s+#_#' src/a",
        "git diff HEAD~2..HEAD -- src",
        "git log a...b",
        "ls C:/ /c/",
        // Samples in a text: nothing of them is on this disk.
        r"grep -rn 'C:\Users\someone\x' src; echo 'Z:\gone\x'",
        "",
    ] {
        assert!(shell(command), "{command}");
    }
}

#[test]
fn other_tools_and_mcp_servers_are_left_alone() {
    assert!(call("WebFetch", json!({ "url": "https://x.y/c/Users" })).is_ok());
    assert!(call("Agent", json!({ "prompt": r"look at C:\Users\u\code\other" })).is_ok());
    assert!(call("mcp__x__y", json!({ "path": r"C:\Users\u\code\other" })).is_ok());
}

#[test]
fn what_cannot_be_checked_is_refused_and_the_reason_names_the_path() {
    for stdin in ["", "{", "[]", "{}"] {
        assert!(answer(&policy(), stdin, &disk).is_some(), "{stdin:?}");
    }
    let call = |path: &str| json!({ "tool_name": "Read", "cwd": PROJECT, "tool_input": { "file_path": path } }).to_string();
    assert_eq!(answer(&policy(), &call("src/a"), &disk), None);
    let reason = answer(&policy(), &call(r"C:\Users\u\code\other\a"), &disk).unwrap();
    assert!(reason.contains(r"C:\Users\u\code\other\a") && reason.contains(crate::brand::DISPLAY), "{reason}");
    // No folder at all: nothing on a drive passes.
    assert!(answer(&policy_from(None), &call("src/a"), &disk).is_some());
}

#[test]
fn the_launch_gets_the_guard_before_the_prompt_and_never_a_second_settings() {
    let tmp = tempfile::tempdir().unwrap();
    let (allow, read) = ([PathBuf::from(PROJECT)], [PathBuf::from(r"C:\Windows")]);
    let add = |argv: &mut Vec<String>| add_settings(argv, tmp.path(), Path::new("app.exe"), &allow, &read);
    let mut argv: Vec<String> = ["--resume", "id", "--", "fix --settings"].map(String::from).to_vec();
    add(&mut argv).unwrap();
    assert_eq!((argv[2].as_str(), argv[4].as_str()), ("--settings", "--"));
    let value: Value = serde_json::from_slice(&std::fs::read(&argv[3]).unwrap()).unwrap();
    assert_eq!(value["disableAllHooks"], json!(false), "a project's switch would turn the guard off");
    let hook = &value["hooks"]["PreToolUse"][0]["hooks"][0];
    assert_eq!((&hook["command"], &hook["args"][0]), (&json!("app.exe"), &json!(MODE_FLAG)));
    let policy = policy_from(hook["args"][1].as_str().map(Path::new));
    assert!(in_any(r"c:\users\u\code\app\x", &policy.allow) && in_any(r"c:\windows\x", &policy.read));
    assert!(add(&mut argv).is_err());
}

#[test]
fn a_path_entry_never_opens_the_profile() {
    let base = if cfg!(windows) { r"C:\" } else { "/" };
    let profile = Path::new(base).join("Users").join("u");
    let tools = Path::new(base).join("Strawberry").join("bin");
    let path = std::env::join_paths([profile.clone(), Path::new(base).join("Users"), tools.clone()]).unwrap();
    let dirs = readable(&profile, &profile.join("state"), Some(path), &[]);
    assert!(dirs.contains(&tools) && !dirs.contains(&profile) && !dirs.iter().any(|dir| profile.starts_with(dir)));
}
