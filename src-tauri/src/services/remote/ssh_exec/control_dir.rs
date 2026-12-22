//! Where the ssh ControlMaster sockets live, decided in one place: the folder
//! used ([`control_dir`]) and every folder it could be
//! ([`possible_control_dirs`], which the Seatbelt profiles deny).

use std::path::PathBuf;

use crate::storage;

/// Directory holding ssh ControlMaster sockets, created on demand.
/// `<state_dir>/ssh-control` (e.g. `~/.local/share/tabtivity/ssh-control`). The
/// single shared `cm-%C` master socket here is reused by every remote path —
/// agent tabs, the pooled SFTP session (`services::remote`/`services::sftp`),
/// git-over-ssh, and an interactive login — so authentication happens once.
///
/// Where that path is too long for a socket (see [`pick_control_dir`]) it is
/// `$XDG_RUNTIME_DIR/tabtivity-ssh` instead, created here: the runtime dir is
/// emptied at every login, and not every master spawn creates the dir first.
/// A fenced agent sees neither: the Linux fence mounts a tmpfs over `/run` and
/// replaces `$HOME`, and every Seatbelt profile denies each folder this could
/// be (`agent_fence::seatbelt_hidden`, gap 175).
pub(crate) fn control_dir() -> PathBuf {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_dir());
    let dir = pick_control_dir(runtime.as_deref(), &storage::state_dir(), private_tmp_control_dir);
    #[cfg(unix)]
    if runtime.as_deref().is_some_and(|rt| dir.starts_with(rt)) && !dir.is_dir() {
        use std::os::unix::fs::DirBuilderExt;
        let _ = std::fs::DirBuilder::new().mode(0o700).create(&dir);
    }
    dir
}

/// The longest path `bind(2)` accepts for a Unix socket: `sun_path` holds 108
/// bytes on Linux and 104 on macOS/BSD, the terminating NUL included.
pub(super) const SOCKET_PATH_MAX: usize = if cfg!(target_os = "linux") { 107 } else { 103 };

/// What a master adds to the control dir: `/cm-` and the 40 hex digits of `%C`,
/// and OpenSSH first binds the socket under a temporary `.<16 random chars>`
/// name beside it. When that bind fails the master exits after logging in, so a
/// project's connection fails while a plain `ssh` to the same host works.
pub(super) const CONTROL_SOCKET_SUFFIX: usize = "/cm-".len() + 40 + ".".len() + 16;

/// `<state_dir>/ssh-control` where the master's socket fits under it, else
/// `<runtime>/tabtivity-ssh`. The rename made the state dir three bytes longer, which
/// pushed `/home/<user>/.local/share/<slug>/ssh-control` past the limit for
/// any user name over five letters (over eight before).
///
/// With neither — the server daemon (hosted plan §3.1): a system unit gets no
/// `$XDG_RUNTIME_DIR`, and its state dir `~/.local/share/<slug>-server` never
/// leaves room — `private_tmp` is asked for `/tmp/<slug>-ssh-<uid>`, used
/// only when it is a directory this uid owns with mode `0700` (the daemon's
/// `/tmp` is its unit's private one). On Linux a fenced tab gets its own
/// `/tmp`; on macOS `/tmp` is shared and writable there, and only the profile's
/// deny keeps the folder from a fenced agent.
pub(super) fn pick_control_dir(
    runtime: Option<&std::path::Path>,
    state_dir: &std::path::Path,
    private_tmp: impl FnOnce() -> Option<PathBuf>,
) -> PathBuf {
    let fits = |dir: &std::path::Path| dir.as_os_str().len() + CONTROL_SOCKET_SUFFIX <= SOCKET_PATH_MAX;
    let in_state = state_control_dir(state_dir);
    if fits(&in_state) {
        return in_state;
    }
    match runtime.filter(|rt| rt.is_absolute()) {
        Some(rt) if fits(&runtime_control_dir(rt)) => runtime_control_dir(rt),
        _ => private_tmp().filter(|dir| fits(dir)).unwrap_or(in_state),
    }
}

/// `/tmp/<slug>-ssh-<uid>`, created `0700`, and returned only when it is a
/// real directory (not a link) owned by this uid that no one else can enter
/// — on a shared `/tmp` another account could have made it first.
#[cfg(unix)]
fn private_tmp_control_dir() -> Option<PathBuf> {
    use std::os::unix::fs::DirBuilderExt;
    // SAFETY: geteuid has no preconditions.
    let uid = unsafe { libc::geteuid() };
    let dir = PathBuf::from(tmp_control_dir(uid));
    let _ = std::fs::DirBuilder::new().mode(0o700).create(&dir);
    owned_private_dir(&dir, uid).then_some(dir)
}

#[cfg(not(unix))]
fn private_tmp_control_dir() -> Option<PathBuf> {
    None
}

#[cfg(unix)]
pub(super) fn owned_private_dir(dir: &std::path::Path, uid: u32) -> bool {
    use std::os::unix::fs::MetadataExt;
    std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0)
}

fn state_control_dir(state_dir: &std::path::Path) -> PathBuf {
    state_dir.join("ssh-control")
}

fn runtime_control_dir(runtime: &std::path::Path) -> PathBuf {
    runtime.join(concat!(crate::app_slug!(), "-ssh"))
}

/// A `String`, not a joined path: the same text on every system.
#[cfg(any(unix, test))]
fn tmp_control_dir(uid: u32) -> String {
    format!("/tmp/{}-ssh-{uid}", crate::app_slug!())
}

/// Every folder [`control_dir`] could pick on this machine, whether or not it
/// exists. Creates nothing and asks the disk nothing.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn possible_control_dirs() -> Vec<PathBuf> {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
    // SAFETY: geteuid has no preconditions.
    #[cfg(unix)]
    let uid = unsafe { libc::geteuid() };
    #[cfg(not(unix))]
    let uid = 0;
    possible_control_dirs_in(runtime.as_deref(), &storage::state_dir(), uid)
}

/// [`possible_control_dirs`] with its inputs as parameters.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn possible_control_dirs_in(runtime: Option<&std::path::Path>, state_dir: &std::path::Path, uid: u32) -> Vec<PathBuf> {
    let mut dirs = vec![PathBuf::from(tmp_control_dir(uid)), state_control_dir(state_dir)];
    dirs.extend(runtime.filter(|rt| rt.is_absolute()).map(runtime_control_dir));
    dirs
}
