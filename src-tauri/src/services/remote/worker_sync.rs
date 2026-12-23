//! Worker code sync — one-way, code-only push fan-out (`docs/multi_host_remote_plan.md` §2).
//!
//! The canonical source is the **local mirror** — already lockstep-paired with the
//! primary (`git_peer`), so it always holds the project's current committed code.
//! Each extra "worker" host (`schema::project::ComputeHost`) is fed *from the
//! mirror*, one-way, tracked files only:
//!
//! 1. On the mirror, `git bundle` the current HEAD (incremental `--not <last_head>`
//!    when we know what the worker already has).
//! 2. Ship the bundle to `worker:<remote_path>/.tabtivity-worker.bundle` over the
//!    worker's pooled SFTP session.
//! 3. On the worker: `git init` (idempotent), `git fetch` the bundle, then
//!    `git reset --hard FETCH_HEAD` — **tracked files only, never `git clean`**.
//!
//! This inherits none of the hard parts of the primary's bidirectional lockstep:
//! a worker tree is never read back, so there is no divergence, no conflict, and no
//! destructive local-loss to audit. Worker sync never `git clean`s and refuses
//! existing untracked-output collisions before reset, including ignored outputs.
//! The preflight and reset are separate operations: a concurrent writer can still
//! introduce a collision between them, so pause output writers while syncing.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use app_core::CoreCtx;
use tokio::sync::Mutex;

use crate::services::git_peer::{bundle_create_args, Peer};
use crate::services::remote::{self, RemotePoolState, PRIMARY_HOST};
use crate::services::remote_sync::mirror_dir;
use crate::services::{sftp, ssh_exec};
use crate::storage;

/// The bundle filename shipped into a worker's `remote_path`. A relative name, so
/// the worker-side script (which runs `cd <remote_path> && …`) never has to
/// interpolate a path.
const WORKER_BUNDLE: &str = crate::brand::WORKER_BUNDLE;

/// In-memory fan-out registry: the `(project, host)` keys currently syncing, used
/// as an in-flight lock so a commit-triggered and a connect-triggered push to
/// the same worker never race to write its bundle file, and the keys a sync was
/// asked for while one ran ("rerun wanted", with whether any such ask was
/// forced). The running sync drains that flag before it lets go, so a newer
/// HEAD or a "Sync code now" is never dropped (screen 2026-11-12 H11). The
/// durable per-worker `last_head` lives on disk (see [`worker_state_path`]).
#[derive(Default)]
pub struct WorkerSyncRegistry {
    in_flight: HashSet<String>,
    rerun: HashMap<String, bool>,
}

impl WorkerSyncRegistry {
    /// Claim `key` for a sync: `true` = the caller runs it; `false` = one is
    /// already running, which will loop once more for this ask (asks coalesce,
    /// and a forced one makes the rerun forced).
    fn begin(&mut self, key: &str, force: bool) -> bool {
        if self.in_flight.insert(key.to_string()) {
            return true;
        }
        *self.rerun.entry(key.to_string()).or_insert(false) |= force;
        false
    }

    /// A sync of `key` finished: `Some(force)` = run once more (an ask came in
    /// meanwhile; `key` stays claimed), `None` = released. One lock holds the
    /// check and the release, so no ask can fall between them.
    fn finish(&mut self, key: &str) -> Option<bool> {
        let rerun = self.rerun.remove(key);
        if rerun.is_none() {
            self.in_flight.remove(key);
        }
        rerun
    }
}

/// Managed-state handle to the worker-sync registry.
pub type WorkerSyncState = Arc<Mutex<WorkerSyncRegistry>>;

/// Build a fresh, empty worker-sync registry for `tauri::Builder::manage`.
pub fn new_state() -> WorkerSyncState {
    Arc::new(Mutex::new(WorkerSyncRegistry::default()))
}

/// Durable per-worker state (`worker_sync.json`): the commit last successfully
/// pushed to this worker, so the next push can be an incremental bundle.
#[derive(Default, Serialize, Deserialize)]
struct WorkerRecord {
    #[serde(skip_serializing_if = "Option::is_none")]
    last_head: Option<String>,
}

/// The outcome of one worker fan-out, emitted to the frontend as a
/// `worker-sync-report` event so the "Remote machines…" section can show a
/// "last synced: <commit>" line.
#[derive(Clone, Serialize)]
pub struct WorkerSyncReport {
    pub project_id: String,
    pub host_id: String,
    /// The commit now on the worker's tracked tree (short sha), when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    pub ok: bool,
    /// Nothing to do — the worker is already at HEAD, or the mirror has no commit.
    pub skipped: bool,
    /// A sync to this worker was already running: this ask is queued, and that
    /// sync runs once more when it finishes, emitting its own report then.
    pub queued: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Where a worker's durable `worker_sync.json` lives: under the project's slot in
/// the local state dir, per host. Independent of the mirror so it survives a mirror
/// relocation.
fn worker_state_path(project_id: &str, host_id: &str) -> PathBuf {
    storage::remote_project_dir_in(&storage::state_dir(), project_id)
        .join("workers")
        .join(format!("{}.json", storage::plain_component(host_id)))
}

/// The local scratch path for a worker's outbound bundle (beside its state file).
fn local_bundle_path(project_id: &str, host_id: &str) -> PathBuf {
    storage::remote_project_dir_in(&storage::state_dir(), project_id)
        .join("workers")
        .join(format!("{}.bundle", storage::plain_component(host_id)))
}

/// The record is a hint, never state to protect: an unreadable one reads as "no
/// commit known", which costs one full bundle (always correct), and the push
/// then rewrites it whole. Refusing to write over a damaged record instead
/// (`patch_json`) would send a full bundle on every push from then on.
fn read_record(project_id: &str, host_id: &str) -> WorkerRecord {
    let path = worker_state_path(project_id, host_id);
    if path.exists() {
        storage::read_json(&path).unwrap_or_default()
    } else {
        WorkerRecord::default()
    }
}

fn write_record(project_id: &str, host_id: &str, rec: &WorkerRecord) {
    let path = worker_state_path(project_id, host_id);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = storage::write_json(&path, rec);
}

/// The mirror's current HEAD commit sha, or `None` when the mirror has no commit
/// yet (unborn HEAD) or is unreadable.
fn mirror_head(mirror: &Path) -> Option<String> {
    Peer::Local(mirror.to_path_buf()).answer(&["rev-parse", "--verify", "--quiet", "HEAD"])
}

/// Build the outbound bundle on the mirror. `exclude` (the worker's `last_head`)
/// makes it a thin incremental bundle when the worker already has that commit.
/// Returns `Ok(true)` for git's "Refusing to create empty bundle" — i.e. nothing to
/// send — and `Ok(false)` when a bundle was written. Any other failure is `Err`.
fn build_bundle(mirror: &Path, bundle_path: &Path, exclude: Option<&str>) -> Result<bool, String> {
    if let Some(parent) = bundle_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let excludes: Vec<String> = exclude.map(|s| vec![s.to_string()]).unwrap_or_default();
    let path_str = bundle_path.to_string_lossy().to_string();
    // Positive is `HEAD` (a ref, not a raw sha — `git bundle` needs a ref name);
    // excludes are rev-list args and may be raw shas.
    let args = bundle_create_args(&path_str, &["HEAD"], &excludes);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = Peer::Local(mirror.to_path_buf()).run(&arg_refs)?;
    if out.status.success() {
        return Ok(false);
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    if stderr.contains("Refusing to create empty bundle") {
        return Ok(true); // worker already has HEAD — nothing to send
    }
    Err(format!("git bundle create failed: {}", stderr.trim()))
}

/// The constant worker-side script: init (idempotent), fetch the shipped bundle,
/// then move the **tracked** tree to it. A preflight refuses collisions with
/// untracked outputs (including ignored files) before the reset. The bundle is
/// removed after applying. Constant text (no interpolation), so it is safe to
/// hand to `run_remote_script`. The preflight does not lock out concurrent writers.
///
/// Every `git` in it is hardened like lockstep's host calls
/// (`git_peer::hardened_remote_script`): this is background git in a tree
/// whatever runs on the worker can write, so its repo's hooks
/// (`reference-transaction`, `post-index-change`) and `core.fsmonitor` program
/// do not run on a code sync.
fn worker_apply_script() -> String {
    crate::services::git_peer::hardened_remote_script(&format!(
        "git init -q && \
         git fetch -q --no-tags {bundle} && \
         {guard} && \
         git -c advice.detachedHead=false reset -q --hard FETCH_HEAD && \
         rm -f {bundle}{legacy_bundle}",
        bundle = WORKER_BUNDLE,
        guard = worker_output_guard(),
        // A bundle an interrupted sync of an older build left behind.
        legacy_bundle = crate::brand::PAIR
            .legacy(crate::brand::Name::WORKER_BUNDLE)
            .map(|old| format!(" {old}"))
            .unwrap_or_default(),
    ))
}

/// Compare Git's quoted paths so whitespace/newlines remain one record. Both
/// listings use identical quoting; only their enclosing quotes are removed.
/// Ancestor lookups catch both file-to-directory and directory-to-file collisions.
/// The last-component regex is a string: BSD awk (macOS) ends a `/…/` literal at
/// the `/` inside `[^/]`.
fn worker_output_guard() -> &'static str {
    r#"guard=$(mktemp -d) &&
trap 'rm -rf "$guard"' 0 &&
git -c core.quotepath=true ls-files --others > "$guard/outputs" &&
git -c core.quotepath=true ls-tree -r --name-only FETCH_HEAD > "$guard/incoming" &&
awk '
function path(value) {
    if (substr(value, 1, 1) == "\"" && substr(value, length(value), 1) == "\"")
        return substr(value, 2, length(value) - 2)
    return value
}
FILENAME == ARGV[1] {
    name = path($0)
    outputs[name] = 1
    while (sub("/[^/]*$", "", name)) ancestors[name] = 1
    next
}
{
    name = path($0)
    collision = (name in outputs || name in ancestors)
    while (!collision && sub("/[^/]*$", "", name)) collision = (name in outputs)
    if (collision) {
        print "Worker sync refused: untracked output collides with incoming code: " $0
        exit 1
    }
}' "$guard/outputs" "$guard/incoming" >&2"#
}

/// Push the mirror's current HEAD to one worker's tracked tree (plan §2). `force`
/// bypasses the "already at last_head" short-circuit (the manual "Sync code now").
///
/// Returns a [`WorkerSyncReport`]; it does **not** emit the event (the caller may
/// batch a fan-out). Blocking git + async SFTP are interleaved, so this awaits.
pub async fn sync_worker(
    pool: &RemotePoolState,
    project_id: &str,
    host_id: &str,
    force: bool,
) -> WorkerSyncReport {
    // One worker's finished sync: `Ok(skipped)` or the refusal. `head` is the
    // mirror commit the worker is known to hold.
    let report = |head: Option<&str>, outcome: Result<bool, String>| WorkerSyncReport {
        project_id: project_id.to_string(),
        host_id: host_id.to_string(),
        head: head.map(short_sha),
        ok: outcome.is_ok(),
        skipped: outcome == Ok(true),
        queued: false,
        error: outcome.err(),
    };
    let report_err = |msg: String| report(None, Err(msg));

    if host_id == PRIMARY_HOST {
        return report_err("primary is not a worker".to_string());
    }
    // A SHARED-FILESYSTEM worker sees the primary's project folder directly, so
    // there is nothing to copy — and running git here would operate inside the
    // primary's real working tree. Never sync it; report a no-op skip. This is a
    // defensive guard (the connect path and `fan_out` already skip shared hosts),
    // so even a stray `worker_sync_now` on one can do no harm.
    if remote::compute_hosts_for(project_id)
        .into_iter()
        .any(|h| h.id == host_id && h.shared_fs)
    {
        return report(None, Ok(true));
    }
    // A synced-copy worker is fed from the mirror, and a remote-only project has
    // none: an explicit sync refuses by name (background callers never get here).
    if primary_is_remote_only(project_id) {
        return report_err(remote::remote_only_refusal(
            "a synced-copy worker needs a local copy of the project",
        ));
    }
    let Some(target) = remote::remote_target_for_host(project_id, host_id) else {
        return report_err("unknown worker host".to_string());
    };
    let spec = target.spec;

    let mirror = mirror_dir(project_id);
    let Some(head) = mirror_head(&mirror) else {
        // Nothing committed yet — a worker legitimately has no code to receive.
        return report(None, Ok(true));
    };

    let last_head = read_record(project_id, host_id).last_head;
    if !force && last_head.as_deref() == Some(head.as_str()) {
        return report(Some(&head), Ok(true));
    }

    let spec = &spec;
    let mirror = &mirror;
    let outcome = push_with_fallback(&head, last_head.as_deref(), force, |exclude| async move {
        push_once(pool, project_id, host_id, spec, mirror, exclude.as_deref()).await
    })
    .await;
    match outcome {
        Ok(skipped) => {
            write_record(
                project_id,
                host_id,
                &WorkerRecord {
                    last_head: Some(head.clone()),
                },
            );
            report(Some(&head), Ok(skipped))
        }
        Err(error) => report_err(error),
    }
}

/// Bring a worker to `head`: an incremental bundle first (excluding the worker's
/// `last_head`), then — on any failure, most likely a missing prerequisite because
/// the worker drifted from what we recorded, or a refused untracked-output
/// collision — a full bundle, which is always correct (merely larger). `force`
/// (the manual "Sync code now") skips the incremental and sends the full bundle
/// straight away, so a worker whose tracked tree drifted at the same HEAD is put
/// back. `push(exclude)` is one [`push_once`]; every attempt, the full-bundle
/// fallback included, goes through the worker script's untracked-output guard.
/// `Ok(true)` = the worker already had `head` (nothing sent), `Ok(false)` =
/// applied; either way the caller records `head`.
///
/// An EMPTY incremental bundle means "the worker has HEAD" only when the excluded
/// commit IS `head`. When the mirror's HEAD moved backwards (a `reset` to an
/// older commit) or onto a commit `last_head` already contains, `HEAD ^last_head`
/// is empty too, yet the worker still sits on `last_head`: recording `head` then
/// would leave the worker's tree ahead of the mirror while the record says it
/// matches. So that case falls through to the full bundle, which moves the worker
/// (its apply is `reset --hard`, tracked files only — never `git clean`). A full
/// bundle of an existing HEAD is never empty; if git says it is, the sync fails
/// visibly rather than record a head the worker may not have.
async fn push_with_fallback<F, Fut>(
    head: &str,
    last_head: Option<&str>,
    force: bool,
    mut push: F,
) -> Result<bool, String>
where
    F: FnMut(Option<String>) -> Fut,
    Fut: std::future::Future<Output = Result<bool, String>>,
{
    let mut attempts = Vec::new();
    if let Some(last) = last_head.filter(|_| !force) {
        attempts.push(Some(last.to_string()));
    }
    attempts.push(None); // full bundle fallback (and first attempt when no last_head or forced)
    let mut last_error = "worker sync failed".to_string();
    for exclude in attempts {
        let at_head = exclude.as_deref() == Some(head);
        let incremental = exclude.is_some();
        match push(exclude).await {
            Ok(true) if at_head => return Ok(true),
            Ok(true) if incremental => {
                last_error = "the mirror's HEAD is not ahead of the worker's last synced commit".to_string();
            }
            Ok(true) => {
                last_error = "git produced an empty bundle for the mirror's HEAD".to_string();
            }
            Ok(false) => return Ok(false),
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

/// One push attempt with a given `exclude`. `Ok(true)` = nothing to send (empty
/// bundle); `Ok(false)` = applied on the worker; `Err` = build/ship/apply failure.
async fn push_once(
    pool: &RemotePoolState,
    project_id: &str,
    host_id: &str,
    spec: &crate::schema::project::RemoteSpec,
    mirror: &Path,
    exclude: Option<&str>,
) -> Result<bool, String> {
    let bundle_path = local_bundle_path(project_id, host_id);

    // 1. Build the bundle on the mirror (blocking git).
    let mirror_owned = mirror.to_path_buf();
    let bundle_owned = bundle_path.clone();
    let exclude_owned = exclude.map(str::to_string);
    let empty = app_core::rt::try_blocking("worker bundle", move || {
        build_bundle(&mirror_owned, &bundle_owned, exclude_owned.as_deref())
    })
    .await?;
    if empty {
        return Ok(true);
    }

    // 2. Ensure the worker root exists and ship the bundle, both over the worker's
    //    pooled SFTP (one stat when the root is there, as on every push but the first).
    let remote_bundle = crate::services::remote_sync::join_remote(&spec.remote_path, WORKER_BUNDLE);
    let sftp = remote::pooled_sftp_host(pool, project_id, host_id)
        .await
        .ok_or_else(|| "worker not connected".to_string())?;
    sftp::mkdir_on(&sftp, &spec.remote_path)
        .await
        .map_err(|e| format!("could not create worker dir: {e}"))?;
    sftp::upload_file_streaming_on(&sftp, &bundle_path, &remote_bundle).await?;
    let _ = std::fs::remove_file(&bundle_path);

    // 3. Apply on the worker (blocking ssh). Tracked files only — never git clean.
    let spec_for_apply = spec.clone();
    let out = app_core::rt::try_blocking("worker apply", move || {
        ssh_exec::run_remote_script(&spec_for_apply, &worker_apply_script())
    })
    .await?;
    if !out.status.success() {
        return Err(format!(
            "worker apply failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(false)
}

/// A short (7-char) sha for display, unchanged when already shorter.
fn short_sha(sha: &str) -> String {
    sha.chars().take(7).collect()
}

/// Whether a worker should receive the commit-triggered code fan-out. A
/// **shared-filesystem** worker never does — it has no copy of its own (its tree IS
/// the primary's, moved by the primary's own sync), and running git on it would
/// operate inside the primary's real working tree. A **synced-copy** worker does,
/// unless `sync_code` is unticked (manual-sync only) or the project is
/// `remote_only` (no mirror to bundle from). Pure, so it is unit-tested.
fn wants_code_fanout(host: &crate::schema::project::ComputeHost, remote_only: bool) -> bool {
    !remote_only && !host.shared_fs && host.sync_code
}

/// Whether the project's primary spec is remote-only
/// ([`crate::schema::project::RemoteSpec::is_remote_only`], VM projects included):
/// then there is no mirror for any worker to receive code from. By the trusted
/// registry record; a worker's own flag is never read.
fn primary_is_remote_only(project_id: &str) -> bool {
    remote::remote_target_for(project_id).is_some_and(|t| t.spec.is_remote_only())
}

/// Fan out the current mirror HEAD to **every connected, `sync_code`** worker of a
/// project, emitting a `worker-sync-report` per worker. The commit-trigger and
/// manual "Push code to machines" entry point (plan §2 triggers). Best-effort per
/// worker — one worker failing never blocks the others.
pub async fn fan_out(
    ctx: &CoreCtx,
    pool: &RemotePoolState,
    state: &WorkerSyncState,
    project_id: &str,
    force: bool,
) {
    let remote_only = primary_is_remote_only(project_id);
    let mut workers = Vec::new();
    for host in remote::compute_hosts_for(project_id) {
        if wants_code_fanout(&host, remote_only) && remote::is_connected_host(pool, project_id, &host.id).await {
            workers.push(host.id);
        }
    }
    // Each worker is its own host, session, bundle file and record: together.
    futures_util::future::join_all(
        (0..workers.len()).map(|i| sync_worker_guarded(ctx, pool, state, project_id, &workers[i], force)),
    )
    .await;
}

/// One worker's fan-out with the in-flight lock + event emit. If a sync to the
/// same worker is already running, this ask is queued (`queued: true`): that
/// sync runs once more when it finishes, from the mirror's HEAD as it is then
/// and forced if any queued ask was, so a newer commit or a "Sync code now" is
/// never dropped. Each pass emits its own report; the caller that ran them gets
/// the last.
pub async fn sync_worker_guarded(
    ctx: &CoreCtx,
    pool: &RemotePoolState,
    state: &WorkerSyncState,
    project_id: &str,
    host_id: &str,
    force: bool,
) -> WorkerSyncReport {
    let key = remote::conn_key(project_id, host_id);
    if !state.lock().await.begin(&key, force) {
        return WorkerSyncReport {
            project_id: project_id.to_string(),
            host_id: host_id.to_string(),
            head: None,
            ok: true,
            skipped: false,
            queued: true,
            error: None,
        };
    }
    let mut force = force;
    loop {
        let report = sync_worker(pool, project_id, host_id, force).await;
        ctx.emit("worker-sync-report", &report);
        match state.lock().await.finish(&key) {
            Some(rerun_forced) => force = rerun_forced,
            None => return report,
        }
    }
}

// ── Output pull-back (§4.4) — the ONLY worker→local byte path, user-initiated ──

/// One untracked worker file (an experiment output): its byte size + repo-relative
/// path. Parsed from the worker-side `ls-files --others` listing.
#[derive(Clone, Serialize)]
pub struct WorkerOutput {
    pub rel: String,
    pub bytes: u64,
}

/// A size preview of what a "Pull outputs" would fetch (plan §4.4 size-confirm): a
/// worker's untracked (output) files never touched by the code sync.
#[derive(Clone, Serialize)]
pub struct WorkerOutputsPreview {
    pub files: usize,
    pub bytes: u64,
}

/// The result of a completed output pull: how many files landed, total bytes, the
/// local destination folder, and any per-file errors (best-effort).
#[derive(Clone, Serialize)]
pub struct WorkerPullReport {
    pub pulled: usize,
    pub bytes: u64,
    pub dest: String,
    pub errors: Vec<String>,
}

/// The constant worker-side script listing untracked (output) files with sizes:
/// `<bytes>\t<relpath>` per line. `git clean` is never run — this only *reads*.
/// (A path containing a newline would split; experiment outputs effectively never
/// do, and the tradeoff buys a one-round-trip listing.)
fn outputs_list_script() -> &'static str {
    "git -c core.quotepath=false ls-files --others --exclude-standard | while IFS= read -r f; do \
       sz=$(wc -c < \"$f\" 2>/dev/null || printf 0); \
       printf '%s\\t%s\\n' \"$sz\" \"$f\"; \
     done"
}

/// Parse the `<bytes>\t<relpath>` listing into [`WorkerOutput`]s. Pure. Skips
/// blank/malformed lines, `..` and `.git` segments, and platform-specific rooted/drive/stream
/// paths. The conservative portable rules apply even when the local OS is Unix.
pub fn parse_outputs_listing(stdout: &str) -> Vec<WorkerOutput> {
    stdout
        .lines()
        .filter_map(|line| {
            let (size, rel) = line.split_once('\t')?;
            let rel = rel.trim_end_matches('\r');
            if rel.is_empty() || rel.starts_with(['/', '\\']) || rel.contains(':') {
                return None;
            }
            // git never lists a `.git`, but the worker writes this answer: a
            // `.git/config` in it would make the outputs folder a repository of
            // its choosing, in any spelling the local disk takes for one.
            if rel.split(['/', '\\']).any(|seg| seg == ".." || remote::reserved_names::is_dot_git(seg)) {
                return None;
            }
            let bytes: u64 = size.trim().parse().ok()?;
            Some(WorkerOutput {
                rel: rel.to_string(),
                bytes,
            })
        })
        .collect()
}

/// The local folder a worker's pulled outputs land in: `outputs/<label>/` under the
/// project's state slot. Deliberately NOT inside the git mirror (untracked bytes
/// there would fall to byte-sync and could reach the primary).
fn outputs_dest(project_id: &str, label: &str) -> PathBuf {
    let safe: String = label
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let safe = if safe.trim_matches('-').is_empty() {
        "worker".to_string()
    } else {
        safe
    };
    storage::remote_project_dir_in(&storage::state_dir(), project_id)
        .join("outputs")
        .join(safe)
}

/// List a worker's untracked output files (blocking ssh).
async fn list_outputs(
    spec: &crate::schema::project::RemoteSpec,
) -> Result<Vec<WorkerOutput>, String> {
    let spec = spec.clone();
    let out =
        app_core::rt::try_blocking("worker outputs", move || ssh_exec::run_remote_script(&spec, outputs_list_script()))
            .await?;
    if !out.status.success() {
        return Err(format!(
            "listing worker outputs failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(parse_outputs_listing(&String::from_utf8_lossy(&out.stdout)))
}

/// Preview the size of a worker's pullable outputs (plan §4.4 size-confirm).
pub async fn preview_outputs(
    project_id: &str,
    host_id: &str,
) -> Result<WorkerOutputsPreview, String> {
    let target = remote::remote_target_for_host(project_id, host_id)
        .ok_or_else(|| "unknown worker host".to_string())?;
    let files = list_outputs(&target.spec).await?;
    Ok(WorkerOutputsPreview {
        files: files.len(),
        bytes: files.iter().map(|f| f.bytes).sum(),
    })
}

/// Pull a worker's untracked outputs into `outputs/<label>/` (plan §4.4). The one
/// place worker→local bytes ever move, and only on this explicit call. Best-effort
/// per file — one download failing never aborts the rest.
pub async fn pull_outputs(
    pool: &RemotePoolState,
    project_id: &str,
    host_id: &str,
) -> Result<WorkerPullReport, String> {
    let target = remote::remote_target_for_host(project_id, host_id)
        .ok_or_else(|| "unknown worker host".to_string())?;
    let spec = target.spec;
    let label = remote::compute_hosts_for(project_id)
        .into_iter()
        .find(|h| h.id == host_id)
        .map(|h| h.display_label().to_string())
        .unwrap_or_else(|| host_id.to_string());

    let files = list_outputs(&spec).await?;
    let dest = outputs_dest(project_id, &label);
    let _ = std::fs::create_dir_all(&dest);

    let sftp = remote::pooled_sftp_host(pool, project_id, host_id)
        .await
        .ok_or_else(|| "worker not connected".to_string())?;
    let root = spec.remote_path.trim_end_matches('/');

    let mut pulled = 0usize;
    let mut bytes = 0u64;
    let mut errors = Vec::new();
    for f in &files {
        let remote_path = format!("{root}/{}", f.rel);
        let local_path = dest.join(&f.rel);
        match sftp::download_file_streaming_on(&sftp, &remote_path, &local_path).await {
            Ok(()) => {
                pulled += 1;
                bytes += f.bytes;
            }
            Err(e) => errors.push(format!("{}: {e}", f.rel)),
        }
    }
    Ok(WorkerPullReport {
        pulled,
        bytes,
        dest: dest.to_string_lossy().into_owned(),
        errors,
    })
}

/// Kicked by `remote_connect` when a **worker** host connects: bring its tracked
/// tree up to the current HEAD. Fire-and-forget from the connect path. Silent for a
/// remote-only project (no mirror to send): a connect never raises its refusal.
pub async fn on_worker_connect(
    ctx: CoreCtx,
    pool: RemotePoolState,
    state: WorkerSyncState,
    project_id: &str,
    host_id: &str,
) {
    if primary_is_remote_only(project_id) {
        return;
    }
    sync_worker_guarded(&ctx, &pool, &state, project_id, host_id, false).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Screen 2026-11-12 H11: a sync asked for while one to the same worker
    /// runs is queued, not dropped — the running one loops once more, with
    /// `force` OR-ed in, and any number of asks coalesce into that one rerun.
    #[test]
    fn a_sync_asked_for_mid_run_is_queued_once_and_keeps_force() {
        let mut reg = WorkerSyncRegistry::default();
        assert!(reg.begin("p|w", false), "the first ask runs");
        assert!(!reg.begin("p|w", false), "a second ask while it runs is queued");
        assert!(!reg.begin("p|w", true), "so is a forced one");
        assert!(!reg.begin("p|w", false), "and a later plain one keeps the force");
        assert_eq!(reg.finish("p|w"), Some(true), "one rerun, forced by any forced ask");
        assert_eq!(reg.finish("p|w"), None, "the rerun drained the queue: released");
        assert!(reg.begin("p|w", false), "a later ask runs again");
        assert!(!reg.begin("p|w", false));
        assert_eq!(reg.finish("p|w"), Some(false), "an unforced ask reruns unforced");
        assert_eq!(reg.finish("p|w"), None);
        // Another worker is never held up by this one.
        assert!(reg.begin("p|w", false));
        assert!(reg.begin("p|w2", false));
    }

    #[test]
    fn worker_apply_script_never_cleans_and_resets_tracked() {
        let s = worker_apply_script();
        // No broad deletion pass is allowed; the real-worker tests below also
        // verify collision refusal because reset --hard can overwrite outputs.
        assert!(
            !s.contains("clean"),
            "worker script must never git clean: {s}"
        );
        // It moves the TRACKED tree via reset --hard to the fetched HEAD.
        assert!(s.contains("reset -q --hard FETCH_HEAD"));
        assert!(s.contains("git fetch"));
        assert!(s.contains("git init"));
        // Its git runs hardened: the worker repo's hooks and fsmonitor stay off.
        for pair in crate::services::git_hardened::hardened_git_args::<&str>(&[]) {
            assert!(s.contains(&ssh_exec::shell_quote(&pair)), "worker git lacks {pair}: {s}");
        }
        // The bundle is a relative name (the script runs `cd <remote_path> && …`).
        assert!(s.contains(WORKER_BUNDLE));
        assert!(!WORKER_BUNDLE.starts_with('/'));
    }

    #[test]
    fn parse_outputs_listing_skips_traversal_and_bad_lines() {
        let stdout = "1024\tcheckpoints/model.bin\n\
                      0\tlogs/run.log\n\
                      \n\
                      512\t../escape.txt\n\
                      99\t/abs/path\n\
                      notanumber\tfoo\n\
                      2048\tnested/dir/weights.pt\r";
        let out = parse_outputs_listing(stdout);
        let rels: Vec<&str> = out.iter().map(|o| o.rel.as_str()).collect();
        assert_eq!(
            rels,
            [
                "checkpoints/model.bin",
                "logs/run.log",
                "nested/dir/weights.pt"
            ]
        );
        assert_eq!(out[0].bytes, 1024);
        assert_eq!(out[2].bytes, 2048); // trailing \r stripped from the path
    }

    /// A hostile worker lists `.git` files git itself never would.
    #[test]
    fn parse_outputs_listing_drops_git_folders_in_any_spelling() {
        for rel in [".git/config", ".GIT/config", "run/.Git/hooks/pre-commit", ".g\u{200c}it/config", "run/GIT~1/config", "run/.git./config"] {
            assert!(parse_outputs_listing(&format!("7\t{rel}\n")).is_empty(), "{rel:?}");
        }
        let kept = parse_outputs_listing("7\t.github/log.txt\n7\trun/.gitignore\n7\tGIT/log.txt\n");
        assert_eq!(kept.len(), 3);
    }

    #[test]
    fn output_listing_disables_git_path_quoting_and_uses_portable_size() {
        let script = outputs_list_script();
        assert!(script.contains("-c core.quotepath=false"));
        assert!(script.contains("wc -c"));
        assert!(!script.contains("stat -c"));

        let out = parse_outputs_listing("7\tergebnisse-übersicht.csv\n");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].rel, "ergebnisse-übersicht.csv");
        assert_eq!(out[0].bytes, 7);
    }

    #[test]
    fn outputs_dest_sanitizes_label() {
        let p = outputs_dest("proj1", "gpu-2/../etc");
        // No traversal (or path separator) survives the label sanitizer, so the
        // dest can never climb out of the project's outputs folder.
        let s = p.to_string_lossy();
        assert!(!s.contains(".."));
        assert!(s.ends_with("gpu-2----etc"));
        // An all-junk label falls back to "worker" rather than an empty segment.
        assert!(outputs_dest("p", "///")
            .to_string_lossy()
            .ends_with("worker"));
    }

    #[test]
    fn shared_fs_worker_is_never_fanned_out() {
        use crate::schema::project::{ComputeHost, RemoteSpec};
        let mk = |shared_fs: bool, sync_code: bool| ComputeHost {
            id: "h1".into(),
            sync_code,
            pull_outputs: false,
            shared_fs,
            spec: RemoteSpec {
                user: None,
                host: "gpu-2".into(),
                port: None,
                remote_path: "/home/me/project".into(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: None,
                label: None,
                extra: Default::default(),
            },
        };
        // A shared-filesystem host is NEVER synced — the load-bearing guard that
        // keeps git off the primary's real working tree — regardless of sync_code.
        assert!(!wants_code_fanout(&mk(true, true), false));
        assert!(!wants_code_fanout(&mk(true, false), false));
        // A synced-copy host is synced iff sync_code is on.
        assert!(wants_code_fanout(&mk(false, true), false));
        assert!(!wants_code_fanout(&mk(false, false), false));
        // A remote-only project has no mirror to fan out from: no host is synced.
        for (shared_fs, sync_code) in [(true, true), (false, true), (false, false)] {
            assert!(!wants_code_fanout(&mk(shared_fs, sync_code), true));
        }
    }

    #[test]
    fn output_listing_rejects_windows_prefixes_on_every_platform() {
        for rel in [
            "C:/outside.txt",
            r"C:\outside.txt",
            "C:outside.txt",
            r"\outside.txt",
            r"\\server\share\outside.txt",
            r"\\?\C:\outside.txt",
            r"\\.\C:\outside.txt",
            "nested/file.txt:stream",
        ] {
            assert!(
                parse_outputs_listing(&format!("7\t{rel}\n")).is_empty(),
                "worker output path must not redirect a Windows download: {rel:?}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn accepted_worker_outputs_stay_inside_the_windows_destination() {
        let temp = tempfile::tempdir().unwrap();
        let dest = temp.path().join("outputs").join("worker");
        for rel in ["C:/outside.txt", "C:outside.txt", r"\outside.txt", "run/log.txt"] {
            for output in parse_outputs_listing(&format!("7\t{rel}\n")) {
                assert!(dest.join(&output.rel).starts_with(&dest), "{rel:?} escaped {dest:?}");
            }
        }
        let valid = parse_outputs_listing("7\trun/log.txt\n");
        assert_eq!(valid.len(), 1);
        assert_eq!(dest.join(&valid[0].rel), dest.join("run").join("log.txt"));
    }

    #[cfg(unix)]
    fn init_worker_test_repo(path: &Path) {
        std::fs::create_dir_all(path).unwrap();
        let run = |args: &[&str]| {
            let out = Peer::Local(path.to_path_buf()).run(args).unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        run(&["init", "-q"]);
        run(&["config", "user.email", "test@example.invalid"]);
        run(&["config", "user.name", "Worker sync test"]);
    }

    #[cfg(unix)]
    fn commit_worker_test_repo(path: &Path) -> String {
        let peer = Peer::Local(path.to_path_buf());
        for args in [["add", "-A"].as_slice(), ["commit", "-q", "-m", "test"].as_slice()] {
            let out = peer.run(args).unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        }
        mirror_head(path).unwrap()
    }

    #[cfg(unix)]
    fn apply_worker_test_bundle(source: &Path, worker: &Path, exclude: Option<&str>) -> Result<bool, String> {
        let bundle = worker.join(WORKER_BUNDLE);
        if build_bundle(source, &bundle, exclude)? {
            return Ok(true);
        }
        let out = std::process::Command::new("sh")
            .args(["-c", &worker_apply_script()])
            .current_dir(worker)
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "core.hooksPath")
            .env("GIT_CONFIG_VALUE_0", "/dev/null")
            .output()
            .map_err(|error| error.to_string())?;
        if out.status.success() {
            Ok(false)
        } else {
            Err(String::from_utf8_lossy(&out.stderr).into_owned())
        }
    }

    #[cfg(unix)]
    #[test]
    fn applying_worker_code_preserves_a_colliding_untracked_output_file() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let worker = temp.path().join("worker");
        init_worker_test_repo(&source);
        init_worker_test_repo(&worker);
        std::fs::write(source.join("code.txt"), b"v1").unwrap();
        commit_worker_test_repo(&source);
        apply_worker_test_bundle(&source, &worker, None).unwrap();
        std::fs::write(worker.join("checkpoint.bin"), b"unique experiment output").unwrap();
        std::fs::write(source.join("checkpoint.bin"), b"incoming code").unwrap();
        commit_worker_test_repo(&source);

        let previous_head = mirror_head(&worker);
        let result = apply_worker_test_bundle(&source, &worker, None);
        assert_eq!(mirror_head(&worker), previous_head);
        assert_eq!(std::fs::read(worker.join("checkpoint.bin")).unwrap(), b"unique experiment output");
        assert!(result.is_err(), "a collision must refuse the code update");
        assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"v1");
    }

    #[cfg(unix)]
    #[test]
    fn applying_worker_code_preserves_an_untracked_directory_replaced_by_a_file() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let worker = temp.path().join("worker");
        init_worker_test_repo(&source);
        init_worker_test_repo(&worker);
        std::fs::write(source.join("code.txt"), b"v1").unwrap();
        commit_worker_test_repo(&source);
        apply_worker_test_bundle(&source, &worker, None).unwrap();
        std::fs::create_dir(worker.join("results")).unwrap();
        std::fs::write(worker.join("results").join("output.bin"), b"unique output").unwrap();
        std::fs::write(source.join("results"), b"incoming code").unwrap();
        commit_worker_test_repo(&source);

        let previous_head = mirror_head(&worker);
        let result = apply_worker_test_bundle(&source, &worker, None);
        assert_eq!(mirror_head(&worker), previous_head);
        assert_eq!(std::fs::read(worker.join("results").join("output.bin")).unwrap(), b"unique output");
        assert!(result.is_err(), "a directory collision must refuse the update");
    }

    #[cfg(unix)]
    #[test]
    fn applying_worker_code_preserves_an_untracked_file_replaced_by_a_directory() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let worker = temp.path().join("worker");
        init_worker_test_repo(&source);
        init_worker_test_repo(&worker);
        std::fs::write(source.join("code.txt"), b"v1").unwrap();
        commit_worker_test_repo(&source);
        apply_worker_test_bundle(&source, &worker, None).unwrap();
        std::fs::write(worker.join("results"), b"unique output").unwrap();
        std::fs::create_dir(source.join("results")).unwrap();
        std::fs::write(source.join("results").join("code.txt"), b"incoming code").unwrap();
        commit_worker_test_repo(&source);

        let previous_head = mirror_head(&worker);
        let result = apply_worker_test_bundle(&source, &worker, None);
        assert_eq!(mirror_head(&worker), previous_head);
        assert_eq!(std::fs::read(worker.join("results")).unwrap(), b"unique output");
        assert!(result.is_err(), "a file collision must refuse the update");
    }

    #[cfg(unix)]
    #[test]
    fn applying_worker_code_preserves_ignored_and_quoted_output_paths() {
        for relative in [
            vec!["ignored.bin"],
            vec!["results\nnew line.bin"],
            vec!["résultats\"\\", "nested\noutput.bin"],
        ] {
            let temp = tempfile::tempdir().unwrap();
            let source = temp.path().join("source");
            let worker = temp.path().join("worker");
            init_worker_test_repo(&source);
            init_worker_test_repo(&worker);
            std::fs::write(source.join(".gitignore"), b"*.bin\n").unwrap();
            commit_worker_test_repo(&source);
            apply_worker_test_bundle(&source, &worker, None).unwrap();
            let mut output = worker.clone();
            let mut incoming = source.clone();
            for part in &relative {
                output.push(part);
                incoming.push(part);
            }
            std::fs::create_dir_all(output.parent().unwrap()).unwrap();
            std::fs::create_dir_all(incoming.parent().unwrap()).unwrap();
            std::fs::write(&output, b"unique ignored output").unwrap();
            std::fs::write(&incoming, b"incoming tracked code").unwrap();
            std::fs::write(source.join(".gitignore"), b"").unwrap();
            commit_worker_test_repo(&source);

            let previous_head = mirror_head(&worker);
            let result = apply_worker_test_bundle(&source, &worker, None);
            assert_eq!(mirror_head(&worker), previous_head);
            assert_eq!(std::fs::read(&output).unwrap(), b"unique ignored output", "{relative:?}");
            assert!(result.is_err(), "an ignored output collision must refuse: {relative:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn applying_worker_code_accepts_initial_and_incremental_updates_with_distinct_outputs() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let worker = temp.path().join("worker");
        init_worker_test_repo(&source);
        std::fs::create_dir(&worker).unwrap();
        std::fs::write(worker.join("output.bin"), b"existing experiment output").unwrap();
        std::fs::write(source.join("code.txt"), b"v1").unwrap();
        let first = commit_worker_test_repo(&source);
        assert!(!apply_worker_test_bundle(&source, &worker, None).unwrap());
        std::fs::write(source.join("code.txt"), b"v2").unwrap();
        commit_worker_test_repo(&source);
        assert!(!apply_worker_test_bundle(&source, &worker, Some(&first)).unwrap());
        assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"v2");
        assert_eq!(std::fs::read(worker.join("output.bin")).unwrap(), b"existing experiment output");
    }

    #[cfg(unix)]
    async fn forced_worker_sync_repairs_without_a_new_source_commit(remove_repo: bool) {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let worker = temp.path().join("worker");
        init_worker_test_repo(&source);
        init_worker_test_repo(&worker);
        std::fs::write(source.join("code.txt"), b"committed code").unwrap();
        let head = commit_worker_test_repo(&source);
        apply_worker_test_bundle(&source, &worker, None).unwrap();
        std::fs::write(worker.join("code.txt"), b"worker drift").unwrap();
        std::fs::write(worker.join("output.bin"), b"experiment output").unwrap();
        if remove_repo {
            std::fs::remove_dir_all(worker.join(".git")).unwrap();
        }
        let result = push_with_fallback(&head, Some(&head), true, |exclude| {
            std::future::ready(apply_worker_test_bundle(&source, &worker, exclude.as_deref()))
        }).await;

        assert_eq!(mirror_head(&source).as_deref(), Some(head.as_str()));
        assert_eq!(std::fs::read(worker.join("output.bin")).unwrap(), b"experiment output");
        if remove_repo {
            assert!(result.is_err(), "unknown worker files must refuse repository recovery");
            assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"worker drift");
            assert_eq!(mirror_head(&worker), None);
        } else {
            assert!(!result.unwrap(), "force must apply even with an unchanged source HEAD");
            assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"committed code");
            assert_eq!(mirror_head(&worker).as_deref(), Some(head.as_str()));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn forced_worker_sync_restores_tracked_drift_at_the_same_head() {
        forced_worker_sync_repairs_without_a_new_source_commit(false).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn forced_worker_sync_refuses_unknown_files_after_repository_removal() {
        forced_worker_sync_repairs_without_a_new_source_commit(true).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn forced_worker_sync_recreates_a_missing_repository_without_output_collisions() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let worker = temp.path().join("worker");
        init_worker_test_repo(&source);
        init_worker_test_repo(&worker);
        std::fs::write(source.join("code.txt"), b"committed code").unwrap();
        let head = commit_worker_test_repo(&source);
        apply_worker_test_bundle(&source, &worker, None).unwrap();
        std::fs::remove_dir_all(worker.join(".git")).unwrap();
        std::fs::remove_file(worker.join("code.txt")).unwrap();
        std::fs::write(worker.join("output.bin"), b"experiment output").unwrap();

        let result = push_with_fallback(&head, Some(&head), true, |exclude| {
            std::future::ready(apply_worker_test_bundle(&source, &worker, exclude.as_deref()))
        }).await;

        assert!(!result.unwrap());
        assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"committed code");
        assert_eq!(std::fs::read(worker.join("output.bin")).unwrap(), b"experiment output");
        assert_eq!(mirror_head(&worker).as_deref(), Some(head.as_str()));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_incremental_worker_push_retries_a_full_bundle_after_missing_prerequisites() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let worker = temp.path().join("worker");
        init_worker_test_repo(&source);
        init_worker_test_repo(&worker);
        std::fs::write(source.join("code.txt"), b"v1").unwrap();
        let last_head = commit_worker_test_repo(&source);
        std::fs::write(source.join("code.txt"), b"v2").unwrap();
        let head = commit_worker_test_repo(&source);
        let attempts = std::cell::RefCell::new(Vec::new());
        let result = push_with_fallback(&head, Some(&last_head), false, |exclude| {
            attempts.borrow_mut().push(exclude.clone());
            std::future::ready(apply_worker_test_bundle(&source, &worker, exclude.as_deref()))
        }).await;

        assert!(!result.unwrap());
        assert_eq!(attempts.into_inner(), vec![Some(last_head), None]);
        assert_eq!(mirror_head(&worker).as_deref(), Some(head.as_str()));
        assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"v2");
    }

    /// The M4b backwards-HEAD fallback (full bundle) goes through the same
    /// untracked-output guard as every other apply: moving the worker back to an
    /// older commit that tracks a path the worker now holds as an untracked output
    /// is refused, the output and the worker's HEAD stay; without a collision the
    /// worker is moved back and its outputs survive.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_backwards_full_bundle_still_refuses_untracked_output_collisions() {
        for collide in [true, false] {
            let temp = tempfile::tempdir().unwrap();
            let source = temp.path().join("source");
            let worker = temp.path().join("worker");
            init_worker_test_repo(&source);
            init_worker_test_repo(&worker);
            std::fs::write(source.join("code.txt"), b"v1").unwrap();
            std::fs::write(source.join("old.txt"), b"old tracked code").unwrap();
            let c1 = commit_worker_test_repo(&source);
            std::fs::remove_file(source.join("old.txt")).unwrap();
            std::fs::write(source.join("code.txt"), b"v2").unwrap();
            let c2 = commit_worker_test_repo(&source);
            assert!(!apply_worker_test_bundle(&source, &worker, None).unwrap());
            let output = if collide { "old.txt" } else { "output.bin" };
            std::fs::write(worker.join(output), b"unique experiment output").unwrap();
            let out = Peer::Local(source.clone()).run(&["reset", "-q", "--hard", &c1]).unwrap();
            assert!(out.status.success());

            let attempts = std::cell::RefCell::new(Vec::new());
            let result = push_with_fallback(&c1, Some(&c2), false, |exclude| {
                attempts.borrow_mut().push(exclude.clone());
                std::future::ready(apply_worker_test_bundle(&source, &worker, exclude.as_deref()))
            })
            .await;

            assert_eq!(attempts.into_inner(), vec![Some(c2.clone()), None]);
            assert_eq!(std::fs::read(worker.join(output)).unwrap(), b"unique experiment output");
            if collide {
                assert!(result.is_err(), "the full-bundle fallback must refuse the collision");
                assert_eq!(mirror_head(&worker).as_deref(), Some(c2.as_str()));
                assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"v2");
            } else {
                assert_eq!(result, Ok(false));
                assert_eq!(mirror_head(&worker).as_deref(), Some(c1.as_str()));
                assert_eq!(std::fs::read(worker.join("code.txt")).unwrap(), b"v1");
            }
        }
    }

    #[test]
    fn short_sha_truncates() {
        assert_eq!(short_sha("0123456789abcdef"), "0123456");
        assert_eq!(short_sha("abc"), "abc");
    }

    #[test]
    fn build_bundle_makes_incremental_and_survives_untracked() {
        // Drive a real mirror repo (like examples/lockstep_drv.rs): a commit, an
        // untracked output file, then a bundle of HEAD. This proves `build_bundle`
        // reports a non-empty bundle and that the untracked file is irrelevant to it
        // (git bundle carries objects + HEAD only, never the worktree's untracked
        // bytes — the read half of the "outputs survive" guarantee).
        let tmp = std::env::temp_dir().join(format!(concat!(crate::app_slug!(), "-ws-{}"), std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let git = |args: &[&str]| Peer::Local(tmp.clone()).run(args).unwrap();
        assert!(git(&["init", "-q"]).status.success());
        let _ = git(&["config", "user.email", "t@e"]);
        let _ = git(&["config", "user.name", "t"]);
        std::fs::write(tmp.join("code.txt"), b"v1").unwrap();
        let added = git(&["add", "code.txt"]);
        assert!(added.status.success(), "{}", String::from_utf8_lossy(&added.stderr));
        assert!(git(&["commit", "-q", "-m", "c1"]).status.success());
        // An untracked experiment output — must never appear in the bundle.
        std::fs::write(tmp.join("checkpoint.bin"), b"weights").unwrap();

        let head = mirror_head(&tmp).expect("committed HEAD");
        assert!(!head.is_empty());
        let bundle = tmp.join("out.bundle");
        let empty = build_bundle(&tmp, &bundle, None).expect("bundle builds");
        assert!(!empty, "a fresh commit is not an empty bundle");
        assert!(bundle.exists());
        // A re-bundle excluding HEAD itself is empty ("nothing new to send").
        let empty2 = build_bundle(&tmp, &tmp.join("out2.bundle"), Some(&head)).expect("ok");
        assert!(
            empty2,
            "excluding HEAD yields an empty (already-synced) bundle"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Fixed decision (M4b): the mirror's HEAD moved BACKWARDS (a reset to an
    /// older commit). `HEAD ^last_head` is then an empty bundle, which used to be
    /// read as "the worker already has HEAD" — the worker stayed on the newer
    /// commit while its record claimed the older one. It must fall through to the
    /// full bundle so the worker is moved; only `last_head == HEAD` is "nothing
    /// to send".
    #[tokio::test]
    async fn a_mirror_head_moved_backwards_moves_the_worker_with_a_full_bundle() {
        let dir = tempfile::tempdir().unwrap();
        let tmp = dir.path().to_path_buf();
        let git = |args: &[&str]| Peer::Local(tmp.clone()).run(args).unwrap();
        assert!(git(&["init", "-q"]).status.success());
        let _ = git(&["config", "user.email", "t@e"]);
        let _ = git(&["config", "user.name", "t"]);
        std::fs::write(tmp.join("code.txt"), b"v1").unwrap();
        assert!(git(&["add", "code.txt"]).status.success());
        assert!(git(&["commit", "-q", "-m", "c1"]).status.success());
        let c1 = mirror_head(&tmp).unwrap();
        std::fs::write(tmp.join("code.txt"), b"v2").unwrap();
        assert!(git(&["commit", "-q", "-am", "c2"]).status.success());
        let c2 = mirror_head(&tmp).unwrap();
        // The worker was synced at c2; then the mirror went back to c1.
        assert!(git(&["reset", "-q", "--hard", &c1]).status.success());
        let head = mirror_head(&tmp).unwrap();
        assert_eq!(head, c1);

        let bundle = tmp.join("out.bundle");
        let attempts = std::cell::RefCell::new(Vec::new());
        let push = |exclude: Option<String>| {
            attempts.borrow_mut().push(exclude.clone());
            let result = build_bundle(&tmp, &bundle, exclude.as_deref());
            async move { result }
        };
        let outcome = push_with_fallback(&head, Some(&c2), false, push).await;
        assert_eq!(outcome, Ok(false), "a full bundle was built (and would be applied), not 'already there'");
        assert_eq!(*attempts.borrow(), [Some(c2.clone()), None], "the empty incremental fell through to the full bundle");

        // Only a worker already AT head is "nothing to send".
        attempts.borrow_mut().clear();
        let push = |exclude: Option<String>| {
            attempts.borrow_mut().push(exclude.clone());
            let result = build_bundle(&tmp, &bundle, exclude.as_deref());
            async move { result }
        };
        assert_eq!(push_with_fallback(&head, Some(&head), false, push).await, Ok(true));
        assert_eq!(attempts.borrow().len(), 1);
    }

    /// An empty full bundle (impossible for a real HEAD) is a visible failure,
    /// never a recorded head; an apply failure of the incremental still retries
    /// with the full bundle.
    #[tokio::test]
    async fn the_bundle_fallback_never_records_a_head_it_did_not_send() {
        let empty_always = |_: Option<String>| async { Ok::<bool, String>(true) };
        assert!(push_with_fallback("h", Some("older"), false, empty_always).await.is_err());
        let empty_always = |_: Option<String>| async { Ok::<bool, String>(true) };
        assert!(push_with_fallback("h", None, false, empty_always).await.is_err());

        let calls = std::cell::Cell::new(0);
        let flaky = |exclude: Option<String>| {
            calls.set(calls.get() + 1);
            let result = if exclude.is_some() { Err("missing prerequisite".to_string()) } else { Ok(false) };
            async move { result }
        };
        assert_eq!(push_with_fallback("h", Some("older"), false, flaky).await, Ok(false));
        assert_eq!(calls.get(), 2);
    }
}
