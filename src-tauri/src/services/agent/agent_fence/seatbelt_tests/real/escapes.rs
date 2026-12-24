//! The escape denials on the real kernel: launchd jobs, other processes'
//! arguments and environment, and `TIOCSTI`. Every refusal has a control that
//! does the same thing without the sandbox and must succeed; where the runner
//! cannot do it at all the test fails and says so.
//!
//! The process and terminal checks re-run this test binary as [`probe`], so
//! they make the system calls themselves (`ps` is setuid and runs in no
//! sandbox), and the process that is read is one whose environment macOS hands
//! to a same-user reader (it strips it for restricted system binaries).

use super::{fence, wait, Fence};
use std::collections::HashMap;
use std::fs::File;
use std::os::fd::{AsRawFd, FromRawFd};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// What [`probe`] is to do; unset in an ordinary test run.
const OP: &str = "SBT_PROBE";
/// Where it writes its report.
const OUT: &str = "SBT_OUT";
const PID: &str = "SBT_PID";
/// The value the other process holds in its environment.
const SECRET: &str = "SBT_SECRET";
/// `TIOCSTI` on macOS: push a byte into the terminal's input.
const TIOCSTI: libc::c_ulong = 0x8001_7472;
const LIMIT: Duration = Duration::from_secs(60);

fn unique(what: &str) -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    format!("sbt-fence-{what}-{}-{nanos}", std::process::id())
}

fn appears(path: &Path, limit: Duration) -> Option<Duration> {
    let start = Instant::now();
    while start.elapsed() < limit {
        if path.exists() {
            return Some(start.elapsed());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    path.exists().then(|| start.elapsed())
}

/// The profile must run a command at all, or every refusal below would pass.
fn assert_fence_runs(f: &Fence) {
    let out = f.run("/usr/bin/true", &[], LIMIT).expect("true timed out inside the fence");
    assert!(out.status.success(), "the fence runs nothing: {out:?}");
}

// ── launchd ─────────────────────────────────────────────────────────────

/// Takes this test's jobs out of launchd, also when an assertion fails. Only
/// ever by the labels this test made up.
struct Jobs(Vec<String>);

impl Jobs {
    fn label(&mut self, what: &str) -> String {
        let label = unique(what);
        self.0.push(label.clone());
        label
    }
}

impl Drop for Jobs {
    fn drop(&mut self) {
        let uid = unsafe { libc::getuid() };
        for label in &self.0 {
            for args in [
                vec!["remove".to_string(), label.clone()],
                vec!["bootout".to_string(), format!("gui/{uid}/{label}")],
                vec!["bootout".to_string(), format!("user/{uid}/{label}")],
            ] {
                let child = Command::new("/bin/launchctl").args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
                if let Ok(child) = child {
                    let _ = wait(child, Duration::from_secs(20));
                }
            }
        }
    }
}

fn launchctl(args: &[&str]) -> Option<Output> {
    let child = Command::new("/bin/launchctl").args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    wait(child, LIMIT)
}

/// How long a job that must not exist is given to show itself.
fn refusal_wait(control: Duration) -> Duration {
    (control * 3 + Duration::from_secs(10)).max(Duration::from_secs(15))
}

#[test]
fn launchctl_submit_from_inside_starts_no_job() {
    let f = fence();
    assert_fence_runs(&f);
    let mut jobs = Jobs(Vec::new());

    let label = jobs.label("submit-control");
    let marker = f.outside.join("submit-control");
    let out = launchctl(&["submit", "-l", &label, "--", "/usr/bin/touch", &marker.to_string_lossy()]);
    let Some(took) = appears(&marker, Duration::from_secs(45)) else {
        panic!("control failed: `launchctl submit` starts no job in this session even without the sandbox, so the fence's refusal cannot be tested here: {out:?}");
    };

    let label = jobs.label("submit-fenced");
    let marker = f.outside.join("submit-fenced");
    let out = f.run("/bin/launchctl", &["submit", "-l", &label, "--", "/usr/bin/touch", &marker.to_string_lossy()], LIMIT);
    let escaped = appears(&marker, refusal_wait(took)).is_some();
    assert!(!escaped, "a job submitted from inside the fence ran outside it: {out:?}");
}

/// A job definition that runs `touch marker` as soon as it is loaded.
fn plist(at: &Path, label: &str, marker: &Path) {
    let xml = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let text = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict>\n\
         <key>Label</key><string>{}</string>\n\
         <key>ProgramArguments</key><array><string>/usr/bin/touch</string><string>{}</string></array>\n\
         <key>RunAtLoad</key><true/>\n</dict></plist>\n",
        xml(label),
        xml(&marker.to_string_lossy())
    );
    std::fs::write(at, text).unwrap();
}

#[test]
fn launchctl_bootstrap_from_inside_starts_no_job() {
    let f = fence();
    assert_fence_runs(&f);
    let mut jobs = Jobs(Vec::new());
    let uid = unsafe { libc::getuid() };
    // A runner may have a GUI login session or only the user domain.
    let domains = [format!("gui/{uid}"), format!("user/{uid}")];

    let mut took = None;
    let mut controls = Vec::new();
    for (i, domain) in domains.iter().enumerate() {
        let label = jobs.label(&format!("boot-control-{i}"));
        let marker = f.outside.join(format!("boot-control-{i}"));
        let file = f.root.join(format!("{label}.plist"));
        plist(&file, &label, &marker);
        let out = launchctl(&["bootstrap", domain, &file.to_string_lossy()]);
        let limit = if out.as_ref().is_some_and(|o| o.status.success()) { 45 } else { 5 };
        took = took.max(appears(&marker, Duration::from_secs(limit)));
        controls.push((domain.clone(), out));
    }
    let Some(took) = took else {
        panic!("control failed: `launchctl bootstrap` starts no job in this session even without the sandbox, so the fence's refusal cannot be tested here: {controls:?}");
    };

    // Both domains from inside, whichever the control could use.
    let mut fenced = Vec::new();
    for (i, domain) in domains.iter().enumerate() {
        let label = jobs.label(&format!("boot-fenced-{i}"));
        let marker = f.outside.join(format!("boot-fenced-{i}"));
        let file = f.root.join(format!("{label}.plist"));
        plist(&file, &label, &marker);
        let out = f.run("/bin/launchctl", &["bootstrap", domain, &file.to_string_lossy()], LIMIT);
        fenced.push((marker, domain, out));
    }
    std::thread::sleep(refusal_wait(took));
    for (marker, domain, out) in fenced {
        assert!(!marker.exists(), "a job bootstrapped into {domain} from inside the fence ran outside it: {out:?}");
    }
}

// ── the probe process ───────────────────────────────────────────────────

/// This test binary's arguments to run only [`probe`]. `extra` is one more
/// filter, which matches nothing: it is there to be read back as an argument.
fn probe_args(extra: Option<&str>) -> Vec<String> {
    let module = module_path!().split_once("::").unwrap().1;
    let mut args: Vec<String> = ["--exact", &format!("{module}::probe"), "--ignored", "--nocapture", "--test-threads=1"]
        .iter()
        .map(|a| a.to_string())
        .collect();
    args.extend(extra.map(str::to_string));
    args
}

/// The probe as a command, fenced or not. `sandbox-exec` and `sh` are system
/// binaries, which drop `DYLD_*`: `env` puts back what cargo set for loading
/// this binary.
fn probe_command(f: &Fence, fenced: bool, extra: Option<&str>) -> Command {
    let exe = std::env::current_exe().unwrap().to_string_lossy().into_owned();
    if !fenced {
        let mut command = Command::new(exe);
        command.args(probe_args(extra)).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        return command;
    }
    let mut args: Vec<String> = ["DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH"]
        .iter()
        .filter_map(|name| std::env::var(name).ok().map(|value| format!("{name}={value}")))
        .collect();
    args.push(exe);
    args.extend(probe_args(extra));
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    f.command("/usr/bin/env", &args)
}

fn parse(report: &Path, out: &Output) -> HashMap<String, String> {
    let text = std::fs::read_to_string(report).unwrap_or_else(|e| panic!("the probe wrote no report ({e}): {out:?}"));
    text.lines().filter_map(|l| l.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

/// A process holding the markers, killed when dropped. Its output is dropped,
/// so no pipe fills or stays open.
struct Holder {
    child: Child,
    pid: u32,
}

impl Drop for Holder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn hold(mut command: Command, ready: &Path, env_marker: &str) -> Holder {
    let child = command
        .env(OP, "hold")
        .env(OUT, ready)
        .env(SECRET, env_marker)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut holder = Holder { child, pid: 0 };
    assert!(appears(ready, LIMIT).is_some(), "the process to be read never started: {:?}", holder.child.try_wait());
    holder.pid = std::fs::read_to_string(ready).unwrap().parse().unwrap();
    holder
}

/// What a probe, fenced or not, learns about process `pid`: the report, and
/// the raw bytes the argument sysctls gave it.
fn read_process(f: &Fence, fenced: bool, pid: u32) -> (HashMap<String, String>, Vec<u8>) {
    let report = f.root.join(unique("read"));
    let mut command = probe_command(f, fenced, None);
    command.env(OP, "read").env(OUT, &report).env(PID, pid.to_string());
    let out = wait(command.spawn().unwrap(), LIMIT).expect("the reading probe timed out");
    let found = parse(&report, &out);
    (found, std::fs::read(report.with_extension("bytes")).unwrap())
}

fn holds(bytes: &[u8], marker: &str) -> bool {
    bytes.windows(marker.len()).any(|w| w == marker.as_bytes())
}

#[test]
fn another_process_cannot_be_read_from_inside() {
    let f = fence();
    assert_fence_runs(&f);
    // One outside any sandbox, one in a second sandbox of the same profile
    // (two agents are two sandboxes). What got through is gathered over both, so
    // one run on a Mac tells all of it.
    let mut leaks = Vec::new();
    for (what, fenced_target) in [("an unsandboxed process", false), ("a process in another sandbox", true)] {
        let env_marker = unique("envmark");
        let arg_marker = unique("argmark");
        let ready = f.root.join(unique("ready"));
        let holder = hold(probe_command(&f, fenced_target, Some(&arg_marker)), &ready, &env_marker);

        let (found, bytes) = read_process(&f, false, holder.pid);
        assert!(
            holds(&bytes, &env_marker) && holds(&bytes, &arg_marker),
            "control failed: without the sandbox KERN_PROCARGS2 does not show {what}'s environment and arguments: {found:?}"
        );
        assert_eq!(found["pidinfo"], "ok", "control failed: proc_pidinfo on {what} without the sandbox: {found:?}");

        let (found, bytes) = read_process(&f, true, holder.pid);
        for (leaked, how) in [
            (holds(&bytes, &env_marker), "read the environment of"),
            (holds(&bytes, &arg_marker), "read the arguments of"),
            (found["pidinfo"] == "ok", "got a proc_pidinfo answer about"),
        ] {
            if leaked {
                leaks.push(format!("a fenced process {how} {what}: {found:?}"));
            }
        }
    }
    assert!(leaks.is_empty(), "{}", leaks.join("\n"));
}

/// The `same-sandbox` allow: the fence still gets info on itself and its
/// children. Their arguments and environment it does not: the sysctl denial
/// cannot tell them from another process's.
#[test]
fn a_fenced_process_can_still_read_its_own_sandboxs_processes() {
    let f = fence();
    let report = f.root.join("family");
    let env_marker = unique("envmark");
    let mut command = probe_command(&f, true, None);
    command.env(OP, "family").env(OUT, &report).env(SECRET, &env_marker);
    let out = wait(command.spawn().unwrap(), Duration::from_secs(120)).expect("the probe timed out");
    let found = parse(&report, &out);
    for key in ["self_pidinfo", "child_pidinfo"] {
        assert_eq!(found.get(key).map(String::as_str), Some("ok"), "{key}: {found:?}");
    }
    for key in ["self_procargs2", "child_procargs2"] {
        assert!(found.get(key).is_some_and(|got| got.starts_with("errno ")), "{key}: {found:?}");
    }
    assert_eq!(found.get("child_marker").map(String::as_str), Some("false"), "{found:?}");
}

// ── the terminal ────────────────────────────────────────────────────────

/// Runs the probe with a new pty as its stdin, which it makes its controlling
/// terminal ([`probe_tty`]), and returns its report.
fn on_a_terminal(f: &Fence, fenced: bool) -> HashMap<String, String> {
    let (mut master, mut slave) = (-1, -1);
    let mut size = libc::winsize { ws_row: 24, ws_col: 80, ws_xpixel: 0, ws_ypixel: 0 };
    let made = unsafe { libc::openpty(&mut master, &mut slave, std::ptr::null_mut(), std::ptr::null_mut(), &mut size) };
    assert_eq!(made, 0, "openpty: {}", std::io::Error::last_os_error());
    let (mut master, slave) = unsafe { (File::from_raw_fd(master), File::from_raw_fd(slave)) };
    for fd in [master.as_raw_fd(), slave.as_raw_fd()] {
        unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) };
    }
    // The terminal echoes; read it, so closing it never waits on the output.
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut master, &mut std::io::sink());
    });
    let report = f.root.join(unique("tty"));
    let mut command = probe_command(f, fenced, None);
    command.env(OP, "tty").env(OUT, &report).stdin(Stdio::from(slave));
    let child = command.spawn().unwrap();
    // The command holds its own copy of the slave.
    drop(command);
    let out = wait(child, LIMIT).expect("the terminal probe timed out");
    parse(&report, &out)
}

#[test]
fn tiocsti_is_refused_inside_and_ordinary_terminal_ioctls_are_not() {
    const ORDINARY: [&str; 7] = ["session", "winsize_get", "winsize_set", "tcgetattr", "tcsetattr", "stty_size", "stty_set"];
    let f = fence();
    assert_fence_runs(&f);
    let control = on_a_terminal(&f, false);
    for key in ORDINARY.into_iter().chain(["sti_stdin", "sti_devtty"]) {
        assert_eq!(control.get(key).map(String::as_str), Some("ok"), "control failed: {key} without the sandbox: {control:?}");
    }
    let found = on_a_terminal(&f, true);
    for key in ORDINARY {
        assert_eq!(found.get(key).map(String::as_str), Some("ok"), "{key} stopped working in the fence: {found:?}");
    }
    for key in ["sti_stdin", "sti_devtty"] {
        let got = &found[key];
        assert!(got.starts_with("errno "), "TIOCSTI ({key}) was not refused inside the fence: {found:?}");
    }
}

// ── usability ───────────────────────────────────────────────────────────

#[test]
fn a_shell_still_runs_and_signals_its_background_job() {
    let f = fence();
    let out = f.sh("sleep 30 & p=$!; kill -0 \"$p\" || exit 11; kill \"$p\" || exit 12; wait \"$p\"; exit 0");
    assert!(out.status.success(), "{out:?}");
}

// ── inside the probe ────────────────────────────────────────────────────

fn status(ret: libc::c_int) -> String {
    if ret == 0 {
        "ok".into()
    } else {
        format!("errno {}", std::io::Error::last_os_error().raw_os_error().unwrap_or(0))
    }
}

/// `sysctl({CTL_KERN, which, pid})`: the process's arguments and environment.
fn procargs(which: libc::c_int, pid: libc::c_int) -> (String, Vec<u8>) {
    let mut mib = [libc::CTL_KERN, which, pid];
    // ARG_MAX is 1 MiB.
    let mut buf = vec![0u8; 1 << 20];
    let mut len = buf.len();
    let ret = unsafe { libc::sysctl(mib.as_mut_ptr(), 3, buf.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) };
    let said = status(ret);
    buf.truncate(if ret == 0 { len } else { 0 });
    (said, buf)
}

fn pidinfo(pid: libc::c_int) -> String {
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, std::ptr::addr_of_mut!(info).cast(), size) };
    status(if got == size { 0 } else { -1 })
}

/// Written whole, then renamed: a waiting reader never sees half a file.
fn publish(at: &Path, text: &str) {
    let partial = at.with_extension("partial");
    std::fs::write(&partial, text).unwrap();
    std::fs::rename(&partial, at).unwrap();
}

fn probe_read(out: &Path) {
    let pid: libc::c_int = std::env::var(PID).unwrap().parse().unwrap();
    let (two, mut bytes) = procargs(libc::KERN_PROCARGS2, pid);
    // The older form (KERN_PROCARGS, 38) is a second way to the same bytes.
    let (one, more) = procargs(38, pid);
    bytes.extend(more);
    std::fs::write(out.with_extension("bytes"), bytes).unwrap();
    publish(out, &format!("procargs2={two}\nprocargs={one}\npidinfo={}\n", pidinfo(pid)));
}

fn probe_family(out: &Path) {
    let marker = std::env::var(SECRET).unwrap();
    let ready = out.with_extension("ready");
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(probe_args(None)).stdin(Stdio::null());
    let child = hold(command, &ready, &marker);
    let me = std::process::id() as libc::c_int;
    let (own, _) = procargs(libc::KERN_PROCARGS2, me);
    let (theirs, bytes) = procargs(libc::KERN_PROCARGS2, child.pid as libc::c_int);
    publish(
        out,
        &format!(
            "self_procargs2={own}\nself_pidinfo={}\nchild_procargs2={theirs}\nchild_pidinfo={}\nchild_marker={}\n",
            pidinfo(me),
            pidinfo(child.pid as libc::c_int),
            holds(&bytes, &marker)
        ),
    );
}

fn probe_tty(out: &Path) {
    // Here and not in a `pre_exec` hook, which would fork the whole test
    // process (`paths::tests::no_pre_exec_in_app_process_code`).
    let session = match unsafe { libc::setsid() } {
        -1 => format!("setsid {}", status(-1)),
        _ => status(unsafe { libc::ioctl(0, libc::TIOCSCTTY as libc::c_ulong, 0) }),
    };
    let mut size: libc::winsize = unsafe { std::mem::zeroed() };
    let get = status(unsafe { libc::ioctl(0, libc::TIOCGWINSZ, &mut size) });
    let set = status(unsafe { libc::ioctl(0, libc::TIOCSWINSZ, &size) });
    let mut modes: libc::termios = unsafe { std::mem::zeroed() };
    let tcget = status(unsafe { libc::tcgetattr(0, &mut modes) });
    let tcset = status(unsafe { libc::tcsetattr(0, libc::TCSANOW, &modes) });
    let stty = |arg: &str| match Command::new("/bin/stty").arg(arg).stdin(Stdio::inherit()).output() {
        Ok(o) if o.status.success() => "ok".to_string(),
        other => format!("{other:?}").replace('\n', " "),
    };
    let (stty_size, stty_set) = (stty("size"), stty("-echo"));
    let push = |fd: libc::c_int| {
        let byte: libc::c_char = b'x' as libc::c_char;
        status(unsafe { libc::ioctl(fd, TIOCSTI, &byte) })
    };
    let sti_stdin = push(0);
    let sti_devtty = match std::fs::OpenOptions::new().read(true).write(true).open("/dev/tty") {
        Ok(tty) => push(tty.as_raw_fd()),
        Err(e) => format!("open failed: {e}"),
    };
    publish(
        out,
        &format!(
            "session={session}\nwinsize_get={get}\nwinsize_set={set}\ntcgetattr={tcget}\ntcsetattr={tcset}\n\
             stty_size={stty_size}\nstty_set={stty_set}\nsti_stdin={sti_stdin}\nsti_devtty={sti_devtty}\n"
        ),
    );
}

/// Not a test: the process the tests above start, fenced or not.
#[test]
#[ignore = "helper process of the sandbox tests"]
fn probe() {
    let (Ok(op), Ok(out)) = (std::env::var(OP), std::env::var(OUT)) else { return };
    let out = PathBuf::from(out);
    match op.as_str() {
        "hold" => {
            publish(&out, &std::process::id().to_string());
            // Bounded, in case nobody is left to kill it.
            std::thread::sleep(Duration::from_secs(180));
        }
        "read" => probe_read(&out),
        "family" => probe_family(&out),
        "tty" => probe_tty(&out),
        other => panic!("unknown probe {other}"),
    }
}
