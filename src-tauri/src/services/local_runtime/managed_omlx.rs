//! One managed oMLX instance per desktop profile. Its identity is minted
//! here, never from a saved connection, a port or a renderer-provided id.
//! The marker contains only an opaque runtime id. Updates retain the model
//! store, and the installer and model downloader cannot write the marker.

use super::{fresh_id, id_ok, install::omlx, INVALID_RECORD};
use crate::storage;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

#[derive(Debug)]
pub struct Instance {
    state: PathBuf,
    dir: PathBuf,
    id: String,
}

impl Instance {
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn dir(&self) -> &Path {
        &self.dir
    }
    pub fn state_dir(&self) -> &Path {
        &self.state
    }
}

fn invalid() -> String {
    INVALID_RECORD.to_string()
}

/// Never follow a link when looking up an existing managed directory.
fn directory(dir: &Path, create: bool) -> Result<bool, String> {
    if create {
        crate::services::agent_home::create_private_dir(dir).map_err(|_| invalid())?;
    }
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() => Ok(true),
        Err(e) if !create && e.kind() == ErrorKind::NotFound => Ok(false),
        _ => Err(invalid()),
    }
}

/// The identity file: its id, `None` when it is absent or a plain file that
/// holds no id. A link or a folder in its place is refused, never followed.
fn read_marker(marker: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(marker) {
        Ok(meta) if meta.is_file() => {
            let text = if meta.len() <= 35 { fs::read(marker).map_err(|_| invalid())? } else { Vec::new() };
            Ok(String::from_utf8(text).ok().filter(|id| id_ok(id)))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        _ => Err(invalid()),
    }
}

/// The one instance folder below `root`, when its identity file was lost.
fn only_instance(root: &Path) -> Option<String> {
    let mut ids = fs::read_dir(root)
        .ok()?
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| id_ok(name));
    let id = ids.next()?;
    ids.next().is_none().then_some(id)
}

/// Write an identity where there is none, or a damaged one, and read back
/// what landed. The folder that is already there keeps its id, so its models
/// are found again.
fn mint(root: &Path, marker: &Path) -> Result<String, String> {
    let id = match only_instance(root) {
        Some(id) => id,
        None => fresh_id(&[])?,
    };
    // A concurrent install can win the race: its id is the one read back.
    if !storage::create_private_atomic(marker, id.as_bytes()).map_err(|_| invalid())? && read_marker(marker)?.is_none() {
        storage::write_private_atomic(marker, id.as_bytes()).map_err(|_| invalid())?;
    }
    read_marker(marker)?.ok_or_else(invalid)
}

fn resolve(state: &Path, create: bool) -> Result<Option<Instance>, String> {
    let runtimes = state.join("local-runtimes");
    let root = runtimes.join("managed-omlx");
    if !directory(&runtimes, create)? || !directory(&root, create)? {
        return Ok(None);
    }
    let marker = root.join("instance-id");
    let id = match read_marker(&marker)? {
        Some(id) => id,
        None if create => mint(&root, &marker)?,
        None => return Ok(None),
    };
    // External runtimes have a different provenance, even if a settings
    // import or edit reuses this id. Never share a key or process slot.
    let settings = state.join("settings.json");
    if settings.try_exists().map_err(|_| invalid())? {
        let saved: crate::schema::Settings = storage::read_json(&settings).map_err(|_| invalid())?;
        if saved
            .local_runtimes
            .iter()
            .flatten()
            .any(|e| e.id() == Some(id.as_str()))
        {
            return Err(invalid());
        }
    }
    let dir = root.join(&id);
    if !directory(&dir, create)? {
        return Ok(None);
    }
    Ok(Some(Instance {
        state: state.into(),
        dir,
        id,
    }))
}

pub fn create_in(state: &Path) -> Result<Instance, String> {
    resolve(state, true)?.ok_or_else(invalid)
}

pub fn existing_in(state: &Path) -> Result<Option<Instance>, String> {
    resolve(state, false)
}

pub fn running(instance: &Instance) -> bool {
    omlx::running(instance)
}

/// Whether a process with this pid exists. Where that is not asked, yes.
fn pid_exists(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid) = i32::try_from(pid) else { return false };
        // SAFETY: signal 0 only tests for the process.
        pid <= 0
            || unsafe { libc::kill(pid, 0) } == 0
            || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        true
    }
}

/// A folder of this run, `<prefix><app pid>-<random>`, for this user only and
/// removed on drop. An app that was killed drops nothing, so those of a
/// process that is gone are removed first: a server's home holds its key and
/// prompt state, a download a whole model.
pub(super) fn run_dir_in(parent: &Path, prefix: &str) -> std::io::Result<tempfile::TempDir> {
    for entry in fs::read_dir(parent)?.flatten() {
        let name = entry.file_name();
        let owner = name
            .to_str()
            .and_then(|name| name.strip_prefix(prefix)?.split_once('-')?.0.parse().ok());
        if owner.is_some_and(|pid| !pid_exists(pid)) && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
    let prefix = format!("{prefix}{}-", std::process::id());
    let mut builder = tempfile::Builder::new();
    builder.prefix(&prefix);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    builder.tempdir_in(parent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_omlx_is_stable_and_never_adopts_an_external_entry() {
        let state = tempfile::tempdir().unwrap();
        let state = state.path();
        let file = state.join("settings.json");
        let external = |id: &str| {
            serde_json::json!({"local_runtimes": [{
                "id": id, "kind": "omlx", "base_url": "http://127.0.0.1:8000", "managed": true
            }]})
            .to_string()
        };
        fs::write(&file, external("rt-test1")).unwrap();
        assert!(existing_in(state).unwrap().is_none());
        assert!(!state.join("local-runtimes").exists());
        let first = create_in(state).unwrap();
        assert_ne!(first.id(), "rt-test1");
        assert_eq!(create_in(state).unwrap().id(), first.id());
        assert_eq!(existing_in(state).unwrap().unwrap().dir(), first.dir());
        assert_eq!(fs::read_to_string(&file).unwrap(), external("rt-test1"));
        fs::write(file, external(first.id())).unwrap();
        assert!(existing_in(state).is_err());
        assert!(create_in(state).is_err());
    }

    #[test]
    fn managed_omlx_recovers_a_lost_identity_without_changing_directories() {
        let state = tempfile::tempdir().unwrap();
        let instance = create_in(state.path()).unwrap();
        fs::write(instance.dir().join("kept"), b"model").unwrap();
        let root = instance.dir().parent().unwrap().to_owned();
        let file = root.join("instance-id");
        let long = "rt-a".repeat(100);
        for id in ["..", "rt-../../escape", "ollama", "", "rt-abcde\n", &long] {
            fs::write(&file, id).unwrap();
            // Looking never writes, and never takes a damaged id for one.
            assert!(existing_in(state.path()).unwrap().is_none());
            assert_eq!(fs::read_to_string(&file).unwrap(), id);
            let again = create_in(state.path()).unwrap();
            assert_eq!((again.id(), again.dir()), (instance.id(), instance.dir()));
            assert_eq!(existing_in(state.path()).unwrap().unwrap().id(), instance.id());
        }
        fs::remove_file(&file).unwrap();
        assert_eq!(create_in(state.path()).unwrap().id(), instance.id());
        // Two folders: neither is picked.
        fs::create_dir(root.join("rt-second")).unwrap();
        fs::remove_file(&file).unwrap();
        let fresh = create_in(state.path()).unwrap();
        assert!(fresh.id() != instance.id() && fresh.id() != "rt-second");
        assert!(instance.dir().join("kept").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn managed_omlx_refuses_a_linked_identity() {
        let state = tempfile::tempdir().unwrap();
        let instance = create_in(state.path()).unwrap();
        let file = instance.dir().parent().unwrap().join("instance-id");
        let other = state.path().join("elsewhere");
        fs::rename(&file, &other).unwrap();
        // One that resolves to a valid id, then one that dangles.
        for _ in 0..2 {
            let _ = fs::remove_file(&file);
            std::os::unix::fs::symlink(&other, &file).unwrap();
            assert!(existing_in(state.path()).is_err());
            assert!(create_in(state.path()).is_err());
            let _ = fs::remove_file(&other);
        }
        assert!(!other.exists());
    }

    #[cfg(unix)]
    #[test]
    fn managed_omlx_run_folders_are_private_and_swept_after_a_crash() {
        use std::os::unix::fs::PermissionsExt;
        let parent = tempfile::tempdir().unwrap();
        // A process that has ended and been reaped: its pid is free.
        let mut child = std::process::Command::new("/bin/sh").args(["-c", "exit 0"]).spawn().unwrap();
        let gone = child.id();
        child.wait().unwrap();
        let stale = parent.path().join(format!(".run-{gone}-abc"));
        fs::create_dir(&stale).unwrap();
        fs::write(stale.join("settings.json"), b"key").unwrap();
        let outside = tempfile::tempdir().unwrap();
        let link = parent.path().join(format!(".run-{gone}-link"));
        std::os::unix::fs::symlink(outside.path(), &link).unwrap();
        let live = run_dir_in(parent.path(), ".run-").unwrap();
        for kept in [".run-other", &format!("other-{gone}-abc")] {
            fs::create_dir(parent.path().join(kept)).unwrap();
        }
        let second = run_dir_in(parent.path(), ".run-").unwrap();
        assert!(!stale.exists());
        assert!(link.symlink_metadata().is_ok() && outside.path().is_dir());
        assert!(live.path().is_dir() && second.path() != live.path());
        assert!(parent.path().join(".run-other").is_dir());
        assert!(parent.path().join(format!("other-{gone}-abc")).is_dir());
        assert_eq!(fs::metadata(live.path()).unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[cfg(unix)]
    #[test]
    fn managed_omlx_refuses_a_link_to_another_store() {
        let state = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let runtimes = state.path().join("local-runtimes");
        fs::create_dir(&runtimes).unwrap();
        std::os::unix::fs::symlink(other.path(), runtimes.join("managed-omlx")).unwrap();
        assert!(create_in(state.path()).is_err());
        assert!(fs::read_dir(other.path()).unwrap().next().is_none());
    }
}
