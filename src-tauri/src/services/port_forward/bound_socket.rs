//! A runtime forward's local socket with the identity it had when ssh bound it
//! (gap 176): its device and inode, read without following links. Every dial
//! compares them first, so a socket renamed onto the path, a link or a plain
//! file there is never sent a request or a key.
//!
//! Device and inode are enough while the forward lives: the listening master
//! holds the inode, so no new file can be given it.
//!
//! The check and the connect are two steps on a path. A dialler that owns its
//! stream checks again after connecting; the API proxy's client cannot, and
//! checks right before it dials. The identity itself is read just after ssh
//! reports the bind, not by ssh. Both windows are the reason the folder is
//! also hidden from every fence (`agent_fence::seatbelt_hidden`).

use std::path::{Path, PathBuf};

/// The socket at a path, as it was when recorded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoundSocket {
    path: PathBuf,
    /// `(dev, ino)`; `None`: no socket was there, and none is ever dialled.
    id: Option<(u64, u64)>,
}

impl BoundSocket {
    /// Record what is at `path` now.
    pub fn record(path: &Path) -> Self {
        Self { path: path.to_path_buf(), id: identity(path) }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Whether the very socket recorded is still at the path.
    pub fn intact(&self) -> bool {
        self.id.is_some() && identity(&self.path) == self.id
    }

    /// Whether a socket was recorded and is no longer the one at the path.
    pub fn replaced(&self) -> bool {
        self.id.is_some() && !self.intact()
    }
}

/// `(dev, ino)` of the Unix socket at `path` itself (a link to one is not).
/// Always `None` on a system without them.
fn identity(path: &Path) -> Option<(u64, u64)> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{FileTypeExt, MetadataExt};
        let meta = std::fs::symlink_metadata(path).ok()?;
        meta.file_type().is_socket().then(|| (meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}
