//! The process-wide singletons every host manages, and the core's view of them
//! (`app_core::CoreState`): built by the desktop window's `run()` in `lib.rs`,
//! and fresh for a host that is not the window ([`standalone_core_state`]).

use std::sync::{Arc, Mutex};

use crate::commands::apps::{WindowRegistry, WindowRegistryState};
use crate::commands::terminal::RegistryState;
use crate::commands::workspace::{WorkspaceState, WorkspaceStateArc};
use crate::terminal::PtyRegistry;
use crate::{commands, platform, services};

/// The managed singletons as the core sees them (`app_core::CoreState`,
/// hosted plan §3.2). Every value is a clone of the `Arc` Tauri manages too,
/// so a converted command (`tauri_host::Ctx`) and an unconverted one
/// (`State<'_, T>`) share one instance. Keyed by type: two singletons of one
/// type cannot both be managed, and `manage` panics at startup if they are —
/// `core_state_types_are_distinct` holds the list to that.
#[allow(clippy::too_many_arguments)]
fn core_state(
    pty_registry: &RegistryState,
    win_registry: &WindowRegistryState,
    workspace: &WorkspaceStateArc,
    fs_watch: &commands::fs_watch::FsWatchState,
    remote_pool: &services::remote::RemotePoolState,
    sync_manifest: &services::remote_sync::SyncManifestState,
    auto_sync: &services::sync_auto::AutoSyncState,
    git_peer: &services::git_peer::GitPeerRegistry,
    worker_sync: &services::worker_sync::WorkerSyncState,
    disk_scans: &commands::disk_usage::DuScanState,
    mail_state: &commands::mail::MailState,
    caldav_state: &commands::caldav::CalDavState,
    usage_watch: &services::usage_stats::UsageWatchState,
    mobile_desktop: &commands::mobile_control::MobileDesktopState,
    pick_grants: &services::pick_grants::PickGrantsState,
    pdf_clipboard: &commands::pdf_clip::PdfClipboardState,
) -> app_core::CoreState {
    app_core::CoreState::new()
        .manage(pty_registry.clone())
        .manage(win_registry.clone())
        .manage(workspace.clone())
        .manage(fs_watch.clone())
        .manage(remote_pool.clone())
        .manage(sync_manifest.clone())
        .manage(auto_sync.clone())
        .manage(git_peer.clone())
        .manage(worker_sync.clone())
        .manage(disk_scans.clone())
        .manage(mail_state.clone())
        .manage(caldav_state.clone())
        .manage(usage_watch.clone())
        .manage(mobile_desktop.clone())
        .manage(pick_grants.clone())
        .manage(pdf_clipboard.clone())
}

/// The process-wide singletons every host manages (`core_state`), built in
/// one place so the desktop window and a server host (`standalone_core_state`)
/// start from the same list.
pub(crate) struct Singletons {
    pub(crate) pty_registry: RegistryState,
    pub(crate) win_registry: WindowRegistryState,
    pub(crate) workspace: WorkspaceStateArc,
    pub(crate) fs_watch: commands::fs_watch::FsWatchState,
    /// Pooled SSH/SFTP connections, one per active remote project (Phase 0 of
    /// the mount-free remote model). Opened on activation, torn down at exit.
    pub(crate) remote_pool: services::remote::RemotePoolState,
    /// Single-writer cache of per-project sync manifests (SSH-sync Phase 1).
    /// Guards every `sync.json` mutation so concurrent syncs/saves can't
    /// clobber it (G7).
    pub(crate) sync_manifest: services::remote_sync::SyncManifestState,
    /// Registry of per-project auto-sync tasks (started on remote_connect,
    /// stopped on remote_disconnect / app exit). See `services::sync_auto`.
    pub(crate) auto_sync: services::sync_auto::AutoSyncState,
    /// Registry of per-project git lockstep tasks (.git watcher + host poll;
    /// started on remote_connect when enabled, stopped on disconnect / exit).
    /// See `services::git_peer` (TODO #28n).
    pub(crate) git_peer: services::git_peer::GitPeerRegistry,
    /// Registry of per-(project,worker) code-sync fan-outs (multi-host remote,
    /// `docs/multi_host_remote_plan.md`). Kicked on a worker connect / commit /
    /// manual "Push code to machines". See `services::worker_sync`.
    pub(crate) worker_sync: services::worker_sync::WorkerSyncState,
    /// Cancel flags for in-flight disk-usage scans, one per scanning pane. See
    /// `commands::disk_usage`.
    pub(crate) disk_scans: commands::disk_usage::DuScanState,
    /// The mail client's session state: the lazily-opened local store, the
    /// in-memory-only passwords for accounts the user chose not to persist, and
    /// the per-account sync cancel flags. See `commands::mail`.
    pub(crate) mail_state: commands::mail::MailState,
    /// CalDAV: session-only passwords for accounts the user chose not to
    /// persist (docs/caldav_plan.md). Nothing here is ever serialized.
    pub(crate) caldav_state: commands::caldav::CalDavState,
    /// Recursive file-churn watcher on the active project + the counters it
    /// has seen since the last flush (see `services::usage_stats`).
    pub(crate) usage_watch: services::usage_stats::UsageWatchState,
    pub(crate) mobile_desktop: commands::mobile_control::MobileDesktopState,
    /// Picked server files as single-use grants for the browser client's mail
    /// file commands (`services::pick_grants`); empty in the window.
    pub(crate) pick_grants: services::pick_grants::PickGrantsState,
    /// PDF pages in transit between viewers (`commands::pdf_clip`).
    pub(crate) pdf_clipboard: commands::pdf_clip::PdfClipboardState,
}

impl Singletons {
    /// `workspace` is the caller's: only the desktop window detects the
    /// desktop's backend (which may take over its workspace settings).
    pub(crate) fn new(workspace: WorkspaceState) -> Self {
        Self {
            pty_registry: Arc::new(Mutex::new(PtyRegistry::default())),
            win_registry: Arc::new(Mutex::new(WindowRegistry::default())),
            workspace: Arc::new(Mutex::new(workspace)),
            fs_watch: commands::fs_watch::new_state(),
            remote_pool: services::remote::new_pool(),
            sync_manifest: services::remote_sync::new_manifest_state(),
            auto_sync: services::sync_auto::new_state(),
            git_peer: services::git_peer::new_registry(),
            worker_sync: services::worker_sync::new_state(),
            disk_scans: commands::disk_usage::new_state(),
            mail_state: commands::mail::new_state(),
            caldav_state: Default::default(),
            usage_watch: services::usage_stats::new_state(),
            mobile_desktop: commands::mobile_control::MobileDesktopState::default(),
            pick_grants: services::pick_grants::new_state(),
            pdf_clipboard: Default::default(),
        }
    }

    /// The core's view of these singletons: clones of the same `Arc`s.
    pub(crate) fn core_state(&self) -> app_core::CoreState {
        core_state(
            &self.pty_registry,
            &self.win_registry,
            &self.workspace,
            &self.fs_watch,
            &self.remote_pool,
            &self.sync_manifest,
            &self.auto_sync,
            &self.git_peer,
            &self.worker_sync,
            &self.disk_scans,
            &self.mail_state,
            &self.caldav_state,
            &self.usage_watch,
            &self.mobile_desktop,
            &self.pick_grants,
            &self.pdf_clipboard,
        )
    }
}

/// The managed singletons for a host that is not the desktop window — the
/// Mobile sidecar serving a browser (hosted plan §10 P2), later the per-user
/// daemon. Fresh instances: a second process never shares the window's. Every
/// type `lib.rs` manages for Tauri is here too, so a converted command's
/// `ctx.get::<T>()` finds what it would in the window (`CoreState::get`
/// panics for an unmanaged type).
///
/// Its workspace backend is `null`: the window's process parks the windows,
/// and a second `x11` backend here (the sidecar runs on the same desktop)
/// would take the workspace GSettings over again, record the window's values
/// as the user's and race the window's restore.
pub fn standalone_core_state() -> app_core::CoreState {
    Singletons::new(WorkspaceState {
        backend: std::sync::Arc::new(platform::null::NullBackend),
    })
    .core_state()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `core_state` keys the singletons by type. Two aliases over one
    /// underlying type (`Arc<Mutex<HashMap<String, …>>>` twice, say) would
    /// make `manage` panic at startup — which this build cannot observe, so
    /// hold the list here. Keep it in step with `core_state`'s parameters.
    #[test]
    fn core_state_types_are_distinct() {
        use std::any::TypeId;
        let ids = [
            TypeId::of::<RegistryState>(),
            TypeId::of::<WindowRegistryState>(),
            TypeId::of::<WorkspaceStateArc>(),
            TypeId::of::<commands::fs_watch::FsWatchState>(),
            TypeId::of::<services::remote::RemotePoolState>(),
            TypeId::of::<services::remote_sync::SyncManifestState>(),
            TypeId::of::<services::sync_auto::AutoSyncState>(),
            TypeId::of::<services::git_peer::GitPeerRegistry>(),
            TypeId::of::<services::worker_sync::WorkerSyncState>(),
            TypeId::of::<commands::disk_usage::DuScanState>(),
            TypeId::of::<commands::mail::MailState>(),
            TypeId::of::<commands::caldav::CalDavState>(),
            TypeId::of::<services::usage_stats::UsageWatchState>(),
            TypeId::of::<commands::mobile_control::MobileDesktopState>(),
            TypeId::of::<services::pick_grants::PickGrantsState>(),
        ];
        let distinct: std::collections::HashSet<_> = ids.iter().collect();
        assert_eq!(distinct.len(), ids.len(), "two managed singletons share a type");
    }
}
