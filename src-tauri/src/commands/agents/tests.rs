use super::*;

#[test]
fn clearing_the_key_of_a_custom_endpoint_is_refused_and_points_at_remove() {
    // Refused before any keychain access: dropping only the key would
    // strand an endpoint that can never run.
    let refused = app_core::rt::block_on(agent_api_key_clear("custom-3".into())).expect_err("refused");
    assert!(refused.contains("Remove endpoint"), "{refused}");
    // An id that is no slot keeps its own error.
    let unknown = app_core::rt::block_on(agent_api_key_clear("custom-9".into())).expect_err("unknown");
    assert!(unknown.contains("unknown API key provider"), "{unknown}");
}

#[test]
fn a_session_export_writes_only_a_text_file_and_never_through_a_link() {
    let dir = tempfile::tempdir().expect("tempdir");
    let md = dir.path().join("session.md");
    session_export_write_blocking(&md.to_string_lossy(), "# hi\n").expect("md is written");
    let html = dir.path().join("session.html");
    session_export_write_blocking(&html.to_string_lossy(), "<!doctype html>").expect("html is written");
    assert_eq!(std::fs::read_to_string(&md).expect("read back"), "# hi\n");
    // An existing export is overwritten (the save dialog asked).
    session_export_write_blocking(&md.to_string_lossy(), "again").expect("overwrite");
    assert_eq!(std::fs::read_to_string(&md).expect("read back"), "again");
    for refused in ["key", "config.json", "session"] {
        let path = dir.path().join(refused);
        assert!(session_export_write_blocking(&path.to_string_lossy(), "x").is_err(), "{refused}");
        assert!(!path.exists());
    }
    assert!(session_export_write_blocking("session.md", "x").is_err(), "a relative path is refused");
    // A folder named like an export is not written over.
    let folder = dir.path().join("folder.md");
    std::fs::create_dir(&folder).expect("mkdir");
    assert!(session_export_write_blocking(&folder.to_string_lossy(), "x").is_err());
    #[cfg(unix)]
    {
        let outside = dir.path().join("victim.txt");
        std::fs::write(&outside, "keep").expect("write");
        let link = dir.path().join("link.md");
        std::os::unix::fs::symlink(&outside, &link).expect("symlink");
        assert!(session_export_write_blocking(&link.to_string_lossy(), "x").is_err());
        assert_eq!(std::fs::read_to_string(&outside).expect("read"), "keep");
    }
}

#[test]
fn the_generated_agent_cli_table_ts_is_current() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("src")
        .join("lib")
        .join("agents")
        .join("agentCliTable.ts");
    let expected = agent_cli_table_ts();
    if std::env::var_os("UPDATE_AGENT_CLI_TABLE").is_some() {
        std::fs::write(&path, &expected).expect("write agentCliTable.ts");
    }
    // Compared without carriage returns: a Windows checkout may convert.
    let actual = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
    assert_eq!(
        actual, expected,
        "src/lib/agents/agentCliTable.ts is stale; regenerate with\n  UPDATE_AGENT_CLI_TABLE=1 cargo test --manifest-path src-tauri/Cargo.toml -q --lib -- the_generated_agent_cli_table_ts_is_current"
    );
}

#[test]
fn resume_args_come_from_the_registry() {
    assert_eq!(resume_args_for_bin("claude", "abc"), Some(vec!["--resume".to_string(), "abc".to_string()]));
    assert_eq!(resume_args_for_bin("codex", "abc"), Some(Vec::new()));
    assert_eq!(resume_args_for_bin("gemini", "abc"), Some(vec!["--resume".to_string(), "latest".to_string()]));
    assert_eq!(resume_args_for_bin("agy", "abc"), Some(vec!["--continue".to_string()]));
    assert_eq!(resume_args_for_bin("muse", "abc"), Some(vec!["resume".to_string(), "--last".to_string()]));
    assert_eq!(resume_args_for_bin("aider", "abc"), None);
    assert_eq!(resume_args_for_bin("not-an-agent", "abc"), None);
    assert!(is_resumable_bin("droid"));
    assert!(!is_resumable_bin("kiro-cli"));
    // Every bin and id is unique: a tab's `cmd` names one agent.
    let bins: std::collections::HashSet<_> = AGENTS.iter().map(|a| a.bin).collect();
    let ids: std::collections::HashSet<_> = AGENTS.iter().map(|a| a.id).collect();
    assert_eq!(bins.len(), AGENTS.len());
    assert_eq!(ids.len(), AGENTS.len());
}

#[test]
fn every_warmup_recipe_names_a_registry_agent_and_puts_the_message_last() {
    for (id, args) in WARMUPS {
        let spec = find_spec(id).unwrap_or_else(|| panic!("warm-up recipe for unknown agent {id}"));
        let argv = warmup_argv(spec, "Test").expect("recipe resolves");
        assert_eq!(argv.len(), args.len() + 1, "{id}");
        assert_eq!(argv.last().map(String::as_str), Some("Test"), "{id}");
        assert_eq!(&argv[..args.len()], *args, "{id}");
        assert!(args.iter().all(|a| !a.is_empty()), "{id}: empty arg");
    }
}

/// Gap 93: an update verb runs only on a copy in the install home; a copy
/// elsewhere gets the installer (a fresh copy in the install home) instead.
#[test]
fn the_update_verb_runs_only_on_a_binary_in_the_install_home() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("install");
    let host = tmp.path().join("host");
    for dir in [&root.join(".local").join("bin"), &host] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let ours = root.join(".local").join("bin").join("agy");
    let theirs = host.join("agy");
    std::fs::write(&ours, b"").unwrap();
    std::fs::write(&theirs, b"").unwrap();

    assert!(update_target_in(&ours, &root));
    assert!(!update_target_in(&theirs, &root));
    // A launcher in the install home that links to a copy elsewhere is that copy.
    #[cfg(unix)]
    {
        let link = root.join(".local").join("bin").join("agy-link");
        std::os::unix::fs::symlink(&theirs, &link).unwrap();
        assert!(!update_target_in(&link, &root));
    }
    // A sibling folder sharing the prefix is not inside.
    let near = tmp.path().join("install-other");
    std::fs::create_dir_all(&near).unwrap();
    std::fs::write(near.join("agy"), b"").unwrap();
    assert!(!update_target_in(&near.join("agy"), &root));
}

/// Gap 93: a probe command carries the probe home, and none of the
/// variables that would point the CLI at the user's own config.
#[cfg(unix)]
#[test]
fn a_probe_command_runs_with_the_probe_home_as_home() {
    let tmp = tempfile::tempdir().unwrap();
    let state = tmp.path();
    let cwd = state.join("agent-cron");
    std::fs::create_dir_all(&cwd).unwrap();
    let home = crate::services::agent_home::prepare_probe_home_in(state, &cwd).unwrap().dir;
    let claude = find_spec("claude").expect("claude in registry");

    let mut cmd = crate::paths::command_no_window("sh");
    cmd.env("HOME", "/the/users/real/home").env("CLAUDE_CONFIG_DIR", "/the/users/real/.claude");
    cmd.args(["-c", "printf '%s|%s' \"$HOME\" \"${CLAUDE_CONFIG_DIR-unset}\""]);
    apply_probe_home(&mut cmd, claude, &home);
    let out = cmd.output().unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout), format!("{}|unset", home.display()));
}

/// Gap 93 and the install fence's Phase 2: every probe of an installed CLI
/// goes through the probe home *and* the probe fence, on a command that
/// already holds its arguments (the fence is built from them), and spawns
/// only what the fence returned. A source scan, as for the other spawn
/// paths: the spawn itself needs a real CLI.
#[test]
fn usage_version_warmup_models_and_doctor_spawns_use_the_probe_fence() {
    fn body<'a>(src: &'a str, head: &str) -> &'a str {
        let start = src.find(head).unwrap_or_else(|| panic!("{head} not found"));
        let end = src[start..].find("\n}\n").map_or(src.len(), |e| start + e);
        &src[start..end]
    }
    let usage = include_str!("usage.rs");
    let warmup = include_str!("warmup.rs");
    let registry = include_str!("../../services/agent/agent_registry.rs");
    let catalog = include_str!("../../services/agent/model_catalog.rs");
    let doctor = include_str!("../../services/agent/claude_doctor.rs");
    for (what, text) in [
        ("agent_warmup", body(warmup, "pub async fn agent_warmup(")),
        ("agent_usage", body(usage, "pub async fn agent_usage(")),
        ("antigravity_login_check", body(usage, "async fn antigravity_login_check(")),
        ("probe_agent_version", body(registry, "pub(crate) async fn probe_agent_version(")),
        ("model_catalog::list", body(catalog, "async fn list(")),
        ("claude_doctor::check", body(doctor, "pub async fn check(")),
    ] {
        let fence = text.find("into_probe_fence(").unwrap_or_else(|| panic!("{what} must run in the probe fence"));
        // Arguments, environment and directory go on before the fence; the
        // command that comes back is only given its pipes.
        let arguments = text.find(".arg").unwrap_or_else(|| panic!("{what} sets its arguments"));
        assert!(arguments < fence, "{what} must set its arguments before it is fenced");
        for spawn in [".spawn()", ".output()", ".status()"] {
            if let Some(at) = text.find(spawn) {
                assert!(fence < at, "{what} runs a command that was not fenced ({spawn})");
            }
        }
        assert!(!text.contains("into_probe_home("), "{what} still uses the unfenced probe home");
    }
    // The one place a probe's command is wrapped.
    let fenced = body(registry, "pub(crate) async fn into_probe_fence(");
    assert!(fenced.contains("prepare_probe_home(") && fenced.contains("wrap_probe("));
    assert!(!registry.contains("fn into_probe_home"), "the unfenced entry is gone");
}

/// Antigravity's quota is asked only of an `agy` that has the 1.5.29 JSON and
/// only with a login stored; the gate runs before the cache and any spawn.
#[test]
fn antigravity_usage_is_never_asked_without_a_login_or_an_old_enough_cli() {
    let spec = find_spec("antigravity").unwrap();
    let old = antigravity_usage_refusal(spec, false, true).unwrap();
    assert_eq!((old.code.as_deref(), old.supported), (Some("no_usage_readout"), false));
    let unknown_version_and_no_login = antigravity_usage_refusal(spec, false, false).unwrap();
    assert_eq!(unknown_version_and_no_login.code.as_deref(), Some("no_usage_readout"));
    let signed_out = antigravity_usage_refusal(spec, true, false).unwrap();
    assert_eq!((signed_out.code.as_deref(), signed_out.supported), (Some("signed_out"), true));
    assert_eq!(signed_out.error.as_deref(), Some(crate::services::agent_usage::SIGNED_OUT_MESSAGE));
    assert!(signed_out.raw.is_none());
    assert!(antigravity_usage_refusal(spec, true, true).is_none());

    let this = include_str!("usage.rs");
    let start = this.find("pub async fn agent_usage(").unwrap();
    let body = &this[start..start + this[start..].find("\n}\n").unwrap()];
    let gate = body.find("antigravity_usage_refusal(").expect("agent_usage applies the gate");
    for later in ["read_lock(", "cached_within(", "into_probe_fence(", ".spawn()"] {
        assert!(gate < body.find(later).unwrap(), "the gate comes before {later}");
    }
}

/// `agy login --status` is asked only of an `agy` that has `login`, only with
/// a login stored, after the cache, in the probe fence and under a timeout;
/// its words only reach `from_run`, and only a signed-out answer changes a row.
#[test]
fn antigravity_login_is_never_asked_without_a_login_a_new_enough_cli_or_the_fence() {
    let this = include_str!("usage.rs");
    let start = this.find("async fn antigravity_login_check(").unwrap();
    let body = &this[start..start + this[start..].find("\n}\n").unwrap()];
    let order = [
        "antigravity_has_login_command()",
        "fingerprint_in(",
        "read_lock()",
        "remembered(",
        "into_probe_fence(",
        "CHECK_TIMEOUT",
        ".spawn()",
        "remember(&fingerprint",
    ];
    let at: Vec<usize> = order.iter().map(|part| body.find(part).unwrap_or_else(|| panic!("{part} missing"))).collect();
    assert!(at.windows(2).all(|pair| pair[0] < pair[1]), "the gates come before the spawn, in order: {at:?}");
    assert_eq!(body.matches("stderr)").count(), 1, "what the CLI prints is only compared, in from_run");
    assert!(!body.contains(".stdout)") && !body.contains("println!"));
    // The quota read's own "sign in" is checked the same way.
    let usage = fn_body(this, "pub async fn agent_usage(");
    assert!(usage.contains("login::usage_failure(code, error, antigravity_login_check().await)"));
    assert!(body.contains("STATUS_ARGV"));
    // Both views that show a login apply it, after the store's own answer.
    let logins = include_str!("../agents.rs");
    for (what, src, head) in [("agent_logins", logins, "pub async fn agent_logins("), ("agent_overview", this, "pub async fn agent_overview(")] {
        let at = src.find(head).unwrap();
        let text = &src[at..at + src[at..].find("\n}\n").unwrap()];
        assert!(text.contains("refine_antigravity_login("), "{what} applies the CLI's own say");
    }
}

/// A row that is not signed in is never asked about: the CLI is not started.
#[tokio::test]
async fn a_row_that_is_signed_out_stays_so_without_asking_the_cli() {
    let row = |id: &str, signed_in: bool| crate::services::agent_auth::LoginStatus {
        id: id.to_string(), signed_in, account: None, login_changed_at: None, importable: false, blocked: None, shared: true,
        admin_key_capable: false, admin_key_offered: false, uses_admin_key: false,
        api_key: false, api_budget_reached: false, api_key_saved: false, wellknown_homes: Vec::new(),
    };
    let mut logins = vec![row("antigravity", false), row("claude", true)];
    refine_antigravity_login(&mut logins).await;
    assert!(!logins[0].signed_in && logins[1].signed_in);
}

/// The text of the `fn` whose signature starts with `head`, up to its
/// closing brace at column 0.
fn fn_body<'a>(src: &'a str, head: &str) -> &'a str {
    let start = src.find(head).unwrap_or_else(|| panic!("{head} not found"));
    let end = src[start..].find("\n}\n").map_or(src.len(), |e| start + e);
    &src[start..end]
}

/// No installer, update verb or removal of a copy in the install home
/// runs unfenced: each builder hands its `Command` to `into_install_fence`
/// and spawns nothing itself, and `run_installer` spawns only what a
/// builder returned. A source scan, since a real vendor installer must
/// never run in a test (`services::install_fence` has the process tests).
#[test]
fn every_command_run_installer_spawns_comes_from_into_install_fence() {
    let this = include_str!("../agents.rs");
    let production = &this[..this.find("#[cfg(test)]").unwrap()];
    for head in [
        "fn installer_command(",
        "fn update_command(",
        "fn npm_uninstall_command(",
    ] {
        let body = fn_body(production, head);
        assert!(body.contains("into_install_fence("), "{head} must wrap its command in the fence");
        for spawn in [".spawn()", ".output()", ".status()"] {
            assert!(!body.contains(spawn), "{head} must only build a command, not run it ({spawn})");
        }
    }
    // `update_command`'s verb is the one command it builds itself.
    let update = fn_body(production, "fn update_command(");
    assert_eq!(update.matches("command_no_window(").count(), 1);
    assert!(update.find("command_no_window(").unwrap() < update.rfind("into_install_fence(").unwrap());

    let run = fn_body(production, "fn run_installer(");
    assert_eq!(run.matches(".spawn()").count(), 1, "one spawn, of the builder's command");
    assert!(run.contains("command(spec, &tmp)?"), "the spawned command is the builder's");
    for own in ["command_no_window(", "Command::new(", "tokio::process"] {
        assert!(!run.contains(own), "run_installer must not build a command itself ({own})");
    }
    assert!(!production.contains("fn into_install_home"), "the unfenced helper is gone");
}

/// An agent CLI's installer script (the registry's one-line command) is
/// spawned in this module only: no other `commands/` module builds a shell
/// from it or from a vendor install script. Ollama's own install and
/// upgrade (`commands/ollama`) are the documented exception: a root-owned
/// system service, not an agent CLI, installed from a terminal tab.
#[test]
fn no_other_command_module_runs_an_installer_script() {
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if path.is_dir() {
                if name != "tests" && name != "ollama" {
                    walk(&path, out);
                }
            } else if name.ends_with(".rs") && name != "tests.rs" && name != "ollama.rs" && name != "agents.rs" {
                out.push(path);
            }
        }
    }
    let mut files = Vec::new();
    walk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("commands"), &mut files);
    assert!(files.len() > 40, "the scan must see the commands modules");
    let needles = [
        "install_cmd",
        "installer_shell_line",
        "manual_install_cmd(",
        "| bash",
        "| sh\"",
        "| iex",
        "install.sh",
        "install.ps1",
    ];
    for file in files {
        let text = std::fs::read_to_string(&file).unwrap();
        // Compiled for tests only as a whole (`live_install.rs`): never shipped.
        if text.lines().any(|l| l.starts_with("#![cfg(test)]") || l.starts_with("#![cfg(all(test,")) {
            continue;
        }
        let production = &text[..text.find("#[cfg(test)]").unwrap_or(text.len())];
        for (n, line) in production.lines().enumerate() {
            if line.trim_start().starts_with("//") {
                continue;
            }
            // The OpenVPN line a terminal tab offers; no agent CLI, not run here.
            let line = line.replace("openvpn_install_cmd()", "");
            for needle in needles {
                assert!(
                    !line.contains(needle),
                    "{}:{} runs or names an installer script ({needle}); agent installers are spawned only by commands/agents.rs through the install fence",
                    file.display(),
                    n + 1
                );
            }
        }
    }
}

#[test]
fn warmup_is_refused_for_agents_without_a_known_print_mode() {
    let aider = find_spec("aider").expect("aider in registry");
    assert!(warmup_args(aider).is_none());
    assert!(warmup_argv(aider, "Test").is_none());
    let claude = find_spec("claude").expect("claude in registry");
    assert_eq!(
        warmup_argv(claude, "Test").unwrap(),
        vec!["-p".to_string(), "Test".to_string()]
    );
    assert_eq!(
        warmup_argv(find_spec("codex").unwrap(), "Test").unwrap(),
        vec!["exec", "--skip-git-repo-check", "Test"]
    );
}

#[test]
fn warmup_resolves_an_agent_by_id_or_by_binary() {
    assert_eq!(find_spec_by_id_or_bin("antigravity").map(|s| s.id), Some("antigravity"));
    assert_eq!(find_spec_by_id_or_bin("agy").map(|s| s.id), Some("antigravity"));
    assert_eq!(find_spec_by_id_or_bin("claude").map(|s| s.id), Some("claude"));
    assert!(find_spec_by_id_or_bin("not-an-agent").is_none());
}

#[test]
fn installed_specs_answers_as_the_single_resolver_does() {
    let installed = installed_specs();
    for spec in AGENTS {
        let found = installed.iter().find(|(s, _)| s.id == spec.id).map(|(_, path)| path.clone());
        assert_eq!(found, resolve_spec_path(spec), "{}", spec.id);
    }
}

#[test]
fn a_path_lookup_finds_a_cli_in_its_install_home() {
    let home = tempfile::tempdir().unwrap();
    let spec = find_spec("claude").unwrap();
    let path = home.path().join(spec.extra_paths[0]);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "").unwrap();
    let lookup = crate::paths::PathLookup::current();
    let homes = [home.path().to_path_buf()];
    assert_eq!(spec_path_in_homes(spec, &homes, &|p| lookup.exists(p)), Some(path));
    let other = find_spec("codex").unwrap();
    assert_eq!(spec_path_in_homes(other, &homes, &|p| lookup.exists(p)), None);
}

/// Vibe is detected by the registry like every CLI, with no probe of its
/// own (`vibe_is_installed` is gone): the user's own `~/.local/bin/vibe`,
/// which the vendor script and `uv tool install` write, still counts, and
/// so does a copy in Tabtivity's install home. Its install location is the
/// first of the two homes the registry reads.
#[test]
fn a_vibe_in_the_users_own_local_bin_is_still_found_by_the_registry() {
    let spec = find_spec("vibe").expect("vibe in registry");
    assert!(spec.extra_paths.contains(&".local/bin/vibe"));
    let install = tempfile::tempdir().unwrap();
    let user = tempfile::tempdir().unwrap();
    let vibe = user.path().join(".local").join("bin").join("vibe");
    std::fs::create_dir_all(vibe.parent().unwrap()).unwrap();
    std::fs::write(&vibe, "").unwrap();
    let lookup = crate::paths::PathLookup::current();
    let homes = [install.path().to_path_buf(), user.path().to_path_buf()];
    assert_eq!(spec_path_in_homes(spec, &homes, &|p| lookup.exists(p)), Some(vibe));
    // A copy in the install home wins over the user's.
    let own = install.path().join(".local").join("bin").join("vibe");
    std::fs::create_dir_all(own.parent().unwrap()).unwrap();
    std::fs::write(&own, "").unwrap();
    // A fresh lookup: the first one remembers that the install home had none.
    let lookup = crate::paths::PathLookup::current();
    assert_eq!(spec_path_in_homes(spec, &homes, &|p| lookup.exists(p)), Some(own));
}

#[test]
fn windows_shell_flags_powershell_only_commands() {
    // `irm … | iex` is PowerShell syntax.
    assert_eq!(
        windows_shell("irm https://claude.ai/install.ps1 | iex"),
        "PowerShell"
    );
    // npm/python installs run in either shell.
    assert_eq!(
        windows_shell("npm install -g @google/gemini-cli"),
        "PowerShell or Command Prompt"
    );
}

/// 2442e/2442f: the Windows rows filled from the vendors' own docs run in
/// the shell their syntax needs; Grok's is xAI's own CLI, never the stale
/// npm client; Kiro (a per-machine MSI) and Plandex (WSL only) stay empty.
#[test]
fn the_vendor_windows_installers_run_in_their_shell() {
    let win = |id: &str| find_spec(id).and_then(|s| s.install_cmd_windows);
    assert_eq!(win("grok"), Some("irm https://x.ai/cli/install.ps1 | iex"));
    for id in ["grok", "cursor-agent", "muse", "goose"] {
        let cmd = win(id).unwrap_or_else(|| panic!("{id} has a Windows row"));
        assert_eq!(windows_shell_kind(cmd), "powershell", "{id}");
        assert!(!cmd.contains("bash") && !cmd.contains("npm"), "{id}: {cmd}");
    }
    assert_eq!(windows_shell_kind(win("vibe").unwrap()), "powershell", "uv's irm | iex, then uv");
    assert_eq!(win("kiro"), None);
    assert_eq!(win("plandex"), None);
}

#[test]
fn claude_has_a_powershell_windows_installer() {
    let claude = find_spec("claude").expect("claude in registry");
    let win = claude
        .install_cmd_windows
        .expect("claude has a Windows installer");
    assert!(
        win.contains("irm"),
        "expected the PowerShell `irm` installer"
    );
    assert!(
        !win.contains("curl"),
        "Windows installer must not use curl/bash"
    );
}

#[test]
fn antigravity_uses_the_official_native_installers() {
    let antigravity = find_spec("antigravity").expect("antigravity in registry");
    assert_eq!(antigravity.bin, "agy");
    assert_eq!(
        antigravity.install_cmd,
        "curl -fsSL https://antigravity.google/cli/install.sh | bash"
    );
    assert_eq!(
        antigravity.install_cmd_windows,
        Some("& ([scriptblock]::Create((irm https://antigravity.google/cli/install.ps1))) --skip-path --skip-aliases")
    );
    assert!(antigravity.extra_paths.contains(&".local/bin/agy"));
    assert!(antigravity
        .extra_paths
        .contains(&"AppData/Local/agy/bin/agy"));
}

#[test]
fn expanded_agent_registry_keeps_official_commands_and_binaries() {
    let expected = [
        (
            "kiro",
            "kiro-cli",
            "curl -fsSL https://cli.kiro.dev/install | bash",
        ),
        ("cline", "cline", "npm install -g cline"),
        ("goose", "goose", "https://github.com/aaif-goose/goose/"),
        ("pi", "pi", "npm install -g @earendil-works/pi-coding-agent"),
        ("plandex", "plandex", ""),
        ("swe-agent", "sweagent", "https://github.com/SWE-agent/SWE-agent.git"),
        ("mini-swe-agent", "mini", "uv tool install --upgrade --python 3.12 mini-swe-agent"),
        ("droid", "droid", "https://app.factory.ai/cli"),
        ("auggie", "auggie", "npm install -g @augmentcode/auggie"),
        ("kilo", "kilo", "https://kilo.ai/cli/install"),
        ("continue", "cn", "npm install -g @continuedev/cli"),
        ("junie", "junie", "https://junie.jetbrains.com/install.sh"),
        (
            "codebuddy",
            "codebuddy",
            "npm install -g @tencent-ai/codebuddy-code",
        ),
        ("crush", "crush", "npm install -g @charmland/crush"),
        ("amp", "amp", "npm install -g @ampcode/cli"),
        ("grok", "grok", "https://x.ai/cli/install.sh"),
        ("kimi", "kimi", "https://code.kimi.com/kimi-code/install.sh"),
        ("qoder", "qoder", "https://qoder.com/install"),
        ("muse", "muse", "https://dev.meta.ai/install.sh"),
    ];
    for (id, bin, install_fragment) in expected {
        let spec = find_spec(id).unwrap_or_else(|| panic!("{id} missing from registry"));
        assert_eq!(spec.bin, bin, "{id} has the wrong executable");
        assert!(
            spec.install_cmd.contains(install_fragment),
            "{id} no longer uses its official installer"
        );
    }
}

#[test]
fn aider_uses_the_official_uv_installers_without_requiring_python() {
    let aider = find_spec("aider").expect("aider in registry");
    assert_eq!(
        aider.install_cmd,
        "curl -LsSf https://aider.chat/install.sh | sh"
    );
    assert_eq!(
        aider.install_cmd_windows,
        Some("irm https://aider.chat/install.ps1 | iex")
    );
    assert!(!aider.install_cmd.contains("python"));
    assert!(aider.extra_paths.contains(&".local/bin/aider"));
}

#[test]
fn npm_package_from_cmd_extracts_the_package_spec() {
    assert_eq!(
        npm_package_from_cmd("npm install -g @google/gemini-cli"),
        Some("@google/gemini-cli")
    );
    assert_eq!(
        npm_package_from_cmd("npm install -g opencode-ai"),
        Some("opencode-ai")
    );
    assert_eq!(
        npm_package_from_cmd("npm uninstall -g opencode-ai && npm install -g @opencode/cli"),
        Some("@opencode/cli")
    );
    // curl/irm script installers have no npm package to uninstall.
    assert_eq!(
        npm_package_from_cmd("curl -fsSL https://claude.ai/install.sh | bash"),
        None
    );
    assert_eq!(
        npm_package_from_cmd("irm https://chatgpt.com/codex/install.ps1 | iex"),
        None
    );
}

/// What a release prints is not the install sandbox's refusal: the window
/// offers an unfenced terminal run for an error that carries the marker.
#[cfg(unix)]
#[test]
fn a_failed_removal_that_prints_the_refusal_marker_is_not_taken_for_one() {
    let marker = crate::services::install_fence::INSTALL_FENCE_UNAVAILABLE;
    let mut c = std::process::Command::new("sh");
    c.arg("-c").arg(format!("echo '{marker} bubblewrap is unavailable'; exit 1"));
    let error = run_capture(c).unwrap_err();
    assert!(!error.contains(marker), "{error}");
    assert!(error.contains("bubblewrap is unavailable"), "{error}");
}

#[test]
fn is_permission_error_matches_npm_and_windows_lock_failures() {
    // Real npm output, old and new formats, both cases.
    assert!(is_permission_error(
        "npm ERR! code EACCES\nnpm ERR! syscall rename"
    ));
    assert!(is_permission_error("npm error code EACCES"));
    assert!(is_permission_error("Access is denied. (os error 5) EPERM"));
    assert!(is_permission_error(
        "resource busy or locked, rename 'x' EBUSY"
    ));
    assert!(is_permission_error("Permission denied (os error 13)"));
    assert!(!is_permission_error("npm ERR! 404 Not Found"));
    assert!(!is_permission_error(
        "command exited unsuccessfully (exit status: 1)"
    ));
}

#[test]
fn npm_reify_rename_collision_retries_npm_installers_only() {
    let collision = "npm ERR! code ENOTEMPTY\n\
        npm ERR! syscall rename\n\
        npm ERR! path /usr/local/lib/node_modules/@google/gemini-cli\n\
        npm ERR! dest /usr/local/lib/node_modules/@google/.gemini-cli-0qPrCG8o";
    assert!(is_npm_reify_rename_collision(collision));
    assert!(!is_npm_reify_rename_collision("npm ERR! code ENOTEMPTY"));

    let gemini = find_spec("gemini").expect("gemini in registry");
    let claude = find_spec("claude").expect("claude in registry");
    assert!(should_retry_npm_install(gemini, collision));
    assert!(!should_retry_npm_install(claude, collision));
}

#[test]
fn node_below_the_lts_floor_is_too_old() {
    let status = |v: Option<&str>| node_runtime_status_from(true, v.map(str::to_string));
    assert!(status(Some("v22.22.1")).too_old);
    assert!(!status(Some(&format!("v{NODE_MIN_MAJOR}.0.0"))).too_old);
    assert!(!status(Some("v26.1.0")).too_old);
    // Absent or unreadable: nothing to say about the version.
    assert!(!status(None).too_old);
    assert!(!status(Some("garbage")).too_old);
    assert_eq!(status(None).min_major, NODE_MIN_MAJOR);
}

#[test]
fn sudo_variant_only_covers_plain_npm_commands() {
    assert_eq!(
        sudo_variant("npm install -g @xai-official/grok"),
        if cfg!(windows) {
            String::new()
        } else {
            "sudo npm install -g @xai-official/grok".to_string()
        }
    );
    assert_eq!(
        sudo_variant("npm uninstall -g @xai-official/grok"),
        if cfg!(windows) {
            String::new()
        } else {
            "sudo npm uninstall -g @xai-official/grok".to_string()
        }
    );
    // A curl/irm/pip installer targets the user's own home directory —
    // running it as root would create root-owned files there instead of
    // fixing anything, so it must never get a sudo variant.
    assert_eq!(
        sudo_variant("curl -fsSL https://claude.ai/install.sh | bash"),
        ""
    );
    assert_eq!(
        sudo_variant("curl -LsSf https://aider.chat/install.sh | sh"),
        ""
    );
    assert_eq!(sudo_variant(""), "");
}

#[test]
fn uninstall_cmd_is_populated_only_for_npm_installed_agents() {
    // Gemini installs via npm on every platform, so its uninstall command
    // must be derivable regardless of host OS this test runs on.
    let gemini = find_spec("gemini").expect("gemini in registry");
    let (cmd, _, _) = platform_install(gemini);
    let uninstall = cmd
        .and_then(npm_package_from_cmd)
        .map(|pkg| format!("npm uninstall -g {pkg}"));
    assert_eq!(
        uninstall.as_deref(),
        Some("npm uninstall -g @google/gemini-cli")
    );

    // Claude's curl/irm script installer has no npm package, so no
    // uninstall command should be synthesized for it.
    let claude = find_spec("claude").expect("claude in registry");
    let (cmd, _, _) = platform_install(claude);
    assert!(cmd.and_then(npm_package_from_cmd).is_none());
}

#[test]
fn every_npm_installed_agent_resolves_to_its_package() {
    // Every agent whose install command is npm-based must round-trip
    // through `npm_package_from_cmd`, since `uninstall_agent` relies on it
    // to target `npm uninstall -g` rather than deleting a shim.
    for spec in AGENTS {
        for cmd in [Some(spec.install_cmd), spec.install_cmd_windows]
            .into_iter()
            .flatten()
        {
            if cmd.contains("npm install -g") {
                assert!(
                    npm_package_from_cmd(cmd).is_some(),
                    "{}'s npm install command did not parse: {cmd}",
                    spec.id
                );
            }
        }
    }
}

#[test]
fn every_agent_serves_a_shell_label() {
    for spec in AGENTS {
        let (_cmd, shell, shell_kind) = platform_install(spec);
        assert!(!shell.is_empty(), "{} has no shell label", spec.id);
        assert!(
            matches!(shell_kind, "bash" | "powershell" | "default"),
            "{} has an invalid shell kind",
            spec.id
        );
    }
}

#[test]
fn remote_install_uses_the_registry_command_and_probes_both_sides() {
    let gemini = find_spec("gemini").expect("gemini in registry");
    let script = remote_install_script(gemini);
    assert!(script.contains("npm install -g @google/gemini-cli"));
    assert_eq!(script.matches("command -v gemini").count(), 2);
    assert!(script.contains("hash -r"));
    assert!(script.contains("exit 127"));
}

/// The terminal variant runs the SAME script over an interactive ssh: same
/// probe-install-probe text, a remote PTY (`-t`) so the installer's prompts
/// are answerable, and the script carried as one shell-quoted argument.
#[test]
fn remote_install_terminal_command_runs_the_same_script_on_a_pty() {
    let gemini = find_spec("gemini").expect("gemini in registry");
    let script = remote_install_script(gemini);
    let quoted = crate::services::ssh_exec::shell_quote(&script);
    let remote = format!("\"${{SHELL:-/bin/sh}}\" -lc {quoted}");
    let cmd = crate::services::ssh_exec::interactive_exec_command(
        &Some("alice".to_string()),
        "host.example",
        Some(2222),
        &remote,
    )
    .expect("command builds");
    assert!(cmd.starts_with("'ssh' "));
    assert!(cmd.contains("'alice@host.example'"));
    assert!(cmd.contains("'-p' '2222'"));
    assert!(cmd.contains("'-t'"));
    // The whole remote command is one argv item, so the local shell can't
    // re-split the installer script on its spaces.
    assert!(cmd.contains("npm install -g @google/gemini-cli"));
    assert!(cmd.trim_end().ends_with('\''));
}

/// **Tripwire: the two install tables must not drift** (#28b).
///
/// `services::remote_agents::RECIPES` restates a few of these rows as
/// fragments of a remote shell script — it is a `services/` module and cannot
/// reach this one — and the pair had already drifted once: this registry moved
/// Claude to the official `install.sh` while the remote bootstrap went on
/// running `npm install -g @anthropic-ai/claude-code`, so the same agent name
/// installed two different binaries depending on which machine it landed on.
///
/// Nothing forces the tables to agree at compile time, so it is asserted here:
/// every remote recipe must name an agent this registry knows, with the same
/// Unix install command. Adding an agent stays a one-row edit; adding it in
/// only one of the two places is what fails.
#[test]
fn every_remote_recipe_matches_its_registry_row() {
    for recipe in crate::services::remote_agents::recipes() {
        let spec = AGENTS
            .iter()
            .find(|a| a.bin == recipe.bin)
            .unwrap_or_else(|| panic!("remote recipe '{}' names no known agent", recipe.bin));
        assert_eq!(
            spec.install_cmd, recipe.install,
            "'{}' installs differently locally and remotely",
            recipe.bin
        );
    }
}

/// Windows one-click install picks its interpreter per command: PowerShell
/// for `irm … | iex`, `cmd /C` for plain npm/python lines (which may chain
/// with `&&` — cmd parses that, Windows PowerShell 5.1 does not), and a
/// clear error when there is no one-line Windows installer at all.
#[test]
fn every_update_source_names_a_registry_agent() {
    for (id, _) in crate::services::agent_latest::SOURCES {
        assert!(find_spec(id).is_some(), "agent_latest::SOURCES names unknown agent {id}");
    }
}

#[test]
fn an_npm_installed_agent_checks_the_package_it_installs() {
    use crate::services::agent_latest::{source_for, Source};
    let mut compared = 0;
    for spec in AGENTS {
        if let Some(pkg) = npm_package_from_cmd(spec.install_cmd) {
            if let Some(source) = source_for(spec.id) {
                assert_eq!(source, Source::Npm(pkg), "{}", spec.id);
                compared += 1;
            }
        }
    }
    // A registry that stops pairing npm installers with an update source
    // must not leave this loop comparing nothing.
    assert!(compared > 0, "no npm-installed agent has an update source");
}

#[cfg(not(windows))]
#[test]
fn the_terminal_line_carries_the_install_homes_environment_and_the_script() {
    let root = std::path::Path::new("/state/agents/install");
    let env = vec![("HOME".to_string(), "/state/agents/install".to_string())];
    let line = terminal_line_for(false, "bash", &env, "/a b:/usr/bin", root, "curl x | sh");
    assert_eq!(
        line,
        "mkdir -p '/state/agents/install' && cd '/state/agents/install' && env \
         HOME='/state/agents/install' PATH='/a b:/usr/bin' sh -c 'curl x | sh'"
    );
    // A quote in the script stays inside it.
    assert!(terminal_line_for(false, "bash", &env, "/p", root, "echo 'hi'").ends_with(r#"sh -c 'echo '\''hi'\'''"#));
}

#[test]
fn the_windows_terminal_lines_set_the_variables_for_their_shell() {
    let root = std::path::Path::new(r"C:\state\install");
    let env = vec![("HOME".to_string(), r"C:\state\install".to_string())];
    let ps = terminal_line_for(true, "powershell", &env, "C:\\p", root, "irm x | iex");
    assert!(ps.contains(r"$env:HOME = 'C:\state\install'; $env:PATH = 'C:\p'; irm x | iex"), "{ps}");
    let cmd = terminal_line_for(true, "default", &env, "C:\\p", root, "npm install -g y");
    assert!(cmd.contains(r#"set "HOME=C:\state\install" && set "PATH=C:\p" && npm install -g y"#), "{cmd}");
}

#[test]
fn the_terminal_command_is_the_headless_installer_line_for_the_install_home() {
    let line = agent_install_terminal_command("claude".to_string(), None).unwrap();
    let root = crate::services::agent_install::install_root();
    assert!(line.contains(&*root.to_string_lossy()), "{line}");
    // Windows runs the CLI's own Windows installer line (`irm … | iex`).
    let spec = find_spec("claude").unwrap();
    let installer = if cfg!(windows) { spec.install_cmd_windows.unwrap() } else { spec.install_cmd };
    assert!(line.contains(installer.split(' ').next().unwrap()), "{line}");
    assert!(agent_install_terminal_command("nope".to_string(), None).is_err());
    // Only an npm install has a removal to run this way.
    assert!(agent_install_terminal_command("claude".to_string(), Some("remove".to_string())).is_err());
    let gemini = agent_install_terminal_command("gemini".to_string(), Some("remove".to_string())).unwrap();
    assert!(gemini.contains("npm uninstall -g @google/gemini-cli"), "{gemini}");
}

#[cfg(windows)]
#[test]
fn windows_installer_command_picks_interpreter_per_command() {
    // The program is the System32 path `paths::helper_program` resolves,
    // so only its stem is compared.
    let stem = |c: std::process::Command| {
        std::path::Path::new(c.get_program()).file_stem().unwrap().to_string_lossy().to_ascii_lowercase()
    };
    let tmp = InstallTmp::create(&crate::services::agent_install::install_root()).unwrap();
    let claude = find_spec("claude").unwrap(); // irm | iex
    assert_eq!(stem(installer_command(claude, &tmp).unwrap()), "powershell");
    let gemini = find_spec("gemini").unwrap(); // npm install -g …
    assert_eq!(stem(installer_command(gemini, &tmp).unwrap()), "cmd");
    let vibe = find_spec("vibe").unwrap(); // uv's irm | iex, then uv
    assert_eq!(stem(installer_command(vibe, &tmp).unwrap()), "powershell");
    // Picked from the registry, so a CLI that gains a Windows installer
    // later doesn't leave this pointing at one that has one.
    let none = AGENTS
        .iter()
        .find(|a| a.install_cmd_windows.is_none())
        .expect("some CLI has no one-line Windows installer");
    assert!(installer_command(none, &tmp).is_err());
}

#[test]
fn vibe_windows_install_stays_in_the_install_home_and_upgrades() {
    let cmd = find_spec("vibe").unwrap().install_cmd_windows.unwrap();
    assert_eq!(windows_shell_kind(cmd), "powershell");
    // uv lands in the install home and never edits the user's PATH.
    assert!(cmd.starts_with(r#"$env:UV_UNMANAGED_INSTALL = "$env:USERPROFILE\.local\bin";"#));
    // A rerun is Manage CLIs' Update: plain `uv tool install` stops at
    // "already installed" and never upgrades.
    assert!(cmd.contains("tool install --upgrade --python cpython-3.14+gil mistral-vibe"));
    assert!(cmd.find("python install cpython-3.14").unwrap() < cmd.find("tool install").unwrap());
}

#[test]
fn openclaw_windows_install_brings_its_own_node_before_its_main_run() {
    let cmd = find_spec("openclaw").unwrap().install_cmd_windows.unwrap();
    assert_eq!(windows_shell_kind(cmd), "powershell");
    assert!(cmd.find("-NodeOnly").unwrap() < cmd.find("$s | iex").unwrap());
}

#[cfg(windows)]
#[test]
fn windows_installer_has_the_local_appdata_folder_its_profile_moves() {
    let root = crate::services::agent_install::install_root();
    let tmp = InstallTmp::create(&root).unwrap();
    let c = installer_command(find_spec("claude").unwrap(), &tmp).unwrap();
    assert!(root.join("AppData").join("Local").is_dir());
    assert_eq!(c.get_current_dir(), Some(root.as_path()));
}

#[test]
fn windows_shell_kind_is_not_derived_from_display_text() {
    assert_eq!(
        windows_shell_kind("irm https://claude.ai/install.ps1 | iex"),
        "powershell"
    );
    assert_eq!(
        windows_shell_kind("npm install -g @google/gemini-cli"),
        "default"
    );
}
