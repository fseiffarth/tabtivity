//! Tauri commands for git-aware local↔remote lockstep sync (TODO #28n, Phase 1).
//!
//! Thin wrappers over `services::git_peer`: toggle the per-project opt-in, read the
//! observed status, run a manual reconcile (Retry), and perform a coordinated
//! checkout. The heavy lifting (probe, bundle transport, fast-forward apply, checkout
//! lockstep, base re-stamping) lives in the service so it stays `AppHandle`-free and
//! unit-testable.


use crate::services::git_peer::{
    self, BackupRef, GitPeerRegistry, GitPeerState, LocalPending, ReconcileOpts,
};
use crate::services::remote::{remote_target_for, RemotePoolState, RemoteTarget};
use crate::services::remote_sync::SyncManifestState;
use crate::services::sync_auto::AutoSyncState;
use crate::tauri_host::Ctx;

/// The project's remote target for a lockstep command that works on the local mirror:
/// refused for a local project, and with the `{UPPER}_REMOTE_ONLY` sentinel for a
/// remote-only one (`git_peer::lockstep_refusal`), which has no mirror to pair.
fn lockstep_target(project_id: &str) -> Result<RemoteTarget, String> {
    let target = remote_target_for(project_id)
        .ok_or_else(|| "Git lockstep is only available for SSH remote projects".to_string())?;
    match git_peer::lockstep_refusal(&target.spec) {
        Some(refusal) => Err(refusal),
        None => Ok(target),
    }
}

/// Read a project's persisted lockstep state (disabled/never-synced default), with
/// a pass the running loop holds back on a host tagged HPC (`ShownState`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_status(project_id: String) -> Result<git_peer::ShownState, String> {
    Ok(git_peer::shown(&project_id, git_peer::load_state(&project_id)))
}

/// What the local copy holds that the host's last seen checkout does not, read from
/// local git alone (`git_peer::local_pending`). `rel` names a project file to say
/// whether git tracks it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_local_pending(
    project_id: String,
    rel: Option<String>,
) -> Result<LocalPending, String> {
    lockstep_target(&project_id)?;
    app_core::rt::blocking("lockstep pending", move || git_peer::local_pending(&project_id, rel.as_deref())).await
}

/// Toggle the per-project opt-in. Enabling persists the flag, launches the detection
/// task (`.git` watcher + host poll), and reconciles once; disabling stops the task.
/// Returns the resulting state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_set_enabled(
    ctx: Ctx,
    project_id: String,
    enabled: bool,
) -> Result<GitPeerState, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let reg = ctx.get::<GitPeerRegistry>();
    let worker_sync = ctx.get::<crate::services::worker_sync::WorkerSyncState>();
    // Turning it off stays possible for a remote-only project (it only stops a task);
    // turning it on needs the mirror.
    if enabled {
        lockstep_target(&project_id)?;
    } else if remote_target_for(&project_id).is_none() {
        return Err("Git lockstep is only available for SSH remote projects".to_string());
    }
    let mut state = git_peer::load_state(&project_id);
    state.enabled = enabled;
    git_peer::save_state(&project_id, &state)?;

    if enabled {
        // start() reads the freshly-persisted `enabled`, attaches the watcher, and
        // runs an initial detect+emit in its loop.
        git_peer::start(
            ctx.0.clone(),
            pool.clone(),
            manifest.clone(),
            auto.clone(),
            reg,
            worker_sync.clone(),
            &project_id,
        )
        .await;
    } else {
        git_peer::stop(reg, &project_id).await;
    }
    Ok(git_peer::load_state(&project_id))
}

/// Turn "Local is authoritative" on or off (see `GitPeerState::local_authoritative`).
/// Held under the project's mutation lock (`services::sync_op`), so an in-flight pass
/// can't persist the old value over it. When lockstep is on, a pass runs at once in the
/// new mode, so a host it can't reset says why right away. Returns the resulting state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_set_local_authoritative(
    ctx: Ctx,
    project_id: String,
    enabled: bool,
) -> Result<GitPeerState, String> {
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let target = lockstep_target(&project_id)?;
    let mut state = git_peer::load_state(&project_id);
    state.local_authoritative = enabled;
    // A mode change voids the early-out: the cached green was judged by the old rules.
    state.local_sig = None;
    state.remote_sig = None;
    git_peer::save_state(&project_id, &state)?;
    if !state.enabled {
        return Ok(state);
    }
    let state = git_peer::detect_and_sync(
        op,
        pool,
        manifest,
        auto,
        &project_id,
        &target.spec,
        ReconcileOpts {
            forced: true,
            ..Default::default()
        },
    )
    .await;
    git_peer::emit_status(&ctx, &project_id, &state);
    Ok(state)
}

/// Manually reconcile now (the Retry / "Sync git" action). Runs a detection pass and
/// emits the new status.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_sync_now(
    ctx: Ctx,
    project_id: String,
) -> Result<GitPeerState, String> {
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let target = lockstep_target(&project_id)?;
    let state = git_peer::detect_and_sync(
        op,
        pool,
        manifest,
        auto,
        &project_id,
        &target.spec,
        // A manual Retry means "actually look": bypass the D5 ref-signature early-out,
        // which would otherwise answer from cache after the user cleared a blocker that
        // moved no ref (deleting an untracked collision, say).
        ReconcileOpts {
            forced: true,
            ..Default::default()
        },
    )
    .await;
    git_peer::emit_status(&ctx, &project_id, &state);
    Ok(state)
}

/// Confirm an initial pairing that would overwrite differing files on the empty side
/// (#28p D3). Only reachable from the state's `pairingConflict`, whose paths the UI has
/// already named — this is the explicit consent that the refusal demands, and the only
/// caller that may set `allow_pair_overwrite`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_pair_confirm(
    ctx: Ctx,
    project_id: String,
) -> Result<GitPeerState, String> {
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let rt = lockstep_target(&project_id)?;
    let state = git_peer::detect_and_sync(
        op,
        pool,
        manifest,
        auto,
        &project_id,
        &rt.spec,
        ReconcileOpts {
            forced: true,
            allow_pair_overwrite: true,
            ..Default::default()
        },
    )
    .await;
    git_peer::emit_status(&ctx, &project_id, &state);
    Ok(state)
}

/// Back up and replace: stash the untracked files the state's `untrackedBlock` names
/// on the side that holds them, then retry the fast-forward they block. Only reachable
/// from that state, whose files the UI has named and the user confirmed.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_replace_untracked(
    ctx: Ctx,
    project_id: String,
) -> Result<GitPeerState, String> {
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let rt = lockstep_target(&project_id)?;
    let state =
        git_peer::replace_untracked(op, pool, manifest, auto, &project_id, &rt.spec).await?;
    git_peer::emit_status(&ctx, &project_id, &state);
    Ok(state)
}

/// List both peers' `refs/tabtivity/backup/*` safety refs, newest first (#28p D6).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_backups(project_id: String) -> Result<Vec<BackupRef>, String> {
    let rt = lockstep_target(&project_id)?;
    // A `for-each-ref` on each side, one of them over ssh: off the async runtime.
    app_core::rt::blocking("backups", move || git_peer::list_backups(&project_id, &rt.spec)).await
}

/// Move a branch back onto a backup ref, on the peer that holds it (#28p D6). The
/// branch's current tip is backed up first, so a restore is itself undoable.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_restore_backup(
    ctx: Ctx,
    project_id: String,
    peer: String,
    refname: String,
) -> Result<GitPeerState, String> {
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let rt = lockstep_target(&project_id)?;
    let state = git_peer::restore_backup(
        op,
        pool,
        manifest,
        auto,
        &project_id,
        &rt.spec,
        &peer,
        &refname,
    )
    .await?;
    git_peer::emit_status(&ctx, &project_id, &state);
    Ok(state)
}

/// The local mirror's absolute path — where "Resolve in terminal" (#28p D8) opens its
/// shell, since that is the working copy the user merges/rebases in.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_mirror_dir(project_id: String) -> Result<String, String> {
    lockstep_target(&project_id)?;
    Ok(crate::services::remote_sync::mirror_dir(&project_id)
        .to_string_lossy()
        .to_string())
}

/// Coordinated checkout: check `target` out on the initiating side, bring the peer in
/// step, and check the same target out there (guarded — never `-f`). `initiating_side`
/// is `"local"` or `"remote"` (default `"local"`; the frontend passes `initiatingSide`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_checkout(
    ctx: Ctx,
    project_id: String,
    target: String,
    initiating_side: Option<String>,
) -> Result<GitPeerState, String> {
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let rt = lockstep_target(&project_id)?;
    let side = initiating_side.unwrap_or_else(|| "local".to_string());
    let state = git_peer::checkout_lockstep(
        op,
        pool,
        manifest,
        auto,
        &project_id,
        &rt.spec,
        &target,
        &side,
        false,
    )
    .await?;
    git_peer::emit_status(&ctx, &project_id, &state);
    Ok(state)
}

/// Resolve a divergence by choosing an authority: `authority` is `"local"` or
/// `"remote"`. The winner's history is force-applied to the loser (its overwritten
/// tips backed up to `refs/tabtivity/backup/*` first), file-sync bases are re-stamped,
/// and the recomputed status is emitted. The Use-local / Use-remote action (#28n
/// Phase 2), only offered when the state is `Desynchronized`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_peer_resolve(
    ctx: Ctx,
    project_id: String,
    authority: String,
) -> Result<GitPeerState, String> {
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let rt = lockstep_target(&project_id)?;
    let state = git_peer::resolve(
        op,
        pool,
        manifest,
        auto,
        &project_id,
        &rt.spec,
        &authority,
    )
    .await?;
    git_peer::emit_status(&ctx, &project_id, &state);
    Ok(state)
}
