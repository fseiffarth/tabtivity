//! The crash log (`crash.log` in the state dir): a panic hook, the
//! async-signal-safe fatal-signal handlers (Unix) and the SEH filter
//! (Windows), the `atexit` hook that records an `exit()` before the quit
//! teardown, and the allocation-free line formatters they share. Installed
//! once by `run()` in `lib.rs`.

use crate::storage;

/// Raw fd kept open so the async-signal-safe crash handler can write to it.
#[cfg(unix)]
static CRASH_LOG_FD: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(-1);

/// Raw file HANDLE kept open so the SEH crash filter can write to it — the
/// Windows analog of `CRASH_LOG_FD`. `0` (null, never a valid file handle)
/// means "not installed".
#[cfg(windows)]
static CRASH_LOG_HANDLE: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// The short commit this binary was built from (`src-tauri/build.rs`), or
/// "unknown" outside git. Written into every `=== STARTED` and crash header:
/// the frozen dev binary is replaced on every commit, so the path a crash
/// records is gone by the time anyone looks, and the commit is what
/// `scripts/crash-symbolize.sh` needs to find the retained copy
/// (`scripts/retain-dev-build.sh`).
pub(crate) const BUILD_COMMIT: &str = match option_env!(crate::app_env!("BUILD_COMMIT")) {
    Some(c) => c,
    None => "unknown",
};

/// Install a panic hook + OS signal handlers that append to crash.log.
pub(crate) fn install_crash_logger() {
    let state_dir = storage::state_dir();
    let _ = std::fs::create_dir_all(&state_dir);
    let path = state_dir.join("crash.log");

    append_to_log(
        &path,
        &format!("=== STARTED {} commit={} ===", storage::iso_now(), BUILD_COMMIT),
    );

    let path2 = path.clone();
    std::panic::set_hook(Box::new(move |info| {
        let bt = std::backtrace::Backtrace::force_capture();
        let msg = format!(
            "=== PANIC {} commit={BUILD_COMMIT} ===\n{info}\nbacktrace:\n{bt}\n{}=== PANIC END ===\n",
            storage::iso_now(),
            raw_frames()
        );
        append_to_log(&path2, &msg);
        eprintln!("{msg}");
    }));

    #[cfg(unix)]
    // SAFETY: called once at startup before any threads that touch signals.
    unsafe {
        install_signal_handlers(&path)
    };

    // An `exit()` that does not come through the quit teardown (a library
    // giving up, a stray `process::exit`) runs no Rust hook and leaves the
    // children running; atexit handlers still run, so say who called it.
    #[cfg(unix)]
    // SAFETY: registers a plain `extern "C" fn()`; called once at startup.
    unsafe {
        libc::atexit(exit_outside_quit);
    }

    #[cfg(windows)]
    // SAFETY: called once at startup before any thread can crash.
    unsafe {
        install_seh_filter(&path)
    };
}

/// This thread's stack as `module(+offset) [abs]` lines, the form the signal
/// handler writes: a released build is stripped, so the names above them read
/// `<unknown>`, and `scripts/crash-symbolize.sh --exe` finds them again from
/// the offsets. Empty where the platform has no `backtrace(3)`.
#[cfg(any(all(target_os = "linux", target_env = "gnu"), target_os = "macos"))]
fn raw_frames() -> String {
    use std::fmt::Write;
    let mut frames = [std::ptr::null_mut::<libc::c_void>(); 96];
    // SAFETY: the buffer is as long as the call is told.
    let n = unsafe { libc::backtrace(frames.as_mut_ptr(), frames.len() as libc::c_int) };
    let mut out = String::from("frames (module+offset; scripts/crash-symbolize.sh resolves them):\n");
    for &frame in &frames[..n.max(0) as usize] {
        // SAFETY: `dladdr` only looks the address up; its strings belong to the
        // loaded module and are copied at once.
        let found = unsafe {
            let mut info: libc::Dl_info = std::mem::zeroed();
            (libc::dladdr(frame, &mut info) != 0 && !info.dli_fname.is_null())
                .then(|| (std::ffi::CStr::from_ptr(info.dli_fname).to_string_lossy().into_owned(), info.dli_fbase as usize))
        };
        let _ = match found {
            Some((module, base)) => writeln!(out, "{module}(+0x{:x}) [{frame:p}]", (frame as usize).wrapping_sub(base)),
            None => writeln!(out, "?() [{frame:p}]"),
        };
    }
    out
}

#[cfg(not(any(all(target_os = "linux", target_env = "gnu"), target_os = "macos")))]
fn raw_frames() -> String {
    String::new()
}

/// Set when `RunEvent::Exit` starts the quit teardown: from then on an
/// `exit()` is the ordinary end (tao ends its loop in `process::exit`).
pub(crate) static QUIT_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The atexit hook: an `exit()` before any quit teardown is logged with the
/// calling thread's stack. (`_exit`, which GDK uses when it loses the display,
/// runs no hook: the launcher's `=== EXITED` status line covers that.)
#[cfg(unix)]
extern "C" fn exit_outside_quit() {
    if QUIT_STARTED.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let bt = std::backtrace::Backtrace::force_capture();
    let thread = std::thread::current().name().unwrap_or("?").to_string();
    crash_log_append(&format!(
        "=== EXIT via exit() before any quit teardown {} thread={thread} commit={} ===\nbacktrace:\n{bt}",
        storage::iso_now(),
        BUILD_COMMIT
    ));
}

/// Append one entry to crash.log in the state dir.
pub(crate) fn crash_log_append(msg: &str) {
    append_to_log(&storage::state_dir().join("crash.log"), msg);
}

pub(crate) fn append_to_log(path: &std::path::Path, msg: &str) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(f, "{msg}");
    }
}

/// Register async-signal-safe handlers for fatal signals.
///
/// `SA_RESETHAND` asks the kernel to restore the default disposition before it
/// enters our handler, so that returning re-executes the faulting instruction
/// and the default action (terminate, core dump, proper exit status) fires. That
/// promise only holds when the *kernel* dispatches to us — and on Linux it does
/// not. WebKit's WTF signal layer (`Source/WTF/wtf/threads/Signals.cpp`)
/// initialises after this, takes SIGSEGV/SIGBUS for its wasm/JIT fault handling,
/// and saves whatever handler it found as `oldAction`. When none of its own
/// handlers claims a fault it calls `oldAction.sa_sigaction(sig, info, ctx)`
/// **directly as a function** and returns, its own handler still installed.
/// Ours then runs as a plain callee: nothing is reset, the fault re-executes,
/// and the faulting thread loops forever — one `=== CRASH: SIGSEGV ===` per
/// pass at ~6 MB/s, a half-gigabyte crash.log, and a window that "stopped
/// reacting" instead of a dead process (2026-09-05, frozen dev build, after a
/// TeX compile). So the handler restores `SIG_DFL` itself and re-raises, which
/// is correct whichever way it was reached; `SA_RESETHAND` stays as belt to
/// those braces.
///
/// `SA_ONSTACK` runs it on an alternate stack, so a stack overflow — a SIGSEGV
/// on the guard page — is logged instead of faulting again inside the handler.
/// Rust's runtime gives every `std::thread` a minimal one (a few KB, sized for
/// its own overflow message); the main thread, where GTK and WebKit's UI side
/// run and the likeliest native crasher, gets a roomier one here so the
/// unwinder below has stack to work in.
///
/// glibc's `backtrace()` is called once at install: the first call loads
/// `libgcc_s` through the dynamic loader, which mallocs, and that is the one
/// thing a crash handler must never do. Pre-loaded, `backtrace` and
/// `backtrace_symbols_fd` allocate nothing (documented in `backtrace(3)`).
#[cfg(unix)]
unsafe fn install_signal_handlers(path: &std::path::Path) {
    use std::os::unix::io::IntoRawFd;
    if let Ok(file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        CRASH_LOG_FD.store(file.into_raw_fd(), std::sync::atomic::Ordering::Relaxed);
    }
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        // Load libgcc_s now so the handler's backtrace does not dlopen it.
        let mut warm = [std::ptr::null_mut::<libc::c_void>(); 4];
        libc::backtrace(warm.as_mut_ptr(), warm.len() as libc::c_int);
        // A 64 KB alternate stack for the main thread. Leaked on purpose: it
        // must outlive every frame the process will ever run.
        let alt: &'static mut [u8] = Box::leak(vec![0u8; 64 * 1024].into_boxed_slice());
        let ss = libc::stack_t {
            ss_sp: alt.as_mut_ptr() as *mut libc::c_void,
            ss_flags: 0,
            ss_size: alt.len(),
        };
        libc::sigaltstack(&ss, std::ptr::null_mut());
    }
    let crash = signal_crash_handler as *const () as libc::sighandler_t;
    let quiet = signal_quiet_handler as *const () as libc::sighandler_t;
    let fatal = [libc::SIGSEGV, libc::SIGABRT, libc::SIGBUS, libc::SIGFPE].map(|sig| (sig, crash));
    for (sig, handler) in fatal.into_iter().chain(QUIET_FATAL.iter().map(|&(sig, _)| (sig, quiet))) {
        let mut sa: libc::sigaction = std::mem::zeroed();
        sa.sa_sigaction = handler;
        sa.sa_flags = libc::SA_SIGINFO | libc::SA_RESETHAND | libc::SA_ONSTACK;
        libc::sigaction(sig, &sa, std::ptr::null_mut());
    }
}

/// Signals whose default action ends the process without a word: no core, no
/// handler of ours, the children left running — the shape of the unexplained
/// deaths since 2026-11-05. SIGTERM/SIGINT are routed into the quit (`run`),
/// SIGKILL cannot be caught, and SIGALRM keeps its default because the crash
/// handler's `alarm(5)` guard relies on it.
#[cfg(unix)]
const QUIET_FATAL: &[(libc::c_int, &[u8])] = &[
    (libc::SIGHUP, b"SIGHUP"),
    (libc::SIGUSR1, b"SIGUSR1"),
    (libc::SIGUSR2, b"SIGUSR2"),
    (libc::SIGXCPU, b"SIGXCPU"),
    (libc::SIGXFSZ, b"SIGXFSZ"),
    (libc::SIGSYS, b"SIGSYS"),
];

/// Log who sent a [`QUIET_FATAL`] signal, then die of it as before. Same
/// shape and async-signal-safety as `signal_crash_handler`, minus the stack:
/// the sender is another process, so this thread's stack says nothing.
#[cfg(unix)]
extern "C" fn signal_quiet_handler(sig: libc::c_int, info: *mut libc::siginfo_t, _ctx: *mut libc::c_void) {
    // SAFETY: `sigaction` is async-signal-safe; the struct is fully initialised.
    unsafe {
        let mut dfl: libc::sigaction = std::mem::zeroed();
        dfl.sa_sigaction = libc::SIG_DFL;
        libc::sigaction(sig, &dfl, std::ptr::null_mut());
    }
    let fd = CRASH_LOG_FD.load(std::sync::atomic::Ordering::Relaxed);
    if fd >= 0 {
        let name = QUIET_FATAL.iter().find(|(s, _)| *s == sig).map_or(&b"SIGNAL"[..], |(_, n)| *n);
        // SAFETY: the kernel hands a valid `siginfo_t`; null-checked first.
        let (code, pid, uid) = unsafe {
            if info.is_null() {
                (0, 0, 0)
            } else {
                let (pid, uid) = siginfo_sender(&*info);
                ((*info).si_code, pid, uid)
            }
        };
        let mut buf = [0u8; 512];
        let len = format_kill_line(name, code, pid, uid, &mut buf);
        sig_write(fd, &buf[..len]);
        let len = format_crash_context(0, &mut buf);
        sig_write(fd, &buf[..len]);
    }
    // SAFETY: `raise` is async-signal-safe per POSIX.
    unsafe {
        libc::raise(sig);
    }
}

/// The sending process and its uid, as a signal's siginfo reports them.
#[cfg(all(unix, any(target_os = "linux", target_os = "android")))]
fn siginfo_sender(info: &libc::siginfo_t) -> (u32, u32) {
    // SAFETY: read only for the signals in `QUIET_FATAL`, sent by `kill`-like
    // calls whose siginfo carries the sender; a kernel-sent one reads as 0.
    unsafe { (info.si_pid().max(0) as u32, info.si_uid()) }
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "android"))))]
fn siginfo_sender(info: &libc::siginfo_t) -> (u32, u32) {
    (info.si_pid.max(0) as u32, info.si_uid)
}

/// Format `=== KILLED: <name> from pid=<n> uid=<n> code=0x… ===\n` without
/// allocating. `code` is `si_code`: 0 (`SI_USER`) for a `kill`, 0x80
/// (`SI_KERNEL`) for one the kernel raised (SIGXCPU at a CPU limit).
#[cfg(any(unix, test))]
pub fn format_kill_line(name: &[u8], code: i32, pid: u32, uid: u32, buf: &mut [u8]) -> usize {
    let mut pos = 0;
    pos = crash_push(buf, pos, b"=== KILLED: ");
    pos = crash_push(buf, pos, name);
    pos = crash_push(buf, pos, b" from pid=");
    pos = crash_push_dec(buf, pos, pid as u64, 1);
    pos = crash_push(buf, pos, b" uid=");
    pos = crash_push_dec(buf, pos, uid as u64, 1);
    pos = crash_push(buf, pos, b" code=0x");
    pos = crash_push_hex(buf, pos, code as u32 as u64, 1);
    crash_push(buf, pos, b" ===\n")
}

/// Async-signal-safe crash handler. Order matters:
///
///  1. **Restore `SIG_DFL` first.** From here on any fault inside the handler —
///     an unwinder tripping over a corrupt frame, the alternate stack running
///     out — kills the process outright instead of looping (see
///     `install_signal_handlers`). Whatever was logged by then stays logged.
///  2. Write the one-line header the tests pin down (`format_signal_line`):
///     signal, `si_code`, faulting address.
///  3. Write the context that turns a header into a lead: UTC time, program
///     counter, thread id and name (the GTK/WebKit UI thread is the process
///     name; tokio workers are `tokio-runtime-w`), the executable's path and
///     version — the offsets below only resolve against *that* binary.
///  4. Write a glibc backtrace as `module(+offset) [absolute]` lines, one per
///     frame. `alarm(5)` stands guard: should the unwinder hang on a mangled
///     stack, SIGALRM's default action ends the process with the partial trace
///     on disk rather than reproducing the hang this handler exists to end.
///  5. Re-raise, so the process dies of its own signal (and dumps core where
///     the system allows), whether the kernel or a chaining handler got us here.
///     The signal is blocked while its handler runs, so the raise is pended and
///     delivered — to `SIG_DFL` — the moment every handler on the way back
///     returns; that also covers `raise`d SIGABRT/SIGFPE, where returning would
///     resume the code that raised them.
///
/// Only `sigaction`, `write`, `clock_gettime`, `syscall(gettid)`, `open`/`read`/
/// `close`, `readlink`, `alarm`, `backtrace`, `backtrace_symbols_fd` and `raise`
/// are called — every one async-signal-safe or made so at install — and every
/// line is formatted into a stack buffer. `scripts/crash-symbolize.sh` turns
/// the trace into file:line.
#[cfg(unix)]
extern "C" fn signal_crash_handler(
    sig: libc::c_int,
    info: *mut libc::siginfo_t,
    ctx: *mut libc::c_void,
) {
    // SAFETY: `sigaction` is async-signal-safe; the struct is fully initialised.
    unsafe {
        let mut dfl: libc::sigaction = std::mem::zeroed();
        dfl.sa_sigaction = libc::SIG_DFL;
        libc::sigaction(sig, &dfl, std::ptr::null_mut());
    }
    let fd = CRASH_LOG_FD.load(std::sync::atomic::Ordering::Relaxed);
    if fd >= 0 {
        let name: &[u8] = match sig {
            libc::SIGSEGV => b"SIGSEGV",
            libc::SIGABRT => b"SIGABRT",
            libc::SIGBUS => b"SIGBUS",
            libc::SIGFPE => b"SIGFPE",
            _ => b"SIGNAL",
        };
        // SAFETY: the kernel — or a chaining handler forwarding the kernel's
        // arguments — hands a valid `siginfo_t`; null-checked before the read.
        let (code, addr) = unsafe {
            if info.is_null() {
                (0, 0)
            } else {
                ((*info).si_code, siginfo_addr(&*info))
            }
        };
        let mut buf = [0u8; 512];
        let len = format_signal_line(name, code, addr, &mut buf);
        sig_write(fd, &buf[..len]);
        let len = format_crash_context(fault_pc(ctx), &mut buf);
        sig_write(fd, &buf[..len]);
        write_crash_backtrace(fd);
        sig_write(fd, b"=== CRASH END ===\n");
    }
    // SAFETY: `raise` is async-signal-safe per POSIX.
    unsafe {
        libc::raise(sig);
    }
}

/// The faulting address a fatal signal reports. Linux's `libc` exposes it as an
/// accessor over the union; the BSD-shaped platforms as a plain field.
#[cfg(all(unix, any(target_os = "linux", target_os = "android")))]
fn siginfo_addr(info: &libc::siginfo_t) -> usize {
    // SAFETY: only read for the fault signals installed above, whose siginfo
    // carries `si_addr`; a `raise`d one reads as a meaningless but harmless value.
    unsafe { info.si_addr() as usize }
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "android"))))]
fn siginfo_addr(info: &libc::siginfo_t) -> usize {
    info.si_addr as usize
}

/// The program counter at the fault, read off the `ucontext_t` the kernel hands
/// the handler — the one address that is right even when the unwinder cannot
/// walk out of the signal frame. `0` where the register layout is not mapped.
#[cfg(all(target_os = "linux", target_env = "gnu", target_arch = "x86_64"))]
fn fault_pc(ctx: *mut libc::c_void) -> usize {
    if ctx.is_null() {
        return 0;
    }
    // SAFETY: the third handler argument is a `ucontext_t*` under `SA_SIGINFO`.
    unsafe { (*(ctx as *const libc::ucontext_t)).uc_mcontext.gregs[libc::REG_RIP as usize] as usize }
}

#[cfg(all(target_os = "linux", target_env = "gnu", target_arch = "aarch64"))]
fn fault_pc(ctx: *mut libc::c_void) -> usize {
    if ctx.is_null() {
        return 0;
    }
    // SAFETY: the third handler argument is a `ucontext_t*` under `SA_SIGINFO`.
    unsafe { (*(ctx as *const libc::ucontext_t)).uc_mcontext.pc as usize }
}

#[cfg(all(
    unix,
    not(all(
        target_os = "linux",
        target_env = "gnu",
        any(target_arch = "x86_64", target_arch = "aarch64")
    ))
))]
fn fault_pc(_ctx: *mut libc::c_void) -> usize {
    0
}

/// Format the context line under the crash header without allocating:
/// `  at <UTC> pc=0x… tid=<n> thread=<comm> exe=<path> v<version> commit=<sha>\n`.
#[cfg(unix)]
fn format_crash_context(pc: usize, buf: &mut [u8]) -> usize {
    let mut pos = 0;
    pos = crash_push(buf, pos, b"  at ");
    // SAFETY: `clock_gettime` is async-signal-safe; `ts` is a plain out-param.
    let secs = unsafe {
        let mut ts: libc::timespec = std::mem::zeroed();
        libc::clock_gettime(libc::CLOCK_REALTIME, &mut ts);
        ts.tv_sec.max(0) as u64
    };
    let (y, mo, d, h, mi, s) = storage::epoch_to_utc(secs);
    pos = crash_push_dec(buf, pos, y, 4);
    pos = crash_push(buf, pos, b"-");
    pos = crash_push_dec(buf, pos, mo, 2);
    pos = crash_push(buf, pos, b"-");
    pos = crash_push_dec(buf, pos, d, 2);
    pos = crash_push(buf, pos, b"T");
    pos = crash_push_dec(buf, pos, h, 2);
    pos = crash_push(buf, pos, b":");
    pos = crash_push_dec(buf, pos, mi, 2);
    pos = crash_push(buf, pos, b":");
    pos = crash_push_dec(buf, pos, s, 2);
    pos = crash_push(buf, pos, b"Z pc=0x");
    pos = crash_push_hex(buf, pos, pc as u64, 1);
    #[cfg(target_os = "linux")]
    {
        pos = crash_push(buf, pos, b" tid=");
        // SAFETY: raw `gettid` syscall, async-signal-safe, no arguments.
        let tid = unsafe { libc::syscall(libc::SYS_gettid) };
        pos = crash_push_dec(buf, pos, tid.max(0) as u64, 1);
        pos = crash_push(buf, pos, b" thread=");
        let mut comm = [0u8; 32];
        let n = read_small_file(c"/proc/thread-self/comm", &mut comm);
        let n = comm[..n].iter().position(|&c| c == b'\n').unwrap_or(n);
        pos = crash_push(buf, pos, &comm[..n]);
        pos = crash_push(buf, pos, b" exe=");
        let mut exe = [0u8; 256];
        // SAFETY: `readlink` is async-signal-safe; the path is NUL-terminated
        // and the buffer length is passed alongside it.
        let n = unsafe {
            libc::readlink(
                c"/proc/self/exe".as_ptr(),
                exe.as_mut_ptr() as *mut libc::c_char,
                exe.len(),
            )
        };
        pos = crash_push(buf, pos, &exe[..n.max(0) as usize]);
    }
    pos = crash_push(buf, pos, b" v");
    pos = crash_push(buf, pos, env!("CARGO_PKG_VERSION").as_bytes());
    pos = crash_push(buf, pos, b" commit=");
    pos = crash_push(buf, pos, BUILD_COMMIT.as_bytes());
    crash_push(buf, pos, b"\n")
}

/// Read up to `buf.len()` bytes of a small file with raw syscalls; returns the
/// byte count (0 on any failure).
#[cfg(target_os = "linux")]
fn read_small_file(path: &std::ffi::CStr, buf: &mut [u8]) -> usize {
    // SAFETY: `open`/`read`/`close` are async-signal-safe; the path is a
    // NUL-terminated C string and the read is bounded by `buf.len()`.
    unsafe {
        let fd = libc::open(path.as_ptr(), libc::O_RDONLY | libc::O_CLOEXEC);
        if fd < 0 {
            return 0;
        }
        let n = libc::read(fd, buf.as_mut_ptr() as *mut libc::c_void, buf.len());
        libc::close(fd);
        n.max(0) as usize
    }
}

/// Write the faulting thread's stack, one `module(+offset) [abs]` line per
/// frame, straight to `fd`. Guarded by `alarm(5)` — see `signal_crash_handler`.
/// glibc-only: `backtrace(3)` is an execinfo extension, and the loop this
/// diagnoses is a WebKitGTK one.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn write_crash_backtrace(fd: i32) {
    sig_write(
        fd,
        b"  backtrace (module+offset; scripts/crash-symbolize.sh resolves it):\n",
    );
    // SAFETY: `alarm`, `sigaction`, `backtrace` (libgcc_s pre-loaded at
    // install) and `backtrace_symbols_fd` are async-signal-safe here; the
    // frame buffer lives on this stack and outlives both calls.
    unsafe {
        let mut dfl: libc::sigaction = std::mem::zeroed();
        dfl.sa_sigaction = libc::SIG_DFL;
        libc::sigaction(libc::SIGALRM, &dfl, std::ptr::null_mut());
        libc::alarm(5);
        let mut frames = [std::ptr::null_mut::<libc::c_void>(); 96];
        let n = libc::backtrace(frames.as_mut_ptr(), frames.len() as libc::c_int);
        if n > 0 {
            libc::backtrace_symbols_fd(frames.as_ptr(), n, fd);
        }
        libc::alarm(0);
    }
}

#[cfg(all(unix, not(all(target_os = "linux", target_env = "gnu"))))]
fn write_crash_backtrace(fd: i32) {
    sig_write(fd, b"  backtrace: not available on this platform\n");
}

#[cfg(unix)]
#[inline(always)]
fn sig_write(fd: i32, buf: &[u8]) {
    // SAFETY: `write` is async-signal-safe per POSIX.
    unsafe { libc::write(fd, buf.as_ptr() as *const libc::c_void, buf.len()) };
}

/// Format `=== CRASH: <name> code=0x… addr=0x… ===\n` into `buf` without
/// allocating and return the byte length — the Unix signal handler's line.
/// `code` is `si_code` (for SIGSEGV: 1 = `SEGV_MAPERR`, 2 = `SEGV_ACCERR`),
/// `addr` is `si_addr`, the address the fault was at — `0x0` reads as a null
/// dereference, a guard-page address as a stack overflow. Compiled for tests on
/// every OS; only the Unix handler consumes it at runtime.
#[cfg(any(unix, test))]
pub fn format_signal_line(name: &[u8], code: i32, addr: usize, buf: &mut [u8]) -> usize {
    let mut pos = 0;
    pos = crash_push(buf, pos, b"=== CRASH: ");
    pos = crash_push(buf, pos, name);
    pos = crash_push(buf, pos, b" code=0x");
    pos = crash_push_hex(buf, pos, code as u32 as u64, 1);
    pos = crash_push(buf, pos, b" addr=0x");
    pos = crash_push_hex(buf, pos, addr as u64, 1);
    pos = crash_push(buf, pos, b" ===\n");
    pos
}

/// Append `bytes` to `buf` at `pos`, truncating silently; returns the new `pos`.
fn crash_push(buf: &mut [u8], pos: usize, bytes: &[u8]) -> usize {
    let n = bytes.len().min(buf.len().saturating_sub(pos));
    buf[pos..pos + n].copy_from_slice(&bytes[..n]);
    pos + n
}

/// Append `v` as upper-case hex with at least `min_digits` digits.
fn crash_push_hex(buf: &mut [u8], pos: usize, mut v: u64, min_digits: usize) -> usize {
    let mut digits = [0u8; 16];
    let mut i = 0;
    loop {
        let d = (v & 0xF) as u8;
        digits[i] = if d < 10 { b'0' + d } else { b'A' + (d - 10) };
        i += 1;
        v >>= 4;
        if (v == 0 && i >= min_digits) || i == digits.len() {
            break;
        }
    }
    let mut pos = pos;
    while i > 0 {
        i -= 1;
        pos = crash_push(buf, pos, &digits[i..i + 1]);
    }
    pos
}

/// Append `v` in decimal, zero-padded to at least `min_digits` digits.
#[cfg(any(unix, test))]
fn crash_push_dec(buf: &mut [u8], pos: usize, mut v: u64, min_digits: usize) -> usize {
    let mut digits = [0u8; 20];
    let mut i = 0;
    loop {
        digits[i] = b'0' + (v % 10) as u8;
        i += 1;
        v /= 10;
        if (v == 0 && i >= min_digits) || i == digits.len() {
            break;
        }
    }
    let mut pos = pos;
    while i > 0 {
        i -= 1;
        pos = crash_push(buf, pos, &digits[i..i + 1]);
    }
    pos
}

/// Register a Windows SEH unhandled-exception filter that appends a
/// `=== CRASH: … ===` line to crash.log — the native-fault analog of the Unix
/// signal handlers above (a Rust panic is already covered by the panic hook;
/// this catches access violations and friends that never unwind).
#[cfg(windows)]
unsafe fn install_seh_filter(path: &std::path::Path) {
    use std::os::windows::io::IntoRawHandle;
    use windows::Win32::System::Diagnostics::Debug::SetUnhandledExceptionFilter;
    if let Ok(file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        CRASH_LOG_HANDLE.store(
            file.into_raw_handle() as isize,
            std::sync::atomic::Ordering::Relaxed,
        );
    }
    // SAFETY: `crash_filter` matches the required `extern "system"` signature
    // and only performs handle writes on pre-opened state.
    unsafe {
        SetUnhandledExceptionFilter(Some(crash_filter));
    }
}

/// SEH top-level filter: write one crash line to the pre-opened handle, then
/// return `EXCEPTION_CONTINUE_SEARCH` (0) so default termination (WER, exit
/// code) proceeds — the moral equivalent of `SA_RESETHAND` on Unix. Runs on
/// the crashing thread with a possibly corrupt heap, so it formats into a
/// stack buffer via the allocation-free `format_crash_line`.
#[cfg(windows)]
unsafe extern "system" fn crash_filter(
    info: *const windows::Win32::System::Diagnostics::Debug::EXCEPTION_POINTERS,
) -> i32 {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::WriteFile;

    // SAFETY: the OS hands us a valid EXCEPTION_POINTERS for the duration of
    // the filter call; both pointers are null-checked before dereference.
    let (code, addr) = unsafe {
        if info.is_null() || (*info).ExceptionRecord.is_null() {
            (0u32, 0usize)
        } else {
            let rec = &*(*info).ExceptionRecord;
            (rec.ExceptionCode.0 as u32, rec.ExceptionAddress as usize)
        }
    };
    let handle = CRASH_LOG_HANDLE.load(std::sync::atomic::Ordering::Relaxed);
    if handle != 0 {
        let mut buf = [0u8; 64];
        let len = format_crash_line(code, addr, &mut buf);
        // SAFETY: the handle was opened at install time and is kept open for
        // the process lifetime; WriteFile on a file handle is safe here.
        unsafe {
            let _ = WriteFile(
                HANDLE(handle as *mut core::ffi::c_void),
                Some(&buf[..len]),
                None,
                None,
            );
        }
    }
    0 // EXCEPTION_CONTINUE_SEARCH
}

/// Format `=== CRASH: code=0x… addr=0x… ===\n` into `buf` without allocating
/// (an SEH filter runs on a crashing thread whose heap may be corrupt) and
/// return the byte length. Truncates silently if `buf` is too small. Compiled
/// on every OS so its unit tests run on Linux; only the Windows crash filter
/// consumes it at runtime.
pub fn format_crash_line(code: u32, addr: usize, buf: &mut [u8]) -> usize {
    let mut pos = 0;
    pos = crash_push(buf, pos, b"=== CRASH: code=0x");
    pos = crash_push_hex(buf, pos, code as u64, 8);
    pos = crash_push(buf, pos, b" addr=0x");
    pos = crash_push_hex(buf, pos, addr as u64, 1);
    pos = crash_push(buf, pos, b" ===\n");
    pos
}

#[cfg(test)]
mod tests;
