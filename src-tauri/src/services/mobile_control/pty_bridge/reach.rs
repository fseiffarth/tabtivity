//! Whether the phone holding an open terminal may still hold it: its session,
//! then what the catalog grants it. Asked on the bridge's one-second tick and
//! before input goes in, so a scope switched off, a phone taken off its list
//! or a shell switch turned off ends the terminal within a second, and nothing
//! typed later than [`INPUT_LOOK`] after it reaches the pane.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use app_core::sync::LockExt;

use crate::services::mobile_control::{
    auth::AuthStore,
    discovery::{Catalog, CatalogCache},
};

/// How long a look stands for the input after it: a burst of keys is one look
/// (three small file reads), typing without a pause at most four a second.
pub(super) const INPUT_LOOK: Duration = Duration::from_millis(250);

/// What one open terminal was granted on, and when that was last asked.
pub(super) struct Reach {
    pub(super) auth: Arc<Mutex<AuthStore>>,
    pub(super) token: String,
    pub(super) catalog: Arc<Mutex<CatalogCache>>,
    pub(super) state_dir: PathBuf,
    pub(super) tab_id: String,
    pub(super) tmux_name: String,
    pub(super) looked: Option<Instant>,
}

impl Reach {
    /// `Err`: the close reason. `whole` also asks whether the session still
    /// lives, off a snapshot at most `CATALOG_TTL` old: past it that is a
    /// build (tmux, the session files), so the tick asks it every fifth
    /// second only. The other looks ask who reaches what, which the access
    /// files alone say (`CatalogCache::load_reach`).
    pub(super) async fn look(&mut self, whole: bool) -> Result<(), &'static str> {
        self.looked = Some(Instant::now());
        // The session's phone: a session never changes device, so this is the
        // phone the upgrade route checked, and the per-phone list is re-read
        // for it below.
        let (device, key, shells) = {
            let mut auth = self.auth.lock_ok();
            let device = auth.authenticate(&self.token);
            let shells = device.as_deref().is_some_and(|device| auth.shells_for(device));
            (device, auth.host_key().to_vec(), shells)
        };
        // Two different facts, told apart on the wire: a session that ran out
        // (a sidecar restart, the idle window) is the phone's to renew
        // silently and come back; a tab the catalog no longer grants is not.
        let Some(device) = device else { return Err("session_expired") };
        // Off the async workers: a load reads files, may fork `tmux ls`, and
        // waits on the catalog mutex behind whoever else does.
        let (catalog, state_dir) = (self.catalog.clone(), self.state_dir.clone());
        let loaded = tokio::task::spawn_blocking(move || {
            let mut catalog = catalog.lock_ok();
            if whole { catalog.load(&state_dir, &key) } else { catalog.load_reach(&state_dir, &key) }
        })
        .await
        .ok()
        .and_then(Result::ok)
        .map(|catalog: Catalog| catalog.for_device(&device, shells));
        let listed = |catalog: &Catalog| catalog.tab(&self.tab_id).is_some_and(|(_, tab)| tab.tmux_name == self.tmux_name);
        if !whole && loaded.as_ref().is_some_and(listed) {
            return Ok(());
        }
        recheck(loaded, &device, shells, &self.tab_id, &self.tmux_name)
    }

    /// Before the phone's input goes in: [`Self::look`] unless one was just made.
    pub(super) async fn before_input(&mut self) -> Result<(), &'static str> {
        if look_due(self.looked, Instant::now()) { self.look(false).await } else { Ok(()) }
    }
}

fn look_due(looked: Option<Instant>, now: Instant) -> bool {
    looked.is_none_or(|at| now.duration_since(at) >= INPUT_LOOK)
}

/// The verdict on one catalog load, for the phone paired
/// as `device`: the tab is still granted to it, or the close reason. A catalog
/// that could not be read at all is not a revocation: that close retries
/// (`closing_retries`). A tmux that merely could not be asked never gets this
/// far — the cache carries its last answer forward — so a tab the catalog no
/// longer lists for this phone (its switch off, or a per-phone list narrowed
/// past it) is the catalog saying no. A host tab it still lists, on the same
/// session, that has gone unavailable closes as `host_offline` when the last
/// round found no master for its host, and as `session_gone` when it found
/// the master but the host's tmux no longer lists the session.
pub(super) fn recheck(loaded: Option<Catalog>, device: &str, shells: bool, tab_id: &str, tmux_name: &str) -> Result<(), &'static str> {
    let Some(catalog) = loaded.map(|catalog| catalog.for_device(device, shells)) else {
        return Err("catalog_unavailable");
    };
    if catalog.grants(tab_id, tmux_name) {
        return Ok(());
    }
    match catalog.tab(tab_id) {
        Some((_, tab)) if tab.place.on_host() && tab.tmux_name == tmux_name => {
            Err(if tab.place.host_ssh().is_some() { "session_gone" } else { "host_offline" })
        }
        _ => Err("access_revoked"),
    }
}

#[cfg(test)]
mod tests;
