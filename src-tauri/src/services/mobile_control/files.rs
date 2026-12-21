//! Read-only browsing of a mobile project's tree (#31bo,
//! `docs/tabtivity_mobile_future_plan.md` §D): the "what did the agent just
//! write" glance, without a shell.
//!
//! Paths never cross the browser API. Every folder and file the phone may ask
//! for again is named by a sealed token — its project-relative path under
//! XChaCha20-Poly1305, keyed from `host.key` and bound to the project's raw id
//! — so a token is opaque to the phone and useless against another project.
//! Tokens are not a permission: every request re-proves the path below the
//! project root, with no link anywhere on the way, and the host-wide switch
//! (`tabtivity_mobile_host.project_files`, default off) is read per request.
//!
//! Nothing here writes. A file is served exactly as the outbox serves one —
//! typed by its bytes (`outbox::classify`), opened without following a link.
//! The one write into a browsed folder — the phone's *Upload here*, add-only,
//! behind a second switch — is `uploads.rs`, through the same [`ProjectDir`].

use std::{
    collections::HashSet,
    fs,
    io::{Read, Seek},
    ops::ControlFlow,
    path::{Path, PathBuf},
};

use base64ct::{Base64UrlUnpadded, Encoding};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::XChaCha20Poly1305;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;

use super::outbox::{self, MAX_OUTBOX_FILE};

/// How many entries one folder listing returns; `truncated` says there were more.
pub const MAX_ENTRIES: usize = 500;
/// How many names one listing reads, over all its folders, to count their
/// items (`Entry::items`): a page of huge folders costs no more than this.
const ITEM_SCAN_BUDGET: usize = 20_000;
/// The longest leaf that is listed or resolved.
const MAX_NAME: usize = 255;
/// The longest project-relative path a token may seal.
const MAX_REL: usize = 4096;
const NONCE_LEN: usize = 24;

/// Whether the host-wide switch is on. Read from `settings.json` per request,
/// like `discovery::root_open`, so turning it off on the desktop closes the
/// routes at once without restarting the sidecar.
pub fn files_open(state_dir: &Path) -> bool {
    fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|settings| {
            settings
                .get(crate::brand::MOBILE_HOST_KEY)?
                .get("project_files")?
                .as_bool()
        })
        .unwrap_or(false)
}

#[derive(Debug, PartialEq, Eq)]
pub enum FilesError {
    /// The project root is gone.
    Unavailable,
    /// No such path, a path that crosses a link, a hidden name, or a token
    /// that does not open for this project — one answer for all of them.
    NotFound,
    /// A file that is not text and is larger than the phone is handed.
    TooLarge,
    /// The remote side (`host_files`): the desktop holds no connection to
    /// the project's host the phone could ride.
    HostOffline,
    /// A local call ran past its deadline (`deadline::LOCAL_DEADLINE`): a
    /// folder on a stalled mount, most likely.
    TimedOut,
    Io(String),
}

impl FilesError {
    /// The wire code the phone maps to a message.
    pub fn code(&self) -> &'static str {
        match self {
            FilesError::Unavailable => "project_unavailable",
            FilesError::NotFound => "file_not_found",
            FilesError::TooLarge => "file_too_large",
            FilesError::HostOffline => "host_offline",
            FilesError::TimedOut => "timeout",
            FilesError::Io(_) => "read_failed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Entry {
    /// The sealed path the phone asks for this entry by.
    pub token: String,
    pub name: String,
    /// `"dir"`, or the media type the file's first bytes announce.
    pub kind: &'static str,
    /// Bytes; 0 for a folder.
    pub size: u64,
    /// Unix seconds of the mtime.
    pub modified: u64,
    /// Unix seconds of the birth time; left out where the filesystem keeps none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created: Option<u64>,
    /// Git ignores it — the desktop tree's collapsed "gitignored" section.
    /// Left out when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ignored: bool,
    /// A folder's children that its own listing would row, counted to
    /// `MAX_ENTRIES + 1` (the phone's "500+"). Only [`list`] counts, and only
    /// while its [`ITEM_SCAN_BUDGET`] lasts; left out when not counted, which
    /// the phone shows as no count, never as 0.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Listing {
    pub entries: Vec<Entry>,
    pub truncated: bool,
    /// git could not say which rows it ignores (no git, a refused or damaged
    /// repo), so ignored rows sit among the rest. Never set for a folder that
    /// is simply not in a repo. A flag only: git's message can name a path.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub git_unread: bool,
}

/// Names the listing leaves out and no token may cross: git's internals, the
/// project's own `.tabtivity/` (its outbox has its own door), and `.env*`. A
/// courtesy against a glance over a shoulder, not the boundary — that is the
/// switch, since a phone with a shell can read anything anyway.
pub fn hidden(name: &str) -> bool {
    name == ".git" || crate::brand::is_project_dir(name) || name.starts_with(".env")
}

/// The names among `names` (rows of the folder `rel`) that the desktop side
/// panel folds into its "Hidden by extension" group: the project's
/// `panel_hidden_endings` match the name's end, any case, unless
/// `panel_shown_paths` names the row. The same match as the desktop's
/// `isHiddenByEnding` (`src/lib/viewers/fileUtils.ts`), so the phone's Hidden
/// fold holds what the panel's does.
pub fn hidden_by_ending<'a>(endings: &[String], shown: &[String], rel: &str, names: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let rule = |path: &str| path.trim().trim_matches('/').to_lowercase();
    let endings: Vec<String> = endings.iter().map(|ending| ending.trim().to_lowercase()).filter(|ending| !ending.is_empty()).collect();
    if endings.is_empty() {
        return Vec::new();
    }
    let shown: HashSet<String> = shown.iter().map(|path| rule(path)).collect();
    let rel = rel.trim_matches('/');
    names
        .into_iter()
        .filter(|name| {
            let lower = name.to_lowercase();
            endings.iter().any(|ending| lower.ends_with(ending.as_str()))
                && !shown.contains(&rule(&if rel.is_empty() { (*name).to_string() } else { format!("{rel}/{name}") }))
        })
        .map(str::to_string)
        .collect()
}

/// A leaf the browser lists and resolves. The same test both ways, so nothing
/// is listed that could not be opened again.
pub(super) fn valid_segment(name: &str) -> bool {
    plain_segment(name) && !hidden(name)
}

/// One name inside a held folder, hidden or not: never a path, never `.` or
/// `..`. What every handle-relative open checks, so no caller can turn the
/// single name into a walk (the drop boxes live under the hidden `.tabtivity`).
fn plain_segment(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME
        && name != "."
        && name != ".."
        && !name.contains(['/', '\0'])
        // A Windows name holding `\` is a path, and one holding `:` names an
        // alternate data stream of another file.
        && !(cfg!(windows) && name.contains(['\\', ':']))
}

pub(super) fn valid_rel(rel: &str) -> bool {
    rel.len() <= MAX_REL && (rel.is_empty() || rel.split('/').all(valid_segment))
}

/// The token key under a given salt: the current one, or the one an older
/// build's host sealed with.
fn token_key_with(salt: &str, host_key: &[u8]) -> [u8; 32] {
    // Not `[0u8; 32]`: CodeQL reads that literal as the key itself, since it
    // doesn't see `expand` overwrite the buffer.
    let mut key: [u8; 32] = std::array::from_fn(|_| 0);
    Hkdf::<Sha256>::new(Some(salt.as_bytes()), host_key)
        .expand(b"path-token v1", &mut key)
        .expect("32 bytes is a valid HKDF-SHA256 length");
    key
}

/// The key a token's nonce is derived with: from the same host key and salt
/// as [`token_key_with`]'s, under its own label, so it is never the cipher's.
fn nonce_key_with(salt: &str, host_key: &[u8]) -> [u8; 32] {
    let mut key: [u8; 32] = std::array::from_fn(|_| 0);
    Hkdf::<Sha256>::new(Some(salt.as_bytes()), host_key)
        .expand(b"path-token nonce v1", &mut key)
        .expect("32 bytes is a valid HKDF-SHA256 length");
    key
}

/// A token's nonce, made from what it seals rather than drawn at random
/// (synthetic IV): the same path of the same project (`raw_id`, the AAD) under
/// the same host key always seals to the same token, so the phone can key a
/// cover, a favorite or a cached answer by it. All a repeat tells is "the same
/// path", which the phone was shown anyway; the nonce never repeats for two
/// different messages, which is what XChaCha20-Poly1305 needs.
fn synthetic_nonce(salt: &str, host_key: &[u8], raw_id: &str, rel: &str) -> [u8; NONCE_LEN] {
    let mut mac = Hmac::<Sha256>::new_from_slice(&nonce_key_with(salt, host_key)).expect("HMAC accepts all key sizes");
    // Length-prefixed, so no (raw_id, rel) pair runs into another.
    mac.update(&(raw_id.len() as u64).to_be_bytes());
    mac.update(raw_id.as_bytes());
    mac.update(rel.as_bytes());
    let digest = mac.finalize().into_bytes();
    std::array::from_fn(|at| digest[at])
}

/// Seals a project-relative path for the phone: the same path always gives
/// the same token ([`synthetic_nonce`]). The `Result` is kept for callers;
/// sealing no longer fails.
pub fn seal(host_key: &[u8], raw_id: &str, rel: &str) -> Result<String, FilesError> {
    seal_with(crate::brand::MOBILE_FILES_SALT, host_key, raw_id, rel)
}

fn seal_with(salt: &str, host_key: &[u8], raw_id: &str, rel: &str) -> Result<String, FilesError> {
    let nonce = synthetic_nonce(salt, host_key, raw_id, rel);
    let cipher = XChaCha20Poly1305::new((&token_key_with(salt, host_key)).into());
    let sealed = cipher
        .encrypt((&nonce).into(), Payload { msg: rel.as_bytes(), aad: raw_id.as_bytes() })
        .expect("XChaCha20-Poly1305 only fails on an impossibly long message");
    let mut out = Vec::with_capacity(NONCE_LEN + sealed.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);
    Ok(Base64UrlUnpadded::encode_string(&out))
}

/// The relative path a token seals, if it was sealed for this project by this
/// host and names a path the browser would list.
pub fn unseal(host_key: &[u8], raw_id: &str, token: &str) -> Option<String> {
    unseal_for(&crate::brand::PAIR, host_key, raw_id, token)
}

/// [`unseal`] for a brand pair: a token that does not open under the current
/// salt is tried under the one an older build's host sealed with (counted as
/// a legacy hit). A phone that kept a page open across the update still holds
/// such tokens; new ones are only ever sealed under the current salt.
pub(crate) fn unseal_for(pair: &crate::brand::Pair, host_key: &[u8], raw_id: &str, token: &str) -> Option<String> {
    let salt = pair.cur(crate::brand::Name::MOBILE_FILES_SALT);
    if let Some(rel) = unseal_with(&salt, host_key, raw_id, token) {
        return Some(rel);
    }
    let old_salt = pair.legacy(crate::brand::Name::MOBILE_FILES_SALT)?;
    let rel = unseal_with(&old_salt, host_key, raw_id, token)?;
    crate::brand::legacy_hit("mobile-files-salt");
    Some(rel)
}

fn unseal_with(salt: &str, host_key: &[u8], raw_id: &str, token: &str) -> Option<String> {
    if token.len() > 2 * MAX_REL {
        return None;
    }
    let bytes = Base64UrlUnpadded::decode_vec(token).ok()?;
    if bytes.len() < NONCE_LEN {
        return None;
    }
    let (nonce, sealed) = bytes.split_at(NONCE_LEN);
    let nonce: [u8; NONCE_LEN] = nonce.try_into().ok()?;
    let cipher = XChaCha20Poly1305::new((&token_key_with(salt, host_key)).into());
    let plain = cipher
        .decrypt((&nonce).into(), Payload { msg: sealed, aad: raw_id.as_bytes() })
        .ok()?;
    let rel = String::from_utf8(plain).ok()?;
    valid_rel(&rel).then_some(rel)
}

fn canonical_root(root: &Path) -> Result<PathBuf, FilesError> {
    // A project folder reached through a link planted inside another registered
    // root is not the user's root (the rule `commands::fs` applies to every
    // registry): refused, not followed to where the link now points.
    if crate::services::fs_confine::is_planted_root(root) {
        return Err(FilesError::Unavailable);
    }
    let canonical = root.canonicalize().map_err(|_| FilesError::Unavailable)?;
    if !canonical.is_dir() {
        return Err(FilesError::Unavailable);
    }
    Ok(canonical)
}

/// A folder of the project, reached from the root one checked name at a time
/// and never through a link.
///
/// On Unix it is held open: each step is an `openat(…, O_NOFOLLOW)` relative
/// to the folder before it, and listing and opening a file start from this
/// descriptor too. Nothing is resolved by path after a check, so a folder on
/// the way swapped for a link mid-request changes nothing — the walk already
/// holds the real one. Windows uses the same boundary through native
/// handle-relative opens and handle-based directory enumeration.
///
/// The phone's drop boxes (`outbox.rs`, `inbox.rs`) and its uploads into a
/// browsed folder (`uploads.rs`) walk, list, read, create and delete through
/// the same handles ([`ProjectDir::open`], [`ProjectDir::open_root`],
/// [`ProjectDir::lookup_dir`], [`ProjectDir::create_dir`],
/// [`ProjectDir::create_file`], [`ProjectDir::remove_file`]). So do the
/// desktop viewers' absolute-path reads and saves
/// (`services::fs_confine::open_confined`, [`ProjectDir::lookup_file`],
/// [`ProjectDir::open_existing_for_write`]) and mail's "Save to project"
/// (`commands::mail`), hence the crate-wide visibility.
#[cfg(unix)]
pub(crate) struct ProjectDir(fs::File);

#[cfg(unix)]
impl ProjectDir {
    /// The folder `rel` (a path the browser would list; `""` is the root),
    /// walked from the root without following a link: `Unavailable` for a
    /// gone root, `NotFound` for anything else on the way.
    pub(super) fn open(root: &Path, rel: &str) -> Result<Self, FilesError> {
        let mut dir = Self::open_root(root)?;
        if !valid_rel(rel) {
            return Err(FilesError::NotFound);
        }
        if !rel.is_empty() {
            for name in rel.split('/') {
                dir = dir.child_dir(name).ok_or(FilesError::NotFound)?;
            }
        }
        Ok(dir)
    }

    /// The project root itself, held open — the one folder opened by path.
    pub(crate) fn open_root(root: &Path) -> Result<Self, FilesError> {
        let root = canonical_root(root)?;
        fs::File::open(&root)
            .ok()
            .filter(|dir| dir.metadata().is_ok_and(|meta| meta.is_dir()))
            .map(Self)
            .ok_or(FilesError::Unavailable)
    }

    /// `name` in this folder, opened without following a link at it.
    fn open_at(&self, name: &str, directory: bool) -> Option<fs::File> {
        let mut flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
        if directory {
            flags |= libc::O_DIRECTORY;
        }
        // Non-blocking, so a FIFO swapped in is refused below, not waited on.
        self.openat(name, flags, 0).ok()
    }

    /// `openat` relative to this folder, for one [`plain_segment`] name.
    fn openat(&self, name: &str, flags: libc::c_int, mode: libc::c_uint) -> std::io::Result<fs::File> {
        use std::os::fd::{AsRawFd, FromRawFd};
        let name = segment_cstr(name)?;
        // SAFETY: a live directory descriptor and a NUL-terminated name.
        let fd = unsafe { libc::openat(self.0.as_raw_fd(), name.as_ptr(), flags, mode) };
        if fd < 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: `fd` was just opened and nothing else owns it.
        Ok(unsafe { fs::File::from_raw_fd(fd) })
    }

    fn child_dir(&self, name: &str) -> Option<Self> {
        self.open_at(name, true).map(Self)
    }

    /// The folder `name` in this one: `Ok(None)` when nothing has that name,
    /// `Err(())` when something does but is not a plain folder (a link, a
    /// file) — never followed either way.
    pub(crate) fn lookup_dir(&self, name: &str) -> Result<Option<Self>, ()> {
        let flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_DIRECTORY | libc::O_NONBLOCK | libc::O_CLOEXEC;
        match self.openat(name, flags, 0) {
            Ok(dir) => Ok(Some(Self(dir))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(()),
        }
    }

    /// Creates the folder `name` here unless something already has that name
    /// (`mkdirat` never follows a link at it). Open it with [`Self::lookup_dir`],
    /// which refuses a link standing there.
    pub(crate) fn create_dir(&self, name: &str) -> std::io::Result<()> {
        match self.create_new_dir(name) {
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
            made => made,
        }
    }

    /// A new folder `name` here, or `AlreadyExists` when anything already
    /// has that name — the phone's **New folder**, which must know it made it.
    pub(crate) fn create_new_dir(&self, name: &str) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        let c_name = segment_cstr(name)?;
        // SAFETY: a live directory descriptor and a NUL-terminated name.
        if unsafe { libc::mkdirat(self.0.as_raw_fd(), c_name.as_ptr(), 0o777) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    /// A new regular file `name` here, for writing: never an existing name
    /// (`AlreadyExists`), never through a link (`O_EXCL` does not follow one).
    pub(crate) fn create_file(&self, name: &str) -> std::io::Result<fs::File> {
        let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC;
        self.openat(name, flags, 0o666)
    }

    /// A new symbolic link `name` here pointing at `target`, written as it is
    /// (`symlinkat` never follows a link at the name, and refuses an existing
    /// one with `AlreadyExists`). Unix only: the Windows twin has none.
    pub(crate) fn create_symlink(&self, name: &str, target: &Path) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;
        let c_name = segment_cstr(name)?;
        let c_target = std::ffi::CString::new(target.as_os_str().as_bytes())
            .map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidInput))?;
        // SAFETY: two NUL-terminated strings and a live directory descriptor.
        if unsafe { libc::symlinkat(c_target.as_ptr(), self.0.as_raw_fd(), c_name.as_ptr()) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    /// The held folder's own handle, for its metadata.
    pub(crate) fn into_file(self) -> fs::File {
        self.0
    }

    /// The regular file `name` in this one, opened for reading, with its
    /// metadata: `Ok(None)` when nothing has that name, `Err(())` when
    /// something does but is not a plain file (a link, a folder, a FIFO) —
    /// never followed either way. The Windows twin has the same contract.
    pub(crate) fn lookup_file(&self, name: &str) -> Result<Option<(fs::File, fs::Metadata)>, ()> {
        let flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
        match self.openat(name, flags, 0) {
            Ok(file) => match file.metadata() {
                Ok(meta) if meta.is_file() => Ok(Some((file, meta))),
                _ => Err(()),
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(()),
        }
    }

    /// The existing regular file `name` here, opened for writing and emptied
    /// — an in-place save that keeps its inode, owner and mode. `Ok(None)`
    /// when nothing has that name. A link at the name (dangling or not) is
    /// refused, never followed, and so is anything but a regular file; the
    /// file is truncated only after its own descriptor proved it regular.
    pub(crate) fn open_existing_for_write(&self, name: &str) -> Result<Option<fs::File>, WriteRefusal> {
        self.open_existing(name, true)
    }

    /// [`Self::open_existing_for_write`] for reading and appending: the same
    /// refusals, and the file is left as it is (the phone's PDF remarks,
    /// `remarks.rs`, append an incremental update).
    pub(crate) fn open_existing_for_update(&self, name: &str) -> Result<Option<fs::File>, WriteRefusal> {
        self.open_existing(name, false)
    }

    fn open_existing(&self, name: &str, truncate: bool) -> Result<Option<fs::File>, WriteRefusal> {
        // Non-blocking, so a FIFO swapped in is refused below, not waited on.
        let access = if truncate { libc::O_WRONLY } else { libc::O_RDWR };
        let flags = access | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
        let file = match self.openat(name, flags, 0) {
            Ok(file) => file,
            Err(error) => {
                return match error.raw_os_error() {
                    Some(libc::ENOENT) => Ok(None),
                    // `O_NOFOLLOW` on a link: ELOOP (EMLINK on the BSD lineage).
                    Some(libc::ELOOP) | Some(libc::EMLINK) => Err(WriteRefusal::Link),
                    // A folder, or a FIFO nobody reads.
                    Some(libc::EISDIR) | Some(libc::ENXIO) => Err(WriteRefusal::NotFile),
                    _ => Err(WriteRefusal::Io(error)),
                }
            }
        };
        let meta = file.metadata().map_err(WriteRefusal::Io)?;
        if !meta.is_file() {
            return Err(WriteRefusal::NotFile);
        }
        if truncate {
            file.set_len(0).map_err(WriteRefusal::Io)?;
        }
        Ok(Some(file))
    }

    /// Unlinks `name` in this folder — a link itself, never what it points at.
    pub(super) fn remove_file(&self, name: &str) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        let c_name = segment_cstr(name)?;
        // SAFETY: a live directory descriptor and a NUL-terminated name.
        if unsafe { libc::unlinkat(self.0.as_raw_fd(), c_name.as_ptr(), 0) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    /// Removes the empty folder `name` in this one (`AT_REMOVEDIR` refuses a
    /// link at the name and a folder with anything in it).
    pub(super) fn remove_empty_dir(&self, name: &str) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        let c_name = segment_cstr(name)?;
        // SAFETY: a live directory descriptor and a NUL-terminated name.
        if unsafe { libc::unlinkat(self.0.as_raw_fd(), c_name.as_ptr(), libc::AT_REMOVEDIR) } == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    fn child_dir_meta(&self, name: &str) -> Option<fs::Metadata> {
        self.child_dir(name)?.0.metadata().ok()
    }

    pub(super) fn open_file(&self, name: &str) -> Option<(fs::File, fs::Metadata)> {
        let file = self.open_at(name, false)?;
        let meta = file.metadata().ok()?;
        meta.is_file().then_some((file, meta))
    }

    /// The folders and regular files in this folder, named, `true` for a
    /// folder. Links and anything else are left out without being followed.
    pub(super) fn entries(&self) -> Result<Vec<(String, bool)>, FilesError> {
        let mut out = Vec::new();
        self.each_entry(|name, is_dir| {
            out.push((name.to_owned(), is_dir));
            ControlFlow::Continue(())
        })?;
        Ok(out)
    }

    /// [`Self::entries`] one at a time, read only until `visit` breaks — what
    /// a folder's item count stops early on. Names are the caller's to
    /// filter: here `.` and `..` reach `visit` too.
    pub(super) fn each_entry(&self, mut visit: impl FnMut(&str, bool) -> ControlFlow<()>) -> Result<(), FilesError> {
        use std::os::fd::AsRawFd;
        let os_error = || FilesError::Io(std::io::Error::last_os_error().to_string());
        // SAFETY: `fdopendir` takes ownership of a descriptor of its own.
        let fd = unsafe { libc::dup(self.0.as_raw_fd()) };
        if fd < 0 {
            return Err(os_error());
        }
        // SAFETY: `fd` is a directory descriptor this function owns.
        let stream = unsafe { libc::fdopendir(fd) };
        if stream.is_null() {
            let error = os_error();
            // SAFETY: `fdopendir` failed, so `fd` is still ours to close.
            unsafe { libc::close(fd) };
            return Err(error);
        }
        // SAFETY: `stream` is open; the duplicate shares this folder's offset.
        unsafe { libc::rewinddir(stream) };
        loop {
            // SAFETY: `stream` is open, and each entry is read before the next call.
            let entry = unsafe { libc::readdir(stream) };
            if entry.is_null() {
                break;
            }
            // SAFETY: `readdir` returned a live entry with a NUL-terminated name.
            let (name, kind) = unsafe { (std::ffi::CStr::from_ptr((*entry).d_name.as_ptr()), (*entry).d_type) };
            let Ok(name) = name.to_str() else { continue };
            let is_dir = match kind {
                libc::DT_DIR => true,
                libc::DT_REG => false,
                // A filesystem that does not say: ask, still without following.
                libc::DT_UNKNOWN => match self.kind_of(name) {
                    Some(is_dir) => is_dir,
                    None => continue,
                },
                _ => continue,
            };
            if visit(name, is_dir).is_break() {
                break;
            }
        }
        // SAFETY: `stream` is open and is not used again.
        unsafe { libc::closedir(stream) };
        Ok(())
    }

    /// Whether `name` is a folder (`Some(true)`) or a regular file, by
    /// `fstatat` without following a link; `None` for anything else.
    fn kind_of(&self, name: &str) -> Option<bool> {
        use std::os::fd::AsRawFd;
        let c_name = segment_cstr(name).ok()?;
        let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: a live directory descriptor, a NUL-terminated name, and room for the result.
        let found = unsafe {
            libc::fstatat(self.0.as_raw_fd(), c_name.as_ptr(), stat.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW)
        };
        if found != 0 {
            return None;
        }
        // SAFETY: `fstatat` succeeded and filled it.
        let mode = unsafe { stat.assume_init() }.st_mode & libc::S_IFMT;
        match mode {
            libc::S_IFDIR => Some(true),
            libc::S_IFREG => Some(false),
            _ => None,
        }
    }
}

/// Why a held folder would not hand out a name for an in-place write
/// ([`ProjectDir::open_existing_for_write`]).
#[derive(Debug)]
pub(crate) enum WriteRefusal {
    /// A symbolic link (dangling or not), a junction or another link-type
    /// (name-surrogate) reparse point; a OneDrive placeholder is no link.
    Link,
    /// A folder, FIFO, socket or device — anything but a regular file.
    NotFile,
    Io(std::io::Error),
}

/// One [`plain_segment`] as the C string `openat` and friends take; anything
/// else is refused before a system call sees it.
#[cfg(unix)]
fn segment_cstr(name: &str) -> std::io::Result<std::ffi::CString> {
    plain_segment(name)
        .then(|| std::ffi::CString::new(name).ok())
        .flatten()
        .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::InvalidInput))
}

#[cfg(windows)]
#[path = "files_windows.rs"]
mod windows;
#[cfg(windows)]
pub(crate) use windows::ProjectDir;

/// The volume and file id of what `path` names, a link followed: Windows'
/// `(dev, ino)`, the same pair is the same file.
#[cfg(windows)]
pub(crate) fn file_identity(path: &Path) -> std::io::Result<(u64, u128)> {
    windows::path_identity(path).map(|(volume, id)| (volume, u128::from_le_bytes(id)))
}

/// [`file_identity`] of an already opened file, taken from its handle.
#[cfg(windows)]
pub(crate) fn handle_identity(file: &fs::File) -> std::io::Result<(u64, u128)> {
    windows::identity(file).map(|(volume, id)| (volume, u128::from_le_bytes(id)))
}

pub(super) fn child(rel: &str, name: &str) -> String {
    if rel.is_empty() { name.to_string() } else { format!("{rel}/{name}") }
}

/// Which of a folder's kept names git ignores, by one hardened `git
/// check-ignore` over all of them — what puts a row in the phone's collapsed
/// "gitignored" section, as on the desktop tree. A tracked file is never
/// ignored (check-ignore reads the index), and a folder counts only when it is
/// ignored itself, not when something inside it is. A folder outside any
/// repo has no names; `None` when git could not answer (no git, a refused or
/// damaged repo) — a display hint, never a gate, but not "none ignored".
pub(crate) fn ignored_names(root: &Path, rel: &str, found: &[(bool, String)]) -> Option<HashSet<String>> {
    if found.is_empty() {
        return Some(HashSet::new());
    }
    let mut input = Vec::new();
    for (_, name) in found {
        // `./` first, so a leaf like `:(top)x` is a name, not pathspec magic
        // (which check-ignore refuses outright, failing the whole folder).
        input.extend_from_slice(b"./");
        input.extend_from_slice(child(rel, name).as_bytes());
        input.push(0);
    }
    // Fed from a thread (git answers while it reads, so a full pipe either
    // way would stall both ends), and bounded (#2349): a FIFO `.gitignore`
    // must not hang the phone's listing.
    let ran = crate::services::git_bounded::run(
        &mut crate::services::git_hardened::hardened_git_command_in(root, &["check-ignore", "-z", "--stdin"]),
        crate::services::git_bounded::Opts { stdin: Some(input), ..Default::default() },
    );
    // Exit 0: some are ignored; 1: none; 128: not a repo, or git refused.
    let out = ran.ok()?.output;
    if !out.status.success() {
        return match out.status.code() {
            Some(1) => Some(HashSet::new()),
            _ => match crate::services::git_hardened::failed_read(&out) {
                Some(crate::services::git_hardened::ReadFailure::NotARepo) => Some(HashSet::new()),
                _ => None,
            },
        };
    }
    let prefix = if rel.is_empty() { "./".to_string() } else { format!("./{rel}/") };
    Some(
        out.stdout
            .split(|&byte| byte == 0)
            .filter_map(|path| std::str::from_utf8(path).ok())
            .filter_map(|path| path.trim_end_matches('/').strip_prefix(prefix.as_str()))
            .filter(|name| !name.is_empty() && !name.contains('/'))
            .map(str::to_owned)
            .collect(),
    )
}

/// How many children of the held folder `dir` its own listing would row
/// (folders and regular files under a [`valid_segment`] name, never through a
/// link), counted to `MAX_ENTRIES + 1` at most. Every name read is charged to
/// `budget`; `None` when it ran out before the count was settled, or the
/// folder could not be read.
fn item_count(dir: &ProjectDir, budget: &mut usize) -> Option<u32> {
    let mut items = 0usize;
    let mut settled = true;
    dir.each_entry(|name, _| {
        if *budget == 0 {
            settled = false;
            return ControlFlow::Break(());
        }
        *budget -= 1;
        if valid_segment(name) {
            items += 1;
            if items > MAX_ENTRIES {
                return ControlFlow::Break(());
            }
        }
        ControlFlow::Continue(())
    })
    .ok()?;
    settled.then(|| u32::try_from(items).ok()).flatten()
}

/// One folder of the project, folders first, then by name. Links, sockets and
/// the like are not listed; neither are hidden names or names the browser
/// could not resolve again. Only the kept entries are opened to sniff a type.
/// Each folder row carries its item count while [`ITEM_SCAN_BUDGET`] lasts.
pub fn list(root: &Path, rel: &str, host_key: &[u8], raw_id: &str) -> Result<Listing, FilesError> {
    list_with_budget(root, rel, host_key, raw_id, ITEM_SCAN_BUDGET)
}

/// [`list`] with the names its folders' item counts may read.
fn list_with_budget(root: &Path, rel: &str, host_key: &[u8], raw_id: &str, mut budget: usize) -> Result<Listing, FilesError> {
    let dir = ProjectDir::open(root, rel)?;
    let mut found: Vec<(bool, String)> = dir
        .entries()?
        .into_iter()
        .filter(|(name, _)| valid_segment(name))
        .map(|(name, is_dir)| (is_dir, name))
        .collect();
    found.sort_by(|(a_dir, a), (b_dir, b)| {
        b_dir.cmp(a_dir).then_with(|| a.to_lowercase().cmp(&b.to_lowercase())).then_with(|| a.cmp(b))
    });
    let truncated = found.len() > MAX_ENTRIES;
    found.truncate(MAX_ENTRIES);
    let ignored = ignored_names(root, rel, &found);
    let git_unread = ignored.is_none();
    let ignored = ignored.unwrap_or_default();
    let mut entries = Vec::with_capacity(found.len());
    for (is_dir, name) in found {
        // Swapped for a link or removed since the listing: not listed.
        let (kind, size, meta, items) = if is_dir {
            // One held handle for the row and its count: the folder counted
            // is the one whose times are shown.
            let Some(sub) = dir.child_dir(&name) else { continue };
            let items = if budget > 0 { item_count(&sub, &mut budget) } else { None };
            let Ok(meta) = sub.into_file().metadata() else { continue };
            ("dir", 0, meta, items)
        } else {
            let Some((file, meta)) = dir.open_file(&name) else { continue };
            let Some((_file, meta, kind)) = outbox::sniff_opened(file, meta) else { continue };
            (kind, meta.len(), meta, None)
        };
        let modified = meta.modified().map(outbox::unix_secs).unwrap_or(0);
        let created = meta.created().ok().map(outbox::unix_secs).filter(|&secs| secs > 0);
        let ignored = ignored.contains(&name);
        entries.push(Entry { token: seal(host_key, raw_id, &child(rel, &name))?, name, kind, size, modified, created, ignored, items });
    }
    Ok(Listing { entries, truncated, git_unread })
}

/// One file of the project as its folder's listing would row it, or `None`
/// when it is not a regular file reached with no link on the way (or names
/// something the browser hides), or when no token can be sealed for it (the
/// OS has no randomness). What the phone needs to open a file it was not
/// browsing to — the Focus banner of an agent's markup question.
pub fn entry(root: &Path, rel: &str, host_key: &[u8], raw_id: &str) -> Option<Entry> {
    if rel.is_empty() || !valid_rel(rel) {
        return None;
    }
    let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    let dir = ProjectDir::open(root, parent).ok()?;
    let (file, meta) = dir.open_file(name)?;
    let (_file, meta, kind) = outbox::sniff_opened(file, meta)?;
    let modified = meta.modified().map(outbox::unix_secs).unwrap_or(0);
    let created = meta.created().ok().map(outbox::unix_secs).filter(|&secs| secs > 0);
    Some(Entry { token: seal(host_key, raw_id, rel).ok()?, name: name.to_string(), kind, size: meta.len(), modified, created, ignored: false, items: None })
}

/// One file opened to be served to the phone (`serve::from_file`): the
/// descriptor just proven, rewound; its metadata; its kind; and how many of
/// its bytes may be served — all of them, except a text longer than
/// `MAX_OUTBOX_FILE`, which is served as its head.
pub struct Served {
    pub file: fs::File,
    pub meta: fs::Metadata,
    pub kind: &'static str,
    pub len: u64,
}

/// The file `rel` names, opened from the root one checked name at a time
/// with no link on the way, typed by its head ([`Served`]). No size cap: the
/// body is streamed from this descriptor, never read whole.
pub fn open_served(root: &Path, rel: &str) -> Result<Served, FilesError> {
    if rel.is_empty() || !valid_rel(rel) {
        return Err(FilesError::NotFound);
    }
    let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    let dir = ProjectDir::open(root, parent)?;
    let Some((mut file, meta, kind)) = dir.open_file(name).and_then(|(file, meta)| outbox::sniff_opened(file, meta)) else {
        return Err(FilesError::NotFound);
    };
    // Keep the descriptor just proven: never reopen a replaceable leaf.
    file.rewind().map_err(|e| FilesError::Io(e.to_string()))?;
    let len = if kind.starts_with("text/") { meta.len().min(MAX_OUTBOX_FILE) } else { meta.len() };
    Ok(Served { file, meta, kind, len })
}

/// One file's bytes and media type, read whole (Mark up's sources). Text
/// longer than `MAX_OUTBOX_FILE` is answered with its head — a long log is
/// still worth its first pages; any other kind that large is `TooLarge`.
pub fn read(root: &Path, rel: &str) -> Result<(Vec<u8>, &'static str), FilesError> {
    let Served { file, meta, kind, .. } = open_served(root, rel)?;
    if meta.len() > MAX_OUTBOX_FILE && !kind.starts_with("text/") {
        return Err(FilesError::TooLarge);
    }
    let mut bytes = Vec::with_capacity(meta.len().min(MAX_OUTBOX_FILE) as usize);
    file.take(MAX_OUTBOX_FILE)
        .read_to_end(&mut bytes)
        .map_err(|e| FilesError::Io(e.to_string()))?;
    Ok((bytes, kind))
}

/// Whether `rel` names a regular file of the project, reached from the root
/// one checked name at a time with no link on the way — what [`read`] would
/// open, without reading it.
pub fn exists(root: &Path, rel: &str) -> bool {
    if rel.is_empty() || !valid_rel(rel) {
        return false;
    }
    let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    ProjectDir::open(root, parent).ok().and_then(|dir| dir.open_file(name)).is_some()
}

/// The most hits one search answers; `truncated` says there were more.
pub const MAX_HITS: usize = 200;
/// The longest query a search takes, in bytes — the project list's bound.
pub const MAX_QUERY: usize = 80;
/// How many paths a search weighs before it stops and says `truncated`: a
/// walk of a tree git does not list has to end somewhere.
const MAX_SCANNED: usize = 50_000;
/// How much of `git ls-files` a search reads.
const MAX_LISTING_BYTES: u64 = 16 * 1024 * 1024;

/// One folder on a hit's way down from the project root, as the drawer's
/// trail holds it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Crumb {
    pub token: String,
    pub name: String,
}

/// A file or folder whose name matched: its row as its folder's listing would
/// give it, and the folders above it, so the drawer can stand where it is.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Hit {
    #[serde(flatten)]
    pub entry: Entry,
    /// From the root's first folder down to the hit's own; empty at the root.
    pub trail: Vec<Crumb>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Found {
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

/// How well a leaf matches the query's words, lower is better, or `None`
/// when some word is not in it: the whole name (or the name before its
/// extension), then a name starting with the first word, then anywhere.
pub(super) fn rank(name: &str, words: &[String]) -> Option<u8> {
    let lower = name.to_lowercase();
    if !words.iter().all(|word| lower.contains(word.as_str())) {
        return None;
    }
    let whole = words.join(" ");
    let stem = lower.rsplit_once('.').map_or(lower.as_str(), |(stem, _)| stem);
    Some(if lower == whole || stem == whole {
        0
    } else if lower.starts_with(words[0].as_str()) {
        1
    } else {
        2
    })
}

/// What git lists under the root — tracked files and untracked ones it does
/// not ignore — as project-relative paths, or `None` when the root is not in
/// a repo, git fails, or lists nothing. The `bool` is whether the listing
/// was cut at [`MAX_LISTING_BYTES`].
fn git_paths(root: &Path) -> Option<(Vec<String>, bool)> {
    // Bounded (#2349): stopped at the cap, or at the timeout when a FIFO
    // ignore file blocks it.
    let ran = crate::services::git_bounded::run(
        &mut crate::services::git_hardened::hardened_git_command_in(
            root,
            &["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        ),
        crate::services::git_bounded::Opts { stdout_cap: Some(MAX_LISTING_BYTES), ..Default::default() },
    )
    .ok()?;
    let (out, cut) = (ran.output.stdout, ran.cut);
    if !cut && !ran.output.status.success() {
        return None;
    }
    let mut paths: Vec<String> = out
        .split(|&byte| byte == 0)
        .filter_map(|path| std::str::from_utf8(path).ok())
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
        .collect();
    // A cut listing ends mid-path.
    if cut {
        paths.pop();
    }
    (!paths.is_empty()).then_some((paths, cut))
}

/// Folders a walk that includes what git ignores never goes into: build
/// caches and installed packages that would eat [`MAX_SCANNED`] before the
/// generated files worth finding (`build/`, `out/`, `dist/`) are reached.
/// The remote side's walk skips the same (`host_files`).
pub(super) const WALK_SKIP: &[&str] = &["node_modules", "target", "__pycache__", ".venv", "venv", ".cache", ".tox", ".mypy_cache", ".pytest_cache"];

/// Every folder and file below `under` (the root when empty), breadth first,
/// the way the drawer would list them (no links, no hidden names), not into a
/// folder named in `skip`, until [`MAX_SCANNED`]. The `bool` is whether it
/// stopped there.
pub(super) fn walked_paths(root: &Path, under: &str, skip: &[&str]) -> Result<(Vec<(String, bool)>, bool), FilesError> {
    let mut found = Vec::new();
    let mut folders = std::collections::VecDeque::from([under.to_string()]);
    while let Some(rel) = folders.pop_front() {
        // Gone or swapped for a link since its parent was read: left out.
        let Ok(dir) = ProjectDir::open(root, &rel) else { continue };
        for (name, is_dir) in dir.entries()? {
            if !valid_segment(&name) {
                continue;
            }
            if found.len() >= MAX_SCANNED {
                return Ok((found, true));
            }
            let path = child(&rel, &name);
            if is_dir && !skip.contains(&name.as_str()) {
                folders.push_back(path.clone());
            }
            found.push((path, is_dir));
        }
    }
    Ok((found, false))
}

/// The file or folder `rel` names, as its folder's listing would row it
/// (never `ignored`, no item count): what the phone's favorites, recents and
/// Reload look up instead of listing the whole folder again. `None` for
/// anything [`entry`] and [`dir_entry`] would not answer.
pub fn lookup(root: &Path, rel: &str, host_key: &[u8], raw_id: &str) -> Option<Entry> {
    entry(root, rel, host_key, raw_id).or_else(|| dir_entry(root, rel, host_key, raw_id))
}

/// A folder of the project as its parent's listing would row it.
fn dir_entry(root: &Path, rel: &str, host_key: &[u8], raw_id: &str) -> Option<Entry> {
    if rel.is_empty() || !valid_rel(rel) {
        return None;
    }
    let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    let meta = ProjectDir::open(root, parent).ok()?.child_dir_meta(name)?;
    let modified = meta.modified().map(outbox::unix_secs).unwrap_or(0);
    let created = meta.created().ok().map(outbox::unix_secs).filter(|&secs| secs > 0);
    Some(Entry { token: seal(host_key, raw_id, rel).ok()?, name: name.to_string(), kind: "dir", size: 0, modified, created, ignored: false, items: None })
}

/// The project's files and folders whose names hold every word of `query`
/// (any case), best match first, then the shallower, then by path. In a git
/// repo the names come from git — what it ignores (`target/`,
/// `node_modules/`) is not searched — and anywhere else from a bounded walk.
/// Each hit is proven again as [`entry`] proves a file, so a path git names
/// through a link, or one that is hidden, is never answered.
pub fn search(root: &Path, query: &str, host_key: &[u8], raw_id: &str) -> Result<Found, FilesError> {
    search_in(root, query, host_key, raw_id, &SearchScope::default())
}

/// Where a search looks: inside the folder `under` (the whole project when
/// empty), and with `ignored` what git ignores too — by a walk (not into
/// [`WALK_SKIP`]) rather than git's listing.
#[derive(Debug, Default, Clone)]
pub struct SearchScope {
    pub under: String,
    pub ignored: bool,
}

/// [`search`] within a [`SearchScope`]. A hit is strictly inside `under`; the
/// folder itself is not one.
pub fn search_in(root: &Path, query: &str, host_key: &[u8], raw_id: &str, scope: &SearchScope) -> Result<Found, FilesError> {
    canonical_root(root)?;
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() || !valid_rel(&scope.under) {
        return Ok(Found { hits: Vec::new(), truncated: false });
    }
    let inside = |rel: &str| scope.under.is_empty() || rel.strip_prefix(scope.under.as_str()).is_some_and(|rest| rest.starts_with('/'));
    let listed = if scope.ignored { None } else { git_paths(root) };
    let (candidates, mut truncated) = match listed {
        Some((paths, cut)) => {
            let mut seen = HashSet::new();
            let mut candidates = Vec::new();
            for path in paths {
                if !valid_rel(&path) {
                    continue;
                }
                // The folders on the way are candidates too, each once.
                let mut end = 0;
                while let Some(slash) = path[end..].find('/') {
                    end += slash;
                    if seen.insert(path[..end].to_string()) {
                        candidates.push((path[..end].to_string(), true));
                    }
                    end += 1;
                }
                candidates.push((path, false));
            }
            (candidates, cut)
        }
        None if scope.ignored => walked_paths(root, &scope.under, WALK_SKIP)?,
        None => walked_paths(root, &scope.under, &[])?,
    };
    let mut matched: Vec<(u8, usize, String, bool)> = candidates
        .into_iter()
        .filter(|(rel, _)| inside(rel))
        .filter_map(|(rel, is_dir)| {
            let leaf = rel.rsplit('/').next().unwrap_or(&rel);
            let score = rank(leaf, &words)?;
            Some((score, rel.matches('/').count(), rel, is_dir))
        })
        .collect();
    matched.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)).then_with(|| a.2.to_lowercase().cmp(&b.2.to_lowercase())));
    let mut hits = Vec::new();
    for (_, _, rel, is_dir) in matched {
        if hits.len() == MAX_HITS {
            truncated = true;
            break;
        }
        let proven = if is_dir { dir_entry(root, &rel, host_key, raw_id) } else { entry(root, &rel, host_key, raw_id) };
        let Some(entry) = proven else { continue };
        let mut trail = Vec::new();
        let mut end = 0;
        while let Some(slash) = rel[end..].find('/') {
            let start = end;
            end += slash;
            trail.push(Crumb { token: seal(host_key, raw_id, &rel[..end])?, name: rel[start..end].to_string() });
            end += 1;
        }
        hits.push(Hit { entry, trail });
    }
    Ok(Found { hits, truncated })
}

#[cfg(test)]
mod tests;
