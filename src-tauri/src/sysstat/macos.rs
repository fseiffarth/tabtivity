//! The macOS backend of `sysstat`: libproc, sysctl and the mach host calls.

use super::mac_proc::{charged_kib, is_own_web_helper, task_state, CmdlineCache};
use app_core::sync::LockExt;
use std::collections::{HashMap, HashSet};

/// Ticks per second for [`proc_ticks`], which answers nanoseconds.
pub fn clk_tck() -> u64 {
    1_000_000_000
}

/// Fill a `proc_taskinfo` for `pid` (CPU time + RSS). `None` if the process is
/// gone or the call did not write a full struct.
fn task_info(pid: u32) -> Option<libc::proc_taskinfo> {
    // SAFETY: `proc_pidinfo` writes at most `size` bytes into `info`, which is
    // a zero-initialized, correctly-sized `proc_taskinfo`. We pass its real
    // size and accept the result only when the kernel wrote the whole struct,
    // so we never read uninitialized fields.
    unsafe {
        let mut info: libc::proc_taskinfo = std::mem::zeroed();
        let size = std::mem::size_of::<libc::proc_taskinfo>() as libc::c_int;
        let ret = libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTASKINFO,
            0,
            &mut info as *mut _ as *mut libc::c_void,
            size,
        );
        if ret == size {
            Some(info)
        } else {
            None
        }
    }
}

/// Fill a `proc_bsdinfo` for `pid` (used for the parent pid). Same contract as
/// [`task_info`].
fn bsd_info(pid: u32) -> Option<libc::proc_bsdinfo> {
    // SAFETY: identical contract to `task_info` but for the BSD-info flavor:
    // `info` is zero-initialized and correctly sized, and a short/failed write
    // (ret != size) is rejected before any field is read.
    unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        let ret = libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTBSDINFO,
            0,
            &mut info as *mut _ as *mut libc::c_void,
            size,
        );
        if ret == size {
            Some(info)
        } else {
            None
        }
    }
}

/// The fields any user may read of any process (`PROC_PIDT_SHORTBSDINFO` is
/// the flavor `proc_pidinfo` does not restrict to the caller's own).
fn short_info(pid: u32) -> Option<libc::proc_bsdshortinfo> {
    // SAFETY: identical contract to `task_info`: a zeroed struct of plain
    // integers, its exact size, and a short write is rejected.
    unsafe {
        let mut info: libc::proc_bsdshortinfo = std::mem::zeroed();
        let size = std::mem::size_of::<libc::proc_bsdshortinfo>() as libc::c_int;
        let ret = libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDT_SHORTBSDINFO,
            0,
            &mut info as *mut _ as *mut libc::c_void,
            size,
        );
        (ret == size).then_some(info)
    }
}

/// Total user + system CPU time for `pid`, in nanoseconds (the macOS "tick").
pub fn proc_ticks(pid: u32) -> Option<u64> {
    cpu_ns(&task_info(pid)?)
}

/// A task's CPU time in nanoseconds. The kernel fills `pti_total_*` in Mach
/// absolute time units (`recount_task_times`), which only Intel counts in ns.
fn cpu_ns(info: &libc::proc_taskinfo) -> Option<u64> {
    static TIMEBASE: std::sync::OnceLock<(u32, u32)> = std::sync::OnceLock::new();
    let timebase = *TIMEBASE.get_or_init(|| {
        let mut info = MachTimebaseInfo { numer: 0, denom: 0 };
        // SAFETY: `info` is the two-`u32` struct the call fills.
        let status = unsafe { mach_timebase_info(&mut info) };
        if status == 0 { (info.numer, info.denom) } else { (0, 0) }
    });
    super::mach::ticks_to_ns(info.pti_total_user.wrapping_add(info.pti_total_system), timebase)
}

/// The memory charged to `pid`, in KiB (see [`super::mac_proc::charged_kib`]).
pub fn rss_kib(pid: u32) -> Option<u64> {
    let info = task_info(pid)?;
    Some(charged_kib(footprint(pid), info.pti_resident_size))
}

/// `ri_phys_footprint` in bytes.
fn footprint(pid: u32) -> Option<u64> {
    rusage(pid).map(|info| info.ri_phys_footprint)
}

/// Parent pid for `pid`, another user's too: a walk that stops at a `sudo`
/// or `login` would lose everything below it.
pub fn ppid(pid: u32) -> Option<u32> {
    Some(short_info(pid)?.pbsi_ppid)
}

/// Start time in microseconds since the epoch, via the BSD-info flavor.
pub fn process_start(pid: u32) -> Option<u64> {
    let info = bsd_info(pid)?;
    Some(info.pbi_start_tvsec.saturating_mul(1_000_000).saturating_add(info.pbi_start_tvusec))
}

/// The kernel's short process name via the BSD-info flavor (`pbi_comm`).
pub fn comm(pid: u32) -> Option<String> {
    Some(super::decode_ansi_nul(&bsd_info(pid)?.pbi_comm))
}

/// Command line via `sysctl KERN_PROCARGS2`, the one documented read of
/// another process's argv on macOS. Readable for the caller's own processes
/// (which is all the process-tree walk ever asks about); a foreign pid
/// answers `EPERM` and so `None`.
pub fn cmdline(pid: u32) -> Option<String> {
    super::parse_procargs2(&procargs2_raw(pid)?)
}

/// The whole `KERN_PROCARGS2` buffer (argv and environment) for `pid`.
pub fn procargs2_raw(pid: u32) -> Option<Vec<u8>> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as libc::c_int];
    let mut size: libc::size_t = 0;
    // SAFETY: a null buffer with `size` 0 asks only for the required length;
    // the second call is bounded by the buffer we sized to that answer, and
    // `size` is updated to what was actually written.
    unsafe {
        if libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
            0,
        ) != 0
            || size == 0
        {
            return None;
        }
        let mut buf = vec![0u8; size];
        if libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as libc::c_uint,
            buf.as_mut_ptr() as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        ) != 0
        {
            return None;
        }
        buf.truncate(size);
        Some(buf)
    }
}

/// `proc_pid_rusage(RUSAGE_INFO_V0)`, the caller's own processes only.
fn rusage(pid: u32) -> Option<libc::rusage_info_v0> {
    // SAFETY: `info` is a zero-initialized `rusage_info_v0`, the layout the
    // `RUSAGE_INFO_V0` flavor writes; a non-zero return means nothing was
    // written and the value is discarded.
    unsafe {
        let mut info: libc::rusage_info_v0 = std::mem::zeroed();
        let ret = libc::proc_pid_rusage(
            pid as libc::c_int,
            libc::RUSAGE_INFO_V0,
            &mut info as *mut libc::rusage_info_v0 as *mut libc::rusage_info_t,
        );
        (ret == 0).then_some(info)
    }
}

/// Resident set + physical footprint, for [`super::process_memory`].
pub fn memory_breakdown(pid: u32) -> Option<super::RssBreakdown> {
    let info = rusage(pid)?;
    let rss = info.ri_resident_size / 1024;
    let anon = (info.ri_phys_footprint / 1024).min(rss);
    Some(super::RssBreakdown {
        rss_kib: rss,
        anon_kib: anon,
        file_kib: rss - anon,
        shmem_kib: 0,
    })
}

/// See [`super::webview_helper_pids`]. The responsibility call is private
/// libsystem API, so it is looked up, not linked.
pub fn webview_helper_pids() -> Option<Vec<u32>> {
    type Responsible = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;
    /// `<dlfcn.h>`'s `RTLD_DEFAULT`, which `libc` does not expose for Apple.
    const RTLD_DEFAULT: isize = -2;
    static LOOKUP: std::sync::OnceLock<Option<Responsible>> = std::sync::OnceLock::new();
    let responsible = (*LOOKUP.get_or_init(|| {
        // SAFETY: a NUL-terminated name; a non-null answer is that symbol,
        // whose C signature is `pid_t f(pid_t)`.
        unsafe {
            let sym = libc::dlsym(
                RTLD_DEFAULT as *mut libc::c_void,
                c"responsibility_get_pid_responsible_for_pid".as_ptr(),
            );
            (!sym.is_null()).then(|| std::mem::transmute::<*mut libc::c_void, Responsible>(sym))
        }
    }))?;
    let own = std::process::id();
    let helpers = all_pids().into_iter().filter(|&pid| {
        // `pbsi_comm` holds 16 bytes: exactly "com.apple.WebKit".
        if !short_info(pid).is_some_and(|s| super::decode_ansi_nul(&s.pbsi_comm) == "com.apple.WebKit") {
            return false;
        }
        // SAFETY: takes a pid by value; an unknown one answers -1.
        let by = unsafe { responsible(pid as libc::pid_t) };
        pid_path(pid).is_some_and(|path| is_own_web_helper(&path, by, own))
    });
    Some(helpers.collect())
}

/// The executable `pid` runs (`proc_pidpath`).
fn pid_path(pid: u32) -> Option<String> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: `buf` is writable for exactly the length passed.
    let len = unsafe { libc::proc_pidpath(pid as libc::c_int, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if len <= 0 {
        return None;
    }
    buf.truncate(len as usize);
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// pid → ppid for every live process: enumerate all pids with
/// `proc_listallpids`, then resolve each parent via [`ppid`].
pub fn parent_map() -> HashMap<u32, u32> {
    let mut parent: HashMap<u32, u32> = HashMap::new();
    for pid in all_pids() {
        if let Some(pp) = ppid(pid) {
            parent.insert(pid, pp);
        }
    }
    parent
}

/// All live pids via `proc_listallpids`. Empty vec on failure.
///
/// `proc_listallpids` returns a *count* of pids (it divides the kernel's
/// byte count by `sizeof(pid_t)`): with a null buffer it reports how many
/// pids exist, and with a real buffer it reports how many it filled in.
fn all_pids() -> Vec<u32> {
    // SAFETY: the first call passes a null buffer / zero size, so the kernel
    // only reports the pid count and writes nothing. We then size a buffer to
    // that count plus slack (covering processes spawned between the two
    // calls), pass its length in *bytes*, and use the returned pid count to
    // bound how many entries we read back — never more than we allocated.
    unsafe {
        let count = libc::proc_listallpids(std::ptr::null_mut(), 0);
        if count <= 0 {
            return Vec::new();
        }
        let cap = count as usize + 64;
        let mut pids = vec![0i32; cap];
        let filled = libc::proc_listallpids(
            pids.as_mut_ptr() as *mut libc::c_void,
            (cap * std::mem::size_of::<i32>()) as libc::c_int,
        );
        if filled <= 0 {
            return Vec::new();
        }
        pids.truncate(filled as usize);
        pids.into_iter()
            .filter(|&p| p > 0)
            .map(|p| p as u32)
            .collect()
    }
}

// ── whole-system snapshot (mach host FFI) ───────────────────────────────
//
// The mach calls the `libc` crate lacks or deprecates (for `mach2`) are
// declared here; all live in the always-linked libSystem.

/// `struct mach_timebase_info`.
#[repr(C)]
struct MachTimebaseInfo {
    numer: u32,
    denom: u32,
}

extern "C" {
    fn mach_host_self() -> u32;
    fn host_page_size(host: u32, page_size: *mut usize) -> i32;
    fn host_processor_info(
        host: u32,
        flavor: i32,
        out_processor_count: *mut u32,
        out_processor_info: *mut *mut u32,
        out_processor_info_count: *mut u32,
    ) -> i32;
    fn mach_timebase_info(info: *mut MachTimebaseInfo) -> i32;
    fn vm_deallocate(task: u32, address: usize, size: usize) -> i32;
    static mach_task_self_: u32;
}

/// The host port, asked for once: every `mach_host_self` call adds another
/// reference to it.
fn host_port() -> u32 {
    static HOST: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    // SAFETY: takes nothing and returns a port name.
    *HOST.get_or_init(|| unsafe { mach_host_self() })
}

/// `PROCESSOR_CPU_LOAD_INFO`.
const CPU_LOAD_INFO: i32 = 2;
/// sysctl MIB names (numeric so no reliance on libc exposing each const).
const CTL_KERN: i32 = 1;
const KERN_BOOTTIME: i32 = 21;
const CTL_VM: i32 = 2;
const VM_SWAPUSAGE: i32 = 5;
const CTL_HW: i32 = 6;
const HW_MEMSIZE: i32 = 24;

/// Generic fixed-size sysctl read. `None` when the kernel rejects the MIB
/// or writes a different size than expected.
fn sysctl_read<T>(mib: &mut [i32]) -> Option<T> {
    // SAFETY: every T used here is a plain-old-data sysctl out-struct
    // (u64 / libc::timeval / libc::xsw_usage), for which an all-zero bit
    // pattern is a valid value; sysctl writes at most `len` bytes into it
    // and updates `len`, and the result is used only when the kernel
    // reported writing the full struct.
    unsafe {
        let mut out: T = std::mem::zeroed();
        let mut len = std::mem::size_of::<T>();
        let rc = libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as u32,
            &mut out as *mut T as *mut libc::c_void,
            &mut len,
            std::ptr::null_mut(),
            0,
        );
        (rc == 0 && len == std::mem::size_of::<T>()).then_some(out)
    }
}

/// Per-core cumulative CPU times in nanoseconds, via `host_processor_info`.
/// Failure degrades to an empty per-core list. The raw tick decode is the
/// pure, unit-tested [`super::parse_host_processor_ticks`].
fn per_core_times(ns_per_tick: u64) -> Vec<super::CpuTimes> {
    let mut cpu_count: u32 = 0;
    let mut info: *mut u32 = std::ptr::null_mut();
    let mut info_count: u32 = 0;
    // SAFETY: all three out-params are valid; on KERN_SUCCESS the kernel
    // vm_allocates `info` (info_count u32s), which we copy out of and then
    // vm_deallocate exactly once with the byte size it reported.
    unsafe {
        let rc = host_processor_info(
            host_port(),
            CPU_LOAD_INFO,
            &mut cpu_count,
            &mut info,
            &mut info_count,
        );
        if rc != 0 || info.is_null() {
            return Vec::new();
        }
        let ticks = std::slice::from_raw_parts(info, info_count as usize).to_vec();
        let _ = vm_deallocate(
            mach_task_self_,
            info as usize,
            info_count as usize * std::mem::size_of::<u32>(),
        );
        super::parse_host_processor_ticks(&ticks, ns_per_tick)
    }
}

/// `(mem_total, mem_available, swap_total, swap_free)` in KiB, from
/// `sysctl hw.memsize` + the mach VM statistics + `sysctl vm.swapusage`.
fn memory_kib() -> (u64, Option<u64>, u64, u64) {
    let mem_total_kib = sysctl_read::<u64>(&mut [CTL_HW, HW_MEMSIZE])
        .map(|bytes| bytes / 1024)
        .unwrap_or(0);
    let mut page_bytes: usize = 0;
    // SAFETY: the call writes one `vm_size_t` into `page_bytes`.
    let page_status = unsafe { host_page_size(host_port(), &mut page_bytes) };
    let page_kib = if page_status == 0 { page_bytes as u64 / 1024 } else { 0 };
    // The whole struct: the kernel refuses (KERN_FAILURE) a count below the
    // first revision's, and shortens a longer one to what it knows.
    let mut count = libc::HOST_VM_INFO64_COUNT;
    // SAFETY: `vm_statistics64` is plain integers, so zeroed is valid, and
    // `count` is its exact size in integer_t units: no write past it.
    let (status, stat) = unsafe {
        let mut stat: libc::vm_statistics64 = std::mem::zeroed();
        let info = &mut stat as *mut libc::vm_statistics64 as *mut i32;
        (libc::host_statistics64(host_port(), libc::HOST_VM_INFO64, info, &mut count), stat)
    };
    let pages = super::mach::Pages {
        internal: stat.internal_page_count,
        purgeable: stat.purgeable_count,
        wired: stat.wire_count,
        compressor: stat.compressor_page_count,
    };
    let mem_available_kib = (page_kib > 0)
        .then(|| super::mach::available_kib(status, pages, page_kib, mem_total_kib))
        .flatten();

    let (swap_total_kib, swap_free_kib) =
        sysctl_read::<libc::xsw_usage>(&mut [CTL_VM, VM_SWAPUSAGE])
            .map(|xsw| (xsw.xsu_total / 1024, xsw.xsu_avail / 1024))
            .unwrap_or((0, 0));

    (
        mem_total_kib,
        mem_available_kib,
        swap_total_kib,
        swap_free_kib,
    )
}

fn load_avg() -> [f64; 3] {
    let mut load_avg = [0.0f64; 3];
    // SAFETY: getloadavg writes at most 3 doubles into the array.
    unsafe {
        let _ = libc::getloadavg(load_avg.as_mut_ptr(), 3);
    }
    load_avg
}

/// Aggregate-only sample (see [`super::MachineLoad`]): the host CPU tick
/// counters, memory and load average, and none of the libproc walk. CPU
/// counters are nanoseconds, exactly as in the whole snapshot.
pub fn machine_load() -> super::MachineLoad {
    // SAFETY: sysconf takes no pointers.
    let clk = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    let ns_per_tick = if clk > 0 {
        1_000_000_000 / clk as u64
    } else {
        10_000_000
    };
    let per_core = per_core_times(ns_per_tick);
    let (mem_total_kib, mem_available_kib, swap_total_kib, swap_free_kib) = memory_kib();

    super::MachineLoad {
        supported: true,
        num_cores: per_core.len() as u32,
        cpu: super::CpuTimes {
            busy: per_core.iter().map(|c| c.busy).sum(),
            total: per_core.iter().map(|c| c.total).sum(),
        },
        mem_total_kib,
        mem_available_kib,
        swap_total_kib,
        swap_free_kib,
        load_avg: load_avg(),
        cpu_temp_c: None, // no cheap CPU thermal read on this backend
        mem_temp_c: None, // nor a DIMM one
    }
}

/// Whole-system sample via mach/sysctl/libproc. All CPU counters are in
/// nanoseconds to match `proc_ticks`/`clk_tck` (1e9) — the frontend
/// divides per-process by machine deltas, so the units MUST agree; the
/// host tick counters are converted via `1e9 / _SC_CLK_TCK`.
///
/// Unprivileged `proc_pidinfo` reads usage for the caller's own processes
/// only; other users' are listed as `unreadable`, by their short info.
pub fn system_snapshot() -> super::SystemSnapshot {
    use super::{ProcSample, SystemSnapshot};

    // SAFETY: sysconf takes no pointers.
    let clk = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    let ns_per_tick = if clk > 0 {
        1_000_000_000 / clk as u64
    } else {
        10_000_000
    };

    let per_core = per_core_times(ns_per_tick);
    let cpu = super::CpuTimes {
        busy: per_core.iter().map(|c| c.busy).sum(),
        total: per_core.iter().map(|c| c.total).sum(),
    };

    let (mem_total_kib, mem_available_kib, swap_total_kib, swap_free_kib) = memory_kib();
    let load_avg = load_avg();

    let uptime_secs = sysctl_read::<libc::timeval>(&mut [CTL_KERN, KERN_BOOTTIME])
        .map(|boot| {
            let now = crate::clock::now_secs() as i64;
            (now - boot.tv_sec).max(0) as f64
        })
        .unwrap_or(0.0);

    let mut processes = Vec::new();
    let mut live = HashSet::new();
    static CMDLINES: std::sync::Mutex<Option<CmdlineCache>> = std::sync::Mutex::new(None);
    let mut cmdlines = CMDLINES.lock_ok();
    let cmdlines = cmdlines.get_or_insert_with(Default::default);
    let now = std::time::Instant::now();
    for pid in all_pids() {
        let own = task_info(pid)
            .and_then(|task| Some((bsd_info(pid)?, cpu_ns(&task)?, task)));
        let Some((bsd, cpu_jiffies, task)) = own else {
            let Some(short) = short_info(pid) else {
                continue;
            };
            let comm = super::decode_ansi_nul(&short.pbsi_comm);
            processes.push(ProcSample {
                pid,
                ppid: short.pbsi_ppid,
                cmdline: format!("[{comm}]"),
                comm,
                state: task_state(short.pbsi_status, None),
                unreadable: true,
                ..Default::default()
            });
            continue;
        };
        let comm = super::decode_ansi_nul(&bsd.pbi_comm);
        let start = bsd.pbi_start_tvsec.saturating_mul(1_000_000).saturating_add(bsd.pbi_start_tvusec);
        live.insert(pid);
        let line = cmdlines.get((pid, start, &comm), now, || cmdline(pid));
        processes.push(ProcSample {
            pid,
            ppid: bsd.pbi_ppid,
            cmdline: line.unwrap_or_else(|| format!("[{comm}]")),
            comm,
            state: task_state(bsd.pbi_status, Some(task.pti_numrunning)),
            rss_kib: charged_kib(footprint(pid), task.pti_resident_size),
            cpu_jiffies,
            threads: task.pti_threadnum.max(0) as u32,
            // Owner name isn't resolved: the pane then hides the per-user
            // section, which would count unreadable processes as idle.
            user: String::new(),
            unreadable: false,
        });
    }
    cmdlines.retain(&live);

    SystemSnapshot {
        supported: true,
        clk_tck: clk_tck(), // 1e9 — everything above is in ns
        num_cores: per_core.len() as u32,
        cpu,
        per_core,
        mem_total_kib,
        mem_available_kib,
        swap_total_kib,
        swap_free_kib,
        load_avg,
        uptime_secs,
        processes,
        gpus: Vec::new(), // filled by `system_snapshot()`, not by this backend
        gpu_procs: Vec::new(),
        cpu_temp_c: None,     // no cheap CPU thermal read on this backend
        mem_temp_c: None,     // nor a memory thermal read
        sessions: Vec::new(), // remote-only (the pane's "Logged in" panel)
        careful: false,       // a local sample: this machine is the user's own
    }
}
