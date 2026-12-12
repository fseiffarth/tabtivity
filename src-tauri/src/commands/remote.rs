//! Pooled remote-connection commands (Phase 0 of mount-free remote).
//!
//! The frontend calls these fire-and-forget on project activation/deactivation
//! to open and close the single persistent SSH/SFTP connection per active remote
//! project (see `services::remote`). Opening it once is what gives single
//! sign-on: the master authenticates here and every later channel (file browse /
//! I-O, agent tabs, git over ssh) rides it.


use crate::services::git_peer::{self, GitPeerRegistry};
use crate::services::hpc_mode;
use crate::services::remote::{self, RemotePoolState};
use crate::services::remote_sync::SyncManifestState;
use crate::services::sync_auto::{self, AutoSyncState};
use crate::tauri_host::Ctx;

// NOTE: `kill_tmux_on_disconnect` used to run here, from both disconnect
// commands. It ran `tmux kill-server` on the host for a **plain project
// deactivation** (`stores/projects` calls `remote_disconnect_all_hosts` on every
// switch away), which destroyed exactly the sessions TODO #85 exists to
// preserve — a training run left in a tmux session died because the user clicked
// another project. `commands::ssh::remote_kill_all_jobs` remains the one
// deliberate path that ends remote work, and it says so in its own doc comment.

/// What this connect proves about **how the host authenticates**, if anything.
///
/// `Some(true)` = key/agent auth (no password given, none in the keychain — the only
/// way a passwordless host can announce itself, since it has nothing saved to look
/// for). `Some(false)` = a password was used. `None` = **it proves nothing, so don't
/// write anything down**.
///
/// That last case is the whole reason this is a function. A credential-less connect
/// that rode a ControlMaster somebody else authenticated (`via_login`) looks *exactly*
/// like key auth from in here, and recording it as such is not a cosmetic error: the
/// stored `key_auth: true` is what makes the pill offer auto-connect, and auto-connect
/// then believes it — so a password host silently advertises a promptless connect it
/// cannot deliver, and fails on every launch. Only the caller knows which it was.
fn record_key_auth(
    user: &Option<String>,
    host: &str,
    port: Option<u16>,
    password: Option<&str>,
    via_login: Option<bool>,
) -> Option<bool> {
    if password.is_some() {
        // A password was used: that is a fact about the host either way, and no
        // borrowed master can make it wrong.
        return Some(false);
    }
    if via_login == Some(true) {
        return None;
    }
    // The inference below is "nothing in the keychain, so the host wanted nothing"
    // — which is only sound if the keychain could be *read*. A locked collection
    // answers every lookup "nothing saved" (`docs/context/remote_credentials.md`),
    // so on a password host with a locked ring this used to stamp `key_auth: true`
    // and the pill then advertised a promptless auto-connect it cannot deliver, on
    // every launch. An unreadable store proves nothing, so write nothing.
    if !crate::services::remote_credentials::store_readable() {
        return None;
    }
    let saved = crate::services::remote_credentials::has(
        &crate::services::remote_credentials::ssh_account(user, host, port),
    );
    Some(!saved)
}

/// Open (idempotently) the pooled SSH/SFTP connection for a remote project,
/// authenticating once. A no-op for a local project or one already connected.
/// `password` is used only for password-auth hosts (never stored); `None` →
/// key/agent auth. Returned errors are logged by the caller, never blocking
/// activation.
///
/// On a successful connect the per-project auto-sync task is launched (idempotent;
/// itself a no-op for a local project), so any paths the user marked auto-sync
/// start reconciling in the background.
///
/// `via_login` marks a connect that may be riding a ControlMaster **somebody else
/// authenticated** — an interactive login terminal (`connections_headless` off), the
/// session an add-machine/extend dialog left up, a global machine's master. Such a
/// connect succeeds with no password and nothing in the keychain, which is
/// indistinguishable from key/agent auth from here — so it must NOT be allowed to
/// record `key_auth: true` (see [`record_key_auth`]). It is a *caller* fact, not
/// something this command can observe.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_connect(
    ctx: Ctx,
    project_id: String,
    host_id: Option<String>,
    password: Option<String>,
    via_login: Option<bool>,
    background: Option<bool>,
) -> Result<(), String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let auto = ctx.get::<AutoSyncState>();
    let git_peer_reg = ctx.get::<GitPeerRegistry>();
    let worker_sync = ctx.get::<crate::services::worker_sync::WorkerSyncState>();
    let host_id = host_id.unwrap_or_else(|| remote::PRIMARY_HOST.to_string());
    // `background` per `ssh_common`'s second shape, same polarity and same
    // default as every other dual-caller command: a Connect click passes
    // `Some(false)` and may reach a machine tagged HPC; the armed auto-connect at
    // launch/VPN-up passes nothing (or `true`) and may not. The dial policy sees
    // this guard several layers down, where the argv is actually built.
    //
    // The default is background even though it makes an un-updated caller's
    // Connect *fail* on a tagged host, because the alternative is the bug this
    // whole change exists to close: a launch path that inherits "user-initiated"
    // by saying nothing is exactly how the cluster kept being dialled. Failing
    // closed here costs one `TABTIVITY_HPC_GUARD connect …` naming the machine.
    // A VM project boots first (`docs/vm_projects_plan.md`): the VM *is* the
    // host, so every connect path — activation auto-connect, the lamp click,
    // a tab's silent re-connect — funnels through ensure-booted here rather
    // than each caller learning about VMs. Idempotent and cheap when already
    // up; on a cold boot it blocks (off the main thread) until sshd answers,
    // with the fresh forwarded port already rewritten into the RemoteSpec the
    // `connect_host` below resolves.
    if host_id == remote::PRIMARY_HOST
        && remote::remote_target_for(&project_id)
            .is_some_and(|t| crate::services::vm::is_vm_spec(&t.spec))
    {
        let boot_id = project_id.clone();
        let name =
            crate::commands::vm::project_name(&project_id).unwrap_or_else(|| "project".to_string());
        app_core::rt::try_blocking("remote", move || {
            crate::services::vm::ensure_booted(&boot_id, &name)
        })
        .await?;
    }
    let _dial = remote::remote_target_for_host(&project_id, &host_id).and_then(|t| {
        crate::services::ssh_common::declared_dial(
            background,
            &t.spec.user,
            &t.spec.host,
            t.spec.port,
        )
    });
    remote::connect_host(pool, &project_id, &host_id, password.as_deref()).await?;

    // Best-effort "is this host already busy?" check, off the connect critical
    // path: it runs one extra SSH round trip (riding the same ControlMaster this
    // connect just opened), so it is spawned rather than awaited — a slow or
    // failing probe must never delay activation. Fires for ANY host (primary or a
    // multi-host `compute_hosts` worker) that just connected — the frontend's
    // warning dialog groups every connected host's report by `host_id` into one
    // combined view instead of only ever showing the primary's.
    // …except on a host the user called shared, or one already known to be a
    // cluster login node: there the probe is not just unhelpful (a login node is
    // *always* busy and always has other people on it) but unasked-for, and its
    // careful variant still costs the node a `ps`/`who` on every connect. The
    // report stays available on demand from the Machines menu
    // (`remote_usage_check`). Nothing is skipped on a host with no answer and no
    // probe behind it — that first probe is what teaches us what the host is, and
    // it censors itself host-side either way.
    if let Some(target) = remote::remote_target_for_host(&project_id, &host_id)
        .filter(|t| !hpc_mode::is_careful_host(&t.spec))
    {
        let ctx_for_usage = ctx.0.clone();
        let usage_spec = target.spec.clone();
        let usage_project_id = project_id.clone();
        let usage_host_id = host_id.clone();
        app_core::rt::spawn(async move {
            let result = app_core::rt::spawn_blocking(move || {
                crate::services::remote_usage::check_usage(&usage_spec)
            })
            .await;
            if let Ok(Ok(report)) = result {
                crate::services::remote_usage::emit_usage_report(
                    &ctx_for_usage,
                    &usage_project_id,
                    &usage_host_id,
                    &report,
                );
            }
        });
    }

    // A WORKER connect skips the bidirectional primary machinery (git lockstep +
    // byte-sync own the primary only) and instead kicks the push-only code fan-out
    // that brings the worker's tracked tree up to the source HEAD (plan §2/§3.3).
    // Exception: a SHARED-FILESYSTEM worker has no copy of its own — its tabs `cd`
    // straight into the primary's shared folder — so there is nothing to sync and
    // git must never run against that tree. Just leave the pool open.
    if host_id != remote::PRIMARY_HOST {
        let hosts = remote::compute_hosts_for(&project_id);
        let worker = hosts.iter().find(|h| h.id == host_id);
        let shared = worker.map(|h| h.shared_fs).unwrap_or(false);
        // Record whether this worker authenticated with no password at all
        // (key/agent auth) — the worker twin of the primary's key_auth recording
        // below. It is the only way the Connect dialog can mark a passwordless
        // worker auto-connect-eligible (it has nothing in the keychain to check),
        // so without it a shared-fs HPC worker's Auto-connect toggle never enables.
        if let Some(w) = worker {
            if let Some(key_auth) = record_key_auth(
                &w.spec.user,
                &w.spec.host,
                w.spec.port,
                password.as_deref(),
                via_login,
            ) {
                if let Err(e) = crate::commands::projects::record_worker_key_auth(
                    &project_id,
                    &host_id,
                    key_auth,
                ) {
                    eprintln!("record worker auth mode for '{project_id}/{host_id}' failed: {e}");
                }
            }
        }
        if !shared {
            crate::services::worker_sync::on_worker_connect(
                ctx.0.clone(),
                pool.clone(),
                worker_sync.clone(),
                &project_id,
                &host_id,
            )
            .await;
        }
        return Ok(());
    }

    // The connect succeeded; record whether it needed a password at all. No password
    // passed *and* none in the keychain means the host authenticated via key/agent —
    // the only way the UI can tell a passwordless host is auto-connect-eligible,
    // since such a host has no keychain entry to look for. Best effort.
    if let Some(target) = remote::remote_target_for(&project_id) {
        let spec = &target.spec;
        if let Some(key_auth) = record_key_auth(
            &spec.user,
            &spec.host,
            spec.port,
            password.as_deref(),
            via_login,
        ) {
            if let Err(e) = crate::commands::projects::record_remote_key_auth(&project_id, key_auth)
            {
                eprintln!("record auth mode for '{project_id}' failed: {e}");
            }
        }
    }
    // Before the sync layers look at the project: what an older build left
    // under the app's old name moves to the current one, in the local mirror
    // and — over the session that just opened — on the host. Skipped as a
    // whole while the name is unchanged.
    if crate::brand::PAIR.renamed() {
        let id = project_id.clone();
        let spec = remote::remote_target_for_host(&project_id, &host_id).map(|t| t.spec);
        let _ = app_core::rt::spawn_blocking(move || {
            crate::services::brand_migration::project::on_project_open(&id);
            if let Some(spec) = spec {
                crate::services::brand_migration::project::on_remote_connect(&id, &spec);
            }
        })
        .await;
    }
    sync_auto::start(
        ctx.0.clone(),
        pool.clone(),
        manifest.clone(),
        auto,
        &project_id,
    )
    .await;
    // Launch git lockstep only when the project has opted in (start() itself no-ops
    // otherwise); it attaches the .git watcher + host poll and reconciles once.
    git_peer::start(
        ctx.0.clone(),
        pool.clone(),
        manifest.clone(),
        auto.clone(),
        git_peer_reg,
        worker_sync.clone(),
        &project_id,
    )
    .await;
    Ok(())
}

/// Close the pooled connection for a remote project host (on deactivation, or a
/// per-host lamp toggle). `host_id` defaults to the primary.
/// For the **primary**, stops the auto-sync + git-lockstep tasks first (cancel +
/// unwatch), then tears down the pool; a **worker** disconnect only drops its pool
/// entry (it owns no lockstep/sync). No-op if nothing is pooled for it.
///
/// Deliberately leaves the host's tmux sessions running: closing a connection is
/// not ending the work it was carrying (TODO #85). See the note at the top of
/// this module.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_disconnect(
    ctx: Ctx,
    project_id: String,
    host_id: Option<String>,
) -> Result<(), String> {
    let pool = ctx.get::<RemotePoolState>();
    let auto = ctx.get::<AutoSyncState>();
    let git_peer_reg = ctx.get::<GitPeerRegistry>();
    let host_id = host_id.unwrap_or_else(|| remote::PRIMARY_HOST.to_string());
    if host_id == remote::PRIMARY_HOST {
        git_peer::stop(git_peer_reg, &project_id).await;
        sync_auto::stop(auto, &project_id).await;
    }
    remote::disconnect_host(pool, &project_id, &host_id).await;
    Ok(())
}

/// Disconnect **every connected** host of a remote project — primary and workers
/// — on project deactivation. Stops the primary's lockstep/auto-sync, then tears
/// down all pooled entries for the project. Like [`remote_disconnect`], it leaves
/// the hosts' tmux sessions alone: this fires on an ordinary project switch.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_disconnect_all_hosts(
    ctx: Ctx,
    project_id: String,
) -> Result<(), String> {
    let pool = ctx.get::<RemotePoolState>();
    let auto = ctx.get::<AutoSyncState>();
    let git_peer_reg = ctx.get::<GitPeerRegistry>();
    git_peer::stop(git_peer_reg, &project_id).await;
    sync_auto::stop(auto, &project_id).await;
    remote::disconnect_project(pool, &project_id).await;
    Ok(())
}

/// The `(project_id, host_id)` pairs whose pooled SSH connection is currently
/// live — the authoritative backend truth `remote::is_connected_host` computes.
/// Lets the frontend periodically reconcile each host lamp against reality: the
/// remote status store only ever moves on an explicit connect/disconnect
/// result, while a pooled ssh child that exits on its own (a network drop, a
/// keepalive eviction, a VPN tunnel replaced under it) is otherwise noticed
/// only the next time some other command touches that pool entry. Until then
/// the lamp and the Connect dialog would keep reporting "connected".
///
/// The `Result` is Tauri's requirement for an async command borrowing state,
/// not a failure mode: this reads an in-process map and never errs.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_connected_targets(ctx: Ctx) -> Result<Vec<(String, String)>, String> {
    let pool = ctx.get::<RemotePoolState>();
    Ok(remote::connected_targets(pool).await)
}

/// Refused on an OS whose ssh has no ControlMaster (Windows): a machine
/// connection exists to carry port forwards, and none can ride it there.
pub const MACHINE_UNSUPPORTED_OS: &str = "machine-connection:unsupported-os";

/// Open (idempotently) the machine connection of a header Machines entry
/// (`remote::connect_machine`): a pooled master that belongs to no project, for
/// the forwards of a saved runtime that names the machine. Only the id crosses:
/// the address is the registry's.
///
/// `background` per `ssh_common`'s second shape: `Some(false)` is the click
/// (an HPC-tagged machine is allowed, `password` is used if typed); anything
/// else is the unattended connect, which only an entry armed for auto-connect
/// and named by a saved runtime passes, never an HPC-tagged one, with no
/// prompt and no typed password. Desktop window only (`Off` in server mode);
/// the phone has no route to it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn machine_connection_open(
    ctx: Ctx,
    machine_id: String,
    password: Option<String>,
    background: Option<bool>,
) -> Result<(), String> {
    if !crate::services::port_forward::SUPPORTED {
        return Err(MACHINE_UNSUPPORTED_OS.to_string());
    }
    let pool = ctx.get::<RemotePoolState>();
    let dial = remote::MachineDial::from_background(background);
    remote::connect_machine(pool, &machine_id, password.as_deref(), dial).await
}

/// Close the machine connection of a header Machines entry (Disconnect). A
/// no-op when it is not connected.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn machine_connection_close(ctx: Ctx, machine_id: String) -> Result<(), String> {
    let pool = ctx.get::<RemotePoolState>();
    remote::disconnect_machine(pool, &machine_id).await;
    Ok(())
}

/// The ids of the Machines entries whose machine connection is live, for the
/// header's lamp. Dead connections are reaped on the way. The `Result` is
/// Tauri's requirement for an async command borrowing state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn machine_connections(ctx: Ctx) -> Result<Vec<String>, String> {
    let pool = ctx.get::<RemotePoolState>();
    Ok(remote::connected_machine_targets(pool).await)
}

/// Manually push the mirror's current HEAD to a remote project's worker host (the
/// pill's "Sync code now"). `force` re-pushes even when the worker is recorded as
/// already at HEAD. Emits a `worker-sync-report` and returns the same report.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn worker_sync_now(
    ctx: Ctx,
    project_id: String,
    host_id: String,
) -> Result<crate::services::worker_sync::WorkerSyncReport, String> {
    let pool = ctx.get::<RemotePoolState>();
    let worker_sync = ctx.get::<crate::services::worker_sync::WorkerSyncState>();
    let _dial = user_dial_for_host(&project_id, &host_id);
    let report = crate::services::worker_sync::sync_worker_guarded(
        &ctx,
        pool,
        worker_sync,
        &project_id,
        &host_id,
        true,
    )
    .await;
    Ok(report)
}

/// Hold this target user-initiated for the rest of the enclosing command — the
/// project-host spelling of `ssh_common::user_dial`, for the handful of commands
/// that only ever run off a click ("Sync code now", "Pull outputs", a Sessions
/// row's Kill). `None` for a local project or an unknown host, where there is
/// nothing to authorize.
fn user_dial_for_host(
    project_id: &str,
    host_id: &str,
) -> Option<crate::services::ssh_common::UserDial> {
    let target = remote::remote_target_for_host(project_id, host_id)?;
    Some(crate::services::ssh_common::user_dial(
        &target.spec.user,
        &target.spec.host,
        target.spec.port,
    ))
}

/// Preview the size of a worker's pullable experiment outputs (its untracked
/// files) so the frontend can confirm before a large transfer (plan §4.4).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn worker_outputs_preview(
    project_id: String,
    host_id: String,
) -> Result<crate::services::worker_sync::WorkerOutputsPreview, String> {
    crate::services::worker_sync::preview_outputs(&project_id, &host_id).await
}

/// Pull a worker's untracked outputs into a local `outputs/<label>/` folder — the
/// one, user-initiated worker→local byte path (plan §4.4/§8).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn worker_pull_outputs(
    ctx: Ctx,
    project_id: String,
    host_id: String,
) -> Result<crate::services::worker_sync::WorkerPullReport, String> {
    let pool = ctx.get::<RemotePoolState>();
    let _dial = user_dial_for_host(&project_id, &host_id);
    crate::services::worker_sync::pull_outputs(pool, &project_id, &host_id).await
}

/// Upload a LOCAL file to a remote project's tree over the pooled SFTP, streaming
/// it in bounded chunks (so a large dataset never buffers whole). `dest_rel` is a
/// project-relative destination path (its parent dirs are created); the file lands
/// at `<remote_path>/<dest_rel>`. Used by the HPC pipeline wizard's "Load data"
/// step (`docs/quirky-knitting-umbrella` plan). Primary host only; the project must
/// already be connected (a cold pool errors rather than opening a second master).
///
/// `dest_rel` is sanitized to stay inside the project root: a leading `/` is
/// dropped and a `..` component is refused, so an upload can never escape the tree.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_upload_file(
    ctx: Ctx,
    project_id: String,
    local_path: String,
    dest_rel: String,
) -> Result<String, String> {
    let pool = ctx.get::<RemotePoolState>();
    let target =
        remote::remote_target_for(&project_id).ok_or_else(|| "not a remote project".to_string())?;
    let rel = dest_rel.trim().trim_start_matches('/');
    if rel.is_empty() {
        return Err("no destination given".to_string());
    }
    if rel.split('/').any(|c| c == ".." || c == ".") {
        return Err(format!("invalid destination path '{dest_rel}'"));
    }
    let root = target.spec.remote_path.trim_end_matches('/');
    let dest = format!("{root}/{rel}");
    let sftp = remote::pooled_sftp(pool, &project_id)
        .await
        .ok_or_else(|| "remote project is not connected".to_string())?;
    crate::services::sftp::upload_file_streaming_on(
        &sftp,
        std::path::Path::new(&local_path),
        &dest,
    )
    .await?;
    Ok(dest)
}

/// List the tmux sessions running on a remote project host (TODO #85), for the
/// Sessions view. Runs `tmux ls` over the pooled ControlMaster; an absent tmux or
/// a not-running server yields an **empty** list, never an error (see
/// `ssh_exec::parse_tmux_ls`) — but a failure to *reach* the host is an `Err`,
/// never an empty list, so the view can keep its last reading instead of
/// announcing that nothing is running. `host_id` defaults to the primary.
///
/// The raw host listing is scoped to THIS project
/// (`ssh_exec::filter_sessions_for_project`) — by session name where it carries a
/// project id, otherwise by the session's working directory — so a host that
/// several projects share (a cluster login node) never shows one project's runs
/// in another's view. `include_all` is the view's escape hatch: it returns the
/// host listing unfiltered, which is how an orphaned or unattributable session
/// stays reachable to kill. The **path** used is this host's own
/// `remote_path`, so a synced worker with its own copy scopes to its own tree.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_tmux_list(
    project_id: String,
    host_id: Option<String>,
    include_all: Option<bool>,
) -> Result<Vec<crate::services::ssh_exec::TmuxSession>, String> {
    let host_id = host_id.unwrap_or_else(|| remote::PRIMARY_HOST.to_string());
    let target = remote::remote_target_for_host(&project_id, &host_id)
        .ok_or_else(|| "not a remote project host".to_string())?;
    let filter_project_id = project_id.clone();
    let project_root = target.spec.remote_path.clone();
    let include_all = include_all.unwrap_or(false);
    app_core::rt::try_blocking("remote", move || {
        let out = crate::services::ssh_exec::run_remote_script(
            &target.spec,
            crate::services::ssh_exec::tmux_ls_script(),
        )?;
        // `run_remote_script` only errors when `ssh` fails to *spawn*; a failed
        // login exits 255 with empty stdout, and `tmux_ls_script` ends in
        // `|| true` so the remote side always exits 0 once the connection is up.
        // A non-zero status therefore means the transport failed — never "no
        // sessions" — and reporting it as an empty list is the one thing the
        // Sessions view must not say wrongly. It happens for real: this probe
        // spawns its own `ssh` riding the shared ControlMaster socket rather than
        // the pooled session, so it falls back to a fresh login (with no
        // credential to answer) for as long as that socket is missing or being
        // replaced.
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            let detail = err
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .trim();
            return Err(if detail.is_empty() {
                "could not list host sessions over ssh".to_string()
            } else {
                format!("could not list host sessions over ssh: {detail}")
            });
        }
        let sessions =
            crate::services::ssh_exec::parse_tmux_ls(&String::from_utf8_lossy(&out.stdout));
        Ok(crate::services::ssh_exec::filter_sessions_for_project(
            sessions,
            &filter_project_id,
            &project_root,
            include_all,
        ))
    })
    .await
}

/// Kill a tmux session on a remote project host (TODO #85) — the destructive
/// intent behind an **explicit** tab close of a persistent remote tab, and the
/// Sessions view's per-row Kill. `host_id`
/// defaults to the primary; `session` is `shell_quote`d inside the script.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_tmux_kill(
    project_id: String,
    host_id: Option<String>,
    session: String,
) -> Result<(), String> {
    let host_id = host_id.unwrap_or_else(|| remote::PRIMARY_HOST.to_string());
    let target = remote::remote_target_for_host(&project_id, &host_id)
        .ok_or_else(|| "not a remote project host".to_string())?;
    let _dial = user_dial_for_host(&project_id, &host_id);
    app_core::rt::try_blocking("remote", move || {
        let output = crate::services::ssh_exec::run_remote_script(
            &target.spec,
            &crate::services::ssh_exec::tmux_kill_session_script(&session),
        )?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if detail.is_empty() {
                format!("remote tmux could not kill session '{session}'")
            } else {
                format!("remote tmux could not kill session '{session}': {detail}")
            });
        }
        Ok(())
    })
    .await
}

/// Rename a tmux session on a remote project host (TODO #85) — the Sessions
/// view's per-row Rename. `new_name` must be a safe tmux name
/// (`ssh_exec::valid_tmux_session_name`); the (possibly foreign) `session` source
/// name is only quoted. `host_id` defaults to the primary.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_tmux_rename(
    project_id: String,
    host_id: Option<String>,
    session: String,
    new_name: String,
) -> Result<(), String> {
    if !crate::services::ssh_exec::valid_tmux_session_name(&new_name) {
        return Err("a session name may only contain letters, digits, '-' and '_'".to_string());
    }
    let host_id = host_id.unwrap_or_else(|| remote::PRIMARY_HOST.to_string());
    let target = remote::remote_target_for_host(&project_id, &host_id)
        .ok_or_else(|| "not a remote project host".to_string())?;
    app_core::rt::try_blocking("remote", move || {
        crate::services::ssh_exec::run_remote_script(
            &target.spec,
            &crate::services::ssh_exec::tmux_rename_session_script(&session, &new_name),
        )
        .map(|_| ())
    })
    .await
}

/// The agent a host tmux session runs, for the Sessions view opening one whose
/// tab is gone (`ssh_exec::parse_session_agent`). `None` for a session that holds
/// no agent, has ended, or has a name unsafe to script. `host_id` defaults to the
/// primary.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_tmux_agent(
    project_id: String,
    host_id: Option<String>,
    session: String,
) -> Result<Option<crate::services::ssh_exec::HostSessionAgent>, String> {
    let host_id = host_id.unwrap_or_else(|| remote::PRIMARY_HOST.to_string());
    let target = remote::remote_target_for_host(&project_id, &host_id)
        .ok_or_else(|| "not a remote project host".to_string())?;
    let Some(script) = crate::services::ssh_exec::tmux_start_command_script(&session) else {
        return Ok(None);
    };
    app_core::rt::try_blocking("remote", move || {
        let out = crate::services::ssh_exec::run_remote_script(&target.spec, &script)?;
        Ok(crate::services::ssh_exec::parse_session_agent(&String::from_utf8_lossy(&out.stdout)))
    })
    .await
}

/// On-demand resource check for an already-connected remote project (the
/// warning dialog's "Recheck" action). Unlike the fire-and-forget check
/// `remote_connect` runs on connect, this one is awaited and its result
/// returned directly rather than pushed as an event. `host_id` defaults to the
/// primary; the combined usage dialog rechecks each host it currently shows.
///
/// Takes `background` (`ssh_common`'s second shape): a per-row "Read now" is a
/// gesture, while the dialog's open-the-menu sweep across every host is not, and
/// the two reach this same command. Only `Some(false)` counts as the former.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_usage_check(
    project_id: String,
    host_id: Option<String>,
    background: Option<bool>,
) -> Result<crate::services::remote_usage::RemoteUsageReport, String> {
    let host_id = host_id.unwrap_or_else(|| remote::PRIMARY_HOST.to_string());
    let target = remote::remote_target_for_host(&project_id, &host_id)
        .ok_or_else(|| "not a remote project host".to_string())?;
    let _dial = crate::services::ssh_common::declared_dial(
        background,
        &target.spec.user,
        &target.spec.host,
        target.spec.port,
    );
    app_core::rt::try_blocking("remote", move || {
        crate::services::remote_usage::check_usage(&target.spec)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::record_key_auth;

    /// The bug this guards: with `connections_headless` off, every pooled connect is
    /// credential-less and succeeds only because an interactive login left a master
    /// behind. Reading that as key auth wrote `key_auth: true` onto a password host,
    /// which made the pill offer auto-connect and auto-connect fail on every launch.
    #[test]
    fn a_borrowed_master_proves_nothing_about_key_auth() {
        assert_eq!(
            record_key_auth(
                &Some("alice".into()),
                "host.example",
                None,
                None,
                Some(true)
            ),
            None,
        );
    }

    /// A password is a fact about the host however the session was established, so it
    /// is still recorded — `via_login` only suppresses the *inference*, never a
    /// direct observation.
    #[test]
    fn a_password_is_recorded_even_on_a_borrowed_master() {
        assert_eq!(
            record_key_auth(
                &Some("alice".into()),
                "host.example",
                None,
                Some("hunter2"),
                Some(true),
            ),
            Some(false),
        );
    }

    /// A locked keychain reads exactly like an empty one, so the "nothing saved,
    /// therefore key auth" inference is only sound when the store could be read.
    /// Against a locked one it used to stamp `key_auth: true` on a password host,
    /// and the pill then offered a promptless auto-connect that fails every launch.
    #[cfg(target_os = "linux")]
    #[test]
    fn an_unreadable_keychain_proves_nothing() {
        crate::services::remote_credentials::remember_keyring_state(
            crate::services::remote_credentials::KeyringState::Locked,
        );
        assert_eq!(
            record_key_auth(&Some("alice".into()), "locked.example", None, None, None),
            None,
        );
    }

    /// The signature of one command in this file, up to its return type.
    fn signature(src: &str, name: &str) -> String {
        let at = src.find(&format!("pub async fn {name}(")).unwrap_or_else(|| panic!("{name} not found"));
        let rest = &src[at..];
        rest[..rest.find(") -> Result").expect("a Result return")].to_string()
    }

    /// The renderer names a machine by id only: the address, the control
    /// socket and any path come from the registry and the backend.
    #[test]
    fn the_machine_commands_take_no_address_spec_or_path() {
        let src = include_str!("remote.rs");
        for name in ["machine_connection_open", "machine_connection_close", "machine_connections"] {
            let sig = signature(src, name);
            for forbidden in ["spec", "host", "user", "port", "path", "control", "RemoteSpec", "AppHandle"] {
                assert!(!sig.contains(forbidden), "{name} takes {forbidden}: {sig}");
            }
        }
    }

    /// Desktop window only, like the port forwards they exist for.
    #[test]
    fn the_machine_commands_are_off_for_the_daemons_loopback() {
        use crate::services::command_class::{class_of, CommandClass, OffReason};
        for name in ["machine_connection_open", "machine_connection_close", "machine_connections"] {
            assert_eq!(class_of(name), Some(CommandClass::Off(OffReason::DaemonLoopback)), "{name}");
        }
    }

    /// Only `Some(false)` is the click; absent means the unattended path.
    #[test]
    fn only_an_explicit_foreground_is_a_click() {
        use crate::services::remote::MachineDial;
        assert_eq!(MachineDial::from_background(Some(false)), MachineDial::Click);
        assert_eq!(MachineDial::from_background(Some(true)), MachineDial::Unattended);
        assert_eq!(MachineDial::from_background(None), MachineDial::Unattended);
    }

    /// Every `.rs` file under `dir`, recursively.
    fn rust_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("readable source dir") {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                rust_files(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    /// Nothing connects a machine from the phone: no `mobile_control` source
    /// names the machine connection.
    #[test]
    fn no_phone_path_reaches_the_machine_connection() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("services").join("mobile_control");
        let mut files = Vec::new();
        rust_files(&root, &mut files);
        assert!(files.len() > 10, "the phone's sources were found");
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            for name in ["connect_machine", "machine_connection_open", "MachineDial"] {
                assert!(!text.contains(name), "{} names {name}", file.display());
            }
        }
    }
}
