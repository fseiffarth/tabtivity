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
//! While one of the files cannot be read at all (torn by an editor's save, held
//! for a moment by a rename on Windows), whether it changed is not known. The
//! snapshot then stands in until it is `CATALOG_TTL` old, counted from its build,
//! and after that nothing is served until the file reads again.
//!
//! The rest of a snapshot (the tabs, what is live, the folders) is not looked
//! at here and stays up to `CATALOG_TTL` old.

use std::{fs, io, path::Path};

use super::{Catalog, CatalogCache, ProjectRecord, CATALOG_TTL};

/// The files `scope_sources` and `shells_open` read.
const FILES: [&str; 3] = ["projects.json", "boxes.json", "settings.json"];

/// The access files' contents, in [`FILES`]' order; `None` for a missing one,
/// which is unlike any that is there.
#[derive(Debug)]
pub(super) struct AccessStamp([Option<Vec<u8>>; FILES.len()]);

/// How the access files read against a stamp.
#[derive(PartialEq)]
enum Now {
    Same,
    /// One of them says something else, whatever the others do.
    Changed,
    /// One cannot be read, and the others are the same.
    Unreadable,
}

impl AccessStamp {
    /// Read **before** the snapshot is built from the same files: a write that
    /// lands in between is then in the snapshot and not in the stamp, which
    /// costs one build too many and never hides the write. `Err` when a file
    /// cannot be read ([`readable`]): nothing is built from it.
    pub(super) fn read(state_dir: &Path) -> Result<Self, String> {
        let mut contents = FILES.map(|_| None);
        for (slot, name) in contents.iter_mut().zip(FILES) {
            *slot = contents_of(&state_dir.join(name)).map_err(|e| format!("read {name}: {e}"))?;
            if !readable(name, slot.as_deref()) {
                return Err(format!("{name} cannot be read"));
            }
        }
        Ok(Self(contents))
    }

    fn now(&self, state_dir: &Path) -> Now {
        let mut now = Now::Same;
        for (name, was) in FILES.iter().zip(&self.0) {
            match contents_of(&state_dir.join(name)) {
                Ok(bytes) if bytes == *was => {}
                Ok(bytes) if readable(name, bytes.as_deref()) => return Now::Changed,
                _ => now = Now::Unreadable,
            }
        }
        now
    }

    /// The stamp of a snapshot just built, or `None` when a file moved during
    /// the build: what the build read of it is then not known to be whole.
    pub(super) fn kept(self, state_dir: &Path) -> Option<Self> {
        (self.now(state_dir) == Now::Same).then_some(self)
    }
}

/// Whether a file's contents say anything. `projects.json` is always there and
/// is a list of projects; no `boxes.json` or `settings.json` is a plain "none",
/// and one that is JSON of another shape is read as its readers do.
fn readable(name: &str, contents: Option<&[u8]>) -> bool {
    match (name, contents) {
        ("projects.json", bytes) => bytes.is_some_and(|bytes| serde_json::from_slice::<Vec<ProjectRecord>>(bytes).is_ok()),
        (_, bytes) => bytes.is_none_or(|bytes| serde_json::from_slice::<serde::de::IgnoredAny>(bytes).is_ok()),
    }
}

fn contents_of(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

impl CatalogCache {
    /// The snapshot, if it may still be served: while the access files read the
    /// same, up to `CATALOG_TTL` old (`any_age`: however old) unless a caller
    /// asked for a new one (`invalidate`); while one cannot be read, up to
    /// `CATALOG_TTL` old whatever was asked; once one says something else, not.
    pub(super) fn snapshot(&self, state_dir: &Path, any_age: bool) -> Option<Catalog> {
        let (catalog, stamp) = (self.last_valid.as_ref()?, self.stamp.as_ref()?);
        let young = self.loaded_at.is_some_and(|at| at.elapsed() < CATALOG_TTL);
        let served = match stamp.now(state_dir) {
            Now::Same => any_age || (young && !self.stale),
            Now::Changed => false,
            Now::Unreadable => young,
        };
        served.then(|| catalog.clone())
    }

    /// The last snapshot whatever its age, while the access files read as they
    /// did when it was built; else a load. For a caller that asks about reach
    /// alone and often (an open terminal, every second and before input): it
    /// pays the three reads, and a build only when one of them changed.
    pub fn load_reach(&mut self, state_dir: &Path, host_key: &[u8]) -> Result<Catalog, String> {
        match self.snapshot(state_dir, true) {
            Some(catalog) => Ok(catalog),
            None => self.load_fresh(state_dir, host_key),
        }
    }
}

#[cfg(test)]
impl CatalogCache {
    /// The snapshot, `by` older than it is.
    pub(in crate::services::mobile_control) fn age(&mut self, by: std::time::Duration) {
        self.loaded_at = self.loaded_at.and_then(|at| at.checked_sub(by));
    }

    /// Take the access files as they are now for the ones the snapshot was
    /// built from: the state of a request that read the catalog an instant
    /// before they changed, which the routes' own later checks are for.
    pub(in crate::services::mobile_control) fn overlook_changes(&mut self, state_dir: &Path) {
        self.stamp = AccessStamp::read(state_dir).ok();
    }
}
