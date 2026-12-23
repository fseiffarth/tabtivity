use crate::brand::SLUG;
use super::*;

/// 2442r: a found tmux stands for the run, a missing one is asked again
/// after the TTL, so an install is noticed without a restart.
#[test]
fn a_missing_tmux_is_probed_again_after_the_ttl() {
    let t0 = std::time::Instant::now();
    let ttl = std::time::Duration::from_secs(30);
    let later = t0 + std::time::Duration::from_secs(31);
    assert_eq!(cached_probe(None, t0, ttl), None);
    assert_eq!(cached_probe(Some((true, t0)), later, ttl), Some(true));
    assert_eq!(cached_probe(Some((false, t0)), t0 + std::time::Duration::from_secs(5), ttl), Some(false));
    assert_eq!(cached_probe(Some((false, t0)), later, ttl), None);
}

fn env_of(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

#[test]
fn shell_tab_uses_default_login_shell_and_options() {
    // No target command → bare new-session (tmux's default login shell) so the
    // shell survives a typed command's completion; options chained after `;`.
    let mut args = local_tmux_args_with(concat!(crate::app_slug!(), "-abc"), "", &[], &HashMap::new(), false);
    // The leftovers of an earlier build go first, before the session is made.
    let start = args.iter().position(|a| a == "set-environment").unwrap();
    let cleared: Vec<String> = args.drain(start..start + 5 * stale_global_env().len()).collect();
    for (name, chunk) in stale_global_env().iter().zip(cleared.chunks(5)) {
        assert_eq!(chunk, ["set-environment", "-g", "-u", name, ";"]);
    }
    assert_eq!(
        args,
        vec![
            "-u",
            // history-limit precedes new-session: a pane copies it at
            // creation, so the trailing `-t`-scoped sets are too late.
            "set-option",
            "-g",
            "history-limit",
            "10000",
            ";",
            "new-session",
            "-A",
            "-s",
            concat!(crate::app_slug!(), "-abc"),
            ";",
            "set-option",
            "-t",
            concat!(crate::app_slug!(), "-abc"),
            "status",
            "off",
            ";",
            "set-option",
            "-t",
            concat!(crate::app_slug!(), "-abc"),
            "mouse",
            "on",
            ";",
            "set-window-option",
            "-t",
            concat!(crate::app_slug!(), "-abc"),
            "window-size",
            "largest",
            ";",
            "set-window-option",
            "-q",
            "-t",
            concat!(crate::app_slug!(), "-abc"),
            "allow-passthrough",
            "on",
            ";",
            "set-option",
            "-t",
            concat!(crate::app_slug!(), "-abc"),
            "prefix",
            "None",
        ]
    );
}

/// TODO #2347: every client of a session has its own size, and the window
/// follows the one in use — `latest` wherever the tmux is new enough for
/// it; the attach a second client runs never creates a session.
#[test]
fn windows_follow_the_latest_client_and_an_attach_never_creates() {
    let args = local_tmux_args_with("s1", "", &[], &HashMap::new(), true);
    let at = args.iter().position(|a| a == "window-size").expect("window-size is set");
    assert_eq!(args[at + 1], "latest");
    assert_eq!(window_size_policy(false), "largest", "tmux before 3.2 keeps the old policy");
    let attach = attach_argv("s1");
    assert!(attach.ends_with(&["-u".to_string(), "attach-session".into(), "-t".into(), "=s1".into()]), "{attach:?}");
    assert!(!attach.iter().any(|a| a == "new-session" || a == "-A"));
}

#[test]
fn command_tab_runs_command_then_keeps_a_shell() {
    // A command tab keeps a login shell AFTER the command so the finished run
    // reattaches (resumable-command-tab guarantee) instead of re-running.
    let args =
        local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "python", &["train.py".into()], &HashMap::new(), true);
    let new_session = args.iter().position(|a| a == "new-session").unwrap();
    assert_eq!(args[new_session - 1], ";");
    assert!(args.iter().any(|a| a == concat!(crate::app_slug!(), "-x")));
    let target = &args[new_session + 4];
    assert_eq!(
        target,
        "'python' 'train.py'; exec \"${SHELL:-/bin/bash}\" -l"
    );
    // Options still trail.
    assert!(args
        .windows(2)
        .any(|w| w == [";".to_string(), "set-option".to_string()]));
}

#[test]
fn tab_env_reaches_the_session_as_new_session_flags() {
    // The pane does not inherit the client's environment (tmux copies the
    // SERVER's), so the tab's own variables ride on `new-session -e` — sorted,
    // one argv item each, before `-s`.
    let env = env_of(&[
        (crate::app_env!("TAB_UID"), "tab-uid-1"),
        ("ANTHROPIC_MODEL", "opus"),
        // A provider API key's carrier is a secret (`SECRET_ENV`): never
        // on `-e`. "sk-test" rather than a bare letter:
        // `scripts/privacy-check.sh` clears an api_key whose value is
        // built out of placeholder words, and reports every other one — a
        // fixture must not need the override.
        (crate::services::agent_api_keys::ANTHROPIC_CARRIER, "sk-test"),
        // tmux owns TERM per pane; a bad key would land unquoted in `export`.
        ("TERM", "xterm-256color"),
        ("not a key", "x"),
    ]);
    let args = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "claude", &[], &env, true);
    let e: Vec<&str> = args
        .windows(2)
        .filter(|w| w[0] == "-e")
        .map(|w| w[1].as_str())
        .collect();
    assert_eq!(e, vec!["ANTHROPIC_MODEL=opus", concat!(crate::app_upper!(), "_TAB_UID=tab-uid-1")]);
    // …and the flags precede the session name, as tmux requires.
    let dash_s = args.iter().position(|a| a == "-s").unwrap();
    assert!(args.iter().position(|a| a == "-e").unwrap() < dash_s);
    assert_eq!(args[dash_s + 1], concat!(crate::app_slug!(), "-x"));
}

#[test]
fn without_session_env_support_a_command_tab_exports_inline() {
    // tmux < 3.2 has no `-e`; an agent tab still gets its key by exporting it
    // at the head of the command line tmux runs.
    // `_Q` sorts after the app's variable whatever the app is called.
    let env = env_of(&[(crate::app_env!("TAB_UID"), "tab-uid-1"), ("_Q", "a'b c")]);
    let args = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "claude", &[], &env, false);
    assert!(!args.iter().any(|a| a == "-e"));
    let name = args.iter().position(|a| a == "-s").unwrap();
    assert_eq!(
        args[name + 2],
        concat!("export ", crate::app_upper!(), "_TAB_UID='tab-uid-1'; export _Q='a'\\''b c'; \
             'claude'; exec \"${SHELL:-/bin/bash}\" -l")
    );
}

#[test]
fn launcher_script_execs_the_same_quoted_line() {
    // The script carries exactly the text the inline form would have put on
    // the tmux argv — exports first when the tmux lacks `-e`, then the
    // quoted command — behind `exec`, so the command replaces the script's
    // shell the way it replaced nothing inline.
    let env = env_of(&[(crate::app_env!("TAB_UID"), "tab-uid-1")]);
    let args = vec!["--bind".to_string(), "/a b".to_string(), "it's".to_string()];
    assert_eq!(
        launcher_script("bwrap", &args, &env, true),
        "#!/bin/sh\nexec 'bwrap' '--bind' '/a b' 'it'\\''s'\n"
    );
    assert_eq!(
        launcher_script("bwrap", &args, &env, false),
        concat!("#!/bin/sh\nexport ", crate::app_upper!(), "_TAB_UID='tab-uid-1'\nexec 'bwrap' '--bind' '/a b' 'it'\\''s'\n")
    );
}

/// tmux hands a new session's first pane the creating client's PATH, over
/// the session's `-e PATH=…` (tmux 3.6, 2026-12-07): a fenced tab's agent
/// PATH (`agent_fence::set_agent_path`) then never reached its pane, the
/// shim inside found no CLI that lives only in the install tree
/// (`opencode: command not found`, status 127). The tab's PATH rides on
/// the command line, where nothing overrides it — inline and in the script.
#[test]
fn the_tabs_path_is_exported_on_its_own_command_line() {
    let env = env_of(&[(crate::app_env!("AGENT_FENCE"), "1"), ("PATH", "/agent/bin:/usr/bin")]);
    let args = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "bwrap", &["--".to_string()], &env, true);
    let dash_s = args.iter().position(|a| a == "-s").unwrap();
    assert_eq!(args[dash_s + 2], "export PATH='/agent/bin:/usr/bin'; 'bwrap' '--'");
    assert_eq!(
        launcher_script("bwrap", &["--".to_string()], &env, true),
        "#!/bin/sh\nexport PATH='/agent/bin:/usr/bin'\nexec 'bwrap' '--'\n"
    );
    // Without `-e` it is one of the exports already, once.
    let line = command_line("bwrap", &[], &env, false).unwrap();
    assert_eq!(line.matches("export PATH=").count(), 1, "{line}");
    // A tab without a PATH of its own keeps the client's.
    assert_eq!(command_line("bwrap", &[], &env_of(&[]), true).unwrap(), "'bwrap'");
}

/// A fenced agent's pane is not followed by a login shell outside the fence
/// (a phone on the exited tab would type into it with `shell_tabs` off): it
/// ends, and `remain-on-exit` keeps it on screen, dead. An unfenced command
/// keeps its trailing shell.
#[test]
fn the_pane_dead_probe_names_the_session_exactly() {
    let argv = local_tmux_pane_dead_args(concat!(crate::app_slug!(), "-s"));
    assert_eq!(argv[3], format!("={}-s:", crate::app_slug!()));
    assert_eq!(argv[4], "#{pane_dead}");
    assert!(pane_dead_answer("1\n"));
    assert!(!pane_dead_answer("0\n"));
    assert!(!pane_dead_answer(""));
}

#[test]
fn a_fenced_command_leaves_a_dead_pane_and_no_shell() {
    let env = env_of(&[]);
    let session = concat!(crate::app_slug!(), "-x");
    for fence in ["bwrap", "/usr/bin/sandbox-exec"] {
        let args = local_tmux_args_with(session, fence, &["claude".into()], &env, true);
        let at = args.iter().position(|a| a == "-s").unwrap() + 2;
        assert_eq!(args[at], format!("'{fence}' 'claude'"), "{args:?}");
        assert!(!args.iter().any(|a| a.contains("SHELL") || a.contains("stty")), "{args:?}");
        let kept = args.windows(6).any(|w| w == [";", "set-window-option", "-t", session, "remain-on-exit", "on"]);
        assert!(kept, "{args:?}");
    }
    // The fence's own marker counts as well as the launcher's name.
    let marked = env_of(&[(crate::app_env!("AGENT_FENCE"), "1")]);
    let args = local_tmux_args_with(session, "/bin/sh", &["-c".into(), "x".into()], &marked, true);
    assert!(args.iter().any(|a| a == "remain-on-exit"), "{args:?}");
    // An unfenced command and a shell tab keep today's behaviour.
    let args = local_tmux_args_with(session, "claude", &[], &env, true);
    assert!(args.iter().any(|a| a == &format!("'claude'; {}", trailing_shell(false))));
    assert!(!args.iter().any(|a| a == "remain-on-exit"), "{args:?}");
    let args = local_tmux_args_with(session, "", &[], &env, true);
    assert!(!args.iter().any(|a| a == "remain-on-exit"), "{args:?}");
}

/// The pane stays dead *before* the rest of the session options, so an agent
/// that fails at once cannot take the session with it.
#[test]
fn remain_on_exit_comes_right_after_the_new_session() {
    let env = env_of(&[]);
    let session = concat!(crate::app_slug!(), "-x");
    let args = local_tmux_args_for(session, Some("'/l.sh'"), &env, true, true);
    let new = args.iter().position(|a| a == "new-session").unwrap();
    let kept = args.iter().position(|a| a == "remain-on-exit").unwrap();
    let first_option = args.iter().skip(new).position(|a| a == "status").unwrap() + new;
    assert!(new < kept && kept < first_option, "{args:?}");
    assert!(args.iter().any(|a| a == "'/l.sh'"), "{args:?}");
}

/// The shell after an unfenced command that carried a key (the Host
/// session) loses every carrier — every proxy token's, the user's own
/// key's and the administrator's alike (#2389) — and nothing else.
#[test]
fn the_shell_after_a_carrying_host_command_drops_every_carrier() {
    let line = trailing_shell(true);
    for key in SECRET_ENV {
        let carrier = key.starts_with(crate::services::agent_exec::CARRIER_PREFIX);
        assert_eq!(line.contains(&format!("-u {key} ")), carrier, "{key}");
    }
    assert!(line.contains(&format!("-u {} ", crate::services::agent_api_keys::GEMINI_CARRIER)));
    assert!(!line.contains("stty"), "{line}");
    assert_eq!(trailing_shell(false), "exec \"${SHELL:-/bin/bash}\" -l");
}

/// The root console's Host session: unfenced, `agent_exec` in front of its
/// CLI. The key's carrier is off every argv, and the user's own shell
/// left in the tab after the agent does not keep it.
#[test]
fn a_host_sessions_shell_keeps_no_key_carrier() {
    use crate::services::agent_api_keys::{ANTHROPIC_CARRIER, CARRIERS};
    let env = env_of(&[
        (crate::app_env!("HOST_SESSION"), "1"),
        (ANTHROPIC_CARRIER, "sk-test-host-s3cret"),
    ]);
    let args = [
        crate::services::agent_exec::MODE_FLAG.to_string(),
        "claude".to_string(),
    ];
    for session_env in [true, false] {
        let argv = local_tmux_args_with(
            concat!(crate::app_slug!(), "-x"),
            "/proc/1/exe",
            &args,
            &env,
            session_env,
        );
        // On < 3.2 `launch_prep` drops the carriers before this wrap.
        if session_env {
            assert!(!argv.iter().any(|a| a.contains("s3cret")), "{argv:?}");
        }
        let line = argv.iter().find(|a| a.contains("--agent-exec")).unwrap();
        let tail = trailing_shell(true);
        assert!(line.ends_with(&tail), "{line}");
        for carrier in CARRIERS {
            assert!(tail.contains(&format!("-u {carrier} ")), "{tail}");
        }
        // No drain and no other secret dropped: it is the user's shell.
        assert!(!tail.contains("stty"));
        assert!(!tail.contains(crate::services::root_mcp::TOKEN_ENV));
    }
    // `sh` really runs it: the carrier is gone, the rest is kept.
    #[cfg(unix)]
    {
        let tail = trailing_shell(true).replace("\"${SHELL:-/bin/bash}\" -l", "sh -c 'printf \"%s|%s\" \"${C-unset}\" \"$KEEP\"'");
        let probe = tail.replace("${C-unset}", &format!("${{{ANTHROPIC_CARRIER}-unset}}"));
        let out = std::process::Command::new("sh")
            .args(["-c", &probe])
            .env(ANTHROPIC_CARRIER, "sk-test-fake")
            .env("KEEP", "kept")
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "unset|kept");
    }
}

/// The token carriers hold the slots after the MCP tokens, 8636 on.
#[test]
fn key_carriers_hold_the_slots_after_the_mcp_tokens() {
    for (i, carrier) in crate::services::agent_api_keys::CARRIERS.iter().enumerate() {
        let at = SECRET_ENV.iter().position(|k| k == carrier).unwrap();
        // The three built-ins keep their slots; the eight custom endpoint
        // carriers are appended after the trace exporter's, 8645 on.
        let slot = match i {
            0 | 1 => 8636 + i,
            2 => 8639,
            _ => 8645 + (i - 3),
        };
        assert_eq!(SECRET_UPDATE_ENV_SLOT + at, slot, "{carrier}");
    }
    assert_eq!(crate::services::agent_api_keys::CARRIERS.len(), 3 + 8);
    assert_eq!(SECRET_ENV.len(), 24);
    assert_eq!(SECRET_UPDATE_ENV_SLOT + SECRET_ENV.len() - 1, 8653);
    let relay = SECRET_ENV.iter().position(|k| *k == crate::services::api_proxy::RUNTIME_TOKEN_CARRIER).unwrap();
    assert_eq!(SECRET_UPDATE_ENV_SLOT + relay, 8653, "the runtime relay token is appended, slot 8653");
    assert!(!SECRET_ENV.contains(&crate::services::api_proxy::RUNTIME_TOKEN_ENV));
    let otel = SECRET_ENV.iter().position(|k| *k == crate::services::claude_otel::CARRIER).unwrap();
    assert_eq!(SECRET_UPDATE_ENV_SLOT + otel, 8644, "the trace exporter's bearer is appended, slot 8644");
    let print = SECRET_ENV.iter().position(|k| *k == crate::services::root_mcp::PRINT_TOKEN_ENV).unwrap();
    assert_eq!(SECRET_UPDATE_ENV_SLOT + print, 8641, "the print token is appended, slot 8641");
    let claude = SECRET_ENV.iter().position(|k| *k == crate::services::claude_token::CARRIER).unwrap();
    assert_eq!(SECRET_UPDATE_ENV_SLOT + claude, 8642);
    let tabs = SECRET_ENV.iter().position(|k| *k == crate::services::root_mcp::TABS_TOKEN_ENV).unwrap();
    assert_eq!(SECRET_UPDATE_ENV_SLOT + tabs, 8643, "the tab messages token is appended, slot 8643");
    for var in crate::services::agent_api_keys::ENV_VARS {
        assert!(!SECRET_ENV.contains(var), "{var}");
    }
}

#[test]
fn the_root_mcp_token_never_reaches_the_launcher_script() {
    // A fenced root agent's argv always takes the launcher path, and the
    // script outlives a crash on disk — the token rides on tmux's argv.
    let env = env_of(&[
        (crate::app_env!("TAB_UID"), "tab-uid-1"),
        (crate::services::root_mcp::TOKEN_ENV, "s3cret"),
    ]);
    for session_env in [true, false] {
        let script = launcher_script("claude", &[], &env, session_env);
        assert!(!script.contains("s3cret"), "{script}");
    }
    assert_eq!(launcher_line("/l.sh", &env, true), "'/l.sh'");
    assert_eq!(
        launcher_line("/l.sh", &env, false),
        concat!("env ", crate::app_upper!(), "_ROOT_MCP_TOKEN='s3cret' '/l.sh'")
    );
    assert_eq!(launcher_line("/l.sh", &env_of(&[("A", "b")]), false), "'/l.sh'");
}

#[test]
fn a_fence_sized_argv_is_over_budget_and_the_launcher_form_is_not() {
    // A fenced agent on a well-used machine: one `--ro-bind src dst` per
    // transcript dir, and 120 of those already pass tmux's message
    // limit — which is `command too long` and a dead tab. The launcher
    // form of the same tab is a few hundred bytes regardless.
    let mut fence: Vec<String> = Vec::new();
    for i in 0..120 {
        let p = format!("/home/user/.claude/projects/-home-user-{SLUG}-projects-project-{i:03}");
        fence.extend(["--ro-bind".to_string(), p.clone(), p]);
    }
    fence.extend(["--".to_string(), "claude".to_string()]);
    let env = env_of(&[(crate::app_env!("TAB_UID"), "tab-uid-1")]);
    let inline = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "bwrap", &fence, &env, true);
    assert!(argv_bytes(&inline) > TMUX_ARGV_LIMIT, "{}", argv_bytes(&inline));

    let line = shell_quote(concat!("/state/tmux-launch/", crate::app_slug!(), "-x.sh"));
    let launched = local_tmux_args_for(concat!(crate::app_slug!(), "-x"), Some(&line), &env, true, true);
    assert!(argv_bytes(&launched) < TMUX_ARGV_BUDGET);
    let dash_s = launched.iter().position(|a| a == "-s").unwrap();
    assert_eq!(
        launched[dash_s + 2],
        format!("'/state/tmux-launch/{SLUG}-x.sh'")
    );
    // The env still rides `-e`; only the command moved.
    assert!(launched.iter().any(|a| a == concat!(crate::app_upper!(), "_TAB_UID=tab-uid-1")));
    // A shell tab has no command line to move, launcher or not.
    assert!(command_line("", &[], &env, true).is_none());
}

#[test]
fn no_argv_item_carries_a_secret_value() {
    // #864: `/proc/<pid>/cmdline` is world-readable and the tmux client stays
    // attached, so a token VALUE must be on no argv item — inline, launcher,
    // or either tmux generation's fallback that does not need the export.
    let env = env_of(&[
        (crate::app_env!("TAB_UID"), "tab-uid-1"),
        (crate::services::root_mcp::TOKEN_ENV, "root-s3cret"),
        (crate::services::root_mcp::SCHEDULE_TOKEN_ENV, "sched-s3cret"),
        (crate::services::root_mcp::HELP_TOKEN_ENV, "help-s3cret"),
        (crate::services::root_mcp::MARKUP_TOKEN_ENV, "markup-s3cret"),
        (crate::services::root_mcp::WEB_TOKEN_ENV, "web-s3cret"),
        (crate::services::copilot_auth::TOKEN_ENV, "gho_copilot-s3cret"),
        (crate::services::agent_api_keys::ANTHROPIC_CARRIER, "sk-test-anthropic-s3cret"),
        (crate::services::agent_api_keys::GEMINI_CARRIER, "gemini-token-s3cret"),
    ]);
    // Every carrier a proxy token is delivered under is a secret; the
    // CLI's own name never is (it would cost the user's own tmux sessions
    // theirs).
    for var in crate::services::agent_exec::targets() {
        let carrier = crate::services::agent_exec::carrier_name(var);
        assert!(SECRET_ENV.contains(&carrier.as_str()), "{carrier} must never ride an argv");
        assert!(!SECRET_ENV.contains(&var), "{var}");
    }
    let leaks = |args: &[String]| args.iter().any(|a| a.contains("s3cret"));
    // The API key's carrier is listed: it never rides `-e`, and the
    // script skips it.
    assert!(SECRET_ENV.contains(&crate::services::agent_api_keys::ANTHROPIC_CARRIER));
    for session_env in [true, false] {
        let script = launcher_script("bwrap", &["--x".into()], &env, session_env);
        assert!(!script.contains("s3cret"), "{script}");
    }
    for cmd in ["", "claude", "bwrap"] {
        let args = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), cmd, &["--x".into()], &env, true);
        assert!(!leaks(&args), "{args:?}");
        // The non-secret variable still rides `-e`.
        assert!(args.iter().any(|a| a == concat!(crate::app_upper!(), "_TAB_UID=tab-uid-1")), "{args:?}");
    }
    let line = launcher_line("/l.sh", &env, true);
    let launched = local_tmux_args_for(concat!(crate::app_slug!(), "-x"), Some(&line), &env, true, true);
    assert!(!leaks(&launched), "{launched:?}");
    // Instead every secret key is listed in `update-environment`, ahead of
    // `new-session`, so tmux copies it from the client's environment.
    let args = local_tmux_args_on(concat!(crate::app_slug!(), "-x"), Some("claude"), &env, true, false, vec!["-L".into(), "own".into()]);
    let new_session = args.iter().position(|a| a == "new-session").unwrap();
    for (i, key) in SECRET_ENV.iter().enumerate() {
        let slot = format!("update-environment[{}]", SECRET_UPDATE_ENV_SLOT + i);
        let at = args.iter().position(|a| *a == slot).unwrap();
        assert!(at < new_session);
        assert_eq!(args[at - 2..at + 3], ["set-option", "-g", &slot, key, ";"]);
    }
    // A tab without tokens clears them too (no inheriting the founding tab's).
    let plain = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "", &[], &env_of(&[]), true);
    assert!(plain.iter().any(|a| a == &format!("update-environment[{SECRET_UPDATE_ENV_SLOT}]")));
    // The < 3.2 fallback has no update-environment step (unchanged shape).
    let old = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "", &[], &env, false);
    assert!(!old.iter().any(|a| a.starts_with("update-environment")));
}


/// Live check against a real tmux on a private socket (skipped when tmux is
/// missing or older than 3.2): the pane gets the token from the client's
/// environment, and the token is on no argv of the client.
#[cfg(unix)]
#[test]
fn a_real_tmux_session_gets_the_secret_from_the_client_environment() {
    let Ok(v) = std::process::Command::new("tmux").arg("-V").output() else {
        crate::test_util::skip_or_fail("tmux", "tmux not installed");
        return;
    };
    if !v.status.success() || !version_supports_session_env(&String::from_utf8_lossy(&v.stdout)) {
        crate::test_util::skip_or_fail("tmux", "tmux older than 3.2");
        return;
    }
    let socket = format!(concat!(crate::app_slug!(), "-test-864-{}"), std::process::id());
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("env.txt");
    let token_env = crate::services::root_mcp::TOKEN_ENV;
    let tmux = |args: &[String], env: &[(&str, &str)]| {
        let mut cmd = std::process::Command::new("tmux");
        cmd.args(["-L", &socket, "-f", "/dev/null"]).args(args).env_remove(token_env);
        for (k, val) in env {
            cmd.env(k, val);
        }
        cmd.output().unwrap()
    };
    // A founding session whose client carries a DIFFERENT token: it becomes
    // the server's global environment, which the second tab must not see.
    let founder = vec!["new-session".to_string(), "-d".into(), "-s".into(), "founder".into(), "sleep 30".into()];
    assert!(tmux(&founder, &[(token_env, "founder-token")]).status.success());

    let env = env_of(&[(token_env, "tab-token-value"), (crate::app_env!("TAB_UID"), "u1")]);
    let script = format!("env > '{}'", out.display());
    let mut args = local_tmux_args_with(concat!(crate::app_slug!(), "-t"), "sh", &["-c".into(), script], &env, true);
    assert!(!args.iter().any(|a| a.contains("tab-token-value")), "{args:?}");
    // Detached: a test has no terminal to attach to.
    let at = args.iter().position(|a| a == "-A").unwrap();
    args.insert(at + 1, "-d".into());
    let created = tmux(&args, &[(token_env, "tab-token-value")]);
    assert!(created.status.success(), "{}", String::from_utf8_lossy(&created.stderr));
    let mut seen = String::new();
    for _ in 0..50 {
        seen = std::fs::read_to_string(&out).unwrap_or_default();
        if seen.contains(crate::app_env!("TAB_UID")) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = tmux(&["kill-server".to_string()], &[]);
    assert!(seen.contains(&format!("{token_env}=tab-token-value")), "{seen}");
    assert!(seen.contains(concat!(crate::app_upper!(), "_TAB_UID=u1")), "{seen}");
    assert!(!seen.contains("founder-token"), "{seen}");
}

#[test]
fn launcher_path_cannot_leave_the_launch_dir() {
    let path = launcher_path("../../etc/x y");
    assert_eq!(path.file_name().unwrap().to_str().unwrap(), "______etc_x_y.sh");
    assert!(path.parent().unwrap().ends_with("tmux-launch"));
}

#[test]
fn session_env_floor_is_tmux_3_2() {
    assert!(version_supports_session_env("tmux 3.2\n"));
    assert!(version_supports_session_env("tmux 3.2a\n"));
    assert!(version_supports_session_env("tmux 3.6\n"));
    assert!(version_supports_session_env("tmux 4.0\n"));
    assert!(version_supports_session_env("tmux next-3.4\n"));
    assert!(version_supports_session_env("tmux master\n"));
    assert!(!version_supports_session_env("tmux 3.1c\n"));
    assert!(!version_supports_session_env("tmux 2.7\n"));
    // Unparseable → no flag: an unknown `-e` would kill every persistent tab.
    assert!(!version_supports_session_env(""));
    assert!(!version_supports_session_env("something else"));
}

#[test]
fn kill_and_rename_argv() {
    // `=` makes the target exact: killing an exited `train` must never
    // prefix-match a live `train-2` (screen 2026-11-12 H9).
    assert_eq!(local_tmux_kill_args("train"), vec!["kill-session", "-t", "=train"]);
    assert_eq!(
        local_tmux_screen_args(concat!(crate::app_slug!(), "-s")),
        vec!["-u", "capture-pane", "-p", "-J", "-t", concat!("=", crate::app_slug!(), "-s:")]
    );
    assert_eq!(
        local_tmux_rename_args("old", "new"),
        vec!["rename-session", "-t", "=old", "new"]
    );
}

/// The launcher replaces whatever sits at its path — never writes through
/// a link there — and exists only as an owner-only executable.
#[test]
#[cfg(unix)]
fn launcher_replaces_a_link_and_is_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let victim = tmp.path().join("victim");
    std::fs::write(&victim, "keep").unwrap();
    let path = tmp.path().join("tmux-launch").join("s.sh");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&victim, &path).unwrap();

    write_launcher_at(path.clone(), "#!/bin/sh\n").unwrap();
    assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");
    let meta = std::fs::symlink_metadata(&path).unwrap();
    assert!(meta.is_file());
    assert_eq!(meta.permissions().mode() & 0o777, 0o700);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "#!/bin/sh\n");
}

#[test]
fn identifies_only_app_owned_sessions() {
    assert!(is_app_local_tmux_session(concat!(crate::app_slug!(), "-project--shell-123")));
    assert!(!is_app_local_tmux_session("train"));
    assert!(!is_app_local_tmux_session(concat!("my-", crate::app_slug!(), "-run")));
}

#[test]
fn quit_reaps_every_app_session_and_no_foreign_one() {
    // A user's own `train`/`work` sessions are never touched; every Tabtivity-
    // minted one goes.
    let listed = [
        "train",
        concat!(crate::app_slug!(), "-p1--shell-1"),
        concat!(crate::app_slug!(), "-p2--agent-abc"),
        "work",
        concat!("my-", crate::app_slug!(), "-run"),
    ];
    assert_eq!(
        sessions_to_reap(listed),
        vec![concat!(crate::app_slug!(), "-p1--shell-1").to_string(), concat!(crate::app_slug!(), "-p2--agent-abc").to_string()]
    );
    assert!(sessions_to_reap(["train"]).is_empty());
}

#[test]
fn already_gone_failures_are_not_errors() {
    assert!(kill_failure_is_already_gone(concat!("can't find session: ", crate::app_slug!(), "-x")));
    assert!(kill_failure_is_already_gone("no server running on /tmp/tmux-1000/default"));
    assert!(kill_failure_is_already_gone("error connecting to /tmp/tmux-1000/default (failed to connect to server)"));
    assert!(kill_failure_is_already_gone("server exited unexpectedly"));
    // A server left without a session answers this to a kill of any name.
    assert!(kill_failure_is_already_gone("no current target"));
    assert!(!kill_failure_is_already_gone("permission denied"));
    assert!(!kill_failure_is_already_gone(""));
}

/// The assistant's web-lane token is a bearer like the other lanes': on
/// no argv, never in a launcher script, listed in `update-environment`, and
/// dropped from the login shell a fenced command leaves behind.
#[test]
fn the_web_lane_token_is_a_secret_like_every_other_lane_token() {
    let web = crate::services::root_mcp::WEB_TOKEN_ENV;
    assert!(SECRET_ENV.contains(&web));
    assert!(!SECRET_ENV.contains(&crate::services::root_mcp::WEB_URL_ENV), "the lane URL is loopback, not a secret");
    let env = env_of(&[(crate::app_env!("TAB_UID"), "tab-uid-1"), (web, "web-s3cret"), (crate::services::root_mcp::WEB_URL_ENV, "http://127.0.0.1:1/mcp/web")]);
    for session_env in [true, false] {
        assert!(!launcher_script("claude", &["--x".into()], &env, session_env).contains("web-s3cret"));
    }
    for cmd in ["", "claude", "bwrap"] {
        let args = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), cmd, &[], &env, true);
        assert!(!args.iter().any(|a| a.contains("web-s3cret")), "{cmd}: {args:?}");
        assert!(args.iter().any(|a| a == web), "{cmd}: listed in update-environment");
    }
    // After a fenced command there is no login shell to inherit it at all.
    let fenced = local_tmux_args_with(concat!(crate::app_slug!(), "-x"), "bwrap", &[], &env, true);
    assert!(!fenced.iter().any(|a| a.contains("SHELL")), "{fenced:?}");
    // A chat's tmux client argv (the assistant path) carries no value either —
    // where this host's tmux has `-e` (below 3.2, and on Windows, the inline
    // `export`s are `launcher_line`'s documented limit).
    if tmux_supports_session_env() {
        let mut opts = assistant_fixture(env.clone());
        opts.cmd = "bwrap".into();
        let argv = local_tmux_argv(opts.tmux_session.as_deref().unwrap(), &opts, false);
        assert!(!argv.iter().any(|a| a.contains("web-s3cret")), "{argv:?}");
    }
}

fn assistant_fixture(env: HashMap<String, String>) -> PtyOptions {
    PtyOptions {
        login: None,
        assistant: Some(crate::services::assistant::AssistantLaunch { cli: crate::services::assistant::AssistantCli::Claude, model: None }),
        id: "assistant:t1".into(),
        cmd: "claude".into(),
        args: vec!["--x".into()],
        env,
        cwd: "/state/assistant/work/u".into(),
        cols: 80,
        rows: 24,
        local_only: true,
        sandbox: false,
        agent: true,
        project_id: Some("assistant".into()),
        remote_host_id: None,
        tmux_session: Some(crate::services::assistant::tmux_session_for("0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10")),
        tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        schedule_target_id: None,
        host_session: false,
        api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    }
}

/// An assistant chat's fence is the whole guarantee: when its CLI exits the
/// pane ends. No login shell, fenced or not, is left behind for the chat's
/// composer (or a phone) to type host commands into.
#[test]
fn an_assistant_chats_pane_ends_with_its_cli_and_leaves_no_login_shell() {
    let env = env_of(&[(crate::app_env!("TAB_UID"), "tab-uid-1"), (crate::services::root_mcp::WEB_TOKEN_ENV, "web-s3cret")]);
    for cmd in ["claude", "bwrap", "/usr/bin/sandbox-exec"] {
        let mut opts = assistant_fixture(env.clone());
        opts.cmd = cmd.into();
        for session_env in [true, false] {
            let line = command_line(&opts.cmd, &opts.args, &opts.env, session_env);
            let ends = local_tmux_args_on_end("s", line.as_deref(), &opts.env, session_env, is_fence(&opts.cmd, &opts.env), true, vec![]);
            let at = ends.iter().position(|a| a == "-s").unwrap() + 2;
            // The command is the last positional: no `; exec … -l`.
            assert_eq!(&ends[at], line.as_ref().unwrap(), "{cmd}");
            assert!(!ends.iter().any(|a| a.contains("SHELL") || a.contains(" -l") || a.contains("exec env")), "{cmd}: {ends:?}");
        }
        // Through the real entry point, from the options.
        let argv = local_tmux_argv("s", &opts, false);
        assert!(!argv.iter().any(|a| a.contains("SHELL")), "{cmd}: {argv:?}");
        // The same command in a project tab keeps its shell when unfenced,
        // and stays as a dead pane when fenced.
        let mut project = opts.clone();
        project.assistant = None;
        let argv = local_tmux_argv("s", &project, false);
        let shell = argv.iter().any(|a| a.contains("\"${SHELL:-/bin/bash}\" -l"));
        assert_eq!(shell, !is_fence(cmd, &opts.env), "{cmd}: {argv:?}");
        assert_eq!(argv.iter().any(|a| a == "remain-on-exit"), is_fence(cmd, &opts.env), "{cmd}: {argv:?}");
    }
    // The launcher form of the same chat (a command too long for the argv)
    // ends too: it is the same builder with the command moved out.
    let launched = local_tmux_args_on_end("s", Some("'/l.sh'"), &env, true, true, true, vec![]);
    let at = launched.iter().position(|a| a == "-s").unwrap() + 2;
    assert_eq!(launched[at], "'/l.sh'");
}

/// A helper's pane goes with its CLI as well, which is how the daemon hears
/// that it quit; a tab's own keeps its login shell.
#[test]
fn a_helpers_pane_ends_with_its_cli() {
    let mut opts = PtyOptions { assistant: None, id: "p:h_0123456789abcdef".into(), ..assistant_fixture(env_of(&[])) };
    let shell = |opts: &PtyOptions| local_tmux_argv("s", opts, false).iter().any(|arg| arg.contains("${SHELL:-/bin/bash}"));
    assert!(!shell(&opts));
    opts.id = "p:claude-1".into();
    assert!(shell(&opts));
}

#[test]
fn wrap_no_session_is_noop() {
    let mut opts = PtyOptions {
        login: None,
        assistant: None,
        id: "t".into(),
        cmd: "bash".into(),
        args: vec![],
        env: Default::default(),
        cwd: "/p".into(),
        cols: 80,
        rows: 24,
        local_only: false,
        sandbox: false,
        agent: false,
        project_id: Some("p".into()),
        remote_host_id: None,
        tmux_session: None,
        tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        schedule_target_id: None,
        host_session: false,
        api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    };
    wrap_pty_options_local(&mut opts);
    assert_eq!(opts.cmd, "bash");
}

fn detached_fixture(session: &str, cwd: &str) -> PtyOptions {
    PtyOptions {
        login: None,
        assistant: None,
        id: format!("headless:{session}"),
        cmd: "sleep".into(),
        args: vec!["30".into()],
        env: env_of(&[(crate::app_env!("TAB_UID"), "u-detached")]),
        cwd: cwd.into(),
        cols: 80,
        rows: 24,
        local_only: false,
        sandbox: false,
        agent: false,
        project_id: Some("p".into()),
        remote_host_id: None,
        tmux_session: Some(session.into()),
        tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        schedule_target_id: None,
        host_session: false,
        api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    }
}

#[test]
fn the_detached_argv_is_the_attached_one_plus_d() {
    let opts = detached_fixture(concat!(crate::app_slug!(), "-p--shell-x"), "/p");
    let attached = local_tmux_argv(concat!(crate::app_slug!(), "-p--shell-x"), &opts, false);
    let detached = local_tmux_argv(concat!(crate::app_slug!(), "-p--shell-x"), &opts, true);
    let at = attached.iter().position(|a| a == "-A").unwrap();
    let mut expected = attached.clone();
    expected.insert(at + 1, "-d".into());
    expected.splice(at + 2..at + 2, ["-x", "80", "-y", "24"].map(String::from));
    assert_eq!(detached, expected);
    assert!(!attached.contains(&"-d".to_string()));
}

/// The headless spawn runs what `launch_prep::prepare` hands it, and
/// `prepare` has already tmux-wrapped the fenced agent. The detached argv
/// must be that one wrapping plus `-d`: one `new-session`, the agent as
/// the session's command, no `tmux` inside the session — a second wrap
/// nested a tmux client that refused ("unset $TMUX to force") and left
/// the pane on the trailing login shell.
#[test]
fn a_prepared_launch_is_detached_without_a_nested_tmux() {
    let session = concat!(crate::app_slug!(), "-p--agent-x");
    let mut opts = detached_fixture(session, "/p");
    opts.cmd = "claude".into();
    opts.args = vec!["--session-id".into(), "u1".into()];
    opts.env.insert(crate::app_env!("AGENT_FENCE").into(), "1".into());
    // What `wrap_pty_options_local` leaves behind (`prepare`'s last step).
    let wrapped = local_tmux_args_with(session, &opts.cmd, &opts.args, &opts.env, true);
    opts.args = wrapped.clone();
    opts.cmd = "tmux".into();
    opts.mux_wrapped = true;

    let args = detached_argv(session, &opts);
    let mut expected = wrapped;
    detach(&mut expected, opts.cols, opts.rows);
    assert_eq!(args, expected);
    assert_eq!(args.iter().filter(|a| *a == "new-session").count(), 1, "{args:?}");
    let at = args.iter().position(|a| a == "-A").unwrap();
    assert_eq!(args[at + 1], "-d");
    // Sized by the launch, not tmux's 80×24 default the phone would adopt.
    assert_eq!(args[at + 2..at + 6], ["-x", "80", "-y", "24"]);
    let name = args.iter().position(|a| a == "-s").unwrap();
    assert_eq!(args[name + 1], session);
    let line = &args[name + 2];
    assert_eq!(line, "'claude' '--session-id' 'u1'");
    assert!(!args.iter().any(|a| a.contains("tmux")), "nested tmux: {args:?}");
    // Wrapping the prepared launch again is the bug this guards against.
    let twice = local_tmux_argv(session, &opts, true);
    assert!(twice.iter().any(|a| a.contains("'tmux'")), "{twice:?}");
}

#[cfg(unix)]
#[test]
fn a_spawn_without_a_session_name_is_refused() {
    let mut opts = detached_fixture(concat!(crate::app_slug!(), "-p--shell-x"), "/p");
    opts.tmux_session = None;
    assert!(spawn_detached_with(&opts, Some(concat!(crate::app_slug!(), "-test-unused"))).is_err());
}

/// Live check on a private socket (skipped without tmux): a fenced agent
/// that exits leaves its session and a dead pane, and keys sent to it run
/// nothing — a phone on the exited tab has no shell to type into.
#[cfg(unix)]
#[test]
fn a_fenced_agent_that_exits_leaves_a_dead_pane_that_takes_no_input() {
    if !tmux_available() {
        crate::test_util::skip_or_fail("tmux", "tmux not installed");
        return;
    }
    let socket = format!(concat!(crate::app_slug!(), "-test-dead-{}"), std::process::id());
    let session = concat!(crate::app_slug!(), "-p--agent-dead");
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("typed");
    let mut opts = detached_fixture(session, &dir.path().to_string_lossy());
    opts.cmd = "sh".into();
    opts.args = vec!["-c".into(), "exit 3".into()];
    opts.env.insert(crate::app_env!("AGENT_FENCE").into(), "1".into());
    let tmux = |args: &[&str]| {
        std::process::Command::new("tmux")
            .args(["-L", &socket, "-f", "/dev/null"])
            .args(args)
            .output()
            .unwrap()
    };
    let spawned = spawn_detached_with(&opts, Some(&socket));
    let target = format!("={session}:");
    let mut dead = false;
    for _ in 0..50 {
        let answer = tmux(&["display-message", "-p", "-t", &target, "#{pane_dead}"]);
        dead = pane_dead_answer(&String::from_utf8_lossy(&answer.stdout));
        if dead {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    tmux(&["send-keys", "-t", &target, &format!("touch '{}'", marker.display()), "Enter"]);
    std::thread::sleep(std::time::Duration::from_millis(500));
    let still_there = tmux(&["has-session", "-t", &format!("={session}")]).status.success();
    let _ = tmux(&["kill-server"]);
    spawned.unwrap();
    assert!(dead, "the pane never showed as dead");
    assert!(still_there, "the session ended with its agent");
    assert!(!marker.exists(), "a key typed into the dead pane ran");
}

/// Live check on a private socket (skipped without tmux): the headless
/// spawn creates a session the server finds, with the tab's environment
/// inside it, and nothing attached.
#[cfg(unix)]
#[test]
fn a_detached_spawn_creates_a_session_the_server_finds() {
    if !tmux_available() {
        crate::test_util::skip_or_fail("tmux", "tmux not installed");
        return;
    }
    let socket = format!(concat!(crate::app_slug!(), "-test-h1b-{}"), std::process::id());
    let session = concat!(crate::app_slug!(), "-p--shell-detached");
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("env.txt");
    let mut opts = detached_fixture(session, &dir.path().to_string_lossy());
    opts.cmd = "sh".into();
    opts.args = vec!["-c".into(), format!("env > '{}'; sleep 30", out.display())];
    let tmux = |args: &[&str]| {
        std::process::Command::new("tmux")
            .args(["-L", &socket, "-f", "/dev/null"])
            .args(args)
            .output()
            .unwrap()
    };
    let spawned = spawn_detached_with(&opts, Some(&socket));
    let has = tmux(&["has-session", "-t", &format!("={session}")]);
    let listed = tmux(&["ls", "-F", "#{session_name}\t#{session_attached}"]);
    let mut seen = String::new();
    for _ in 0..50 {
        seen = std::fs::read_to_string(&out).unwrap_or_default();
        if seen.contains(crate::app_env!("TAB_UID")) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = tmux(&["kill-server"]);
    spawned.unwrap();
    assert!(has.status.success(), "{}", String::from_utf8_lossy(&has.stderr));
    let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
    assert!(listed.lines().any(|l| l == format!("{session}\t0")), "{listed}");
    assert!(seen.contains(concat!(crate::app_env!("TAB_UID"), "=u-detached")), "{seen}");
}

// ── the MCP stamp (docs/done/mcp_reattach_plan.md) ───────────────────────────

const STAMP: &str = "0123456789abcdef0123456789abcdef:-:4242";

#[test]
fn the_stamp_listing_argv_and_parser() {
    let args = mcp_marks_ls_args();
    assert_eq!(args[..2], ["ls", "-F"]);
    assert_eq!(args[2], format!("#{{session_name}}\t#{{{}}}", crate::services::root_mcp::root_mcp_mark::OPTION));
    assert!(args[2].contains(concat!("@", crate::app_slug!(), "_mcp")));
    let out = format!("alpha\t{STAMP}\nbeta\t\ngamma\t  \nno-tab-line\n\t{STAMP}\n");
    assert_eq!(
        parse_mcp_marks(&out),
        vec![
            ("alpha".to_string(), Some(STAMP.to_string())),
            ("beta".to_string(), None),
            ("gamma".to_string(), None),
        ],
        "a stamped session, two unstamped, and no row without a name or a tab"
    );
}

/// The stamp rides a launch that creates the session, as the last command
/// of the same tmux invocation, and an unmarked launch (an attach) has none.
#[test]
fn only_a_launch_with_a_mark_stamps_its_session() {
    let session = concat!(crate::app_slug!(), "-p--agent-mark");
    let mut opts = detached_fixture(session, "/tmp");
    assert!(!local_tmux_argv(session, &opts, false).iter().any(|a| a == crate::services::root_mcp::root_mcp_mark::OPTION));
    opts.mcp_mark = Some(STAMP.to_string());
    let args = local_tmux_argv(session, &opts, false);
    let tail = &args[args.len() - 8..];
    assert_eq!(tail, [";", "set-option", "-q", "-o", "-t", session, crate::services::root_mcp::root_mcp_mark::OPTION, STAMP]);
    assert!(!STAMP.contains(['\'', ' ']), "one argv item, never quoted");
    let detached = local_tmux_argv(session, &opts, true);
    assert_eq!(&detached[detached.len() - 8..], tail, "detached starts the same way");
    // The mark is the backend's alone: a payload cannot carry one.
    let json = serde_json::to_value(&opts).unwrap();
    assert!(json.get("mcp_mark").is_none(), "never written out");
    let mut payload = serde_json::to_value(detached_fixture(session, "/tmp")).unwrap();
    payload["mcp_mark"] = serde_json::json!("planted");
    assert!(serde_json::from_value::<PtyOptions>(payload).unwrap().mcp_mark.is_none(), "never read in");
}

/// A real tmux on a private socket: a session created with a mark lists
/// with it, an unstamped session lists with none, and an absent one is not
/// listed. (An attach needs a terminal, so it is covered by the argv test:
/// a launch without a mark carries no `set-option` for the stamp.)
#[cfg(unix)]
#[test]
fn a_real_tmux_session_keeps_the_stamp_it_was_created_with() {
    if !tmux_available() {
        crate::test_util::skip_or_fail("tmux", "tmux not installed");
        return;
    }
    use crate::services::session_mux::{tmux::TmuxMux, SessionMux};
    let socket = format!(concat!(crate::app_slug!(), "-test-mcpmark-{}"), std::process::id());
    let (stamped, bare) = (concat!(crate::app_slug!(), "-p--agent-stamped"), concat!(crate::app_slug!(), "-p--agent-bare"));
    let dir = tempfile::tempdir().unwrap();
    let mux = TmuxMux::isolated(socket.clone());
    let start = |session: &str, mark: Option<&str>| {
        let mut opts = detached_fixture(session, &dir.path().to_string_lossy());
        opts.cmd = "sleep".into();
        opts.args = vec!["30".into()];
        opts.mcp_mark = mark.map(str::to_string);
        spawn_detached_with(&opts, Some(&socket))
    };
    let created = start(stamped, Some(STAMP)).and_then(|()| start(bare, None));
    let listed = mux.mcp_marks();
    let _ = std::process::Command::new("tmux").args(["-L", &socket, "-f", "/dev/null", "kill-server"]).output();
    created.unwrap();
    let marks = listed.unwrap();
    assert_eq!(marks.entry(stamped), Some(&Some(STAMP.to_string())));
    assert_eq!(marks.entry(bare), Some(&None));
    assert_eq!(marks.entry("nothing-here"), None);
    assert!(marks.contains(stamped) && marks.contains(bare) && !marks.contains("nothing-here"));
    // With the server gone the listing is empty, not an error. A listing
    // that reaches it while it is still exiting reads "server exited
    // unexpectedly" (CI, 2026-11-18), which stays an error by design:
    // wait for the exit to finish.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let gone = loop {
        match mux.mcp_marks() {
            Err(e) if std::time::Instant::now() < deadline && format!("{e:?}").contains("server exited") => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            other => break other,
        }
    };
    assert_eq!(gone.unwrap(), crate::services::session_mux::SessionMarks::default());
}

/// R1's race: the listing judged the session absent, but by the spawn it
/// exists (the Mobile host created it inside the 3 s cache, or two spawns
/// of one id raced), so `new-session -A` attaches and the stamp tail runs
/// against a live, stamped session. It must keep the stamp of the grant
/// its agent holds, succeed quietly, and leave the rest of the chain to
/// run. (An attach needs a terminal, so the tail runs on its own here.)
/// A revival's re-stamp, by contrast, overwrites.
#[cfg(unix)]
#[test]
fn a_stamp_rides_a_create_only_and_never_overwrites_on_an_attach() {
    if !tmux_available() {
        crate::test_util::skip_or_fail("tmux", "tmux not installed");
        return;
    }
    use crate::services::session_mux::{tmux::TmuxMux, SessionMux};
    const OTHER: &str = "fedcba9876543210fedcba9876543210:-:4343";
    let socket = format!(concat!(crate::app_slug!(), "-test-mcprace-{}"), std::process::id());
    let session = concat!(crate::app_slug!(), "-p--agent-race");
    let dir = tempfile::tempdir().unwrap();
    let mut opts = detached_fixture(session, &dir.path().to_string_lossy());
    opts.cmd = "sleep".into();
    opts.args = vec!["30".into()];
    opts.mcp_mark = Some(STAMP.to_string());
    let tmux = |args: &[String]| {
        std::process::Command::new("tmux").args(["-L", &socket, "-f", "/dev/null"]).args(args).output()
    };
    let created = spawn_detached_with(&opts, Some(&socket));
    // The second launch's stamp tail, then one more command of the chain.
    let mut tail: Vec<String> = mcp_mark_args(session, OTHER).into_iter().skip(1).collect();
    tail.extend([";", "set-option", "-t", session, "@race_probe", "ran"].map(str::to_string));
    let attached = tmux(&tail);
    let probe = tmux(&["show-option".into(), "-t".into(), session.into(), "-v".into(), "@race_probe".into()]);
    let mux = TmuxMux::isolated(socket.clone());
    let kept = mux.mcp_marks();
    let restamped = mux.restamp_mcp(session, OTHER).and_then(|()| mux.mcp_marks());
    let _ = tmux(&["kill-server".into()]);
    created.unwrap();
    let attached = attached.unwrap();
    assert!(attached.status.success(), "quiet: {}", String::from_utf8_lossy(&attached.stderr));
    assert_eq!(String::from_utf8_lossy(&probe.unwrap().stdout).trim(), "ran", "the chain went on");
    assert_eq!(kept.unwrap().entry(session), Some(&Some(STAMP.to_string())), "the creating stamp is kept");
    assert_eq!(restamped.unwrap().entry(session), Some(&Some(OTHER.to_string())), "a re-stamp overwrites");
}

#[test]
fn a_restamp_names_the_exact_session() {
    assert_eq!(
        mcp_restamp_args("s-1", STAMP),
        ["set-option", "-t", "=s-1:", crate::services::root_mcp::root_mcp_mark::OPTION, STAMP]
    );
}

/// A fenced tab that starts the server leaves nothing of its own in the global
/// environment, and what an earlier build's client left there is dropped: a
/// later shell tab saw `AGENT_FENCE` and ran a typed CLI unfenced.
#[cfg(unix)]
#[test]
fn a_later_shell_tab_inherits_nothing_of_the_fenced_tab_that_started_the_server() {
    if !tmux_available() || !tmux_supports_session_env() {
        crate::test_util::skip_or_fail("tmux", "tmux 3.2 or newer not installed");
        return;
    }
    let socket = format!(concat!(crate::app_slug!(), "-test-global-{}"), std::process::id());
    let dir = tempfile::tempdir().unwrap();
    let tmux = |args: &[&str]| {
        std::process::Command::new("tmux").args(["-L", &socket, "-f", "/dev/null"]).args(args).output().unwrap()
    };
    let fence = crate::app_env!("AGENT_FENCE");
    let slice = crate::services::hook_shell::LIVE_SLICE_ENV;
    let mut fenced = detached_fixture(concat!(crate::app_slug!(), "-p--agent-g"), &dir.path().to_string_lossy());
    fenced.cmd = "sh".into();
    fenced.args = vec!["-c".into(), "sleep 30".into()];
    fenced.env.insert(fence.into(), "1".into());
    fenced.env.insert(slice.into(), "p".into());
    fenced.env.insert("HOME".into(), dir.path().to_string_lossy().into_owned());
    let first = spawn_detached_with(&fenced, Some(&socket));
    let global = |tmux: &dyn Fn(&[&str]) -> std::process::Output| {
        String::from_utf8_lossy(&tmux(&["show-environment", "-g"]).stdout).into_owned()
    };
    let after_first = global(&tmux);
    let own = tmux(&["show-environment", "-t", fenced.tmux_session.as_deref().unwrap(), fence]);
    // The leftovers of an older build, then a shell tab.
    tmux(&["set-environment", "-g", fence, "1"]);
    tmux(&["set-environment", "-g", slice, "p"]);
    let shell = detached_fixture(concat!(crate::app_slug!(), "-p--shell-g"), &dir.path().to_string_lossy());
    let second = spawn_detached_with(&shell, Some(&socket));
    let after_second = global(&tmux);
    tmux(&["kill-server"]);
    first.unwrap();
    second.unwrap();
    assert_eq!(String::from_utf8_lossy(&own.stdout).trim(), format!("{fence}=1"), "the session has its own");
    let home = format!("HOME={}", dir.path().display());
    for env in [after_first, after_second] {
        assert!(!env.contains(fence) && !env.contains(slice) && !env.lines().any(|l| l == home), "{env}");
    }
}
