//! Byte and status decoding of the macOS process table, apart from the libproc
//! calls so every OS's test run checks it.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

/// Split a `KERN_PROCARGS2` buffer into `argc` and the bytes from `argv[0]` on.
///
/// Layout: a native-endian `u32` argc, the executable path (NUL-terminated,
/// then padded with further NULs up to an alignment the kernel chooses), then
/// `argc` NUL-terminated argv strings, then the environment.
fn procargs2_args(buf: &[u8]) -> Option<(usize, &[u8])> {
    let argc = u32::from_ne_bytes(buf.get(0..4)?.try_into().ok()?) as usize;
    let rest = &buf[4..];
    // Skip the exec path and its NUL padding.
    let path_end = rest.iter().position(|&b| b == 0)?;
    let mut cursor = path_end;
    while cursor < rest.len() && rest[cursor] == 0 {
        cursor += 1;
    }
    Some((argc, &rest[cursor..]))
}

/// Decode a `KERN_PROCARGS2` buffer into a space-joined argv.
///
/// Only the argv strings are taken — the environment is exactly the part a
/// monitor must not read (it is where tokens live) — and the exec path is not
/// repeated, since `argv[0]` already names the program. The one reader of the
/// environment part is [`procargs2_env`], for a single named variable.
pub(super) fn parse_procargs2(buf: &[u8]) -> Option<String> {
    let (argc, rest) = procargs2_args(buf)?;
    let mut args: Vec<String> = Vec::with_capacity(argc);
    for part in rest.split(|&b| b == 0) {
        if args.len() == argc {
            break;
        }
        args.push(String::from_utf8_lossy(part).into_owned());
    }
    let joined = args.join(" ");
    (!joined.is_empty()).then_some(joined)
}

/// The environment part of a `KERN_PROCARGS2` buffer: the NUL-separated bytes
/// after the `argc` argv strings (the kernel's trailing `apple[]` strings
/// follow it; a caller matching one `NAME=` prefix need not care). Empty for a
/// short or malformed buffer.
///
/// This is the part [`parse_procargs2`] refuses to read, and it stays out of
/// the monitor: its only caller is `agent_turn`'s background-job scan, which
/// looks for the tab-id variable alone and never keeps or surfaces anything
/// else (the macOS twin of its `/proc/<pid>/environ` read).
pub(crate) fn procargs2_env(buf: &[u8]) -> &[u8] {
    let Some((argc, mut rest)) = procargs2_args(buf) else { return &[] };
    for _ in 0..argc {
        match rest.iter().position(|&b| b == 0) {
            Some(end) => rest = &rest[end + 1..],
            None => return &[],
        }
    }
    rest
}

/// Map a BSD `pbi_status` process state to the Linux-style single letter the
/// monitor pane already renders: SRUN→R, SSLEEP→S, SSTOP→T, SZOMB→Z (SIDL→I;
/// anything unknown → empty).
pub(super) fn bsd_process_state(status: u32) -> String {
    match status {
        1 => "I", // SIDL — process being created
        2 => "R", // SRUN
        3 => "S", // SSLEEP
        4 => "T", // SSTOP
        5 => "Z", // SZOMB
        _ => "",
    }
    .to_string()
}

/// The state letter of a readable or unreadable process. `p_stat` says SRUN
/// for nearly everything alive, so running or sleeping comes from the task's
/// running-thread count; without it (another user's process) neither is known.
pub(super) fn task_state(status: u32, running_threads: Option<i32>) -> String {
    let base = bsd_process_state(status);
    match (base.as_str(), running_threads) {
        ("R" | "S", Some(n)) if n > 0 => "R".to_string(),
        ("R" | "S", Some(_)) => "S".to_string(),
        ("R" | "S", None) => String::new(),
        _ => base,
    }
}

/// The memory a process is charged with, in KiB: the physical footprint
/// (Activity Monitor's "Memory"), else the resident size. Both in bytes.
pub(super) fn charged_kib(footprint: Option<u64>, resident: u64) -> u64 {
    footprint.filter(|&f| f > 0).unwrap_or(resident) / 1024
}

/// How long a command line is reused: an `exec` that keeps the pid, start
/// time and name is picked up after this.
const CMDLINE_TTL: Duration = Duration::from_secs(30);

struct CachedCmdline {
    start: u64,
    comm: String,
    read_at: Instant,
    line: Option<String>,
}

/// Command lines by pid, so a polled process table does not copy every
/// process's `KERN_PROCARGS2` buffer on every tick.
#[derive(Default)]
pub(super) struct CmdlineCache {
    entries: HashMap<u32, CachedCmdline>,
}

impl CmdlineCache {
    /// The command line of the process `(pid, start, comm)` names, read again
    /// only for another process or a stale entry. A failed read is kept too.
    pub(super) fn get(
        &mut self,
        (pid, start, comm): (u32, u64, &str),
        now: Instant,
        read: impl FnOnce() -> Option<String>,
    ) -> Option<String> {
        if let Some(c) = self.entries.get(&pid) {
            if c.start == start && c.comm == comm && now.duration_since(c.read_at) < CMDLINE_TTL {
                return c.line.clone();
            }
        }
        let line = read();
        self.entries.insert(pid, CachedCmdline { start, comm: comm.to_string(), read_at: now, line: line.clone() });
        line
    }

    /// Drop the processes this walk did not see.
    pub(super) fn retain(&mut self, live: &HashSet<u32>) {
        self.entries.retain(|pid, _| live.contains(pid));
    }
}

/// Whether a `WKWebView` XPC service at `path` is one of this app's: launchd
/// starts it, so the tie is the process responsible for it. Only our own pid:
/// started from a terminal, the terminal is responsible for us and for every
/// other app launched there, which tells nothing apart.
pub(super) fn is_own_web_helper(path: &str, responsible: i32, own_pid: u32) -> bool {
    u32::try_from(responsible) == Ok(own_pid)
        && path.rsplit('/').next().is_some_and(|name| name.starts_with("com.apple.WebKit."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sleeping_process_is_not_running_whatever_p_stat_says() {
        assert_eq!(task_state(2, Some(0)), "S");
        assert_eq!(task_state(2, Some(3)), "R");
        assert_eq!(task_state(4, Some(1)), "T");
        assert_eq!(task_state(5, None), "Z");
        assert_eq!(task_state(2, None), "", "unknown, not running");
    }

    #[test]
    fn memory_is_the_footprint_and_the_resident_size_only_without_it() {
        assert_eq!(charged_kib(Some(4096), 8192), 4);
        assert_eq!(charged_kib(None, 8192), 8);
        assert_eq!(charged_kib(Some(0), 8192), 8);
    }

    #[test]
    fn a_command_line_is_read_once_per_process() {
        let mut cache = CmdlineCache::default();
        let t = Instant::now();
        let read = |s: &str| Some(s.to_string());
        assert_eq!(cache.get((7, 1, "sh"), t, || read("sh -c a")).as_deref(), Some("sh -c a"));
        assert_eq!(cache.get((7, 1, "sh"), t, || read("other")).as_deref(), Some("sh -c a"));
        // The pid reused, an exec, or age: read again.
        assert_eq!(cache.get((7, 2, "sh"), t, || read("b")).as_deref(), Some("b"));
        assert_eq!(cache.get((7, 2, "node"), t, || read("c")).as_deref(), Some("c"));
        assert_eq!(cache.get((7, 2, "node"), t + CMDLINE_TTL, || None), None);
        cache.retain(&HashSet::new());
        assert_eq!(cache.get((7, 2, "node"), t + CMDLINE_TTL, || read("d")).as_deref(), Some("d"));
    }

    #[test]
    fn only_our_own_web_view_helpers_count() {
        let web = "/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent";
        assert!(is_own_web_helper(web, 40, 40));
        assert!(!is_own_web_helper(web, 41, 40), "another app's");
        assert!(!is_own_web_helper(web, -1, 40));
        assert!(!is_own_web_helper("/bin/zsh", 40, 40));
    }
}
