use crate::brand::SLUG;
use super::*;
use serde_json::json;

fn write(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

#[test]
fn json_merge_then_unmerge_leaves_what_the_cli_wrote() {
    let mut home = json!({
        "model": "sonnet",
        "hooks": {"Stop": [{"hooks": [{"type": "command", "command": crate::app_slug!()}]}]}
    });
    let layer = json!({
        "permissions": {"defaultMode": "auto"},
        "hooks": {
            "Stop": [{"hooks": [{"type": "command", "command": "mine"}]}],
            "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "rtk hook claude"}]}]
        }
    });
    json_merge(&mut home, &layer);
    assert_eq!(home["permissions"]["defaultMode"], "auto");
    assert_eq!(home["hooks"]["Stop"].as_array().unwrap().len(), 2);
    assert_eq!(home["model"], "sonnet");
    // Merging twice adds nothing.
    let once = home.clone();
    json_merge(&mut home, &layer);
    assert_eq!(home, once);
    json_unmerge(&mut home, &layer);
    assert_eq!(
        home,
        json!({
            "model": "sonnet",
            "hooks": {"Stop": [{"hooks": [{"type": "command", "command": crate::app_slug!()}]}]}
        })
    );
}

#[test]
fn unmerge_keeps_a_value_changed_since() {
    let mut home = json!({"model": "opus"});
    json_unmerge(&mut home, &json!({"model": "sonnet"}));
    assert_eq!(home["model"], "opus");
}

#[test]
fn files_are_copied_backed_up_once_and_removed_with_the_layer() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let layer = global_dir_in(&state);
    write(&layer.join(".claude/CLAUDE.md"), "global");
    write(&layer.join(".claude/skills/a/SKILL.md"), "skill");
    write(&home.join(".claude/CLAUDE.md"), "scope's own");
    apply_to_home(&state, &home).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".claude/CLAUDE.md")).unwrap(), "global");
    assert_eq!(std::fs::read_to_string(home.join(".claude/skills/a/SKILL.md")).unwrap(), "skill");
    assert_eq!(
        std::fs::read_to_string(home.join(BACKUP_DIR).join(".claude/CLAUDE.md")).unwrap(),
        "scope's own"
    );
    // An agent's edit of its copy is put back at the next spawn, and the
    // backup still holds the scope's original.
    std::fs::write(home.join(".claude/CLAUDE.md"), "tampered").unwrap();
    apply_to_home(&state, &home).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".claude/CLAUDE.md")).unwrap(), "global");
    assert_eq!(
        std::fs::read_to_string(home.join(BACKUP_DIR).join(".claude/CLAUDE.md")).unwrap(),
        "scope's own"
    );
    std::fs::remove_dir_all(layer.join(".claude/skills")).unwrap();
    apply_to_home(&state, &home).unwrap();
    assert!(!home.join(".claude/skills/a/SKILL.md").exists());
    assert!(home.join(".claude/CLAUDE.md").is_file());
}

#[test]
fn a_file_that_cannot_be_written_does_not_cost_the_rest_of_the_layer() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let layer = global_dir_in(&state);
    write(&layer.join(".claude/CLAUDE.md"), "global");
    write(&layer.join(".claude/skills/a/SKILL.md"), "skill");
    write(&layer.join(".codex/config.toml"), "[windows]\nsandbox = \"elevated\"\n");
    // A directory where the first file goes: its write fails.
    write(&home.join(".claude/CLAUDE.md/inside"), "x");
    apply_to_home(&state, &home).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".claude/skills/a/SKILL.md")).unwrap(), "skill");
    let codex = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
    assert!(codex.contains("sandbox = \"elevated\""), "{codex}");
    assert!(home.join(MANIFEST).is_file());
}

#[cfg(unix)]
#[test]
fn a_hook_script_stays_executable_in_the_home() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let script = global_dir_in(&state).join(".claude/statusline-mode-hook.sh");
    write(&script, "#!/bin/sh\n");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    write(&global_dir_in(&state).join(".claude/CLAUDE.md"), "global");
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o111;
    apply_to_home(&state, &home).unwrap();
    let dst = home.join(".claude/statusline-mode-hook.sh");
    assert_eq!(mode(&dst), 0o111);
    assert_eq!(mode(&home.join(".claude/CLAUDE.md")), 0);
    // A copy an earlier spawn left non-executable, bytes unchanged, is repaired.
    std::fs::set_permissions(&dst, std::fs::Permissions::from_mode(0o644)).unwrap();
    apply_to_home(&state, &home).unwrap();
    assert_eq!(mode(&dst), 0o111);
}

#[cfg(unix)]
#[test]
fn a_planted_temporary_symlink_cannot_redirect_a_global_write() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let victim = tmp.path().join("victim");
    write(&global_dir_in(&state).join(".codex/AGENTS.md"), "global");
    write(&home.join(".codex/AGENTS.md"), "scope");
    write(&victim, "keep");
    std::os::unix::fs::symlink(&victim, home.join(concat!(".codex/.AGENTS.md.", crate::app_slug!(), "-tmp"))).unwrap();

    apply_to_home(&state, &home).unwrap();

    assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");
    assert_eq!(std::fs::read_to_string(home.join(".codex/AGENTS.md")).unwrap(), "global");
}

/// The directory race (agent_authority reevaluation, item 1): the layer
/// file's directory is opened by handle, so a `.claude` swapped for a
/// link between two applies — or between the open and the write — never
/// redirects the copy. The write lands where the handle points.
#[cfg(unix)]
#[test]
fn a_directory_swapped_between_applies_never_redirects_the_layer() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    write(&global_dir_in(&state).join(".claude/CLAUDE.md"), "global");
    apply_to_home(&state, &home).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".claude/CLAUDE.md")).unwrap(), "global");
    // The agent's move between two spawns.
    std::fs::rename(home.join(".claude"), home.join(".claude.moved")).unwrap();
    std::os::unix::fs::symlink(&outside, home.join(".claude")).unwrap();
    write(&global_dir_in(&state).join(".claude/CLAUDE.md"), "changed");
    apply_to_home(&state, &home).unwrap();
    assert!(!outside.join("CLAUDE.md").exists());
    assert!(std::fs::symlink_metadata(home.join(".claude")).unwrap().file_type().is_symlink());
}

#[cfg(unix)]
#[test]
fn a_symlink_in_the_home_never_steers_a_write_outside_it() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    write(&global_dir_in(&state).join(".claude/CLAUDE.md"), "global");
    write(&global_dir_in(&state).join(".codex/AGENTS.md"), "codex");
    std::os::unix::fs::symlink(&outside, home.join(".claude")).unwrap();
    std::fs::create_dir_all(home.join(".codex")).unwrap();
    std::fs::write(outside.join("victim"), "keep").unwrap();
    std::os::unix::fs::symlink(outside.join("victim"), home.join(".codex/AGENTS.md")).unwrap();
    apply_to_home(&state, &home).unwrap();
    assert!(!outside.join("CLAUDE.md").exists());
    assert_eq!(std::fs::read_to_string(outside.join("victim")).unwrap(), "keep");
    assert_eq!(std::fs::read_to_string(home.join(".codex/AGENTS.md")).unwrap(), "codex");
}

#[test]
fn claude_settings_are_merged_and_taken_back_out() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let layer_file = global_dir_in(&state).join(".claude/settings.json");
    write(&layer_file, r#"{"env": {"A": "1"}, "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "rtk hook claude"}]}]}}"#);
    write(&home.join(".claude/settings.json"), r#"{"model": "opus"}"#);
    apply_to_home(&state, &home).unwrap();
    let merged = read_json(&home.join(".claude/settings.json")).unwrap();
    assert_eq!(merged["model"], "opus");
    assert_eq!(merged["env"]["A"], "1");
    assert_eq!(merged["hooks"]["PreToolUse"][0]["matcher"], "Bash");
    write(&layer_file, r#"{"env": {"B": "2"}}"#);
    apply_to_home(&state, &home).unwrap();
    let merged = read_json(&home.join(".claude/settings.json")).unwrap();
    assert_eq!(merged, json!({"model": "opus", "env": {"B": "2"}}));
    std::fs::remove_file(&layer_file).unwrap();
    apply_to_home(&state, &home).unwrap();
    assert_eq!(read_json(&home.join(".claude/settings.json")).unwrap(), json!({"model": "opus"}));
}

#[test]
fn codex_config_gains_the_mcp_servers_and_keeps_its_own_trust() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let layer_file = global_dir_in(&state).join(".codex/config.toml");
    write(&layer_file, "[mcp_servers.docs]\ncommand = \"docs-mcp\"\nargs = [\"--stdio\"]\n");
    write(
        &home.join(".codex/config.toml"),
        concat!("model = \"gpt-5\"\n\n[projects.\"/work/p\"]\ntrust_level = \"trusted\"\n\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = \"command\"\ncommand = '", crate::app_slug!(), "'\n"),
    );
    apply_to_home(&state, &home).unwrap();
    let text = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
    let doc: toml_edit::DocumentMut = text.parse().expect("still valid TOML");
    assert_eq!(doc["mcp_servers"]["docs"]["command"].as_str(), Some("docs-mcp"));
    assert_eq!(doc["projects"]["/work/p"]["trust_level"].as_str(), Some("trusted"));
    assert_eq!(doc["model"].as_str(), Some("gpt-5"));
    assert!(text.contains(concat!("command = '", crate::app_slug!(), "'")));
    // Idempotent.
    apply_to_home(&state, &home).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".codex/config.toml")).unwrap(), text);
    std::fs::remove_file(&layer_file).unwrap();
    apply_to_home(&state, &home).unwrap();
    let doc: toml_edit::DocumentMut = std::fs::read_to_string(home.join(".codex/config.toml"))
        .unwrap()
        .parse()
        .unwrap();
    assert!(doc.get("mcp_servers").is_none());
    assert_eq!(doc["projects"]["/work/p"]["trust_level"].as_str(), Some("trusted"));
}

#[test]
fn the_codex_auto_review_switch_edits_one_key_and_reaches_every_home() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let layer = global_dir_in(&state);
    let layer_file = layer.join(".codex/config.toml");
    write(&home.join(".codex/config.toml"), "approvals_reviewer = \"user\"\nmodel = \"gpt-5\"\n");
    // From nothing: on writes the key, off names the user as the reviewer.
    assert!(!codex_auto_review_in(&layer));
    set_codex_auto_review_in(&state, true).unwrap();
    assert!(codex_auto_review_in(&layer));
    apply_to_home(&state, &home).unwrap();
    let doc: toml_edit::DocumentMut =
        std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().parse().unwrap();
    assert_eq!(doc["approvals_reviewer"].as_str(), Some("auto_review"));
    assert_eq!(doc["model"].as_str(), Some("gpt-5"));
    set_codex_auto_review_in(&state, false).unwrap();
    assert!(!codex_auto_review_in(&layer));
    apply_to_home(&state, &home).unwrap();
    let doc: toml_edit::DocumentMut =
        std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().parse().unwrap();
    assert_eq!(doc["approvals_reviewer"].as_str(), Some("user"));
    assert_eq!(doc["model"].as_str(), Some("gpt-5"));
    // An imported config keeps its comments and tables around the key.
    let imported = "# mine\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n";
    write(&layer_file, imported);
    set_codex_auto_review_in(&state, true).unwrap();
    let text = std::fs::read_to_string(&layer_file).unwrap();
    assert!(text.contains("# mine") && text.contains("[mcp_servers.docs]"));
    set_codex_auto_review_in(&state, false).unwrap();
    assert_eq!(
        std::fs::read_to_string(&layer_file).unwrap(),
        format!("approvals_reviewer = \"user\"\n{imported}")
    );
    // A reviewer the user named is not the switch's to remove.
    write(&layer_file, "approvals_reviewer = \"user\"\n");
    set_codex_auto_review_in(&state, false).unwrap();
    assert_eq!(std::fs::read_to_string(&layer_file).unwrap(), "approvals_reviewer = \"user\"\n");
    // The layer a Windows install holds (the elevated sandbox, a table
    // only) and a home Codex itself wrote: the key lands at the top level
    // of both, never inside `[windows]`.
    write(&layer_file, "[windows]\nsandbox = \"elevated\"\n");
    write(
        &home.join(".codex/config.toml"),
        "model = \"m\"\n\n[[hooks.Stop]]\n\n[[hooks.Stop.hooks]]\ntype = \"command\"\ncommand = 'x'\n\n[windows]\nsandbox = \"elevated\"\n\n[tui]\nscreen_reader_detection_done = true\n",
    );
    set_codex_auto_review_in(&state, true).unwrap();
    assert!(codex_auto_review_in(&layer), "{}", std::fs::read_to_string(&layer_file).unwrap());
    apply_to_home(&state, &home).unwrap();
    let text = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
    let doc: toml_edit::DocumentMut = text.parse().unwrap();
    assert_eq!(doc["approvals_reviewer"].as_str(), Some("auto_review"), "{text}");
    assert_eq!(doc["windows"]["sandbox"].as_str(), Some("elevated"), "{text}");
    assert!(doc["windows"].get("approvals_reviewer").is_none(), "{text}");
    // A broken config is refused, not overwritten.
    write(&layer_file, "not = [toml");
    assert!(set_codex_auto_review_in(&state, true).is_err());
    assert_eq!(std::fs::read_to_string(&layer_file).unwrap(), "not = [toml");
}

#[test]
fn codex_asks_the_user_in_a_home_where_nobody_chose_a_reviewer() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let file = home.join(".codex/config.toml");
    let spawn = || {
        apply_to_home(&state, &home).unwrap();
        default_codex_reviewer(&home).unwrap();
        std::fs::read_to_string(&file).unwrap()
    };
    // Untouched switch, no config yet; a second spawn changes nothing.
    assert_eq!(spawn(), "approvals_reviewer = \"user\"\n");
    assert_eq!(spawn(), "approvals_reviewer = \"user\"\n");
    // Codex's own config keeps its comments and tables; the key goes on top.
    let own = "# mine\nmodel = \"m\"\n\n[tui]\nx = true\n";
    write(&file, own);
    let text = spawn();
    let doc: toml_edit::DocumentMut = text.parse().unwrap();
    assert_eq!(doc["approvals_reviewer"].as_str(), Some("user"), "{text}");
    assert!(text.contains("# mine") && doc["tui"].get("approvals_reviewer").is_none(), "{text}");
    // The switch wins while it is on, and off is the user again.
    set_codex_auto_review_in(&state, true).unwrap();
    assert!(spawn().contains("approvals_reviewer = \"auto_review\""));
    set_codex_auto_review_in(&state, false).unwrap();
    assert!(spawn().contains("approvals_reviewer = \"user\""));
    // Also for a layer an earlier build's "off" left without the key.
    set_codex_auto_review_in(&state, true).unwrap();
    spawn();
    std::fs::remove_file(global_dir_in(&state).join(".codex/config.toml")).unwrap();
    assert!(spawn().contains("approvals_reviewer = \"user\""));
    // A reviewer this home names itself is not replaced.
    write(&file, "approvals_reviewer = \"auto_review\"\n");
    assert_eq!(spawn(), "approvals_reviewer = \"auto_review\"\n");
    // A broken config is left as it is.
    write(&file, "not = [toml");
    assert!(default_codex_reviewer(&home).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "not = [toml");
}

#[test]
fn codex_prefers_mxc_where_the_elevated_sandbox_was_never_set_up() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let file = home.join(".codex/config.toml");
    let spawn = || {
        apply_to_home(&state, &home).unwrap();
        default_codex_windows_sandbox(&home).unwrap();
        std::fs::read_to_string(&file).unwrap()
    };
    // No config, and a config that asks for no elevated sandbox: untouched.
    default_codex_windows_sandbox(&home).unwrap();
    assert!(!file.exists());
    for own in ["model = \"m\"\n", "[windows]\nsandbox = \"unelevated\"\n"] {
        write(&file, own);
        assert_eq!(spawn(), own);
    }
    // The layer's `elevated` in a new home: MXC first, the setting kept as
    // the fallback; a second spawn changes nothing.
    write(&file, "# mine\n[features]\nx = true\n");
    write(&global_dir_in(&state).join(".codex/config.toml"), "[windows]\nsandbox = \"elevated\"\n");
    let text = spawn();
    let doc: toml_edit::DocumentMut = text.parse().unwrap();
    assert_eq!(doc["features"]["prefer_mxc"].as_bool(), Some(true), "{text}");
    assert_eq!(doc["features"]["x"].as_bool(), Some(true), "{text}");
    assert_eq!(doc["windows"]["sandbox"].as_str(), Some("elevated"), "{text}");
    assert!(text.contains("# mine"), "{text}");
    assert_eq!(spawn(), text);
    // The user's own answer stays (the layer merge may reorder the tables).
    let prefers = |text: &str| {
        let doc: toml_edit::DocumentMut = text.parse().unwrap();
        assert_eq!(doc["windows"]["sandbox"].as_str(), Some("elevated"), "{text}");
        doc.get("features").and_then(|f| f.get("prefer_mxc")).and_then(|v| v.as_bool())
    };
    let refused = "[windows]\nsandbox = \"elevated\"\n\n[features]\nprefer_mxc = false\n";
    write(&file, refused);
    assert_eq!(prefers(&spawn()), Some(false));
    // So does a home where the setup went through.
    let elevated = "[windows]\nsandbox = \"elevated\"\n";
    write(&file, elevated);
    write(&home.join(".codex/.sandbox/setup_marker.json"), "{\"version\": 5}");
    assert_eq!(prefers(&spawn()), None);
    // A broken config is left as it is.
    write(&file, "not = [toml");
    assert!(default_codex_windows_sandbox(&home).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "not = [toml");
}

#[test]
fn the_opencode_warming_switch_edits_one_key_and_reaches_every_home() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let layer = global_dir_in(&state);
    let rel = Path::new(".config").join("opencode").join("opencode.json");
    let layer_file = layer.join(&rel);
    let home_file = home.join(&rel);
    // The home's own config: Tabtivity's instructions and the user's model.
    write(&home_file, r#"{"model": "anthropic/claude-sonnet-5", "instructions": ["hint.md"]}"#);
    assert!(!opencode_warming_in(&layer));
    set_opencode_warming_in(&state, true).unwrap();
    assert!(opencode_warming_in(&layer));
    apply_to_home(&state, &home).unwrap();
    let merged = read_json(&home_file).unwrap();
    assert_eq!(merged["warming"], json!(true));
    assert_eq!(merged["model"], "anthropic/claude-sonnet-5");
    assert_eq!(merged["instructions"], json!(["hint.md"]));
    // Off removes the file it created and takes the key back out of the home.
    set_opencode_warming_in(&state, false).unwrap();
    assert!(!layer_file.exists());
    apply_to_home(&state, &home).unwrap();
    assert_eq!(
        read_json(&home_file).unwrap(),
        json!({"model": "anthropic/claude-sonnet-5", "instructions": ["hint.md"]})
    );
    // The user's own warming settings count as on and survive switching on.
    let own = r#"{"warming": {"duration": "10 minutes"}, "share": "disabled"}"#;
    write(&layer_file, own);
    assert!(opencode_warming_in(&layer));
    set_opencode_warming_in(&state, true).unwrap();
    assert_eq!(std::fs::read_to_string(&layer_file).unwrap(), own);
    set_opencode_warming_in(&state, false).unwrap();
    assert_eq!(read_json(&layer_file).unwrap(), json!({"share": "disabled"}));
    // `false` is off.
    write(&layer_file, r#"{"warming": false}"#);
    assert!(!opencode_warming_in(&layer));
    // A broken config is refused, not overwritten.
    write(&layer_file, "{ not json");
    assert!(set_opencode_warming_in(&state, true).is_err());
    assert_eq!(std::fs::read_to_string(&layer_file).unwrap(), "{ not json");
    write(&layer_file, "[1]");
    assert!(set_opencode_warming_in(&state, true).is_err());
}

#[test]
fn a_layer_copy_that_became_merged_is_never_removed_from_the_home() {
    // An earlier build copied a layer `opencode.json` whole and recorded
    // it under `files`; now it is merged, and the sweep of files no longer
    // copied must not delete the home's config.
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let rel = Path::new(".config").join("opencode").join("opencode.json");
    write(&global_dir_in(&state).join(&rel), r#"{"warming": true}"#);
    write(&home.join(&rel), r#"{"warming": true, "instructions": ["hint.md"]}"#);
    let manifest = Manifest { files: vec![".config/opencode/opencode.json".into()], merged: BTreeMap::new() };
    write(&home.join(MANIFEST), &serde_json::to_string(&manifest).unwrap());
    apply_to_home(&state, &home).unwrap();
    assert_eq!(read_json(&home.join(&rel)).unwrap(), json!({"warming": true, "instructions": ["hint.md"]}));
}

#[test]
fn an_empty_layer_leaves_a_home_untouched() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    apply_to_home(&state, &home).unwrap();
    assert!(!home.join(MANIFEST).exists());
}

#[test]
fn import_sources_name_only_folders_holding_something_to_take() {
    let tmp = tempfile::tempdir().unwrap();
    let user = tmp.path().join("user");
    assert!(import_sources_in(&user).is_empty());
    write(&user.join(".claude").join("CLAUDE.md"), "mine");
    write(&user.join(".config").join("opencode").join("plugins").join("rtk.ts"), "x");
    // Not config: a transcript folder, a CLI's own bundled skills, state.
    write(&user.join(".gemini").join("tmp").join("chat.json"), "{}");
    write(&user.join(".codex").join("skills").join(".system").join("a.md"), "x");
    write(&user.join(".claude.json"), r#"{"numStartups":3}"#);
    assert_eq!(import_sources_in(&user), [".claude", ".config/opencode"]);
    // Nothing was copied anywhere by asking.
    assert!(!tmp.path().join("state").exists());

    let mcp = tmp.path().join("mcp");
    write(&mcp.join(".claude.json"), r#"{"mcpServers":{"x":{"command":"y"}}}"#);
    assert_eq!(import_sources_in(&mcp), [".claude"]);
}

#[test]
fn first_start_imports_once_and_never_over_a_filled_layer() {
    let tmp = tempfile::tempdir().unwrap();
    let user = tmp.path().join("user");
    write(&user.join(".claude/CLAUDE.md"), "mine");
    let state = tmp.path().join("state");
    import_once_in(&state, &user);
    assert!(global_dir_in(&state).join(".claude/CLAUDE.md").is_file());
    // Never again: a file the user removes from the layer stays removed.
    std::fs::remove_file(global_dir_in(&state).join(".claude/CLAUDE.md")).unwrap();
    import_once_in(&state, &user);
    assert!(!global_dir_in(&state).join(".claude/CLAUDE.md").exists());

    // A layer the user already filled is left alone.
    let filled = tmp.path().join("filled");
    write(&global_dir_in(&filled).join(".codex/AGENTS.md"), "layer");
    import_once_in(&filled, &user);
    assert!(!global_dir_in(&filled).join(".claude/CLAUDE.md").exists());
}

#[test]
fn import_takes_config_and_leaves_logins_state_and_app_hooks() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let user = tmp.path().join("user");
    let hooks = state.join("hooks").join(concat!(crate::app_slug!(), "_session_start.sh"));
    let hooks = hooks.to_string_lossy();
    write(&user.join(".claude/CLAUDE.md"), "@RTK.md");
    write(&user.join(".claude/RTK.md"), "rtk");
    write(&user.join(".claude/statusline.sh"), "#!/bin/sh");
    write(&user.join(".claude/.credentials.json"), "{\"token\":1}");
    write(&user.join(".claude/history.jsonl"), "{}");
    write(&user.join(".claude/skills/s/SKILL.md"), "skill");
    write(&user.join(".codex/skills/.system/x.md"), "bundled");
    write(&user.join(".agents/skills/shared/SKILL.md"), "shared skill");
    write(&user.join(".codex/AGENTS.md"), "codex\n@/home/u/.codex/RTK.md");
    write(&user.join(".codex/RTK.md"), "rtk");
    write(&user.join(".codex/auth.json"), "{}");
    // What `rtk init -g` leaves for the other CLIs.
    write(&user.join(".gemini/hooks/rtk-hook-gemini.sh"), "#!/bin/bash\nexec rtk hook gemini");
    write(&user.join(".gemini/config/skills/agy-skill/SKILL.md"), "agy skill");
    write(&user.join(".gemini/config/plugins/rtk/plugin.json"), r#"{"name": "rtk"}"#);
    write(&user.join(".gemini/config/plugins/rtk/hooks.json"), r#"{"rtk-rewrite": {"enabled": true}}"#);
    write(
        &user.join(".codex/hooks.json"),
        &json!({"hooks": {
            "SessionStart": [{"hooks": [{"type": "command", "command": hooks}]}],
            "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "rtk hook codex"}]}]
        }})
        .to_string(),
    );
    write(
        &user.join(".cursor/hooks.json"),
        r#"{"version": 1, "hooks": {"preToolUse": [{"command": "rtk hook cursor", "matcher": "Shell"}]}}"#,
    );
    write(
        &user.join(".vibe/hooks.toml"),
        &format!(
            "[[hooks]]\nname = \"{SLUG}-session\"\ntype = \"post_agent\"\ncommand = '{hooks}'\n\n[[hooks]]\nname = \"rtk-rewrite\"\ntype = \"pre_tool\"\nmatch = \"bash\"\ncommand = \"rtk hook vibe\"\n"
        ),
    );
    write(
        &user.join(".claude/settings.json"),
        &json!({
            "model": "opus",
            "hooks": {
                "SessionStart": [{"hooks": [{"type": "command", "command": hooks}]}],
                "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "rtk hook claude"}]}]
            }
        })
        .to_string(),
    );
    write(
        &user.join(".claude.json"),
        r#"{"oauthAccount": {"emailAddress": "a@b"}, "mcpServers": {"m": {"command": "x"}}, "projects": {}}"#,
    );
    write(
        &user.join(".codex/config.toml"),
        &format!(
            "model = \"gpt-5\"\n[projects.\"/p\"]\ntrust_level = \"trusted\"\n[mcp_servers.m]\ncommand = \"x\"\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = \"command\"\ncommand = '{hooks}'\n[hooks.state.\"x\"]\nenabled = true\n"
        ),
    );
    let report = import_from_user_home_in(&state, &user).unwrap();
    assert_eq!(report, ImportReport { files: 11, configs: 6 });
    let layer = global_dir_in(&state);
    assert!(layer.join(".claude/CLAUDE.md").is_file());
    assert!(layer.join(".claude/RTK.md").is_file());
    assert!(layer.join(".claude/statusline.sh").is_file());
    assert!(layer.join(".claude/skills/s/SKILL.md").is_file());
    assert!(layer.join(".agents/skills/shared/SKILL.md").is_file());
    assert!(!layer.join(".claude/.credentials.json").exists());
    assert!(!layer.join(".claude/history.jsonl").exists());
    assert!(!layer.join(".codex/skills/.system").exists());
    assert!(!layer.join(".codex/auth.json").exists());
    let settings = read_json(&layer.join(".claude/settings.json")).unwrap();
    assert!(settings["hooks"].get("SessionStart").is_none());
    assert_eq!(settings["hooks"]["PreToolUse"][0]["matcher"], "Bash");
    assert_eq!(read_json(&layer.join(".claude.json")).unwrap(), json!({"mcpServers": {"m": {"command": "x"}}}));
    let codex = std::fs::read_to_string(layer.join(".codex/config.toml")).unwrap();
    let doc: toml_edit::DocumentMut = codex.parse().unwrap();
    assert!(doc.get("projects").is_none());
    assert!(doc.get("hooks").is_none());
    assert_eq!(doc["mcp_servers"]["m"]["command"].as_str(), Some("x"));
    assert!(layer.join(".codex/RTK.md").is_file());
    assert!(layer.join(".gemini/hooks/rtk-hook-gemini.sh").is_file());
    assert!(layer.join(".gemini/config/skills/agy-skill/SKILL.md").is_file());
    assert!(layer.join(".gemini/config/plugins/rtk/plugin.json").is_file());
    assert!(layer.join(".gemini/config/plugins/rtk/hooks.json").is_file());
    let codex_hooks = read_json(&layer.join(".codex/hooks.json")).unwrap();
    assert!(codex_hooks["hooks"].get("SessionStart").is_none());
    assert_eq!(codex_hooks["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "rtk hook codex");
    assert_eq!(
        read_json(&layer.join(".cursor/hooks.json")).unwrap()["hooks"]["preToolUse"][0]["command"],
        "rtk hook cursor"
    );
    let vibe: toml_edit::DocumentMut =
        std::fs::read_to_string(layer.join(".vibe/hooks.toml")).unwrap().parse().unwrap();
    let vibe_hooks = vibe["hooks"].as_array_of_tables().unwrap();
    assert_eq!(vibe_hooks.len(), 1);
    assert_eq!(vibe_hooks.get(0).unwrap()["name"].as_str(), Some("rtk-rewrite"));
}

#[test]
fn a_local_model_home_gets_the_layer_without_rtk() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let layer = global_dir_in(&state);
    let homes = state.join("agent-homes");
    let scope = homes.join("p1");
    let local = crate::services::agent_home::local_model_home_in(&state, "p1");
    std::fs::create_dir_all(&scope).unwrap();
    std::fs::create_dir_all(&local).unwrap();
    // What `rtk init -g` leaves, imported into the layer — first applied
    // as an older build did, so the local home already holds it all.
    write(&layer.join(".claude/CLAUDE.md"), "mine\n@RTK.md\nmore\n"); // privacy-check: ok — an @-import line, not an address
    write(&layer.join(".claude/RTK.md"), "rtk");
    write(&layer.join(".codex/AGENTS.md"), "codex\n@/home/u/.codex/RTK.md\n");
    write(&layer.join(".gemini/hooks/rtk-hook-gemini.sh"), "#!/bin/bash\nexec rtk hook gemini");
    write(&layer.join(".config/opencode/plugins/rtk.ts"), "x");
    write(&layer.join(".claude/skills/s/SKILL.md"), "skill");
    let pre = json!({"matcher": "Bash", "hooks": [{"type": "command", "command": "rtk hook claude"}]});
    let stop = json!({"hooks": [{"type": "command", "command": "mine"}]});
    write(
        &layer.join(".claude/settings.json"),
        &json!({"model": "opus", "hooks": {"PreToolUse": [pre.clone()], "Stop": [stop.clone()]}}).to_string(),
    );
    write(
        &layer.join(".gemini/settings.json"),
        &json!({"hooks": {"BeforeTool": [{"matcher": "run_shell_command", "hooks": [
            {"type": "command", "command": "~/.gemini/hooks/rtk-hook-gemini.sh"}
        ]}]}})
        .to_string(),
    );
    write(&layer.join(".cursor/hooks.json"), r#"{"version": 1, "hooks": {"preToolUse": [{"command": "rtk hook cursor", "matcher": "Shell"}]}}"#);
    write(
        &layer.join(".vibe/hooks.toml"),
        "[[hooks]]\nname = \"rtk-rewrite\"\ntype = \"pre_tool\"\nmatch = \"bash\"\ncommand = \"rtk hook vibe\"\n",
    );
    write(&local.join(".vibe/hooks.toml"), "[[hooks]]\nname = \"own\"\ntype = \"post_agent\"\ncommand = \"x\"\n");
    let older = local.with_file_name("older");
    std::fs::rename(&local, &older).unwrap();
    apply_to_home(&state, &older).unwrap();
    std::fs::rename(&older, &local).unwrap();
    assert!(local.join(".claude/RTK.md").is_file());

    apply_to_home(&state, &scope).unwrap();
    apply_to_home(&state, &local).unwrap();

    // The scope's own home keeps all of it.
    assert!(scope.join(".claude/RTK.md").is_file());
    assert!(scope.join(".config/opencode/plugins/rtk.ts").is_file());
    assert_eq!(std::fs::read_to_string(scope.join(".claude/CLAUDE.md")).unwrap(), "mine\n@RTK.md\nmore\n"); // privacy-check: ok
    assert_eq!(read_json(&scope.join(".claude/settings.json")).unwrap()["hooks"]["PreToolUse"], json!([pre]));

    // The local-model home: no rtk file, import, hook or plugin; the rest is there.
    for gone in [".claude/RTK.md", ".gemini/hooks/rtk-hook-gemini.sh", ".config/opencode/plugins/rtk.ts"] {
        assert!(!local.join(gone).exists(), "{gone}");
    }
    assert!(local.join(".claude/skills/s/SKILL.md").is_file());
    assert_eq!(std::fs::read_to_string(local.join(".claude/CLAUDE.md")).unwrap(), "mine\nmore\n");
    assert_eq!(std::fs::read_to_string(local.join(".codex/AGENTS.md")).unwrap(), "codex\n");
    assert_eq!(
        read_json(&local.join(".claude/settings.json")).unwrap(),
        json!({"model": "opus", "hooks": {"Stop": [stop]}})
    );
    assert_eq!(read_json(&local.join(".gemini/settings.json")).unwrap(), json!({}));
    assert_eq!(read_json(&local.join(".cursor/hooks.json")).unwrap(), json!({"version": 1}));
    let vibe: toml_edit::DocumentMut =
        std::fs::read_to_string(local.join(".vibe/hooks.toml")).unwrap().parse().unwrap();
    let names: Vec<_> = vibe["hooks"].as_array_of_tables().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["own"]);
}

#[test]
fn import_skips_a_codex_hooks_file_holding_only_app_hooks() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let user = tmp.path().join("user");
    let hooks = state.join("hooks").join(concat!(crate::app_slug!(), "_session_start.sh"));
    write(
        &user.join(".codex/hooks.json"),
        &json!({"hooks": {"Stop": [{"hooks": [{"type": "command", "command": hooks.to_string_lossy()}]}]}})
            .to_string(),
    );
    import_from_user_home_in(&state, &user).unwrap();
    assert!(!global_dir_in(&state).join(".codex/hooks.json").exists());
}

#[test]
fn a_codex_hook_from_the_layer_joins_the_homes_own_and_leaves_with_it() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let rtk = json!({"matcher": "Bash", "hooks": [{"type": "command", "command": "rtk hook codex"}]});
    write(&global_dir_in(&state).join(".codex/hooks.json"), &json!({"hooks": {"PreToolUse": [rtk.clone()]}}).to_string());
    let own = json!({"matcher": "*", "hooks": [{"type": "command", "command": "own"}]});
    write(&home.join(".codex/hooks.json"), &json!({"hooks": {"PreToolUse": [own.clone()]}}).to_string());
    apply_to_home(&state, &home).unwrap();
    assert_eq!(read_json(&home.join(".codex/hooks.json")).unwrap()["hooks"]["PreToolUse"], json!([own.clone(), rtk]));
    std::fs::remove_file(global_dir_in(&state).join(".codex/hooks.json")).unwrap();
    apply_to_home(&state, &home).unwrap();
    assert_eq!(read_json(&home.join(".codex/hooks.json")).unwrap()["hooks"]["PreToolUse"], json!([own]));
}

#[test]
fn a_vibe_hook_from_the_layer_joins_the_homes_own() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    write(
        &global_dir_in(&state).join(".vibe/hooks.toml"),
        "[[hooks]]\nname = \"rtk-rewrite\"\ntype = \"pre_tool\"\ncommand = \"rtk hook vibe\"\n",
    );
    let own = concat!("# ", crate::app_name!(), ": remember the live Vibe session for this tab.\n[[hooks]]\nname = \"", crate::app_slug!(), "-session\"\ntype = \"post_agent\"\ncommand = \"x\"\n");
    write(&home.join(".vibe/hooks.toml"), own);
    apply_to_home(&state, &home).unwrap();
    let doc: toml_edit::DocumentMut =
        std::fs::read_to_string(home.join(".vibe/hooks.toml")).unwrap().parse().unwrap();
    let names: Vec<_> = doc["hooks"]
        .as_array_of_tables()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, [concat!(crate::app_slug!(), "-session"), "rtk-rewrite"]);
    std::fs::remove_file(global_dir_in(&state).join(".vibe/hooks.toml")).unwrap();
    apply_to_home(&state, &home).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".vibe/hooks.toml")).unwrap(), own);
}
