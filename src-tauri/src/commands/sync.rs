//! Selective local↔remote sync commands for remote (SSH) projects.
//!
//! SSH-sync Phase 1 (`docs/ssh_sync_plan.md`). The user marks files/folders in
//! the remote file view to mirror locally; nothing syncs automatically. These
//! commands orchestrate the `services::remote_sync` core: they resolve the pooled
//! SFTP session, walk + pull the chosen subtree into the mirror, and update the
//! single-writer manifest. Pull progress is streamed as `sync-progress` events so
//! the file tree can show a spinner row (mirroring `fs_watch`'s `fs-change`).
//!
//! Every command requires the project's pooled connection to be live (the whole
//! remote surface is gated on `ssh == connected`); a cold pool errors cleanly
//! rather than opening a one-shot session, since bulk transfers must ride the
//! shared ControlMaster.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use futures_util::{stream, StreamExt};
use openssh_sftp_client::Sftp;
use serde::Serialize;

use crate::services::big_folders;
use crate::services::local_loss;
use crate::services::remote::{pooled_sftp, remote_target_for, sync_pool, RemotePoolState, RemoteTarget};
use crate::services::remote_sync::{
    self, ensure_loaded, join_remote, local_meta, mirror_local_path, Manifest, PushDecision, Stat, SyncEntry,
    SyncManifestState, SyncState, Transfer,
};
use crate::services::sftp;
use crate::tauri_host::Ctx;
use app_core::CoreCtx;

/// The mirror copy's metadata when it is a regular file, by lstat: a link (at
/// the file or a folder above it), a special file, a missing file and an error
/// are all `None`, so a planted link never reads as the file it replaced.
fn mirror_file_meta(mirror: &std::path::Path, rel: &str) -> Option<std::fs::Metadata> {
    match remote_sync::mirror_lstat(mirror, rel) {
        Ok(remote_sync::MirrorStat::File(m)) => Some(m),
        _ => None,
    }
}

/// [`mirror_file_meta`] keeping "gone" apart from "could not look": only a
/// positive `Ok(None)` is gone, and a link or special file is an `Err`.
fn mirror_file_tristate(mirror: &std::path::Path, rel: &str) -> Result<Option<std::fs::Metadata>, String> {
    match remote_sync::mirror_lstat(mirror, rel)? {
        remote_sync::MirrorStat::File(m) => Ok(Some(m)),
        remote_sync::MirrorStat::Missing => Ok(None),
        remote_sync::MirrorStat::Skip(kind) => Err(format!("'{rel}' is not a regular file in the mirror ({kind:?})")),
    }
}

/// The mirror copy's bytes through the held-handle reader, off the runtime
/// thread; `None` for anything but a readable regular file within the cap.
async fn read_mirror_bytes(project_id: &str, rel: &str) -> Option<Vec<u8>> {
    let (root, rel) = (remote_sync::mirror_dir(project_id), rel.to_string());
    match app_core::rt::spawn_blocking(move || remote_sync::read_mirror_file(&root, &rel)).await {
        Ok(Ok(remote_sync::MirrorRead::File { bytes, .. })) => Some(bytes),
        _ => None,
    }
}

/// Max concurrent host re-stats during a `sync_status` refresh. The SFTP client
/// pipelines these over the one pooled channel; this bounds the in-flight count
/// so a large selection can't flood it.
const STAT_CONCURRENCY: usize = 16;

/// Size cutoff for content-verifying an amber verdict during a `sync_status`
/// refresh. Size+mtime is only a *heuristic* for divergence — a re-save with the
/// same bytes, or a bare `touch`, moves the mtime while the content is unchanged,
/// so the file paints amber with nothing actually to resolve. For files at or
/// below this size we confirm the amber against the actual bytes and downgrade a
/// byte-identical pair to green (re-recording the base so it *stays* green). Files
/// ABOVE this keep the pure metadata heuristic — reading them over SFTP on every
/// refresh is exactly the cost the heuristic exists to avoid.
const CONTENT_VERIFY_MAX_BYTES: u64 = 1024 * 1024; // 1 MiB

/// Cap on the NEW-local-file rows a `sync_status` pass reports. The git-derived
/// listing is naturally small (non-ignored files only), but the raw-walk
/// fallback for a non-repo mirror can surface tens of thousands of candidates —
/// and the row list is an advisory "these can be uploaded", not an inventory,
/// so a bounded IPC payload wins over completeness past this point.
const LOCAL_NEW_ROWS_CAP: usize = 2000;

/// Cap on the green rows `sync_status` adds for lockstep-tracked files with no
/// manifest record ([`remote_sync::lockstep_unrecorded`]). No stat behind them, so
/// the cost is payload only; past it a file keeps the rowless look.
const LOCKSTEP_ROWS_CAP: usize = 5000;

/// Per-file bound on a push's SFTP round-trips. Every transfer below rides the
/// *pooled* session, and a dropped ControlMaster / dead `sftp-server` leaves a
/// request waiting on a response that never comes — an unbounded wait that hangs
/// the whole command on one file (its progress counter frozen mid-count) and, since
/// every other push leases the same session, blocks those too. 120 s clears even a
/// 64 MiB file (`MAX_SYNC_FILE_BYTES`) on a slow link with room to spare, so a
/// trip past it is a stalled connection, not a slow file.
const PUSH_FILE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);

/// A rebase captured when an amber file proves byte-identical: the host + local
/// `(size, mtime)` to stamp as the new sync base so the file goes (and stays)
/// green instead of re-reading its bytes on every refresh.
struct ContentRebase {
    rel: String,
    /// The manifest entry the stat and the byte compare were judged against: the
    /// rebase lands only while the manifest still holds exactly this entry.
    entry: SyncEntry,
    host: Stat,
    local: Stat,
}

/// Apply a status pass's content rebases and both-gone prunes to `m` (under the
/// manifest lock), each only while its entry is still exactly the one that was
/// stat'd: a transfer that recorded a fresh base between the stat and the lock
/// knows better than this pass — a stale heal must not stamp its older reading
/// over it, and a file alive again must not be pruned. Returns the rebased paths.
fn apply_status_heal(
    m: &mut Manifest,
    rebases: &[ContentRebase],
    prunes: &[(String, SyncEntry)],
) -> Vec<String> {
    let mut healed = Vec::new();
    for rb in rebases {
        if m.get(&rb.rel) != Some(&rb.entry) {
            continue;
        }
        remote_sync::record_pull(m, &rb.rel, rb.host, rb.local);
        healed.push(rb.rel.clone());
    }
    for (rel, snapshot) in prunes {
        if m.get(rel) == Some(snapshot) {
            m.remove(rel);
        }
    }
    healed
}

/// Confirm an amber verdict against the actual bytes, for a file small enough to
/// be worth reading. Returns `Some(rebase)` only when both sides exist, are the
/// same size, sit within [`CONTENT_VERIFY_MAX_BYTES`], and hold identical bytes —
/// i.e. the divergence was metadata-only. Returns `None` (stay amber) otherwise,
/// including on any read error: an unreadable side keeps the conservative amber.
async fn verify_amber_identical(
    sftp: &Sftp,
    host_abs: &str,
    project_id: &str,
    rel: &str,
    entry: &SyncEntry,
    host: Stat,
    local: Stat,
) -> Option<ContentRebase> {
    // Gate the read on the pure heuristic-vs-content policy (both sides present,
    // same size, within the cutoff — large files keep the metadata heuristic).
    if !remote_sync::content_verify_worth_it(host, local, CONTENT_VERIFY_MAX_BYTES) {
        return None;
    }
    // A pair already read with these very stats and found different is not read
    // again on every refresh.
    let known = remote_sync::KnownDifferent::shared();
    if known.holds(project_id, rel, host, local) {
        return None;
    }
    // Bounded by the cutoff, not by the listing: the host's word for the size is stale by now.
    let host_bytes = sftp::read_file_up_to(sftp, host_abs, CONTENT_VERIFY_MAX_BYTES).await.ok()??;
    let local_bytes = read_mirror_bytes(project_id, rel).await?;
    if host_bytes != local_bytes {
        known.note(project_id, rel, host, local);
        return None;
    }
    Some(ContentRebase { rel: rel.to_string(), entry: entry.clone(), host, local })
}

/// One row of sync status for the file-tree overlay.
#[derive(Debug, Clone, Serialize)]
pub struct SyncStatusEntry {
    /// Project-relative path (forward slashes).
    pub rel_path: String,
    pub is_dir: bool,
    pub selected: bool,
    /// `green` | `amber` | `none`.
    pub state: SyncState,
    /// Effective auto-sync: this path's own entry or an ancestor auto folder
    /// marker (`remote_sync::is_auto`). Drives the file-tree/viewer auto glyph.
    pub auto_sync: bool,
    /// This path's OWN byte-sync exclusion marker (not an inherited one): what
    /// the file tree flips "Exclude from sync" to "Include in sync" on, and what
    /// the giant-folder prompt shows as the standing answer. Inheritance is the
    /// transfer paths' business (`remote_sync::is_excluded`), not a row's label.
    pub excluded: bool,
    /// Current host modification time when known. This is display metadata for
    /// the diverged-files list; sync decisions still compare each side to its
    /// recorded base so host/local clock skew cannot choose an authority.
    pub host_mtime: Option<u64>,
    /// Current local-mirror modification time when known.
    pub local_mtime: Option<u64>,
    /// Host side moved from its recorded base (includes host-deleted-since-sync).
    /// Meaningful for amber rows; false for green/none.
    pub host_diverged: bool,
    /// Local mirror moved from its recorded base (includes local-deleted-since-sync).
    pub local_diverged: bool,
    /// Whether this pass actually stat'd the host for this row and got an answer.
    /// False on the unselected/dir/cold-pool branches AND when the host stat
    /// errored — a row whose host facts are last-known-good or unverified must
    /// not present them as checked (the orange list words its "gone on both
    /// sides" row differently when the host was never consulted).
    pub host_checked: bool,
}

impl SyncStatusEntry {
    /// A row with no stat behind it: no mtimes, nothing diverged, the host not
    /// consulted, and no marker.
    fn bare(rel_path: String, is_dir: bool, selected: bool, state: SyncState) -> Self {
        Self {
            rel_path,
            is_dir,
            selected,
            state,
            auto_sync: false,
            excluded: false,
            host_mtime: None,
            local_mtime: None,
            host_diverged: false,
            local_diverged: false,
            host_checked: false,
        }
    }
}

/// A selected file's state and its `(host, local)` divergence. The divergence
/// fields are documented "false for green/none": a row that computes `None`
/// (excluded) reports both clean.
fn judge(entry: &SyncEntry, host: Option<Stat>, local: Option<Stat>, excluded: bool) -> (SyncState, bool, bool) {
    let state = remote_sync::compute_state(entry, host, local, excluded);
    if state == SyncState::None {
        return (state, false, false);
    }
    let (host_diverged, local_diverged) = remote_sync::divergence(entry, host, local);
    (state, host_diverged, local_diverged)
}

/// Progress payload for the `sync-progress` event (one per transferred file plus
/// start/done bookends), keyed by project so the frontend can ignore other
/// projects' transfers.
#[derive(Debug, Clone, Serialize)]
struct SyncProgress {
    project_id: String,
    /// `start` | `file` | `done`.
    phase: String,
    /// The file just transferred (`phase == "file"`), else the synced root.
    rel_path: String,
    done: usize,
    total: usize,
}

/// Why byte-sync cannot run for a remote project, or `None` when it can: a
/// remote-only project ([`crate::schema::project::RemoteSpec::is_remote_only`], VM
/// projects included) has no local mirror to sync with, so every transfer, diff and
/// `sync.json` write answers the `{UPPER}_REMOTE_ONLY` sentinel. Pure.
fn byte_sync_refusal(spec: &crate::schema::project::RemoteSpec) -> Option<String> {
    spec.is_remote_only()
        .then(|| crate::services::remote::remote_only_refusal("byte-sync needs a local copy of the project"))
}

/// [`byte_sync_refusal`] for the three `sync.json` writers that bypass [`resolve`]
/// (they need no session): a local project passes, as before.
fn refuse_remote_only(project_id: &str) -> Result<(), String> {
    match remote_target_for(project_id).and_then(|t| byte_sync_refusal(&t.spec)) {
        Some(refusal) => Err(refusal),
        None => Ok(()),
    }
}

/// Resolve the remote target + live pooled SFTP session for `project_id`, erroring
/// if the project is local, remote-only ([`byte_sync_refusal`]) or its connection
/// is cold (reconnect first).
async fn resolve(
    project_id: &str,
    pool: &RemotePoolState,
) -> Result<(RemoteTarget, Arc<Sftp>), String> {
    let target = remote_target_for(project_id).ok_or_else(|| "not a remote project".to_string())?;
    if let Some(refusal) = byte_sync_refusal(&target.spec) {
        return Err(refusal);
    }
    // A contained mail reader has no mirror at all: "pull this to the host"
    // would be the exfiltration path with the user's click on it
    // (`services::mail_reader`). The trusted `projects.json` record decides.
    if crate::services::vm::vm_spec_for(project_id).is_some_and(|spec| spec.mail_reader) {
        return Err("this project is a mail reader and has no host-side mirror; turn \"mail reader\" off first".to_string());
    }
    // An unreadable `sync.json` stands in as empty in the cache: every
    // selection, base and exclusion would read as absent, so nothing moves.
    remote_sync::check_manifest_readable(project_id)?;
    let sftp = pooled_sftp(pool, project_id)
        .await
        .ok_or_else(|| "remote project not connected — reconnect first".to_string())?;
    Ok((target, sftp))
}

/// [`resolve`] for a command that writes: it first becomes the project's one
/// writer (`services::sync_op`) for as long as the returned guard lives. The
/// auto pass, lockstep and the app's other process wait, and so does this —
/// taken first, so the target and session are resolved as they are once it is
/// this command's turn.
async fn manual_session(
    project_id: &str,
    pool: &RemotePoolState,
) -> Result<(crate::services::sync_op::SyncOp, RemoteTarget, Arc<Sftp>), String> {
    let op = crate::services::sync_op::acquire_manual(project_id).await?;
    let (target, sftp) = resolve(project_id, pool).await?;
    Ok((op, target, sftp))
}

/// Apply `edit` to the manifest entry of each of `rel_paths` (created when
/// absent) and save: the marker writers, which move no bytes.
async fn edit_markers(
    manifest: &SyncManifestState,
    project_id: &str,
    rel_paths: &[String],
    edit: impl Fn(&mut SyncEntry),
) -> Result<(), String> {
    let mut guard = manifest.lock().await;
    let m = ensure_loaded(&mut guard, project_id);
    for rel in rel_paths {
        edit(m.entry(rel.clone()).or_default());
    }
    remote_sync::save_manifest(project_id, m)
}

/// Pull a single file or a whole folder subtree from the host into the local
/// mirror, marking each pulled file selected and recording its base. `rel_path`
/// is project-relative (`""` = the whole project root). Returns how many files
/// landed ([`remote_sync::PullOutcome`]); a file over the RAM cap is streamed,
/// not left on the host. Streams `sync-progress` as it goes. `rel_paths`, when
/// given, pulls that explicit file list as one transfer (`pull_subtree`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_pull(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
    rel_paths: Option<Vec<String>>,
) -> Result<remote_sync::PullOutcome, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let (_op, target, sftp) = manual_session(&project_id, pool).await?;
    pull_subtree(&ctx, &project_id, &target, &sftp, &rel_path, rel_paths, manifest).await
}

/// Toggle the `selected` flag for one or more project-relative paths WITHOUT
/// transferring anything (e.g. deselecting to stop tracking). Selecting a path
/// the user then wants mirrored is followed by `sync_pull`; selecting alone just
/// records intent. Mirror bytes are left in place on deselect.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_mark_selected(
    ctx: Ctx,
    project_id: String,
    rel_paths: Vec<String>,
    selected: bool,
    is_dir: bool,
) -> Result<(), String> {
    refuse_remote_only(&project_id)?;
    edit_markers(ctx.get::<SyncManifestState>(), &project_id, &rel_paths, |entry| {
        entry.selected = selected;
        if is_dir {
            entry.is_dir = true;
        }
    })
    .await
}

/// Toggle auto-sync for one or more project-relative paths. Turning it ON sets
/// `auto_sync` (and implies `selected = true`, clearing any exclusion). On a
/// directory the marker covers the whole subtree (resolved by
/// `remote_sync::is_auto`); the empty path `""` is the project-wide "auto-sync
/// all" root marker. Turning it OFF records an explicit `auto_off` EXCLUSION
/// (clearing `auto_sync`) so a path can be carved out of an ancestor's — or the
/// project-wide — auto-sync; `selected` is left as-is (manual tracking continues),
/// matching the deselect-leaves-bytes convention. No bytes transfer here — the
/// background reconcile engine (`services::sync_auto`) acts on its next pass.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_set_auto(
    ctx: Ctx,
    project_id: String,
    rel_paths: Vec<String>,
    auto: bool,
    is_dir: bool,
) -> Result<(), String> {
    refuse_remote_only(&project_id)?;
    edit_markers(ctx.get::<SyncManifestState>(), &project_id, &rel_paths, |entry| {
        apply_auto_marker(entry, auto, is_dir)
    })
    .await
}

/// Whether the project's auto-sync resolves a file both sides changed by taking
/// the newer copy (`services::sync_take_newer`). Off for a project never set.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_take_newer_get(project_id: String) -> Result<bool, String> {
    refuse_remote_only(&project_id)?;
    Ok(crate::services::sync_take_newer::enabled(&project_id))
}

/// Turn "take the newer copy" on or off for a project. Nothing transfers here: the
/// auto-sync engine acts on its next pass, on the paths auto-sync covers.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_set_take_newer(project_id: String, on: bool) -> Result<(), String> {
    refuse_remote_only(&project_id)?;
    crate::services::sync_take_newer::set(&project_id, on)
}

/// The marker write behind [`sync_set_auto`], on one entry. OFF records an explicit
/// `auto_off` (overrides an ancestor/project-wide auto); ON marks the path tracked
/// and clears **both** carve-outs — `auto_off` and `excluded`. The exclusion has to
/// go too: `is_auto` and `is_excluded` both consult a path's own `excluded` before
/// its `auto_sync`, so an entry carrying both was still excluded, and turning auto
/// on for a folder the giant-folder prompt had excluded was a silent no-op — the
/// glyph flipped, the engine kept skipping. Pure, unit-tested.
fn apply_auto_marker(entry: &mut remote_sync::SyncEntry, auto: bool, is_dir: bool) {
    entry.auto_sync = auto;
    entry.auto_off = !auto;
    if auto {
        entry.selected = true;
        entry.excluded = false;
    }
    if is_dir {
        entry.is_dir = true;
    }
}

/// What turning auto-sync ON over a host subtree would start pulling.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoSyncPreview {
    pub files: usize,
    pub bytes: u64,
}

/// Cost preview for `sync_set_auto(auto = true)` on a directory. Read-only.
///
/// Byte-sync's scope is an explicit opt-in manifest and it does **not** read
/// `.gitignore` — the two systems have different notions of what is in scope. So
/// marking a host folder auto is the one click that can start hauling a tree the
/// user deliberately keeps host-side (experiment output, checkpoints: gitignored,
/// therefore also invisible to lockstep) into the local mirror. The frontend calls
/// this first and confirms when the answer is large, so the pull is a decision
/// rather than a surprise.
///
/// Walks the **host** because that is the side that holds the bytes in the case
/// worth warning about; a `rel` that is a file (not a directory) fails the walk
/// and reports a single entry, which is never large enough to warn on anyway.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_auto_preview(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
) -> Result<AutoSyncPreview, String> {
    let pool = ctx.get::<RemotePoolState>();
    let (target, sftp) = resolve(&project_id, pool).await?;
    let files = remote_sync::walk_host_files(&sftp, &target.spec.remote_path, &rel_path).await?;
    Ok(AutoSyncPreview {
        files: files.len(),
        bytes: files.iter().map(|f| f.size).sum(),
    })
}

/// Files a host scan visits before it stops (`HostNewScan::truncated`): a
/// project root on the host can hold a venv or a dataset nobody excluded.
const HOST_NEW_WALK_CAP: usize = 50_000;

/// One file only the host holds (never synced, no mirror copy).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostNewFile {
    pub rel_path: String,
    pub size: u64,
    pub mtime: Option<u64>,
}

/// What [`sync_scan_host_new`] found.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostNewScan {
    pub files: Vec<HostNewFile>,
    /// The walk stopped at its cap, so the list may be missing files.
    pub truncated: bool,
}

/// List the files only the HOST holds — the counterpart of `sync_status`'s
/// local-new pass, which can only see the mirror. Nothing else ever lists the
/// host, so a file created there after the last transfer (a finished run's
/// log) had no row anywhere. Read-only, and only on an explicit click: it is a
/// recursive SFTP walk of the project root (excluded folders skipped, bounded
/// by [`HOST_NEW_WALK_CAP`]), far too costly for the 15 s status refresh. On a
/// host tagged HPC it refuses with the `HPC_GUARD` sentinel until `confirmed`,
/// like `sync_big_folders`' host half.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_scan_host_new(
    ctx: Ctx,
    project_id: String,
    confirmed: Option<bool>,
) -> Result<HostNewScan, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let target =
        remote_target_for(&project_id).ok_or_else(|| "not a remote project".to_string())?;
    // Refused before the HPC question: there is no mirror to compare the host with.
    if let Some(refusal) = byte_sync_refusal(&target.spec) {
        return Err(refusal);
    }
    if crate::services::hpc_mode::is_hpc_spec(&target.spec) && confirmed != Some(true) {
        return Err(crate::services::hpc_mode::guard_error("host-scan", &target.spec));
    }
    let (target, sftp) = resolve(&project_id, pool).await?;
    let snapshot: Manifest = {
        let mut guard = manifest.lock().await;
        ensure_loaded(&mut guard, &project_id).clone()
    };
    let skip = |rel: &str| remote_sync::is_excluded(&snapshot, rel, "");
    let (host, truncated) = remote_sync::walk_host_files_bounded(
        &sftp,
        &target.spec.remote_path,
        "",
        &skip,
        HOST_NEW_WALK_CAP,
    )
    .await?;
    let pid = project_id.clone();
    let files = app_core::rt::spawn_blocking(move || {
        // Display only, as in the local-new pass: an unlisted set hides nothing.
        let (lockstep, tracked) = crate::services::git_peer::lockstep_tracked(&pid);
        let tracked = tracked.unwrap_or_default();
        let mirror = remote_sync::mirror_dir(&pid);
        // Anything but a positive "missing" counts as present: a row offers to
        // delete the host copy, so an unreadable mirror path must not get one.
        let in_mirror = |rel: &str| {
            !matches!(remote_sync::mirror_lstat(&mirror, rel), Ok(remote_sync::MirrorStat::Missing))
        };
        remote_sync::host_new_candidates(&snapshot, host, &tracked, lockstep, in_mirror, LOCAL_NEW_ROWS_CAP)
    })
    .await
    .unwrap_or_default();
    Ok(HostNewScan {
        files: files
            .into_iter()
            .map(|f| HostNewFile {
                rel_path: f.rel,
                size: f.size,
                mtime: f.mtime,
            })
            .collect(),
        truncated,
    })
}

/// One folder big enough to be worth a question before the first sync pass, with
/// what each side holds. A folder that exists on only one side reports zeros for
/// the other — which is itself the answer to "is this the host's data or mine?".
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BigFolderRow {
    pub rel: String,
    pub local_files: u64,
    pub local_bytes: u64,
    pub host_files: u64,
    pub host_bytes: u64,
    /// Already carrying an explicit exclusion marker (so re-opening the prompt
    /// shows the standing answer rather than asking again from scratch).
    pub excluded: bool,
}

/// The whole giant-folder answer, plus which sides it could actually measure.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BigFolderScan {
    pub folders: Vec<BigFolderRow>,
    /// The host tree was walked (i.e. the pool was live). When false the rows
    /// carry local numbers only — the caller re-runs once the project connects.
    pub host_scanned: bool,
    /// Why the host side is missing, when it is and the reason isn't "cold pool".
    pub host_error: Option<String>,
}

/// Find the folders too big to sync silently — on **both** sides.
///
/// This is the question `sync_auto_preview` asks one folder at a time, asked for
/// the whole project at the moment it matters: a project just created, imported,
/// or extended to a host, before anything has been hauled anywhere. Byte-sync
/// does not read `.gitignore`, so nothing else in the system would ever mention
/// that `node_modules/`, `data/` or `checkpoints/` is about to cross.
///
/// Read-only. The local mirror is walked directly; the host side is one `du -ak`
/// round trip over the pooled ControlMaster, and is **skipped** (not attempted)
/// when the pool is cold — dispatching at a dead session is what freezes the
/// window, and a disconnected project's answer is simply "local only, ask again
/// once connected".
///
/// `scan_host` (default **true**, so an ordinary host behaves exactly as before)
/// is what a **careful** host turns off. `du -ak -x` stats every file under the
/// project root, and on a cluster that root is very often on the *parallel*
/// filesystem — because that is precisely where the HPC workspace feature puts
/// it. A recursive stat of a whole tree is a metadata storm against a shared
/// Lustre/GPFS metadata server, which is the kind of thing a site's usage policy
/// actually names. That it is also *cheap for us* and *automatic on connect* is
/// what makes it worth gating: the caller decides, and a careful host's census
/// runs local-only until the user asks for the host half by name.
///
/// The host half is skipped, never faked: `hostScanned` stays false, which the
/// dialog already renders as "—" per row rather than as a zero.
///
/// `confirmed` is the tagged-host escape hatch (G.24). The `du` half used to be
/// refused **unconditionally** on a machine tagged HPC, which was right for the
/// automatic census — it fires on connect, so nobody asked for that particular
/// walk of a parallel filesystem — and wrong for the other caller: the file
/// view's "Large folders…" is a person naming this machine and asking for the
/// numbers. With no flag to carry that distinction the explicit ask could only
/// ever be refused, so the frontend was reduced to *saying* the census would be
/// local-only. It now refuses with `hpc_mode`'s `HPC_GUARD` sentinel instead —
/// the shape `disk_usage_scan` already uses — which `lib/remote/hpc/hpcGuard`'s
/// `withHpcConfirm` turns into a dialog naming the machine and one retry with
/// `confirmed: true`. Per run, never remembered, exactly as the other gate.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_big_folders(
    ctx: Ctx,
    project_id: String,
    scan_host: Option<bool>,
    confirmed: Option<bool>,
) -> Result<BigFolderScan, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let target =
        remote_target_for(&project_id).ok_or_else(|| "not a remote project".to_string())?;
    // A remote-only project has no mirror to census and nothing to exclude from
    // byte-sync: an empty scan, before the HPC question (the on-connect census
    // probes every remote project).
    if byte_sync_refusal(&target.spec).is_some() {
        return Ok(BigFolderScan {
            folders: Vec::new(),
            host_scanned: false,
            host_error: None,
        });
    }

    // The refusal comes BEFORE any work, so the retry the dialog offers repeats
    // nothing: a refused call did not walk the mirror either.
    //
    // Only a caller that actually wants the host half can trip it — asking for a
    // local-only census of a tagged project is not the act the tag guards, and
    // making it prompt would put a dialog in front of the automatic on-connect
    // census, which is the exact thing the tag exists to keep quiet.
    let wants_host = scan_host.unwrap_or(true);
    let tagged = crate::services::hpc_mode::is_hpc_spec(&target.spec);
    if wants_host && tagged && confirmed != Some(true) {
        return Err(crate::services::hpc_mode::guard_error(
            "du-scan",
            &target.spec,
        ));
    }

    // Local mirror walk (blocking fs work — off the UI thread).
    let mirror = remote_sync::mirror_dir(&project_id);
    let local = app_core::rt::blocking("sync", move || big_folders::scan_local(&mirror)).await?;

    // A confirmed census is the user asking for this machine by name, so it also
    // clears the dial policy that would otherwise refuse the `du`'s own ssh one
    // layer down — one confirmation covers the whole act (`disk_usage_scan`'s
    // rule, applied here for the same reason).
    let _dial = (confirmed == Some(true)).then(|| {
        crate::services::ssh_common::user_dial(
            &target.spec.user,
            &target.spec.host,
            target.spec.port,
        )
    });

    // Host walk, only when asked for AND with a live pool behind it. The pool
    // check is skipped entirely when the caller doesn't want the host half, so a
    // careful host is never even dialled for it.
    let connected = wants_host && pooled_sftp(pool, &project_id).await.is_some();
    let mut host_error = None;
    let host = if connected {
        let spec = target.spec.clone();
        let root = spec.remote_path.clone();
        match app_core::rt::blocking("sync", move || {
            crate::services::ssh_exec::remote_du_raw(&spec, &root)
        })
        .await?
        {
            Ok(out) => big_folders::scan_host(&target.spec.remote_path, &out),
            Err(e) => {
                host_error = Some(e);
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };

    // Merge by path: one row per folder, whichever side(s) reported it.
    let mut rows: std::collections::BTreeMap<String, BigFolderRow> = Default::default();
    for f in local {
        let row = rows
            .entry(f.rel.clone())
            .or_insert_with(|| BigFolderRow { rel: f.rel.clone(), ..Default::default() });
        row.local_files = f.files;
        row.local_bytes = f.bytes;
    }
    for f in host {
        let row = rows
            .entry(f.rel.clone())
            .or_insert_with(|| BigFolderRow { rel: f.rel.clone(), ..Default::default() });
        row.host_files = f.files;
        row.host_bytes = f.bytes;
    }

    let mut folders: Vec<BigFolderRow> = {
        let mut guard = manifest.lock().await;
        let m = ensure_loaded(&mut guard, &project_id);
        rows.into_values()
            .map(|mut r| {
                r.excluded = m.get(&r.rel).map(|e| e.excluded).unwrap_or(false);
                r
            })
            .collect()
    };
    folders.sort_by_key(|f| std::cmp::Reverse(f.host_bytes.max(f.local_bytes)));

    Ok(BigFolderScan {
        folders,
        host_scanned: connected,
        host_error,
    })
}

/// Record (or lift) an explicit byte-sync **exclusion** for one or more folders —
/// the answer the giant-folder prompt collects.
///
/// Stronger than `sync_set_auto(false)`, which only carves a path out of the
/// background engine: an exclusion is also honoured by the one-click whole-project
/// pull and push (`pull_subtree` / `sync_push`), which is the transfer the prompt
/// exists to keep off a multi-GB tree. Nothing is deleted either way — mirror bytes
/// already present stay exactly where they are.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_set_excluded(
    ctx: Ctx,
    project_id: String,
    rel_paths: Vec<String>,
    excluded: bool,
) -> Result<(), String> {
    refuse_remote_only(&project_id)?;
    edit_markers(ctx.get::<SyncManifestState>(), &project_id, &rel_paths, |entry| {
        entry.excluded = excluded;
        entry.is_dir = true;
        if excluded {
            // An excluded folder is not auto-synced, whatever an ancestor (or the
            // project-wide root marker) says — otherwise the background engine
            // would keep hauling what the pull path now skips.
            entry.auto_sync = false;
            entry.auto_off = true;
        }
    })
    .await
}

/// Return the sync status of every tracked path, re-stat'ing each selected FILE
/// on the host so the green/amber state is fresh (amber = host moved since the
/// last fetch). Directories report their stored selection (no re-stat). This is
/// the explicit "refresh" the plan calls out — there is no live watcher.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_status(
    ctx: Ctx,
    project_id: String,
) -> Result<Vec<SyncStatusEntry>, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    // A local project has no sync, and a remote-only one no mirror; return empty
    // rather than erroring (callers may probe indiscriminately).
    let Some(target) = remote_target_for(&project_id) else {
        return Ok(Vec::new());
    };
    if byte_sync_refusal(&target.spec).is_some() {
        return Ok(Vec::new());
    }
    // Snapshot the whole manifest under the lock; re-stat outside it. The full
    // snapshot (not just the (k,v) list) lets `is_auto` walk ancestor folder
    // markers to resolve each row's effective auto-sync flag.
    let snapshot: Manifest = {
        let mut guard = manifest.lock().await;
        ensure_loaded(&mut guard, &project_id).clone()
    };
    // Re-stat selected files when the pool is live; if cold, fall back to the
    // stored base (green for selected) rather than erroring out the whole panel.
    let sftp = pooled_sftp(pool, &project_id).await;
    // With lockstep on, the git-tracked tree is lockstep's (#28p D1): those files
    // travel as commits, byte-sync never touches them, and their manifest bases
    // (seeded at pairing, re-stamped after a checkout) go stale the moment a
    // fast-forward rewrites the *other* side. Stat'ing them here painted every
    // file a commit changed amber/orange until the content check happened to
    // heal it — and never healed one over the content-verify cutoff, leaving
    // orange rows whose pull/push buttons could not act (`drop_lockstep_tracked`
    // withholds them). Resolve the set once, off the async thread (git spawns).
    let (lockstep, lockstep_tracked): (bool, HashSet<String>) = {
        let pid = project_id.clone();
        app_core::rt::spawn_blocking(move || {
            let (enabled, tracked) = crate::services::git_peer::lockstep_tracked(&pid);
            // Display only: an unlisted set stats those files like any other.
            (enabled, tracked.unwrap_or_default())
        })
        .await
        .unwrap_or_default()
    };
    // Resolved once: every row below lstats under it.
    let mirror = Arc::new(remote_sync::mirror_dir(&project_id));
    let mut out = Vec::with_capacity(snapshot.len());
    // Partition without any network first: only selected FILES against a live
    // pool need a host re-stat. Everything else (unselected → none, directories →
    // green, cold pool → last-known-good green) resolves immediately.
    let mut to_stat: Vec<(String, SyncEntry, bool, bool)> = Vec::new();
    for (rel, entry) in &snapshot {
        let rel = rel.clone();
        // Effective auto-sync and exclusion both resolve against the whole manifest
        // (ancestor folder markers), so compute them before `rel` is moved into the
        // row. A file excluded only via an ancestor folder marker (no marker of its
        // own) must still drop out of the diverged (amber) view — `entry.excluded`
        // alone (the row's OWN marker, see `SyncStatusEntry::excluded`) would miss
        // that case.
        let auto = remote_sync::is_auto(&snapshot, &rel);
        let excluded_eff = remote_sync::is_excluded(&snapshot, &rel, "");
        if !entry.selected {
            // Auto implies selected, so an unselected row is never auto.
            out.push(SyncStatusEntry {
                excluded: entry.excluded,
                ..SyncStatusEntry::bare(rel, entry.is_dir, false, SyncState::None)
            });
        } else if entry.is_dir || lockstep_tracked.contains(&rel) {
            // A folder marker, or a lockstep-owned file: in step as of the last
            // commit on either side, kept so by `git_peer`, and reported green
            // exactly as the pairing seed meant it to read. Not stat'd — the host
            // was not consulted for this row, and an uncommitted local edit is
            // git's `M` marker, not a byte-sync divergence.
            out.push(SyncStatusEntry {
                auto_sync: auto,
                excluded: entry.excluded,
                ..SyncStatusEntry::bare(rel, entry.is_dir, true, SyncState::Green)
            });
        } else if sftp.is_some() {
            to_stat.push((rel, entry.clone(), auto, excluded_eff));
        } else {
            // Cold pool: the host can't be re-stat'd, but the local mirror still
            // can (no network) — so a local-only edit made while disconnected
            // still surfaces as amber instead of a stale green. The host side is
            // never flagged (nothing was checked).
            let local = mirror_file_meta(&mirror, &rel).map(|m| local_meta(&m));
            let (state, host_diverged, local_diverged) = judge(entry, None, local, excluded_eff);
            out.push(SyncStatusEntry {
                auto_sync: auto,
                excluded: entry.excluded,
                local_mtime: local.and_then(|(_, mtime)| mtime),
                host_diverged,
                local_diverged,
                ..SyncStatusEntry::bare(rel, false, true, state)
            });
        }
    }
    // Lockstep-owned files the manifest never recorded (committed after pairing)
    // read green for the same reason as the branch above. With no row they fell
    // to the tree's "none" default — a ⬆ push whose transfer `drop_lockstep_tracked`
    // withholds, so the dialog behind it could only be cancelled.
    for rel in remote_sync::lockstep_unrecorded(&snapshot, &lockstep_tracked, LOCKSTEP_ROWS_CAP) {
        out.push(SyncStatusEntry {
            auto_sync: remote_sync::is_auto(&snapshot, &rel),
            ..SyncStatusEntry::bare(rel, false, false, SyncState::Green)
        });
    }
    // Re-stat the selected files concurrently over the pooled SFTP session. The
    // client multiplexes many in-flight requests over the one channel, so a large
    // selection is latency-bound (~one round-trip worth) instead of N sequential
    // round-trips. `buffer_unordered` caps the in-flight count so a huge selection
    // can't flood the channel; order is irrelevant (the frontend keys status by
    // `rel_path`). The stat/compare rule itself is unchanged.
    if let Some(sftp) = &sftp {
        let statted = stream::iter(to_stat.into_iter().map(|(rel, entry, auto, excluded_eff)| {
            let sftp = Arc::clone(sftp);
            let root = target.spec.remote_path.clone();
            let project_id = project_id.clone();
            let mirror = Arc::clone(&mirror);
            async move {
                let host_abs = join_remote(&root, &rel);
                // Tri-state host stat: Ok(Some) = present, Ok(None) = the server's
                // NoSuchFile (positively gone), Err = could not check (dropped
                // session, permission, timeout). Only Ok(None) may feed the prune —
                // an Err collapsed into "gone" would let one dropped session mid-
                // refresh prune the entire manifest in a single save.
                let host_stat = sftp::metadata_opt_on(&sftp, &host_abs).await;
                // CRITICAL INVARIANT: `divergence(entry, None, …)` means "couldn't
                // check → don't flag", so passing the real Option through would flip
                // host-deleted files from amber to green. The (0, None) fallback is
                // therefore kept for state/divergence computation — it preserves
                // today's one-side-deleted amber EXACTLY; the tri-state is used
                // ONLY for both-gone detection (the prune below).
                let (size, mtime) = host_stat
                    .as_ref()
                    .ok()
                    .copied()
                    .flatten()
                    .unwrap_or((0, None));
                let host_for_compute = Some((size, mtime));
                // Same tri-state for the local mirror, by lstat: only a positive
                // NotFound is "gone"; any other error (permissions, an I/O fault)
                // or a link / special file must not license a prune.
                let local_stat: Result<Option<Stat>, String> =
                    mirror_file_tristate(&mirror, &rel).map(|m| m.map(|m| local_meta(&m)));
                // For state/divergence, keep today's semantics exactly: any
                // unreadable mirror file (gone OR erroring) reads as absent.
                let local = local_stat.as_ref().ok().copied().flatten();
                if remote_sync::should_prune(&entry, &host_stat, &local_stat) {
                    // Positively gone on both sides after a sync: nothing to
                    // compare, resolve, or protect — drop the manifest entry
                    // instead of emitting a row. The snapshot `entry` rides along
                    // so the removal can be guarded against a concurrent rewrite.
                    return (None, None, Some((rel, entry)));
                }
                let (mut state, mut hd, mut ld) = judge(&entry, host_for_compute, local, excluded_eff);
                // A metadata-only amber (same bytes, drifted mtime/size-vs-base) is a
                // false positive: for a small file, confirm against the actual bytes
                // and downgrade an identical pair to green, capturing the rebase so it
                // is re-recorded and stays green. Large files keep the heuristic.
                let mut rebase = None;
                if state == SyncState::Amber {
                    if let Some(local_vals) = local {
                        if let Some(rb) = verify_amber_identical(
                            &sftp,
                            &host_abs,
                            &project_id,
                            &rel,
                            &entry,
                            (size, mtime),
                            local_vals,
                        )
                        .await
                        {
                            state = SyncState::Green;
                            hd = false;
                            ld = false;
                            rebase = Some(rb);
                        }
                    }
                }
                (
                    Some(SyncStatusEntry {
                        auto_sync: auto,
                        excluded: entry.excluded,
                        host_mtime: mtime,
                        local_mtime: local.and_then(|(_, mtime)| mtime),
                        host_diverged: hd,
                        local_diverged: ld,
                        // An errored stat is not a check: only a host answer
                        // (present or NoSuchFile) counts as "checked".
                        host_checked: host_stat.is_ok(),
                        ..SyncStatusEntry::bare(rel, false, true, state)
                    }),
                    rebase,
                    None,
                )
            }
        }))
        .buffer_unordered(STAT_CONCURRENCY)
        .collect::<Vec<_>>()
        .await;
        // Split the rows from the content-verified rebases and the both-gone
        // prunes: the rows go straight to the response, the rebases + prunes are
        // applied to the manifest under the single-writer lock and persisted once
        // (only when at least one file self-healed or vanished on both sides).
        let mut rebases: Vec<ContentRebase> = Vec::new();
        let mut prunes: Vec<(String, SyncEntry)> = Vec::new();
        for (row, rb, prune) in statted {
            if let Some(rb) = rb {
                rebases.push(rb);
            }
            if let Some(p) = prune {
                prunes.push(p);
            }
            if let Some(row) = row {
                out.push(row);
            }
        }
        if !rebases.is_empty() || !prunes.is_empty() {
            let mut guard = manifest.lock().await;
            let m = ensure_loaded(&mut guard, &project_id);
            let healed = apply_status_heal(m, &rebases, &prunes);
            // A status refresh is background work (every 15 s): a failed save is
            // logged, and the heal that never landed is forgotten, not trusted —
            // the next refresh verifies those bytes again. A failed prune only
            // leaves the entry for the next refresh to prune.
            if let Err(e) = remote_sync::save_manifest_or_mark_stale(&project_id, m, &healed) {
                eprintln!("sync_status: could not save the sync record: {e}");
            }
        }
    }
    // NEW-local-file pass: files the mirror holds that the manifest has never
    // seen. Everything above iterates the manifest, so without this a file
    // created after the last transfer had NO row anywhere — no tree badge, no
    // diverged-list entry, nothing saying "exists only locally, can be
    // uploaded". Purely local work (git + fs), so it runs on a cold pool too.
    // For a git-backed mirror the listing is `ls-files -co --exclude-standard`:
    // .gitignore is the honest noise filter there (caches/venvs/results are
    // exactly what the user chose not to version, and a raw walk would report
    // them as thousands of "new" files). A non-repo mirror falls back to the
    // raw walk; either way the pure filter drops manifest'd, lockstep-owned
    // (tracked, when lockstep is on) and excluded paths, and caps the rest.
    {
        let pid = project_id.clone();
        let new_rows = app_core::rt::spawn_blocking(move || {
            let all: Vec<String> = match crate::services::git_peer::non_ignored_paths(&pid) {
                Some(set) => set.into_iter().collect(),
                None => remote_sync::walk_mirror_files(&pid, "").unwrap_or_default(),
            };
            // The tracked set resolved above (display only: an unlisted set hides
            // nothing).
            let candidates =
                remote_sync::local_new_candidates(&snapshot, all, &lockstep_tracked, lockstep, LOCAL_NEW_ROWS_CAP);
            candidates
                .into_iter()
                .filter_map(|rel| {
                    // Stat for the row's mtime; a file that vanished between the
                    // listing and here is simply not new any more.
                    let meta = mirror_file_meta(&mirror, &rel)?;
                    let (_, mtime) = local_meta(&meta);
                    Some(SyncStatusEntry {
                        auto_sync: remote_sync::is_auto(&snapshot, &rel),
                        local_mtime: mtime,
                        // The mirror side is what makes the row exist; the host
                        // was never asked (there is nothing to ask about).
                        local_diverged: true,
                        ..SyncStatusEntry::bare(rel, false, false, SyncState::LocalNew)
                    })
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        out.extend(new_rows);
    }
    Ok(out)
}

/// One side (local mirror OR host) of a tracked file, for the amber "resolve"
/// popup. `exists` is false when that side has no such file (deleted/never
/// created); `size`/`mtime` are then zero/None.
#[derive(Debug, Clone, Serialize)]
pub struct SideMeta {
    pub exists: bool,
    pub size: u64,
    /// Unix seconds, when the side reports one.
    pub mtime: Option<u64>,
}

impl SideMeta {
    fn of(stat: Option<Stat>) -> Self {
        match stat {
            Some((size, mtime)) => Self { exists: true, size, mtime },
            None => Self { exists: false, size: 0, mtime: None },
        }
    }
}

/// Local + host metadata for one tracked file, plus the recorded base — backs
/// the amber divergence popup (size/mtime on each side so the user can see what
/// changed before choosing "take local" or "take remote").
#[derive(Debug, Clone, Serialize)]
pub struct SyncFileMeta {
    pub rel_path: String,
    pub local: SideMeta,
    pub host: SideMeta,
    /// Host base (size + mtime) captured at the last pull/push — what the
    /// green/amber state is judged against.
    pub base_size: u64,
    pub base_mtime: Option<u64>,
}

/// Return the local-mirror and current-host metadata for one file so the amber
/// popup can show the concrete divergence (size + mtime, per side) alongside the
/// recorded base. Requires a live pooled connection to stat the host; a cold
/// pool errors via `resolve` (the popup only opens for a connected project).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_file_meta(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
) -> Result<SyncFileMeta, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let (target, sftp) = resolve(&project_id, pool).await?;
    let host_abs = join_remote(&target.spec.remote_path, &rel_path);
    let host = SideMeta::of(sftp::metadata_on(&sftp, &host_abs).await.ok());
    let mirror = remote_sync::mirror_dir(&project_id);
    let local = SideMeta::of(mirror_file_meta(&mirror, &rel_path).map(|m| local_meta(&m)));
    let (base_size, base_mtime) = {
        let mut guard = manifest.lock().await;
        let m = ensure_loaded(&mut guard, &project_id);
        m.get(&rel_path)
            .map(|e| (e.host_size, e.host_mtime))
            .unwrap_or((0, None))
    };
    Ok(SyncFileMeta {
        rel_path,
        local,
        host,
        base_size,
        base_mtime,
    })
}

/// Byte-for-byte check for one diverged (amber) file, run when the three-way
/// merge viewer opens it. If the local mirror and the current host copy hold
/// **identical bytes**, the divergence was metadata-only (a re-save with the same
/// content, a bare `touch`, or a stale base): re-record the sync base from both
/// sides' fresh `(size, mtime)` so the file clears amber → green — no transfer,
/// since the bytes already match — and return `true`. Returns `false` when the
/// sides genuinely differ, or when either side is missing/unreadable (a real
/// divergence the viewer must resolve). Requires a live pooled connection to read
/// the host over SFTP; a cold pool errors via `resolve`.
///
/// This is the same "amber is size+mtime, not content" self-heal that
/// [`verify_amber_identical`] applies during a `sync_status` refresh, but WITHOUT
/// that path's size cutoff: the user explicitly opened the viewer for this one
/// file, so reading it once — however large — is a decision, not the per-refresh
/// cost the heuristic exists to avoid.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_resolve_if_identical(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
) -> Result<bool, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let (_op, target, sftp) = manual_session(&project_id, pool).await?;
    let host_abs = join_remote(&target.spec.remote_path, &rel_path);
    // Read both sides fully. A side that can't be read (deleted on the host, never
    // pulled locally) is not "identical" — leave it amber for the merge viewer.
    // A file past the sync cap is never compared in memory: not provably identical.
    let Ok(Some(host_bytes)) = sftp::read_file_up_to(&sftp, &host_abs, remote_sync::MAX_SYNC_FILE_BYTES).await else {
        return Ok(false);
    };
    let Some(local_bytes) = read_mirror_bytes(&project_id, &rel_path).await else {
        return Ok(false);
    };
    if host_bytes != local_bytes {
        return Ok(false);
    }
    // Identical: stamp a fresh base from each side's current metadata so the file
    // goes (and stays) green without any byte transfer.
    let host = sftp::metadata_on(&sftp, &host_abs)
        .await
        .unwrap_or((host_bytes.len() as u64, None));
    let local = remote_sync::local_size_mtime(mirror_file_meta(&remote_sync::mirror_dir(&project_id), &rel_path));
    let mut guard = manifest.lock().await;
    let m = ensure_loaded(&mut guard, &project_id);
    remote_sync::record_pull(m, &rel_path, host, local);
    remote_sync::save_manifest(&project_id, m)?;
    Ok(true)
}

/// Propagate a one-sided deletion of a tracked file to the other side, so the
/// diverged (orange) list can finish a deletion instead of only undoing it.
///
/// A file deleted on exactly one side sits amber with only one live action: pull
/// (restore the mirror from the host) or push (restore the host from the mirror).
/// Both *undo* the deletion; nothing could *complete* it, so a file deleted
/// locally kept resurrecting from the host however often it was deleted. This is
/// the missing half: `side` names which copy dies — `"host"` applies a local
/// deletion to the host, `"local"` accepts a host deletion into the mirror.
///
/// Two verifications gate the delete, both against the live state rather than the
/// cached status the button was drawn from (the click can be minutes stale):
/// - the side the deletion supposedly happened on must be **positively absent** —
///   for the host that means the SFTP `NoSuchFile` answer, never a stat error
///   (the same tri-state rule the both-gone prune lives by); a file that is
///   actually still there means the premise is wrong and the command refuses;
/// - a surviving copy that is *already* gone is not an error: both sides absent
///   is the both-gone state, so the entry is pruned and the command succeeds
///   without deleting anything.
///
/// Deleting the mirror copy is recorded in the local-loss log (`LossKind::Deleted`)
/// — it is user-confirmed, but the log is the record of every destructive local
/// write and an explicit one is still one. The manifest entry is removed under the
/// same snapshot guard the status prune uses, so a concurrent pull that revived
/// the file keeps its fresh base.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_apply_delete(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
    side: String,
) -> Result<(), String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    if rel_path.is_empty() {
        return Err("a deletion names one file, never the project root".to_string());
    }
    if side != "host" && side != "local" {
        return Err(format!("unknown delete side: {side}"));
    }
    let (_op, target, sftp) = manual_session(&project_id, pool).await?;
    let host_abs = join_remote(&target.spec.remote_path, &rel_path);
    let mirror_path = mirror_local_path(&project_id, &rel_path);
    // Snapshot the entry now: the removal below is guarded on it being unchanged,
    // exactly like the status pass's both-gone prune.
    let snapshot = {
        let mut guard = manifest.lock().await;
        let m = ensure_loaded(&mut guard, &project_id);
        let entry = m.get(&rel_path).cloned();
        if entry.as_ref().is_some_and(|e| e.is_dir) {
            return Err("a directory marker has no copy to delete".to_string());
        }
        entry
    };
    // Tri-state host stat: present / positively gone / could not check.
    let host_stat = sftp::metadata_opt_on(&sftp, &host_abs).await;
    // By lstat: a link (even a dangling one) is something there, not "deleted".
    let local_exists = match remote_sync::mirror_lstat(&remote_sync::mirror_dir(&project_id), &rel_path) {
        Ok(remote_sync::MirrorStat::Missing) => false,
        Ok(_) => true,
        Err(e) => return Err(format!("could not check the local mirror copy: {e}")),
    };
    if side == "host" {
        // Premise: the file was deleted locally. Refuse if the mirror copy is in
        // fact still there — this action must never become a way to delete a host
        // file that has a live local twin.
        if local_exists {
            return Err(
                "the local mirror still holds this file — this action only propagates a local deletion".to_string(),
            );
        }
        match host_stat {
            Ok(Some(_)) => sftp::remove_file_on(&sftp, &host_abs).await?,
            Ok(None) => {} // already gone on both sides — just prune below
            Err(e) => return Err(format!("could not check the host copy: {e}")),
        }
    } else {
        // Premise: the file was deleted on the host. Only the positive NoSuchFile
        // answer licenses deleting the mirror copy — an errored stat must not.
        match host_stat {
            Ok(None) => {}
            Ok(Some(_)) => {
                return Err(
                    "the host still holds this file — this action only accepts a host deletion"
                        .to_string(),
                )
            }
            Err(e) => return Err(format!("could not confirm the host copy is gone: {e}")),
        }
        if local_exists {
            // #863: never unlink through a symlinked directory out of the mirror.
            remote_sync::confined_mirror_path(&remote_sync::mirror_dir(&project_id), &rel_path)?;
            std::fs::remove_file(&mirror_path)
                .map_err(|e| format!("delete local mirror copy failed: {e}"))?;
            // The mirror copy was the file's last copy anywhere; the confirm dialog
            // said so, and the local-loss log keeps the record. Recorded AFTER the
            // delete (unlike `warn_overwritten`, whose evidence the write destroys):
            // a failed delete must not log a loss that never happened.
            local_loss::record_paths(
                &project_id,
                local_loss::LossSource::Sync,
                local_loss::LossKind::Deleted,
                "Accepted a host-side deletion (diverged-files list)",
                vec![rel_path.clone()],
                None,
            );
        }
    }
    // Both sides are gone now: drop the manifest entry so the row leaves the
    // orange list — guarded against a concurrent rewrite reviving the file.
    if let Some(snapshot) = snapshot {
        let mut guard = manifest.lock().await;
        let m = ensure_loaded(&mut guard, &project_id);
        if m.get(&rel_path) == Some(&snapshot) {
            m.remove(&rel_path);
            // Nothing to forget: the entry that stays on disk has no copy left on
            // either side, and the next status prunes it. Say so, though — the
            // user asked for this.
            remote_sync::save_manifest_or_mark_stale(&project_id, m, &[]).map_err(|e| {
                format!("'{rel_path}' was deleted, but its sync record could not be saved: {e}")
            })?;
        }
    }
    Ok(())
}

/// Cap on the per-file host stats a **push** preview will pay for. A push preview
/// re-stats every file it would write, which is the same round-trip count the push
/// itself pays — fine for a folder, wasteful for a whole tree. Past this count the
/// preview reports the file/byte totals and says outright that the receiving side
/// was not inspected (`exact: false`) rather than quietly reporting zero
/// overwrites, which would read as "this replaces nothing".
const PUSH_PREVIEW_STAT_CAP: usize = 2000;

/// Cap on the named paths a preview carries back. The count is always exact
/// (`destructive_total`); the list is only what the dialog shows.
const PREVIEW_NAME_CAP: usize = 24;

/// What a pull or push would actually do, read **before** it runs — the numbers
/// behind the confirmation every transfer now asks for.
///
/// Byte-sync's two manual transfers each write one side's bytes over the other's,
/// and both used to be a single unconfirmed click on a file *or a whole folder*.
/// That is fine when the receiving side has nothing, and is data loss when it has
/// edits nobody else holds — from the button alone the two are indistinguishable,
/// which is exactly what made the click dangerous. So the frontend asks first, and
/// this is what it asks *with*: how much would move, how much of it lands on top
/// of an existing file, and — the load-bearing number — how many of those carry
/// changes that exist nowhere else and would be gone.
///
/// Read-only: it walks and stats, it never transfers, records a base or touches
/// the manifest.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTransferPreview {
    /// Files the transfer would write.
    pub files: usize,
    /// Their total size in bytes (source side).
    pub bytes: u64,
    /// How many of them already exist on the *receiving* side (i.e. would be
    /// replaced rather than created).
    pub overwrites: usize,
    /// Receiving-side paths whose current content would be **lost**: for a pull,
    /// mirror files edited since the last sync; for a forced push, host files that
    /// moved since the last sync. Capped at [`PREVIEW_NAME_CAP`] entries.
    pub destructive: Vec<String>,
    /// The full count behind `destructive` (which is only the shown prefix).
    pub destructive_total: usize,
    /// Push only, non-forced: files that would be BLOCKED as stale and queued for
    /// per-file resolution instead of written.
    pub conflicts: usize,
    /// Git-tracked files omitted because lockstep owns them and moves them as
    /// commits instead of loose bytes.
    pub tracked: usize,
    /// Whether the receiving side was actually inspected. False when the push
    /// preview gave up on per-file stats (see [`PUSH_PREVIEW_STAT_CAP`]) **or**
    /// when a host stat errored out — the overwrite/destructive/conflict counts
    /// are then unknown, not zero, and the dialog must keep saying so rather than
    /// promising that nothing on the far side is replaced.
    pub exact: bool,
}

/// What a manual transfer of `under` leaves to byte-sync out of the files found
/// there, and how many it withheld.
struct Withheld<T> {
    kept: Vec<T>,
    /// Files found before anything was withheld.
    walked: usize,
    /// Dropped by an exclusion marker below `under` ([`remote_sync::is_excluded`]).
    excluded: usize,
    /// Left to lockstep, which moves the git-tracked files as commits.
    tracked: usize,
}

impl<T> Withheld<T> {
    /// Why a transfer that names a file or folder has nothing to move: such a
    /// click used to do nothing and say so nowhere. `None` when something is
    /// left, and for a whole-project transfer (`""`), where an empty tree is a
    /// legitimate steady state. `moved` is "pulled" or "pushed", `absent` the
    /// sentence for a path that held no candidate at all.
    fn refusal(&self, under: &str, moved: &str, absent: &str) -> Option<String> {
        if !self.kept.is_empty() || under.is_empty() {
            return None;
        }
        Some(if self.tracked > 0 && self.excluded == 0 {
            tracked_refusal(under, moved)
        } else if self.walked > 0 {
            format!("'{under}' is excluded from sync — nothing was {moved}")
        } else {
            format!("'{under}' {absent}")
        })
    }
}

/// Why a named path moved nothing because lockstep owns it.
fn tracked_refusal(rel: &str, moved: &str) -> String {
    format!("'{rel}' is git-tracked and travels as a commit through Git Lockstep — nothing was byte-{moved}")
}

/// The mirror files an explicit push list names — each path walked (`walk`,
/// [`remote_sync::walk_mirror_files`] outside tests) as its own push would walk
/// it, a file named twice moved once — and, for each path that holds none, why.
fn named_mirror_files(
    paths: Vec<String>,
    walk: impl Fn(&str) -> Result<Vec<String>, String>,
) -> (Vec<String>, Vec<(String, String)>) {
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut absent = Vec::new();
    for rel in paths {
        match walk(&rel) {
            Ok(found) if found.is_empty() => {
                let why = format!(
                    "'{rel}' has nothing to push — not present in the local mirror \
                     (or a symlink/nested-repo subtree, which byte-sync never pushes)"
                );
                absent.push((rel, why));
            }
            Ok(found) => files.extend(found.into_iter().filter(|f| seen.insert(f.clone()))),
            Err(e) => absent.push((rel, e)),
        }
    }
    (files, absent)
}

/// The host files an explicit pull list names — each path as its own pull
/// would find it, a few stats at a time — and, for each path that holds none,
/// why.
async fn named_host_files(
    sftp: &Sftp,
    remote_root: &str,
    paths: Vec<String>,
) -> (Vec<remote_sync::HostFile>, Vec<(String, String)>) {
    let mut found = stream::iter(paths)
        .map(|rel| async move {
            let files = host_files_for(sftp, remote_root, &rel).await.map(|(listed, _)| listed);
            (rel, files)
        })
        .buffered(STAT_CONCURRENCY);
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut absent = Vec::new();
    while let Some((rel, outcome)) = found.next().await {
        match outcome {
            Ok(listed) if listed.is_empty() => {
                absent.push((rel.clone(), format!("'{rel}' has nothing to pull — the host holds no regular file there")));
            }
            Ok(listed) => files.extend(listed.into_iter().filter(|f| seen.insert(f.rel.clone()))),
            Err(e) => absent.push((rel, e)),
        }
    }
    (files, absent)
}

/// The candidates of a manual transfer of `under`, as the preview and the
/// transfer both see them: without what an exclusion below `under` covers, and
/// with the same tracked-tree ownership split as the background engine. `Err`
/// when lockstep is on and git could not list what it owns.
///
/// `under` is `None` for an explicit file list (the diverged view's "…for
/// all"): each file is named on its own there, and a transfer that names a path
/// ignores the markers on and above it, so no exclusion applies — exactly what
/// one transfer per file did.
async fn withhold<T>(
    manifest: &SyncManifestState,
    project_id: &str,
    under: Option<&str>,
    files: Vec<T>,
    rel: impl Fn(&T) -> &str,
) -> Result<Withheld<T>, String> {
    let walked = files.len();
    let files: Vec<T> = match under {
        None => files,
        Some(under) => {
            let mut guard = manifest.lock().await;
            let m = ensure_loaded(&mut guard, project_id);
            files.into_iter().filter(|file| !remote_sync::is_excluded(m, rel(file), under)).collect()
        }
    };
    let excluded = walked - files.len();
    let (enabled, tracked) = {
        let pid = project_id.to_string();
        app_core::rt::spawn_blocking(move || crate::services::git_peer::lockstep_tracked(&pid))
            .await
            .map_err(|e| e.to_string())?
    };
    let (kept, tracked) = drop_tracked_files(files, &tracked, enabled, rel)?;
    Ok(Withheld { kept, walked, excluded, tracked })
}

/// The host files a pull of `rel` moves: its subtree when `rel` is a folder
/// (true), the one file otherwise.
///
/// Which of the two is asked of the host, never read off a failed walk: a
/// folder whose walk broke (a subfolder it may not list, a dropped session) is
/// that error, not "one file" the size of a directory entry.
async fn host_files_for(
    sftp: &Sftp,
    remote_root: &str,
    rel: &str,
) -> Result<(Vec<remote_sync::HostFile>, bool), String> {
    let abs = join_remote(remote_root, rel);
    let absent = || format!("'{rel}' is not on the host");
    // The project root is a folder by definition (and is walked even while missing,
    // as before: that walk's own error names it).
    if rel.is_empty() || sftp::is_dir_opt_on(sftp, &abs).await?.ok_or_else(absent)? {
        return Ok((remote_sync::walk_host_files(sftp, remote_root, rel).await?, true));
    }
    let (size, mtime, mode) = sftp::metadata_opt_with_mode_on(sftp, &abs).await?.ok_or_else(absent)?;
    Ok((vec![remote_sync::HostFile { rel: rel.to_string(), size, mtime, mode }], false))
}

fn drop_tracked_files<T>(
    files: Vec<T>,
    tracked: &Result<HashSet<String>, String>,
    enabled: bool,
    rel: impl Fn(&T) -> &str,
) -> Result<(Vec<T>, usize), String> {
    if !enabled {
        return Ok((files, 0));
    }
    let tracked = tracked
        .as_ref()
        .map_err(|e| crate::services::sync_auto::lockstep_unknown(e))?;
    let before = files.len();
    let kept = files
        .into_iter()
        .filter(|file| !tracked.contains(rel(file)))
        .collect::<Vec<_>>();
    let omitted = before - kept.len();
    Ok((kept, omitted))
}

/// Price a pull or push before it runs (see [`SyncTransferPreview`]).
///
/// `direction` is `"pull"` (host → mirror) or `"push"` (mirror → host).
/// `rel_paths`, when given, is an explicit file list (the diverged-files view's
/// bulk resolve) and replaces the subtree walk of `rel_path`; otherwise `rel_path`
/// is walked exactly as the transfer itself would walk it, exclusions included, so
/// the numbers describe the transfer that is actually about to happen.
/// `force` mirrors `sync_push`'s flag: it turns what would have been a blocked
/// conflict into a destroyed host file, which is the difference the dialog exists
/// to state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_transfer_preview(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
    direction: String,
    force: bool,
    rel_paths: Option<Vec<String>>,
) -> Result<SyncTransferPreview, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let (target, sftp) = resolve(&project_id, pool).await?;
    match direction.as_str() {
        "pull" => {
            preview_pull(
                &project_id,
                &target,
                &sftp,
                &rel_path,
                rel_paths,
                manifest,
            )
            .await
        }
        "push" => {
            preview_push(
                &project_id,
                &target,
                &sftp,
                &rel_path,
                rel_paths,
                force,
                manifest,
            )
            .await
        }
        other => Err(format!("unknown sync direction '{other}'")),
    }
}

/// The pull half of [`sync_transfer_preview`]: walk the host side, then ask the
/// mirror what it is about to lose.
async fn preview_pull(
    project_id: &str,
    target: &RemoteTarget,
    sftp: &Sftp,
    rel: &str,
    rel_paths: Option<Vec<String>>,
    manifest: &SyncManifestState,
) -> Result<SyncTransferPreview, String> {
    // Source side: the same host files `pull_subtree` would transfer.
    let root = target.spec.remote_path.as_str();
    let named = rel_paths.is_some();
    let files: Vec<remote_sync::HostFile> = match rel_paths {
        Some(paths) => {
            stream::iter(paths.into_iter().map(|rel| async move {
                let (size, mtime) = remote_sync::stat_or_zero(sftp, &join_remote(root, &rel)).await;
                remote_sync::HostFile { rel, size, mtime, mode: None }
            }))
            .buffered(STAT_CONCURRENCY)
            .collect()
            .await
        }
        None => host_files_for(sftp, root, rel).await?.0,
    };
    let under = (!named).then_some(rel);
    let Withheld { kept: files, tracked, .. } = withhold(manifest, project_id, under, files, |f| &f.rel).await?;

    let bytes = files.iter().map(|f| f.size).sum();
    let overwrites = files
        .iter()
        .filter(|f| mirror_local_path(project_id, &f.rel).is_file())
        .count();
    let rels: Vec<String> = files.iter().map(|f| f.rel.clone()).collect();
    // The same rule `pull_subtree` files a local-loss warning for, asked *before*
    // the transfer instead of reported after it.
    let doomed = unsynced_local_edits(project_id, manifest, &rels).await;
    Ok(SyncTransferPreview {
        files: files.len(),
        bytes,
        overwrites,
        destructive_total: doomed.len(),
        destructive: doomed.into_iter().take(PREVIEW_NAME_CAP).collect(),
        conflicts: 0,
        tracked,
        exact: true,
    })
}

/// The push half of [`sync_transfer_preview`]: walk the mirror, then re-stat the
/// host per file exactly as `sync_push` does — up to [`PUSH_PREVIEW_STAT_CAP`].
async fn preview_push(
    project_id: &str,
    target: &RemoteTarget,
    sftp: &Sftp,
    rel: &str,
    rel_paths: Option<Vec<String>>,
    force: bool,
    manifest: &SyncManifestState,
) -> Result<SyncTransferPreview, String> {
    let named = rel_paths.is_some();
    let files = match rel_paths {
        Some(paths) => paths,
        None => remote_sync::walk_mirror_files(project_id, rel)?,
    };
    let under = (!named).then_some(rel);
    let Withheld { kept: files, tracked, .. } = withhold(manifest, project_id, under, files, String::as_str).await?;
    let mirror = remote_sync::mirror_dir(project_id);
    let bytes = files
        .iter()
        .filter_map(|r| mirror_file_meta(&mirror, r))
        .map(|m| m.len())
        .sum();

    if files.len() > PUSH_PREVIEW_STAT_CAP {
        return Ok(SyncTransferPreview {
            files: files.len(),
            bytes,
            tracked,
            exact: false,
            ..Default::default()
        });
    }

    let mut overwrites = 0usize;
    let mut conflicts = 0usize;
    let mut unchecked = 0usize;
    let mut doomed: Vec<String> = Vec::new();
    let bases: Vec<SyncEntry> = {
        let mut guard = manifest.lock().await;
        let m = ensure_loaded(&mut guard, project_id);
        files.iter().map(|r| m.get(r).cloned().unwrap_or_default()).collect()
    };
    // The host stats ride the pooled channel together, as the status refresh's do.
    let root = target.spec.remote_path.as_str();
    let host_paths: Vec<String> = files.iter().map(|r| join_remote(root, r)).collect();
    let stats: Vec<Result<Option<Stat>, String>> = stream::iter(host_paths)
        .map(|host_abs| async move { sftp::metadata_opt_on(sftp, &host_abs).await })
        .buffered(STAT_CONCURRENCY)
        .collect()
        .await;
    for ((r, base), stat) in files.iter().zip(bases).zip(stats) {
        // Tri-state, for the same reason the manifest prune is tri-state: a stat
        // that FAILED (permission, dropped session) is not a host file that is
        // absent. Collapsing the two used to only *undercount* an overwrite, which
        // was invisible; now that a settled `overwrites == 0` is what makes the
        // dialog say "nothing on the host is replaced", an error read as absence
        // would be a false reassurance in exactly the case that deserves the
        // warning. So an unchecked file drops `exact`, which puts the dialog back
        // on "the receiving side could not be checked".
        let host = stat.unwrap_or_else(|_| {
            unchecked += 1;
            None
        });
        if host.is_some() {
            overwrites += 1;
        }
        if remote_sync::push_decision(&base, host) == PushDecision::Stale {
            // Stale means the host moved past our base. Without `force` the push
            // blocks and asks; with it, that host copy is what gets destroyed.
            if force {
                doomed.push(r.clone());
            } else {
                conflicts += 1;
            }
        }
    }
    Ok(SyncTransferPreview {
        files: files.len(),
        bytes,
        overwrites,
        destructive_total: doomed.len(),
        destructive: doomed.into_iter().take(PREVIEW_NAME_CAP).collect(),
        conflicts,
        tracked,
        exact: unchecked == 0,
    })
}

/// Result of a local→remote push: how many files were written, which
/// project-relative paths were blocked by a stale host base (only populated when
/// `force` is false — the frontend prompts per conflict and re-calls with the
/// user's choice), and which ones the transfer itself failed on.
///
/// The failure half exists because a per-file error is NOT a command error: one
/// unwritable path must not abort the other nine hundred, so the loop logs and
/// carries on. It used to log to stderr and nowhere else, which made the two
/// outcomes a user cares about most — "it pushed nothing because the host refused
/// every write" and "it pushed everything" — render identically as a button that
/// did nothing. `failed_total` is the count; `failed` is a capped sample of the
/// names and `first_error` the first message, because *why* is the actionable
/// half and repeating one permission-denied per file is not.
#[derive(Debug, Clone, Serialize)]
pub struct SyncPushResult {
    pub pushed: usize,
    pub conflicts: Vec<String>,
    pub failed_total: usize,
    pub failed: Vec<String>,
    pub first_error: Option<String>,
    /// Files dropped by the exclusion filter before any transfer was attempted —
    /// the count that distinguishes "pushed nothing because nothing qualified"
    /// from "pushed everything".
    pub skipped_excluded: usize,
    /// Files omitted because enabled git lockstep owns their tracked paths.
    pub skipped_tracked: usize,
    /// The project's current notice of mirror files left out of pushes (a link,
    /// a special file, one over the cap): this push's and the background
    /// pass's, so the UI replaces what it shows.
    pub skipped_unsafe: remote_sync::MirrorSkips,
}

/// The files a push failed on: the count, a capped sample of the names and the
/// first reason ([`SyncPushResult`]'s failure half).
#[derive(Default)]
struct PushFailures {
    total: usize,
    sample: Vec<String>,
    first: Option<String>,
}

impl PushFailures {
    fn note(&mut self, rel: &str, why: String) {
        self.total += 1;
        if self.sample.len() < PREVIEW_NAME_CAP {
            self.sample.push(rel.to_string());
        }
        self.first.get_or_insert(why);
    }
}

/// Push a local mirror file or folder subtree to the host (the bidirectional
/// other half of `sync_pull`). For each file: re-stat the host and compare to the
/// manifest base. A file whose host base is unchanged (or that the host doesn't
/// have yet) is written atomically (temp + rename). A file whose host moved since
/// the last sync is BLOCKED and returned in `conflicts` — unless `force` is set
/// (the user chose "keep local"), which overwrites it. Never silently clobbers.
///
/// `rel_paths`, when given, is an explicit file list (the diverged view's
/// "…for all") pushed as ONE transfer: one writer turn, one lockstep listing,
/// the transfers a few at a time and the records saved in batches. One command
/// per file paid all of that per file and made a few hundred files take
/// minutes. A named file that cannot go (absent, git-tracked) is a per-file
/// failure, as its own push's refusal was.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_push(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
    force: bool,
    rel_paths: Option<Vec<String>>,
) -> Result<SyncPushResult, String> {
    let pool = ctx.get::<RemotePoolState>();
    let manifest = ctx.get::<SyncManifestState>();
    let (_op, target, sftp) = manual_session(&project_id, pool).await?;
    let mut failures = PushFailures::default();
    let named = rel_paths.is_some();
    let files = match rel_paths {
        None => remote_sync::walk_mirror_files(&project_id, &rel_path)?,
        Some(paths) => {
            let pid = project_id.clone();
            let (files, absent) = app_core::rt::spawn_blocking(move || {
                named_mirror_files(paths, |rel| remote_sync::walk_mirror_files(&pid, rel))
            })
                .await
                .map_err(|e| e.to_string())?;
            for (rel, why) in absent {
                failures.note(&rel, why);
            }
            files
        }
    };
    let named_files = named.then(|| files.clone());
    // Excluded folders are excluded in BOTH directions: a mirror-side copy of an
    // excluded tree (an earlier pull, a local build) must not be pushed up either —
    // unless the push names that folder (or one inside it), as a pull may.
    let under = (!named).then_some(rel_path.as_str());
    let withheld = withhold(manifest, &project_id, under, files, String::as_str).await?;
    if let Some(refusal) = withheld.refusal(
        &rel_path,
        "pushed",
        "has nothing to push — not present in the local mirror \
         (or a symlink/nested-repo subtree, which byte-sync never pushes)",
    ) {
        return Err(refusal);
    }
    let Withheld { kept: files, excluded: skipped_excluded, tracked: skipped_tracked, .. } = withheld;
    // A named file lockstep owns was refused by its own push; it fails here.
    if let Some(named_files) = named_files {
        let kept: HashSet<&str> = files.iter().map(String::as_str).collect();
        for rel in named_files.iter().filter(|rel| !kept.contains(rel.as_str())) {
            failures.note(rel, tracked_refusal(rel, "pushed"));
        }
    }
    let total = files.len();
    emit(&ctx, &project_id, "start", &rel_path, 0, total);
    let mut pushed = 0usize;
    let mut conflicts = Vec::new();
    let mut done = 0usize;
    let records = remote_sync::RecordBatch::new(manifest, &project_id);
    // The bytes are on the host but the record is not: reported as a failure
    // (the file now reads as changed on both sides, and its next push asks
    // first) so the result never claims a clean push.
    let unrecorded = |saved: Result<(), remote_sync::Unrecorded>, pushed: &mut usize, failures: &mut PushFailures| {
        let Err(lost) = saved else { return };
        *pushed -= lost.paths.len();
        for rel in &lost.paths {
            failures.note(rel, format!("pushed '{rel}', but its sync record could not be saved: {}", lost.error));
        }
    };
    // What one file's bounded remote work resolved to (a conflict costs no transfer;
    // a push carries the new host base back for the manifest).
    enum PushStep {
        Conflict,
        Pushed(remote_sync::PushedFile),
    }
    let mirror_root = remote_sync::mirror_dir(&project_id);
    // A stall is a fault of the *connection*, not of its file: every remaining
    // file would time out the same way (each still blocking the UI for a full
    // `PUSH_FILE_TIMEOUT`), so the first stall stops any further file from
    // starting rather than plodding through 47 identical timeouts. Files already
    // in flight finish under their own timeouts and are reported as usual; the
    // `done` emit below still fires, clearing the frozen progress and freeing
    // the session for other pushes.
    let stalled = AtomicBool::new(false);
    let (files, root, pid, sftp) = (&files, target.spec.remote_path.as_str(), project_id.as_str(), &*sftp);
    let (mirror, manifest_ref, stalled_ref) = (&mirror_root, manifest, &stalled);
    // The remote half of each file runs a few at a time (`sync_pool`); the
    // recording below takes the outcomes one by one, in file order.
    let (transfers, mut finished) = sync_pool::run_ordered(
        files.len(),
        sync_pool::Limits::TRANSFERS,
        // The push reads the mirror copy whole: its size is what it holds.
        |i| mirror_file_meta(mirror, &files[i]).map_or(0, |m| m.len()),
        || stalled_ref.load(Ordering::SeqCst),
        move |i| {
            let rel = files[i].as_str();
            async move {
                let host_abs = join_remote(root, rel);
                // Snapshot the base under the lock (released before the transfer).
                let base = {
                    let mut guard = manifest_ref.lock().await;
                    let m = ensure_loaded(&mut guard, pid);
                    m.get(rel).cloned().unwrap_or_default()
                };
                // Bound every SFTP round-trip for this file: the host re-stat AND the
                // write both ride the pooled session, and either can hang forever on a
                // session that has silently dropped (see `PUSH_FILE_TIMEOUT`). `timeout`
                // turns that into a per-file outcome the loop can act on instead of a
                // wedged command.
                let outcome = tokio::time::timeout(PUSH_FILE_TIMEOUT, async {
                    // Only a positive NoSuchFile is "not on the host": a stat that could
                    // not answer used to read as gone, so a never-synced file was pushed
                    // over a real one. It fails this file instead — `force` included,
                    // which overrides a known conflict, not an unknown host.
                    let host = sftp::metadata_opt_on(sftp, &host_abs)
                        .await
                        .map_err(|e| format!("could not check the host copy of '{rel}': {e}"))?;
                    if remote_sync::push_decision(&base, host) == PushDecision::Stale && !force {
                        return Ok::<PushStep, String>(PushStep::Conflict);
                    }
                    match remote_sync::push_file_atomic(sftp, mirror, rel, &host_abs).await {
                        Ok(done) => Ok(PushStep::Pushed(done)),
                        Err(remote_sync::PushError::Skipped(skip)) => {
                            let msg = skip.to_string();
                            remote_sync::note_mirror_skip(pid, skip);
                            Err(msg)
                        }
                        Err(e) => Err(e.to_string()),
                    }
                })
                .await;
                if outcome.is_err() {
                    stalled_ref.store(true, Ordering::SeqCst);
                }
                outcome
            }
        },
    );
    let settle = async {
        while let Some((i, outcome)) = finished.recv().await {
            let rel = &files[i];
            match outcome {
                Ok(Ok(PushStep::Conflict)) => conflicts.push(rel.clone()),
                Ok(Ok(PushStep::Pushed(done))) => {
                    remote_sync::clear_mirror_skip(pid, rel);
                    pushed += 1;
                    let saved = records.record(rel, Transfer::Push, done.host, done.local).await;
                    unrecorded(saved, &mut pushed, &mut failures);
                }
                Ok(Err(e)) => {
                    eprintln!("sync_push: skip '{rel}': {e}");
                    failures.note(rel, e);
                }
                Err(_elapsed) => {
                    eprintln!(
                        "sync_push: '{rel}' stalled after {}s — no further file starts",
                        PUSH_FILE_TIMEOUT.as_secs()
                    );
                    failures.note(
                        rel,
                        format!(
                            "transfer of '{rel}' stalled after {}s — the remote connection \
                             may have dropped; reconnect and push again",
                            PUSH_FILE_TIMEOUT.as_secs()
                        ),
                    );
                }
            }
            done += 1;
            emit(&ctx, pid, "file", rel, done, total);
        }
    };
    tokio::join!(transfers, settle);
    unrecorded(records.flush().await, &mut pushed, &mut failures);
    emit(&ctx, &project_id, "done", &rel_path, done, total);
    Ok(SyncPushResult {
        pushed,
        conflicts,
        failed_total: failures.total,
        failed: failures.sample,
        first_error: failures.first,
        skipped_excluded,
        skipped_tracked,
        skipped_unsafe: remote_sync::mirror_skips(&project_id),
    })
}

/// Unified diff of the local mirror copy (old / "local") against the current host
/// copy (new / "host") for one file. Backs the file-tree's diverged (amber) diff
/// button: the host moved past our mirrored base, so this shows exactly what
/// changed on the host before the user re-syncs. Requires a live pooled
/// connection (reads the host over SFTP); a cold pool errors via `resolve`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sync_diff(
    ctx: Ctx,
    project_id: String,
    rel_path: String,
) -> Result<String, String> {
    let pool = ctx.get::<RemotePoolState>();
    let (target, sftp) = resolve(&project_id, pool).await?;
    let host_abs = join_remote(&target.spec.remote_path, &rel_path);
    // Host bytes now (empty if the host no longer has the file → shown as a full
    // deletion by the diff).
    let host_bytes = match sftp::read_file_up_to(&sftp, &host_abs, remote_sync::MAX_SYNC_FILE_BYTES).await {
        Ok(Some(bytes)) => bytes,
        Ok(None) => {
            return Err(format!(
                "'{rel_path}' is larger than {} MiB on the host — too large to diff here",
                remote_sync::MAX_SYNC_FILE_BYTES / (1024 * 1024)
            ));
        }
        Err(_) => Vec::new(),
    };
    let mirror_root = remote_sync::mirror_dir(&project_id);
    // Compute the diff LOCALLY (never over SSH — the mirror is on disk and the
    // host bytes are already in memory). Off the async thread: git spawns a
    // subprocess.
    let rel = rel_path.clone();
    app_core::rt::try_blocking("sync_diff", move || diff_mirror_vs_host(&mirror_root, &host_bytes, &rel))
        .await
}

// ── Internals ──────────────────────────────────────────────────────────────

/// The paths, among `rels`, whose mirror copy holds edits that exist **nowhere else**,
/// and which the pull about to run will therefore overwrite and lose (#28q).
///
/// A pull is the one byte-sync operation that destroys something: it writes the host's
/// bytes over the mirror's, including the per-file and whole-project pull actions that
/// resolve amber by choosing the host. Which reads as bringing things
/// in step, and is also, silently, choosing the host and discarding the local edit. The
/// auto-sync engine never does this (it skips an amber file rather than pick a winner);
/// only the manual commands do, and only because the user asked. So: not blocked, but
/// no longer silent.
///
/// A path qualifies only when we can be sure there was something to lose: it has a
/// recorded base (byte-sync has synced it before — so the base is a real "as of" mark,
/// not a zeroed default), its mirror file is still there (a pull that *creates* a file
/// destroys nothing), and its current size/mtime differ from that base. That is the same
/// local-divergence rule the file tree already paints amber, so the warning names
/// exactly the files the user was already being shown as locally changed.
async fn unsynced_local_edits(
    project_id: &str,
    manifest: &SyncManifestState,
    rels: &[String],
) -> Vec<String> {
    let mirror = remote_sync::mirror_dir(project_id);
    let mut guard = manifest.lock().await;
    let m = ensure_loaded(&mut guard, project_id);
    rels.iter()
        .filter(|rel| {
            let Some(entry) = m.get(rel.as_str()) else {
                return false; // never synced → no base to have diverged from
            };
            if !entry.ever_synced() {
                return false;
            }
            let Some(meta) = mirror_file_meta(&mirror, rel) else {
                return false; // no mirror file → the pull only creates
            };
            let (_, local_changed) = remote_sync::divergence(entry, None, Some(local_meta(&meta)));
            local_changed
        })
        .cloned()
        .collect()
}

/// File the warning for the local edits a pull just overwrote. Called with the list
/// captured *before* the transfer — afterwards the evidence is, by definition, gone.
fn warn_overwritten(project_id: &str, op: &str, paths: Vec<String>) {
    local_loss::record_paths(
        project_id,
        local_loss::LossSource::Sync,
        local_loss::LossKind::Overwritten,
        op,
        paths,
        None, // the edits were only ever in the mirror — there is nowhere to get them back from
    );
}

/// Pull `rel` (a single file OR a whole folder subtree) from the host into the
/// mirror, recording each file's base in the manifest (`sync_pull`'s body).
///
/// For a directory, the bulk transfer prefers the rsync fast-path (delta +
/// single connection, riding the ControlMaster) when rsync is present on BOTH
/// ends, falling back to the SFTP-native per-file walker (the floor) when it is
/// missing or rsync fails. Either way the manifest bases come from the host walk
/// (metadata only — no extra byte transfer) plus a local stat.
///
/// `rel_paths`, when given, is an explicit file list pulled as one transfer
/// (see `sync_push`'s): each path is found as its own pull would find it, a
/// path that holds nothing (or that lockstep owns) is counted in the outcome's
/// `failed` instead of refusing the batch, and the SFTP floor moves them.
async fn pull_subtree(
    ctx: &CoreCtx,
    project_id: &str,
    target: &RemoteTarget,
    sftp: &Sftp,
    rel: &str,
    rel_paths: Option<Vec<String>>,
    manifest: &SyncManifestState,
) -> Result<remote_sync::PullOutcome, String> {
    let named = rel_paths.is_some();
    // Paths of a named batch that moved nothing, and why.
    let mut unmoved: Vec<(String, String)> = Vec::new();
    // Whether `rel` is a directory (walked) or a single file. A named batch is
    // neither: no rsync over the list, and no single file to fail the call on.
    let (files, is_dir) = match rel_paths {
        None => host_files_for(sftp, &target.spec.remote_path, rel).await?,
        Some(paths) => {
            let (files, absent) = named_host_files(sftp, &target.spec.remote_path, paths).await;
            unmoved = absent;
            (files, false)
        }
    };
    let named_files: Option<Vec<String>> = named.then(|| files.iter().map(|f| f.rel.clone()).collect());
    // Drop everything the user excluded from byte-sync (the giant-folder prompt,
    // `services::big_folders`). A whole-project pull is exactly the click that
    // answer exists to make safe; an explicit pull *of* the excluded folder, or of
    // one inside it (a one-off download, e.g. for an agent), still goes through,
    // which is why the markers on and above `rel` are ignored (`is_excluded`'s `under`).
    let withheld = withhold(manifest, project_id, (!named).then_some(rel), files, |file| &file.rel).await?;
    // The pull twin of `sync_push`'s refusal: a targeted pull whose every candidate
    // was withheld used to return `Ok(0)`, which the tree then reported as
    // "pulled" — the exact silent no-op a tracked file's orange row produced when
    // its "take host" was clicked.
    if let Some(refusal) =
        withheld.refusal(rel, "pulled", "has nothing to pull — the host holds no regular file there")
    {
        return Err(refusal);
    }
    let Withheld { kept: files, excluded: skipped_excluded, .. } = withheld;
    if let Some(named_files) = named_files {
        let kept: HashSet<&str> = files.iter().map(|f| f.rel.as_str()).collect();
        for r in named_files.into_iter().filter(|r| !kept.contains(r.as_str())) {
            let why = tracked_refusal(&r, "pulled");
            unmoved.push((r, why));
        }
    }

    // Room for it, before anything is written (gap 86): the listing's sizes are the
    // host's word and the preview the user confirmed is the only other bound, so a
    // pull that cannot fit is refused here rather than filling the disk part-way.
    // Only what the mirror does not hold already counts (a re-pull replaces its own files).
    let room = {
        let mirror = remote_sync::mirror_dir(project_id);
        let listed: Vec<(String, u64)> = files.iter().map(|f| (f.rel.clone(), f.size)).collect();
        app_core::rt::spawn_blocking(move || {
            let needed = remote_sync::pull_bytes_needed(&mirror, &listed);
            remote_sync::pull_space_refusal(&mirror, needed)
        })
        .await
        .map_err(|e| e.to_string())?
    };
    if let Some(refusal) = room {
        return Err(refusal);
    }

    let total = files.len();
    emit(ctx, project_id, "start", rel, 0, total);

    // #28q: whichever transport wins below, a pull writes the host's bytes over the
    // mirror's. Name the local edits that destroys before either of them runs — after the
    // transfer the evidence is gone (rsync's fast path in particular leaves nothing to
    // compare a base against).
    let rels: Vec<String> = files.iter().map(|f| f.rel.clone()).collect();
    let doomed = unsynced_local_edits(project_id, manifest, &rels).await;
    warn_overwritten(project_id, "Pull from the host", doomed);

    // rsync fast-path for a directory pull: transfer the bytes in one shot, then
    // fall through to the manifest-recording loop (which only re-stats locally —
    // the bytes are already on disk, so `pull_file` would be a wasteful re-read).
    // It transfers the *whole* subtree, so it is given up entirely as soon as one
    // file inside was excluded — a fast path that ignores the exclusion would haul
    // the very folder the user just said to leave on the host.
    let rsynced = is_dir && skipped_excluded == 0 && try_rsync_pull(target, rel, &files).await;

    let mirror_root = remote_sync::mirror_dir(project_id);
    let mut done = 0usize;
    let mut pulled = 0usize;
    // Files whose bytes landed but whose record did not (fixed decision #7): the
    // pull goes on, then fails visibly with the count and the first reason.
    let mut unrecorded_files = 0usize;
    let mut record_error: Option<String> = None;
    // Why the one file of a single-file pull did not land, when it did not: that
    // pull has nothing else to show, so it fails with this instead of reading as
    // done (the orange view's take-host used to answer a refused write with nothing).
    let mut pull_error: Option<String> = None;
    let records = remote_sync::RecordBatch::new(manifest, project_id);
    let mut unrecorded = |saved: Result<(), remote_sync::Unrecorded>| {
        if let Err(lost) = saved {
            unrecorded_files += lost.paths.len();
            record_error.get_or_insert(lost.error);
        }
    };
    // The remote half of each file runs a few at a time (`sync_pool`); the
    // recording below takes the outcomes one by one, in file order.
    let (files, root, mirror) = (&files, target.spec.remote_path.as_str(), &mirror_root);
    let (transfers, mut landed) = sync_pool::run_ordered(
        files.len(),
        sync_pool::Limits::TRANSFERS,
        // What the SFTP floor holds while the file moves: a file within the cap is
        // read whole; a larger one streams, but weighs the whole budget and so runs
        // alone. The rsync path only stats.
        |i| if rsynced { 0 } else { files[i].size },
        || false,
        move |i| {
            let file = &files[i];
            async move {
                // rsync already wrote the bytes; only lstat locally to capture the base,
                // and record only a regular file no larger than listed (gap 35):
                // whatever else a changing host tree slipped past the walk is skipped
                // like the floor would. Otherwise pull the file over SFTP (which
                // confines the write, #863), streaming one over the RAM cap.
                if rsynced {
                    remote_sync::rsync_pulled_base(&mirror_local_path(project_id, &file.rel), file.size).ok_or(None)
                } else {
                    let host_abs = join_remote(root, &file.rel);
                    remote_sync::pull_file_any_size(sftp, &host_abs, file.size, file.mode, mirror, &file.rel)
                        .await
                        .map_err(Some)
                }
            }
        },
    );
    let settle = async {
        while let Some((i, local_base)) = landed.recv().await {
            let file = &files[i];
            match local_base {
                Ok(local) => {
                    pulled += 1;
                    unrecorded(records.record(&file.rel, Transfer::Pull, (file.size, file.mtime), local).await);
                }
                // A single unreadable file shouldn't abort the whole folder sync;
                // carry on.
                Err(why) => {
                    if let Some(e) = why {
                        pull_error.get_or_insert(e);
                    }
                    eprintln!("sync_pull: skip '{}'", file.rel);
                }
            }
            done += 1;
            emit(ctx, project_id, "file", &file.rel, done, total);
        }
    };
    tokio::join!(transfers, settle);
    unrecorded(records.flush().await);
    // A named batch reports what did not land instead of failing whole: the
    // paths that held nothing, then the files whose transfer failed.
    let (failed, first_error) = if named {
        let first = unmoved.first().map(|(_, why)| why.clone()).or(pull_error.clone());
        (unmoved.len() + (total - pulled), first)
    } else {
        (0, None)
    };
    let outcome = remote_sync::PullOutcome { pulled, failed, first_error };
    emit(ctx, project_id, "done", rel, done, total);
    if !is_dir && !named && outcome.pulled == 0 {
        return Err(match pull_error {
            Some(e) => format!("could not pull '{rel}': {e}"),
            None => format!("could not pull '{rel}'"),
        });
    }
    if let Some(e) = record_error {
        return Err(format!(
            "Pulled {} file(s), but the sync record of {unrecorded_files} could not be saved ({e}); \
             they show as changed until they are synced again",
            outcome.pulled
        ));
    }
    Ok(outcome)
}

/// Attempt the rsync fast-path for a directory pull of `rel`: probe rsync's
/// version on both ends (cached), and if both take `--protect-args` (3.0 or
/// later) run `rsync_pull_dir` on a blocking thread. Returns `true` when rsync
/// actually transferred (the caller then just stats locally); `false` to fall
/// back to the SFTP walker. Best-effort — any probe/transfer failure returns
/// `false`.
async fn try_rsync_pull(target: &RemoteTarget, rel: &str, files: &[remote_sync::HostFile]) -> bool {
    let local_rsync = app_core::rt::spawn_blocking(remote_sync::rsync_version_local).await.ok().flatten();
    if local_rsync.is_none() {
        return false;
    }
    if files.is_empty() {
        return false;
    }
    let Some(rsync_files) = remote_sync::rsync_subtree_files(files, rel) else {
        return false;
    };
    // The floor refuses a file that grew past its listed size; rsync skips
    // one past the largest (gap 35).
    let max_size = files.iter().map(|file| file.size).max().unwrap_or(0);
    let spec = target.spec.clone();
    let host_src = join_remote(&spec.remote_path, rel);
    // #863: rsync writes THROUGH its destination, so a symlink at or above it
    // inside the mirror (a fenced agent can plant one) must not be the target.
    // Below it rsync replaces a symlinked directory rather than following it.
    // Refused → the SFTP floor, whose per-file writes are confined too.
    let Ok(local_dest) =
        remote_sync::confined_mirror_dir(&remote_sync::mirror_dir(&target.project_id), rel)
    else {
        return false;
    };
    app_core::rt::spawn_blocking(move || {
        let Some(fast) = remote_sync::rsync_fast_path(local_rsync, remote_sync::rsync_version_host(&spec)) else {
            return false;
        };
        remote_sync::rsync_pull_dir(
            fast,
            &spec.user,
            &spec.host,
            spec.port,
            &host_src,
            &local_dest,
            &rsync_files,
            max_size,
        )
        .is_ok()
    })
    .await
    .unwrap_or(false)
}

/// `git diff --no-index <old> <new>` through the hardened builder (config
/// pinned, `--no-ext-diff --no-textconv`, hooks off), run from an empty temp
/// directory that git may not search upward from, with no system config: it
/// compares two files outside any repo, so nothing it finds around the app's
/// own working directory may steer it.
fn diff_no_index_command(cwd: &std::path::Path, old: &std::path::Path, new: &std::path::Path) -> std::process::Command {
    let args = ["diff", "--no-index", "--", &old.to_string_lossy(), &new.to_string_lossy()];
    let mut cmd = crate::commands::git::hardened_git_command_in(cwd, &args);
    let ceiling = cwd.parent().map(|p| crate::paths::without_verbatim_prefix(p.canonicalize().unwrap_or_else(|_| p.to_path_buf())));
    cmd.env("GIT_CEILING_DIRECTORIES", ceiling.unwrap_or_else(|| cwd.to_path_buf()));
    cmd.env("GIT_CONFIG_NOSYSTEM", "1");
    cmd
}

/// Produce a unified diff of the mirror copy `rel` (old / "local") vs
/// `host_bytes` (new / "host") using local `git diff --no-index`. `git` is a
/// hard dependency and `--no-index` works outside any repo, exiting non-zero
/// when the files differ (the normal case) — so non-empty stdout is treated as
/// success, mirroring `git_diff_file_blocking`. Both sides are staged in temp
/// files: the host bytes, and the mirror's through [`remote_sync::read_mirror_file`]
/// (a link, special file or giant there is refused, never handed to git by
/// path); an absent mirror (never pulled) diffs against an empty temp file so
/// it shows as all-additions. The temp paths in the header lines are rewritten
/// to friendly `local/<rel>` / `host/<rel>` labels. Returns "" when identical.
fn diff_mirror_vs_host(
    mirror_root: &std::path::Path,
    host_bytes: &[u8],
    rel: &str,
) -> Result<String, String> {
    use std::io::Write;
    let stage = |bytes: &[u8]| -> Result<tempfile::NamedTempFile, String> {
        let mut tmp = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
        tmp.write_all(bytes).map_err(|e| e.to_string())?;
        tmp.flush().map_err(|e| e.to_string())?;
        Ok(tmp)
    };
    let host_tmp = stage(host_bytes)?;
    let local_tmp = match remote_sync::read_mirror_file(mirror_root, rel)? {
        remote_sync::MirrorRead::File { bytes, .. } => stage(&bytes)?,
        remote_sync::MirrorRead::Missing => stage(&[])?,
        remote_sync::MirrorRead::Skip(kind, size) => {
            return Err(remote_sync::MirrorSkip { rel: rel.to_string(), kind, size }.to_string());
        }
    };
    let cwd = tempfile::tempdir().map_err(|e| e.to_string())?;
    let out = crate::services::git_bounded::output_within(
        diff_no_index_command(cwd.path(), local_tmp.path(), host_tmp.path()),
        crate::services::git_bounded::READ_TIMEOUT,
    )?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    if stdout.is_empty() {
        // Zero exit + no output = identical. Non-zero + no output = a real error.
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).to_string());
        }
        return Ok(String::new());
    }
    Ok(rewrite_diff_labels(&stdout, rel))
}

/// Rewrite the temp/abs paths in a `git diff --no-index` output to friendly
/// `a/local/<rel>` and `b/host/<rel>` header labels. Operates on the header LINES
/// (not raw substrings): git formats an absolute path as `a/tmp/…` — the leading
/// `/` folds into the `a/` prefix, so a naive path replacement would eat the
/// prefix. The frontend's diff parser strips the `a/`/`b/` prefixes, leaving a
/// clean `local/<rel>` / `host/<rel>` shown in the diff header.
fn rewrite_diff_labels(diff: &str, rel: &str) -> String {
    let local = format!("local/{rel}");
    let host = format!("host/{rel}");
    let mut out = String::with_capacity(diff.len());
    for line in diff.split_inclusive('\n') {
        let trimmed = line.strip_suffix('\n').unwrap_or(line);
        let nl = if line.ends_with('\n') { "\n" } else { "" };
        if trimmed.starts_with("diff --git ") {
            out.push_str(&format!("diff --git a/{local} b/{host}{nl}"));
        } else if trimmed.starts_with("--- ") {
            out.push_str(&format!("--- a/{local}{nl}"));
        } else if trimmed.starts_with("+++ ") {
            out.push_str(&format!("+++ b/{host}{nl}"));
        } else if trimmed.starts_with("Binary files ") {
            out.push_str(&format!("Binary files a/{local} and b/{host} differ{nl}"));
        } else {
            out.push_str(line);
        }
    }
    out
}

/// Emit one `sync-progress` event (best-effort).
fn emit(ctx: &CoreCtx, project_id: &str, phase: &str, rel_path: &str, done: usize, total: usize) {
    ctx.emit(
        "sync-progress",
        SyncProgress {
            project_id: project_id.to_string(),
            phase: phase.to_string(),
            rel_path: rel_path.to_string(),
            done,
            total,
        },
    );
}

#[cfg(test)]
mod tests {
    /// An explicit push list walks each path as its own push would: a folder
    /// brings its files, a file named twice moves once, and a path with nothing
    /// to push is a per-file failure that names it instead of refusing the list.
    #[test]
    fn a_named_push_list_walks_each_path_and_names_the_empty_ones() {
        let walk = |rel: &str| -> Result<Vec<String>, String> {
            match rel {
                "a.txt" => Ok(vec!["a.txt".into()]),
                "dir" => Ok(vec!["dir/x".into(), "a.txt".into()]),
                "broken" => Err("unreadable".into()),
                _ => Ok(vec![]),
            }
        };
        let paths = ["a.txt", "dir", "gone.txt", "broken"].map(String::from).to_vec();
        let (files, absent) = super::named_mirror_files(paths, walk);
        assert_eq!(files, ["a.txt", "dir/x"]);
        let names: Vec<&str> = absent.iter().map(|(rel, _)| rel.as_str()).collect();
        assert_eq!(names, ["gone.txt", "broken"]);
        assert!(absent[0].1.contains("nothing to push"), "{}", absent[0].1);
        assert_eq!(absent[1].1, "unreadable");
    }

    use std::collections::HashSet;

    use super::{
        apply_status_heal, byte_sync_refusal, diff_mirror_vs_host, diff_no_index_command, drop_tracked_files,
        rewrite_diff_labels, ContentRebase,
    };

    /// Byte-sync refuses a remote-only project (a VM included) with the sentinel, and
    /// leaves a plain Remote project alone.
    #[test]
    fn byte_sync_refuses_a_remote_only_project() {
        let spec = |extra: serde_json::Value| -> crate::schema::project::RemoteSpec {
            let mut v = serde_json::json!({ "host": "host.example", "remote_path": "/srv/p" });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(v).unwrap()
        };
        assert_eq!(byte_sync_refusal(&spec(serde_json::json!({}))), None);
        assert_eq!(byte_sync_refusal(&spec(serde_json::json!({ "remote_only": false }))), None);
        let sentinel = concat!(crate::app_upper!(), "_REMOTE_ONLY: ");
        for posture in [serde_json::json!({ "remote_only": true }), serde_json::json!({ "vm": true })] {
            let refusal = byte_sync_refusal(&spec(posture.clone())).unwrap_or_default();
            assert!(refusal.starts_with(sentinel), "{posture}: {refusal}");
        }
    }

    /// Every byte-sync command checks the posture before it touches `sync.json` or
    /// the mirror: through `resolve` (which refuses), `refuse_remote_only`, or its
    /// own `byte_sync_refusal`. A new command that forgets fails here.
    #[test]
    fn every_sync_command_checks_the_posture() {
        let source = include_str!("sync.rs");
        let production = &source[..source.find("#[cfg(test)]\nmod tests").expect("tests module")];
        let gates = [
            "resolve(&project_id",
            "manual_session(&project_id",
            "refuse_remote_only(&project_id",
            "byte_sync_refusal(&target.spec",
        ];
        let mut commands = 0;
        for chunk in production.split("\npub async fn ").skip(1) {
            let name = chunk.split('(').next().unwrap_or_default();
            commands += 1;
            assert!(gates.iter().any(|g| chunk.contains(g)), "{name} does not check the remote-only posture");
        }
        assert!(commands >= 14, "the scan found only {commands} commands");
    }

    /// The phone's Diverged resolve drives these commands through the window
    /// (`lib/mobileDiverged`: `sync_pull` for "use the host's copy",
    /// `sync_apply_delete` with side "local" for "accept the host's deletion"),
    /// and adds no destructive path of its own. So the loss of local files
    /// reaches `services::local_loss` here, whoever asks: a pull files the
    /// mirror edits it is about to overwrite *before* it writes (the evidence is
    /// gone afterwards), and a mirror copy's deletion files `Deleted` *after* the
    /// unlink succeeded (a failed delete logs no loss). A change that moves or
    /// drops either record fails here.
    #[test]
    fn the_destructive_commands_a_phone_resolve_drives_file_their_local_loss() {
        let source = include_str!("sync.rs");
        let production = &source[..source.find("#[cfg(test)]\nmod tests").expect("tests module")];
        let body = |start: &str| {
            let from = production.find(start).unwrap_or_else(|| panic!("{start} is gone"));
            let rest = &production[from + start.len()..];
            &production[from..from + start.len() + rest.find("\n}\n").expect("end of the function")]
        };

        let delete = body("pub async fn sync_apply_delete(");
        let removed = delete.find("std::fs::remove_file(&mirror_path)").expect("the mirror copy is removed here");
        let recorded = delete.find("local_loss::record_paths(").expect("a mirror deletion is recorded");
        assert!(removed < recorded, "the record follows the unlink, so a failed delete logs nothing");
        let record = &delete[recorded..];
        let record = &record[..record.find(");").expect("end of the call")];
        assert!(record.contains("LossKind::Deleted") && record.contains("LossSource::Sync") && record.contains("vec![rel_path.clone()]"), "{record}");

        let pull = body("async fn pull_subtree(");
        let warned = pull.find("warn_overwritten(project_id, \"Pull from the host\", doomed)").expect("a pull files the edits it overwrites");
        let doomed = pull.find("unsynced_local_edits(project_id, manifest, &rels)").expect("the edits are collected first");
        assert!(doomed < warned, "collected before the write");
        for write in ["try_rsync_pull(", "pull_file("] {
            if let Some(at) = pull.find(write) {
                assert!(warned < at, "{write} runs after the record, not before");
            }
        }
        let overwritten = body("fn warn_overwritten(");
        assert!(overwritten.contains("LossKind::Overwritten") && overwritten.contains("LossSource::Sync"), "{overwritten}");

        // And the entry point the window can reach goes through `pull_subtree`.
        let command = "pub async fn sync_pull(";
        assert!(body(command).contains("pull_subtree("), "{command} no longer pulls through the recorded path");
    }

    /// A status pass judged `f` against its old base; a push recorded a new base
    /// before the pass took the lock. The heal (and a prune) must leave the push's
    /// base alone, while an entry nobody touched is still healed.
    #[test]
    fn a_stale_status_heal_never_replaces_a_newer_base() {
        use crate::services::remote_sync::{record_push, Manifest, SyncEntry};
        let old = SyncEntry { selected: true, host_size: 3, local_size: 3, last_pull_ts: Some(1), ..Default::default() };
        let mut m: Manifest = [("f".to_string(), old.clone()), ("g".to_string(), old.clone())].into_iter().collect();
        record_push(&mut m, "f", (9, Some(90)), (9, Some(91)));
        let newer = m["f"].clone();
        let rebase = |rel: &str| ContentRebase {
            rel: rel.to_string(),
            entry: old.clone(),
            host: (4, Some(40)),
            local: (4, Some(41)),
        };
        let healed = apply_status_heal(&mut m, &[rebase("f"), rebase("g")], &[("f".to_string(), old.clone())]);
        assert_eq!(healed, vec!["g"]);
        assert_eq!(m["f"], newer, "the push's base survives the stale heal and prune");
        assert_eq!((m["g"].host_size, m["g"].local_mtime), (4, Some(41)));
    }

    #[test]
    fn manual_candidates_drop_the_tracked_set_when_lockstep_is_enabled() {
        let files = vec!["src/main.rs".to_string(), "notes.txt".to_string()];
        let tracked = Ok(HashSet::from(["src/main.rs".to_string()]));
        let (kept, omitted) = drop_tracked_files(files.clone(), &tracked, true, String::as_str).unwrap();
        assert_eq!(kept, vec!["notes.txt"]);
        assert_eq!(omitted, 1);

        let (kept, omitted) = drop_tracked_files(files.clone(), &tracked, false, String::as_str).unwrap();
        assert_eq!(kept, files);
        assert_eq!(omitted, 0);
    }

    /// A manual push or pull with lockstep on refuses when git could not list the
    /// tracked set, rather than treating every tracked file as byte-sync's.
    #[test]
    fn manual_candidates_refuse_an_unlisted_tracked_set_when_lockstep_is_enabled() {
        let files = vec!["src/main.rs".to_string(), "notes.txt".to_string()];
        let unlisted: Result<HashSet<String>, String> = Err("git ls-files failed".into());
        assert!(drop_tracked_files(files.clone(), &unlisted, true, String::as_str).is_err());
        let (kept, omitted) = drop_tracked_files(files.clone(), &unlisted, false, String::as_str).unwrap();
        assert_eq!((kept, omitted), (files, 0));
    }

    #[test]
    fn turning_auto_on_lifts_an_exclusion_and_off_records_a_carve_out() {
        use crate::services::remote_sync::{is_auto, is_excluded, Manifest, SyncEntry};
        // The giant-folder prompt's answer: excluded, auto forced off.
        let mut e = SyncEntry {
            is_dir: true,
            excluded: true,
            auto_off: true,
            ..Default::default()
        };
        super::apply_auto_marker(&mut e, true, true);
        assert!(e.auto_sync && e.selected && !e.auto_off);
        assert!(!e.excluded, "auto-on must lift the exclusion or it is a no-op");
        // …and the two nearest-marker walks now agree the subtree is in scope.
        let mut m = Manifest::new();
        m.insert("data".into(), e.clone());
        assert!(is_auto(&m, "data/x.bin"));
        assert!(!is_excluded(&m, "data/x.bin", ""));

        super::apply_auto_marker(&mut e, false, true);
        assert!(!e.auto_sync && e.auto_off);
        assert!(e.selected, "off leaves manual tracking alone");
        assert!(!e.excluded, "off is a carve-out, not an exclusion");
    }

    #[test]
    fn rewrite_diff_labels_relabels_both_sides() {
        // Real `git diff --no-index` output for two absolute temp paths: git folds
        // the leading `/` into the `a/`/`b/` prefix (`a/tmp/.mirrorAAA`).
        let raw = "\
diff --git a/tmp/.mirrorAAA b/tmp/.hostBBB
index 3367afd..3e75765 100644
--- a/tmp/.mirrorAAA
+++ b/tmp/.hostBBB
@@ -1 +1 @@
-old
+new
";
        let out = rewrite_diff_labels(raw, "src/main.rs");
        // Header lines carry friendly labels; the parser strips git's a/ b/
        // prefixes, leaving `local/…` / `host/…`. Body/hunk lines are untouched.
        assert!(
            out.contains("diff --git a/local/src/main.rs b/host/src/main.rs"),
            "got: {out}"
        );
        assert!(out.contains("--- a/local/src/main.rs"), "got: {out}");
        assert!(out.contains("+++ b/host/src/main.rs"), "got: {out}");
        assert!(out.contains("-old"), "got: {out}");
        assert!(out.contains("+new"), "got: {out}");
        assert!(!out.contains(".mirrorAAA"));
        assert!(!out.contains(".hostBBB"));
    }

    #[test]
    fn rewrite_diff_labels_handles_binary() {
        let raw = "diff --git a/tmp/x b/tmp/y\nBinary files a/tmp/x and b/tmp/y differ\n";
        let out = rewrite_diff_labels(raw, "data/img.png");
        assert!(
            out.contains("Binary files a/local/data/img.png and b/host/data/img.png differ"),
            "got: {out}"
        );
    }
    #[test]
    fn the_mirror_diff_runs_hardened_from_an_empty_temp_dir() {
        let cwd = tempfile::tempdir().unwrap();
        let cmd = diff_no_index_command(cwd.path(), std::path::Path::new("old"), std::path::Path::new("new"));
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let at = args.iter().position(|a| a == "diff").expect("the diff subcommand");
        assert_eq!(&args[at + 1..at + 3], ["--no-ext-diff", "--no-textconv"]);
        assert_eq!(args[at + 3..], ["--ignore-submodules=dirty", "--no-index", "--", "old", "new"]);
        assert_eq!(cmd.get_current_dir(), Some(cwd.path()));
        let env = |key: &str| cmd.get_envs().find(|(k, _)| *k == key).and_then(|(_, v)| v.map(|v| v.to_owned()));
        assert_eq!(env("GIT_CONFIG_NOSYSTEM").as_deref(), Some(std::ffi::OsStr::new("1")));
        assert!(env("GIT_CEILING_DIRECTORIES").is_some());
    }

    #[test]
    fn the_mirror_diff_compares_the_mirror_copy_with_the_host_bytes() {
        let mirror = tempfile::tempdir().unwrap();
        std::fs::write(mirror.path().join("a.txt"), "old\n").unwrap();
        let out = diff_mirror_vs_host(mirror.path(), b"new\n", "a.txt").unwrap();
        assert!(out.contains("--- a/local/a.txt") && out.contains("+++ b/host/a.txt"), "{out}");
        assert!(out.contains("-old") && out.contains("+new"), "{out}");
        assert_eq!(diff_mirror_vs_host(mirror.path(), b"old\n", "a.txt").unwrap(), "");
        let none = diff_mirror_vs_host(mirror.path(), b"x\n", "gone.txt").unwrap();
        assert!(none.contains("+x"), "{none}");
    }

    #[cfg(unix)]
    #[test]
    fn the_mirror_diff_never_hands_a_link_to_git() {
        let mirror = tempfile::tempdir().unwrap();
        let secret = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(secret.path(), b"secret\n").unwrap();
        std::os::unix::fs::symlink(secret.path(), mirror.path().join("l.txt")).unwrap();
        let err = diff_mirror_vs_host(mirror.path(), b"x\n", "l.txt").unwrap_err();
        assert!(err.contains("symlink"), "{err}");
    }
}
