use std::fs;
use app_core::sync::LockExt;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

use crate::paths;

/// Read and deserialize a JSON file.
pub fn read_json<T>(path: &Path) -> Result<T, Box<dyn std::error::Error>>
where
    T: serde::de::DeserializeOwned,
{
    let content = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&content)?)
}

/// The most of a JSON file in a project folder Tabtivity reads; a
/// `project.json`'s time log is the only part that grows.
pub const MAX_TREE_JSON_BYTES: u64 = 64 << 20;

/// A JSON file that may sit in a project folder (attacker-controlled,
/// AGENTS.md) — a `project.json` — as text, `Ok(None)` only when nothing is
/// at `path`. A link (dangling or not), a FIFO, or anything else that is not
/// a regular UTF-8 file of at most [`MAX_TREE_JSON_BYTES`] is an error, never
/// followed, waited on or taken for "none": a caller that writes the file
/// back would otherwise replace it with a blank one.
pub fn read_tree_json_text(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", path.display())),
        Ok(_) => {}
    }
    crate::services::home_io::read_record_capped(path, MAX_TREE_JSON_BYTES)
        .map(Some)
        .ok_or_else(|| format!("{} is not a readable regular file of at most 64 MB", path.display()))
}

/// [`read_tree_json_text`], parsed: one that does not parse is an error too.
pub fn read_tree_json<T>(path: &Path) -> Result<Option<T>, String>
where
    T: serde::de::DeserializeOwned,
{
    let Some(text) = read_tree_json_text(path)? else {
        return Ok(None);
    };
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| format!("{} could not be read: {e}", path.display()))
}

/// Write `value` as JSON to `name` in the held project folder `dir`, in place
/// like [`write_json`]'s project-folder branch: an existing regular file is
/// emptied and rewritten (inode, owner and mode kept), a missing one is
/// created. A link at the name (dangling or not), a FIFO or a folder is
/// refused, never followed or waited on.
pub(crate) fn write_json_in<T>(
    dir: &crate::services::mobile_control::files::ProjectDir,
    name: &str,
    value: &T,
) -> Result<(), String>
where
    T: serde::Serialize,
{
    use crate::services::mobile_control::files::WriteRefusal;
    let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let mut file = match dir.open_existing_for_write(name) {
        Ok(Some(file)) => file,
        Ok(None) => dir.create_file(name).map_err(|e| format!("{name}: {e}"))?,
        Err(WriteRefusal::Link | WriteRefusal::NotFile) => return Err(format!("{name} is not a regular file")),
        Err(WriteRefusal::Io(e)) => return Err(format!("{name}: {e}")),
    };
    file.write_all(json.as_bytes()).map_err(|e| format!("{name}: {e}"))
}

/// Serialize and write a JSON file.
pub fn write_json<T>(path: &Path, value: &T) -> Result<(), Box<dyn std::error::Error>>
where
    T: serde::Serialize,
{
    // A state file is created owner-only; a file in a project folder keeps the
    // umask, so a shared project dir stays readable to its group.
    write_json_file(path, value, path.starts_with(state_dir()))
}

/// [`write_json`] with the privacy decided by the caller.
///
/// A private file goes through [`write_private_atomic`]: owner-only on every
/// write (an existing file too, not just a new one), and replaced whole, so a
/// crash or a reader never sees it half-written. Each write costs an fsync
/// and, on Windows, an `icacls` pair for the staged file; state files are
/// written at human or timer pace, not per message, so that is affordable.
///
/// A shared file (a project folder's) is truncated and rewritten in place,
/// keeping its mode and owner: a group-shared project dir stays readable to
/// its group. A link or a FIFO at its name is refused (see below).
fn write_json_file<T>(path: &Path, value: &T, private: bool) -> Result<(), Box<dyn std::error::Error>>
where
    T: serde::Serialize,
{
    let json = serde_json::to_string_pretty(value)?;
    if private {
        write_private_atomic(path, json.as_bytes())?;
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(false);
    // The file is the project's (attacker-controlled): a link at its name is
    // refused, never written through, and a FIFO is refused without waiting
    // for a reader (`ENXIO`). Truncated only once the opened inode is known
    // to be a regular file.
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(not(unix))]
    if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_file()) {
        return Err(format!("{} is not a regular file", path.display()).into());
    }
    let mut file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(format!("{} is not a regular file", path.display()).into());
    }
    file.set_len(0)?;
    file.write_all(json.as_bytes())?;
    Ok(())
}

/// Serialize and write a JSON file **atomically**: the bytes land in a temp file
/// beside the target and are then `rename`d over it, so a reader (or a crash)
/// never observes a half-written file.
///
/// [`write_json`] replaces a state file atomically too, but without this
/// function's process-wide lock, and truncates a project-folder file in place.
/// Prefer this for a store written from several places
/// (see `schema::usage_stats`, fed by both the frontend flush and the file
/// watcher). Same rename trick as `services::agent_session::write_live_session_in`.
pub fn write_json_atomic<T>(path: &Path, value: &T) -> Result<(), Box<dyn std::error::Error>>
where
    T: serde::Serialize,
{
    let _guard = JSON_MUTATION_LOCK
        .lock_ok();
    write_json_atomic_unlocked(path, value)
}

/// Serialize one JSON read-modify-write transaction with every atomic writer in
/// this process. A missing file starts from `default`; an existing file must
/// deserialize successfully or `patch` is never called and its bytes are left
/// untouched.
///
/// Keep `patch` limited to the in-memory mutation. Calling
/// [`write_json_atomic`] from it would try to acquire the same lock again.
pub fn patch_json<T, R>(
    path: &Path,
    default: T,
    patch: impl FnOnce(&mut T) -> Result<R, String>,
) -> Result<R, String>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    patch_json_as(path, default, None, patch)
}

/// [`patch_json`] for a store [`write_json`] used to write owner-only: one that
/// names hosts, logins or their paths. Each write is staged like
/// [`write_private_atomic`]'s — `0600` on Unix (as [`patch_json`]'s already
/// is), the owner-only ACL on Windows instead of the folder's inherited one.
pub fn patch_private_json<T, R>(
    path: &Path,
    default: T,
    patch: impl FnOnce(&mut T) -> Result<R, String>,
) -> Result<R, String>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    patch_json_as(path, default, Some(0o600), patch)
}

/// The one read-modify-write; `private` as in [`write_atomic`].
fn patch_json_as<T, R>(
    path: &Path,
    default: T,
    private: Option<u32>,
    patch: impl FnOnce(&mut T) -> Result<R, String>,
) -> Result<R, String>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
{
    let _guard = JSON_MUTATION_LOCK
        .lock_ok();
    // The process-wide lock serialises this process; the file lock serialises
    // a second Tabtivity process patching the same file (#171's lesson applied
    // to every read-modify-write here). On a file system without advisory
    // locks (and only there) it falls back to the in-process lock plus the
    // revision check a patch makes against the value it reads here.
    let _file_lock = FileLock::exclusive_or_unlocked(path).map_err(|e| format!("lock {}: {e}", path.display()))?;
    // The bytes as read, kept to tell a patch that changed nothing from one
    // that did. A missing file has none, so its first patch always writes.
    let (mut value, on_disk) = if path.exists() {
        let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
        // An empty file (a crash mid-write of an older, non-atomic writer)
        // holds nothing to lose: it starts from `default` like a missing one,
        // instead of failing every later patch of that store.
        let value = if content.trim().is_empty() {
            default
        } else {
            serde_json::from_str(&content).map_err(|e| e.to_string())?
        };
        (value, Some(content))
    } else {
        (default, None)
    };
    let result = patch(&mut value)?;
    let bytes = atomic_json_bytes(&value).map_err(|e| e.to_string())?;
    // A patch that leaves the file byte-for-byte as it is costs no rewrite and
    // no fsync pair: `get_projects` patches on every read and the layout
    // autosave re-sends unchanged state, both many times a minute. A file in
    // another layout (hand-edited, written by `write_json`) differs in bytes
    // and is still rewritten, exactly as before.
    if on_disk.as_deref().map(str::as_bytes) == Some(bytes.as_slice()) {
        return Ok(result);
    }
    write_atomic(path, &bytes, private.map_or(Access::AsStaged, Access::Private), Landing::Replace).map_err(|e| e.to_string())?;
    Ok(result)
}

/// One lock covers atomic replacements and the read side of [`patch_json`].
/// JSON state files are small; keeping the boundary process-wide avoids a lock
/// registry whose entries can outlive arbitrary state paths.
static JSON_MUTATION_LOCK: Mutex<()> = Mutex::new(());

fn write_json_atomic_unlocked<T>(path: &Path, value: &T) -> Result<(), Box<dyn std::error::Error>>
where
    T: serde::Serialize,
{
    write_bytes_atomic_unlocked(path, &atomic_json_bytes(value)?)
}

/// The exact bytes an atomic write puts on disk for `value`: pretty JSON and a
/// trailing newline. [`patch_json`] compares them with what it read.
fn atomic_json_bytes<T>(value: &T) -> Result<Vec<u8>, serde_json::Error>
where
    T: serde::Serialize,
{
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn write_bytes_atomic_unlocked(path: &Path, bytes: &[u8]) -> Result<(), Box<dyn std::error::Error>> {
    write_atomic(path, bytes, Access::AsStaged, Landing::Replace)?;
    Ok(())
}

/// Write `bytes` to `path` **owner-only and atomically**: a reader (or a
/// crash) sees the old contents or the new ones, never a short file, and the
/// file never exists with wider permissions than its owner's, not even for an
/// instant. For keys, tokens and configs that may hold credentials.
///
/// The bytes are staged in a uniquely named sibling — `0600` from creation on
/// Unix; on Windows restricted to its owner (`private_file::restrict_to_owner`)
/// before a byte is written, an ACL the rename keeps — synced, renamed over
/// `path`, and the directory synced after. Concurrent writers never share a
/// staging file; the last rename wins.
pub fn write_private_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_private_atomic_mode(path, bytes, 0o600)
}

/// [`write_private_atomic`] with an explicit Unix mode for the file (its
/// caller's owner-only spelling, e.g. `0o400`). Unused on Windows, where the
/// file is restricted to its owner either way.
pub fn write_private_atomic_mode(path: &Path, bytes: &[u8], mode: u32) -> Result<(), String> {
    write_atomic(path, bytes, Access::Private(mode), Landing::Replace)
        .map(|_| ())
        .map_err(|e| format!("write {}: {e}", path.display()))
}

/// Bring the script `path`, which other programs run, up to `bytes`: mode `0755`
/// on Unix; on Windows it keeps the folder's own ACL, as another account (a
/// CLI's sandbox user) may be the one that runs it. A file that holds `bytes`
/// already is not rewritten. A changed one is replaced by rename, never written
/// in place: a shell reads its script as it goes, so one that is running keeps
/// the old file to its end instead of a cut or mixed one. Nothing is flushed to
/// disk: an AppImage runs from a new path at every start, which changes every
/// agent shim (some 35) while the window waits, and what a power cut spoils is
/// written again at the next start.
pub fn write_script(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if fs::read(path).ok().as_deref() != Some(bytes) {
        write_atomic(path, bytes, Access::Shared(0o755), Landing::Replace)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(path)?.permissions().mode() & 0o777 != 0o755 {
            fs::set_permissions(path, fs::Permissions::from_mode(0o755))?;
        }
    }
    Ok(())
}

/// [`write_private_atomic`] that never replaces an existing file: `Ok(false)`
/// when `path` already exists (its contents are untouched and nothing is
/// left behind). Two processes minting the same secret at once then agree on
/// whichever landed first instead of each keeping its own.
pub fn create_private_atomic(path: &Path, bytes: &[u8]) -> Result<bool, String> {
    write_atomic(path, bytes, Access::Private(0o600), Landing::NoClobber)
        .map_err(|e| format!("write {}: {e}", path.display()))
}

/// Who may open the file [`write_atomic`] lands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Access {
    /// The staging file's own mode (`0600` from `tempfile` on Unix) and ACL.
    AsStaged,
    /// This Unix mode, and the owner-only ACL on Windows.
    Private(u32),
    /// This Unix mode, and the folder's own ACL on Windows; not flushed to disk
    /// ([`write_script`]).
    Shared(u32),
}

/// How [`write_atomic`] lands its staged file on the target.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Landing {
    /// Rename over whatever is there.
    Replace,
    /// Rename only when nothing is there; `Ok(false)` otherwise.
    NoClobber,
}

/// Whether a failed rename is the short-lived Windows sharing conflict: access
/// denied, a sharing violation or a lock violation. Never true elsewhere, where
/// `PermissionDenied` is a real permission problem a retry cannot fix.
pub(crate) fn is_transient_sharing_error(e: &std::io::Error) -> bool {
    cfg!(windows)
        && (e.kind() == std::io::ErrorKind::PermissionDenied
            || matches!(e.raw_os_error(), Some(5 | 32 | 33)))
}

/// The one staged-write path; `access` is set before a byte is written.
/// `Ok(false)` only for a [`Landing::NoClobber`] write that found `path` taken.
fn write_atomic(path: &Path, bytes: &[u8], access: Access, landing: Landing) -> std::io::Result<bool> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // The temp file must sit on the same filesystem as the target for `rename`
    // to be atomic, so it goes in the target's own directory rather than /tmp.
    // NamedTempFile also makes the sibling name unique: concurrent writers can
    // never rename or truncate one another's staging file.
    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let mut staged = tempfile::NamedTempFile::new_in(parent)?;
    if let Access::Private(mode) | Access::Shared(mode) = access {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            staged.as_file().set_permissions(fs::Permissions::from_mode(mode))?;
        }
        #[cfg(windows)]
        {
            let _ = mode;
            if matches!(access, Access::Private(_)) {
                crate::services::private_file::restrict_to_owner(staged.path());
            }
        }
        #[cfg(not(any(unix, windows)))]
        let _ = mode;
    }
    let durable = !matches!(access, Access::Shared(_));
    staged.as_file_mut().write_all(bytes)?;
    if durable {
        staged.as_file_mut().sync_all()?;
        durability::record(DurabilityStep::FileSynced, staged.path());
    }
    match landing {
        Landing::Replace => {
            let mut staged = staged;
            let mut attempt = 0u64;
            loop {
                match staged.persist(path) {
                    Ok(_) => break,
                    // Windows: a rename onto a file another process has open
                    // without `FILE_SHARE_DELETE` (antivirus, the indexer, a
                    // viewer) fails for a moment. Retry briefly rather than
                    // lose the save.
                    Err(e) if attempt < 5 && is_transient_sharing_error(&e.error) => {
                        attempt += 1;
                        std::thread::sleep(std::time::Duration::from_millis(25 * attempt));
                        staged = e.file;
                    }
                    Err(e) => return Err(e.error),
                }
            }
        }
        Landing::NoClobber => match staged.persist_noclobber(path) {
            Ok(_) => {}
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => return Ok(false),
            Err(e) => return Err(e.error),
        },
    }
    durability::record(DurabilityStep::Persisted, path);
    if !durable {
        return Ok(true);
    }
    // The data is durable, but the directory entry pointing at it is not until
    // the parent directory is flushed too: a crash after the rename can
    // otherwise roll the directory back to the old (or no) file (#172). Best
    // effort — a filesystem that refuses to fsync a directory (some network
    // and FUSE mounts) must not turn every state write into an error after the
    // bytes are already in place.
    sync_parent_dir(parent);
    durability::record(DurabilityStep::DirSynced, parent);
    Ok(true)
}

/// Flush a directory's entries to disk after a rename into it.
#[cfg(unix)]
fn sync_parent_dir(parent: &Path) {
    if let Ok(dir) = fs::File::open(parent) {
        let _ = dir.sync_all();
    }
}

/// Windows cannot open a directory as a plain file, and NTFS journals the
/// rename itself; nothing to flush from here.
#[cfg(not(unix))]
fn sync_parent_dir(_parent: &Path) {}

/// The steps of one atomic replacement, in the order they must happen: the
/// staged file's bytes, the rename, then the parent directory's entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DurabilityStep {
    FileSynced,
    Persisted,
    DirSynced,
}

/// A seam the tests observe the durability steps through: pulling the power
/// is not a unit test, so the write path records each step it took and a test
/// asserts the order. Compiled away outside tests.
pub(crate) mod durability {
    use super::DurabilityStep;
    use std::path::Path;

    #[cfg(test)]
    static LOG: std::sync::Mutex<Vec<(DurabilityStep, std::path::PathBuf)>> =
        std::sync::Mutex::new(Vec::new());

    #[cfg(test)]
    pub(crate) fn record(step: DurabilityStep, path: &Path) {
        LOG.lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push((step, path.to_path_buf()));
    }

    #[cfg(not(test))]
    #[inline]
    pub(crate) fn record(_step: DurabilityStep, _path: &Path) {}

    /// The steps recorded for writes under `dir`, in order. Tests run in
    /// parallel, so each one reads only its own temp directory's entries.
    #[cfg(test)]
    pub(crate) fn steps_under(dir: &Path) -> Vec<(DurabilityStep, std::path::PathBuf)> {
        LOG.lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .filter(|(_, path)| path.starts_with(dir))
            .cloned()
            .collect()
    }
}

/// An advisory, cross-process lock on a sibling `<file>.lock` of a state
/// file, held for the guard's lifetime.
///
/// `JSON_MUTATION_LOCK` serialises this process; a second Tabtivity process (a
/// second window, the Mobile sidecar) needs the file system to do it. The
/// lock file is never removed: deleting one out from under a holder is how
/// two processes end up both holding "the" lock.
///
/// [`Self::exclusive`] and [`Self::shared`] fail when the lock cannot be
/// taken, whatever the reason. A file system with no advisory locks at all
/// ([`lock_unsupported`]) is let through only by the explicit
/// [`Self::exclusive_or_unlocked`] / [`Self::shared_or_unlocked`], meant for a
/// caller whose own revision or compare-and-swap check still catches a write
/// another process slipped in; they answer `Ok(None)` and log once per
/// directory.
pub struct FileLock {
    file: fs::File,
}

impl FileLock {
    /// Take the exclusive lock beside `path`, blocking until it is free.
    pub fn exclusive(path: &Path) -> std::io::Result<Self> {
        Self::take(path, fs::File::lock)
    }

    /// [`Self::exclusive`], except that a file system without advisory locks
    /// answers `Ok(None)` — for a caller with its own revision check only.
    pub fn exclusive_or_unlocked(path: &Path) -> std::io::Result<Option<Self>> {
        or_unlocked(path, Self::exclusive(path))
    }

    /// Take the exclusive lock beside `path` only if nobody holds it, in this
    /// process or another: `Ok(None)` when it is held.
    pub fn try_exclusive(path: &Path) -> std::io::Result<Option<Self>> {
        let file = open_lock_file(path)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Self { file })),
            Err(fs::TryLockError::WouldBlock) => Ok(None),
            Err(fs::TryLockError::Error(e)) => Err(e),
        }
    }

    /// Take a shared lock beside `path`, blocking while an exclusive holder
    /// has it. Any number of shared holders coexist; an exclusive one waits
    /// for them all.
    pub fn shared(path: &Path) -> std::io::Result<Self> {
        Self::take(path, fs::File::lock_shared)
    }

    /// [`Self::shared`], except that a file system without advisory locks
    /// answers `Ok(None)` (see [`Self::exclusive_or_unlocked`]).
    pub fn shared_or_unlocked(path: &Path) -> std::io::Result<Option<Self>> {
        or_unlocked(path, Self::shared(path))
    }

    /// Open the lock file and lock it with `lock`; any failure is the caller's.
    fn take(path: &Path, lock: impl FnOnce(&fs::File) -> std::io::Result<()>) -> std::io::Result<Self> {
        let file = open_lock_file(path)?;
        lock(&file)?;
        Ok(Self { file })
    }
}

/// Whether a lock call failed because the file system has no advisory locks
/// at all (an NFS mount without a lock daemon, some FUSE and SMB mounts), as
/// opposed to failing on a file system that has them.
pub fn lock_unsupported(e: &std::io::Error) -> bool {
    if e.kind() == std::io::ErrorKind::Unsupported {
        return true;
    }
    let Some(code) = e.raw_os_error() else {
        return false;
    };
    #[cfg(unix)]
    {
        code == libc::ENOLCK || code == libc::EOPNOTSUPP || code == libc::ENOTSUP || code == libc::ENOSYS
    }
    #[cfg(windows)]
    {
        // ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED: a redirector or file
        // system driver that does not implement byte-range locks.
        const ERROR_INVALID_FUNCTION: i32 = 1;
        const ERROR_NOT_SUPPORTED: i32 = 50;
        code == ERROR_INVALID_FUNCTION || code == ERROR_NOT_SUPPORTED
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = code;
        false
    }
}

/// The explicit lockless fallback: `Ok(None)` for [`lock_unsupported`],
/// logged once per directory; every other failure stays an error.
fn or_unlocked(path: &Path, taken: std::io::Result<FileLock>) -> std::io::Result<Option<FileLock>> {
    match taken {
        Ok(lock) => Ok(Some(lock)),
        Err(e) if lock_unsupported(&e) => {
            static WARNED: Mutex<Option<std::collections::HashSet<std::path::PathBuf>>> = Mutex::new(None);
            let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
            if WARNED.lock_ok().get_or_insert_with(Default::default).insert(dir.clone()) {
                eprintln!(
                    "storage: no advisory file locks under {} ({e}); relying on each file's revision check there",
                    dir.display()
                );
            }
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// Open (creating) the `<file>.lock` sibling of `path`.
fn open_lock_file(path: &Path) -> std::io::Result<fs::File> {
    let lock_path = lock_path_for(path);
    if let Some(parent) = lock_path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::OpenOptions::new().create(true).truncate(false).write(true).open(&lock_path)
}

impl Drop for FileLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

/// `calendar.json` → `calendar.json.lock`.
fn lock_path_for(path: &Path) -> std::path::PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".lock");
    path.with_file_name(name)
}

/// Create the state dir if missing and make it owner-only (0700).
///
/// It holds settings, session state, MCP audit logs and the agent-hook
/// scripts, and was created with the umask (typically 0775). That was safe only
/// while `$HOME` itself is 0700, which many distros don't default to. Called
/// once at startup, before anything writes into it; tightening the directory
/// covers the files already in it without touching each one. Best effort: a
/// failure (a state dir someone else owns) must not stop the app.
pub fn ensure_private_state_dir() {
    make_private_dir(&state_dir());
}

fn make_private_dir(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(dir) {
            if meta.permissions().mode() & 0o077 != 0 {
                let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
            }
        }
    }
}

/// State directory for Tabtivity's JSON files.
///
/// Linux: `~/.local/share/tabtivity/`
/// Windows: `%APPDATA%\tabtivity\`
/// macOS:   `~/Library/Application Support/tabtivity/`
///
/// An install made before the app was renamed has the folder under the old
/// name until `services::brand_migration` has moved it; until then that
/// folder is the state dir (`resolve_named_dir`).
pub fn state_dir() -> std::path::PathBuf {
    // Test/sandbox override. The state dir is written to by tests (the
    // per-project session state moved here out of the project tree), and a test
    // suite that writes into the developer's real `~/.local/share/tabtivity/` is
    // not a test suite. `start-tabtivity-dev-sandbox.sh` sets it too, paired with
    // `TABTIVITY_HOME` (see `paths::app_home`), so a dev window keeps its state
    // away from the packaged daily-driver instance's. Still not a user-facing
    // knob — whatever sets it for the app already owns the process.
    if let Some(dir) = state_dir_override() {
        return dir;
    }
    crate::services::brand_migration::resolve_named_dir(
        &crate::brand::PAIR,
        crate::brand::Name::STATE_DIR_NAME,
        &state_dir_base(),
        "state-dir",
    )
}

/// `<state_dir>/projects.json`, the project registry.
pub fn projects_path() -> std::path::PathBuf {
    state_dir().join("projects.json")
}

/// `<state_dir>/settings.json`, the app-wide settings.
pub fn settings_path() -> std::path::PathBuf {
    state_dir().join("settings.json")
}

/// The app-wide settings, or `None` when the file is missing or unreadable.
/// A caller that must fail closed on a corrupt file (`commands::copilot`)
/// reads it itself.
pub fn load_settings() -> Option<crate::schema::Settings> {
    read_json(&settings_path()).ok()
}

/// The folder the environment names as the state dir, if it names one.
pub fn state_dir_override() -> Option<std::path::PathBuf> {
    crate::brand::env("STATE_DIR").map(std::path::PathBuf::from)
}

/// The per-OS folder the state dir sits in.
pub fn state_dir_base() -> std::path::PathBuf {
    if cfg!(target_os = "windows") {
        std::env::var("APPDATA")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| paths::home_dir())
    } else if cfg!(target_os = "macos") {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
        std::path::PathBuf::from(home)
            .join("Library")
            .join("Application Support")
    } else {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/root".to_string());
        std::path::PathBuf::from(home).join(".local").join("share")
    }
}

/// `~/.local/share`, the folder [`home_share_dir`] sits in on every OS.
pub fn home_share_base() -> std::path::PathBuf {
    paths::home_dir().join(".local").join("share")
}

/// `~/.local/share/<state dir name>` on every OS, whatever the state-dir
/// override says. The local-model CLI homes and the frozen dev build's files
/// have always lived there — fixed per user, outside a sandboxed state dir —
/// so this is the one place that path is built. On Linux without an override
/// it is [`state_dir`].
pub fn home_share_dir() -> std::path::PathBuf {
    crate::services::brand_migration::resolve_named_dir(
        &crate::brand::PAIR,
        crate::brand::Name::STATE_DIR_NAME,
        &home_share_base(),
        "share-dir",
    )
}

/// The scope id of the root terminal — the one scope that is not a project and
/// is always there. It is what the frontend's `tabsByScope`/usage keys call it
/// (`stores/tabs`' `ROOT_SCOPE`), what `load_tab_session`/`save_tab_layout`
/// receive as a `project_id`, and — `project_key` being the identity on an
/// all-alphanumeric string — the name of its directory under the state dir.
///
/// Declared here, beside [`root_work_dir`] and [`project_key`], because the
/// backend's whole knowledge of the root scope is "this id maps to that folder,
/// and it is in no project list".
pub const ROOT_SCOPE: &str = "root";

/// The scope id of the chat assistant's tabs (`docs/done/assistant_plan.md`): a
/// scope of its own, neither root nor a project. Its session state is
/// `<state_dir>/sessions/assistant/` and its agent home `agent-homes/assistant`
/// (`project_key` is the identity on it). Unlike root its backend
/// `project_id` is `Some("assistant")`, not `None`: every place that reads a
/// `Some` id as a project has to meet this one first (`is_reserved_scope`).
pub const ASSISTANT_SCOPE: &str = "assistant";

/// Whether `id` names a scope the app owns — [`ROOT_SCOPE`], [`ASSISTANT_SCOPE`]
/// or the Host session's home key (`agent_home::HOST_SCOPE_KEY`) — and so can
/// never be a project or box id. Compared through [`project_key`] and
/// case-insensitively, because the id names a directory under the state dir and
/// a case-folding filesystem or the key reduction would otherwise let
/// `Assistant` or `assistant ` share the reserved scope's state; a project
/// `host` would share the unfenced Host session's home. The one funnel the
/// project/box registries, the layout sanitiser and the phone's discovery ask.
pub fn is_reserved_scope(id: &str) -> bool {
    let key = project_key(id.trim());
    [ROOT_SCOPE, ASSISTANT_SCOPE, crate::services::agent_home::HOST_SCOPE_KEY]
        .iter()
        .any(|scope| key.eq_ignore_ascii_case(scope))
}

/// Whether `id` names the chat assistant's scope, in any spelling the state
/// dir would fold onto it (`Assistant`, ` assistant`): the same reduction as
/// [`is_reserved_scope`]. Every place that gives the scope its rules (layout
/// sanitiser, no export copy, no prompt history, no schedule binding) asks this
/// and never compares with [`ASSISTANT_SCOPE`], or a case-folding filesystem
/// would let another spelling reach the scope's folder without them.
pub fn is_assistant_scope(id: &str) -> bool {
    project_key(id.trim()).eq_ignore_ascii_case(ASSISTANT_SCOPE)
}

/// Working directory for terminals that are not attached to a project.
pub fn root_work_dir() -> std::path::PathBuf {
    paths::root_work_dir()
}

/// Reduce a project id to a single path-safe component, so it can name a
/// directory under the state dir without any part of it being read as a path.
///
/// The **one** copy of this reduction. It used to exist three times over
/// (`services::sandbox::sanitize_key`, `services::agent_session::
/// sanitize_project_key`, and now the per-project session dir), and three copies
/// of a path-safety rule is two too many: a project id that one of them mapped
/// differently would put two subsystems' state in different places for the same
/// project, silently.
pub fn project_key(id: &str) -> String {
    let safe: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.is_empty() {
        "x".to_string()
    } else {
        safe
    }
}

/// `id` as one path component: unchanged when it already is one, else
/// [`project_key`]. For folders already named after a raw id, which plain
/// [`project_key`] would orphan when the id holds a dot or a space.
pub fn plain_component(id: &str) -> std::borrow::Cow<'_, str> {
    let mut parts = Path::new(id).components();
    let one = matches!((parts.next(), parts.next()), (Some(std::path::Component::Normal(_)), None));
    if one && !id.contains(['/', '\\', '\0']) {
        id.into()
    } else {
        project_key(id).into()
    }
}

/// `<state_dir>/remote-projects/<id>/` — a remote project's local state. Every
/// join goes through here: `git_peer_status` and `local_loss_list` pass on an id
/// from their arguments unchecked, and on a server those come from a browser, so
/// an id like `../../x` must stay inside this folder.
pub fn remote_project_dir_in(state_dir: &Path, project_id: &str) -> std::path::PathBuf {
    state_dir.join("remote-projects").join(&*plain_component(project_id))
}

/// `<state_dir>/sessions/` — the root of the per-project session state that used
/// to live inside each project tree.
pub fn sessions_root() -> std::path::PathBuf {
    state_dir().join("sessions")
}

/// `<state_dir>/sessions/<project key>/` — where a project's tab layout,
/// `open_apps` and host-bound markers live.
///
/// **The reason this directory exists at all**: everything under it is read back
/// by the host as *executable intent* (a tab's `cmd`/`env`/`cwd`, an app to
/// launch, a decision to skip the container), and its previous home was inside
/// the project tree — i.e. inside the project container's writable rw mount, and
/// inside any repository that gets cloned or imported as a project. A boundary
/// whose writable area contains the control plane of the thing enforcing it is
/// not a boundary. Nothing here is mounted into any container.
pub fn project_session_dir(project_id: &str) -> std::path::PathBuf {
    sessions_root().join(project_key(project_id))
}

/// Re-point every string in `value` that names `old` or a path under it at the
/// same place under `new`, in place. Returns whether anything changed.
///
/// Used after a project folder is renamed, so the registry entry, its
/// `project.json` and its saved tab layout (cwds, open files, a pinned venv
/// interpreter) follow the folder without each field being listed here. A match
/// is a whole path component: `/p/foo` rewrites `/p/foo` and `/p/foo/x`, never
/// `/p/foobar`.
pub fn rewrite_path_prefix(value: &mut serde_json::Value, old: &str, new: &str) -> bool {
    use serde_json::Value;
    if old.is_empty() {
        return false;
    }
    match value {
        Value::String(s) => {
            let rest = if s.as_str() == old {
                Some("")
            } else {
                s.strip_prefix(old)
                    .filter(|rest| rest.starts_with('/') || rest.starts_with('\\'))
            };
            match rest {
                Some(rest) => {
                    *s = format!("{new}{rest}");
                    true
                }
                None => false,
            }
        }
        Value::Array(items) => items
            .iter_mut()
            .fold(false, |changed, item| rewrite_path_prefix(item, old, new) | changed),
        Value::Object(map) => map
            .values_mut()
            .fold(false, |changed, item| rewrite_path_prefix(item, old, new) | changed),
        _ => false,
    }
}

/// Current date in UTC as "YYYY-MM-DD".
pub fn today_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

/// Current UTC hour as "YYYY-MM-DDTHH" — a sortable stamp whose first ten
/// characters are exactly [`today_utc`], so an hour bucket always folds into the
/// right day bucket.
pub fn hour_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H").to_string()
}

/// Current timestamp as ISO-8601 UTC string (seconds precision), the `+00:00`
/// form every persisted file carries (`2026-10-25T12:00:00+00:00`). The one
/// copy: the crash log's stamps use it too.
pub fn iso_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

/// Convert a Unix timestamp to UTC calendar fields:
/// (year, month, day, hour, minute, second). Allocation-free, so the crash
/// handler may call it; a timestamp chrono cannot represent reads as the epoch.
/// Only the Unix crash handler (`lib.rs`) calls it.
#[cfg(any(unix, test))]
pub(crate) fn epoch_to_utc(secs: u64) -> (u64, u64, u64, u64, u64, u64) {
    use chrono::{Datelike, Timelike};
    let t = i64::try_from(secs)
        .ok()
        .and_then(|s| chrono::DateTime::from_timestamp(s, 0))
        .unwrap_or_default();
    (
        t.year() as u64,
        u64::from(t.month()),
        u64::from(t.day()),
        u64::from(t.hour()),
        u64::from(t.minute()),
        u64::from(t.second()),
    )
}

// ── Tests ─────────────────────────────────────────────────────────────────

/// Mint a random RFC 4122 v4 UUID (36 chars, `8-4-4-4-12`). It must be a real
/// UUID: it is passed as `claude --session-id` and checked by
/// `agent_session::is_uuid_shaped`. Ids minted by older builds repeat a
/// nanosecond timestamp in every group (85 chars); they stay valid as ids.
/// Should the system RNG fail, the bytes fall back to the clock, so callers
/// that mint several ids back-to-back keep their collision guards (see
/// `commands::boxes::create_box`).
pub(crate) fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let ts = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        b = ts.to_le_bytes();
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = crate::digest::hex(&b);
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

#[cfg(test)]
mod tests;
