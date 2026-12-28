//! `vm_discard_failed`: only a VM project this process created and never
//! reached is removed, and nothing but that project goes. No QEMU is booted:
//! the VM folder is filled by hand, as a failed boot leaves it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use app_lib::commands::projects::{create_project_blocking, CreateProjectRequest};
use app_lib::commands::vm::vm_discard_failed_blocking;
use app_lib::schema::project::VmSpec;
use app_lib::schema::projects::ProjectEntry;
use app_lib::services::vm;

fn create(name: &str, directory: &Path, is_vm: bool) -> ProjectEntry {
    let mut req: CreateProjectRequest = serde_json::from_value(serde_json::json!({
        "name": name, "directory": directory, "skipScaffold": true, "gitType": "none",
    }))
    .unwrap();
    if is_vm {
        let spec: VmSpec = serde_json::from_value(serde_json::json!({ "enabled": true })).unwrap();
        req.vm = Some(spec);
    }
    create_project_blocking(req).unwrap()
}

/// What a boot that never reached SSH leaves in the VM folder.
fn fill_vm_dir(id: &str, console: &[u8]) -> PathBuf {
    let dir = vm::vm_dir(id);
    std::fs::create_dir_all(dir.join("seed")).unwrap();
    std::fs::write(dir.join("disk.qcow2"), b"disk").unwrap();
    std::fs::write(dir.join("serial.log"), console).unwrap();
    dir
}

fn registered(id: &str) -> bool {
    let list: HashMap<String, ()> = app_lib::storage::read_json::<Vec<ProjectEntry>>(&app_lib::storage::projects_path())
        .unwrap()
        .into_iter()
        .map(|p| (p.id, ()))
        .collect();
    list.contains_key(id)
}

#[test]
fn a_just_created_vm_that_never_answered_is_removed_alone() {
    crate::isolated_state_dir();
    let kept = create("kept vm", Path::new(""), true);
    let kept_dir = fill_vm_dir(&kept.id, b"other");
    let entry = create("failed vm", Path::new(""), true);
    let mut console = vec![b'a'; 100 * 1024];
    console.extend_from_slice(b"the end");
    let dir = fill_vm_dir(&entry.id, &console);
    let state = PathBuf::from(entry.directory().unwrap());
    let home = app_lib::services::agent_home::scope_home(Some(&entry.id));
    std::fs::create_dir_all(&home).unwrap();
    assert!(state.join("project.json").is_file());

    assert_eq!(vm_discard_failed_blocking(&entry.id), Ok(true));
    assert!(!registered(&entry.id));
    assert!(!dir.exists() && !state.exists() && !home.exists());
    assert!(registered(&kept.id) && kept_dir.join("disk.qcow2").is_file());

    let log = vm::vm_root().join(vm::LAST_FAILED_BOOT_LOG);
    let tail = std::fs::read(&log).unwrap();
    assert_eq!(tail.len(), 64 * 1024);
    assert!(tail.ends_with(b"the end"));
    vm::sweep_orphans();
    assert!(log.is_file(), "the start-up sweep leaves the kept log");

    // Gone: a second call has nothing to say yes to.
    assert_eq!(vm_discard_failed_blocking(&entry.id), Ok(false));
}

#[test]
fn a_vm_that_answered_is_kept() {
    crate::isolated_state_dir();
    for evidence in ["marked", "reached", "known_hosts"] {
        let entry = create(&format!("answered {evidence}"), Path::new(""), true);
        let dir = fill_vm_dir(&entry.id, b"console");
        match evidence {
            "marked" => vm::mark_reached(&entry.id),
            // As another process on this state dir leaves it.
            file => std::fs::write(dir.join(file), b"").unwrap(),
        }
        assert_eq!(vm_discard_failed_blocking(&entry.id), Ok(false), "{evidence}");
        assert!(registered(&entry.id) && dir.join("disk.qcow2").is_file(), "{evidence}");
        if evidence == "marked" {
            assert!(dir.join("reached").is_file(), "the other process on this state dir reads it");
        }
    }
}

/// A failure keeps the project listed, so its disk is never left unseen, and a
/// second call finishes.
#[cfg(unix)]
#[test]
fn a_disk_that_cannot_be_removed_keeps_the_project_listed() {
    use std::os::unix::fs::PermissionsExt;
    crate::isolated_state_dir();
    let entry = create("stuck vm", Path::new(""), true);
    // No console output: the tests share the one kept log, and another reads it.
    let dir = fill_vm_dir(&entry.id, b"");
    let seed = dir.join("seed");
    std::fs::write(seed.join("user-data"), b"x").unwrap();
    let mode = |m| std::fs::set_permissions(&seed, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o500);
    if std::fs::write(seed.join("probe"), b"").is_ok() {
        return; // root: no permission stops it
    }
    let stuck = vm_discard_failed_blocking(&entry.id);
    mode(0o700);
    assert!(stuck.is_err());
    assert!(registered(&entry.id));
    assert_eq!(vm_discard_failed_blocking(&entry.id), Ok(true));
    assert!(!registered(&entry.id) && !dir.exists());
}

#[test]
fn unknown_and_non_vm_projects_are_left_alone() {
    crate::isolated_state_dir();
    let tmp = tempfile::tempdir().unwrap();
    let local = create("local, not a vm", &tmp.path().join("local"), false);
    let folder = PathBuf::from(local.directory().unwrap());
    let stray = fill_vm_dir(&local.id, b"console");
    assert_eq!(vm_discard_failed_blocking(&local.id), Ok(false));
    assert!(registered(&local.id) && folder.is_dir() && stray.is_dir());

    // A VM folder this process never created a project for (an older run's).
    let old = fill_vm_dir("11111111-2222-4333-8444-555555555555", b"console");
    assert_eq!(vm_discard_failed_blocking("11111111-2222-4333-8444-555555555555"), Ok(false));
    assert!(old.join("disk.qcow2").is_file());

    assert!(vm_discard_failed_blocking("../images").is_err());
    assert!(vm_discard_failed_blocking("").is_err());
}
