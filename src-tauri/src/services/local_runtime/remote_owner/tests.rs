//! Hand-written answers in the probe's format; no machine is asked.

use std::collections::HashMap;

use super::*;

const PORT: u16 = 8000;
const V4: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
const V6: IpAddr = IpAddr::V6(Ipv6Addr::LOCALHOST);

/// `/proc/net/tcp{,6}` address columns.
const LO4: &str = "0100007F";
const ANY4: &str = "00000000";
const LO6: &str = "00000000000000000000000001000000";

/// One `LISTEN` row as the kernel prints it.
fn row(addr: &str, port: u16, uid: u32, inode: u64) -> String {
    let rem = if addr.len() == 8 { "00000000:0000" } else { "00000000000000000000000000000000:0000" };
    format!("   0: {addr}:{port:04X} {rem} 0A 00000000:00000000 00:00000000 00000000 {uid:>5}        0 {inode} 1 0000000000000000 100 0 0 10 0")
}

const DEFS: &str = "UID_MIN 1000\nSYS_UID_MAX 999\n";

/// A whole answer: remote uid 1000, the given rows, `DEFS`, account names.
fn answer(tcp: &[String], tcp6: &[String], accounts: &[(u32, &str)]) -> String {
    answer_with(1000, tcp, tcp6, DEFS, accounts)
}

fn answer_with(uid: u32, tcp: &[String], tcp6: &[String], defs: &str, accounts: &[(u32, &str)]) -> String {
    let mut out = format!("@@begin\n@@uid {uid}\n@@table tcp\n");
    for r in tcp {
        out.push_str(r);
        out.push('\n');
    }
    out.push_str("@@table tcp6\n");
    for r in tcp6 {
        out.push_str(r);
        out.push('\n');
    }
    out.push_str("@@defs\n");
    out.push_str(defs);
    out.push_str("@@accounts\n");
    for (uid, name) in accounts {
        out.push_str(&format!("@@account {uid} {name}\n"));
    }
    out.push_str("@@end\n");
    out
}

fn verdict(out: &str) -> Verdict {
    verdict_of(out, PORT, None)
}

#[test]
fn the_remote_accounts_own_server_passes() {
    assert_eq!(verdict(&answer(&[row(LO4, PORT, 1000, 11)], &[], &[(1000, "alice")])), Verdict::At(V4));
    // Only on ::1: that literal.
    assert_eq!(verdict(&answer(&[], &[row(LO6, PORT, 1000, 12)], &[])), Verdict::At(V6));
}

#[test]
fn another_ordinary_account_is_refused_by_name() {
    let out = answer(&[row(LO4, PORT, 1001, 11)], &[], &[(1001, "mallory")]);
    assert_eq!(verdict(&out), Verdict::Refused { uid: 1001, account: Some("mallory".to_string()) });
    // A name the remote could not resolve is no name.
    assert_eq!(verdict(&answer(&[row(LO4, PORT, 1002, 11)], &[], &[])), Verdict::Refused { uid: 1002, account: None });
    // A wildcard listener reaches the loopback too.
    assert!(matches!(verdict(&answer(&[row(ANY4, PORT, 1001, 11)], &[], &[])), Verdict::Refused { uid: 1001, .. }));
    assert_eq!(
        into_result(verdict(&out)).unwrap_err().code(),
        "listener_refused",
        "the state code the plan names"
    );
}

#[test]
fn the_named_uid_a_system_account_and_root_pass() {
    let other = answer(&[row(LO4, PORT, 1001, 11)], &[], &[]);
    assert_eq!(verdict_of(&other, PORT, Some(1001)), Verdict::At(V4), "the uid the record names");
    assert_eq!(verdict(&answer(&[row(LO4, PORT, 998, 11)], &[], &[])), Verdict::At(V4), "a system account");
    assert_eq!(verdict(&answer(&[row(LO4, PORT, 0, 11)], &[], &[])), Verdict::At(V4), "root");
    // The remote's own login.defs draws the line, not this machine's.
    let narrow = answer_with(1000, &[row(LO4, PORT, 998, 11)], &[], "UID_MIN 1000\nSYS_UID_MAX 500\n", &[]);
    assert!(matches!(verdict(&narrow), Verdict::Refused { uid: 998, .. }));
    // Logged in as root there: root's own server passes.
    assert_eq!(verdict(&answer_with(0, &[row(LO4, PORT, 0, 11)], &[], DEFS, &[])), Verdict::At(V4));
}

#[test]
fn a_squatter_on_the_free_family_is_stepped_around() {
    // The server on 127.0.0.1:P, a squatter on [::1]:P: forward to 127.0.0.1.
    let out = answer(&[row(LO4, PORT, 1000, 11)], &[row(LO6, PORT, 1001, 12)], &[]);
    assert_eq!(verdict(&out), Verdict::At(V4));
    // The other way round: ::1.
    let out = answer(&[row(LO4, PORT, 1001, 11)], &[row(LO6, PORT, 1000, 12)], &[]);
    assert_eq!(verdict(&out), Verdict::At(V6));
}

#[test]
fn a_squatter_on_both_literals_is_refused() {
    let out = answer(&[row(LO4, PORT, 1001, 11)], &[row(LO6, PORT, 1001, 12)], &[(1001, "mallory")]);
    assert_eq!(verdict(&out), Verdict::Refused { uid: 1001, account: Some("mallory".to_string()) });
    // A squatter beside the server on the same literal spoils that literal.
    let out = answer(&[row(LO4, PORT, 1000, 11), row(ANY4, PORT, 1001, 13)], &[], &[]);
    assert!(matches!(verdict(&out), Verdict::Refused { uid: 1001, .. }));
}

#[test]
fn nothing_listening_is_nobody_and_refused() {
    assert_eq!(verdict(&answer(&[], &[], &[])), Verdict::Nobody);
    // Rows for another port in the output are ignored.
    let elsewhere = answer(&[row(LO4, PORT + 1, 1001, 11)], &[row(LO6, 22, 0, 12)], &[]);
    assert_eq!(verdict(&elsewhere), Verdict::Nobody);
    assert_eq!(into_result(Verdict::Nobody), Err(OwnerRefusal::Nobody));
    assert_eq!(OwnerRefusal::Nobody.code(), "not_answering");
}

#[test]
fn a_missing_or_unreadable_answer_is_unknown() {
    let good = answer(&[row(LO4, PORT, 1000, 11)], &[], &[]);
    assert_eq!(verdict(&good), Verdict::At(V4));
    // Nothing, a cut answer, no uid, a missing section.
    assert_eq!(verdict(""), Verdict::Unknown);
    assert_eq!(verdict(good.trim_end().trim_end_matches("@@end")), Verdict::Unknown, "cut before @@end");
    assert_eq!(verdict(&good.replace("@@uid 1000\n", "")), Verdict::Unknown);
    assert_eq!(verdict(&good.replace("@@uid 1000", "@@uid ")), Verdict::Unknown);
    assert_eq!(verdict(&good.replace("@@table tcp6\n", "")), Verdict::Unknown);
    assert_eq!(verdict(&good.replace("@@table tcp\n", "")), Verdict::Unknown);
    // An unreadable table is not "no rows".
    let unreadable = answer(&["@@unreadable".to_string()], &[], &[]);
    assert_eq!(parse_probe(&unreadable), Err(Unreadable("tcp table unreadable")));
    assert_eq!(verdict(&unreadable), Verdict::Unknown);
    assert_eq!(verdict(&answer(&[row(LO4, PORT, 1000, 11)], &["@@unreadable".to_string()], &[])), Verdict::Unknown);
    // A macOS answer: no /proc at all.
    let mac = answer(&["@@unreadable".to_string()], &["@@absent".to_string()], &[]);
    assert_eq!(verdict(&mac), Verdict::Unknown);
    assert_eq!(verdict("netstat: unknown option\nActive Internet connections\n"), Verdict::Unknown);
    assert_eq!(verdict("@@begin\n@@badport\n@@end\n"), Verdict::Unknown);
    assert_eq!(OwnerRefusal::Unknown.code(), "owner_unknown");
}

#[test]
fn a_kernel_without_ipv6_reads_as_no_tcp6_rows() {
    let out = answer(&[row(LO4, PORT, 1000, 11)], &["@@absent".to_string()], &[]);
    assert_eq!(parse_probe(&out).unwrap().tcp6, Vec::<String>::new());
    assert_eq!(verdict(&out), Verdict::At(V4));
    // `tcp` itself is never allowed to be absent.
    assert_eq!(verdict(&answer(&["@@absent".to_string()], &[], &[])), Verdict::Unknown);
}

#[test]
fn chatter_around_the_answer_is_ignored_and_names_are_cleaned() {
    let out = format!(
        "Welcome to the cluster\r\n{}after\n",
        answer(&[row(LO4, PORT, 1001, 11)], &[], &[(1001, "mal\u{1b}[31mlory")])
    );
    let tables = parse_probe(&out).unwrap();
    assert_eq!(tables.uid, 1000);
    assert_eq!(tables.tcp.len(), 1);
    assert_eq!(tables.accounts.get(&1001).map(String::as_str), Some("mal[31mlory"));
    assert_eq!(tables.login_defs, DEFS);
    let long = "x".repeat(200);
    assert_eq!(account_name(&long).map(|n| n.chars().count()), Some(64));
    assert_eq!(account_name("  "), None);
}

fn spec() -> RemoteSpec {
    RemoteSpec {
        user: Some("alice".to_string()),
        host: "gpu.example.com".to_string(),
        port: Some(2222),
        remote_path: "/srv".to_string(),
        openvpn: None,
        auto_connect: None,
        key_auth: None,
        persist_sessions: None,
        agent_dir: None,
        vm: None,
        remote_only: None,
        label: None,
        extra: HashMap::new(),
    }
}

#[test]
fn the_probe_rides_the_master_only_and_carries_the_port_as_a_number() {
    let control = std::env::temp_dir().join("ro-tests").join("cm-abc");
    let args = probe_args(&spec(), &control, PORT).unwrap();
    assert_eq!(&args[..2], ["-F", "none"]);
    for option in ["BatchMode=yes", "ControlMaster=no", "ProxyCommand=false"] {
        assert!(args.iter().any(|a| a == option), "{option}");
    }
    assert!(args.contains(&format!("ControlPath={}", control.to_string_lossy())));
    assert_eq!(args.last().unwrap(), "sh -s -- 8000");
    assert_eq!(args[args.len() - 2], "--");
    assert!(probe_args(&spec(), &control, 0).is_err());
    assert!(probe_args(&spec(), std::path::Path::new("cm-%C"), PORT).is_err(), "never a template");
    // The script is constant: no port, no host, nothing interpolated.
    assert!(!PROBE_SCRIPT.contains("8000") && !PROBE_SCRIPT.contains("example"));
    assert!(PROBE_SCRIPT.starts_with("p=\"$1\"\n"), "the port is the script's one parameter");
}

/// The script itself, run by this machine's `sh` against a fake `/proc` and
/// `login.defs` (the paths swapped for a temp folder's).
#[cfg(unix)]
#[test]
fn the_probe_script_runs_under_sh_and_filters_on_the_remote() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let net = dir.path().join("net");
    std::fs::create_dir(&net).unwrap();
    // SAFETY: getuid has no preconditions.
    let me = unsafe { libc::getuid() };
    let header = format!("{TABLE_HEADER}\n");
    let established = row(LO4, PORT, 4242, 20).replace(" 0A ", " 01 ");
    let tcp = format!(
        "{header}{}\n{}\n{}\n",
        row(LO4, PORT, me, 21),
        row(LO4, PORT + 1, 4242, 22),
        established
    );
    std::fs::write(net.join("tcp"), tcp).unwrap();
    std::fs::write(net.join("tcp6"), format!("{header}{}\n", row(LO6, PORT, 4242, 23))).unwrap();
    std::fs::write(dir.path().join("login.defs"), "# comment\nUID_MIN 1000\nMAIL_DIR /var/mail\nSYS_UID_MAX 999\n").unwrap();
    let script = |port: &str| {
        let text = PROBE_SCRIPT
            .replace("/proc/net/", &format!("{}/", net.display()))
            .replace("/etc/login.defs", &dir.path().join("login.defs").display().to_string());
        std::process::Command::new("sh").arg("-c").arg(text).arg("sh").arg(port).output()
    };
    let Ok(out) = script("8000") else {
        eprintln!("no sh here; skipped");
        return;
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let tables = parse_probe(&text).unwrap_or_else(|e| panic!("{e:?}: {text}"));
    assert_eq!(tables.uid, me);
    // Rows are kept trimmed; the columns are what counts.
    assert_eq!(tables.tcp, vec![row(LO4, PORT, me, 21).trim().to_string()], "only LISTEN rows of the one port leave");
    assert_eq!(tables.tcp6, vec![row(LO6, PORT, 4242, 23).trim().to_string()]);
    assert_eq!(tables.login_defs, "UID_MIN 1000\nSYS_UID_MAX 999\n");
    assert_eq!(judge(&tables, PORT, None), Verdict::At(V4), "the squatter on ::1 is stepped around");
    assert_eq!(judge(&tables, PORT + 1, None), Verdict::Nobody, "the filtered answer has no other port");

    // A port that is not a number in range: refused there too.
    for bad in ["abc", "0", "65536", "80;id"] {
        let out = script(bad).unwrap();
        assert_eq!(verdict(&String::from_utf8_lossy(&out.stdout)), Verdict::Unknown, "{bad}");
    }
    // No tcp6 (no IPv6): absent, still judged.
    std::fs::remove_file(net.join("tcp6")).unwrap();
    let text = String::from_utf8_lossy(&script("8000").unwrap().stdout).into_owned();
    assert!(text.contains("@@absent"), "{text}");
    assert_eq!(verdict(&text), Verdict::At(V4));
    // An unreadable tcp: unknown, not "nobody" (root reads it anyway).
    if me != 0 {
        std::fs::set_permissions(net.join("tcp"), std::fs::Permissions::from_mode(0o000)).unwrap();
        let text = String::from_utf8_lossy(&script("8000").unwrap().stdout).into_owned();
        assert_eq!(parse_probe(&text), Err(Unreadable("tcp table unreadable")), "{text}");
    }
    // No /proc at all (macOS): unknown.
    std::fs::remove_dir_all(&net).unwrap();
    let text = String::from_utf8_lossy(&script("8000").unwrap().stdout).into_owned();
    assert_eq!(verdict(&text), Verdict::Unknown, "{text}");
}
