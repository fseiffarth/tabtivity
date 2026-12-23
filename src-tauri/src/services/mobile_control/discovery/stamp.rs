//! Whether the catalog's snapshot still says who reaches what.
//!
//! Which scopes a phone reaches is decided by three files of the state dir:
//! `projects.json` and `boxes.json` (each scope's Mobile switch and its list of
//! phones) and `settings.json` (root's and the assistant's switch and phones,
//! the host-wide shell switch). A snapshot is served only while they read as
//! they did when it was built, so a switch turned off, or a phone taken off a
//! list, counts at the phone's next request instead of after `CATALOG_TTL`.
//!
//! What is compared is the files' **contents**. They are written by the window,
//! by this process and by hand, so no counter in one process sees every write;
//! and a file's time and length miss a write in the same tick of a coarse
//! clock, or one that puts the old time back. Three small local files are read
//! per use of the snapshot, as each route reads `settings.json` for its own
//! switches anyway; asking tmux and walking the session files, which the
//! snapshot is there to save, is not done.
//!
//! The rest of a snapshot (the tabs, what is live, the folders) is not looked
//! at here and stays up to `CATALOG_TTL` old.

use std::{fs, io, path::Path};

/// The files `scope_sources` and `shells_open` read.
const FILES: [&str; 3] = ["projects.json", "boxes.json", "settings.json"];

/// The access files' contents, in [`FILES`]' order; `None` for a missing one,
/// which is unlike any that is there.
#[derive(Debug)]
pub(super) struct AccessStamp([Option<Vec<u8>>; FILES.len()]);

impl AccessStamp {
    /// Read **before** the snapshot is built from the same files: a write that
    /// lands in between is then in the snapshot and not in the stamp, which
    /// costs one build too many and never hides the write. `None` when a file
    /// is there but cannot be read: such a snapshot is not served twice.
    pub(super) fn read(state_dir: &Path) -> Option<Self> {
        let mut contents = FILES.map(|_| None);
        for (slot, name) in contents.iter_mut().zip(FILES) {
            *slot = contents_of(&state_dir.join(name)).ok()?;
        }
        Some(Self(contents))
    }

    /// Whether every file still reads the same. One that cannot be read does not.
    pub(super) fn holds(&self, state_dir: &Path) -> bool {
        FILES.iter().zip(&self.0).all(|(name, was)| contents_of(&state_dir.join(name)).is_ok_and(|now| now == *was))
    }
}

fn contents_of(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

impl super::CatalogCache {
    /// The last snapshot whatever its age, while the access files read as they
    /// did when it was built; else a load. For a caller that asks about reach
    /// alone and often (an open terminal, every second and before input): it
    /// pays the three reads, and a build only when one of them changed.
    pub fn load_reach(&mut self, state_dir: &Path, host_key: &[u8]) -> Result<super::Catalog, String> {
        match (self.last_valid.as_ref(), self.stamp.as_ref()) {
            (Some(catalog), Some(stamp)) if stamp.holds(state_dir) => Ok(catalog.clone()),
            _ => self.load_fresh(state_dir, host_key),
        }
    }
}

#[cfg(test)]
impl super::CatalogCache {
    /// Take the access files as they are now for the ones the snapshot was
    /// built from: the state of a request that read the catalog an instant
    /// before they changed, which the routes' own later checks are for.
    pub(in crate::services::mobile_control) fn overlook_changes(&mut self, state_dir: &Path) {
        self.stamp = AccessStamp::read(state_dir);
    }
}
