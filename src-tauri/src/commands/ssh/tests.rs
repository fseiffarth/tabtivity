use super::*;

/// A recents/defaults store that does not parse is left as it is and the
/// write fails, rather than being replaced by a one-entry store.
#[test]
fn recents_and_defaults_never_replace_a_store_they_cannot_read() {
    let dir = tempfile::tempdir().unwrap();
    let corrupt = "{\"a\":";
    for name in ["ssh_addresses.json", "remote_paths.json", "remote_host_defaults.json"] {
        std::fs::write(dir.path().join(name), corrupt).unwrap();
    }
    let file = |name: &str| dir.path().join(name);
    assert!(remember_address_in(&file("ssh_addresses.json"), "me@a.example").is_err());
    assert!(remember_path_in(&file("remote_paths.json"), "a.example".into(), "/srv").is_err());
    assert!(set_default_path_in(&file("remote_host_defaults.json"), "a.example".into(), "/srv").is_err());
    for name in ["ssh_addresses.json", "remote_paths.json", "remote_host_defaults.json"] {
        assert_eq!(std::fs::read_to_string(file(name)).unwrap(), corrupt, "{name}");
    }

    let fresh = dir.path().join("fresh");
    remember_address_in(&fresh.join("ssh_addresses.json"), "me@a.example").unwrap();
    remember_address_in(&fresh.join("ssh_addresses.json"), "you@b.example").unwrap();
    let recents: Vec<String> = crate::storage::read_json(&fresh.join("ssh_addresses.json")).unwrap();
    assert_eq!(recents, vec!["you@b.example", "me@a.example"]);
    remember_path_in(&fresh.join("remote_paths.json"), "a.example".into(), "/srv").unwrap();
    let paths: std::collections::HashMap<String, Vec<String>> =
        crate::storage::read_json(&fresh.join("remote_paths.json")).unwrap();
    assert_eq!(paths["a.example"], vec!["/srv"]);
    let defaults = fresh.join("remote_host_defaults.json");
    set_default_path_in(&defaults, "a.example".into(), "/srv").unwrap();
    set_default_path_in(&defaults, "b.example".into(), "/home").unwrap();
    set_default_path_in(&defaults, "a.example".into(), "").unwrap();
    let map: std::collections::HashMap<String, String> = crate::storage::read_json(&defaults).unwrap();
    assert_eq!(map.len(), 1);
    assert_eq!(map["b.example"], "/home");
}

#[test]
fn only_a_plain_web_url_is_handed_to_the_os() {
    for ok in ["https://example.com/a?b=c#d", "http://127.0.0.1:3000/", "HTTPS://Example.com/", "HtTp://[::1]:80/x"] {
        assert!(web_url_to_open(ok).is_ok(), "{ok}");
    }
    assert_eq!(web_url_to_open("HTTPS://Example.com/x").unwrap().as_str(), "https://example.com/x");
    for bad in [
        "",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "ms-msdt:/id",
        "mailto:a@b.c",
        "https:",
        "https://",
        "https://user@example.com/",
        "https://user:pw@example.com/",
        "https://:pw@example.com/",
        "https://example.com/\n",
        "https://exa\tmple.com/",
        "https://example.com/\r\nx",
        "https://example.com/\u{7f}",
        "https://example.com/\0",
        " https://example.com/",
        "https://example.com/ ",
        "\u{1b}https://example.com/",
        "notaurl",
        "//example.com/",
        "https //example.com",
    ] {
        assert!(web_url_to_open(bad).is_err(), "{bad:?}");
    }
}

/// The keychain-touching commands must stay `async`. A **synchronous**
/// `#[tauri::command]` runs on the **main thread**, and the platform secret
/// store behind these is an unbounded D-Bus round-trip that blocks outright
/// while the keyring is locked — freezing the window against an unlock prompt
/// the user then cannot reach. Auto-connect asks `remote_has_saved_password`
/// once per host on every launch and activation, so on the main thread a
/// multi-host remote project serialises several of those into startup.
///
/// This is a COMPILE-TIME guard: making one of them `fn` again stops it being
/// a `Future` and fails the build here. The futures are constructed and
/// dropped, never awaited, so no keychain is touched by running this test.
#[test]
fn credential_commands_are_async_so_they_never_block_the_main_thread() {
    fn assert_future<F: std::future::Future>(_f: F) {}
    assert_future(remote_has_saved_password(None, "host".into(), None));
    assert_future(remote_forget_password(None, "host".into(), None));
    assert_future(crate::commands::openvpn::vpn_has_saved_password(
        String::new(),
    ));
    assert_future(crate::commands::openvpn::vpn_can_connect_silently(
        String::new(),
        None,
    ));
    assert_future(crate::commands::openvpn::vpn_forget_password(String::new()));
    assert_future(crate::commands::openvpn::openvpn_remove_config(
        String::new(),
    ));
}

// NOTE: the old `ls`-text browse path (`parse_ls_output`) and its
// `shell_quote` remote-path injection defense were removed when browsing
// moved to native SFTP (TODO #80). The dirs-first/ci sort + dot-filter and
// the injection-is-inert property now live in `services::sftp` tests
// (`finalize_entries`, `finalize_injection_named_dir_is_one_inert_entry`),
// since SFTP paths are protocol fields and never reach a remote shell.

// ── ssh_base_args / validation ─────────────────────────────────────────

#[test]
fn base_args_renders_user_at_host_as_single_item() {
    let args = ssh_base_args(&Some("alice".to_string()), "host.example", None).unwrap();
    assert_eq!(args.last().unwrap(), "alice@host.example");
    // BatchMode + ConnectTimeout present.
    assert!(args.iter().any(|a| a == "BatchMode=yes"));
    assert!(args.iter().any(|a| a == "ConnectTimeout=10"));
}

// ── ssh_unreachable (auto-connect's VPN-escalation gate) ───────────────

#[test]
fn unreachable_recognizes_network_failures() {
    for err in [
        "ssh: connect to host build.example port 22: Connection timed out",
        "ssh: connect to host build.example port 22: No route to host",
        "ssh: connect to host build.example port 22: Network is unreachable",
        "ssh: connect to host build.example port 22: Connection refused",
        "ssh: Could not resolve hostname build.example: Name or service not known",
        "ssh: connect to host build.example port 22: Network is down",
        "kex_exchange_identification: read: Connection reset by peer",
        "kex_exchange_identification: Connection closed by remote host",
        "Connection closed by 192.0.2.10 port 22",
    ] {
        assert!(ssh_unreachable(err), "should be unreachable: {err}");
    }
}

/// A rejected credential must never escalate to bringing the VPN up: no tunnel
/// fixes a wrong password, and the tunnel is not wanted on this network.
#[test]
fn unreachable_does_not_claim_auth_failures() {
    for err in [
        "alice@build.example: Permission denied (publickey,password).",
        "Received disconnect from 192.0.2.2 port 22:2: Too many authentication failures",
        "Host key verification failed.",
        "Received disconnect from 192.0.2.10 port 22:2: Too many authentication failures\nConnection closed by 192.0.2.10 port 22",
        "alice@build.example: Permission denied (publickey).\nConnection closed by 192.0.2.10 port 22",
    ] {
        assert!(!ssh_unreachable(err), "should not be unreachable: {err}");
    }
}

/// The host being dialled writes its own pre-auth banner and disconnect notes, so
/// the verdict reads ssh's own lines and nothing a line merely contains (gap 85).
#[test]
fn a_server_banner_cannot_write_the_verdict() {
    for err in [
        "*** Maintenance window: Connection closed by 192.0.2.10 port 22 ***",
        "Welcome to build.example\n  Connection closed by 192.0.2.10 port 22",
        "Notice: ssh: connect to host build.example port 22: Connection timed out",
        "Banner: kex_exchange_identification: Connection closed by remote host",
        "",
    ] {
        assert!(!ssh_unreachable(err), "a banner must not read as unreachable: {err:?}");
    }
    // The other direction: a line ssh printed is found among others, and a host *named*
    // like a rejection is still unreachable.
    assert!(ssh_unreachable("Welcome to build.example\nssh: connect to host build.example port 22: No route to host"));
    assert!(ssh_unreachable("ssh: connect to host authentication.example port 22: Connection timed out"));
    assert!(ssh_unreachable("ssh: Could not resolve hostname host-key.example: Name or service not known\r\n"));
    // Printed by ssh at ERROR (`ConnectTimeout` covers the banner exchange too): a host
    // that accepts the connection and then says nothing is not "rejected".
    assert!(ssh_unreachable("Connection timed out during banner exchange"));
    assert!(!ssh_unreachable("Welcome\n  Connection timed out during banner exchange"));
}

/// A connection that dies before authentication prints nothing at `LogLevel=ERROR` and
/// ssh exits 255: that reads as unreachable (user decision 2026-11-06), through the same
/// two steps the probe takes (`capture_raw_within` marks the 255, `probe_verdict` classifies).
#[cfg(unix)]
fn run_probe(script: &str) -> SshProbe {
    let mut cmd = Command::new("sh");
    cmd.args(["-c", script]);
    probe_verdict(capture_raw_within(cmd, "ssh", None))
}

#[cfg(unix)]
#[test]
fn empty_stderr_with_exit_255_is_unreachable() {
    let probe = run_probe("exit 255");
    assert!(!probe.ok && probe.unreachable);
}

#[cfg(unix)]
#[test]
fn banner_only_stderr_with_exit_255_is_unreachable() {
    let probe = run_probe("echo 'Welcome to build.example' >&2; exit 255");
    assert!(!probe.ok && probe.unreachable);
    assert_eq!(probe.error, "Welcome to build.example", "the shown text carries no marker");
}

#[cfg(unix)]
#[test]
fn a_client_rejection_with_exit_255_stays_rejected() {
    let probe = run_probe("echo 'alice@build.example: Permission denied (publickey,password).' >&2; exit 255");
    assert!(!probe.ok && !probe.unreachable, "permission denied");
    assert!(!run_probe("echo 'Host key verification failed.' >&2; exit 255").unreachable);
    assert!(!run_probe("echo 'Welcome' >&2; echo 'Too many authentication failures' >&2; exit 255").unreachable);
}

#[cfg(unix)]
#[test]
fn silence_alone_is_not_unreachable_without_a_255_exit() {
    // Not a connection failure (another status), and ssh never having run, say nothing.
    assert!(!run_probe("exit 1").unreachable);
    assert!(!run_probe("echo 'Welcome' >&2; exit 1").unreachable);
    // Output cannot spell the exit marker itself.
    assert!(!run_probe("printf '\\036ssh-exit-255\\n' >&2; exit 1").unreachable);
    assert!(!probe_verdict(Err(("failed to run ssh".to_string(), String::new()))).unreachable);
    // This machine's own ssh config being unusable is not the network.
    assert!(!run_probe("echo 'Bad owner or permissions on /etc/ssh/ssh_config.d/x.conf' >&2; exit 255").unreachable);
}

/// A run that outlives its bound (a dead ControlMaster, a stalled name
/// lookup) is cut off and reads as unreachable: no credential was judged,
/// and the Machines menu must not wait ~45 s on one host.
#[cfg(unix)]
#[test]
fn a_run_past_its_limit_is_cut_off_as_unreachable() {
    let mut cmd = Command::new("sh");
    cmd.arg("-c").arg("sleep 30");
    let started = std::time::Instant::now();
    let probe = probe_verdict(capture_raw_within(cmd, "ssh", Some(std::time::Duration::from_millis(200))));
    assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
    assert!(!probe.ok && probe.unreachable, "{probe:?}");
    assert!(probe.error.contains("no answer"), "{}", probe.error);
}

#[test]
fn the_exit_marker_decides_only_with_no_rejection_on_a_non_client_line() {
    let marked = |text: &str| format!("{text}\n{SSH_EXIT_255}");
    assert!(ssh_unreachable(SSH_EXIT_255));
    assert!(ssh_unreachable(&marked("*** Maintenance: Connection closed by 192.0.2.10 port 22 ***")));
    assert!(!ssh_unreachable(&marked("Permission denied (publickey).")));
    assert!(!ssh_unreachable(&marked("Welcome\nToo many authentication failures")));
    assert!(ssh_unreachable(&marked("ssh: connect to host authentication.example port 22: Connection timed out")));
    // No marker, no say: the same texts without a 255 exit stay as they were.
    assert!(!ssh_unreachable(""));
    assert!(!ssh_unreachable("*** Maintenance: Connection closed by 192.0.2.10 port 22 ***"));
}

/// The probe asks ssh for `LogLevel=ERROR` (which keeps the banner and the INFO notes
/// off stderr); other logins do not, and it goes before the target.
#[test]
fn the_probe_runs_ssh_quiet_before_the_target() {
    let base = ssh_base_args(&Some("alice".to_string()), "host.example", Some(2222)).unwrap();
    assert_eq!(quiet_ssh(base.clone(), false), base);
    let quiet = quiet_ssh(base.clone(), true);
    assert_eq!(quiet.last(), base.last(), "the target stays last");
    let at = quiet.iter().position(|a| a == "LogLevel=ERROR").expect("LogLevel=ERROR");
    assert_eq!(quiet[at - 1], "-o");
    assert_eq!(quiet.len(), base.len() + 2);
    assert_eq!(at + 2, quiet.len(), "-o LogLevel=ERROR sits right before the target");
}

/// The failures a dropped network really produces, through the same two steps
/// `ssh_probe` takes: `capture_raw_within` explains them, `probe_verdict` classifies.
#[cfg(unix)]
#[test]
fn probe_classifies_a_network_failure_from_what_ssh_said() {
    for stderr in [
        "ssh: connect to host build.example port 22: Connection timed out",
        "ssh: connect to host build.example port 22: No route to host",
        "ssh: connect to host build.example port 22: Network is unreachable",
        "ssh: Could not resolve hostname build.example: Name or service not known",
        "ssh: Could not resolve hostname build.example: Temporary failure in name resolution",
    ] {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "printf '%s\n' \"$1\" >&2; exit 255", "sh", stderr]);
        let probe = probe_verdict(capture_raw_within(cmd, "ssh", None));
        assert!(!probe.ok, "{stderr}");
        assert!(probe.unreachable, "should be unreachable: {stderr}");
        // The user still reads the explanation, not OpenSSH's line.
        assert_ne!(probe.error, stderr);
    }
}

/// The explained wording is free to change: nothing reads it to decide.
#[test]
fn probe_keeps_a_rejection_a_rejection() {
    let raw = "alice@build.example: Permission denied (publickey,password).";
    let probe = probe_verdict(Err(("explained".to_string(), raw.to_string())));
    assert!(!probe.ok && !probe.unreachable);
    assert_eq!(probe.error, "explained");
    // A failure ssh never ran for has no stderr to call a network failure.
    let probe = probe_verdict(Err(("failed to run ssh".to_string(), String::new())));
    assert!(!probe.unreachable);
}

#[test]
fn base_args_no_user_uses_bare_host() {
    let args = ssh_base_args(&None, "host.example", None).unwrap();
    assert_eq!(args.last().unwrap(), "host.example");
}

#[test]
fn base_args_includes_port_flag() {
    let args = ssh_base_args(&None, "host.example", Some(2222)).unwrap();
    let pos = args.iter().position(|a| a == "-p").expect("-p present");
    assert_eq!(args[pos + 1], "2222");
}

#[test]
fn base_args_rejects_leading_dash_host() {
    assert!(ssh_base_args(&None, "-oProxyCommand=evil", None).is_err());
}

#[test]
fn base_args_rejects_leading_dash_user() {
    assert!(ssh_base_args(&Some("-evil".to_string()), "host", None).is_err());
}

#[test]
fn base_args_rejects_control_chars() {
    assert!(ssh_base_args(&None, "host\nevil", None).is_err());
    assert!(ssh_base_args(&None, "host\0evil", None).is_err());
    assert!(ssh_base_args(&Some("us\ter".to_string()), "host", None).is_err());
}

#[test]
fn base_args_rejects_empty_host() {
    assert!(ssh_base_args(&None, "   ", None).is_err());
}

#[test]
fn base_args_rejects_empty_user_when_provided() {
    assert!(ssh_base_args(&Some("  ".to_string()), "host", None).is_err());
}

#[test]
fn validate_arg_rejects_dash_and_control_allows_normal_path() {
    assert!(crate::services::ssh_common::validate_arg("path", "/home/user/projects").is_ok());
    assert!(crate::services::ssh_common::validate_arg("path", "-rf").is_err());
    assert!(crate::services::ssh_common::validate_arg("path", "a\nb").is_err());
}

// ── ssh_password_base_args ─────────────────────────────────────────────

#[test]
fn password_args_disable_batchmode_and_pin_password_auth() {
    let args = ssh_password_base_args(&Some("me".to_string()), "host.example", None).unwrap();
    assert_eq!(args.last().unwrap(), "me@host.example");
    assert!(args.iter().any(|a| a == "BatchMode=no"));
    assert!(args
        .iter()
        .any(|a| a == "PreferredAuthentications=password"));
    assert!(args.iter().any(|a| a == "PubkeyAuthentication=no"));
    // Must never enable BatchMode=yes (that would block the password prompt).
    assert!(!args.iter().any(|a| a == "BatchMode=yes"));
}

#[test]
fn password_args_include_port_and_reject_bad_target() {
    let args = ssh_password_base_args(&None, "host", Some(2222)).unwrap();
    let pos = args.iter().position(|a| a == "-p").expect("-p present");
    assert_eq!(args[pos + 1], "2222");
    assert!(ssh_password_base_args(&None, "-evil", None).is_err());
    assert!(ssh_password_base_args(&Some("-evil".to_string()), "host", None).is_err());
}

// ── merge_recent_address (recently-used SSH addresses) ─────────────────

#[test]
fn merge_recent_prepends_new_address() {
    let out = merge_recent_address(vec!["a@h".to_string(), "b@h".to_string()], "c@h");
    assert_eq!(out, vec!["c@h", "a@h", "b@h"]);
}

#[test]
fn merge_recent_moves_existing_to_front_without_duplicating() {
    let out = merge_recent_address(vec!["a@h".to_string(), "b@h".to_string()], "b@h");
    assert_eq!(out, vec!["b@h", "a@h"]);
}

#[test]
fn merge_recent_dedup_is_case_insensitive() {
    let out = merge_recent_address(vec!["User@Host".to_string()], "user@host");
    assert_eq!(out, vec!["user@host"]);
}

#[test]
fn merge_recent_caps_length_keeping_newest() {
    let existing: Vec<String> = (0..SSH_ADDRESS_CAP).map(|i| format!("h{i}")).collect();
    let out = merge_recent_address(existing, "newest");
    assert_eq!(out.len(), SSH_ADDRESS_CAP);
    assert_eq!(out[0], "newest");
    // The oldest entry ("h19") is dropped to make room.
    assert!(!out
        .iter()
        .any(|a| a == &format!("h{}", SSH_ADDRESS_CAP - 1)));
}

// ── merge_recent_path (recently-used remote paths, per host) ───────────

#[test]
fn merge_recent_path_prepends_new_path() {
    let out = merge_recent_path(vec!["/a".to_string(), "/b".to_string()], "/c");
    assert_eq!(out, vec!["/c", "/a", "/b"]);
}

#[test]
fn merge_recent_path_moves_existing_to_front_without_duplicating() {
    let out = merge_recent_path(vec!["/a".to_string(), "/b".to_string()], "/b");
    assert_eq!(out, vec!["/b", "/a"]);
}

#[test]
fn merge_recent_path_dedup_is_case_sensitive() {
    // Unlike hostnames, remote filesystem paths are case-sensitive — "/Foo"
    // and "/foo" are different directories on Linux, so both must survive.
    let out = merge_recent_path(vec!["/Foo".to_string()], "/foo");
    assert_eq!(out, vec!["/foo", "/Foo"]);
}

#[test]
fn merge_recent_path_caps_length_keeping_newest() {
    let existing: Vec<String> = (0..REMOTE_PATH_CAP).map(|i| format!("/p{i}")).collect();
    let out = merge_recent_path(existing, "/newest");
    assert_eq!(out.len(), REMOTE_PATH_CAP);
    assert_eq!(out[0], "/newest");
    assert!(!out
        .iter()
        .any(|a| a == &format!("/p{}", REMOTE_PATH_CAP - 1)));
}
