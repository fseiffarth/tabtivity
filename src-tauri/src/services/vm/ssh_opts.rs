//! The `ssh -o` options that give a live project VM its own identity and
//! known_hosts.

use std::path::Path;

use app_core::sync::LockExt;

use super::{pid_is_live_qemu, registry, RunningVm};

/// `path` as the value of an ssh_config option that takes a file. ssh splits
/// such a value into words like a config line, `-o` included, so a path with a
/// space (macOS's `Application Support`, a Windows account name) is otherwise
/// two; and it expands `%` tokens. Inside the double quotes a backslash is an
/// escape only in front of a quote or another backslash, so a plain Windows
/// path reads the same on the older ssh that knows no escapes.
fn ssh_config_path(path: &Path) -> String {
    let path = path.to_string_lossy().replace('%', "%%");
    if !path.contains([' ', '\t', '"', '\'', '#']) && !path.contains(r"\\") {
        return path;
    }
    let mut out = String::from("\"");
    let mut chars = path.chars().peekable();
    while let Some(c) = chars.next() {
        let escaped = c == '"' || (c == '\\' && chars.peek().is_none_or(|next| matches!(next, '\\' | '"' | '\'')));
        if escaped {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// Extra `ssh -o` options for a target that is a live project VM: the per-VM
/// known_hosts + identity. Empty for every other target, so the `ssh_common`
/// base builders can call this unconditionally. Matching is by (loopback
/// host, forwarded port) against the in-memory registry — only a VM booted by
/// this process can match, which is exactly the authorization the bypass
/// needs (we generated the key and booted the machine ourselves).
pub fn vm_ssh_opts(host: &str, port: Option<u16>) -> Vec<String> {
    let Some(port) = port else { return Vec::new() };
    let host = host.trim().to_ascii_lowercase();
    if host != "127.0.0.1" && host != "localhost" && host != "::1" {
        return Vec::new();
    }
    let reg = registry().lock_ok();
    // A **live** claim on the port wins over a stale one. A QEMU killed from
    // outside (or crashed) leaves its registry entry behind and releases its
    // port back to the ephemeral pool, so the next VM can be handed exactly it —
    // and an arbitrary `values()` order would then lend the new VM the dead
    // one's identity and known_hosts: an ssh authenticating with the wrong key
    // against a host key recorded for a machine that no longer exists, i.e. a
    // refusal wearing the wording of a MITM. Liveness only *ranks* the match; a
    // sole claimant still answers, because coming back empty would send the
    // connection to the user's real `~/.ssh/known_hosts`, which is the one thing
    // this injection exists to prevent.
    let by_port = |vm: &&RunningVm| vm.runtime.ssh_port == port;
    let Some(vm) = reg
        .values()
        .find(|vm| by_port(vm) && pid_is_live_qemu(vm.runtime.pid))
        .or_else(|| reg.values().find(by_port))
    else {
        return Vec::new();
    };
    vec![
        "-o".to_string(),
        format!("UserKnownHostsFile={}", ssh_config_path(&vm.dir.join("known_hosts"))),
        "-o".to_string(),
        format!("IdentityFile={}", ssh_config_path(&vm.dir.join("id_ed25519"))),
        "-o".to_string(),
        "IdentitiesOnly=yes".to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::super::VmRuntime;
    use super::*;
    use crate::schema::project::VmEgress;

    #[test]
    fn a_path_is_quoted_only_where_ssh_would_split_or_expand_it() {
        let value = |path: &str| ssh_config_path(Path::new(path));
        assert_eq!(value("/state/vm/p1/known_hosts"), "/state/vm/p1/known_hosts");
        assert_eq!(value("/Users/me/Library/Application Support/x"), "\"/Users/me/Library/Application Support/x\"");
        assert_eq!(value("/a%b"), "/a%%b");
        assert_eq!(value(r"C:\Users\me\vm"), r"C:\Users\me\vm");
        assert_eq!(value(r"C:\Users\First Last\vm"), "\"C:\\Users\\First Last\\vm\"");
        assert_eq!(value(r#"/a b"c\\d"#), r#""/a b\"c\\\d""#);
    }

    /// What ssh itself reads back, for the paths a state dir can have.
    #[cfg(unix)]
    #[test]
    fn ssh_reads_the_quoted_path_back() {
        for path in [
            "/Users/me/Library/Application Support/vm/p1/id_ed25519",
            "/plain/id_ed25519",
            "/it's a \"quoted\" #1/id",
            r"/back\slash and\\two\/id",
        ] {
            let value = ssh_config_path(Path::new(path));
            let out = std::process::Command::new("ssh")
                .args(["-F", "/dev/null", "-G", "-o", &format!("IdentityFile={value}")])
                .args(["-o", &format!("UserKnownHostsFile={value}"), "-p", "2222", "127.0.0.1"])
                .output();
            let Ok(out) = out else { return };
            let config = String::from_utf8_lossy(&out.stdout).into_owned();
            assert!(out.status.success(), "{value}: {}", String::from_utf8_lossy(&out.stderr));
            for key in ["identityfile", "userknownhostsfile"] {
                assert!(config.lines().any(|l| l == format!("{key} {path}")), "{key} {path} not in:\n{config}");
            }
        }
    }

    #[test]
    fn ssh_opts_only_for_registered_loopback_ports() {
        // Nothing registered → no opts, whoever asks.
        assert!(vm_ssh_opts("127.0.0.1", Some(45999)).is_empty());
        registry().lock().unwrap().insert(
            "test-ssh-opts".to_string(),
            RunningVm {
                dir: PathBuf::from("/state/vm/test-ssh-opts"),
                runtime: VmRuntime {
                    pid: u32::MAX, // never alive, but opts don't require liveness
                    ssh_port: 45998,
                    proxy_port: None,
                    qmp_port: None,
                    egress: VmEgress::Proxy,
                    base_image: String::new(),
                },
            },
        );
        let opts = vm_ssh_opts("127.0.0.1", Some(45998));
        let known_hosts = PathBuf::from("/state/vm/test-ssh-opts").join("known_hosts");
        assert!(opts.contains(&format!("UserKnownHostsFile={}", ssh_config_path(&known_hosts))));
        assert!(opts.iter().any(|o| o == "IdentitiesOnly=yes"));
        // A real (non-loopback) host on the same port must never match.
        assert!(vm_ssh_opts("build.example.com", Some(45998)).is_empty());
        registry().lock().unwrap().remove("test-ssh-opts");
    }}
