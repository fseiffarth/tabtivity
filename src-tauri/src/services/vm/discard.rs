//! Which VM project may be thrown away because it never worked, and the boot
//! log that outlives it (`commands::vm::vm_discard_failed`).
//!
//! A VM's overlay is the only copy of its files, so the answer fails safe: only
//! a project **this process** created and whose guest never answered over SSH.
//! That is an in-memory set (a restart empties it), checked again against what
//! the VM's folder says, which the other process on this state dir writes too.

use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use app_core::sync::LockExt;

/// Under [`super::vm_root`], beside the per-project folders: the console tail
/// of the last boot that failed. A file, so `sweep_orphans` skips it.
pub const LAST_FAILED_BOOT_LOG: &str = "last-failed-boot.log";
const LOG_TAIL: u64 = 64 * 1024;
/// In the VM folder once its sshd has answered.
const REACHED: &str = "reached";

static FRESH: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn is_fresh(project_id: &str) -> bool {
    FRESH.lock_ok().as_ref().is_some_and(|set| set.contains(project_id))
}

fn forget(project_id: &str) {
    if let Some(set) = FRESH.lock_ok().as_mut() {
        set.remove(project_id);
    }
}

/// Creation wrote this VM project's registry entry.
pub fn mark_created(project_id: &str) {
    FRESH.lock_ok().get_or_insert_with(HashSet::new).insert(project_id.to_string());
}

/// The guest answered: from here its disk may hold the user's files.
pub fn mark_reached(project_id: &str) {
    forget(project_id);
    let dir = super::vm_dir(project_id);
    if dir.is_dir() {
        if let Err(e) = std::fs::write(dir.join(REACHED), b"") {
            eprintln!("vm: could not mark '{project_id}' as reached: {e}");
        }
    }
}

/// `known_hosts` counts too: ssh writes it only once something answered.
fn was_reached(dir: &Path) -> bool {
    [REACHED, "known_hosts"].iter().any(|name| dir.join(name).exists())
}

/// Copy the tail of the VM's `serial.log` to [`LAST_FAILED_BOOT_LOG`], over the
/// previous one. `None` when there is no console output to keep.
fn keep_boot_log(project_id: &str) -> Option<PathBuf> {
    let mut log = std::fs::File::open(super::vm_dir(project_id).join("serial.log")).ok()?;
    let len = log.metadata().ok()?.len();
    log.seek(SeekFrom::Start(len.saturating_sub(LOG_TAIL))).ok()?;
    let mut tail = Vec::new();
    log.take(LOG_TAIL).read_to_end(&mut tail).ok()?;
    if tail.is_empty() {
        return None;
    }
    let kept = super::vm_root().join(LAST_FAILED_BOOT_LOG);
    crate::services::mobile_control::store::write_bytes_atomic(&kept, &tail, 0o600).ok()?;
    Some(kept)
}

/// A readiness failure with the path of a console log that will still be there:
/// the kept copy for a project that may be discarded, else the VM's own.
pub(super) fn boot_error(project_id: &str, error: String) -> String {
    let serial = super::vm_dir(project_id).join("serial.log");
    let log = if is_fresh(project_id) {
        keep_boot_log(project_id)
    } else {
        serial.is_file().then_some(serial)
    };
    match log {
        Some(path) => format!("{error} (console log: {})", path.display()),
        None => error,
    }
}

/// Run `remove` for a VM project that was just created and never became
/// reachable; `Ok(false)`, with nothing touched, for any other. The boot lock
/// is held throughout, so no boot can start on a disk being removed, and so is
/// the VM's lease, so the other process cannot start one either.
pub fn discard_failed(
    project_id: &str,
    remove: impl FnOnce() -> Result<bool, String>,
) -> Result<bool, String> {
    let lock = super::boot_lock_for(project_id);
    let _guard = lock.lock_ok();
    let dir = super::vm_dir(project_id);
    if !is_fresh(project_id) || was_reached(&dir) {
        return Ok(false);
    }
    // Before the lease is taken: `shutdown` takes it itself (and leaves a VM
    // another process runs alone, which the next line then sees).
    super::shutdown(project_id);
    let Some(_free) = crate::services::process_lease::free_to_tear_down(&super::lease_key(&dir)) else {
        return Ok(false);
    };
    // Again, now that no other process can boot it: one may have since.
    if was_reached(&dir) {
        return Ok(false);
    }
    keep_boot_log(project_id);
    let removed = remove()?;
    if removed {
        forget(project_id);
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    /// No test can boot a guest, so this reads the source: every way out of
    /// `ensure_booted` with a running VM ends its being discardable.
    #[test]
    fn every_successful_boot_is_marked_as_reached() {
        let source = include_str!("../vm.rs");
        let start = source.find("pub fn ensure_booted(").unwrap();
        let body = &source[start..start + source[start..].find("\n}").unwrap()];
        let successes: Vec<&str> = body.split("Ok(runtime)").collect();
        assert_eq!(successes.len(), 3, "a new successful exit needs its own mark");
        for before in &successes[..2] {
            assert!(before.trim_end().trim_end_matches("return").trim_end().ends_with("mark_reached(project_id);"));
        }
    }
}
