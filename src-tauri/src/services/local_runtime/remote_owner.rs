//! Who listens on a port of a connected machine's loopback
//! (`docs/remote_runtime_chat_plan_part1.md` step 1d, threat T2).
//!
//! A shared machine's loopback is shared by every account on it: whoever binds
//! the port while the real server is down receives the prompts, the files and
//! the key. So before a runtime's tunnel opens, and before a host tab uses the
//! server, one exchange over the machine's existing ControlMaster reads the
//! `LISTEN` rows of that one port — filtered **on the remote**, so nothing
//! else of its socket tables leaves the host — and the pure
//! [`loopback_owner::pick_in`] judges them under a remote policy: the remote
//! account itself, root, a system account (from the remote `login.defs`) and
//! the uid the record names pass; any other account is refused by name.
//! Unreadable is refused (U3), and **nobody listening is refused too**: a down
//! server on a shared machine is the squatter's chance.
//!
//! It never dials and never prompts: the script runs through
//! `ssh_exec::host_mux_args` (`-F none`, `BatchMode=yes`, `ControlMaster=no`,
//! `ProxyCommand=false` on the literal socket), so a dead master is an exit,
//! never a fresh login. AppHandle-free; everything but [`check_on`]'s one
//! `ssh` is pure.

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::time::Duration;

use crate::schema::project::RemoteSpec;
use crate::services::loopback_owner::{pick_in, system_uid_max_in, Pick, Placement, Policy, Refusal};

/// The addresses a runtime's tunnel may end at on the machine, IPv4 first
/// (the order [`pick_in`] prefers them in).
pub const CANDIDATES: [IpAddr; 2] = [IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)];

/// How long the one exchange may take.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(8);

/// The most of the answer read; a filtered table is a few lines.
const ANSWER_CAP: u64 = 256 * 1024;

/// The probe, a constant POSIX `sh` program fed on stdin to `sh -s -- <port>`:
/// the port is its one parameter, checked again here as a number in
/// `1..=65535` before it becomes the hex the tables print. Prints marked
/// sections: the remote uid; for `/proc/net/tcp` and `/proc/net/tcp6` only
/// the `LISTEN` (`0A`) rows whose local port is that one, or `@@unreadable`
/// (`@@absent` for a missing `tcp6`: a kernel without IPv6 has no `::1` to
/// squat); the `UID_MIN` / `SYS_UID_MAX` lines of `/etc/login.defs`; and the
/// account name of each listener uid. `@@end` last, so a cut answer is told
/// from a short one.
pub const PROBE_SCRIPT: &str = r#"p="$1"
h=$(awk -v p="$p" 'BEGIN { if (p ~ /^[0-9]+$/ && p + 0 > 0 && p + 0 < 65536) printf ":%04X", p + 0 }' </dev/null)
echo @@begin
if [ -z "$h" ]; then echo @@badport; exit 0; fi
echo "@@uid $(id -u)"
uids=
for f in /proc/net/tcp /proc/net/tcp6; do
  echo "@@table ${f##*/}"
  if [ -e "$f" ]; then
    if rows=$(awk -v h="$h" 'NR > 1 && $4 == "0A" && substr($2, length($2) - 4) == h' "$f" 2>/dev/null); then
      if [ -n "$rows" ]; then printf '%s\n' "$rows"; fi
      uids="$uids $(printf '%s\n' "$rows" | awk '$8 ~ /^[0-9]+$/ { print $8 }')"
    else
      echo @@unreadable
    fi
  elif [ "$f" = /proc/net/tcp6 ]; then
    echo @@absent
  else
    echo @@unreadable
  fi
done
echo @@defs
grep -E '^[[:space:]]*(UID_MIN|SYS_UID_MAX)[[:space:]]' /etc/login.defs 2>/dev/null
echo @@accounts
for u in $(printf '%s\n' $uids | sort -u); do
  n=$(id -nu "$u" 2>/dev/null) && echo "@@account $u $n"
done
echo @@end
"#;

/// What the probe read on the machine.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RemoteTables {
    /// `id -u` there: the account the master logged in as.
    pub uid: u32,
    /// The filtered `LISTEN` rows of `/proc/net/tcp` and `/proc/net/tcp6`,
    /// in the kernel's own format, no header.
    pub tcp: Vec<String>,
    pub tcp6: Vec<String>,
    /// The `UID_MIN` / `SYS_UID_MAX` lines of the remote `login.defs`.
    pub login_defs: String,
    /// Account names of the listener uids, as the remote resolved them.
    pub accounts: BTreeMap<u32, String>,
}

/// The answer was no probe answer: why, for a log line. The verdict is
/// [`Verdict::Unknown`] whatever the reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unreadable(pub &'static str);

/// Who listens on the port, judged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// The literal to forward to: every listener reaching it passed.
    At(IpAddr),
    /// Another account listens, on both literals or on the one nobody else
    /// serves. `account` is its name on the machine, when it resolved.
    Refused { uid: u32, account: Option<String> },
    /// The tables could not be read (no `/proc`, an unreadable table, a cut
    /// or foreign answer, an ssh failure).
    Unknown,
    /// Nothing listens on either literal.
    Nobody,
}

/// Why [`check`] refuses to forward.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OwnerRefusal {
    Refused { uid: u32, account: Option<String> },
    Unknown,
    Nobody,
}

impl OwnerRefusal {
    /// The runtime state code the plan names for it (decision 9).
    pub fn code(&self) -> &'static str {
        match self {
            OwnerRefusal::Refused { .. } => "listener_refused",
            OwnerRefusal::Unknown => "owner_unknown",
            OwnerRefusal::Nobody => "not_answering",
        }
    }
}

/// A remote account name, as shown to the user: control characters dropped,
/// at most 64 characters. Empty is no name.
fn account_name(raw: &str) -> Option<String> {
    let name: String = raw.trim().chars().filter(|c| !c.is_control()).take(64).collect();
    (!name.is_empty()).then_some(name)
}

/// Read the probe's answer. Pure. Lines before `@@begin` (a chatty login
/// script) and after `@@end` are ignored; anything missing or marked
/// unreadable in between is [`Unreadable`].
pub fn parse_probe(out: &str) -> Result<RemoteTables, Unreadable> {
    #[derive(Clone, Copy, PartialEq)]
    enum Section {
        Head,
        Table(usize),
        Defs,
        Accounts,
    }
    let mut lines = out.lines().map(|l| l.trim_end_matches('\r'));
    if !lines.by_ref().any(|l| l.trim() == "@@begin") {
        return Err(Unreadable("no answer"));
    }
    let mut uid = None;
    // Per table: not seen, rows, or unreadable.
    let mut tables: [Option<Result<Vec<String>, ()>>; 2] = [None, None];
    let mut defs = String::new();
    let mut accounts = BTreeMap::new();
    let mut section = Section::Head;
    let mut ended = false;
    for line in lines {
        let trimmed = line.trim();
        match trimmed {
            "@@end" => {
                ended = true;
                break;
            }
            "@@badport" => return Err(Unreadable("the port was refused")),
            "@@defs" => section = Section::Defs,
            "@@accounts" => section = Section::Accounts,
            "@@table tcp" => {
                section = Section::Table(0);
                tables[0].get_or_insert(Ok(Vec::new()));
            }
            "@@table tcp6" => {
                section = Section::Table(1);
                tables[1].get_or_insert(Ok(Vec::new()));
            }
            _ if trimmed.starts_with("@@uid") => {
                uid = trimmed.strip_prefix("@@uid").and_then(|v| v.trim().parse::<u32>().ok());
            }
            _ => match section {
                Section::Table(at) => match trimmed {
                    "@@unreadable" => tables[at] = Some(Err(())),
                    // Only `tcp6` may be missing: a kernel without IPv6.
                    "@@absent" if at == 1 => {}
                    "@@absent" => tables[at] = Some(Err(())),
                    "" => {}
                    row => {
                        if let Some(Ok(rows)) = tables[at].as_mut() {
                            rows.push(row.to_string());
                        }
                    }
                },
                Section::Defs => {
                    defs.push_str(trimmed);
                    defs.push('\n');
                }
                Section::Accounts => {
                    let mut words = trimmed.splitn(3, ' ');
                    if let (Some("@@account"), Some(id), Some(name)) = (words.next(), words.next(), words.next()) {
                        if let (Ok(id), Some(name)) = (id.parse::<u32>(), account_name(name)) {
                            accounts.insert(id, name);
                        }
                    }
                }
                Section::Head => {}
            },
        }
    }
    if !ended {
        return Err(Unreadable("the answer was cut"));
    }
    let uid = uid.ok_or(Unreadable("no remote uid"))?;
    let [tcp, tcp6] = tables;
    let tcp = tcp.ok_or(Unreadable("no tcp table"))?.map_err(|()| Unreadable("tcp table unreadable"))?;
    let tcp6 = tcp6.ok_or(Unreadable("no tcp6 table"))?.map_err(|()| Unreadable("tcp6 table unreadable"))?;
    Ok(RemoteTables { uid, tcp, tcp6, login_defs: defs, accounts })
}

/// The column header `/proc/net/tcp` starts with ([`pick_in`] skips line 1).
const TABLE_HEADER: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";

/// Judge the listeners of `port` on the machine. Pure. The remote policy:
/// the remote account, root, a system account (`login.defs` there) and
/// `named_uid` pass; every inode is placed `Here`, since the machine runs no
/// fence of ours and its pid namespaces are not ours to read.
pub fn judge(tables: &RemoteTables, port: u16, named_uid: Option<u32>) -> Verdict {
    let text = |rows: &[String]| std::iter::once(TABLE_HEADER).chain(rows.iter().map(String::as_str)).collect::<Vec<_>>().join("\n");
    let both = [text(&tables.tcp), text(&tables.tcp6)];
    let policy = Policy { own_uid: tables.uid, named_uid, system_max: system_uid_max_in(&tables.login_defs), server: false };
    match pick_in(&both, &CANDIDATES, port, &policy, &|_| Placement::Here) {
        Pick::At(ip) => Verdict::At(ip),
        Pick::Refused(Refusal::Other { uid }) => Verdict::Refused { uid, account: tables.accounts.get(&uid).cloned() },
        Pick::Refused(_) => Verdict::Unknown,
        Pick::Nobody => Verdict::Nobody,
    }
}

/// [`parse_probe`] then [`judge`]; an unreadable answer is `Unknown`. Pure.
pub fn verdict_of(out: &str, port: u16, named_uid: Option<u32>) -> Verdict {
    parse_probe(out).map_or(Verdict::Unknown, |tables| judge(&tables, port, named_uid))
}

fn into_result(verdict: Verdict) -> Result<IpAddr, OwnerRefusal> {
    match verdict {
        Verdict::At(ip) => Ok(ip),
        Verdict::Refused { uid, account } => Err(OwnerRefusal::Refused { uid, account }),
        Verdict::Unknown => Err(OwnerRefusal::Unknown),
        Verdict::Nobody => Err(OwnerRefusal::Nobody),
    }
}

/// The `ssh` argv of the probe over the master on `control_path`: the host
/// command is `sh -s -- <port>` (the script comes on stdin), so the only
/// variable that reaches the machine is the port as a number, and any login
/// shell (fish, csh) reads it.
pub fn probe_args(spec: &RemoteSpec, control_path: &Path, port: u16) -> Result<Vec<String>, String> {
    if port == 0 {
        return Err("port is 0".to_string());
    }
    crate::services::ssh_exec::host_mux_args(spec, control_path, false, &format!("sh -s -- {port}"))
}

/// Which loopback literal of `spec`'s machine to forward `port` to, or why
/// not (blocking: `ssh -G` to find the master's socket, then one exchange over
/// it). No master, a failed or slow exchange: [`OwnerRefusal::Unknown`].
pub fn check(spec: &RemoteSpec, port: u16, named_uid: Option<u32>) -> Result<IpAddr, OwnerRefusal> {
    let Some(control_path) = crate::services::ssh_exec::resolve_control_path(spec) else {
        return Err(OwnerRefusal::Unknown);
    };
    check_on(spec, &control_path, port, named_uid)
}

/// [`check`] over a control socket the caller already resolved.
pub fn check_on(spec: &RemoteSpec, control_path: &Path, port: u16, named_uid: Option<u32>) -> Result<IpAddr, OwnerRefusal> {
    let args = probe_args(spec, control_path, port).map_err(|_| OwnerRefusal::Unknown)?;
    let mut command = crate::paths::command_no_window("ssh");
    command.args(args);
    let opts = crate::services::git_bounded::Opts {
        stdin: Some(PROBE_SCRIPT.as_bytes().to_vec()),
        stdout_cap: Some(ANSWER_CAP),
        timeout: Some(PROBE_TIMEOUT),
        no_precheck: true,
        ..Default::default()
    };
    match crate::services::git_bounded::run(&mut command, opts) {
        Ok(ran) if !ran.cut && ran.output.status.success() => {
            into_result(verdict_of(&String::from_utf8_lossy(&ran.output.stdout), port, named_uid))
        }
        _ => Err(OwnerRefusal::Unknown),
    }
}

#[cfg(test)]
mod tests;
