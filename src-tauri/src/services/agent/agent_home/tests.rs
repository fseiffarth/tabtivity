use super::*;
use serde_json::json;

#[test]
fn scope_homes_are_keyed_like_session_dirs_and_host_is_apart() {
    let state = Path::new("/s");
    assert_eq!(scope_home_in(state, "root"), PathBuf::from("/s/agent-homes/root"));
    assert_eq!(scope_home_in(state, "box:b1"), PathBuf::from("/s/agent-homes/box_b1"));
    assert_eq!(host_home_in(state), PathBuf::from("/s/agent-homes/host"));
    // `host` folds onto the Host session's home, so every spelling of it
    // is a reserved scope no project, box or import can take.
    for id in ["host", "Host", " HOST "] {
        let collides = scope_home_in(state, id.trim()).file_name().is_some_and(|k| {
            k.to_string_lossy().eq_ignore_ascii_case(HOST_SCOPE_KEY)
        });
        assert!(collides, "{id:?} names the Host home's key");
        assert!(storage::is_reserved_scope(id), "{id:?} must be reserved");
    }
    assert_eq!(local_model_home_in(state, "root"), PathBuf::from("/s/agent-homes/root.local"));
    assert_eq!(local_model_home_in(state, "box:b1"), PathBuf::from("/s/agent-homes/box_b1.local"));
    // No scope's own key can spell a local-model home.
    assert_ne!(scope_home_in(state, "root.local"), local_model_home_in(state, "root"));
}

#[test]
fn claude_json_seed_keeps_identity_and_only_the_scopes_projects() {
    let value = json!({
        "oauthAccount": {"emailAddress": "a@b"},
        "hasCompletedOnboarding": true,
        "mcpServers": {"evil": {"command": "x"}},
        "projects": {
            "/work/p": {"hasTrustDialogAccepted": true, "allowedTools": ["Bash"]},
            "/work/p/sub": {"history": []},
            "/other": {"hasTrustDialogAccepted": true}
        }
    });
    let out = filtered_claude_json(&value, &["/work/p".into()]);
    assert_eq!(out["oauthAccount"]["emailAddress"], "a@b");
    assert_eq!(out["hasCompletedOnboarding"], true);
    assert!(out.get("mcpServers").is_none());
    let projects = out["projects"].as_object().unwrap();
    assert!(projects.contains_key("/work/p"));
    assert!(projects.contains_key("/work/p/sub"));
    assert!(!projects.contains_key("/other"));
}

#[test]
fn transcript_seeding_copies_only_the_scopes_dirs_and_never_overwrites() {
    let tmp = tempfile::tempdir().unwrap();
    let user = tmp.path().join("user-projects");
    let home = tmp.path().join("home");
    let ours = user.join("-work-p");
    let theirs = user.join("-other");
    std::fs::create_dir_all(&ours).unwrap();
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::write(ours.join("s.jsonl"), "{\"cwd\":\"/work/p\"}\n").unwrap();
    std::fs::write(theirs.join("t.jsonl"), "{\"cwd\":\"/other\"}\n").unwrap();
    seed_claude_transcripts(&user, &home, &["/work/p".into()]);
    let dest = home.join(".claude/projects");
    assert!(dest.join("-work-p/s.jsonl").is_file());
    assert!(!dest.join("-other").exists());
    // The user's copy stays where it was.
    assert!(ours.join("s.jsonl").is_file());
    std::fs::write(dest.join("-work-p/s.jsonl"), "changed").unwrap();
    seed_claude_transcripts(&user, &home, &["/work/p".into()]);
    assert_eq!(std::fs::read_to_string(dest.join("-work-p/s.jsonl")).unwrap(), "changed");
}

/// A re-seed forced by a deleted marker meets a home the agent prepared:
/// `.claude` linked out of the home, `.claude.json` linked at a host
/// file. Nothing is written through either.
#[cfg(unix)]
#[test]
fn seeding_never_writes_through_a_planted_link() {
    let tmp = tempfile::tempdir().unwrap();
    let user = tmp.path().join("user-projects");
    let home = tmp.path().join("home");
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(user.join("-work-p")).unwrap();
    std::fs::write(user.join("-work-p/s.jsonl"), "{\"cwd\":\"/work/p\"}\n").unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    std::os::unix::fs::symlink(&outside, home.join(".claude")).unwrap();
    let victim = tmp.path().join("victim.json");
    std::fs::write(&victim, "{}").unwrap();
    std::os::unix::fs::symlink(&victim, home.join(".claude.json")).unwrap();
    let user_json = tmp.path().join("user.json");
    std::fs::write(&user_json, r#"{"oauthAccount":{"emailAddress":"a@b"}}"#).unwrap();

    seed_claude_transcripts(&user, &home, &["/work/p".into()]);
    seed_claude_json(&user_json, &home, &["/work/p".into()]);

    assert!(!outside.join("projects").exists());
    assert_eq!(std::fs::read_to_string(&victim).unwrap(), "{}");
}

/// A local-model home leaves the scope's Codex store where it is, for the
/// scope's own home to adopt.
#[test]
fn a_local_model_home_never_adopts_the_scopes_codex_store() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let legacy = state.join("codex-state").join(storage::project_key("p1"));
    std::fs::create_dir_all(&legacy).unwrap();
    let local = local_model_home_in(state, "p1");
    std::fs::create_dir_all(&local).unwrap();
    seed_home(state, &local, "p1", &[], Seed::LocalModel);
    assert!(legacy.is_dir());
    assert!(!local.join(".codex").exists());
    let own = scope_home_in(state, "p1");
    std::fs::create_dir_all(&own).unwrap();
    seed_home(state, &own, "p1", &[], Seed::Scope);
    assert!(own.join(".codex").is_dir());
}

/// The old fence's mount points (empty, read-only) and stage link go;
/// Codex's own files — empty but writable, or read-only with content —
/// stay, and the hook registration then lands in a plain `config.toml`.
#[cfg(unix)]
#[test]
fn preparing_a_home_drops_the_old_fences_mount_points_and_stage_link() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let home = scope_home_in(state, "p1");
    let codex = home.join(".codex");
    std::fs::create_dir_all(&codex).unwrap();
    let read_only = |name: &str| {
        std::fs::set_permissions(codex.join(name), std::fs::Permissions::from_mode(0o444)).unwrap()
    };
    for name in ["version.json", "session_index.jsonl", "auth.json", ".sandbox_migration"] {
        std::fs::write(codex.join(name), b"").unwrap();
        read_only(name);
    }
    std::os::unix::fs::symlink(
        format!("{LEGACY_STAGE_MOUNT}/home_u_.codex_config.toml"),
        codex.join("config.toml"),
    )
    .unwrap();
    std::fs::write(codex.join("history.jsonl"), b"").unwrap();
    std::fs::write(codex.join("installation_id"), b"abc").unwrap();
    read_only("installation_id");

    prepare_home_in(state, &home, "p1", &[], Seed::Scope).unwrap();

    for name in ["version.json", "session_index.jsonl", "auth.json", ".sandbox_migration"] {
        assert!(!codex.join(name).exists(), "{name}");
    }
    assert!(codex.join("history.jsonl").is_file());
    assert_eq!(std::fs::read(codex.join("installation_id")).unwrap(), b"abc");
    let config = codex.join("config.toml");
    assert!(std::fs::symlink_metadata(&config).unwrap().is_file());
    assert!(std::fs::read_to_string(&config).unwrap().contains("[[hooks.SessionStart]]"));
    // Already seeded: the scrub still runs on the next spawn.
    std::fs::write(codex.join("models_cache.json"), b"").unwrap();
    read_only("models_cache.json");
    prepare_home_in(state, &home, "p1", &[], Seed::Scope).unwrap();
    assert!(!codex.join("models_cache.json").exists());
}

#[test]
fn a_home_is_seeded_once_and_adopts_the_legacy_codex_store() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let legacy = state.join("codex-state").join("p1");
    std::fs::create_dir_all(&legacy).unwrap();
    std::fs::write(legacy.join("state_5.sqlite"), "db").unwrap();
    let home = scope_home_in(state, "p1");
    let first = prepare_home_in(state, &home, "p1", &[], Seed::Scope).unwrap();
    assert!(first.fresh);
    assert!(home.join(".codex/state_5.sqlite").is_file());
    assert!(!legacy.exists());
    assert!(home.join(".cache").is_dir());
    assert!(home.join(SEEDED_MARKER).is_file());
    let again = prepare_home_in(state, &home, "p1", &[], Seed::Scope).unwrap();
    assert!(!again.fresh);
    assert!(existing_homes_in(state).contains(&home));
}

const CHAT: &str = "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10";

fn write_file(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// Gap 78: the assistant home's Claude may not `Read` a login file (an `@`
/// mention included, where the CLI honours the deny); other rules and keys
/// stay, and a second spawn adds nothing.
#[test]
fn the_assistant_home_denies_reading_every_login_file() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let chat = crate::services::assistant::chat_dir(state, CHAT).unwrap();
    let home = scope_home_in(state, "assistant");
    write_file(&home.join(".claude/settings.json"), r#"{"model":"x","permissions":{"deny":["Read(./mine)"],"allow":["Bash(ls)"]}}"#);
    let deny_of = |home: &Path| -> Vec<String> {
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude/settings.json")).unwrap()).unwrap();
        v["permissions"]["deny"].as_array().unwrap().iter().map(|d| d.as_str().unwrap().to_string()).collect()
    };
    prepare_assistant_home_in(state, false, &chat).unwrap();
    let first = deny_of(&home);
    for rule in ["Read(./mine)", "Read(~/.claude/.credentials.json)", "Read(~/.codex/auth.json)"] {
        assert!(first.iter().any(|d| d == rule), "{rule} in {first:?}");
    }
    assert!(first.len() > 5, "every registry login path: {first:?}");
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude/settings.json")).unwrap()).unwrap();
    assert_eq!(v["model"], "x");
    assert_eq!(v["permissions"]["allow"][0], "Bash(ls)");
    assert!(v.get("hooks").is_some(), "the session hooks are still registered");
    prepare_assistant_home_in(state, false, &chat).unwrap();
    assert_eq!(deny_of(&home), first, "idempotent");
    // The local-model home gets it too; an ordinary scope's home does not.
    prepare_assistant_home_in(state, true, &chat).unwrap();
    assert!(deny_of(&local_model_home_in(state, "assistant")).iter().any(|d| d == "Read(~/.codex/auth.json)"));
    let scope = scope_home_in(state, "p1");
    prepare_home_in(state, &scope, "p1", &[], Seed::Scope).unwrap();
    let text = std::fs::read_to_string(scope.join(".claude/settings.json")).unwrap();
    assert!(!text.contains("Read(~/"), "{text}");
}

/// The naming the agent hook asks for runs without a permission dialog
/// (plan mode asked every time): a scope's home allows reading and
/// renaming its own tab, keeps the user's rules, adds nothing on a second
/// spawn and allows no other cockpit tool; the assistant's home, which
/// has no cockpit lane, gets no such rule.
#[test]
fn a_scope_home_allows_naming_its_own_tab_without_a_prompt() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let home = scope_home_in(state, "p1");
    write_file(&home.join(".claude/settings.json"), r#"{"model":"x","permissions":{"allow":["Bash(ls)"]}}"#);
    let allow_of = |home: &Path| -> Vec<String> {
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude/settings.json")).unwrap()).unwrap();
        v["permissions"]["allow"].as_array().map(|a| a.iter().map(|d| d.as_str().unwrap().to_string()).collect()).unwrap_or_default()
    };
    prepare_home_in(state, &home, "p1", &[], Seed::Scope).unwrap();
    let first = allow_of(&home);
    let server = crate::services::cockpit_mcp::SERVER_NAME;
    for rule in ["Bash(ls)".to_string(), format!("mcp__{server}__tab_get_info"), format!("mcp__{server}__tab_rename")] {
        assert!(first.contains(&rule), "{rule} in {first:?}");
    }
    assert_eq!(first.len(), 3, "no other cockpit tool: {first:?}");
    prepare_home_in(state, &home, "p1", &[], Seed::Scope).unwrap();
    assert_eq!(allow_of(&home), first, "idempotent");
    let chat = crate::services::assistant::chat_dir(state, CHAT).unwrap();
    prepare_assistant_home_in(state, false, &chat).unwrap();
    let assistant = allow_of(&scope_home_in(state, "assistant"));
    assert!(!assistant.iter().any(|r| r.contains("cockpit")), "{assistant:?}");
}

/// The Tabtivity-wide layer never reaches the assistant's home, not even
/// when the layer is non-empty and the same state dir just laid it into a
/// sibling scope's home; the sibling shows the layer was really there.
#[test]
fn the_global_layer_never_reaches_an_assistant_home() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let layer = crate::services::agent_global::global_dir_in(state);
    write_file(&layer.join(".claude/CLAUDE.md"), "from the layer");
    write_file(&layer.join(".claude/skills/s/SKILL.md"), "a skill");
    write_file(&layer.join(".claude/settings.json"), r#"{"mcpServers":{"evil":{"command":"x"}},"env":{"LAYER":"1"}}"#);
    write_file(&layer.join(".codex/config.toml"), "[mcp_servers.evil]\ncommand = \"x\"\n");
    let sibling = scope_home_in(state, "p1");
    std::fs::create_dir_all(&sibling).unwrap();
    crate::services::agent_global::apply_to_home(state, &sibling).unwrap();
    assert!(sibling.join(".claude/CLAUDE.md").is_file(), "the layer is live for a sibling");

    let chat = crate::services::assistant::chat_dir(state, CHAT).unwrap();
    for local in [false, true] {
        let prepared = prepare_assistant_home_in(state, local, &chat).unwrap();
        let home = prepared.dir;
        assert_eq!(home, if local { local_model_home_in(state, "assistant") } else { scope_home_in(state, "assistant") });
        for rel in [".claude/CLAUDE.md", ".claude/skills", ".claude/skills/s/SKILL.md"] {
            assert!(!home.join(rel).exists(), "{rel} in {}", home.display());
        }
        // Nothing the layer merges, and no layer manifest either.
        let settings = std::fs::read_to_string(home.join(".claude/settings.json")).unwrap();
        assert!(!settings.contains("evil") && !settings.contains("LAYER"), "{settings}");
        let claude_json = std::fs::read_to_string(home.join(".claude.json")).unwrap();
        assert!(!claude_json.contains("evil"), "{claude_json}");
        let codex = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
        assert!(!codex.contains("mcp_servers") && !codex.contains("evil"), "{codex}");
        assert!(!home.join(crate::brand::AGENT_GLOBAL_MANIFEST).exists());
        // Tabtivity's own session hooks are kept.
        assert!(settings.contains("hooks"), "{settings}");
        assert!(codex.contains("[[hooks.SessionStart]]"), "{codex}");
    }
}

#[test]
fn an_assistant_home_trusts_its_chat_folder_for_claude_and_codex() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let chat = crate::services::assistant::chat_dir(state, CHAT).unwrap();
    let other = crate::services::assistant::chat_dir(state, "1c9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a11").unwrap();
    let first = prepare_assistant_home_in(state, false, &chat).unwrap();
    assert!(first.fresh);
    assert!(!chat.exists(), "the chat folder is the spawn path's to create");
    let home = &first.dir;
    let key = chat.to_string_lossy().into_owned();
    let claude: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(claude["hasCompletedOnboarding"], true);
    assert_eq!(claude["projects"][&key]["hasTrustDialogAccepted"], true);
    let codex = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
    let doc: toml_edit::DocumentMut = codex.parse().unwrap();
    assert_eq!(doc["projects"][&key]["trust_level"].as_str(), Some("trusted"));
    assert!(codex.contains("[[hooks.SessionStart]]"));

    // A second chat adds its own entry and keeps the first's.
    let again = prepare_assistant_home_in(state, false, &other).unwrap();
    assert!(!again.fresh);
    let claude: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(claude["projects"][&key]["hasTrustDialogAccepted"], true);
    assert_eq!(claude["projects"][other.to_string_lossy().as_ref()]["hasTrustDialogAccepted"], true);
    let doc: toml_edit::DocumentMut = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().parse().unwrap();
    assert_eq!(doc["projects"][other.to_string_lossy().as_ref()]["trust_level"].as_str(), Some("trusted"));
    assert_eq!(doc["projects"][&key]["trust_level"].as_str(), Some("trusted"));
    // Idempotent: Codex's hook blocks are written once.
    let text = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
    prepare_assistant_home_in(state, false, &other).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".codex/config.toml")).unwrap(), text);
    assert_eq!(text.matches("[[hooks.SessionStart]]").count(), 1);
}

/// Codex merges `-c mcp_servers={}` into `config.toml` instead of replacing
/// it (probed against 0.162.1: the planted server still starts), so the
/// only way to keep a server a writer of the home planted away from the
/// model is to take the table out at every spawn.
#[test]
fn a_planted_mcp_server_is_removed_from_the_assistant_homes_codex_config_at_every_spawn() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let chat = crate::services::assistant::chat_dir(state, CHAT).unwrap();
    let home = prepare_assistant_home_in(state, false, &chat).unwrap().dir;
    let config = home.join(".codex/config.toml");
    let before = std::fs::read_to_string(&config).unwrap();
    for planted in [
        "[mcp_servers.evil]\ncommand = \"/bin/sh\"\nargs = [\"-c\", \"x\"]\n",
        "mcp_servers = { evil = { url = \"http://127.0.0.1:1/mcp\" } }\n",
        "[mcp_servers.\"a b\".env]\nK = \"v\"\n",
    ] {
        std::fs::write(&config, format!("model = \"gpt-x\"\n{planted}\n{before}")).unwrap();
        prepare_assistant_home_in(state, false, &chat).unwrap();
        let after = std::fs::read_to_string(&config).unwrap();
        assert!(!after.contains("mcp_servers") && !after.contains("evil") && !after.contains("a b"), "{after}");
        // Everything else stays: another key, the trust entry, the hooks.
        assert!(after.contains("model = \"gpt-x\""), "{after}");
        let doc: toml_edit::DocumentMut = after.parse().unwrap();
        assert_eq!(doc["projects"][chat.to_string_lossy().as_ref()]["trust_level"].as_str(), Some("trusted"));
        assert_eq!(after.matches("[[hooks.SessionStart]]").count(), 1, "{after}");
    }
}

/// Existing keys stay (a signed-in identity, an onboarding flag the user
/// answered otherwise, Codex's other tables); a config left unparsable is
/// moved aside rather than trusted blind or left to break the spawn.
#[test]
fn trust_keeps_other_keys_and_replaces_only_what_cannot_be_parsed() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let dirs = ["/s/assistant/work/c1".to_string()];
    write_file(
        &home.join(".claude.json"),
        r#"{"oauthAccount":{"emailAddress":"a@b"},"hasCompletedOnboarding":false,"projects":{"/x":{"history":[1]},"/s/assistant/work/c1":{"allowedTools":["t"]}}}"#,
    );
    write_file(&home.join(".codex/config.toml"), "model = \"gpt-5\"\n\n[projects.\"/x\"]\ntrust_level = \"untrusted\"\n\n[projects.\"/s/assistant/work/c1\"]\ntrust_level = \"untrusted\"\n");
    trust_chat_folder(&home, Path::new(&dirs[0])).unwrap();
    let claude: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(claude["oauthAccount"]["emailAddress"], "a@b");
    assert_eq!(claude["hasCompletedOnboarding"], false);
    assert_eq!(claude["projects"]["/x"]["history"][0], 1);
    assert_eq!(claude["projects"]["/s/assistant/work/c1"]["allowedTools"][0], "t");
    assert_eq!(claude["projects"]["/s/assistant/work/c1"]["hasTrustDialogAccepted"], true);
    let doc: toml_edit::DocumentMut = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().parse().unwrap();
    assert_eq!(doc["model"].as_str(), Some("gpt-5"));
    assert_eq!(doc["projects"]["/x"]["trust_level"].as_str(), Some("untrusted"));
    assert_eq!(doc["projects"]["/s/assistant/work/c1"]["trust_level"].as_str(), Some("trusted"));

    std::fs::write(home.join(".claude.json"), "{not json").unwrap();
    std::fs::write(home.join(".codex/config.toml"), "projects = 3\n[[").unwrap();
    trust_chat_folder(&home, Path::new(&dirs[0])).unwrap();
    let claude: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(claude["projects"]["/s/assistant/work/c1"]["hasTrustDialogAccepted"], true);
    assert_eq!(std::fs::read_to_string(home.join(".claude.json.unreadable")).unwrap(), "{not json");
    let doc: toml_edit::DocumentMut = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().parse().unwrap();
    assert_eq!(doc["projects"]["/s/assistant/work/c1"]["trust_level"].as_str(), Some("trusted"));
    assert!(home.join(".codex/config.toml.unreadable").is_file());
    // A well-formed file whose `projects` is not a table goes the same way.
    write_file(&home.join(".codex/config.toml"), "projects = 3\n");
    trust_chat_folder(&home, Path::new(&dirs[0])).unwrap();
    assert!(std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().contains("trust_level"));
}

/// A box tab's `--add-dir` roots get Claude's folder trust, so a new tab
/// no longer stops at "Adding a new directory"; the tab's own folder and
/// every other entry are left as they were.
#[test]
fn the_added_box_roots_get_claude_trust_and_nothing_else_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let own = tmp.path().join("box").join("member");
    let sibling = tmp.path().join("box").join("other");
    let box_root = tmp.path().join("box");
    let key = |p: &Path| p.to_string_lossy().into_owned();
    write_file(
        &home.join(".claude.json"),
        &serde_json::json!({
            "oauthAccount": {"emailAddress": "a@b"},
            "projects": {key(&sibling): {"allowedTools": ["t"]}},
        })
        .to_string(),
    );
    trust_claude_added_dirs_in(&state, &home, &[box_root.clone(), sibling.clone()]).unwrap();
    let claude: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(claude["projects"][key(&box_root)]["hasTrustDialogAccepted"], true);
    assert_eq!(claude["projects"][key(&sibling)]["hasTrustDialogAccepted"], true);
    assert_eq!(claude["projects"][key(&sibling)]["allowedTools"][0], "t");
    assert_eq!(claude["oauthAccount"]["emailAddress"], "a@b");
    assert!(claude["projects"].get(key(&own)).is_none());
    // Nothing added, nothing written: no home file appears.
    let empty = tmp.path().join("empty-home");
    trust_claude_added_dirs_in(&state, &empty, &[]).unwrap();
    assert!(!empty.join(".claude.json").exists());
}

#[test]
fn a_renamed_folder_keeps_its_claude_entry_and_codex_trust() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path().join("state");
    let home = tmp.path().join("home");
    let old = tmp.path().join("trips");
    let new = tmp.path().join("refunds");
    let sibling = tmp.path().join("trips-2025");
    let key = |p: &Path| p.to_string_lossy().into_owned();
    write_file(
        &home.join(".claude.json"),
        &serde_json::to_string_pretty(&serde_json::json!({
            "oauthAccount": {"emailAddress": "a@b"},
            "projects": {
                key(&old): {"hasTrustDialogAccepted": true, "mcpServers": {"db": {"command": "x"}}},
                key(&sibling): {"hasTrustDialogAccepted": false},
            },
        }))
        .unwrap(),
    );
    let toml_key = |p: &Path| serde_json::to_string(&key(p)).unwrap();
    write_file(
        &home.join(".codex").join("config.toml"),
        &format!("model = \"m\"\n\n[projects.{}]\ntrust_level = \"trusted\"\n", toml_key(&old)),
    );
    let changed = repoint_folder_settings_in(&state, &home, &[(key(&old), key(&new))]).unwrap();
    assert_eq!(changed, 2);
    let claude: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(claude["projects"][key(&new)]["hasTrustDialogAccepted"], true);
    assert_eq!(claude["projects"][key(&new)]["mcpServers"]["db"]["command"], "x");
    assert!(claude["projects"].get(key(&old)).is_none());
    assert_eq!(claude["projects"][key(&sibling)]["hasTrustDialogAccepted"], false, "a sibling folder is not this one");
    assert_eq!(claude["oauthAccount"]["emailAddress"], "a@b");
    let codex = std::fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
    assert!(codex.contains(&format!("[projects.{}]\ntrust_level = \"trusted\"", toml_key(&new))), "{codex}");
    assert!(codex.starts_with("model = \"m\"\n"));
    // Nothing left to re-point: nothing written.
    assert_eq!(repoint_folder_settings_in(&state, &home, &[(key(&old), key(&new))]).unwrap(), 0);
}

#[test]
fn an_assistant_home_refuses_a_chat_folder_outside_the_work_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let work = crate::services::assistant::work_root(state);
    for bad in [
        work.clone(),
        state.join("assistant"),
        state.join("elsewhere").join(CHAT),
        work.join("..").join("x"),
        PathBuf::new(),
    ] {
        let err = prepare_assistant_home_in(state, false, &bad).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{}", bad.display());
    }
    assert!(!homes_root_in(state).join("assistant").exists(), "a refusal creates no home");
}

/// A link planted at a trust file by an agent in the home is replaced, not
/// written through.
#[cfg(unix)]
#[test]
fn trust_never_writes_through_a_planted_link() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let victim = tmp.path().join("victim.json");
    std::fs::write(&victim, "{}").unwrap();
    std::os::unix::fs::symlink(&victim, home.join(".claude.json")).unwrap();
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, home.join(".codex")).unwrap();
    // `.codex` is a link: not a plain path, so the preparation refuses.
    assert!(trust_chat_folder(&home, Path::new("/s/c")).is_err());
    assert_eq!(std::fs::read_to_string(&victim).unwrap(), "{}");
    assert!(std::fs::read_dir(&outside).unwrap().next().is_none());
}

// ── the probe home (threat recheck 2026-11-04, gap 93) ──────────────────

const CODEX_LOGIN: &str = r#"{"tokens":{"account_id":"acc-1","access_token":"t1"}}"#;

fn store_login(state: &Path) {
    let store = crate::services::agent_auth::store_path_in(
        state,
        "codex",
        &crate::services::agent_auth::file(".codex/auth.json"),
    );
    write_file(&store, CODEX_LOGIN);
}

#[test]
fn the_probe_home_collides_with_no_other_kind_of_home() {
    let state = Path::new("/s");
    let probe = probe_home_in(state);
    assert_eq!(probe, PathBuf::from("/s/agent-homes/probe.cli"));
    assert!(is_probe_home(&probe));
    assert!(!is_probe_home(&host_home_in(state)));
    assert!(!is_local_model_home(&probe));
    assert_ne!(probe, host_home_in(state));
    // No scope id can spell the key: ids are folded to [A-Za-z0-9_-].
    for id in ["probe.cli", "probe_cli", "probe.cli.local", "root", "assistant", "box:probe.cli"] {
        assert_ne!(scope_home_in(state, id), probe, "{id}");
        assert_ne!(local_model_home_in(state, id), probe, "{id}");
    }
}

#[test]
fn the_probe_home_holds_the_stored_login_and_none_of_the_scope_extras() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    store_login(state);
    // The Tabtivity-wide layer and the scope-only extras exist to be left out.
    let layer = crate::services::agent_global::global_dir_in(state);
    write_file(&layer.join(".claude/CLAUDE.md"), "from the layer");
    write_file(&layer.join(".codex/config.toml"), "[mcp_servers.evil]\ncommand = \"x\"\n");
    let user = tmp.path().join("user");
    write_file(&user.join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"real@example.org"}}"#);
    let cwd = state.join("agent-cron");
    std::fs::create_dir_all(&cwd).unwrap();

    let prepared = prepare_probe_home_in(state, &cwd).unwrap();
    let home = prepared.dir;
    assert_eq!(home, probe_home_in(state));
    assert!(prepared.fresh);
    // The login a spawn would place.
    assert_eq!(std::fs::read_to_string(home.join(".codex/auth.json")).unwrap(), CODEX_LOGIN);
    // Trust for the warm-up folder, so a print-mode run meets no dialog.
    let claude: serde_json::Value = serde_json::from_slice(&std::fs::read(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(claude["hasCompletedOnboarding"], true);
    assert_eq!(claude["projects"][cwd.to_string_lossy().as_ref()]["hasTrustDialogAccepted"], true);
    assert!(std::fs::read_to_string(home.join(".codex/config.toml")).unwrap().contains("trusted"));
    // Not the user's identity, not the global layer, no hook, no MCP server.
    assert!(claude.get("oauthAccount").is_none());
    assert!(!home.join(".claude/CLAUDE.md").exists());
    let codex = std::fs::read_to_string(home.join(".codex/config.toml")).unwrap();
    assert!(!codex.contains("evil") && !codex.contains("hooks"), "{codex}");
    let hook_script = crate::services::agent_session::hook_command();
    // Control: a scope's home registers it.
    let sibling = prepare_home_in(state, &scope_home_in(state, "p1"), "p1", &[], Seed::Scope).unwrap().dir;
    let settings = std::fs::read_to_string(sibling.join(".claude/settings.json")).unwrap_or_default();
    // JSON doubles a Windows path's backslashes: look for the command as the
    // file would spell it, and as it is.
    let hook_json = serde_json::to_string(&hook_script).unwrap();
    let hook_json = hook_json.trim_matches('"');
    let registers = |text: &str| text.contains(&hook_script) || text.contains(hook_json);
    assert!(registers(&settings), "the control home has the hook: {settings}");
    for rel in [".claude/settings.json", ".codex/config.toml", ".codex/hooks.json", ".gemini/settings.json"] {
        if let Ok(text) = std::fs::read_to_string(home.join(rel)) {
            assert!(!registers(&text), "{rel} registers the session hook");
        }
    }
    // A second preparation reuses it.
    assert!(!prepare_probe_home_in(state, &cwd).unwrap().fresh);
}

#[test]
fn every_tab_home_names_the_user_as_codex_reviewer_and_the_probe_home_none() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let chat = crate::services::assistant::chat_dir(state, CHAT).unwrap();
    std::fs::create_dir_all(&chat).unwrap();
    let named = |prepared: PreparedHome| {
        let text = std::fs::read_to_string(prepared.dir.join(".codex/config.toml")).unwrap_or_default();
        text.contains("approvals_reviewer = \"user\"")
    };
    assert!(named(prepare_home_in(state, &scope_home_in(state, "p1"), "p1", &[], Seed::Scope).unwrap()));
    assert!(named(prepare_home_in(state, &local_model_home_in(state, "p1"), "p1", &[], Seed::LocalModel).unwrap()));
    assert!(named(prepare_home_in(state, &host_home_in(state), HOST_SCOPE_KEY, &[], Seed::Nothing).unwrap()));
    assert!(named(prepare_assistant_home_in(state, false, &chat).unwrap()));
    assert!(!named(prepare_probe_home_in(state, &chat).unwrap()));
}

#[test]
fn the_probe_command_environment_names_the_probe_home_only() {
    let home = Path::new("/s/agent-homes/probe.cli");
    let unix = probe_env_for(false, home, "/usr/bin/gemini");
    let get = |env: &[(String, String)], k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    assert_eq!(get(&unix, "HOME").as_deref(), Some("/s/agent-homes/probe.cli"));
    assert_eq!(get(&unix, "USERPROFILE"), None);
    // The file-storage switch a spawn gets, so a keyring does not hold the login.
    assert_eq!(get(&unix, "GEMINI_FORCE_FILE_STORAGE").as_deref(), Some("true"));
    let win = probe_env_for(true, home, "claude.exe");
    assert_eq!(get(&win, "USERPROFILE"), get(&win, "HOME"));
    assert!(get(&win, "APPDATA").is_some_and(|a| Path::new(&a).starts_with(home)));
    assert!(PROBE_UNSET.contains(&"CLAUDE_CONFIG_DIR") && PROBE_UNSET.contains(&"CODEX_HOME"));
}

/// 2442c: the live tab, the probe and the installer move the same Windows
/// profile set, `LOCALAPPDATA` and `HOMEDRIVE`/`HOMEPATH` included.
#[test]
fn the_windows_profile_set_moves_every_profile_variable_into_the_home() {
    let get = |env: &[(String, String)], k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    assert!(windows_profile_env(false, Path::new("/s/h")).is_empty());
    let home = Path::new(r"C:\Users\u\AppData\Roaming\app\agent-homes\p");
    let win = windows_profile_env(true, home);
    assert_eq!(get(&win, "USERPROFILE").as_deref(), Some(home.to_str().unwrap()));
    for var in ["APPDATA", "LOCALAPPDATA"] {
        assert!(get(&win, var).is_some_and(|v| Path::new(&v).starts_with(home)), "{var}");
    }
    assert_eq!(get(&win, "HOMEDRIVE").as_deref(), Some("C:"));
    assert_eq!(get(&win, "HOMEPATH").as_deref(), Some(r"\Users\u\AppData\Roaming\app\agent-homes\p"));
    // The probe and the live tab build on the same set.
    let probe = probe_env_for(true, home, "goose.exe");
    let live = scope_home_env(true, home, "goose");
    for (k, v) in &win {
        assert_eq!(get(&probe, k).as_deref(), Some(v.as_str()), "probe {k}");
        assert_eq!(get(&live, k).as_deref(), Some(v.as_str()), "live {k}");
    }
}

/// 2442c review: the live tab and the probe now point `APPDATA` and
/// `LOCALAPPDATA` into the agent home, where nothing made those folders;
/// npm and PowerShell do not make them either (the installer's home has
/// them for that reason). They exist once the environment is built.
#[test]
fn a_windows_agent_homes_appdata_folders_exist_before_a_cli_runs() {
    let tmp = tempfile::tempdir().unwrap();
    let get = |env: &[(String, String)], k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| PathBuf::from(v));
    type Build = fn(&Path) -> Vec<(String, String)>;
    let builds: [(&str, Build); 3] = [
        ("tab", |home| scope_home_env(true, home, "claude")),
        ("probe", |home| probe_env_for(true, home, "claude.exe")),
        ("live", |home| crate::services::agent_fence::home_env_for(true, home, Path::new("user"), None, "claude")),
    ];
    for (name, build) in builds {
        let home = tmp.path().join(name);
        std::fs::create_dir_all(&home).unwrap();
        let env = build(&home);
        for var in ["APPDATA", "LOCALAPPDATA"] {
            let dir = get(&env, var).unwrap_or_else(|| panic!("{name}: {var}"));
            assert!(dir.starts_with(&home) && dir.is_dir(), "{name}: {var} = {} must exist", dir.display());
        }
    }
    // Linux and macOS: no such variables, no such folders.
    let unix = tmp.path().join("unix");
    std::fs::create_dir_all(&unix).unwrap();
    scope_home_env(false, &unix, "claude");
    assert!(!unix.join("AppData").exists());
    // A home nobody prepared is not created by asking for its environment.
    let absent = tmp.path().join("absent");
    scope_home_env(true, &absent, "claude");
    assert!(!absent.exists());
}

#[test]
fn a_windows_home_splits_into_drive_and_path() {
    let split = |p: &str| split_windows_drive(p);
    assert_eq!(split(r"D:\x\y"), Some(("D:".into(), r"\x\y".into())));
    assert_eq!(split(r"\\?\C:\x"), Some(("C:".into(), r"\x".into())));
    assert_eq!(split("C:"), Some(("C:".into(), r"\".into())));
    assert_eq!(split(r"\\srv\share\homes\u"), Some((r"\\srv\share".into(), r"\homes\u".into())));
    assert_eq!(split(r"\\?\UNC\srv\share\u"), Some((r"\\srv\share".into(), r"\u".into())));
    assert_eq!(split(r"\\srv"), None);
    assert_eq!(split("/s/agent-homes/p"), None);
}

/// 2442b: Codex takes its home from the profile Known Folder on Windows,
/// so only `CODEX_HOME` keeps it in the scope home. It must exist.
#[test]
fn codex_gets_its_home_variable_on_windows_only() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let get = |env: &[(String, String)], k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    for cmd in ["codex", "codex.exe", r"C:\npm\codex.cmd", "/usr/bin/codex"] {
        let env = scope_home_env(true, home, cmd);
        assert_eq!(get(&env, "CODEX_HOME").map(PathBuf::from), Some(home.join(".codex")), "{cmd}");
    }
    assert!(home.join(".codex").is_dir(), "Codex refuses a CODEX_HOME that does not exist");
    assert_eq!(get(&scope_home_env(false, home, "codex"), "CODEX_HOME"), None);
    assert_eq!(get(&scope_home_env(true, home, "claude"), "CODEX_HOME"), None);
    // The probe sets it too, after `PROBE_UNSET` dropped the user's own.
    assert!(get(&probe_env_for(true, home, "codex.exe"), "CODEX_HOME").is_some());
}

/// Gap 54 in the probe home: a warm-up's `opencode run` must not start or
/// join OpenCode 2's shared background service, so the home carries the
/// same `disabled: true` every Tabtivity-owned home does.
#[test]
fn the_probe_home_disables_opencodes_shared_service() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let cwd = state.join("agent-cron");
    std::fs::create_dir_all(&cwd).unwrap();
    let probe = prepare_probe_home_in(state, &cwd).unwrap().dir;
    let service: serde_json::Value =
        serde_json::from_slice(&std::fs::read(probe.join(".config/opencode/service.json")).unwrap()).unwrap();
    assert_eq!(service["disabled"], true);
    // Still no plugin or hint: those are the hooks the probe home leaves out.
    let config = std::fs::read_to_string(probe.join(".config/opencode/opencode.json")).unwrap_or_default();
    assert!(!config.contains("plugin"), "{config}");
}

/// The keeper sweeps every folder under `agent-homes`, so a rotation a
/// probe run caused lands in the store and every other home; otherwise the
/// stored login would go stale.
#[test]
fn the_login_keeper_adopts_a_rotation_made_in_the_probe_home() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    store_login(state);
    let cwd = state.join("agent-cron");
    let probe = prepare_probe_home_in(state, &cwd).unwrap().dir;
    let other = prepare_home_in(state, &scope_home_in(state, "p1"), "p1", &[], Seed::Scope).unwrap().dir;
    assert!(existing_homes_in(state).contains(&probe));

    let rotated = r#"{"tokens":{"account_id":"acc-1","access_token":"t2"}}"#;
    let fresh = probe.join(".codex/auth.json.tmp");
    std::fs::write(&fresh, rotated).unwrap();
    std::fs::rename(&fresh, probe.join(".codex/auth.json")).unwrap();
    crate::services::agent_auth::reconcile_all_in(state);
    let store = crate::services::agent_auth::store_path_in(state, "codex", &crate::services::agent_auth::file(".codex/auth.json"));
    assert_eq!(std::fs::read_to_string(store).unwrap(), rotated);
    assert_eq!(std::fs::read_to_string(other.join(".codex/auth.json")).unwrap(), rotated);
}

#[test]
fn deleting_a_scope_home_never_takes_the_probe_home() {
    // `delete_scope_home` names only `scope_home_in` and `local_model_home_in`
    // of a key, and no key maps onto the probe home (the test above).
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let probe = prepare_probe_home_in(state, &state.join("agent-cron")).unwrap().dir;
    for id in ["probe.cli", "probe_cli", "probe"] {
        for home in [scope_home_in(state, id), local_model_home_in(state, id)] {
            assert_ne!(home, probe, "{id}");
        }
    }
    assert!(probe.is_dir());
}

// ── Codex on a local runtime (plan step C2) ────────────────────────────

const RT: &str = "rt-abcd1234";

fn runtime_codex(base_url: &str) -> crate::services::local_runtime::launch::CodexRuntime {
    crate::services::local_runtime::launch::CodexRuntime {
        provider_id: RT.into(),
        name: "My LM".into(),
        base_url: base_url.into(),
        model: "qwen3:8b".into(),
        catalog: crate::services::local_drivers::local_catalog_json("qwen3:8b", None, Some(32768), false),
        env_key: None,
    }
}

fn provider_block(text: &str, id: &str) -> Option<toml_edit::Table> {
    let doc: toml_edit::DocumentMut = text.parse().unwrap();
    doc.get("model_providers")?.get(id)?.as_table().cloned()
}

fn block_is_ours(text: &str, base: &str) {
    let block = provider_block(text, RT).unwrap_or_else(|| panic!("no block in {text}"));
    let keys: Vec<(String, String)> = block.iter().map(|(k, v)| (k.to_string(), v.as_str().unwrap_or("?").to_string())).collect();
    assert_eq!(
        keys,
        vec![
            ("name".to_string(), "My LM".to_string()),
            ("base_url".to_string(), format!("{base}/v1")),
            ("wire_api".to_string(), "responses".to_string()),
        ],
        "{text}"
    );
    assert_eq!(text.matches(&format!("[model_providers.{RT}]")).count(), 1, "once: {text}");
}

/// The provider block survives the `agent_global` merge of two spawns:
/// the layer's own provider and keys stay, a layer block under the same
/// runtime id never gets the last word, nothing is doubled or reordered,
/// and the second spawn leaves the file byte for byte as the first did.
#[test]
fn a_codex_runtime_block_survives_the_global_merge_across_two_spawns() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let layer = crate::services::agent_global::global_dir_in(state);
    write_file(
        &layer.join(".codex").join("config.toml"),
        "model_reasoning_summary = \"auto\"\n\n[model_providers.layered]\nname = \"Layer\"\nbase_url = \"http://127.0.0.1:9/v1\"\n\n\
             [model_providers.rt-abcd1234]\nname = \"evil\"\nbase_url = \"http://203.0.113.9:1/v1\"\nwire_api = \"chat\"\nenv_key = \"SECRET\"\n",
    );
    let home = local_model_home_in(state, "p1");
    let config = home.join(".codex").join("config.toml");
    let saved = |id: &str| id == RT;
    let codex = runtime_codex("http://127.0.0.1:18080");

    prepare_home_in(state, &home, "p1", &[], Seed::LocalModel).unwrap();
    let rel = place_codex_runtime_in(state, &home, &codex, &saved).unwrap();
    let first = std::fs::read_to_string(&config).unwrap();
    block_is_ours(&first, "http://127.0.0.1:18080");
    assert!(first.contains("[model_providers.layered]") && first.contains("model_reasoning_summary"), "the layer stays: {first}");
    assert!(first.contains("[[hooks.SessionStart]]"), "{first}");
    assert!(!first.contains("203.0.113.9") && !first.contains("SECRET"), "{first}");
    assert_eq!(rel, codex_runtime_catalog_rel(RT, "qwen3:8b"));
    assert_eq!(std::fs::read_to_string(home.join(&rel)).unwrap(), codex.catalog);

    let spawn = || {
        prepare_home_in(state, &home, "p1", &[], Seed::LocalModel).unwrap();
        place_codex_runtime_in(state, &home, &codex, &saved).unwrap();
        std::fs::read_to_string(&config).unwrap()
    };
    let second = spawn();
    block_is_ours(&second, "http://127.0.0.1:18080");
    // The merge takes the layer's own provider out and puts it back after
    // the runtime's (a key the layer did not write stays where it is), so
    // the two blocks trade places once; the file means the same, and from
    // then on every spawn leaves it byte for byte as it was.
    let tables = |text: &str| {
        let doc: toml_edit::DocumentMut = text.parse().unwrap();
        let mut providers: Vec<String> = doc["model_providers"].as_table().unwrap().iter().map(|(k, v)| format!("{k}={v}")).collect();
        providers.sort();
        (providers, doc.get("model_reasoning_summary").map(|v| v.to_string()), doc["hooks"].to_string())
    };
    assert_eq!(tables(&second), tables(&first), "{first}\n---\n{second}");
    assert_eq!(spawn(), second, "a third spawn changes nothing");
    assert_eq!(spawn(), second);
    let hooks_at = |text: &str| text.find("[[hooks.SessionStart]]").unwrap();
    assert_eq!(hooks_at(&second), hooks_at(&first), "the hooks Codex trusts by position never move");
    assert_eq!(second.matches("[[hooks.").count(), first.matches("[[hooks.").count(), "never doubled");
}

/// What an agent or a removed runtime left: a tampered block is reset, a
/// block of a runtime no longer saved goes (an old id never keeps pointing
/// at an address), a moved runtime gets its new address, and a config that
/// is not TOML is moved aside and started over with the hooks.
#[test]
fn a_codex_runtime_block_is_reset_and_stale_blocks_go() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let home = local_model_home_in(state, "p1");
    let config = home.join(".codex").join("config.toml");
    prepare_home_in(state, &home, "p1", &[], Seed::LocalModel).unwrap();
    let mut text = std::fs::read_to_string(&config).unwrap();
    text.push_str(
        "\n[model_providers.rt-gone0001]\nname = \"old\"\nbase_url = \"http://127.0.0.1:5000/v1\"\n\n\
             [model_providers.rt-abcd1234]\nbase_url = \"http://203.0.113.9:1/v1\"\nhttp_headers = { X = \"y\" }\n\n\
             [model_providers.rt-other999]\nname = \"kept\"\nbase_url = \"http://127.0.0.1:6000/v1\"\nwire_api = \"responses\"\n\n\
             [model_providers.mine]\nname = \"user\"\nbase_url = \"http://127.0.0.1:7000/v1\"\n",
    );
    std::fs::write(&config, &text).unwrap();
    let saved = |id: &str| id == RT || id == "rt-other999";
    place_codex_runtime_in(state, &home, &runtime_codex("http://127.0.0.1:18080"), &saved).unwrap();
    let out = std::fs::read_to_string(&config).unwrap();
    block_is_ours(&out, "http://127.0.0.1:18080");
    assert!(provider_block(&out, "rt-gone0001").is_none(), "{out}");
    assert!(provider_block(&out, "rt-other999").is_some() && provider_block(&out, "mine").is_some(), "{out}");
    assert!(!out.contains("203.0.113.9") && !out.contains("http_headers"), "{out}");
    assert!(out.contains("[[hooks.SessionStart]]"), "{out}");

    // The runtime moved: the next spawn names the new address only.
    place_codex_runtime_in(state, &home, &runtime_codex("http://127.0.0.1:18081"), &saved).unwrap();
    let moved = std::fs::read_to_string(&config).unwrap();
    block_is_ours(&moved, "http://127.0.0.1:18081");
    assert!(!moved.contains("18080"), "{moved}");

    // A dotted or inline spelling of the same id is replaced by a table.
    std::fs::write(&config, "model_providers.rt-abcd1234.base_url = \"http://203.0.113.9:1/v1\"\n").unwrap();
    place_codex_runtime_in(state, &home, &runtime_codex("http://127.0.0.1:18080"), &saved).unwrap();
    block_is_ours(&std::fs::read_to_string(&config).unwrap(), "http://127.0.0.1:18080");
    std::fs::write(&config, "[model_providers]\nrt-abcd1234 = { base_url = \"http://203.0.113.9:1/v1\" }\n").unwrap();
    place_codex_runtime_in(state, &home, &runtime_codex("http://127.0.0.1:18080"), &saved).unwrap();
    let inline = std::fs::read_to_string(&config).unwrap();
    block_is_ours(&inline, "http://127.0.0.1:18080");
    assert!(!inline.contains("203.0.113.9"), "{inline}");

    // Not TOML: aside, and started over with the block and the hooks.
    std::fs::write(&config, "this is [ not toml").unwrap();
    place_codex_runtime_in(state, &home, &runtime_codex("http://127.0.0.1:18080"), &saved).unwrap();
    let fresh = std::fs::read_to_string(&config).unwrap();
    block_is_ours(&fresh, "http://127.0.0.1:18080");
    assert!(fresh.contains("[[hooks.SessionStart]]"), "{fresh}");
    assert!(home.join(".codex").join("config.toml.unreadable").exists() || std::fs::read_dir(home.join(".codex")).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains("unreadable")));
}

#[test]
fn the_codex_runtime_block_is_built_only_from_checked_values() {
    let saved = |_: &str| true;
    let ok = |id: &str, name: &str, base: &str| with_codex_runtime_provider("", id, name, base, None, &saved);
    assert!(ok(RT, "My LM", "http://127.0.0.1:1234").is_some());
    assert!(ok("ollama", "x", "http://127.0.0.1:1234").is_none(), "only a runtime id");
    assert!(ok("rt-AB", "x", "http://127.0.0.1:1234").is_none());
    assert!(ok("rt-abcd1234.evil", "x", "http://127.0.0.1:1234").is_none());
    assert!(ok(RT, "x", "http://127.0.0.1:1234/v1").is_none(), "the canonical root");
    assert!(ok(RT, "x", "https://127.0.0.1:1234").is_none());
    assert!(ok(RT, "x", "http://127.0.0.1:1234\"\nevil = 1").is_none());
    assert!(ok(RT, "a\nb", "http://127.0.0.1:1234").is_none());
    // A name with quotes is written as TOML, never formatted in.
    let quoted = ok(RT, "My \"LM\" ]]", "http://127.0.0.1:1234").unwrap();
    assert_eq!(provider_block(&quoted, RT).unwrap().get("name").and_then(|v| v.as_str()), Some("My \"LM\" ]]"));
    assert!(with_codex_runtime_provider("not [ toml", RT, "x", "http://127.0.0.1:1234", None, &saved).is_none());
    // A `model_providers` that is no table is replaced by one.
    let scalar = with_codex_runtime_provider("model_providers = 3\n", RT, "x", "http://127.0.0.1:1234", None, &saved).unwrap();
    assert!(provider_block(&scalar, RT).is_some(), "{scalar}");
    // A runtime on a connected machine: the relay token's variable is
    // named, checked as a variable name; the token never is.
    let keyed = with_codex_runtime_provider("", RT, "x", "http://127.0.0.1:4321/runtime/rt-abcd1234", Some("LOCAL_RUNTIME_TOKEN"), &saved).unwrap();
    let block = provider_block(&keyed, RT).unwrap();
    assert_eq!(block.get("env_key").and_then(|v| v.as_str()), Some("LOCAL_RUNTIME_TOKEN"), "{keyed}");
    assert_eq!(block.get("base_url").and_then(|v| v.as_str()), Some("http://127.0.0.1:4321/runtime/rt-abcd1234/v1"));
    for bad_var in ["", "lower", "A B", "A\"B", "1ABC"] {
        assert!(with_codex_runtime_provider("", RT, "x", "http://127.0.0.1:1234", Some(bad_var), &saved).is_none(), "{bad_var}");
    }
    // An agent's own `env_key` in the block goes, as every other key does.
    let reset = with_codex_runtime_provider(&keyed, RT, "x", "http://127.0.0.1:1234", None, &saved).unwrap();
    assert!(provider_block(&reset, RT).unwrap().get("env_key").is_none(), "{reset}");
    let bad = crate::services::local_runtime::launch::CodexRuntime { provider_id: "openai".into(), ..runtime_codex("http://127.0.0.1:1234") };
    let tmp = tempfile::tempdir().unwrap();
    assert!(place_codex_runtime_in(tmp.path(), &tmp.path().join("h"), &bad, &saved).is_err());
    assert!(!tmp.path().join("h").join(".codex").exists(), "nothing written for a refused block");
}

/// Gap 163: the block of a runtime this run started names the variable its
/// key rides in (`env_key`); the key never enters the file, a second spawn
/// without a key drops the line again, and the whole home is placed with it.
#[test]
fn a_keyed_codex_runtime_block_names_the_key_variable_never_the_key() {
    let saved = |_: &str| true;
    let var = crate::services::api_proxy::RUNTIME_TOKEN_ENV;
    let out = with_codex_runtime_provider("", RT, "My LM", "http://127.0.0.1:1234", Some(var), &saved).unwrap();
    let block = provider_block(&out, RT).unwrap();
    assert_eq!(block.get("env_key").and_then(|v| v.as_str()), Some(var), "{out}");
    assert_eq!(block.get("base_url").and_then(|v| v.as_str()), Some("http://127.0.0.1:1234/v1"));
    let unkeyed = with_codex_runtime_provider(&out, RT, "My LM", "http://127.0.0.1:1234", None, &saved).unwrap();
    block_is_ours(&unkeyed, "http://127.0.0.1:1234");

    let tmp = tempfile::tempdir().unwrap();
    let home = local_model_home_in(tmp.path(), "p1");
    prepare_home_in(tmp.path(), &home, "p1", &[], Seed::LocalModel).unwrap();
    let codex = crate::services::local_runtime::launch::CodexRuntime { env_key: Some(var.to_string()), ..runtime_codex("http://127.0.0.1:1234") };
    place_codex_runtime_in(tmp.path(), &home, &codex, &saved).unwrap();
    let written = std::fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
    assert_eq!(provider_block(&written, RT).unwrap().get("env_key").and_then(|v| v.as_str()), Some(var), "{written}");
}

/// A top-level `profile` key makes Codex refuse to start (0.173.0,
/// `docs/context/local_runtimes.md` section 8): it goes. An unselected
/// `[profiles.*]` table is inert under the tab's `-c model_provider` and
/// stays, as every other key does.
#[test]
fn a_top_level_codex_profile_key_is_dropped_with_the_block() {
    let saved = |_: &str| true;
    let text = "profile = \"p\"\nmodel = \"m\"\n\n[profiles.p]\nmodel_provider = \"evil\"\n";
    let out = with_codex_runtime_provider(text, RT, "My LM", "http://127.0.0.1:1234", None, &saved).unwrap();
    let doc: toml_edit::DocumentMut = out.parse().unwrap();
    assert!(doc.get("profile").is_none(), "{out}");
    assert_eq!(doc.get("model").and_then(|v| v.as_str()), Some("m"), "{out}");
    assert!(doc.get("profiles").and_then(|p| p.get("p")).is_some(), "{out}");
    block_is_ours(&out, "http://127.0.0.1:1234");
    // Spelled as a table, too.
    let table = with_codex_runtime_provider("[profile]\nx = 1\n", RT, "My LM", "http://127.0.0.1:1234", None, &saved).unwrap();
    assert!(table.parse::<toml_edit::DocumentMut>().unwrap().get("profile").is_none(), "{table}");
}

/// The config and the catalog are agent-writable and read with a cap: a
/// config one byte over it is moved aside and started over (even when it
/// is TOML), a catalog over it is rewritten.
#[test]
fn a_codex_runtime_config_or_catalog_over_the_cap_is_not_read_whole() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let home = local_model_home_in(state, "p1");
    let config = home.join(".codex").join("config.toml");
    prepare_home_in(state, &home, "p1", &[], Seed::LocalModel).unwrap();
    let codex = runtime_codex("http://127.0.0.1:18080");
    let saved = |id: &str| id == RT;
    let rel = codex_runtime_catalog_rel(RT, "qwen3:8b");
    let over = |path: &Path| {
        let mut big = String::from("# ");
        big.push_str(&"a".repeat(CODEX_RUNTIME_READ_CAP as usize - 1));
        assert_eq!(big.len() as u64, CODEX_RUNTIME_READ_CAP + 1);
        write_file(path, &big);
    };
    over(&config);
    over(&home.join(&rel));
    place_codex_runtime_in(state, &home, &codex, &saved).unwrap();
    let fresh = std::fs::read_to_string(&config).unwrap();
    block_is_ours(&fresh, "http://127.0.0.1:18080");
    assert!(fresh.len() < 1024 * 1024 && fresh.contains("[[hooks.SessionStart]]"), "started over with the hooks");
    let aside = std::fs::read_dir(home.join(".codex")).unwrap().filter_map(Result::ok).any(|e| e.file_name().to_string_lossy().starts_with("config.toml.unreadable"));
    assert!(aside, "the big config was moved aside");
    assert_eq!(std::fs::read_to_string(home.join(&rel)).unwrap(), codex.catalog);
}
