//! The kernel's own word on memory pressure, where it has one to add to the
//! free-memory figure.

use serde::Serialize;

/// Present on macOS only, where little free memory is the ordinary state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct MemPressure {
    /// 1 normal, 2 warn, 4 critical; `None` when it could not be read.
    pub level: Option<u32>,
}

/// `None` on every other OS.
#[cfg(not(target_os = "macos"))]
pub fn memory_pressure() -> Option<MemPressure> {
    None
}

#[cfg(target_os = "macos")]
pub fn memory_pressure() -> Option<MemPressure> {
    let mut value: libc::c_int = 0;
    let mut len = std::mem::size_of::<libc::c_int>();
    // SAFETY: a NUL-terminated name, and `len` is the size of `value`, which
    // the call does not write past.
    let rc = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&mut value as *mut libc::c_int).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    Some(MemPressure { level: super::mach::pressure_level(rc, len, value) })
}
