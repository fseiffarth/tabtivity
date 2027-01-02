use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

mod forever;
pub use forever::*;

use crate::commands::fs_watch::yield_project_folders;
use crate::paths;
use crate::schema::project::{
    ComputeHost, DetectedSpecKind, DetectedSpecSource, OpenVpnSpec, Project, RemoteSpec,
    SandboxSourceDecision, SandboxSpec, SandboxToggleOutcome,
};
use crate::schema::projects::{ProjectEntry, ProjectsList};
use crate::services::remote_sync::SyncManifestState;
use crate::services::scaffold::{self, write_scaffold_file};
use crate::storage;
use crate::tauri_host::Ctx;
pub(crate) use crate::paths::sanitize_name;
pub(crate) use crate::storage::uuid_v4;
// The registry write side lives in `services::project_registry` (S5).
pub(crate) use crate::services::project_registry::{
    patch_project_entry, patch_project_entry_mirrored, patch_projects_list, read_projects_list, reserved_id_message,
};

/// Local per-project state directory for a **remote** project:
/// `<state_dir>/remote-projects/<id>`. Mount-free remote projects keep their
/// `project.json` (tabs/time/etc.) here — a real local dir, unlike the old sshfs
/// mountpoint — while the project's tree lives on the host and is reached over
/// SFTP/SSH. This path becomes the project's `directory` (a stable local key the
/// fs/git/terminal commands resolve to a `RemoteTarget`).
pub(crate) fn remote_project_state_dir(id: &str) -> std::path::PathBuf {
    storage::remote_project_dir_in(&storage::state_dir(), id)
}

/// Drop the per-project state that is bound to **one specific host**: the byte-sync
/// manifest (`sync.json`) and the lockstep state (`git_peer.json`). Both are meaningless
/// — worse, actively wrong — once a project is pointed at a *different* host, or at none.
///
/// The manifest is the dangerous one, and it is why detach→re-extend needs this at all.
/// Its entries carry `last_pull_ts`/`last_push_ts`, so against a fresh, empty host
/// `push_decision` sees `ever_synced = true` plus a missing file and returns `Stale` — it
/// **refuses to push**. Meanwhile `divergence` maps the failed host stat to "couldn't
/// check → don't flag", so the file tree paints the very same file **green**. Net: a
/// re-extended project whose auto-synced data silently never crosses, reported as fully
/// in sync. The classic false green.
///
/// The state dir is keyed by project **id**, which a detach preserves — so a re-extend
/// lands back on the same directory and inherits whatever the detach left behind.
/// `remove_dir` (as detach used to call) only removes an *empty* dir, and this one never
/// is, so every one of these files survived.
///
/// Evicting the in-memory cache is not optional: `ensure_loaded` is `or_insert_with`, so
/// a manifest already loaded this session is never re-read from disk — deleting the file
/// alone would just get the stale copy re-saved on the next pass.
///
/// `local_loss.json` deliberately **survives**: it records what was destroyed in the
/// *local mirror*, the user may not have acknowledged it yet, and it is a fact about this
/// machine rather than about any host.
async fn clear_host_bound_state(project_id: &str, manifest: &SyncManifestState) {
    // Under the project's mutation lock (`services::sync_op`), so a sync or lockstep
    // pass still in flight finishes first rather than re-creating `sync.json` from
    // its own record right after it was removed. A lock that cannot be had does not
    // stop the detach the user asked for; it is logged.
    let _op = match crate::services::sync_op::acquire_manual(project_id).await {
        Ok(op) => Some(op),
        Err(e) => {
            eprintln!("clear_host_bound_state: {project_id}: {e}");
            None
        }
    };
    clear_host_bound_files(project_id);
    manifest.lock().await.remove(project_id);
}

/// The on-disk half of [`clear_host_bound_state`], for a caller that already
/// holds the project's mutation lock (`commands::remote_unpair::remote_unpair_mirror`)
/// and evicts the manifest cache itself.
pub(crate) fn clear_host_bound_files(project_id: &str) {
    let _ = fs::remove_file(crate::services::remote_sync::manifest_path(project_id));
    let _ = fs::remove_file(crate::services::git_peer::state_path(project_id));
}

/// Compute a `<name>` leaf under `parent` for a remote (SSH) project's local
/// mirror. `sanitize_name` keeps the folder readable; the `id` disambiguates a
/// name-based path already taken by another remote project, so two hosts' `~/work`
/// never collide on the same local mirror. Shared by the default location and the
/// user-chosen `mirror_parent`.
///
/// "Already taken" is two questions, not one: a directory that **exists** on disk,
/// and one another project has **registered** as its mirror. They are not the same
/// set — a user who deletes a mirror folder leaves its registration behind, and
/// existence alone would then hand the next remote project the very same path,
/// putting two projects' lockstep and byte-sync on one local tree. Checking the
/// registry too costs one list scan and closes that.
fn remote_mirror_in(parent: &Path, name: &str, id: &str, list: &ProjectsList) -> PathBuf {
    let safe = sanitize_name(name);
    let leaf = if safe.is_empty() {
        id.to_string()
    } else {
        safe
    };
    let taken = |candidate: &Path| {
        fs::symlink_metadata(candidate).is_ok()
            || find_project_conflict(
                list,
                &ProjectSite::Local {
                    dir: &candidate.to_string_lossy(),
                },
                None,
            )
            .is_some()
    };
    let candidate = parent.join(&leaf);
    if !taken(&candidate) {
        return candidate;
    }
    // The id-suffixed name can be taken too (the same bundle imported again
    // after its project was removed keeps its id): never hand out a folder that
    // is there, since an import unpacks into it and a pairing writes into it.
    let tagged = format!("{leaf}-{}", &id[..id.len().min(8)]);
    std::iter::once(parent.join(&tagged))
        .chain((2..10_000u32).map(|n| parent.join(format!("{tagged}-{n}"))))
        .find(|candidate| !taken(candidate))
        .unwrap_or_else(|| parent.join(format!("{tagged}-{}", uuid_v4())))
}

/// The default local mirror location for a new remote (SSH) project: a readable
/// `<name>` subfolder of the top-level `tabtivity/projects-ssh/` root (rather than a
/// hidden state dir or the managed-local `projects/` tree).
fn default_remote_mirror(name: &str, id: &str, list: &ProjectsList) -> PathBuf {
    remote_mirror_in(&paths::projects_ssh_root(), name, id, list)
}

/// Resolve a remote project's local mirror path: under the user-chosen
/// `mirror_parent` (the dialog's "Local location") when provided and non-empty,
/// otherwise the default `projects-ssh` root. Returns the full `<parent>/<name>`
/// path as a string, ready to store in `project.json`/`projects.json`.
pub(crate) fn resolve_remote_mirror(
    mirror_parent: Option<&str>,
    name: &str,
    id: &str,
    list: &ProjectsList,
) -> String {
    match mirror_parent.map(str::trim).filter(|p| !p.is_empty()) {
        Some(parent) => remote_mirror_in(Path::new(parent), name, id, list),
        None => default_remote_mirror(name, id, list),
    }
    .to_string_lossy()
    .to_string()
}

// ── Duplicate registration ────────────────────────────────────────────────

/// What a project **occupies**, as the registry sees it — the identity no two
/// projects may share.
///
/// The two variants are not two spellings of one thing. A *local* project is its
/// directory. A *remote* project's `directory` is a per-id state dir holding only
/// `project.json`, so comparing that would never match anything, however many
/// times the same host folder is imported; its identity is the host login plus the
/// path on that host.
pub enum ProjectSite<'a> {
    Local { dir: &'a str },
    Remote { spec: &'a RemoteSpec },
}

/// The already-registered project a new one would collide with. `kind` is a
/// machine token (the frontend words it, in five languages — same split
/// `services::web_safety` uses for its refusal reasons).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectConflict {
    pub id: String,
    pub name: String,
    /// `"directory"` — the same local folder is already a project.
    /// `"mirror"` — it is a remote project's local mirror (the working copy
    /// Tabtivity syncs), which is a tree that already has an owner.
    /// `"remote-path"` — the same login on the same host, at the same path.
    pub kind: String,
}

/// Resolve `.`/`..`/repeated separators without touching the filesystem — the
/// fallback for a path that does not exist yet, where `canonicalize` cannot help.
/// A leading `..` in a relative path survives (there is nothing to pop), and
/// `/..` stays `/`, matching what the kernel would do.
fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                } else if out.has_root() {
                    // `/..` is `/`: nothing above the root to climb to.
                } else {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Canonical comparison key for a **local** project directory.
///
/// The registry is compared on this rather than on the raw string the dialog
/// happened to send, because `/a/foo`, `/a/foo/`, `/a/./foo` and a symlink into
/// that folder are one project, and a plain string compare reads them as four.
///
/// `canonicalize` is the real answer (it resolves symlinks against the actual
/// filesystem) but only works on a path that exists — a copy/move import's
/// destination does not yet — so the fallback canonicalizes the deepest
/// existing ancestor of the `lexical_normalize`d path and re-appends the rest;
/// otherwise a missing folder under a symlinked or 8.3-short-named parent
/// (macOS `/var`, Windows `RUNNER~1`) would never prefix-match its existing
/// siblings. The `\\?\` verbatim prefix is stripped so the halves produce
/// comparable keys on Windows, where the comparison is also case-insensitive.
fn local_dir_key(dir: &str) -> String {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let path = PathBuf::from(trimmed);
    let resolved = fs::canonicalize(&path).unwrap_or_else(|_| {
        let normal = lexical_normalize(&path);
        normal
            .ancestors()
            .skip(1)
            .find_map(|base| {
                let real = fs::canonicalize(base).ok()?;
                Some(real.join(normal.strip_prefix(base).ok()?))
            })
            .unwrap_or(normal)
    });
    let key = resolved.to_string_lossy().to_string();
    let key = key.strip_prefix(r"\\?\").unwrap_or(&key).to_string();
    if cfg!(windows) {
        key.to_lowercase()
    } else {
        key
    }
}

/// Canonical `user@host:port` for a remote spec — the backend twin of the
/// frontend's `machineSync.sameTarget` (host case-insensitive, default port 22,
/// an empty user equivalent to none). A *different login* on the same host stays
/// a different target on purpose: it is a different connection, reaching a
/// different home directory with different rights.
fn ssh_target_key(spec: &RemoteSpec) -> String {
    let user = spec
        .user
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .unwrap_or("");
    format!(
        "{user}@{}:{}",
        spec.host.trim().to_lowercase(),
        spec.port.unwrap_or(22)
    )
}

/// Canonical comparison form of a path **on a host**: POSIX, so collapse repeated
/// separators and drop the trailing one (keeping `/` itself).
///
/// Deliberately does not expand `~` or resolve `..`: only the host knows what
/// they resolve to, and guessing here would either merge two different folders or
/// split one. `~/work` and `/home/alice/work` are therefore compared as the two
/// different strings they are — reachable only by typing the path, since browsing
/// to a folder always yields an absolute one.
fn remote_path_key(path: &str) -> String {
    let trimmed = path.trim();
    let body = trimmed
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .collect::<Vec<_>>()
        .join("/");
    let key = if trimmed.starts_with('/') {
        format!("/{body}")
    } else {
        body
    };
    if key.is_empty() {
        trimmed.to_string()
    } else {
        key
    }
}

fn remote_site_key(spec: &RemoteSpec) -> String {
    format!(
        "{}|{}",
        ssh_target_key(spec),
        remote_path_key(&spec.remote_path)
    )
}

pub(crate) fn entry_remote_spec(entry: &ProjectEntry) -> Option<RemoteSpec> {
    entry
        .extra
        .get("remote")
        .and_then(|v| serde_json::from_value::<RemoteSpec>(v.clone()).ok())
}

/// The already-registered project `site` would collide with, if any.
///
/// This is the **whole** duplicate gate, in one pure function, so `create_project`,
/// `import_project`, `finish_import` and `extend_project_to_remote` cannot drift
/// into four different ideas of what "already imported" means — which is how the
/// gate came to cover local keep-imports and nothing else. `skip_id` excludes the
/// project being re-pointed (extend edits one that is already in the list).
pub(crate) fn find_project_conflict(
    list: &ProjectsList,
    site: &ProjectSite,
    skip_id: Option<&str>,
) -> Option<ProjectConflict> {
    let entries = list.iter().filter(|p| skip_id != Some(p.id.as_str()));
    match site {
        ProjectSite::Local { dir } => {
            let key = local_dir_key(dir);
            if key.is_empty() {
                return None;
            }
            for entry in entries {
                // A remote project's `directory` is its state dir — never a folder
                // the user can browse to — but its `mirror` is a real local tree
                // that lockstep and byte-sync already own, so importing *that* as
                // its own project is the same collision wearing a different hat.
                let kind = if entry_directory(entry).map(|d| local_dir_key(&d)).as_deref()
                    == Some(key.as_str())
                {
                    "directory"
                } else if entry_mirror(entry).map(|m| local_dir_key(&m)).as_deref()
                    == Some(key.as_str())
                {
                    "mirror"
                } else {
                    continue;
                };
                return Some(ProjectConflict {
                    id: entry.id.clone(),
                    name: entry.name.clone(),
                    kind: kind.to_string(),
                });
            }
            None
        }
        ProjectSite::Remote { spec } => {
            let key = remote_site_key(spec);
            entries
                .filter(|entry| {
                    entry_remote_spec(entry)
                        .map(|s| remote_site_key(&s))
                        .as_deref()
                        == Some(key.as_str())
                })
                .map(|entry| ProjectConflict {
                    id: entry.id.clone(),
                    name: entry.name.clone(),
                    kind: "remote-path".to_string(),
                })
                .next()
        }
    }
}

/// The refusal a command returns. Only ever reached when the dialog's pre-check
/// (`check_project_site`) was skipped or read a stale list, so it is plain English
/// like every other backend error here — the *worded*, translated version is the
/// frontend's, off `ProjectConflict.kind`.
pub(crate) fn conflict_message(conflict: &ProjectConflict) -> String {
    match conflict.kind.as_str() {
        "remote-path" => format!(
            "That folder on the host is already the project '{}'",
            conflict.name
        ),
        "mirror" => format!(
            "That folder is the local mirror of the remote project '{}'",
            conflict.name
        ),
        _ => format!("That folder is already the project '{}'", conflict.name),
    }
}

/// The side panel's per-project view settings. They live on the trusted
/// `projects.json` entry: the in-folder `project.json` copy is writable by
/// anything working in the tree, and a list read from there could hide files
/// from the tree or from scans. `project.json` keeps a display/export mirror.
pub const PANEL_PREF_KEYS: &[&str] = &[
    "panel_hidden_endings",
    "panel_hidden_paths",
    "panel_shown_paths",
    "scan_excluded_paths",
    "panel_separate_scaffold",
    "panel_separate_gitignored",
];

/// The id of the registry entry whose `project.json` is `local_file` — the key
/// the side panel's filter hook holds.
fn project_id_for_local_file(local_file: &str) -> Result<String, String> {
    read_projects_list()?
        .into_iter()
        .find(|e| e.local_file == local_file)
        .map(|e| e.id)
        .ok_or_else(|| format!("no project is registered for '{local_file}'"))
}

/// The panel settings, from the trusted entry (see [`PANEL_PREF_KEYS`]).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn get_project_panel_prefs(local_file: String) -> Result<serde_json::Map<String, Value>, String> {
    let list = read_projects_list()?;
    let entry = list
        .iter()
        .find(|e| e.local_file == local_file)
        .ok_or_else(|| format!("no project is registered for '{local_file}'"))?;
    Ok(PANEL_PREF_KEYS
        .iter()
        .filter_map(|k| entry.extra.get(*k).map(|v| ((*k).to_string(), v.clone())))
        .collect())
}

/// Set (or, with `null`, clear) panel settings on the trusted entry and its
/// mirror. Keys outside [`PANEL_PREF_KEYS`] are ignored.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_panel_prefs(
    local_file: String,
    prefs: serde_json::Map<String, Value>,
) -> Result<(), String> {
    let project_id = project_id_for_local_file(&local_file)?;
    let prefs: Vec<(String, Value)> = prefs
        .into_iter()
        .filter(|(k, _)| PANEL_PREF_KEYS.contains(&k.as_str()))
        .collect();
    let apply = |extra: &mut HashMap<String, Value>| {
        for (k, v) in &prefs {
            if v.is_null() {
                extra.remove(k);
            } else {
                extra.insert(k.clone(), v.clone());
            }
        }
    };
    patch_project_entry_mirrored(
        &project_id,
        |entry| {
            apply(&mut entry.extra);
            Ok(())
        },
        |project, ()| apply(&mut project.extra),
    )
}

/// One-shot copy of the panel settings from each project's `project.json` into
/// its `projects.json` entry, for projects registered before the settings moved.
/// Once per installation (like `migrate_project_sessions_once`): a project
/// registered afterwards is never read from its folder.
pub fn migrate_panel_prefs_once() {
    let marker = storage::state_dir().join(".panel_prefs_migrated");
    if marker.exists() {
        return;
    }
    let result = patch_projects_list(|list| {
        for entry in list.iter_mut() {
            let Ok(Some(project)) = storage::read_tree_json::<Value>(Path::new(&entry.local_file)) else {
                continue;
            };
            for key in PANEL_PREF_KEYS {
                if let Some(v) = project.get(*key).filter(|v| !v.is_null()) {
                    entry.extra.entry((*key).to_string()).or_insert_with(|| v.clone());
                }
            }
        }
        Ok(())
    });
    match result {
        Ok(()) => {
            let _ = std::fs::write(&marker, b"");
        }
        Err(e) => eprintln!("migrate_panel_prefs_once: {e}"),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckProjectSiteRequest {
    /// The local folder a new/imported project would occupy. Ignored when
    /// `remote` is present (a remote project's identity is its host path).
    #[serde(default)]
    pub directory: Option<String>,
    #[serde(default)]
    pub remote: Option<RemoteSpec>,
    /// The project being re-pointed (extend-to-remote), excluded from the scan.
    #[serde(default)]
    pub skip_id: Option<String>,
}

/// Ask, without creating anything, whether a folder or host path is already a
/// project — so the dialog can say so **before** the user fills the rest of the
/// form and before a clone downloads a whole repository that will be refused.
///
/// Advisory only: the commands that write re-run the same check against the list
/// on disk, since this answer can be stale by the time Create is clicked.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn check_project_site(req: CheckProjectSiteRequest) -> Result<Option<ProjectConflict>, String> {
    let list = read_projects_list()?;
    let site = match req.remote.as_ref() {
        Some(spec) => ProjectSite::Remote { spec },
        None => match req.directory.as_deref() {
            Some(dir) => ProjectSite::Local { dir },
            None => return Ok(None),
        },
    };
    Ok(find_project_conflict(&list, &site, req.skip_id.as_deref()))
}

/// Whether anything — a folder, a file, a symlink (dangling or not) — already
/// sits at `directory`. The New-project dialog asks before Create so it can say
/// the project can't be made there; advisory, like `check_project_site` —
/// `create_project`'s own `claim_new_project_dir` is the gate.
///
/// A stat of a path the user typed (a network mount can hang it), so on a
/// worker; a worker that fails reads as "nothing there", as before.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_folder_exists(directory: String) -> bool {
    app_core::rt::blocking("project", move || project_folder_exists_blocking(directory)).await.unwrap_or(false)
}

pub fn project_folder_exists_blocking(directory: String) -> bool {
    !directory.trim().is_empty() && fs::symlink_metadata(&directory).is_ok()
}

/// Create a **new** local project's folder, refusing one that already exists.
///
/// A new project starts in a folder of its own. One that is already there holds
/// somebody's files — a project that was never registered, a backup, another
/// app's data — and creating over it would scaffold into it, `git init` it, and
/// replace any `project.json` it carries. Importing is the verb for an existing
/// folder. `create_dir` (not `_all`) on the leaf makes the check and the claim
/// one step, so a folder appearing between the dialog's check and this call is
/// refused too.
fn claim_new_project_dir(dir: &Path) -> Result<(), String> {
    if dir.as_os_str().is_empty() {
        return Err("No folder was given for the new project".to_string());
    }
    if let Some(parent) = dir.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::create_dir(dir).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => format!(
            "The folder {} already exists, so the project cannot be created there. \
             Choose another name, or import the folder instead.",
            dir.display()
        ),
        _ => e.to_string(),
    })
}

// ── Project list ──────────────────────────────────────────────────────────

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn get_projects() -> Result<ProjectsList, String> {
    patch_projects_list(|list| {
        for entry in list.iter_mut() {
            normalize_entry(entry);
        }
        Ok(list.clone())
    })
}

/// Bring one `projects.json` entry up to the current on-disk shape, in place.
///
/// Old Tabtivity versions (pre-Group-D) wrote entries that omit fields the current
/// code and pill/hover UI expect. This backfills those from information the
/// entry already carries, so a legacy project (e.g. the self-hosting
/// checkout's own entry, which predates persisted `directory`) becomes
/// indistinguishable from a freshly-created one. Purely additive/canonicalizing:
/// it never overwrites a value the entry already sets.
///
/// - `directory`: derived from `local_file`'s parent (always `<dir>/project.json`)
///   when absent. Load-bearing — provider sniffing, archive, and remoteness
///   checks all key off it.
/// - `git_type`: legacy `private`/`public` mapped to the `remote-*` model.
///
/// Returns `true` when it actually changed something — i.e. the entry was
/// legacy. Startup uses that as the trigger to also refresh the project's
/// on-disk scaffold (see `migrate_legacy_projects`).
pub(crate) fn normalize_entry(entry: &mut ProjectEntry) -> bool {
    let mut changed = false;
    // Backfill a missing working directory from `local_file`'s parent.
    let has_dir = matches!(entry.extra.get("directory"), Some(Value::String(d)) if !d.is_empty());
    if !has_dir {
        if let Some(parent) = std::path::Path::new(&entry.local_file).parent() {
            if !parent.as_os_str().is_empty() {
                entry.extra.insert(
                    "directory".to_string(),
                    Value::String(parent.to_string_lossy().into_owned()),
                );
                changed = true;
            }
        }
    }
    // Canonicalize a legacy git_type value (private/public → remote-*).
    if let Some(Value::String(gt)) = entry.extra.get("git_type") {
        let norm = normalize_git_type(gt);
        if &norm != gt {
            entry
                .extra
                .insert("git_type".to_string(), Value::String(norm));
            changed = true;
        }
    }
    changed
}

/// The hosting provider recorded alongside a `remote-*` `git_type`, from the
/// dialog's clone/fork URL. Only the two providers Tabtivity speaks to are kept,
/// and only for a project that actually has a hosting target — a `local` or
/// `none` project naming a provider would badge a repo that is pushed nowhere.
pub(crate) fn normalize_git_provider(value: Option<&str>, git_type: &str) -> Option<String> {
    if !git_type.starts_with("remote-") {
        return None;
    }
    match value.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "github" => Some("github".to_string()),
        "gitlab" => Some("gitlab".to_string()),
        _ => None,
    }
}

/// Normalize a `git_type` value to the local/remote model used since Group D.
/// Legacy values map private → remote-private, public → remote-public; the
/// canonical values pass through; anything unrecognized falls back to "local".
pub(crate) fn normalize_git_type(value: &str) -> String {
    match value.trim() {
        "private" => "remote-private",
        "public" => "remote-public",
        "local" => "local",
        "none" => "none",
        "remote-private" => "remote-private",
        "remote-public" => "remote-public",
        _ => "local",
    }
    .to_string()
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn save_projects(projects: ProjectsList) -> Result<(), String> {
    patch_projects_list(|current| {
        // The frontend uses this command for pill status/order only. Treating
        // its cached whole-list snapshot as authoritative would let it erase a
        // VM/HPC/background update that landed after the snapshot was loaded.
        for incoming in projects {
            if let Some(stored) = current.iter_mut().find(|entry| entry.id == incoming.id) {
                stored.status = incoming.status;
                stored.position = incoming.position;
                // One deliberate legacy cleanup still rides the next ordinary
                // save: box membership moved to boxes.json and this flattened
                // key must disappear once the frontend has stripped it.
                if !incoming.extra.contains_key("box_id") {
                    stored.extra.remove("box_id");
                }
            }
        }
        Ok(())
    })
}

// ── Archive (delete → restorable holding area) ─────────────────────────────
//
// Deleting a project moves its LOCAL folders into `~/tabtivity/archive/<id>/` and
// drops it from `projects.json`. A remote project's tree on its host is never
// touched — only its local state dir + mirror move. Nothing leaves the archive
// without the user: Settings deletes by hand, and the window's popup asks about
// projects past `ARCHIVE_KEEP_DAYS` (`delete_due_archived_project`). Restore
// moves the folders back and re-registers the project as `inactive`.

/// Restore manifest written into `archive/<id>/entry.json`. Holds the full
/// original `projects.json` entry (the source of truth for restore) plus the
/// archive stamp and a remote flag.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct ArchiveManifest {
    entry: ProjectEntry,
    archived_at: String,
    remote: bool,
    /// When the user last answered "keep" in the popup: the keep period starts
    /// over from here. Absent until then (and in older manifests).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kept_at: Option<String>,
}

/// How long a project stays in the archive before the popup asks to delete it.
pub const ARCHIVE_KEEP_DAYS: i64 = 30;

impl ArchiveManifest {
    /// Past its keep period at `now`. A stamp that does not parse is never due:
    /// an unreadable date must not lead to a delete.
    fn is_due(&self, now: chrono::DateTime<chrono::Utc>) -> bool {
        let since = self.kept_at.as_deref().unwrap_or(&self.archived_at);
        chrono::DateTime::parse_from_rfc3339(since)
            .is_ok_and(|t| now.signed_duration_since(t) >= chrono::Duration::days(ARCHIVE_KEEP_DAYS))
    }
}

/// A summary row for the Settings "Archived projects" list.
#[derive(Debug, Clone, Serialize)]
pub struct ArchivedProject {
    pub id: String,
    pub name: String,
    pub archived_at: String,
    pub remote: bool,
    /// Past the keep period: the popup asks whether to delete it.
    pub due: bool,
}

/// Reject ids that could escape the archive root (path traversal). Project ids
/// are UUIDs in practice, so anything with a separator or `..` is invalid.
pub(crate) fn validate_project_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.contains('/') || id.contains('\\') || id.contains("..") {
        return Err(format!("invalid project id '{id}'"));
    }
    if storage::is_reserved_scope(id) {
        return Err(reserved_id_message(id));
    }
    Ok(())
}

/// The project's folder — [`ProjectEntry::directory`], owned.
pub(crate) fn entry_directory(entry: &ProjectEntry) -> Option<String> {
    entry.directory().map(str::to_string)
}

pub(crate) fn entry_mirror(entry: &ProjectEntry) -> Option<String> {
    entry
        .extra
        .get("mirror")
        .and_then(Value::as_str)
        .map(str::to_string)
}

pub(crate) fn entry_is_remote(entry: &ProjectEntry) -> bool {
    entry
        .extra
        .get("remote")
        .map(|v| !v.is_null())
        .unwrap_or(false)
}

pub(crate) fn entry_is_vm(entry: &ProjectEntry) -> bool {
    entry.extra.get("vm").is_some_and(|v| !v.is_null())
}

/// Move a directory tree from `src` to `dst`, creating `dst`'s parent. Tries a
/// fast `rename` first and falls back to recursive copy + remove in exactly two
/// cases: a cross-filesystem move, and a `dst` that already exists. The second is
/// deliberate — `archive_project` resumes an interrupted archive *into* the
/// partial destination it left, and `rename` onto a non-empty directory fails
/// with `ENOTEMPTY` (Linux) or its per-OS twin, not with a cross-device error.
/// Any other rename failure (a file held open, a permission refusal) is returned
/// as it is rather than papered over with a copy. No-op when `src` does not
/// exist. `src` is only removed after the whole copy succeeded, so a failed
/// fallback leaves the source intact and the move retryable.
pub(crate) fn move_tree(src: &Path, dst: &Path) -> Result<(), String> {
    move_tree_with(src, dst, CopyLimits::DEFAULT)
}

fn move_tree_with(src: &Path, dst: &Path, limits: CopyLimits) -> Result<(), String> {
    if !src.exists() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    match crate::paths::rename_settled(src, dst) {
        Ok(()) => return Ok(()),
        Err(e) if crate::paths::is_cross_device(&e) || dst.exists() => {}
        Err(e) => return Err(format!("could not move {}: {e}", src.display())),
    }
    copy_tree_core_with(src, dst, true, limits)?;
    fs::remove_dir_all(src).map_err(|e| e.to_string())?;
    Ok(())
}

/// Move the working copy `src` to the free name `dst` (its parent exists):
/// `rename`, falling back to copy-then-remove only across drives/filesystems
/// (EXDEV on Unix, ERROR_NOT_SAME_DEVICE on Windows). The copy carries `.git`
/// and nested repos — it is a move of the tree, history included, and the
/// source is removed right after; the duplicate-style [`copy_dir_all`] dropped
/// both and then deleted them. `dst` is free, so any other rename failure (a
/// file held open, a permission refusal) is reported as `could not move
/// {what}: …` rather than turned into a duplicate tree. `rename` is
/// `fs::rename` outside tests.
fn move_fresh_tree(
    src: &Path,
    dst: &Path,
    what: &str,
    rename: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    move_fresh_tree_with(src, dst, what, rename, CopyLimits::DEFAULT)
}

fn move_fresh_tree_with(
    src: &Path,
    dst: &Path,
    what: &str,
    rename: impl Fn(&Path, &Path) -> std::io::Result<()>,
    limits: CopyLimits,
) -> Result<(), String> {
    match rename(src, dst) {
        Ok(()) => Ok(()),
        Err(e) if crate::paths::is_cross_device(&e) => {
            // `dst` was free, so what is there after a failed copy (a bound
            // hit, a read error) is our half-made tree; the source stays.
            if let Err(error) = copy_tree_core_with(src, dst, true, limits) {
                let _ = fs::remove_dir_all(dst);
                return Err(error);
            }
            fs::remove_dir_all(src).map_err(|e| e.to_string())
        }
        Err(e) => Err(format!("could not move {what}: {e}")),
    }
}

/// The ONE recursive tree-copy core behind both copiers ([`move_tree`]'s
/// cross-device fallback and [`copy_dir_all`]).
///
/// `keep_git` says whose copy this is: an archive/restore/mirror **move**
/// carries `.git` verbatim — the tree *is* the project, history included —
/// while the duplicate/import path leaves git's administrative state behind
/// (and skips any directory holding a `.git` of either kind, see
/// [`copy_dir_all`]'s doc for why the *file* form matters).
///
/// Symlinks are **recreated as links, never followed**. Following them
/// (`fs::copy` on the link path, as both copiers used to) has two failure
/// modes: a *dangling* link — a stale venv/node `bin` pointer is the ordinary
/// case — errored out a cross-device `archive_project` halfway through the
/// move, and a link to a large tree silently duplicated it. A dangling link is
/// therefore fine here: the link itself is copied, pointing at the same target.
///
/// Gap 83: the tree is one an agent may have written to, so the walk takes
/// each entry's type from the directory entry (an `lstat`, never a followed
/// link) and copies only regular files, read from a handle opened
/// `O_NOFOLLOW | O_NONBLOCK` and checked regular on that handle
/// ([`home_io::open_regular`]) — a FIFO an agent planted blocks nothing, and
/// pipes, sockets and devices are skipped (they carry no data, so a move that
/// skipped one still removes its source). Entries, bytes and depth are
/// bounded like [`tree_copy`]'s; a bound hit fails the copy, and every caller
/// removes the source only after a copy that returned `Ok`.
pub(crate) fn copy_tree_core(src: &Path, dst: &Path, keep_git: bool) -> Result<(), String> {
    copy_tree_core_with(src, dst, keep_git, CopyLimits::DEFAULT)
}

/// What one [`copy_tree_core`] walk may cover.
#[derive(Debug, Clone, Copy)]
struct CopyLimits {
    entries: usize,
    bytes: u64,
    depth: usize,
}

impl CopyLimits {
    /// The user's own copy (archive, mirror move, Duplicate, the Remote →
    /// Remote-only move-out): the tree is theirs and a `target/` or
    /// `node_modules/` easily holds 200 000 entries, so there is no entry or
    /// byte cap (user decision, 2026-11-05; the caps of
    /// [`crate::services::tree_copy`] guard a tree a stranger or a remote host
    /// picks). The depth cap stays: it bounds the walk's recursion, not a size.
    const DEFAULT: CopyLimits = CopyLimits { entries: usize::MAX, bytes: u64::MAX, depth: 128 };
}

/// The running totals of one walk.
#[derive(Default)]
struct CopyTally {
    entries: usize,
    bytes: u64,
    skipped: usize,
}

fn copy_tree_core_with(
    src: &Path,
    dst: &Path,
    keep_git: bool,
    limits: CopyLimits,
) -> Result<(), String> {
    let mut tally = CopyTally::default();
    copy_dir_core(src, dst, keep_git, limits, &mut tally, 0)?;
    if tally.skipped > 0 {
        eprintln!(
            "copy_tree_core: left {} special file(s) (pipes, sockets, devices) out of {}",
            tally.skipped,
            src.display()
        );
    }
    Ok(())
}

fn copy_dir_core(
    src: &Path,
    dst: &Path,
    keep_git: bool,
    limits: CopyLimits,
    tally: &mut CopyTally,
    depth: usize,
) -> Result<(), String> {
    if depth > limits.depth {
        return Err("too large to copy: the folders are nested too deeply".to_string());
    }
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        tally.entries += 1;
        if tally.entries > limits.entries {
            return Err("too large to copy: the folder holds too many entries".to_string());
        }
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if !keep_git && entry.file_name() == ".git" {
            continue;
        }
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if file_type.is_symlink() {
            copy_symlink(&from, &to)?;
        } else if file_type.is_dir() {
            if !keep_git && fs::symlink_metadata(from.join(".git")).is_ok() {
                continue;
            }
            copy_dir_core(&from, &to, keep_git, limits, tally, depth + 1)?;
        } else if file_type.is_file() {
            copy_file_core(&from, &to, limits, tally)?;
        } else {
            tally.skipped += 1;
        }
    }
    Ok(())
}

/// Open `from` (listed as a regular file) for reading the way
/// [`crate::services::home_io::open_regular`] does — no link followed, no wait
/// on a FIFO, regular on the handle — but telling "not there to copy" from
/// "could not be read": `Ok(None)` only for a file that vanished or stopped
/// being a regular file since the directory read (a swapped-in link, pipe or
/// socket); an unreadable file (permissions, I/O) is an `Err`, so the move
/// that called never removes a source holding bytes it could not copy.
fn open_source_file(from: &Path) -> Result<Option<fs::File>, String> {
    #[cfg(unix)]
    let opened = {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(from)
    };
    #[cfg(not(unix))]
    let opened = match fs::symlink_metadata(from) {
        Ok(m) if m.is_file() => fs::File::open(from),
        Ok(_) => return Ok(None),
        Err(e) => Err(e),
    };
    match opened {
        Ok(file) => Ok(file
            .metadata()
            .map_err(|e| format!("{}: {e}", from.display()))?
            .is_file()
            .then_some(file)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        #[cfg(unix)]
        // ELOOP: a link where the file was; ENXIO: a socket or an unopened pipe.
        Err(e) if matches!(e.raw_os_error(), Some(libc::ELOOP | libc::ENXIO)) => Ok(None),
        Err(e) => Err(format!("{}: {e}", from.display())),
    }
}

/// One regular file, through a no-follow, non-blocking handle that is checked
/// regular once open. A file that stopped being regular (or vanished) between
/// the directory read and the open is skipped, like a special file. The
/// destination may be left by an interrupted earlier pass (a resumed archive),
/// so it is opened by [`create_destination`]: never through a link.
fn copy_file_core(from: &Path, to: &Path, limits: CopyLimits, tally: &mut CopyTally) -> Result<(), String> {
    use std::io::Read;
    let Some(input) = open_source_file(from)? else {
        tally.skipped += 1;
        return Ok(());
    };
    let permissions = input.metadata().ok().map(|m| m.permissions());
    let mut out = create_destination(to)?;
    let room = limits.bytes.saturating_sub(tally.bytes);
    // One byte past the room tells "exactly full" from "over".
    let copied = std::io::copy(&mut input.take(room.saturating_add(1)), &mut out)
        .map_err(|e| e.to_string())?;
    if copied > room {
        return Err("too large to copy: the copy is larger than the limit".to_string());
    }
    tally.bytes += copied;
    if let Some(permissions) = permissions {
        let _ = out.set_permissions(permissions);
    }
    Ok(())
}

/// Open the destination file of a copy for writing without following a link.
/// A new file is made with `O_EXCL | O_NOFOLLOW`; one a resumed pass left is
/// opened `O_NOFOLLOW | O_NONBLOCK`, checked regular on the handle (a FIFO
/// planted there fails instead of blocking the copy), and then emptied. A link
/// at `to` is refused: the copy fails (a move keeps its source) rather than
/// write through it or guess what it was meant to be.
fn create_destination(to: &Path) -> Result<fs::File, String> {
    let refuse = |why: &str| format!("{}: {why}", to.display());
    match fs::symlink_metadata(to) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(refuse("the destination is a link, not a file the copy may write"));
        }
        Ok(meta) if !meta.is_file() => {
            return Err(refuse("the destination is not a regular file"));
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.custom_flags(libc::O_NOFOLLOW);
            }
            return options.open(to).map_err(|e| format!("{}: {e}", to.display()));
        }
        Err(e) => return Err(refuse(&e.to_string())),
    }
    let mut options = fs::OpenOptions::new();
    options.write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(to).map_err(|e| format!("{}: {e}", to.display()))?;
    if !file.metadata().map_err(|e| format!("{}: {e}", to.display()))?.is_file() {
        return Err(refuse("the destination is not a regular file"));
    }
    file.set_len(0).map_err(|e| format!("{}: {e}", to.display()))?;
    Ok(file)
}

/// Recreate one symlink at `to`, replacing whatever an interrupted earlier copy
/// may have left there (that is what makes a resumed `archive_project` pass
/// idempotent). On Windows creating a symlink needs a privilege most users
/// lack, so a refused link degrades to copying what it resolves to — and a
/// dangling one is skipped, since it pointed at nothing to lose.
fn copy_symlink(from: &Path, to: &Path) -> Result<(), String> {
    let target = fs::read_link(from).map_err(|e| e.to_string())?;
    if fs::symlink_metadata(to).is_ok() {
        let _ = fs::remove_file(to);
    }
    #[cfg(unix)]
    return std::os::unix::fs::symlink(&target, to).map_err(|e| e.to_string());
    #[cfg(windows)]
    {
        let is_dir = fs::metadata(from).map(|m| m.is_dir()).unwrap_or(false);
        let made = if is_dir {
            std::os::windows::fs::symlink_dir(&target, to)
        } else {
            std::os::windows::fs::symlink_file(&target, to)
        };
        if made.is_err() {
            if let Ok(meta) = fs::metadata(from) {
                if meta.is_file() {
                    fs::copy(from, to).map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }
}

/// The original path if free, else a collision-safe sibling, so restoring never
/// clobbers a folder re-created since the project was archived.
fn free_target(orig: &Path) -> PathBuf {
    if !orig.exists() {
        return orig.to_path_buf();
    }
    let parent = orig.parent().unwrap_or_else(|| Path::new("."));
    let stem = orig
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("restored");
    for n in 1..1000 {
        let cand = parent.join(format!("{stem}-restored-{n}"));
        if !cand.exists() {
            return cand;
        }
    }
    parent.join(format!("{stem}-restored"))
}

/// Purge a project's time-tracking history: drop it from every day bucket of the
/// rolling summary and filter it out of the legacy append-only log if present.
/// Called only on PERMANENT deletion (archiving keeps the history).
fn purge_project_time(project_id: &str) -> Result<(), String> {
    use crate::schema::time_log;
    time_log::patch_summary(|summary| {
        for by_project in summary.days.values_mut() {
            by_project.remove(project_id);
        }
        Ok(())
    })?;
    let legacy = storage::state_dir().join(time_log::LEGACY_LOG_FILE);
    if legacy.exists() {
        let entries =
            storage::read_json::<time_log::TimeLog>(&legacy).map_err(|e| e.to_string())?;
        let kept: time_log::TimeLog = entries
            .into_iter()
            .filter(|e| e.project_id != project_id)
            .collect();
        storage::write_json_atomic(&legacy, &kept).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// Offload a blocking project-lifecycle body to a worker thread. Archiving,
// restoring, moving a mirror, creating and importing all move whole trees
// (and `archive_project` shuts a VM down inline — seconds); run synchronously
// on the main thread that froze the window — the freeze class
// `commands::git`'s off-thread note describes. The sync `*_blocking`
// bodies stay directly unit-testable (see `tests/projects_commands.rs`).

/// Move a project into the archive and drop it from `projects.json`. `archived_at`
/// is a caller-supplied ISO timestamp (the frontend stamps it). The remote host
/// tree is never touched — only local folders move.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn archive_project(project_id: String, archived_at: String, ctx: Ctx) -> Result<(), String> {
    let _yielded = yield_project_folders(&ctx, &project_id);
    app_core::rt::try_blocking("project", move || archive_project_blocking(project_id, archived_at)).await
}

pub fn archive_project_blocking(project_id: String, archived_at: String) -> Result<(), String> {
    validate_project_id(&project_id)?;

    let entry = crate::services::remote::project_entry(&project_id)?;
    let remote = entry_is_remote(&entry);
    let sandbox = entry.extra.get("sandbox").cloned();

    let dest = paths::archive_root().join(&project_id);
    // The manifest is written LAST, so its presence is what "already archived"
    // means. A dest without one is a previous attempt that failed partway
    // (e.g. a cross-device move erroring mid-copy): resume into it — move_tree
    // no-ops for trees already moved and re-copies over any partial copy —
    // rather than refusing with no path forward (the project is still
    // registered, its folders half here, and retry used to be blocked).
    if dest.join("entry.json").exists() {
        return Err(format!(
            "an archived project with id '{project_id}' already exists"
        ));
    }
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    // Move the LOCAL folders. Remote host tree is intentionally left in place.
    if remote {
        move_tree(&remote_project_state_dir(&project_id), &dest.join("state"))?;
        if let Some(mirror) = entry_mirror(&entry) {
            move_tree(Path::new(&mirror), &dest.join("mirror"))?;
        }
        // A VM project's "host tree" is its overlay disk in the local VM state
        // dir — for a mirrorless VM project that overlay IS the working tree,
        // so it archives with the project (and deletes with the archive; the
        // confirm dialog names that). Shut the VM down first.
        let vm_state = crate::services::vm::vm_dir(&project_id);
        if vm_state.exists() {
            crate::services::vm::shutdown(&project_id);
            move_tree(&vm_state, &dest.join("vm"))?;
        }
    } else if let Some(dir) = entry_directory(&entry) {
        move_tree(Path::new(&dir), &dest.join("dir"))?;
    }

    let manifest = ArchiveManifest {
        entry,
        archived_at,
        remote,
        kept_at: None,
    };
    storage::write_json(&dest.join("entry.json"), &manifest).map_err(|e| e.to_string())?;

    patch_projects_list(|list| {
        let before = list.len();
        list.retain(|project| project.id != project_id);
        if list.len() == before {
            return Err(format!("project '{project_id}' not found"));
        }
        Ok(())
    })?;
    // The folder moved into the archive; its checkpoints name the old place.
    crate::services::checkpoints::purge_project(&project_id);
    crate::services::sandbox::forget_project_image(&project_id, sandbox.as_ref());
    Ok(())
}

/// Remove a project from Tabtivity and leave its folder exactly where it is.
///
/// The counterpart of `archive_project` for when the *files* are fine and only
/// Tabtivity's view of them is wrong — an import that went sideways, a folder
/// registered under the wrong name, a tree that should be imported again from
/// scratch. Nothing inside the project folder is touched: not `project.json`,
/// not the scaffold (`PROJECT.md`, `AGENTS.md`, `.claude/settings.json`,
/// `.gitignore` — the scaffold only writes those when absent, so any of them may
/// be the user's own), not `.tabtivity/`, and certainly nothing the user put there
/// themselves (a `README.md`). A remote project's mirror is user files
/// and stays too. What goes is Tabtivity's own state *about* the project, all of it
/// keyed by the id and all of it outside the tree: the `projects.json` entry,
/// `<state_dir>/sessions/<id>/` (tab layout, `open_apps`, host-bound markers),
/// `<state_dir>/live_sessions/<id>/` (agent resume records), the time-tracking
/// history, and for a remote project the local per-project state dir (which
/// holds only its `project.json`). A later re-import gets a fresh id, so none of
/// that would ever be read again — and the duplicate gate it has to pass looks
/// at the registry, not the folder.
///
/// A VM project is refused: its overlay disk lives in Tabtivity's state dir and
/// *is* the working tree, so "keep the files" has nothing to keep — that one
/// goes through the archive, which moves the disk with it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn forget_project(project_id: String) -> Result<(), String> {
    app_core::rt::try_blocking("project", move || forget_project_blocking(project_id)).await
}

pub fn forget_project_blocking(project_id: String) -> Result<(), String> {
    validate_project_id(&project_id)?;
    let entry = crate::services::remote::project_entry(&project_id)?;
    if entry_is_vm(&entry) {
        return Err(concat!("A VM project's disk lives in ", crate::app_name!(), "'s state, so there is no folder to \
                    keep — use \"Delete project…\", which archives the disk with it.")
            .into());
    }
    let remote = entry_is_remote(&entry);

    // Unregister FIRST. Once the entry is gone the project can no longer be
    // activated, so a purge failing partway leaves at worst an orphaned state
    // dir (inert: nothing reads it without a registry entry) — never a
    // registered project with half its state missing.
    patch_projects_list(|list| {
        let before = list.len();
        list.retain(|project| project.id != project_id);
        if list.len() == before {
            return Err(format!("project '{project_id}' not found"));
        }
        Ok(())
    })?;

    // The image built for it is of no use without the project.
    crate::services::sandbox::forget_project_image(&project_id, entry.extra.get("sandbox"));
    forget_project_state(&project_id, remote)
}

/// The state-dir half of `forget_project`: every directory Tabtivity keeps *about*
/// a project, keyed by its id — all under the state dir, never under the tree.
pub(crate) fn forget_project_state(project_id: &str, remote: bool) -> Result<(), String> {
    let mut dirs = vec![
        storage::project_session_dir(project_id),
        crate::services::agent_session::project_live_sessions_dir(project_id),
        // The project's Tabtivity-owned agent home: its agents' config,
        // transcripts and session stores go with it (`services::agent_home`).
        crate::services::agent_home::scope_home(Some(project_id)),
    ];
    if remote {
        dirs.push(remote_project_state_dir(project_id));
    }
    remove_dirs_if_present(&dirs)?;
    // Its per-turn checkpoints (`services::checkpoints`).
    crate::services::checkpoints::purge_project(project_id);
    purge_project_time(project_id)
}

/// Remove each directory that exists; one that isn't there is not an error
/// (a project that never opened a tab has no session dir). The first failure
/// stops the sweep and is reported with its path.
fn remove_dirs_if_present(dirs: &[PathBuf]) -> Result<(), String> {
    for dir in dirs {
        if dir.exists() {
            fs::remove_dir_all(dir)
                .map_err(|e| format!("could not remove '{}': {e}", dir.display()))?;
        }
    }
    Ok(())
}

/// List archived projects (newest first) for the Settings panel.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn list_archived_projects() -> Result<Vec<ArchivedProject>, String> {
    let root = paths::archive_root();
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(&root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        if let Ok(m) = storage::read_json::<ArchiveManifest>(&entry.path().join("entry.json")) {
            out.push(ArchivedProject {
                id: m.entry.id.clone(),
                name: m.entry.name.clone(),
                due: m.is_due(chrono::Utc::now()),
                archived_at: m.archived_at,
                remote: m.remote,
            });
        }
    }
    // Newest first; the stamp is an ISO string so a lexical sort is chronological.
    out.sort_by(|a, b| b.archived_at.cmp(&a.archived_at));
    Ok(out)
}

/// Restore an archived project: move its folders back (collision-safe) and
/// re-register it in `projects.json` as `inactive`. Returns the restored entry.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn restore_archived_project(project_id: String) -> Result<ProjectEntry, String> {
    app_core::rt::try_blocking("project", move || restore_archived_project_blocking(project_id)).await
}

pub fn restore_archived_project_blocking(project_id: String) -> Result<ProjectEntry, String> {
    validate_project_id(&project_id)?;
    // Validate the registry before moving anything out of the archive. A
    // corrupt existing file must fail closed without leaving a half-restored
    // project tree behind.
    let _ = read_projects_list()?;

    let dest = paths::archive_root().join(&project_id);
    let manifest: ArchiveManifest =
        storage::read_json(&dest.join("entry.json")).map_err(|e| e.to_string())?;
    let mut entry = manifest.entry;

    if manifest.remote {
        // The state dir is keyed by id and was moved out on archive, so its
        // original path is free again.
        let state_dst = remote_project_state_dir(&project_id);
        move_tree(&dest.join("state"), &state_dst)?;
        entry.local_file = state_dst.join("project.json").to_string_lossy().to_string();
        entry.extra.insert(
            "directory".to_string(),
            Value::String(state_dst.to_string_lossy().to_string()),
        );
        let mirror_src = dest.join("mirror");
        if mirror_src.exists() {
            if let Some(orig) = entry_mirror(&entry) {
                let target = free_target(Path::new(&orig));
                move_tree(&mirror_src, &target)?;
                entry.extra.insert(
                    "mirror".to_string(),
                    Value::String(target.to_string_lossy().to_string()),
                );
            }
        }
        // A VM project's overlay/state dir moves back where the boot expects
        // it (keyed by id, so the original path is free again).
        let vm_src = dest.join("vm");
        if vm_src.exists() {
            move_tree(&vm_src, &crate::services::vm::vm_dir(&project_id))?;
        }
    } else if let Some(dir) = entry_directory(&entry) {
        let target = free_target(Path::new(&dir));
        move_tree(&dest.join("dir"), &target)?;
        entry.extra.insert(
            "directory".to_string(),
            Value::String(target.to_string_lossy().to_string()),
        );
        entry.local_file = target.join("project.json").to_string_lossy().to_string();
    }

    entry.status = "inactive".to_string();

    entry = patch_projects_list(|list| {
        entry.position = next_position(list);
        list.retain(|p| p.id != entry.id); // guard against a stale duplicate
        list.push(entry.clone());
        Ok(entry.clone())
    })?;

    fs::remove_dir_all(&dest).map_err(|e| e.to_string())?;
    Ok(entry)
}

/// One local branch of an archived mirror carrying commits the host baseline
/// does not contain.
#[derive(Debug, Clone, Serialize)]
pub struct UnsyncedBranch {
    pub name: String,
    pub count: usize,
}

/// Whether permanently deleting an archived remote project's mirror would discard
/// local-only history. Computed purely from the archived files — no host contact,
/// so it works while the host is offline.
#[derive(Debug, Clone, Serialize)]
pub struct UnsyncedReport {
    /// Total commits reachable from the mirror's local branches but not from the
    /// host baseline (last-synced tips). 0 means nothing would be lost.
    pub total: usize,
    /// Per-branch breakdown (only branches with a non-zero count).
    pub branches: Vec<UnsyncedBranch>,
    /// True when a host baseline existed to compare against (a recorded
    /// `remote_head` or any `refs/tabtivity/{incoming,backup}` ref). When false the
    /// count is every local commit and should be framed as "could not verify".
    pub verified: bool,
}

/// Run `git <args>` in `dir`, returning trimmed stdout (empty string on failure).
/// Hookless: it inspects a mirror in the background.
fn git_in(dir: &Path, args: &[&str]) -> String {
    crate::commands::git::stdout(None, dir, args).unwrap_or_default()
}

/// Inspect an archived remote project's mirror for commits that were never synced
/// to its host, so the UI can warn before an irreversible permanent delete.
/// Non-remote projects (and those without a mirror repo) report nothing to lose.
///
/// It forks 3 + one `rev-list --count` per branch against the mirror, which as
/// a plain command stalled the window while the archive list's delete warning
/// loaded, so the body runs on the blocking pool. (`tauri::command(async)` on
/// the sync fn, as it was, only moved it onto an async-runtime worker: Tauri
/// polls the body inside a spawned future, so the forks pinned that worker.)
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn archived_mirror_unsynced(project_id: String) -> Result<UnsyncedReport, String> {
    app_core::rt::try_blocking("project", move || archived_mirror_unsynced_blocking(project_id)).await
}

fn archived_mirror_unsynced_blocking(project_id: String) -> Result<UnsyncedReport, String> {
    validate_project_id(&project_id)?;
    let none = UnsyncedReport {
        total: 0,
        branches: vec![],
        verified: true,
    };

    let dest = paths::archive_root().join(&project_id);
    let manifest: ArchiveManifest = match storage::read_json(&dest.join("entry.json")) {
        Ok(m) => m,
        Err(_) => return Ok(none),
    };
    // Only remote projects keep a paired mirror; local projects hold no host-only
    // relationship, so there is nothing that "wasn't synced".
    if !manifest.remote {
        return Ok(none);
    }
    Ok(mirror_unsynced(&dest.join("mirror"), &dest.join("state")))
}

/// [`archived_mirror_unsynced`] for a mirror and its project's state dir,
/// wherever they are.
fn mirror_unsynced(mirror: &Path, state_dir: &Path) -> UnsyncedReport {
    if !mirror.join(".git").exists() {
        return UnsyncedReport { total: 0, branches: vec![], verified: true };
    }

    // Build the host baseline: refs whose history we know reached (or came from)
    // the host. `refs/tabtivity/incoming/*` are the host's tips at the last fetch,
    // `refs/tabtivity/backup/*` are safety snapshots, and the recorded `remote_head`
    // is the last-observed host HEAD.
    let mut negatives: Vec<String> = vec![
        format!("--glob={}", crate::brand::GIT_REF_INCOMING),
        format!("--glob={}", crate::brand::GIT_REF_BACKUP),
    ];
    let mut have_baseline = !git_in(
        mirror,
        &["for-each-ref", crate::brand::GIT_REF_INCOMING, crate::brand::GIT_REF_BACKUP],
    )
    .is_empty();
    // Until the mirror's refs have moved to the current namespace
    // (`brand_migration::project`, at the next open), they still count from
    // the old one. Nothing is added while the name is unchanged.
    let pair = crate::brand::PAIR;
    for name in [crate::brand::Name::GIT_REF_INCOMING, crate::brand::Name::GIT_REF_BACKUP] {
        if let Some(old) = pair.legacy(name) {
            if !git_in(mirror, &["for-each-ref", &old]).is_empty() {
                crate::brand::legacy_hit("git-refs");
                have_baseline = true;
                negatives.push(format!("--glob={old}"));
            }
        }
    }
    if let Ok(state) = storage::read_json::<crate::services::git_peer::GitPeerState>(
        &state_dir.join("git_peer.json"),
    ) {
        if let Some(sha) = remote_head_sha(&state) {
            // Only include a sha the mirror actually has, else rev-list errors out.
            if !git_in(
                mirror,
                &[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    &format!("{sha}^{{commit}}"),
                ],
            )
            .is_empty()
            {
                negatives.push(sha);
                have_baseline = true;
            }
        }
    }

    // Per-branch: commits on this branch not reachable from the baseline.
    let mut branches = Vec::new();
    let mut total = 0usize;
    let heads = git_in(
        mirror,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
    );
    for branch in heads.lines().map(str::trim).filter(|b| !b.is_empty()) {
        let mut args: Vec<&str> = vec!["rev-list", "--count", branch, "--not"];
        let neg_refs: Vec<&str> = negatives.iter().map(String::as_str).collect();
        args.extend_from_slice(&neg_refs);
        let count: usize = git_in(mirror, &args).parse().unwrap_or(0);
        if count > 0 {
            total += count;
            branches.push(UnsyncedBranch {
                name: branch.to_string(),
                count,
            });
        }
    }

    UnsyncedReport {
        total,
        branches,
        verified: have_baseline,
    }
}

/// The sha of a persisted `remote_head`, if it names a concrete commit.
fn remote_head_sha(state: &crate::services::git_peer::GitPeerState) -> Option<String> {
    use crate::services::git_peer::HeadRef;
    match state.remote_head.as_ref()? {
        HeadRef::Branch { sha, .. } | HeadRef::Detached { sha } => Some(sha.clone()),
        HeadRef::Unborn => None,
    }
}

/// Permanently delete an archived project: remove its archive folder and purge
/// its time-tracking history. Irreversible. A whole tree goes, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_archived_project(project_id: String) -> Result<(), String> {
    app_core::rt::try_blocking("project", move || delete_archived_project_blocking(project_id)).await
}

pub fn delete_archived_project_blocking(project_id: String) -> Result<(), String> {
    validate_project_id(&project_id)?;
    let dest = paths::archive_root().join(&project_id);
    // Read before the folder goes: it says whether an image was built.
    let manifest = storage::read_json::<ArchiveManifest>(&dest.join("entry.json")).ok();
    if dest.exists() {
        fs::remove_dir_all(&dest).map_err(|e| e.to_string())?;
    }
    crate::services::agent_home::delete_scope_home(&project_id).map_err(|e| e.to_string())?;
    purge_project_time(&project_id)?;
    if let Some(m) = manifest {
        crate::services::sandbox::forget_project_image(&project_id, m.entry.extra.get("sandbox"));
    }
    Ok(())
}

/// Delete an archived project the popup listed, if it is still due. `false`
/// (nothing deleted) when it was restored, kept or archived anew since the list
/// was read, or is registered again: the answer was about what the popup showed.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_due_archived_project(project_id: String) -> Result<bool, String> {
    app_core::rt::try_blocking("project", move || delete_due_archived_project_blocking(project_id)).await
}

pub fn delete_due_archived_project_blocking(project_id: String) -> Result<bool, String> {
    validate_project_id(&project_id)?;
    let path = paths::archive_root().join(&project_id).join("entry.json");
    if !path.exists() {
        return Ok(false);
    }
    let manifest: ArchiveManifest = storage::read_json(&path).map_err(|e| e.to_string())?;
    if manifest.entry.id != project_id || !manifest.is_due(chrono::Utc::now()) {
        return Ok(false);
    }
    if read_projects_list()?.iter().any(|p| p.id == project_id) {
        return Ok(false);
    }
    delete_archived_project_blocking(project_id)?;
    Ok(true)
}

/// Keep an archived project for another [`ARCHIVE_KEEP_DAYS`] days.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn keep_archived_project(project_id: String) -> Result<(), String> {
    app_core::rt::try_blocking("project", move || keep_archived_project_blocking(project_id)).await
}

pub fn keep_archived_project_blocking(project_id: String) -> Result<(), String> {
    validate_project_id(&project_id)?;
    let path = paths::archive_root().join(&project_id).join("entry.json");
    if !path.exists() {
        return Ok(());
    }
    let current: ArchiveManifest = storage::read_json(&path).map_err(|e| e.to_string())?;
    // Owner-only, as `write_json` wrote it: the entry names hosts and logins.
    storage::patch_private_json(&path, current, |m| {
        m.kept_at = Some(storage::iso_now());
        Ok(())
    })
}

/// Permanently delete every archived project (Settings "Clear archive").
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn clear_archive() -> Result<(), String> {
    app_core::rt::try_blocking("project", || {
        for archived in list_archived_projects()? {
            delete_archived_project_blocking(archived.id)?;
        }
        Ok(())
    })
    .await
}

/// Update a project's description in both `projects.json` (the pill list) and
/// the project's own `project.json`, keeping the two in sync. An empty/blank
/// description clears the field. Returns the cleaned description (or null).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_description(
    project_id: String,
    description: Option<String>,
) -> Result<Option<String>, String> {
    let cleaned = clean_description(description);

    patch_project_entry_mirrored(
        &project_id,
        |entry| {
            match &cleaned {
                Some(d) => {
                    entry
                        .extra
                        .insert("description".to_string(), Value::String(d.clone()));
                }
                None => {
                    entry.extra.remove("description");
                }
            }
            Ok(())
        },
        |project, ()| project.description = cleaned.clone(),
    )?;

    Ok(cleaned)
}

/// Rename a project: update its display `name` in both `projects.json` (the
/// pill list) and the project's own `project.json`, keeping the two in sync.
/// The on-disk `directory` is left untouched — only the human-facing name
/// changes. A blank name is rejected. Returns the cleaned (trimmed) name.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_name(project_id: String, name: String) -> Result<String, String> {
    let cleaned = name.trim().to_string();
    if cleaned.is_empty() {
        return Err("project name cannot be empty".to_string());
    }

    patch_project_entry_mirrored(
        &project_id,
        |entry| {
            entry.name = cleaned.clone();
            Ok(())
        },
        |project, ()| project.name = cleaned.clone(),
    )?;

    Ok(cleaned)
}

// ── Project folder rename ─────────────────────────────────────────────────

/// What renaming a local project's folder to a new leaf name — or moving it to
/// another parent folder ("Move project…") — would do, checked without
/// touching anything. The rename dialog shows it live; the move asks it before
/// confirming; the rename itself re-plans and refuses anything but `ok`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDirRenamePlan {
    pub current_dir: String,
    /// `<parent>/<leaf>`, the parent being the one asked for or else
    /// `current_dir`'s own; empty when the leaf or the parent is unusable.
    pub target_dir: String,
    pub leaf: String,
    /// Machine token the frontend words: `ok`, `same` (already that name),
    /// `exists` (something is already there — never overwritten or merged),
    /// `registered` (another project claims that path), `nested` (another
    /// project lives inside this folder and would lose its path), `invalid`
    /// (not a usable folder name), `missing` (the folder is not on disk, or is a
    /// link), `unsupported` (remote or VM — no local folder to own),
    /// `noParent` (the destination is not an existing absolute folder),
    /// `inside` (the destination lies inside the project's own folder).
    pub status: String,
}

/// A single folder name that is valid on every OS Tabtivity ships to: no
/// separators, no `.`/`..`, none of Windows' reserved characters, no trailing
/// dot or space, no control characters.
fn is_valid_folder_leaf(leaf: &str) -> bool {
    !leaf.is_empty()
        && leaf.len() <= 255
        && leaf != "."
        && leaf != ".."
        && !leaf.ends_with('.')
        && !leaf.ends_with(' ')
        && !leaf
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*'))
}

/// Whether two paths are the same directory entry — true for a case-only
/// rename on a case-insensitive filesystem, where the "new" name already
/// resolves to the folder being renamed.
fn is_same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
            (Ok(x), Ok(y)) => x.dev() == y.dev() && x.ino() == y.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (a, b);
        false
    }
}

/// Plan renaming `project_id`'s folder to `leaf` (trimmed) within `parent_dir`
/// — its current parent when `None` or blank, so a rename and a move are one
/// verb. Pure over the registry snapshot plus `stat`s; `is_remote` comes from
/// `services::remote` so remoteness is never inferred here.
fn plan_dir_rename(
    list: &ProjectsList,
    project_id: &str,
    is_remote: bool,
    leaf: &str,
    parent_dir: Option<&str>,
) -> Result<ProjectDirRenamePlan, String> {
    let entry = list
        .iter()
        .find(|e| e.id == project_id)
        .ok_or_else(|| format!("project '{project_id}' not found"))?;
    let leaf = leaf.trim().to_string();
    let current = entry_directory(entry)
        .map(|d| d.trim().trim_end_matches(['/', '\\']).to_string())
        .unwrap_or_default();
    let plan = |target_dir: String, status: &str| ProjectDirRenamePlan {
        current_dir: current.clone(),
        target_dir,
        leaf: leaf.clone(),
        status: status.to_string(),
    };
    let is_vm = entry
        .extra
        .get("vm")
        .and_then(|v| v.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if is_remote || is_vm || current.is_empty() {
        return Ok(plan(String::new(), "unsupported"));
    }
    let old = PathBuf::from(&current);
    let Some(own_parent) = old.parent().filter(|p| !p.as_os_str().is_empty()) else {
        return Ok(plan(String::new(), "unsupported"));
    };
    // A link is renamed as the link, leaving the real folder where it was —
    // not what "rename the project folder" means.
    if !fs::symlink_metadata(&old).is_ok_and(|m| m.is_dir()) {
        return Ok(plan(String::new(), "missing"));
    }
    if !is_valid_folder_leaf(&leaf) {
        return Ok(plan(String::new(), "invalid"));
    }
    let asked_parent = parent_dir.map(str::trim).filter(|p| !p.is_empty()).map(PathBuf::from);
    let parent = asked_parent.as_deref().unwrap_or(own_parent);
    // The destination is the user's pick and may be a link to a folder: it is
    // followed, but must already be a folder (nothing is created on the way).
    if !parent.is_absolute() || !fs::metadata(parent).is_ok_and(|m| m.is_dir()) {
        return Ok(plan(String::new(), "noParent"));
    }
    let real = |p: &Path| fs::canonicalize(p).ok();
    let (old_real, parent_real) = (real(&old), real(parent));
    // Into its own tree: `rename(2)` refuses it and a copy would never end.
    if parent_real.as_ref().zip(old_real.as_ref()).is_some_and(|(p, o)| p.starts_with(o)) {
        return Ok(plan(String::new(), "inside"));
    }
    let target = parent.join(&leaf);
    let target_str = target.to_string_lossy().to_string();
    let same_parent = asked_parent.is_none() || (parent_real.is_some() && parent_real == real(own_parent));
    if same_parent && old.file_name().is_some_and(|n| n == leaf.as_str()) {
        return Ok(plan(target_str, "same"));
    }
    // `symlink_metadata`, so a dangling link or a stray file counts as taken.
    if fs::symlink_metadata(&target).is_ok() && !is_same_file(&old, &target) {
        return Ok(plan(target_str, "exists"));
    }
    if find_project_conflict(list, &ProjectSite::Local { dir: &target_str }, Some(project_id))
        .is_some()
    {
        return Ok(plan(target_str, "registered"));
    }
    let old_key = local_dir_key(&current);
    let under_old = |p: &str| {
        let key = local_dir_key(p);
        key.strip_prefix(&old_key)
            .is_some_and(|rest| rest.starts_with('/') || rest.starts_with('\\'))
    };
    let nested = list.iter().filter(|e| e.id != project_id).any(|e| {
        entry_directory(e).is_some_and(|d| under_old(&d))
            || entry_mirror(e).is_some_and(|m| under_old(&m))
    });
    if nested {
        return Ok(plan(target_str, "nested"));
    }
    Ok(plan(target_str, "ok"))
}

/// Check what renaming a local project's folder to `leaf` would do (see
/// [`ProjectDirRenamePlan`]). Read-only; backs the rename dialog's live line.
/// It stats the project's folder and its siblings, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn plan_project_dir_rename(
    project_id: String,
    leaf: String,
    parent_dir: Option<String>,
) -> Result<ProjectDirRenamePlan, String> {
    app_core::rt::try_blocking("project", move || {
        plan_project_dir_rename_blocking(project_id, leaf, parent_dir)
    })
    .await
}

fn plan_project_dir_rename_blocking(
    project_id: String,
    leaf: String,
    parent_dir: Option<String>,
) -> Result<ProjectDirRenamePlan, String> {
    let list = read_projects_list()?;
    let is_remote = crate::services::remote::remote_target_for(&project_id).is_some();
    plan_dir_rename(&list, &project_id, is_remote, &leaf, parent_dir.as_deref())
}

/// Rename `old` to `new` without ever replacing or merging into something at
/// `new`. On Unix the free name is claimed first with an exclusive `mkdir`, and
/// `rename(2)` then atomically swaps our own empty placeholder for the folder —
/// so a folder that appears at `new` between the check and the move makes
/// `mkdir` fail instead of being overwritten (plain `rename` would silently
/// replace an empty directory). Windows' move never replaces a directory.
///
/// A move to another drive or filesystem cannot be a rename: the tree is
/// copied into the claimed name (`.git` and links kept, as every move here
/// does) and the old folder removed only once the copy is whole. A failed copy
/// removes the half-made tree and leaves the old folder as it was. A failure
/// to remove the old folder after a whole copy is logged, not undone — the new
/// folder is the project from then on, and nothing is lost.
fn rename_dir_no_replace(old: &Path, new: &Path) -> Result<(), String> {
    rename_dir_no_replace_with(old, new, crate::paths::rename_settled)
}

fn rename_dir_no_replace_with(
    old: &Path,
    new: &Path,
    rename: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> Result<(), String> {
    if is_same_file(old, new) {
        // Case-only change on a case-insensitive filesystem: same entry.
        return rename(old, new).map_err(|e| e.to_string());
    }
    #[cfg(unix)]
    fs::create_dir(new).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => {
            format!("{} already exists; nothing was renamed", new.display())
        }
        _ => e.to_string(),
    })?;
    #[cfg(not(unix))]
    if fs::symlink_metadata(new).is_ok() {
        return Err(format!("{} already exists; nothing was renamed", new.display()));
    }
    match rename(old, new) {
        Ok(()) => Ok(()),
        Err(e) if crate::paths::is_cross_device(&e) => {
            // `new` is ours (the placeholder, or a name that was free).
            if let Err(error) = copy_tree_core(old, new, true) {
                let _ = fs::remove_dir_all(new);
                return Err(error);
            }
            if let Err(e) = fs::remove_dir_all(old) {
                eprintln!("project folder moved, but {} was not fully removed: {e}", old.display());
            }
            Ok(())
        }
        Err(e) => {
            // Only ever removes the placeholder while it is still empty.
            #[cfg(unix)]
            let _ = fs::remove_dir(new);
            Err(e.to_string())
        }
    }
}

/// Rename a **closed** local project's folder to `<parent>/<leaf>` — the same
/// parent unless `parent_dir` names another (the pill's "Move project…"), then
/// re-point everything Tabtivity stores under the old path: the registry entry
/// (`directory`, `local_file`, a pinned venv interpreter…), the moved
/// `project.json`, the saved tab layouts and agent homes of the project and of
/// each box holding it (whose tabs the frontend closed first), and the boxes'
/// member links. Refuses anything the plan does not
/// call `ok`, and refuses an open project — its shells and agents hold the old
/// path and would write back into a folder that no longer exists. Linked git
/// worktrees are re-pointed (`worktree_links`). Returns the new entry.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn rename_project_dir(
    project_id: String,
    leaf: String,
    parent_dir: Option<String>,
    ctx: Ctx,
) -> Result<ProjectEntry, String> {
    let _yielded = yield_project_folders(&ctx, &project_id);
    app_core::rt::try_blocking("project", move || {
        rename_project_dir_blocking(&project_id, &leaf, parent_dir.as_deref())
    })
    .await
}

fn rename_project_dir_blocking(
    project_id: &str,
    leaf: &str,
    parent_dir: Option<&str>,
) -> Result<ProjectEntry, String> {
    let list = read_projects_list()?;
    let is_remote = crate::services::remote::remote_target_for(project_id).is_some();
    let plan = plan_dir_rename(&list, project_id, is_remote, leaf, parent_dir)?;
    if plan.status != "ok" {
        return Err(format!("The project folder can't be renamed ({}).", plan.status));
    }
    let is_closed = |e: &ProjectEntry| e.status == "inactive";
    if !list.iter().any(|e| e.id == project_id && is_closed(e)) {
        return Err("Close the project before renaming its folder.".to_string());
    }
    let old = PathBuf::from(&plan.current_dir);
    let new = PathBuf::from(&plan.target_dir);
    rename_dir_no_replace(&old, &new)?;

    let (old_s, new_s) = (plan.current_dir.as_str(), plan.target_dir.as_str());
    let patched = patch_project_entry(project_id, |entry| {
        if !is_closed(entry) {
            return Err("The project was reopened while its folder was renamed.".to_string());
        }
        let mut value = serde_json::to_value(&*entry).map_err(|e| e.to_string())?;
        storage::rewrite_path_prefix(&mut value, old_s, new_s);
        *entry = serde_json::from_value(value).map_err(|e| e.to_string())?;
        Ok(entry.clone())
    });
    let updated = match patched {
        Ok(entry) => entry,
        Err(e) => {
            // Nothing points at the new name yet: put the folder back (a
            // copy back, when it crossed drives).
            return match rename_dir_no_replace(&new, &old) {
                Ok(()) => Err(e),
                Err(back) => Err(format!(
                    "{e} — and the folder could not be moved back from {} ({back})",
                    new.display()
                )),
            };
        }
    };

    // The registry is the source of truth; the rest is best effort, reported.
    let project_file = PathBuf::from(&updated.local_file);
    if fs::symlink_metadata(&project_file).is_ok() {
        let rewritten = storage::read_tree_json::<Value>(&project_file)
            .and_then(|v| v.ok_or_else(|| "project.json vanished".to_string()))
            .and_then(|mut v| {
                if storage::rewrite_path_prefix(&mut v, old_s, new_s) {
                    storage::write_json_atomic(&project_file, &v).map_err(|e| e.to_string())
                } else {
                    Ok(())
                }
            });
        if let Err(e) = rewritten {
            eprintln!("rename_project_dir: project.json not updated: {e}");
        }
    }
    // The project's own tabs, and those of each box holding it: a box tab may
    // work in the project's folder (the frontend closed those boxes first).
    let box_scopes = crate::commands::boxes::box_scopes_with_member(project_id);
    let scopes: Vec<&str> =
        std::iter::once(project_id).chain(box_scopes.iter().map(String::as_str)).collect();
    for scope in &scopes {
        if let Err(e) = crate::services::terminal_service::rewrite_session_paths(scope, old_s, new_s) {
            eprintln!("rename_project_dir: saved tab layout of {scope} not updated: {e}");
        }
        if let Err(e) = crate::services::tab_archive::rewrite_paths(scope, old_s, new_s) {
            eprintln!("rename_project_dir: tab archive of {scope} not updated: {e}");
        }
    }
    // Every CLI files or names its conversations by the folder: re-pointed in
    // the project's and its boxes' agent homes, so they resume from the new one.
    let carried = crate::services::agent_history::repoint_project(&scopes, old_s, new_s);
    for problem in &carried.failed {
        eprintln!("rename_project_dir: agent conversation not carried: {problem}");
    }
    if new.join(".git").exists() {
        for left in repair_moved_worktrees(&new, old_s) {
            eprintln!("rename_project_dir: {left}");
        }
    }
    // A box's folder links to its members by path.
    crate::commands::boxes::refresh_boxes_with_member(project_id);
    Ok(updated)
}

/// Re-point a repo's linked worktrees after its folder moved from `old` to
/// `repo`, and say which were left alone. Never `git worktree repair`, which
/// writes into any folder the project's `.git` names (`worktree_links`).
fn repair_moved_worktrees(repo: &Path, old: &str) -> Vec<String> {
    use crate::services::worktree_links;
    match worktree_links::git_common_dir(repo) {
        Some(common) => worktree_links::relink_moved(&common, Path::new(old), repo).left,
        None => vec!["the repository could not be read".to_string()],
    }
}

/// Whether a currently-detected repo source still needs a user decision:
/// either nothing is configured yet, or what *is* configured textually
/// matches the detected value (so it was very likely adopted from an earlier
/// detection) but its hash has moved — the Dockerfile changed underneath an
/// approval that no longer describes what would actually build. A `dockerfile`/
/// `image` set to something detection would *not* produce is always a
/// deliberate manual choice (the knobs dialog, `set_project_sandbox_spec`) and
/// is never second-guessed here.
fn source_needs_decision(spec: &SandboxSpec, detected: &DetectedSpecSource) -> bool {
    if spec.spec_source_hash.as_deref() == Some(detected.hash.as_str()) {
        return false;
    }
    let nothing_configured = spec.dockerfile.is_none() && spec.image.is_none();
    let matches_current_assignment = match detected.kind {
        DetectedSpecKind::Dockerfile => spec.dockerfile.as_deref() == Some(detected.value.as_str()),
        DetectedSpecKind::DevcontainerImage => {
            spec.image.as_deref() == Some(detected.value.as_str())
        }
    };
    nothing_configured || matches_current_assignment
}

/// Toggle the project container for a project in both `projects.json` (so the
/// pill list / frontend can flag it without reading project.json) and the
/// project's own `project.json`. **Spec-preserving**: only `enabled` is
/// flipped — hand-tuned `image`/`memory`/`network`/… survive a disable/enable
/// round-trip (the spec stays stored with `enabled:false` rather than being
/// cleared).
///
/// **O#143**: an in-repo `Dockerfile`/devcontainer `image` is never adopted
/// silently — `docker build` runs its `RUN` steps as root with full network,
/// a strictly larger blast radius than the session container. On enable, if
/// the repo currently declares a source and [`source_needs_decision`] says it
/// hasn't been decided about yet, this returns `NeedsConfirmation` and writes
/// nothing; the frontend shows a dialog naming the risk and calls again with
/// `source_decision` carrying the *same* hash plus the user's yes/no. A hash
/// that no longer matches the live detection (the file changed between the
/// two calls, or the caller is answering a stale dialog) is refused the same
/// way — `NeedsConfirmation` again, with the current source.
///
/// The detection reads and hashes the project's Dockerfile / devcontainer
/// config, so the body runs on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn set_project_sandbox(
    project_id: String,
    enabled: bool,
    source_decision: Option<SandboxSourceDecision>,
) -> Result<SandboxToggleOutcome, String> {
    app_core::rt::try_blocking("project", move || set_project_sandbox_blocking(project_id, enabled, source_decision))
        .await
}

pub fn set_project_sandbox_blocking(
    project_id: String,
    enabled: bool,
    source_decision: Option<SandboxSourceDecision>,
) -> Result<SandboxToggleOutcome, String> {
    let entry = crate::services::remote::project_entry(&project_id)?;

    // The trust tiers are exclusive (`docs/vm_projects_plan.md`): a project
    // living inside a VM must never also enable the Docker sandbox — the
    // container's bind-mount is precisely the shared filesystem the VM tier
    // exists to not have.
    if enabled
        && entry
            .extra
            .get("vm")
            .and_then(|v| v.get("enabled"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    {
        return Err(
            "This project lives inside a VM; the VM and container tiers are exclusive.".to_string(),
        );
    }

    // A local-models-only project may have a container: its shells run there,
    // its local-model tabs host-bound in the fence, and no agent in the
    // container (`agent_privacy::CONTAINER_AGENT`).

    // Existing spec: the `projects.json` mirror in the state dir is the ONLY
    // source. There used to be a `project.json` fallback for entries predating the
    // mirror, but `project.json` lives inside the project tree — inside the
    // container's own rw mount and inside any cloned repo — so it could seed the
    // spec that decides which Dockerfile gets built as root and whether the
    // container runs with `--network host`. A pre-mirror project simply starts from
    // the default spec on its next toggle, which is trivially re-set.
    let existing: Option<SandboxSpec> = entry
        .extra
        .get("sandbox")
        .and_then(|v| serde_json::from_value(v.clone()).ok());
    let mut spec = existing.unwrap_or_default();
    spec.enabled = enabled;

    if enabled {
        if let Some(dir) = entry.directory() {
            if let Some(detected) = crate::services::sandbox::detect_spec_source(Path::new(dir)) {
                if source_needs_decision(&spec, &detected) {
                    match source_decision {
                        Some(decision) if decision.hash == detected.hash => {
                            spec.spec_source_hash = Some(detected.hash.clone());
                            if decision.adopt {
                                match detected.kind {
                                    DetectedSpecKind::Dockerfile => {
                                        spec.dockerfile = Some(detected.value.clone());
                                        spec.image = None;
                                    }
                                    DetectedSpecKind::DevcontainerImage => {
                                        spec.image = Some(detected.value.clone());
                                        spec.dockerfile = None;
                                    }
                                }
                            } else {
                                // Explicit decline: clear a stale match so the
                                // container falls back to the built-in default
                                // image rather than rebuilding the declined one.
                                match detected.kind {
                                    DetectedSpecKind::Dockerfile
                                        if spec.dockerfile.as_deref()
                                            == Some(detected.value.as_str()) =>
                                    {
                                        spec.dockerfile = None;
                                    }
                                    DetectedSpecKind::DevcontainerImage
                                        if spec.image.as_deref()
                                            == Some(detected.value.as_str()) =>
                                    {
                                        spec.image = None;
                                    }
                                    _ => {}
                                }
                            }
                        }
                        _ => {
                            return Ok(SandboxToggleOutcome::NeedsConfirmation {
                                source: detected,
                            });
                        }
                    }
                }
            }
        }
    }

    write_project_sandbox_spec(&project_id, &spec)?;
    Ok(SandboxToggleOutcome::Applied { spec })
}

/// Replace a project's container spec (the knobs dialog's save). `enabled` is
/// taken from the incoming spec verbatim; blank strings are normalized away so
/// "cleared field" and "never set" serialize identically. Returns the stored
/// spec.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_sandbox_spec(
    project_id: String,
    mut spec: SandboxSpec,
) -> Result<SandboxSpec, String> {
    let clean = |v: &mut Option<String>| {
        if v.as_deref().map(str::trim).is_none_or(str::is_empty) {
            *v = None;
        } else if let Some(s) = v.as_mut() {
            *s = s.trim().to_string();
        }
    };
    clean(&mut spec.image);
    clean(&mut spec.dockerfile);
    clean(&mut spec.memory);
    clean(&mut spec.cpus);
    clean(&mut spec.network);
    // Refuse `host` (and any non-name) here, where the user can see the error —
    // `services::sandbox::harden_opts` additionally drops an invalid network at
    // spawn, so a spec written before this check still can't remove isolation.
    if let Some(net) = spec.network.as_deref() {
        crate::services::sandbox::validate_network(net)?;
    }

    write_project_sandbox_spec(&project_id, &spec)?;
    Ok(spec)
}

/// Set (or clear) a project's override of the global `agent_remote_control`
/// setting (O#59). `None` clears the override (Claude tabs of this project go
/// back to inheriting the global setting); `Some(true)`/`Some(false)` force it
/// on/off regardless of the global value. Mirrors `set_project_python`'s
/// shape: written into both the `projects.json` entry's flattened
/// `extra["remote_control"]` (the copy `commands::terminal::pty_spawn` trusts)
/// and the project's own `project.json` (display/export only).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_remote_control(
    project_id: String,
    remote_control: Option<bool>,
) -> Result<Option<bool>, String> {
    patch_project_entry_mirrored(
        &project_id,
        |entry| {
            match remote_control {
                Some(v) => {
                    entry
                        .extra
                        .insert("remote_control".into(), serde_json::Value::Bool(v));
                }
                None => {
                    entry.extra.remove("remote_control");
                }
            }
            Ok(())
        },
        |project, ()| project.remote_control = remote_control,
    )?;
    Ok(remote_control)
}

/// Authority stays in projects.json; never copy this grant into the project tree.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_schedule_mcp(project_id: String, level: String) -> Result<(), String> {
    if !matches!(level.as_str(), "off" | "propose" | "apply") { return Err("invalid schedule MCP level".into()); }
    patch_project_entry(&project_id, |entry| {
        entry.extra.insert("schedule_mcp".into(), serde_json::Value::String(level));
        Ok(())
    })
}

/// The project's per-lane MCP switches (`services::project_lanes`): `off` is
/// the full list of lanes switched off, empty for all on. Returns the stored
/// list. Authority stays in projects.json; never copied into the tree.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_mcp_off(project_id: String, off: Vec<String>) -> Result<Vec<String>, String> {
    let off = crate::services::project_lanes::normalise(&off)?;
    patch_project_entry(&project_id, |entry| {
        crate::services::project_lanes::store(entry, &off);
        Ok(())
    })?;
    Ok(off.into_iter().map(str::to_string).collect())
}

/// The agent-push policy (`services::git_push_mcp`): level and protected
/// branches. Authority stays in projects.json; never copied into the tree.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_git_push_mcp(project_id: String, level: Option<String>, protected: Option<Vec<String>>) -> Result<crate::services::git_push_mcp::ProjectPolicy, String> {
    let level = match level.as_deref() {
        None => None,
        Some("off") => Some(crate::services::git_push_mcp::Level::Off),
        Some("propose") => Some(crate::services::git_push_mcp::Level::Propose),
        Some("apply") => Some(crate::services::git_push_mcp::Level::Apply),
        Some(_) => return Err("invalid agent push level".into()),
    };
    crate::services::git_push_mcp::set_policy(&project_id, level, protected, None)
}

/// Persist a container spec into both stores: the `projects.json` entry's
/// flattened `sandbox` (the always-local mirror the spawn path reads) and the
/// project's own `project.json` (best effort — the list is the source of truth).
fn write_project_sandbox_spec(project_id: &str, spec: &SandboxSpec) -> Result<(), String> {
    let value = serde_json::to_value(spec).map_err(|e| e.to_string())?;
    let stored = value.clone();
    patch_project_entry_mirrored(
        project_id,
        |entry| {
            entry.extra.insert("sandbox".to_string(), value);
            Ok(())
        },
        |project, ()| project.sandbox = Some(spec.clone()),
    )?;
    crate::services::sandbox::release_project_image(project_id, Some(&stored));
    Ok(())
}

/// Toggle-time container preflight: is docker installed, is the daemon up, does
/// the image exist? For a missing image the report carries the shell command
/// that provides it, so the frontend can run it in a fresh terminal tab
/// (one-click, per house convention) instead of telling the user to do it.
///
/// The three docker probes (`docker --version`, `docker info`, `docker image
/// inspect`) run on the blocking pool — `docker info` against a wedged daemon
/// hangs rather than failing, and on the main thread froze the whole window.
/// (`tauri::command(async)` on the sync fn, as it was, ran them inside a future
/// on an async-runtime worker, which such a hang pinned for good.) The probes
/// themselves stay unbounded, exactly as before; only the thread they block
/// moved. A pool that fails rejects, which both callers treat as "no advice".
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sandbox_preflight(project_id: String) -> Result<crate::services::sandbox::PreflightReport, String> {
    app_core::rt::blocking("project", move || crate::services::sandbox::preflight_report(&project_id)).await
}

/// Build a project's Dockerfile image now, changed or not (a build takes
/// minutes, so on the blocking pool).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn sandbox_rebuild_image(project_id: String) -> Result<(), String> {
    app_core::rt::try_blocking("project", move || crate::services::sandbox::rebuild_image_blocking(&project_id)).await
}

/// Set (or clear) the OpenVPN client config on a **remote** project's SSH spec,
/// mirrored into both `projects.json` (the flattened `remote` extra the frontend
/// reads) and the project's own `project.json`. This exists because a remote
/// project may be created/extended on a network that needs no VPN (so no config
/// is stored), then later reconnected from a VPN-gated network — the Connect
/// dialog attaches the config here so it's remembered for next time.
///
/// `config = Some(path)` attaches the tunnel; `None`/blank removes it. `username`
/// is stored alongside for `auth-user-pass` configs (it is not a secret); blank
/// clears it. Errors if the project isn't remote. Returns the stored config path
/// ("" when cleared).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_openvpn(
    project_id: String,
    config: Option<String>,
    username: Option<String>,
) -> Result<String, String> {
    let username = username
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty());
    let spec = config
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(|c| OpenVpnSpec {
            config: c.to_string(),
            username: username.clone(),
            extra: HashMap::new(),
        });

    patch_remote_spec(&project_id, |remote| remote.openvpn = spec.clone())?;

    Ok(spec.map(|s| s.config).unwrap_or_default())
}

/// Apply `patch` to a **remote** project's SSH spec in both places it is stored:
/// `projects.json` (the flattened `remote` extra, which is the always-local source
/// of truth `services::remote::remote_target_for` reads) and the project's own
/// `project.json` (best effort — a remote project's copy may be unreachable).
/// Errors if the project is unknown or not remote.
fn patch_remote_spec(project_id: &str, patch: impl Fn(&mut RemoteSpec)) -> Result<(), String> {
    patch_project_entry_mirrored(
        project_id,
        |entry| {
            let remote_val = entry
                .extra
                .get_mut("remote")
                .ok_or_else(|| "project is not remote".to_string())?;
            let mut remote: RemoteSpec =
                serde_json::from_value(remote_val.clone()).map_err(|e| e.to_string())?;
            patch(&mut remote);
            *remote_val = serde_json::to_value(&remote).map_err(|e| e.to_string())?;
            Ok(())
        },
        |project, ()| {
            if let Some(r) = project.remote.as_mut() {
                patch(r);
            }
        },
    )
}

/// Opt a **remote** project in/out of auto-connect (launch + activation bring the
/// SSH — and, only if the host isn't directly reachable, the VPN — up with no
/// prompt). The frontend only offers this once the connection can complete
/// silently (saved SSH password, or a host recorded as `key_auth`); the connect
/// path re-checks that itself, so a stale opt-in can never produce a prompt.
/// Returns the resulting state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_auto_connect(project_id: String, enabled: bool) -> Result<bool, String> {
    patch_remote_spec(&project_id, |remote| {
        remote.auto_connect = enabled.then_some(true);
    })?;
    Ok(enabled)
}

/// Opt a **remote** project in/out of persistent (tmux) sessions (TODO #85). The
/// feature is **default ON** for a remote project, so the field is only written
/// when the user opts *out* (`Some(false)`); turning it back on clears the field
/// (`None`) to restore the default. Returns the resulting enabled state. Applies
/// to shell/script tabs spawned after the change (each spawn reads it via the
/// frontend's per-tab `tmux_session` name).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_persist_sessions(project_id: String, enabled: bool) -> Result<bool, String> {
    patch_remote_spec(&project_id, |remote| {
        remote.persist_sessions = if enabled { None } else { Some(false) };
    })?;
    Ok(enabled)
}

/// A scope's Mobile access as `set_project_mobile_access` stored it: the
/// switch, and which paired phones it reaches (`None` = every phone, also
/// those paired later).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MobileAccessState {
    pub enabled: bool,
    pub devices: Option<Vec<String>>,
}

/// The per-phone list a `set_*_mobile_access` call stores: `None` (every
/// phone) as asked, or the asked list validated and cut to the phones paired
/// right now (`auth::scope_device_list`) — refused when nothing is left.
pub(crate) fn mobile_scope_devices(requested: Option<Vec<String>>) -> Result<Option<Vec<String>>, String> {
    let Some(requested) = requested else {
        return Ok(None);
    };
    use crate::services::mobile_control::auth;
    let paired = auth::read_paired_devices(&storage::state_dir().join("mobile-control"))?;
    auth::scope_device_list(&requested, &paired).map(Some)
}

/// Write a project entry's Mobile keys: on with its per-phone list (absent =
/// every phone), or off with both keys gone — a list never outlives the
/// switch. Every other key of the entry is left alone.
fn apply_mobile_access(project: &mut ProjectEntry, enabled: bool, devices: Option<&[String]>) {
    if !enabled {
        project.extra.remove(crate::brand::MOBILE_ACCESS_KEY);
        project.extra.remove(crate::brand::MOBILE_DEVICES_KEY);
        return;
    }
    project
        .extra
        .insert(crate::brand::MOBILE_ACCESS_KEY.into(), Value::Bool(true));
    match devices {
        Some(devices) => {
            project
                .extra
                .insert(crate::brand::MOBILE_DEVICES_KEY.into(), serde_json::json!(devices));
        }
        None => {
            project.extra.remove(crate::brand::MOBILE_DEVICES_KEY);
        }
    }
}

/// What this machine needs before any project or box can be a phone scope:
/// local terminals that outlive the window (the phone attaches to their
/// sessions), and the session backend itself (tmux; on Windows the session
/// host). The desktop asks to turn these on before it calls a switch-on
/// (`mobileSessionGate.ts`), so this refusal is the backstop.
pub(crate) fn mobile_access_prerequisites() -> Result<(), String> {
    let settings: crate::schema::Settings =
        storage::read_json(&storage::settings_path()).unwrap_or_default();
    if !settings.persist_local_sessions() {
        return Err("Enable persistent local terminal sessions before Mobile access".into());
    }
    if !crate::services::session_mux::mux().available() {
        // Windows has no tmux by design: its backend is the session host.
        return Err(if cfg!(windows) {
            "Mobile access on Windows needs the Windows session host: turn it on in Settings → Mobile".into()
        } else {
            "Mobile access requires tmux on this machine".into()
        });
    }
    Ok(())
}

/// Authoritative per-project opt-in for Tabtivity Mobile. This flag lives in the
/// state-dir `projects.json`, never only in project-writable `project.json`.
/// `devices` narrows it to some paired phones (see [`mobile_scope_devices`]);
/// omitted, every phone.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_mobile_access(
    ctx: Ctx,
    project_id: String,
    enabled: bool,
    devices: Option<Vec<String>>,
) -> Result<MobileAccessState, String> {
    if !get_projects()?.iter().any(|p| p.id == project_id) {
        return Err("project not found".into());
    }
    // No project type is refused: the switch (and its per-phone list) is the
    // whole consent; what the phone reaches of a remote, container or VM
    // project is the catalog's call (`mobile_control::discovery`).
    if enabled {
        mobile_access_prerequisites()?;
    }
    let devices = if enabled { mobile_scope_devices(devices)? } else { None };
    patch_project_entry(&project_id, |project| {
        apply_mobile_access(project, enabled, devices.as_deref());
        Ok(())
    })?;
    // A phone this leaves out loses what it scheduled or held here.
    crate::commands::agent_tasks::cancel_lost_phone_rules(&ctx, "after a project's Mobile access changed");
    Ok(MobileAccessState { enabled, devices })
}

/// The longest name a phone may give a new project, in characters.
pub const PHONE_PROJECT_NAME_MAX: usize = 80;

/// Why [`create_project_for_phone`] made nothing. [`Self::code`] is what the
/// phone's API answers with.
#[derive(Debug, PartialEq, Eq)]
pub enum PhoneProjectRefusal {
    /// Blank, longer than [`PHONE_PROJECT_NAME_MAX`], or nothing of it is
    /// left as a folder name.
    InvalidName,
    /// `<projects root>/<folder>` is already there, a project or not.
    Exists,
    /// This machine cannot open any project to a phone (no persistent local
    /// sessions, no tmux), or the asking phone is no longer paired.
    Unavailable(String),
    /// Creating it failed past the checks.
    Failed(String),
}

impl PhoneProjectRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidName => "invalid_name",
            Self::Exists => "project_exists",
            Self::Unavailable(_) => "mobile_unavailable",
            Self::Failed(_) => "create_failed",
        }
    }
}

/// A new project made from a paired phone. The phone names it and nothing
/// else: it is always a local folder `<projects root>/<sanitized name>` — no
/// folder choice, no import, no remote, container or VM. It is created the way
/// the desktop's New project creates one by default (scaffold, a local git
/// repository) and opens to the asking phone alone, as switching its Mobile
/// access on for just that phone would. It starts `active`, so it is on the
/// phone's project list and open in the desktop's bar. Answers its id.
pub fn create_project_for_phone(name: &str, device_id: &str) -> Result<String, PhoneProjectRefusal> {
    let name = name.trim();
    let folder = sanitize_name(name);
    if name.is_empty() || name.chars().count() > PHONE_PROJECT_NAME_MAX || folder.is_empty() {
        return Err(PhoneProjectRefusal::InvalidName);
    }
    mobile_access_prerequisites().map_err(PhoneProjectRefusal::Unavailable)?;
    let devices = mobile_scope_devices(Some(vec![device_id.to_string()]))
        .map_err(PhoneProjectRefusal::Unavailable)?;
    let directory = projects_root().join(&folder);
    if directory.exists() {
        return Err(PhoneProjectRefusal::Exists);
    }
    let entry = create_project_blocking(CreateProjectRequest {
        name: name.to_string(),
        directory: directory.to_string_lossy().into_owned(),
        description: None,
        git_type: Some("local".to_string()),
        git_provider: None,
        skip_scaffold: false,
        remote: None,
        remote_only: false,
        mirror_parent: None,
        vm: None,
    })
    .map_err(PhoneProjectRefusal::Failed)?;
    patch_project_entry(&entry.id, |project| {
        project.status = "active".to_string();
        apply_mobile_access(project, true, devices.as_deref());
        Ok(())
    })
    .map_err(PhoneProjectRefusal::Failed)?;
    Ok(entry.id)
}

/// Set (or clear) the display name for a **remote** project's primary machine —
/// the counterpart of `patch_compute_host`'s `label` for a worker. Distinct from
/// the project name: this labels the host `Project.remote.host` reaches, shown
/// wherever a project's hosts are listed side by side (System Monitor's source
/// picker, the pill's connection lamps). A blank/whitespace-only string clears it,
/// falling back to the bare host. Returns the resulting label (`None` when cleared).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_remote_label(
    project_id: String,
    label: Option<String>,
) -> Result<Option<String>, String> {
    let normalized = label
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string);
    patch_remote_spec(&project_id, |remote| remote.label = normalized.clone())?;
    Ok(normalized)
}

/// Set (or clear) the **agent folder** of a remote project's primary machine: the
/// absolute folder on the host where agent CLIs install and keep their sessions
/// and login instead of the login's home (`RemoteSpec::agent_dir`), for a host
/// whose home quota is small. A blank string clears it. Applies to agent tabs
/// launched after the change; the worker twin is `patch_compute_host`'s
/// `agent_dir`. Returns the stored folder (`None` when cleared); an invalid path
/// (relative, `~`, `..`) is refused and nothing is written.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_remote_agent_dir(
    project_id: String,
    agent_dir: Option<String>,
) -> Result<Option<String>, String> {
    let cleaned = match agent_dir {
        Some(dir) => crate::services::remote_agents::clean_agent_dir(&dir)?,
        None => None,
    };
    patch_remote_spec(&project_id, |remote| remote.agent_dir = cleaned.clone())?;
    Ok(cleaned)
}

/// Set (or clear) the **SSH login name** a remote project's primary host is
/// reached as. The half of the credential the Connect dialog never let you enter:
/// the address is fixed at creation (`user@host`), so a project created without a
/// user — or with the wrong one — authenticated as the *local* account name with
/// no way to correct it short of recreating the project. Every login surface needs
/// it, not just the headless one: it is what `ssh_connect`/`remote_connect` send
/// **and** what the interactive login PTY (`pty_spawn` with `login: ssh`) runs.
///
/// A blank/whitespace-only string clears it (ssh then falls back to the local
/// account name / `~/.ssh/config`). Returns the resulting user (`None` = cleared).
///
/// Changing it **clears `key_auth`**, which is not bookkeeping: that flag records
/// that *the previous login* authenticated with no password at all, and it is what
/// makes the pill offer a promptless auto-connect. Carried over to a different
/// account it would advertise a silent connect nothing has ever proved — exactly
/// the failure `record_key_auth`'s `via_login` case exists to prevent.
///
/// The saved password moves **with** the login. The keychain is keyed
/// `ssh:{user}@{host}:{port}`, so a new login name addresses a different (empty)
/// account — which used to be described here as needing no handling, and is in
/// fact the bug: the old entry is orphaned, still on the ring, unreachable from
/// any surface, and the connect that was silent starts prompting with no
/// explanation. [`move_saved_password`] re-keys it, and only when the store is
/// actually readable (a locked ring is not evidence there was nothing to move,
/// and certainly not licence to delete). If nothing came across, the target now
/// has neither a saved password nor a proven key login, so `auto_connect` is
/// cleared too — an armed auto-connect it cannot deliver is worse than none.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_remote_user(
    project_id: String,
    user: Option<String>,
) -> Result<Option<String>, String> {
    let normalized = user
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string);
    let target = crate::services::remote::remote_target_for(&project_id);
    let current = target.as_ref().and_then(|t| t.spec.user.clone());
    if current == normalized {
        return Ok(normalized);
    }
    let has_password = target
        .as_ref()
        .map(|t| move_saved_password(&current, &normalized, &t.spec.host, t.spec.port))
        .unwrap_or(false);
    patch_remote_spec(&project_id, |remote| {
        remote.user = normalized.clone();
        remote.key_auth = None;
        if !has_password {
            remote.auto_connect = None;
        }
    })?;
    Ok(normalized)
}

/// Re-key a host's saved SSH password from one login name to another, returning
/// whether the new login has one afterwards.
///
/// Read under the old account, written under the new, then the old deleted — in
/// that order, so a failed write never costs the secret. Refuses outright while
/// the credential store is unreadable: there, `get` answers `None` for every
/// account, so "there was nothing saved" and "we could not look" are the same
/// answer, and acting on it would silently drop the password (and, since the entry
/// is keyed by host, possibly another project's).
fn move_saved_password(
    old_user: &Option<String>,
    new_user: &Option<String>,
    host: &str,
    port: Option<u16>,
) -> bool {
    use crate::services::remote_credentials as creds;
    if !creds::store_readable() {
        return false;
    }
    let old = creds::ssh_account(old_user, host, port);
    let new = creds::ssh_account(new_user, host, port);
    if old == new {
        return creds::has(&new);
    }
    let Some(secret) = creds::get(&old) else {
        return creds::has(&new);
    };
    if creds::set(&new, Some(&secret)).is_err() {
        return false;
    }
    let _ = creds::set(&old, None);
    true
}

/// Record how a remote project's host authenticated on its last successful connect
/// (`key_auth` = no password was used at all — key/agent auth). Called by
/// `remote_connect`; this is the only way the UI can know a passwordless host is
/// auto-connect-eligible, since such a host has nothing in the keychain to check.
/// A no-op when the value is unchanged, so an ordinary connect costs no write.
pub fn record_remote_key_auth(project_id: &str, key_auth: bool) -> Result<(), String> {
    let current =
        crate::services::remote::remote_target_for(project_id).and_then(|t| t.spec.key_auth);
    if current == Some(key_auth) {
        return Ok(());
    }
    patch_remote_spec(project_id, |remote| remote.key_auth = Some(key_auth))
}

/// The worker twin of `record_remote_key_auth`: record how an extra "worker" host
/// authenticated on its last successful connect (`key_auth` = no password at all —
/// key/agent auth). Called by `remote_connect` on a worker connect. Without it a
/// passwordless worker could never be marked auto-connect-eligible — it has nothing
/// in the keychain to check — so the Connect dialog's Auto-connect toggle would
/// stay permanently disabled for it. A no-op when unchanged, so an ordinary connect
/// costs no write.
pub fn record_worker_key_auth(
    project_id: &str,
    host_id: &str,
    key_auth: bool,
) -> Result<(), String> {
    let current = crate::services::remote::compute_hosts_for(project_id)
        .into_iter()
        .find(|h| h.id == host_id)
        .and_then(|h| h.spec.key_auth);
    if current == Some(key_auth) {
        return Ok(());
    }
    patch_compute_hosts(project_id, |hosts| {
        if let Some(h) = hosts.iter_mut().find(|h| h.id == host_id) {
            h.spec.key_auth = Some(key_auth);
        }
    })?;
    Ok(())
}

/// Apply `patch` to a **remote** project's extra worker hosts (`compute_hosts`,
/// `docs/multi_host_remote_plan.md`) in both places they are stored: the
/// `projects.json` entry's flattened `extra["compute_hosts"]` (the always-local
/// source of truth `services::remote::compute_hosts_for` reads) and the project's
/// own `project.json` (best effort — a remote project's copy may be unreachable).
/// Errors if the project is unknown. The list is created when absent, so this works
/// on a project that has no workers yet.
fn patch_compute_hosts(
    project_id: &str,
    patch: impl Fn(&mut Vec<ComputeHost>),
) -> Result<Vec<ComputeHost>, String> {
    patch_project_entry_mirrored(
        project_id,
        |entry| {
            let mut hosts: Vec<ComputeHost> = entry
                .extra
                .get("compute_hosts")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            patch(&mut hosts);
            // The posture is the project's, read off its primary spec; on a
            // worker the flattened field means nothing and is never stored.
            for host in &mut hosts {
                host.spec.remote_only = None;
            }
            let value = serde_json::to_value(&hosts).map_err(|e| e.to_string())?;
            if hosts.is_empty() {
                entry.extra.remove("compute_hosts");
            } else {
                entry.extra.insert("compute_hosts".to_string(), value);
            }
            Ok(hosts)
        },
        |project, hosts| project.compute_hosts = hosts.clone(),
    )
}

/// Persist which machine shells launched from this project run on — the choice
/// made in the `RunHostPicker`. Mirrors `set_project_python`: it writes BOTH the
/// `projects.json` entry's `extra["run_host"]` (what the frontend seeds its live
/// preference store from on load) and the `project.json` `run_host` field (keeps
/// it with the project). `location` is a `TabLocation` string (`"local"` /
/// `"remote"` / `"host:<id>"`); `None` or empty clears it (back to the primary
/// default). Returns the stored value.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_run_host(
    project_id: String,
    location: Option<String>,
) -> Result<Option<String>, String> {
    let value = location
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let spec = crate::services::remote::remote_target_for(&project_id).map(|t| t.spec);
    if let Some(refusal) = run_host_refusal(spec.as_ref(), value.as_deref()) {
        return Err(refusal);
    }

    patch_project_entry_mirrored(
        &project_id,
        |entry| {
            match &value {
                Some(v) => {
                    entry
                        .extra
                        .insert("run_host".into(), serde_json::Value::String(v.clone()));
                }
                None => {
                    entry.extra.remove("run_host");
                }
            }
            Ok(())
        },
        |project, ()| project.run_host = value.clone(),
    )?;
    Ok(value)
}

/// Why `location` may not be the run host of the project whose primary spec is
/// `spec`, or `None`. `"local"` is the mirror, and a remote-only project (a VM
/// included) has none: its shells run on one of its hosts.
fn run_host_refusal(spec: Option<&RemoteSpec>, location: Option<&str>) -> Option<String> {
    (location == Some("local") && spec.is_some_and(RemoteSpec::is_remote_only)).then(|| {
        crate::services::remote::remote_only_refusal(
            "shells of this project cannot run on this computer; it keeps no local copy. Pick one of its hosts.",
        )
    })
}

/// Why `host` may not be added to the project whose primary spec is `spec`, or
/// `None`. A **synced-copy** worker (`sync_code` without `shared_fs`) is fed from
/// the mirror (`services::worker_sync`), and a remote-only project (a VM included)
/// has none; a shared-filesystem or manual-only worker works unchanged (D4).
fn compute_host_refusal(spec: Option<&RemoteSpec>, host: &ComputeHost) -> Option<String> {
    (host.sync_code && !host.shared_fs && spec.is_some_and(RemoteSpec::is_remote_only)).then(|| {
        crate::services::remote::remote_only_refusal(
            "this project keeps no local copy to sync code to the machine from; add it as a shared-filesystem machine or with code sync off",
        )
    })
}

/// Add an extra "worker" host to a remote project (the pill's "Add machine").
/// Mints a stable `id` when the incoming spec has none, then appends it. Returns
/// the full updated host list. The primary (`Project.remote`) is untouched.
/// Refuses a synced-copy worker on a remote-only project ([`compute_host_refusal`]).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn add_compute_host(
    project_id: String,
    mut host: ComputeHost,
) -> Result<Vec<ComputeHost>, String> {
    let spec = crate::services::remote::remote_target_for(&project_id).map(|t| t.spec);
    if let Some(refusal) = compute_host_refusal(spec.as_ref(), &host) {
        return Err(refusal);
    }
    if host.id.trim().is_empty() {
        host.id = uuid_v4();
    }
    patch_compute_hosts(&project_id, |hosts| {
        // Replace in place when the id already exists (idempotent re-add), else push.
        if let Some(existing) = hosts.iter_mut().find(|h| h.id == host.id) {
            *existing = host.clone();
        } else {
            hosts.push(host.clone());
        }
    })
}

/// Remove a worker host from a remote project. The caller disconnects it and stops
/// its fan-out first (frontend); this only drops the persisted entry. Returns the
/// remaining host list.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remove_compute_host(
    project_id: String,
    host_id: String,
) -> Result<Vec<ComputeHost>, String> {
    patch_compute_hosts(&project_id, |hosts| hosts.retain(|h| h.id != host_id))
}

/// Patch a worker host's toggles (`sync_code` / `pull_outputs` / `auto_connect` /
/// `shared_fs` / `label` / `user` / `agent_dir`). Each argument is applied only when `Some`, so a
/// caller can flip one flag without restating the others. Unknown `host_id` is a
/// silent no-op (returns the unchanged list). A patch that would turn a worker of a
/// remote-only project into a synced copy is refused, exactly as
/// [`add_compute_host`] refuses adding one ([`HostPatch::apply_checked`]).
///
/// `user` is the worker twin of [`set_project_remote_user`] — the SSH login name,
/// editable from the same Connect dialog — and clears `key_auth` for the same
/// reason: it was recorded for the account being replaced.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn patch_compute_host(
    project_id: String,
    host_id: String,
    sync_code: Option<bool>,
    pull_outputs: Option<bool>,
    auto_connect: Option<bool>,
    shared_fs: Option<bool>,
    label: Option<String>,
    user: Option<String>,
    agent_dir: Option<String>,
) -> Result<Vec<ComputeHost>, String> {
    let agent_dir = agent_dir.map(|dir| crate::services::remote_agents::clean_agent_dir(&dir)).transpose()?;
    let patch = HostPatch { sync_code, pull_outputs, auto_connect, shared_fs, label, user, agent_dir };
    let spec = crate::services::remote::remote_target_for(&project_id).map(|t| t.spec);
    let refused = std::sync::Mutex::new(None);
    let hosts = patch_compute_hosts(&project_id, |hosts| {
        if let Some(h) = hosts.iter_mut().find(|h| h.id == host_id) {
            if let Err(why) = patch.apply_checked(h, spec.as_ref()) {
                *refused.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(why);
            }
        }
    })?;
    match refused.into_inner().unwrap_or_else(std::sync::PoisonError::into_inner) {
        Some(why) => Err(why),
        None => Ok(hosts),
    }
}

/// The fields [`patch_compute_host`] changes, each only when `Some`.
#[derive(Default)]
struct HostPatch {
    sync_code: Option<bool>,
    pull_outputs: Option<bool>,
    auto_connect: Option<bool>,
    shared_fs: Option<bool>,
    label: Option<String>,
    user: Option<String>,
    /// Already checked by `clean_agent_dir`: `Some(None)` clears the folder.
    agent_dir: Option<Option<String>>,
}

impl HostPatch {
    /// Apply the patch to `h`, or leave `h` as it was and answer the refusal when
    /// the patched host is one [`compute_host_refusal`] refuses for the project
    /// whose primary spec is `spec`. Pure.
    fn apply_checked(&self, h: &mut ComputeHost, spec: Option<&RemoteSpec>) -> Result<(), String> {
        let mut next = h.clone();
        self.apply(&mut next);
        if let Some(refusal) = compute_host_refusal(spec, &next) {
            return Err(refusal);
        }
        *h = next;
        Ok(())
    }

    fn apply(&self, h: &mut ComputeHost) {
        if let Some(v) = &self.user {
            let t = v.trim();
            let next = if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            };
            if h.spec.user != next {
                h.spec.user = next;
                h.spec.key_auth = None;
            }
        }
        if let Some(v) = self.shared_fs {
            h.shared_fs = v;
        }
        if let Some(v) = self.sync_code {
            h.sync_code = v;
        }
        if let Some(v) = self.pull_outputs {
            h.pull_outputs = v;
        }
        if let Some(v) = self.auto_connect {
            h.spec.auto_connect = v.then_some(true);
        }
        if let Some(dir) = &self.agent_dir {
            h.spec.agent_dir = dir.clone();
        }
        if let Some(v) = &self.label {
            let t = v.trim();
            h.spec.label = if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            };
        }
    }
}

/// Normalize a list of category tags: trim each, drop blanks, and de-duplicate
/// case-insensitively (first spelling wins), preserving order. Mirrors the
/// frontend `cleanCategories` so storage stays canonical regardless of caller.
fn clean_categories(raw: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for r in raw {
        let c = r.split_whitespace().collect::<Vec<_>>().join(" ");
        if c.is_empty() {
            continue;
        }
        if seen.insert(c.to_lowercase()) {
            out.push(c);
        }
    }
    out
}

/// Set a project's category tags in both `projects.json` (the pill list) and the
/// project's own `project.json`, keeping the two in sync. Categories color/group
/// the project in the cloud and the pill bar. An empty list clears the field
/// entirely. Returns the cleaned, de-duplicated list that was stored.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_categories(
    project_id: String,
    categories: Vec<String>,
) -> Result<Vec<String>, String> {
    let cleaned = clean_categories(categories);

    let value = if cleaned.is_empty() {
        None
    } else {
        Some(serde_json::to_value(&cleaned).map_err(|e| e.to_string())?)
    };
    patch_project_entry_mirrored(
        &project_id,
        |entry| {
            match &value {
                Some(v) => {
                    entry.extra.insert("categories".to_string(), v.clone());
                }
                None => {
                    entry.extra.remove("categories");
                }
            }
            Ok(())
        },
        |project, ()| match &value {
            Some(v) => {
                project.extra.insert("categories".to_string(), v.clone());
            }
            None => {
                project.extra.remove("categories");
            }
        },
    )?;

    Ok(cleaned)
}

/// Enable or disable git version control for an existing project.
///
/// **Destructive when disabling.** Disabling deletes the project's `.git`
/// directory and `.gitignore` file outright — every commit, branch, stash,
/// and remote is gone and cannot be recovered — and moves the project to
/// `git_type` `"none"`, the same state a "No git (local files only)" project
/// starts in. Enabling runs
/// `git init` (a no-op if a repo already exists), writes the default
/// `.gitignore` if missing (same as `scaffold_project`), and moves the
/// project to `git_type` `"local"`.
///
/// Returns the resulting `git_type`. Mirrors the change into both
/// `projects.json` and `project.json`, like `set_project_sandbox`.
///
/// Removing `.git` or running `git init` takes seconds on a big repo, so the
/// body runs on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn set_project_git_disabled(project_id: String, disabled: bool) -> Result<String, String> {
    app_core::rt::try_blocking("project", move || set_project_git_disabled_blocking(project_id, disabled)).await
}

pub fn set_project_git_disabled_blocking(project_id: String, disabled: bool) -> Result<String, String> {
    // One toggle at a time. On the window's thread toggles queued; on workers a
    // second click would run beside the first — a `git init` racing the
    // `remove_dir_all` of the same `.git`, or two removals, one failing halfway.
    static GIT_TOGGLE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _toggle = GIT_TOGGLE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    // projects.json — locate the entry and resolve its on-disk directory.
    let entry = crate::services::remote::project_entry(&project_id)?;
    let directory = entry
        .directory()
        .map(PathBuf::from)
        .ok_or_else(|| "project has no directory".to_string())?;
    if !directory.is_dir() {
        return Err(format!(
            "project directory does not exist: {}",
            directory.display()
        ));
    }

    let git_dir = directory.join(".git");
    let new_git_type = if disabled {
        // Destroy version-control history. `.git` is the single source of truth
        // for it, so removing the directory is the whole operation.
        if git_dir.exists() {
            fs::remove_dir_all(&git_dir).map_err(|e| format!("failed to remove .git: {e}"))?;
        }
        let gitignore = directory.join(".gitignore");
        if gitignore.exists() {
            fs::remove_file(&gitignore).map_err(|e| format!("failed to remove .gitignore: {e}"))?;
        }
        "none".to_string()
    } else {
        if !git_dir.exists() {
            crate::services::git_init::init_repo(&directory)
                .map_err(|e| format!("git init failed: {e}"))?;
        }
        write_default_gitignore_if_missing(&directory)
            .map_err(|e| format!("failed to write .gitignore: {e}"))?;
        "local".to_string()
    };

    // Mirror the new push-axis type into the flattened entry + project.json.
    patch_project_entry_mirrored(
        &project_id,
        |entry| {
            entry
                .extra
                .insert("git_type".to_string(), Value::String(new_git_type.clone()));
            Ok(())
        },
        |project, ()| project.git_type = Some(new_git_type.clone()),
    )?;

    Ok(new_git_type)
}

// ── Per-project project.json ───────────────────────────────────────────────

///
/// The file sits in the project tree, so it is read on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn load_project(local_file: String) -> Result<Project, String> {
    app_core::rt::try_blocking("project", move || load_project_blocking(local_file)).await
}

pub fn load_project_blocking(local_file: String) -> Result<Project, String> {
    let path = PathBuf::from(&local_file);
    // Never followed at the name or waited on (a FIFO an agent planted).
    let mut project: Project = storage::read_tree_json(&path)?
        .ok_or_else(|| format!("{}: No such file or directory", path.display()))?;
    if let Some(gt) = project.git_type.as_deref() {
        project.git_type = Some(normalize_git_type(gt));
    }
    // The layout and the app list are NOT served from here any more. They live in
    // `<state_dir>/sessions/<id>/` (see `services::terminal_service`), because
    // `project.json` sits in the project container's writable mount and in any
    // cloned repository, and every one of these fields is read back by the host as
    // something to execute. Blanking them keeps a stale in-tree copy from reaching
    // a caller that still reads `Project` wholesale.
    project.tab_layout = None;
    project.tab_groups = None;
    project.open_tab_sessions = None;
    project.open_apps = None;
    Ok(project)
}

/// The project's saved tab layout — the frontend's relaunch restore path.
///
/// Split out of `load_project` when the layout moved to the state dir: the two
/// answer different questions now (what this project *is* vs. what it should
/// reopen), and only one of them is keyed by a trustworthy id.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn load_tab_session(project_id: String) -> crate::schema::session::TerminalSession {
    crate::services::terminal_service::load_terminal_session(&project_id)
}

/// The event every window receives when a scope's shared tab set moved:
/// `{ scope, version, ops }` (headless owner plan, H1). A client whose known
/// version skipped re-fetches the snapshot.
pub const WORKSPACE_PATCH_EVENT: &str = "workspace:patch";

/// A scope's tab set with its version — what a client hydrates from
/// (`services::workspace::snapshot`). Replaces [`load_tab_session`] for
/// clients that then write through [`workspace_sync`].
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn workspace_snapshot(project_id: String) -> Result<crate::services::workspace::Snapshot, String> {
    crate::services::workspace::snapshot(&project_id)
}

/// Apply a client's view of a scope onto the shared tab set: the difference
/// between what it sends and what it knew at `base_version` is the change it
/// meant, merged onto the current set (`services::workspace::sync`). Same
/// payload as [`save_tab_layout`] plus the version, so the frontend's one
/// persisted shape (`toSavedTabEntry`) stays the one shape. Answers the new
/// version and the stored tabs with their ids, and tells every window what
/// changed.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub fn workspace_sync(
    ctx: Ctx,
    project_id: String,
    local_file: String,
    base_version: Option<u64>,
    tabs: Vec<crate::schema::project::TabEntry>,
    groups: Option<Value>,
    sessions: Option<Value>,
    active_tab_index: Option<usize>,
    allow_clear: bool,
) -> Result<crate::services::workspace::SyncOutcome, String> {
    let client = crate::services::workspace::ClientSync {
        base_version: base_version.unwrap_or(0),
        tabs,
        groups,
        sessions,
        active_tab_index,
        allow_clear,
    };
    let outcome = crate::services::workspace::sync(&project_id, &local_file, client)?;
    if !outcome.ops.is_empty() {
        ctx.emit(
            WORKSPACE_PATCH_EVENT,
            serde_json::json!({ "scope": project_id, "version": outcome.version, "ops": outcome.ops }),
        );
    }
    Ok(outcome)
}

/// Adopt the layout saved in the project **folder** (`.tabtivity/sessions/`) as this
/// project's session state. Explicit user action only — see
/// `terminal_service::adopt_project_tree_session`. The layout is read from the
/// project tree, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn adopt_folder_tab_layout(
    project_id: String,
    local_file: String,
) -> Result<crate::schema::session::TerminalSession, String> {
    app_core::rt::try_blocking("project", move || {
        crate::services::terminal_service::adopt_project_tree_session(&project_id, &local_file)
    })
    .await
}

/// Save only the tab layout — into `<state_dir>/sessions/<project_id>/`, plus the
/// export copy in the project folder. `project_id` is what it is keyed by; the
/// root scope passes the literal `"root"` (persisted like any project, minus the
/// export copy, since it has no project folder). A bare `None` persists nothing.
///
/// `allow_clear` licenses an EMPTY `tabs` to erase the saved layout. The frontend
/// sets it only for a scope it has actually hydrated and that genuinely holds no
/// tabs; every other empty save is a no-op. See `terminal_service`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn save_tab_layout(
    project_id: Option<String>,
    local_file: String,
    tabs: Vec<crate::schema::project::TabEntry>,
    groups: Option<Value>,
    sessions: Option<Value>,
    allow_clear: bool,
) -> Result<(), String> {
    crate::services::terminal_service::save_tab_layout(
        project_id.as_deref(),
        &local_file,
        &tabs,
        groups,
        sessions,
        allow_clear,
    )
}

/// `~/tabtivity/root` — the working directory of everything that belongs to no
/// project (the root control terminal, and now the side panel's file tree over
/// the same folder, which is where data lands while it is only being looked at
/// or before it has a project to belong to).
///
/// It is **created here**, not only by the first root terminal that spawns into
/// it (`pty_spawn`). That used to be the only path, so a session where no root
/// terminal was ever opened had no such folder at all — and a file view is the
/// one surface that reads the directory rather than being handed to a shell
/// that would create it. A create that fails is not reported: the answer is the
/// path either way, and every command that then touches it fails with its own,
/// more specific error.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn root_work_dir() -> String {
    let dir = storage::root_work_dir();
    let _ = std::fs::create_dir_all(&dir);
    dir.to_string_lossy().to_string()
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn projects_root_dir() -> String {
    projects_root().to_string_lossy().to_string()
}

/// The default parent directory for a remote (SSH) project's local mirror — the
/// top-level `tabtivity/projects-ssh/` root. The New/Import dialog seeds its "Local
/// location" picker from this so its default matches `default_remote_mirror`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remote_mirror_root_dir() -> String {
    paths::projects_ssh_root().to_string_lossy().to_string()
}

/// Open a directory in the OS file manager (Files/Finder/Explorer). A stat and
/// a launcher process, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn open_in_file_manager(path: String) -> Result<(), String> {
    app_core::rt::try_blocking("project", move || open_in_file_manager_blocking(path)).await
}

fn open_in_file_manager_blocking(path: String) -> Result<(), String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("Not a directory: {path}"));
    }
    // macOS `open` runs a bundle folder (`X.app`) instead of showing it (gap 21).
    crate::services::os_open::check(&dir)?;
    opener::open(&dir).map_err(|e| e.to_string())
}

/// The local mirror status for a remote (SSH) project — backs the pill's "Show on
/// disk". Returns the current mirror root (its stored override or the default),
/// whether that directory still exists on disk (a user may have deleted it), and
/// a suggested fresh location (`ssh/<name>` under the projects root) to default a
/// relocation picker to. Errors for a local project. A remote-only project (VMs
/// included) answers `remote_only: true` with an empty `path` and `exists:
/// false`: it has no mirror, and its default path is not one even when an old
/// folder sits there.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorStatus {
    pub path: String,
    pub exists: bool,
    pub suggested: String,
    pub remote_only: bool,
}

///
/// The mirror may sit on any mount, so its stat runs on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_mirror_status(project_id: String, name: String) -> Result<MirrorStatus, String> {
    app_core::rt::try_blocking("project", move || remote_mirror_status_blocking(project_id, name)).await
}

fn remote_mirror_status_blocking(project_id: String, name: String) -> Result<MirrorStatus, String> {
    let Some(target) = crate::services::remote::remote_target_for(&project_id) else {
        return Err("not a remote project".to_string());
    };
    let suggested = default_remote_mirror(&name, &project_id, &read_projects_list()?);
    let suggested = suggested.to_string_lossy().to_string();
    if target.spec.is_remote_only() {
        return Ok(MirrorStatus { path: String::new(), exists: false, suggested, remote_only: true });
    }
    let dir = crate::services::remote_sync::mirror_dir(&project_id);
    Ok(MirrorStatus {
        exists: dir.is_dir(),
        path: dir.to_string_lossy().to_string(),
        suggested,
        remote_only: false,
    })
}

/// Why a mirror relocation (`what`: the act, for the message) is refused for
/// this spec: a remote-only project (VMs included) has no mirror to point
/// elsewhere or move, and recording one would mint a local copy. `None` for a
/// project that keeps one. The E8 conversion back to a mirrored project is the
/// only sanctioned way to give a remote-only project a mirror.
pub(crate) fn mirror_relocation_refusal(spec: &RemoteSpec, what: &str) -> Option<String> {
    spec.is_remote_only()
        .then(|| crate::services::remote::remote_only_refusal(&format!("{what}: this project keeps no local copy")))
}

/// Point a remote (SSH) project's local mirror at `path`, creating the directory,
/// and persist the choice in both `projects.json` (`extra["mirror"]`, the source
/// of truth `remote_sync::mirror_dir` reads) and the project's `project.json`.
/// Used when the user relocates a mirror whose folder was deleted. Returns the
/// resolved absolute path. Creates a folder and writes `project.json`, so on a
/// worker.
///
/// `keep_local_copy: true` is the Remote-only → Remote conversion (E8's
/// reverse, `remote_unpair`): only with it is a remote-only project accepted,
/// and then `remote_only` is removed in the same write that records the
/// mirror — before the caller turns lockstep on (`git_peer_set_enabled`),
/// which refuses a remote-only project. VMs are refused (v1). Without it a
/// remote-only project is refused as before, so the "relocate a missing
/// mirror" caller can never convert one by accident. A conversion runs under
/// the project's mutation lock and starts auto-sync when connected; pairing is
/// the existing lockstep flow, host authoritative.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn set_remote_mirror_dir(
    ctx: Ctx,
    project_id: String,
    path: String,
    keep_local_copy: Option<bool>,
) -> Result<String, String> {
    let keep = keep_local_copy == Some(true);
    if !keep {
        return app_core::rt::try_blocking("project", move || set_remote_mirror_dir_blocking(project_id, path, false))
            .await;
    }
    let op = crate::services::sync_op::acquire_manual(&project_id).await?;
    let id = project_id.clone();
    let resolved = app_core::rt::try_blocking("project", move || set_remote_mirror_dir_blocking(id, path, true)).await?;
    drop(op);
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    if crate::services::remote::is_connected(pool, &project_id).await {
        crate::services::sync_auto::start(
            ctx.0.clone(),
            pool.clone(),
            ctx.get::<SyncManifestState>().clone(),
            ctx.get::<crate::services::sync_auto::AutoSyncState>(),
            &project_id,
        )
        .await;
    }
    Ok(resolved)
}

pub fn set_remote_mirror_dir_blocking(project_id: String, path: String, keep_local_copy: bool) -> Result<String, String> {
    let Some(target) = crate::services::remote::remote_target_for(&project_id) else {
        return Err("not a remote project".to_string());
    };
    let converting = keep_local_copy && target.spec.is_remote_only();
    // Before anything is created: the folder would be the mirror being refused.
    if converting {
        let entry = crate::services::remote::project_entry(&project_id)?;
        if let Some(refusal) = crate::commands::remote_unpair::keep_local_copy_refusal(&entry) {
            return Err(refusal);
        }
    } else if let Some(refusal) = mirror_relocation_refusal(&target.spec, "setting a mirror folder") {
        return Err(refusal);
    }
    let dir = PathBuf::from(path.trim());
    if dir.as_os_str().is_empty() {
        return Err("Mirror path is empty".to_string());
    }
    if converting {
        // The folder becomes this project's tree: never a relative path, the
        // state dir (where `mirror_dir`'s default lives), or another
        // project's folder or mirror.
        if !dir.is_absolute() {
            return Err("the local copy's folder must be an absolute path".to_string());
        }
        if dir.starts_with(storage::state_dir()) {
            return Err("pick a folder outside the app's state folder".to_string());
        }
        if let Some(conflict) = find_project_conflict(
            &read_projects_list()?,
            &ProjectSite::Local { dir: &dir.to_string_lossy() },
            Some(&project_id),
        ) {
            return Err(conflict_message(&conflict));
        }
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let resolved = dir.to_string_lossy().to_string();
    if converting {
        // Before the flip, while every tab still reads as pinned: an agent tab
        // saved with no location would otherwise default to the new mirror.
        let entry = crate::services::remote::project_entry(&project_id)?;
        crate::commands::remote_unpair::pin_saved_tabs_to_host(&project_id, &entry.local_file)?;
        persist_kept_local_copy(&project_id, &resolved)?;
    } else {
        persist_mirror_dir(&project_id, &resolved)?;
    }
    Ok(resolved)
}

/// [`persist_mirror_dir`] for the Remote-only → Remote conversion: the same
/// write also drops `remote_only` from the spec (both copies), field-level, so
/// every other spec key survives. Refuses when the registry no longer reads
/// remote-only (another writer got there first) or now reads as a VM.
fn persist_kept_local_copy(project_id: &str, resolved: &str) -> Result<(), String> {
    patch_project_entry_mirrored(
        project_id,
        |entry| {
            if let Some(refusal) = crate::commands::remote_unpair::keep_local_copy_refusal(entry) {
                return Err(refusal);
            }
            if !crate::services::remote::entry_is_remote_only(entry) {
                return Err("this project already keeps a local copy".to_string());
            }
            let remote = entry
                .extra
                .get_mut("remote")
                .and_then(Value::as_object_mut)
                .ok_or_else(|| "not a remote project".to_string())?;
            remote.remove("remote_only");
            entry
                .extra
                .insert("mirror".to_string(), Value::String(resolved.to_string()));
            Ok(())
        },
        |project, ()| {
            if let Some(remote) = project.remote.as_mut() {
                remote.remote_only = None;
            }
            project.mirror = Some(resolved.to_string());
        },
    )
}

/// Persist a remote project's chosen mirror root into both `projects.json`
/// (`extra["mirror"]`, the always-local source of truth `remote_sync::mirror_dir`
/// reads) and the project's `project.json` (best effort). Shared by
/// `set_remote_mirror_dir` and `move_remote_mirror`.
fn persist_mirror_dir(project_id: &str, resolved: &str) -> Result<(), String> {
    patch_project_entry_mirrored(
        project_id,
        |entry| {
            entry
                .extra
                .insert("mirror".to_string(), Value::String(resolved.to_string()));
            Ok(())
        },
        |project, ()| project.mirror = Some(resolved.to_string()),
    )
}

/// Move a remote (SSH) project's local mirror folder to a new location: the user
/// picks a **parent** directory, and the mirror is relocated to
/// `<parent_dir>/<sanitized-name>` (disambiguated with a short id suffix if that
/// leaf is taken). The existing mirror bytes are moved (rename, with a
/// copy-then-remove fallback across filesystems); a never-synced mirror simply
/// has the new folder created. Persists the new pointer and returns its absolute
/// path. Errors for a local project. Backs the pill's "Move project…" option.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn move_remote_mirror(
    project_id: String,
    name: String,
    parent_dir: String,
    ctx: Ctx,
) -> Result<String, String> {
    let _yielded = yield_project_folders(&ctx, &project_id);
    app_core::rt::try_blocking("project", move || move_remote_mirror_blocking(project_id, name, parent_dir)).await
}

pub fn move_remote_mirror_blocking(
    project_id: String,
    name: String,
    parent_dir: String,
) -> Result<String, String> {
    let Some(target) = crate::services::remote::remote_target_for(&project_id) else {
        return Err("not a remote project".to_string());
    };
    if let Some(refusal) = mirror_relocation_refusal(&target.spec, "moving the mirror") {
        return Err(refusal);
    }
    let parent = PathBuf::from(parent_dir.trim());
    if parent.as_os_str().is_empty() {
        return Err("Destination folder is empty".to_string());
    }
    fs::create_dir_all(&parent).map_err(|e| e.to_string())?;

    // Compute the new leaf under the chosen parent, mirroring `default_remote_mirror`.
    let safe = sanitize_name(&name);
    let leaf = if safe.is_empty() {
        project_id.clone()
    } else {
        safe
    };
    let candidate = parent.join(&leaf);
    let new_root = if candidate.exists() {
        parent.join(format!("{leaf}-{}", &project_id[..project_id.len().min(8)]))
    } else {
        candidate
    };

    let old = crate::services::remote_sync::mirror_dir(&project_id);
    if old.exists() && old != new_root {
        // `new_root` is a free name; a cross-drive move keeps `.git`.
        move_fresh_tree(&old, &new_root, "the mirror", crate::paths::rename_settled)?;
    } else {
        fs::create_dir_all(&new_root).map_err(|e| e.to_string())?;
    }

    let resolved = new_root.to_string_lossy().to_string();
    persist_mirror_dir(&project_id, &resolved)?;
    Ok(resolved)
}

// ── Scaffold new project ───────────────────────────────────────────────────

// The scaffold's docs and their templates live in `services::scaffold` (the
// catalog); this module keeps the callers.

/// The folder a saved screen grab lands in. `tabtivity-` prefixed because the
/// plain name is one a *project* plausibly owns — a repo with its own
/// `screenshots/` of documentation images would have Tabtivity filing private
/// captures into a tracked folder, and ignoring that folder would then hide the
/// project's own files from git. The prefix makes the folder unmistakably
/// Tabtivity's, so ignoring it can never swallow something the user wrote.
pub const SCREENSHOTS_DIR: &str = crate::brand::SCREENSHOTS_DIR;

/// The folder a saved mail attachment lands in (*Save to emails folder*), named
/// on the same rule as [`SCREENSHOTS_DIR`].
pub const EMAILS_DIR: &str = crate::brand::EMAILS_DIR;

/// The name one of those folders (`Name::SCREENSHOTS_DIR`, `Name::EMAILS_DIR`)
/// goes by in the project at `root`: the name an older build gave it where the
/// project already has that folder and not the current one, the current name
/// otherwise — so a project filed into before a rename keeps its one folder
/// instead of growing a second. The old folder is the user's and stays for
/// good, which is why this is not counted as a legacy hit. Only a real
/// directory counts (a project tree is attacker-controlled; a link is not a
/// folder the app made). While the name is unchanged this never looks at the
/// disk.
pub fn generated_dir_name_for(pair: &crate::brand::Pair, root: &Path, name: crate::brand::Name) -> String {
    let current = pair.cur(name);
    let Some(old) = pair.legacy(name) else {
        return current;
    };
    let old_is_dir = fs::symlink_metadata(root.join(&old)).is_ok_and(|meta| meta.file_type().is_dir());
    if old_is_dir && fs::symlink_metadata(root.join(&current)).is_err() {
        old
    } else {
        current
    }
}

/// [`generated_dir_name_for`] under the running app's brand.
pub fn generated_dir_name(root: &Path, name: crate::brand::Name) -> String {
    generated_dir_name_for(&crate::brand::PAIR, root, name)
}

/// The folder a save into the project at `project_dir` defaults to, for the
/// dialogs that show it: `kind` is `"screenshots"` or `"emails"`. A directory
/// that is not on this machine (a remote project's) answers the current name.
/// Two stats in the project tree, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_generated_dir(project_dir: String, kind: String) -> Result<String, String> {
    app_core::rt::try_blocking("project", move || project_generated_dir_blocking(project_dir, kind)).await
}

fn project_generated_dir_blocking(project_dir: String, kind: String) -> Result<String, String> {
    let name = match kind.as_str() {
        "screenshots" => crate::brand::Name::SCREENSHOTS_DIR,
        "emails" => crate::brand::Name::EMAILS_DIR,
        _ => return Err("unknown folder kind".into()),
    };
    Ok(generated_dir_name(Path::new(&project_dir), name))
}

// `tabtivity-screenshots/` is ignored by default because a screen grab holds
// whatever happened to be on the screen — mail, tokens, another project's
// window — and a project with a public remote is one `git add -A` away from
// publishing it. `tabtivity-emails/` is the same argument from the same direction:
// it holds correspondence somebody sent to the user, not project source, and
// the consent that filed it was consent to keep it, never to publish it.
//
// The unprefixed `screenshots/` and `emails/` stay on the list. They are what
// Tabtivity wrote into before the rename, so dropping them would un-ignore a
// folder of already-filed private data the moment a project's `.gitignore` was
// regenerated — the exact leak these entries exist to prevent.
//
// The same goes for the two folders under the app's old name: a project that
// has one keeps saving into it (`generated_dir_name`), so its rule stays on
// the list for good.
pub const GITIGNORE_DEFAULT: &str = concat!("__pycache__/\n*.pyc\n.venv/\nnode_modules/\ntarget/\ndist/\nbuild/\n.env\n.env.local\n.DS_Store\n*.log\n*.swp\n*.swo\n.idea/\n.", crate::app_slug!(), "/\n", crate::app_slug!(), "-screenshots/\n", crate::app_slug!(), "-emails/\n", crate::legacy_slug!(), "-screenshots/\n", crate::legacy_slug!(), "-emails/\nscreenshots/\nemails/\nproject.json\n");

/// The `.gitignore` a project in `dir` is given: [`GITIGNORE_DEFAULT`] plus
/// each section its folder calls for (`scaffold::gitignore_sections_at`, e.g.
/// LaTeX build files beside a `.tex`). Only ever adds to the generic list.
pub fn gitignore_for(dir: &Path) -> String {
    let mut text = GITIGNORE_DEFAULT.to_string();
    for section in scaffold::gitignore_sections_at(dir) {
        text.push('\n');
        text.push_str(section.heading);
        text.push('\n');
        for pattern in section.patterns {
            text.push_str(pattern);
            text.push('\n');
        }
    }
    text
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaffoldPreviewItem {
    pub path: String,
    pub exists: bool,
    pub kind: String,
}

/// Write the standard Tabtivity project scaffold into a directory: the
/// catalog's `default` docs (`services::scaffold`) and, for git projects, the
/// `.gitignore`. Never over anything already there.
///
/// When `with_git` is false the scaffold files are still written but no git
/// repository is initialized — used for "local, no git" projects (git_type
/// `"none"`).
pub fn scaffold_project(dir: &Path, with_git: bool) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;

    for doc in scaffold::defaults() {
        scaffold::create_doc_at(dir, doc)?;
    }
    if with_git {
        write_scaffold_file(&dir.join(".gitignore"), &gitignore_for(dir))?;
    }
    if with_git && !dir.join(".git").exists() {
        let _ = crate::services::git_init::init_repo(dir);
        // Give the fresh repo an initial commit so the scaffold (docs,
        // `.gitignore`) is TRACKED, not merely present. This is what makes a later
        // remote `extend` seed the host: git lockstep pairs by transferring
        // *committed* state (`init_pairing` → `reset --hard`), so an unborn HEAD
        // would leave the freshly-paired remote empty and untracked files (like
        // `AGENTS.md`) never ride the bundle. Only runs for a repo we
        // just created — an imported repo already has `.git`, so its history is
        // never touched.
        git_scaffold_commit(dir);
    }
    Ok(())
}

/// `skip_scaffold`'s half of `scaffold_project`: no template files, but a project
/// asked to be git still gets its repo. Deliberately no initial commit — the tree
/// is the user's own files (possibly huge), not a scaffold of ours to stage.
/// Best-effort like `scaffold_project`; callers downgrade the label if no `.git`.
fn init_repo_without_scaffold(dir: &Path, git_type: &str) {
    if git_type != "none" && !dir.join(".git").exists() {
        let _ = crate::services::git_init::init_repo(dir);
    }
}

/// Stage everything the `.gitignore` permits and create a single scaffold commit.
/// Best-effort: staging or the commit failing just leaves HEAD as it was. Respects
/// the user's configured git identity, falling back to a Tabtivity identity only when
/// git can't resolve one (fresh machine, no global `user.name`/`user.email`) so the
/// commit never silently fails for lack of a committer and leaves HEAD unborn.
pub(crate) fn git_scaffold_commit(dir: &Path) {
    // Hardened, hooks off: "extend to remote" seeds this commit in an existing
    // local repo, whose `.git/config` and hooks a fenced agent may have written.
    use crate::commands::git::hookless_git_command_in;
    use crate::services::git_bounded::BoundedOutput;
    let _ = hookless_git_command_in(dir, &["add", "-A"]).bounded_output();
    let committed = hookless_git_command_in(dir, &["commit", "-m", SCAFFOLD_COMMIT_MSG])
        .bounded_output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !committed {
        let mut args = SCAFFOLD_COMMIT_IDENTITY.to_vec();
        args.extend(["commit", "-m", SCAFFOLD_COMMIT_MSG]);
        let _ = hookless_git_command_in(dir, &args).bounded_output();
    }
}

/// The message of the one commit a scaffold is created with (here and on a
/// remote-only project's host, `services::remote_scaffold`).
pub(crate) const SCAFFOLD_COMMIT_MSG: &str = concat!("Initial ", crate::app_name!(), " scaffold");

/// The committer a scaffold commit falls back to when git resolves no identity
/// of its own (a fresh machine or host with no `user.name`/`user.email`), so
/// the commit never fails for lack of one and leaves HEAD unborn.
pub(crate) const SCAFFOLD_COMMIT_IDENTITY: [&str; 4] = [
    "-c",
    concat!("user.name=", crate::app_name!()),
    "-c",
    concat!("user.email=", crate::app_slug!(), "@localhost"),
];

/// True when `dir` is a git repo whose current branch is **unborn** (no commits
/// yet — `rev-parse HEAD` fails). Used to decide whether `extend` must seed an
/// initial commit before lockstep pairing. A missing/erroring git returns `false`
/// (don't force a commit when we can't tell), never a wipe.
fn git_head_unborn(dir: &Path) -> bool {
    use crate::services::git_bounded::BoundedOutput;
    crate::commands::git::hardened_git_command_in(dir, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .bounded_output()
        .map(|o| !o.status.success())
        .unwrap_or(false)
}

/// The [`gitignore_for`] patterns (the generic defaults plus the sections the
/// folder calls for) absent from `dir/.gitignore` — a missing file reports
/// every one. Read-only: this is the migration plan's preview
/// of what `ensure_gitignore_defaults` would append.
///
/// Anything but a regular file at that name (a link, dangling or not, or a
/// FIFO) is the project's and left alone, as every scaffold path is: it
/// reports nothing, so the plan and the repair go on with their other steps
/// instead of failing on it.
fn missing_gitignore_lines_at(dir: &Path) -> std::io::Result<Vec<String>> {
    let wanted = gitignore_for(dir);
    let defaults: Vec<&str> = wanted
        .lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect();
    let path = dir.join(".gitignore");
    if fs::symlink_metadata(&path).is_ok_and(|meta| !meta.file_type().is_file()) {
        return Ok(Vec::new());
    }
    let Some(existing) = read_project_gitignore(&path)? else {
        return Ok(defaults.into_iter().map(str::to_string).collect());
    };
    let existing_lines: HashSet<&str> = existing.lines().collect();
    Ok(defaults
        .into_iter()
        .filter(|l| !existing_lines.contains(l))
        .map(str::to_string)
        .collect())
}

/// The most of a project's `.gitignore` Tabtivity reads (and so rewrites).
const MAX_GITIGNORE_BYTES: u64 = 4 << 20;

/// A project's `.gitignore` as text, `None` when there is none. The project
/// tree is attacker-controlled (AGENTS.md): a link, FIFO or anything else
/// that is not a regular file is refused, and the read never follows a link
/// or blocks. Too large or not UTF-8 is refused too, never read as empty —
/// every caller writes the result back.
pub(crate) fn read_project_gitignore(path: &Path) -> std::io::Result<Option<String>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.file_type().is_file() => {
            return Err(std::io::Error::other(".gitignore is not a regular file"));
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    }
    crate::services::home_io::read_record_capped(path, MAX_GITIGNORE_BYTES)
        .map(Some)
        .ok_or_else(|| std::io::Error::other(".gitignore is not a readable UTF-8 file of at most 4 MB"))
}

/// Append any [`gitignore_for`] pattern missing from `dir/.gitignore` to the
/// end of the file, creating it fresh if absent. Existing lines are never
/// reordered or removed — this only ever adds patterns Tabtivity scaffolds by
/// default (e.g. a new one like `project.json` added after the project's
/// `.gitignore` was first written). Returns the patterns that were added.
fn ensure_gitignore_defaults(dir: &Path) -> std::io::Result<Vec<String>> {
    let missing = missing_gitignore_lines_at(dir)?;
    if missing.is_empty() {
        return Ok(vec![]);
    }
    let path = dir.join(".gitignore");
    let Some(mut updated) = read_project_gitignore(&path)? else {
        write_no_follow(&path, gitignore_for(dir).as_bytes(), true)?;
        return Ok(missing);
    };
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    for line in &missing {
        updated.push_str(line);
        updated.push('\n');
    }
    write_no_follow(&path, updated.as_bytes(), false)?;
    Ok(missing)
}

/// Write the default `dir/.gitignore` unless there is something at that name
/// — a dangling link included, whose target would land outside the project.
fn write_default_gitignore_if_missing(dir: &Path) -> std::io::Result<()> {
    match write_no_follow(&dir.join(".gitignore"), gitignore_for(dir).as_bytes(), true) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        other => other,
    }
}

/// Make sure `dir/.gitignore` ignores one of Tabtivity's own generated folders
/// (`tabtivity-screenshots/`, `tabtivity-emails/`) before anything is written into it.
///
/// Scaffold repair is the other way these patterns arrive, but it only runs when
/// the user asks for it — so a project scaffolded before the folder existed
/// would take its first saved screenshot or attachment into a tracked path and
/// stage it on the next `git add -A`. The write paths call this instead of
/// trusting that a repair happened.
///
/// Refuses any other folder: this appends to a file the user owns, so the set of
/// patterns it may add is closed. Returns whether a line was added. A project
/// with no `.gitignore` at all gets one holding just this pattern — a full
/// scaffold is `scaffold_project`'s job, not a side effect of saving a file.
pub fn ensure_generated_dir_ignored(dir: &Path, folder: &str) -> std::io::Result<bool> {
    // The old names too: a project that keeps its old folder
    // (`generated_dir_name`) is saved into under that name.
    let ours = [
        SCREENSHOTS_DIR,
        EMAILS_DIR,
        crate::brand::LEGACY_SCREENSHOTS_DIR,
        crate::brand::LEGACY_EMAILS_DIR,
    ];
    if !ours.contains(&folder) {
        return Ok(false);
    }
    let pattern = format!("{folder}/");
    let path = dir.join(".gitignore");
    // A project tree is attacker-controlled (AGENTS.md), and a committed
    // `.gitignore -> ~/.bashrc` would otherwise have this append a line to
    // whatever file the link names. Only a real file, or no file, is ours to
    // touch.
    let Some(existing) = read_project_gitignore(&path)? else {
        write_no_follow(&path, format!("{pattern}\n").as_bytes(), true)?;
        return Ok(true);
    };
    if existing.lines().any(|line| line.trim() == pattern) {
        return Ok(false);
    }
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(&pattern);
    updated.push('\n');
    write_no_follow(&path, updated.as_bytes(), false)?;
    Ok(true)
}

/// Write `bytes` to `path` without following a symlink at the final component:
/// `create_new` refuses anything already there (a dangling link included), and
/// otherwise `O_NOFOLLOW` refuses a link swapped in after the caller's check.
/// A FIFO swapped in is refused without waiting for a reader (`O_NONBLOCK`:
/// `ENXIO`), and an existing file is truncated only once the *opened* inode
/// is known to be a regular file.
pub fn write_no_follow(path: &Path, bytes: &[u8], create_new: bool) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true);
    if create_new {
        options.create_new(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(std::io::Error::other(format!("{} is not a regular file", path.display())));
    }
    if !create_new {
        file.set_len(0)?;
    }
    file.write_all(bytes)
}

/// Result of repairing one project's scaffold — which pieces were actually
/// missing and got filled in, so the caller can report something meaningful
/// instead of a silent no-op.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaffoldRepairReport {
    pub created_files: Vec<String>,
    /// Agent docs that were still an untouched legacy stub and got rewritten to
    /// the current canonical template. Reported separately from `created_files`
    /// because this is the one thing a repair *overwrites*, and the user should
    /// see which file it was.
    pub updated_files: Vec<String>,
    pub gitignore_lines_added: Vec<String>,
    pub git_initialized: bool,
}

impl ScaffoldRepairReport {
    fn is_empty(&self) -> bool {
        self.created_files.is_empty()
            && self.updated_files.is_empty()
            && self.gitignore_lines_added.is_empty()
            && !self.git_initialized
    }
}

/// Like `scaffold_project`, but for an **already-scaffolded** project whose
/// scaffold has drifted behind current defaults (e.g. a default doc was
/// deleted or a `.gitignore` pattern was added since). Fills in whatever is missing —
/// same never-overwrite rule for existing files — and additionally merges any
/// missing [`gitignore_for`] pattern into an already-present `.gitignore`
/// (plain `scaffold_project` leaves a pre-existing `.gitignore` untouched).
fn repair_project_scaffold_at(dir: &Path, with_git: bool) -> std::io::Result<ScaffoldRepairReport> {
    fs::create_dir_all(dir)?;

    let mut report = ScaffoldRepairReport::default();
    for doc in scaffold::defaults() {
        if scaffold::create_doc_at(dir, doc)? {
            report.created_files.push(doc.name.to_string());
        } else if scaffold::upgrade_doc_at(dir, doc)? {
            // Only `AGENTS.md` still holding an untouched earlier template.
            report.updated_files.push(doc.name.to_string());
        }
    }
    if with_git {
        report.gitignore_lines_added = ensure_gitignore_defaults(dir)?;
    }
    if with_git && !dir.join(".git").exists() {
        let _ = crate::services::git_init::init_repo(dir);
        // `.exists()`, not `is_dir()` (#23 I6): `.git` is a directory for a main repo
        // and a *file* in a linked worktree, so `is_dir` reported a worktree-rooted
        // project as having no repo at all.
        report.git_initialized = dir.join(".git").exists();
    }
    Ok(report)
}

/// Resolve the local, on-disk directory a project's scaffold lives in: the
/// project's own `directory` for a local project, or its local `mirror`
/// working copy for a mount-free remote project (the remote host tree is
/// never touched here — see `finish_import`/`create_project`). `None` when
/// there is no local target to repair (e.g. a remote project with no mirror
/// recorded yet, or a remote-only one, whose leftover `mirror` pointer is not a
/// copy it keeps and must not be written into).
pub(crate) fn scaffold_target_for_entry(entry: &ProjectEntry) -> Option<(PathBuf, bool)> {
    if crate::services::remote::entry_is_remote_only(entry) {
        return None;
    }
    let git_type = entry
        .extra
        .get("git_type")
        .and_then(Value::as_str)
        .unwrap_or("local");
    let with_git = git_type != "none";
    let target = if entry_is_remote(entry) {
        entry_mirror(entry)?
    } else {
        entry_directory(entry)?
    };
    Some((PathBuf::from(target), with_git))
}

/// Whether a materialized scaffold target needs repair. Kept separate from the
/// Tauri command so the exact warning rule can be covered without depending on
/// the user's persisted project list.
fn scaffold_is_missing_at(target: &Path, with_git: bool) -> bool {
    // Only a `default` doc counts, and anything at its name counts as present
    // (`scaffold::present_at`: a dangling link too). A template-state
    // `AGENTS.md` is *not* missing: every existing project holds an earlier
    // template, and the tag must not nag for a file the user never touched
    // (a repair still upgrades it, `scaffold::upgrade_doc_at`). `.git` is the
    // separate `git_type` axis and not counted.
    !scaffold::missing_defaults_at(target).is_empty()
        || (with_git && !scaffold::present_at(target, ".gitignore"))
}

/// A single project's scaffold-repair outcome, for the "Repair scaffold
/// files" UI action (per-project or bulk across all managed projects).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectScaffoldRepair {
    pub project_id: String,
    pub name: String,
    pub target_dir: String,
    pub report: ScaffoldRepairReport,
}

/// Repair one project's scaffold: fill in any default doc or `.gitignore`
/// pattern that is missing relative to current defaults. Safe to run repeatedly — every step is additive/idempotent.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn repair_project_scaffold(project_id: String) -> Result<ProjectScaffoldRepair, String> {
    app_core::rt::try_blocking("project", move || repair_project_scaffold_blocking(project_id)).await
}

pub fn repair_project_scaffold_blocking(project_id: String) -> Result<ProjectScaffoldRepair, String> {
    let entry = crate::services::remote::project_entry(&project_id)?;
    let (target, with_git) = scaffold_target_for_entry(&entry)
        .ok_or_else(|| "Project has no local scaffold target".to_string())?;
    let report = repair_project_scaffold_at(&target, with_git).map_err(|e| e.to_string())?;
    Ok(ProjectScaffoldRepair {
        project_id: entry.id,
        name: entry.name,
        target_dir: target.to_string_lossy().to_string(),
        report,
    })
}

/// Repair scaffold files across every managed project in one pass — the bulk
/// counterpart to `repair_project_scaffold`. Projects whose local target
/// directory doesn't exist yet (e.g. a remote project whose mirror hasn't
/// materialized) are silently skipped rather than erroring the whole batch.
/// Returns only the projects that actually needed a repair. Every project's
/// tree is read and written, so the pass runs on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn repair_all_project_scaffolds() -> Result<Vec<ProjectScaffoldRepair>, String> {
    app_core::rt::try_blocking("project", repair_all_project_scaffolds_blocking).await
}

pub fn repair_all_project_scaffolds_blocking() -> Result<Vec<ProjectScaffoldRepair>, String> {
    let list = crate::services::remote::projects()?;
    let mut results = Vec::new();
    for entry in list.iter() {
        let Some((target, with_git)) = scaffold_target_for_entry(entry) else {
            continue;
        };
        if !target.is_dir() {
            continue;
        }
        match repair_project_scaffold_at(&target, with_git) {
            Ok(report) if !report.is_empty() => results.push(ProjectScaffoldRepair {
                project_id: entry.id.clone(),
                name: entry.name.clone(),
                target_dir: target.to_string_lossy().to_string(),
                report,
            }),
            Ok(_) => {}
            Err(e) => eprintln!(
                "repair_all_project_scaffolds: '{}' ({}) failed: {e}",
                entry.name, entry.id
            ),
        }
    }
    Ok(results)
}

/// One-time-per-entry startup migration that brings legacy `projects.json`
/// entries fully in line with the current Tabtivity version. For each entry:
///
/// 1. `normalize_entry` canonicalizes its shape (backfill `directory`, map
///    legacy `git_type`). Entries it touches are *legacy* — written by an older
///    Tabtivity that predates those fields.
/// 2. Every legacy entry additionally gets its on-disk scaffold refreshed (the
///    same additive, never-overwrite repair as the manual "Repair scaffold
///    files" action), since a legacy project also predates current scaffold
///    defaults (newer docs, `.gitignore` patterns).
///
/// The normalized list is persisted once if anything changed, so the migration
/// is durable rather than re-derived on every load. Runs best-effort at startup
/// off the UI thread; every failure is logged and non-fatal.
pub fn migrate_legacy_projects() {
    let path = storage::projects_path();
    if !path.exists() {
        return;
    }
    let repairs = match patch_projects_list(|list| {
        let mut repairs = Vec::new();
        for entry in list.iter_mut() {
            if !normalize_entry(entry) {
                continue;
            }
            if let Some((target, with_git)) = scaffold_target_for_entry(entry) {
                repairs.push((entry.name.clone(), entry.id.clone(), target, with_git));
            }
        }
        Ok(repairs)
    }) {
        Ok(repairs) => repairs,
        Err(e) => {
            eprintln!("migrate_legacy_projects: read projects.json: {e}");
            return;
        }
    };
    for (name, id, target, with_git) in repairs {
        // Legacy entry: also fill in any scaffold piece it predates. Skipped
        // when there's no materialized local target yet (e.g. a remote project
        // whose mirror hasn't been created).
        if !target.is_dir() {
            continue;
        }
        match repair_project_scaffold_at(&target, with_git) {
            Ok(report) if !report.is_empty() => eprintln!(
                "migrate_legacy_projects: '{}' ({}) scaffold repaired: {:?}",
                name, id, report.created_files
            ),
            Ok(_) => {}
            Err(e) => eprintln!(
                "migrate_legacy_projects: '{}' ({}) scaffold repair failed: {e}",
                name, id
            ),
        }
    }
}

fn scaffold_preview(dir: &Path) -> Vec<ScaffoldPreviewItem> {
    // Anything at the path counts — a dangling symlink too — because that is
    // what `write_scaffold_file` keeps; `exists()` would call such a link
    // missing and promise a file the import then doesn't write.
    let present = |rel: &str| scaffold::present_at(dir, rel);
    let mut items = scaffold::defaults()
        .map(|doc| ScaffoldPreviewItem {
            path: doc.name.to_string(),
            exists: present(doc.name),
            kind: "file".to_string(),
        })
        .collect::<Vec<_>>();

    items.push(ScaffoldPreviewItem {
        path: ".gitignore".to_string(),
        exists: present(".gitignore"),
        kind: "file".to_string(),
    });
    items.push(ScaffoldPreviewItem {
        path: ".git".to_string(),
        // `.exists()`, not `is_dir()` (#23 I6): in a linked worktree `.git` is a file.
        // Reporting it **Missing** there invited a `git init` that would nest a second
        // repository inside somebody else's worktree.
        exists: dir.join(".git").exists(),
        kind: "directory".to_string(),
    });
    items
}

/// What an import of `source_dir` would add (see [`scaffold_preview`]). A stat
/// per scaffold file in a folder the user picked, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn preview_project_scaffold(source_dir: String) -> Result<Vec<ScaffoldPreviewItem>, String> {
    app_core::rt::try_blocking("project", move || preview_project_scaffold_blocking(source_dir)).await
}

fn preview_project_scaffold_blocking(source_dir: String) -> Result<Vec<ScaffoldPreviewItem>, String> {
    let source = PathBuf::from(source_dir);
    if !source.is_dir() {
        return Err("Source folder does not exist".to_string());
    }
    Ok(scaffold_preview(&source))
}

/// True when the scaffold target's `AGENTS.md` still holds no project guidance:
/// missing, empty, or an untouched template of any build
/// (`scaffold::agents_empty_at`, on the capped no-follow reader: a link or FIFO
/// planted as `AGENTS.md` is read as missing, never followed).
fn agents_empty_at(target: &Path) -> bool {
    scaffold::agents_empty_at(target)
}

/// True when a project's `AGENTS.md` still holds no project guidance (see
/// `agents_empty_at`) — drives the one-time agent-tab card that asks the user
/// to describe the project. A project with no materialized local scaffold
/// target yet (e.g. a remote project whose mirror hasn't been created)
/// reports `false` rather than a spurious "empty". Reads the project tree, so
/// on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_agents_empty(project_id: String) -> Result<bool, String> {
    app_core::rt::try_blocking("project", move || project_agents_empty_blocking(project_id)).await
}

fn project_agents_empty_blocking(project_id: String) -> Result<bool, String> {
    let Some(entry) = crate::services::remote::projects()?.iter().find(|p| p.id == project_id).cloned() else {
        return Ok(false);
    };
    let Some((target, _)) = scaffold_target_for_entry(&entry) else {
        return Ok(false);
    };
    if !target.is_dir() {
        return Ok(false);
    }
    Ok(agents_empty_at(&target))
}

/// True when a project is missing one or more scaffold pieces (a default doc
/// or — for git-backed projects only — `.gitignore`) — drives the "no scaffold" tag in the pill hover overlay.
/// `.gitignore` is a git-axis artifact, so it is not required of `git_type:
/// "none"` projects (which never get one written, see `scaffold_project`).
/// `.git` is likewise excluded: git presence is the separate `git_type` axis. A
/// project with no materialized local scaffold target yet (e.g. a remote project
/// whose mirror hasn't been created) reports `false` rather than a spurious
/// "missing". Reads the project tree, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_scaffold_missing(project_id: String) -> Result<bool, String> {
    app_core::rt::try_blocking("project", move || project_scaffold_missing_blocking(project_id)).await
}

fn project_scaffold_missing_blocking(project_id: String) -> Result<bool, String> {
    let Some(entry) = crate::services::remote::projects()?.iter().find(|p| p.id == project_id).cloned() else {
        return Ok(false);
    };
    let Some((target, with_git)) = scaffold_target_for_entry(&entry) else {
        return Ok(false);
    };
    if !target.is_dir() {
        return Ok(false);
    }
    Ok(scaffold_is_missing_at(&target, with_git))
}

// ── Step-by-step project migration ─────────────────────────────────────────

/// One proposed change of the "Migrate project" flow. The dialog renders each
/// step with what it would do and the user accepts or declines it; `id` is what
/// an accepting `project_migration_apply` call echoes back. Kinds:
/// `entry` (normalize the projects.json entry), `createFile`, `upgradeStub`,
/// `gitignore`, `gitInit`.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationStep {
    pub id: String,
    pub kind: String,
    /// The project-relative file the step touches, when it touches one.
    pub path: Option<String>,
    /// Human-readable specifics (gitignore patterns to append, entry fields
    /// that change) — data, not prose: the frontend owns the wording.
    pub details: Vec<String>,
}

/// The dry-run answer to "what would migrating this project change" — a list
/// the user reviews step by step. Empty `steps` means already up to date.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationPlan {
    pub project_id: String,
    pub name: String,
    /// The local dir scaffold steps would run in; `None` when no local target
    /// has materialized yet (then only the `entry` step can be offered).
    pub target_dir: Option<String>,
    pub steps: Vec<MigrationStep>,
}

/// What one apply actually changed. `report` reuses the repair shape so the
/// summary code is shared with "Repair scaffold files".
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationApplyReport {
    pub entry_normalized: bool,
    pub report: ScaffoldRepairReport,
}

/// What `normalize_entry` would change on this entry, as `field: old → new`
/// lines — computed by running the real normalizer on a clone and diffing, so
/// the preview can never drift from what an accepted `entry` step applies.
fn entry_migration_details(entry: &ProjectEntry) -> Vec<String> {
    let mut probe = entry.clone();
    if !normalize_entry(&mut probe) {
        return vec![];
    }
    let mut details = Vec::new();
    for key in ["directory", "git_type"] {
        let before = entry.extra.get(key).and_then(Value::as_str);
        let after = probe.extra.get(key).and_then(Value::as_str);
        if before != after {
            details.push(match before {
                Some(b) => format!("{key}: {b} → {}", after.unwrap_or("")),
                None => format!("{key} → {}", after.unwrap_or("")),
            });
        }
    }
    details
}

/// The scaffold-side migration steps for one materialized target dir — the
/// same conditions `repair_project_scaffold_at` acts on, read-only and one
/// step per piece so each can be accepted or declined on its own.
fn migration_steps_at(dir: &Path, with_git: bool) -> std::io::Result<Vec<MigrationStep>> {
    let mut steps = Vec::new();
    for doc in scaffold::defaults() {
        let name = doc.name;
        match scaffold::read_scaffold_doc(&dir.join(name)) {
            Some(existing) => {
                if doc.upgradable() && existing != doc.template && doc.is_untouched(&existing) {
                    steps.push(MigrationStep {
                        id: format!("stub:{name}"),
                        kind: "upgradeStub".to_string(),
                        path: Some(name.to_string()),
                        details: vec![],
                    });
                }
            }
            None => {
                if !scaffold::present_at(dir, name) {
                    steps.push(MigrationStep {
                        id: format!("file:{name}"),
                        kind: "createFile".to_string(),
                        path: Some(name.to_string()),
                        details: vec![],
                    });
                }
            }
        }
    }
    if with_git {
        let missing = missing_gitignore_lines_at(dir)?;
        if !missing.is_empty() {
            steps.push(MigrationStep {
                id: "gitignore".to_string(),
                kind: "gitignore".to_string(),
                path: Some(".gitignore".to_string()),
                details: missing,
            });
        }
        // `.exists()`, not `is_dir()`: a linked worktree's `.git` is a file
        // (#23 I6) and must not invite a nested `git init`.
        if !dir.join(".git").exists() {
            steps.push(MigrationStep {
                id: "git_init".to_string(),
                kind: "gitInit".to_string(),
                path: None,
                details: vec![],
            });
        }
    }
    Ok(steps)
}

/// Apply the **accepted** scaffold steps only. Every condition is re-checked
/// against the disk (the plan is a snapshot and the tree can move under it),
/// so a stale accept degrades to a no-op rather than an overwrite — the
/// never-overwrite rule of `repair_project_scaffold_at` holds per step.
fn apply_migration_steps_at(
    dir: &Path,
    with_git: bool,
    accepted: &HashSet<String>,
) -> std::io::Result<ScaffoldRepairReport> {
    fs::create_dir_all(dir)?;
    let mut report = ScaffoldRepairReport::default();
    for doc in scaffold::defaults() {
        let name = doc.name;
        if accepted.contains(&format!("file:{name}")) {
            if scaffold::create_doc_at(dir, doc)? {
                report.created_files.push(name.to_string());
            }
        } else if accepted.contains(&format!("stub:{name}")) && scaffold::upgrade_doc_at(dir, doc)? {
            report.updated_files.push(name.to_string());
        }
    }
    if with_git && accepted.contains("gitignore") {
        report.gitignore_lines_added = ensure_gitignore_defaults(dir)?;
    }
    if with_git && accepted.contains("git_init") && !dir.join(".git").exists() {
        let _ = crate::services::git_init::init_repo(dir);
        report.git_initialized = dir.join(".git").exists();
    }
    Ok(report)
}

/// Dry-run for the "Migrate project" dialog: everything an old project is
/// missing relative to the current Tabtivity state, one step per piece. Changes
/// nothing. Every scaffold file of the project tree is read, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_migration_plan(project_id: String) -> Result<MigrationPlan, String> {
    app_core::rt::try_blocking("project", move || project_migration_plan_blocking(project_id)).await
}

pub fn project_migration_plan_blocking(project_id: String) -> Result<MigrationPlan, String> {
    let entry = crate::services::remote::project_entry(&project_id)?;
    let mut steps = Vec::new();
    let entry_details = entry_migration_details(&entry);
    if !entry_details.is_empty() {
        steps.push(MigrationStep {
            id: "entry".to_string(),
            kind: "entry".to_string(),
            path: None,
            details: entry_details,
        });
    }
    let mut target_dir = None;
    if let Some((target, with_git)) = scaffold_target_for_entry(&entry) {
        if target.is_dir() {
            steps.extend(migration_steps_at(&target, with_git).map_err(|e| e.to_string())?);
            target_dir = Some(target.to_string_lossy().to_string());
        }
    }
    Ok(MigrationPlan {
        project_id: entry.id,
        name: entry.name,
        target_dir,
        steps,
    })
}

/// Apply the steps the user accepted (by id, from `project_migration_plan`).
/// Declined steps are simply absent from `accepted` and nothing runs for them.
/// The scaffold step writes into the project tree, so the body runs on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_migration_apply(
    project_id: String,
    accepted: Vec<String>,
) -> Result<MigrationApplyReport, String> {
    app_core::rt::try_blocking("project", move || project_migration_apply_blocking(project_id, accepted)).await
}

pub fn project_migration_apply_blocking(
    project_id: String,
    accepted: Vec<String>,
) -> Result<MigrationApplyReport, String> {
    let accepted: HashSet<String> = accepted.into_iter().collect();
    let mut entry_normalized = false;
    if accepted.contains("entry") {
        entry_normalized = patch_projects_list(|list| {
            let entry = list
                .iter_mut()
                .find(|p| p.id == project_id)
                .ok_or_else(|| format!("project '{project_id}' not found"))?;
            Ok(normalize_entry(entry))
        })?;
    }
    // Re-read after the entry step: normalization can backfill the very
    // `directory` the scaffold target resolves from.
    let entry = crate::services::remote::project_entry(&project_id)?;
    let mut report = ScaffoldRepairReport::default();
    if let Some((target, with_git)) = scaffold_target_for_entry(&entry) {
        if target.is_dir() {
            report =
                apply_migration_steps_at(&target, with_git, &accepted).map_err(|e| e.to_string())?;
        }
    }
    Ok(MigrationApplyReport {
        entry_normalized,
        report,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectRequest {
    pub name: String,
    pub directory: String,
    pub description: Option<String>,
    pub git_type: Option<String>,
    /// Which hosting service a `remote-*` project is pushed to ("github" /
    /// "gitlab"), when the creation already knows — a clone/fork import reads it
    /// off the repository URL. Ignored for any other `git_type`.
    #[serde(default)]
    pub git_provider: Option<String>,
    /// Skip writing the Tabtivity scaffold (and `git init`) — for new projects
    /// that should start empty. `project.json` is still created so the project
    /// registers normally.
    #[serde(default)]
    pub skip_scaffold: bool,
    /// When present the project is remote: `directory` is ignored and the
    /// project root becomes the local sshfs mountpoint for `remote`.
    #[serde(default)]
    pub remote: Option<RemoteSpec>,
    /// The new remote project keeps **no local copy** (Remote-only,
    /// `docs/done/remote_only_projects_plan.md`): no mirror, every tab and git on the
    /// host. The one way the renderer asks for the posture: a `remote_only` sent
    /// inside `remote` is dropped ([`strip_renderer_posture`]), and only the
    /// backend writes the spec field ([`apply_requested_posture`]). Ignored
    /// without `remote`, and for a VM (remote-only already).
    #[serde(default)]
    pub remote_only: bool,
    /// Remote projects only: the user-chosen parent directory for the local
    /// mirror (the dialog's "Local location"). The mirror lands at
    /// `<mirror_parent>/<name>`. Absent → the default `projects-ssh` root.
    #[serde(default)]
    pub mirror_parent: Option<String>,
    /// When present (and enabled), the project is a **VM project**
    /// (`docs/vm_projects_plan.md`): the whole tree lives inside a locally
    /// booted QEMU/KVM guest, and a `remote` spec pointing at the VM's
    /// forwarded loopback port is synthesized here — the caller never supplies
    /// one. Chosen at creation only (the boundary is a data move, not a
    /// toggle). Mutually exclusive with `remote`.
    #[serde(default)]
    pub vm: Option<crate::schema::project::VmSpec>,
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn create_project(req: CreateProjectRequest) -> Result<ProjectEntry, String> {
    app_core::rt::try_blocking("project", move || create_project_blocking(req)).await
}

/// A renderer-sent spec never carries the posture: `remote_only` is the
/// backend's to write (from a request's top-level `remoteOnly`, or a
/// conversion), so one arriving inside `remote` is dropped before anything
/// stores it (`docs/done/remote_only_projects_plan.md`, engine rule 1).
fn strip_renderer_posture(remote: Option<&mut RemoteSpec>) {
    if let Some(remote) = remote {
        remote.remote_only = None;
    }
}

/// The one place a creation or import writes the posture: the request's
/// top-level `remoteOnly` becomes `spec.remote_only = Some(true)`, called right
/// after [`strip_renderer_posture`] so nothing the renderer put inside `remote`
/// survives. A VM request is left alone (remote-only already, and its
/// `remote_only` is never written), as is a request without `remote`.
fn apply_requested_posture(remote: Option<&mut RemoteSpec>, remote_only: bool, is_vm: bool) {
    if let Some(remote) = remote {
        if remote_only && !is_vm {
            remote.remote_only = Some(true);
        }
    }
}

/// What creating a project does on this machine, decided once from the request
/// so each kind's row is unit-tested ([`remote_creation_plan`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CreationPlan {
    /// Best-effort `mkdir -p` of the host root (plain Remote, remote-only).
    mkdir_host: bool,
    /// A local mirror is resolved, recorded and created.
    mirror: bool,
    /// The scaffold (and its `git init` + commit) is written on this machine:
    /// into the mirror of a plain Remote, into the folder of a local project.
    local_scaffold: bool,
    /// Lockstep may be armed (still only when the mirror really is a repo).
    arm_lockstep: bool,
    /// The honesty rule: a requested git that left no local `.git` downgrades
    /// the label. Off where the repo is made on the host, not here.
    check_local_git: bool,
}

/// Run `act` against a host the user named in the dialog they just submitted. No
/// project is connected there yet to vouch for it, so a host tagged HPC would refuse
/// the ssh as Tabtivity dialling by itself.
fn asked_of_host<T>(spec: &RemoteSpec, act: impl FnOnce(&RemoteSpec) -> T) -> T {
    let _dial = crate::services::ssh_common::user_dial(&spec.user, &spec.host, spec.port);
    act(spec)
}

/// [`CreationPlan`] for a request whose posture was already applied
/// ([`apply_requested_posture`], or the VM's synthesized spec). A VM project
/// and a remote-only one keep nothing local but `project.json`: no mirror, no
/// local scaffold, no lockstep, no local `.git` check (the repo is made on the
/// host later — the in-guest clone or init for a VM, `remote_project_init_host`
/// for remote-only). They differ only in the host `mkdir`: a VM's host does not
/// exist yet.
fn remote_creation_plan(req: &CreateProjectRequest, is_vm: bool) -> CreationPlan {
    let Some(remote) = req.remote.as_ref() else {
        return CreationPlan {
            mkdir_host: false,
            mirror: false,
            local_scaffold: !req.skip_scaffold,
            arm_lockstep: false,
            check_local_git: true,
        };
    };
    if is_vm || remote.is_remote_only() {
        return CreationPlan {
            mkdir_host: !is_vm,
            mirror: false,
            local_scaffold: false,
            arm_lockstep: false,
            check_local_git: false,
        };
    }
    CreationPlan {
        mkdir_host: true,
        mirror: true,
        local_scaffold: !req.skip_scaffold,
        arm_lockstep: true,
        // A remote `skip_scaffold` leaves its mirror repo-less on purpose
        // (lockstep keys off that), so there is nothing to check.
        check_local_git: !req.skip_scaffold,
    }
}

pub fn create_project_blocking(mut req: CreateProjectRequest) -> Result<ProjectEntry, String> {
    let id = uuid_v4();
    let is_vm = req.vm.as_ref().is_some_and(|v| v.enabled);
    strip_renderer_posture(req.remote.as_mut());
    apply_requested_posture(req.remote.as_mut(), req.remote_only, is_vm);

    // A VM project IS a remote project (the one architectural decision of
    // `docs/vm_projects_plan.md`): synthesize its RemoteSpec here. Host and
    // port are placeholders until the first boot rewrites them
    // (`services::vm::record_vm_endpoint`); `key_auth`/`auto_connect` are by
    // construction — the per-VM keypair authenticates, and boot-on-activate
    // rides the ordinary armed auto-connect path with no prompt possible.
    if is_vm {
        if req.remote.is_some() {
            return Err("a VM project cannot also have an SSH remote".to_string());
        }
        req.remote = Some(RemoteSpec {
            user: Some(crate::services::vm::VM_USER.to_string()),
            host: "127.0.0.1".to_string(),
            port: None,
            remote_path: crate::services::vm::VM_PROJECT_DIR.to_string(),
            openvpn: None,
            auto_connect: Some(true),
            key_auth: Some(true),
            persist_sessions: None,
            agent_dir: None,
            vm: Some(true),
            remote_only: None,
            label: Some("VM".to_string()),
            extra: HashMap::new(),
        });
    }

    // Refuse a site another project already owns — BEFORE any of the filesystem
    // work below (a remote `mkdir`, a scaffold, a `git init`). "New project"
    // pointed at a folder that is already a project used to register a second
    // entry straight over the first, and scaffold it while it was at it.
    let registered = read_projects_list()?;
    // VM projects are exempt from the duplicate gate: every one synthesizes
    // the same loopback target + in-guest path, but each names its own,
    // freshly created virtual machine — the site can never collide.
    if !is_vm {
        let site = match req.remote.as_ref() {
            Some(spec) => ProjectSite::Remote { spec },
            None => ProjectSite::Local {
                dir: &req.directory,
            },
        };
        if let Some(conflict) = find_project_conflict(&registered, &site, None) {
            return Err(conflict_message(&conflict));
        }
    }

    // A new local project gets a folder of its own (`claim_new_project_dir`),
    // claimed before anything is written. Should creation fail after that, the
    // folder — holding nothing but what this call put there — is removed again,
    // so a retry isn't refused by the remains of the failed attempt.
    let claimed = match req.remote {
        None => {
            let dir = PathBuf::from(&req.directory);
            claim_new_project_dir(&dir)?;
            Some(dir)
        }
        Some(_) => None,
    };
    let created = create_claimed_project(req, id, &registered, is_vm);
    if created.is_err() {
        if let Some(dir) = claimed {
            let _ = fs::remove_dir_all(&dir);
        }
    }
    created
}

/// `create_project_blocking` past its gates: the site is free and, for a local
/// project, its folder was just created empty by `claim_new_project_dir`.
fn create_claimed_project(
    req: CreateProjectRequest,
    id: String,
    registered: &ProjectsList,
    is_vm: bool,
) -> Result<ProjectEntry, String> {
    let plan = remote_creation_plan(&req, is_vm);
    // Mount-free remote: a remote project's `directory` is a LOCAL per-project
    // state dir that holds its `project.json` (tabs/time/etc.); the project's
    // actual tree lives on the host at `remote.remote_path` and is reached over
    // SFTP/SSH. Best-effort create that remote root so agent tabs / git can `cd`
    // into it (key/agent auth — a password-auth host may need it to pre-exist).
    // Local projects use the chosen directory unchanged.
    let dir = match req.remote.as_ref() {
        Some(remote) => {
            // A VM project's host doesn't exist yet — its project dir is
            // created by cloud-init at first boot, so there is nothing to
            // mkdir over SSH here.
            if plan.mkdir_host {
                if let Err(e) = asked_of_host(remote, crate::services::ssh_exec::remote_mkdir_p) {
                    eprintln!(
                        "create_project: remote mkdir '{}' failed (create it on the host if needed): {e}",
                        remote.remote_path
                    );
                }
            }
            remote_project_state_dir(&id)
        }
        None => PathBuf::from(&req.directory),
    };
    let directory = dir.to_string_lossy().to_string();

    let mut git_type = normalize_git_type(req.git_type.as_deref().unwrap_or("local"));

    // Remote projects mirror into `<name>` under the chosen "Local location"
    // (`mirror_parent`), defaulting to the top-level `tabtivity/projects-ssh/` root;
    // relocatable later. None for local projects — and None for VM projects,
    // whose sync posture is the *inverse* of a network remote's
    // (`docs/vm_projects_plan.md`, "Sync posture"): remote-only by default,
    // zero agent-written bytes on the host, a mirror only ever by explicit
    // later opt-in. None for a remote-only project too: it keeps no local copy
    // at all (`docs/done/remote_only_projects_plan.md`), and its scaffold and repo
    // are made on the host by `remote_project_init_host` after the first connect.
    let mirror = if plan.mirror {
        req.remote.as_ref().map(|_| {
            resolve_remote_mirror(req.mirror_parent.as_deref(), &req.name, &id, registered)
        })
    } else {
        None
    };

    // A remote project's local `directory` only holds project.json (created
    // below); its scaffold belongs in the local **mirror** twin — the working
    // copy the user edits and local-on-remote tabs cwd into. Bytes reach the
    // host only on an explicit manual push (SSH-sync is PULL-only / no-clobber),
    // so scaffolding the mirror is safe and never touches the host tree here.
    if req.remote.is_some() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Every remote project has an always-present local mirror twin, created
        // up front so a local-on-remote tab can cwd into it immediately. Scaffold
        // it like a local project (honoring skip_scaffold); manual sync pushes it.
        if let Some(mirror) = &mirror {
            let mirror_dir = Path::new(mirror);
            if plan.local_scaffold {
                scaffold_project(mirror_dir, git_type != "none").map_err(|e| e.to_string())?;
            } else {
                let _ = std::fs::create_dir_all(mirror_dir);
            }
        }
    } else if plan.local_scaffold {
        scaffold_project(&dir, git_type != "none").map_err(|e| e.to_string())?;
    } else {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        if !is_vm {
            init_repo_without_scaffold(&dir, &git_type);
        }
    }

    // The git label must reflect reality. `scaffold_project`'s `git init` is
    // best-effort (its exit status is swallowed), so a project can be scaffolded
    // with `git_type` `local`/`remote-*` while no repo actually got created (git
    // missing, permission denied, a read-only tree). Mirror the remote branch of
    // `finish_import`: if git was requested but no `.git` exists after scaffolding,
    // downgrade to `none` rather than label the project git — least of all
    // `remote-private`, whose pill shows a hosting badge — with no repo on disk.
    // `.exists()` (not `is_dir`) is deliberate: `.git` is a *file* in a linked
    // worktree. A local `skip_scaffold` skips the template files but still inits
    // the repo, so it is checked the same way; a remote one leaves its mirror
    // repo-less on purpose (lockstep below keys off that), so it is left untouched.
    // …except a VM or remote-only project, which has no local tree at all to
    // check — its repo materializes on the host (the in-VM clone or a `git init`
    // there; `remote_project_init_host`, which applies the same downgrade).
    if git_type != "none" && plan.check_local_git {
        let git_target = mirror.as_deref().map(Path::new).unwrap_or(dir.as_path());
        if !git_target.join(".git").exists() {
            eprintln!(
                "create_project: git init in '{}' failed; recording git_type=none so the \
                 project is not labeled git (or remote-private) without a repo",
                git_target.display()
            );
            git_type = "none".to_string();
        }
    }

    let now = chrono_now();
    let description = clean_description(req.description);
    // Resolved after the downgrade above, so a project whose `git init` failed
    // never carries a hosting provider for a repo it doesn't have.
    let git_provider = normalize_git_provider(req.git_provider.as_deref(), &git_type);

    let project = Project {
        id: id.clone(),
        name: req.name.clone(),
        directory: directory.clone(),
        description: description.clone(),
        git_type: Some(git_type.clone()),
        git_provider: git_provider.clone(),
        created_at: Some(now),
        remote: req.remote.clone(),
        mirror: mirror.clone(),
        vm: req.vm.clone(),
        ..Default::default()
    };

    let project_file = dir.join("project.json");
    storage::write_json(&project_file, &project).map_err(|e| e.to_string())?;

    // Register in the global list.
    let mut extra = project_extra(
        directory.clone(),
        git_type,
        git_provider,
        description,
        req.remote.as_ref(),
        mirror.as_deref(),
    );
    // Mirror the VM spec into the pill-list entry (like `remote`/`sandbox`) —
    // the always-local copy `services::vm` trusts.
    if let Some(vm_spec) = req.vm.as_ref().filter(|v| v.enabled) {
        if let Ok(value) = serde_json::to_value(vm_spec) {
            extra.insert("vm".to_string(), value);
        }
    }

    let entry = patch_projects_list(|list| {
        if !is_vm {
            let site = match req.remote.as_ref() {
                Some(spec) => ProjectSite::Remote { spec },
                None => ProjectSite::Local {
                    dir: &req.directory,
                },
            };
            if let Some(conflict) = find_project_conflict(list, &site, None) {
                return Err(conflict_message(&conflict));
            }
        }
        let entry = ProjectEntry {
            id: id.clone(),
            name: req.name.clone(),
            status: "inactive".to_string(),
            position: next_position(list),
            local_file: project_file.to_string_lossy().to_string(),
            extra,
        };
        list.push(entry.clone());
        Ok(entry)
    })?;
    if is_vm {
        // Until its guest answers, a failed VM may be discarded whole.
        crate::services::vm::mark_created(&id);
    }

    // Lockstep on by default for a git-backed remote project — the same call
    // `extend_project_to_remote` makes, for the same reason: the host root was
    // just created (empty), and the mirror was scaffolded with an initial commit,
    // so the first pass can only be a one-directional seed, never a divergence.
    // If the user instead pointed at a host dir that already holds differing
    // files, pairing refuses and asks (`pairing_conflict`) rather than clobbering.
    //
    // Gated on the mirror *actually* being a repo rather than on `git_type` alone:
    // `skip_scaffold` creates the mirror without `git init`, and lockstep on a
    // repo-less mirror has no history to seed from. Best-effort — a write failure
    // just leaves lockstep off (its default), never fails project creation.
    if let Some(mirror) = mirror.as_deref().filter(|_| plan.arm_lockstep) {
        // `is_dir()` here is DELIBERATE, unlike the two `.exists()` fixes above (#23 I6):
        // a mirror whose `.git` is a *file* is a linked worktree, and lockstep against a
        // worktree would `reset --hard` a branch backed by an object store the parent
        // and every sibling worktree share. Staying off is the right outcome; this
        // comment is so the next reader knows it is the intended one.
        if Path::new(mirror).join(".git").is_dir() {
            let state = crate::services::git_peer::GitPeerState {
                enabled: true,
                ..Default::default()
            };
            if let Err(e) = crate::services::git_peer::save_state(&id, &state) {
                eprintln!(
                    "create_project: could not enable lockstep for '{id}' \
                     (leaving it off; user can toggle it on): {e}"
                );
            }
        }
    }

    Ok(entry)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProjectRequest {
    pub source_dir: String,
    pub name: String,
    pub description: Option<String>,
    pub git_type: Option<String>,
    /// Which hosting service a `remote-*` project is pushed to ("github" /
    /// "gitlab") — the import dialog fills it from the clone/fork URL, so a
    /// cloned repo carries its host without waiting for the origin sniff.
    #[serde(default)]
    pub git_provider: Option<String>,
    pub mode: String,
    pub scaffold_fill_modes: Option<HashMap<String, String>>,
    pub manual_validation_confirmed: Option<bool>,
    /// Skip writing the Tabtivity scaffold files — for importing projects that
    /// already carry their own. A git `git_type` still gets its repo (no initial
    /// commit), and `project.json` is still created/updated so the project
    /// registers normally.
    #[serde(default)]
    pub skip_scaffold: bool,
    /// When present the project is remote: `source_dir` is the already-mounted
    /// remote directory and the only supported `mode` is "keep".
    #[serde(default)]
    pub remote: Option<RemoteSpec>,
    /// The new remote project keeps **no local copy** (Remote-only,
    /// `docs/done/remote_only_projects_plan.md`): no mirror, every tab and git on the
    /// host. The one way the renderer asks for the posture: a `remote_only` sent
    /// inside `remote` is dropped ([`strip_renderer_posture`]), and only the
    /// backend writes the spec field ([`apply_requested_posture`]). Ignored
    /// without `remote`, and for a VM (remote-only already).
    #[serde(default)]
    pub remote_only: bool,
    /// Remote imports only: the user-chosen parent directory for the local
    /// mirror (the dialog's "Local location"). The mirror lands at
    /// `<mirror_parent>/<name>`. Absent → the default `projects-ssh` root.
    #[serde(default)]
    pub mirror_parent: Option<String>,
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn import_project(req: ImportProjectRequest) -> Result<ProjectEntry, String> {
    app_core::rt::try_blocking("project", move || import_project_blocking(req)).await
}

pub fn import_project_blocking(mut req: ImportProjectRequest) -> Result<ProjectEntry, String> {
    strip_renderer_posture(req.remote.as_mut());
    // An import never makes a VM project.
    apply_requested_posture(req.remote.as_mut(), req.remote_only, false);
    if req.name.trim().is_empty() {
        return Err("Project name is invalid".to_string());
    }

    let id = uuid_v4();

    // Refuse a site another project already owns, BEFORE the mode dispatch below
    // moves or copies anything. Ordering is the whole point: the move used to run
    // first and `finish_import` checked only the *destination*, so re-importing a
    // registered folder under a different name moved the tree out from under the
    // original entry and left it pointing at a path that no longer existed.
    //
    // `copy` is deliberately exempt: it duplicates the tree into a new directory
    // and leaves the source registered and intact, so the result is a genuinely
    // separate project — "start a variant from this one" is a real thing to want.
    // `keep` and `move` both end up on the source tree itself.
    let registered = read_projects_list()?;
    if req.mode != "copy" {
        let site = match req.remote.as_ref() {
            Some(spec) => ProjectSite::Remote { spec },
            None => ProjectSite::Local {
                dir: &req.source_dir,
            },
        };
        if let Some(conflict) = find_project_conflict(&registered, &site, None) {
            return Err(conflict_message(&conflict));
        }
    }

    if let Some(remote) = req.remote.clone() {
        if req.mode != "keep" {
            return Err(
                "Remote imports must use 'keep' mode (copy/move are not supported)".to_string(),
            );
        }
        // Mount-free: the user browsed to an existing remote directory, so there
        // is nothing to create on the host. The project's `directory` is a LOCAL
        // per-project state dir that holds its project.json; the tree stays on the
        // host (`remote.remote_path`) and is reached over SFTP/SSH.
        let local = remote_project_state_dir(&id);
        std::fs::create_dir_all(&local).map_err(|e| e.to_string())?;
        return finish_import(req, id, local, Some(remote));
    }

    let source = PathBuf::from(&req.source_dir);
    if !source.is_dir() {
        return Err("Source folder does not exist".to_string());
    }

    if matches!(req.mode.as_str(), "copy" | "move") && req.manual_validation_confirmed != Some(true)
    {
        return Err("Copy and move imports require manual validation".to_string());
    }
    // Before a copy or move: `finish_import` writes its project over the
    // folder's `project.json`, so one it would refuse stops the import here.
    project_json_to_adopt(&source.join("project.json"))?;

    let target = match req.mode.as_str() {
        "keep" => source,
        "copy" | "move" => {
            let safe = sanitize_name(&req.name);
            if safe.is_empty() {
                return Err("Project name is invalid".to_string());
            }
            let dest = projects_root().join(safe);
            if dest.exists() {
                return Err(format!("Destination '{}' already exists", dest.display()));
            }
            if req.mode == "copy" {
                copy_dir_all(&source, &dest)?;
            } else {
                fs::create_dir_all(projects_root()).map_err(|e| e.to_string())?;
                // `dest` was checked absent above. A cross-drive move keeps the
                // folder's `.git` (the duplicate-style copy used to drop it and
                // then delete the source).
                move_fresh_tree(&source, &dest, "the folder", crate::paths::rename_settled)?;
            }
            dest
        }
        other => return Err(format!("Unknown import mode: {other}")),
    };

    finish_import(req, id, target, None)
}

/// Drop every field of an *adopted* `project.json` that Tabtivity later reads back as
/// executable intent, keeping only the descriptive ones.
///
/// Importing a folder (or cloning/forking a repo) adopts whatever `project.json`
/// the tree happens to ship. That file is written by whoever wrote the tree, and
/// several of its fields are commands Tabtivity runs on the **host**, unprompted:
///
/// - `open_apps` — auto-launched on every project activation
///   (`services::restore_service`, which now also allowlists each entry);
/// - `tab_layout` / `tab_groups` — restored tabs whose `cmd`/`args`/`env`/`cwd`/
///   `location` become a `pty_spawn` (`services::terminal_service` sanitizes what
///   survives, but a foreign layout has no business being adopted at all);
/// - `sandbox` — the container spec, including a repo-supplied `dockerfile` that
///   `docker build`s as root, and `network`;
/// - `default_apps` — the per-extension handler `open_file` resolves;
/// - `python_interpreter` — the binary the viewer's Run/Debug executes.
///
/// The user re-establishes any of these in two clicks, so dropping them is the
/// safe direction. Pure, so the policy is unit-tested.
fn strip_untrusted_project_fields(project: &mut Project) {
    project.open_apps = None;
    project.tab_layout = None;
    project.tab_groups = None;
    project.open_tab_sessions = None;
    project.sandbox = None;
    project.default_apps = None;
    project.python_interpreter = None;
}

/// Shared tail of `import_project`: scaffold over `target`, build/merge the
/// `project.json`, register the entry in `projects.json`, and return it.
/// `remote` is `Some` for remote imports (where `target` is the mountpoint).
fn finish_import(
    req: ImportProjectRequest,
    id: String,
    target: PathBuf,
    remote: Option<RemoteSpec>,
) -> Result<ProjectEntry, String> {
    let _scaffold_fill_modes = req.scaffold_fill_modes.unwrap_or_default();

    let directory = target.to_string_lossy().to_string();
    let project_file = target.join("project.json");
    let project_file_s = project_file.to_string_lossy().to_string();

    let list = read_projects_list()?;
    // The second half of the gate: `import_project` checked the *source* before
    // touching the disk, this checks where the import actually landed (which for
    // copy/move is a different directory). Both go through the one resolver, so a
    // trailing slash or a symlink cannot slip a duplicate past either of them.
    let site = match remote.as_ref() {
        Some(spec) => ProjectSite::Remote { spec },
        None => ProjectSite::Local { dir: &directory },
    };
    if let Some(conflict) = find_project_conflict(&list, &site, None) {
        return Err(conflict_message(&conflict));
    }

    // Read before anything is written, so a refused one stops a clean import.
    let adopted = project_json_to_adopt(&project_file)?;

    let mut git_type = normalize_git_type(req.git_type.as_deref().unwrap_or("local"));

    // Scaffold only LOCAL imports onto their (local) tree. A remote import's
    // `target` is the local per-project state dir (project.json only); its tree
    // already exists on the host, so no local scaffold is written there.
    if remote.is_none() {
        if req.skip_scaffold {
            init_repo_without_scaffold(&target, &git_type);
        } else {
            scaffold_project(&target, git_type != "none").map_err(|e| e.to_string())?;
        }
        // Same honesty rule as the remote branch below: `scaffold_project`'s
        // `git init` is best-effort, so a failed one must downgrade the label
        // rather than leave the project tagged git (or remote-private) with no
        // repo on disk. `.exists()` covers a linked worktree's `.git` *file*.
        if git_type != "none" && !target.join(".git").exists() {
            eprintln!(
                "finish_import: git init in '{}' failed; recording git_type=none so the \
                 project is not labeled git (or remote-private) without a repo",
                target.display()
            );
            git_type = "none".to_string();
        }
    }

    // A remote import keeps the host tree as the git authority (it pre-exists on
    // the host, so we never scaffold or `git init` the local mirror — pairing
    // pulls the host's history down). But when the user imports **with git
    // support** onto a host dir that is not yet a repo, there is no history for
    // lockstep to pair from; initialize a repo on the host so the mirror can be
    // paired from it. Idempotent (a dir that is already a repo is left as-is).
    //
    // The git label must reflect reality: a remote project's repo lives on the
    // host, so if we cannot establish one there, the project must NOT be tagged
    // git (else the pill shows a git badge for a project with no repo anywhere —
    // the mirror deliberately carries no `.git`). Import always runs with a live
    // connection (the user just browsed the host to pick the dir), so a failure
    // here means git genuinely could not be set up, not a transient offline —
    // downgrade to `none` so the label is honest.
    if let Some(remote) = &remote {
        if git_type != "none" {
            if let Err(e) = asked_of_host(remote, crate::services::ssh_exec::remote_git_init) {
                eprintln!(
                    "finish_import: remote git init '{}' failed; recording git_type=none so the \
                     project is not labeled git without a repo on the host: {e}",
                    remote.remote_path
                );
                git_type = "none".to_string();
            }
        }
    }

    let now = chrono_now();
    let requested_description = clean_description(req.description);
    // As in `create_project`: read after the honesty downgrades above, so the
    // provider only rides along with a `remote-*` label that survived them.
    let git_provider = normalize_git_provider(req.git_provider.as_deref(), &git_type);

    // Remote imports mirror into `<name>` under the chosen "Local location"
    // (`mirror_parent`), defaulting to the `tabtivity/projects-ssh/` root; created up
    // front so a local-on-remote tab can cwd into it immediately. None for local,
    // and None for a remote-only import: it keeps no local copy at all.
    let mirror = remote
        .as_ref()
        .filter(|spec| !spec.is_remote_only())
        .map(|_| resolve_remote_mirror(req.mirror_parent.as_deref(), &req.name, &id, &list));
    if let Some(mirror) = &mirror {
        let _ = std::fs::create_dir_all(mirror);
    }

    let project = if let Some(mut existing) = adopted {
        // The adopted `project.json` came with the folder — a foreign repository, a
        // clone, a fork, or a tree someone else wrote — so anything in it that
        // Tabtivity would later read back as *executable intent* must not be adopted
        // along with the descriptive fields (see `strip_untrusted_project_fields`).
        strip_untrusted_project_fields(&mut existing);
        existing.id = id.clone();
        existing.name = req.name.clone();
        existing.directory = directory.clone();
        if requested_description.is_some() {
            existing.description = requested_description.clone();
        }
        existing.git_type = Some(git_type.clone());
        existing.git_provider = git_provider.clone();
        existing.remote = remote.clone();
        existing.mirror = mirror.clone();
        existing
    } else {
        Project {
            id: id.clone(),
            name: req.name.clone(),
            directory: directory.clone(),
            description: requested_description.clone(),
            git_type: Some(git_type.clone()),
            git_provider: git_provider.clone(),
            created_at: Some(now),
            remote: remote.clone(),
            mirror: mirror.clone(),
            ..Default::default()
        }
    };
    storage::write_json(&project_file, &project).map_err(|e| e.to_string())?;

    let description = project.description.clone();
    let extra = project_extra(
        directory.clone(),
        git_type,
        git_provider,
        description,
        remote.as_ref(),
        mirror.as_deref(),
    );
    patch_projects_list(|list| {
        let site = match remote.as_ref() {
            Some(spec) => ProjectSite::Remote { spec },
            None => ProjectSite::Local { dir: &directory },
        };
        if let Some(conflict) = find_project_conflict(list, &site, None) {
            return Err(conflict_message(&conflict));
        }
        let entry = ProjectEntry {
            id,
            name: req.name,
            status: "inactive".to_string(),
            position: next_position(list),
            local_file: project_file_s,
            extra,
        };
        list.push(entry.clone());
        Ok(entry)
    })
}

/// What [`remote_project_init_host`] did on the host.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInitReport {
    /// Project-relative scaffold files created by this call.
    pub written: Vec<String>,
    /// Scaffold paths left alone: something was already there.
    pub kept: Vec<String>,
    /// `"initialized"` (a repo exists on the host), `"failed"` (it could not be
    /// made: the project's `git_type` is now `none`), `"skipped"` (no git asked).
    pub git: String,
    /// The scaffold commit was made by this call.
    pub committed: bool,
    /// The project's `git_type` after the call.
    pub git_type: String,
}

/// Why `remote_project_init_host` refuses a project, `None` when it may run:
/// only a remote-only project is set up on its host. A plain Remote's scaffold
/// and repo live in its mirror (lockstep carries them over), and a VM project
/// is set up inside its guest at first boot. Pure.
fn host_init_refusal(spec: &RemoteSpec) -> Option<String> {
    if spec.vm == Some(true) {
        return Some("a VM project is set up inside its virtual machine".to_string());
    }
    if !spec.is_remote_only() {
        return Some("this project keeps a local copy; its scaffold and repository live there".to_string());
    }
    None
}

/// The label downgrade `finish_import` applies when no repo could be made on the
/// host, for the registry entry: `git_type` `none`, no hosting provider. Pure.
fn downgrade_entry_git_label(entry: &mut ProjectEntry) {
    entry
        .extra
        .insert("git_type".to_string(), Value::String("none".to_string()));
    entry.extra.remove("git_provider");
}

/// [`downgrade_entry_git_label`] for the project's own `project.json`.
fn downgrade_project_git_label(project: &mut Project) {
    project.git_type = Some("none".to_string());
    project.git_provider = None;
}

/// Set up a new **remote-only** project's folder on its host
/// (`docs/done/remote_only_projects_plan.md`, E6b): `mkdir -p` the root, write the
/// scaffold there when `scaffold` (create-new over SFTP, nothing already there
/// is touched: `services::remote_scaffold`), and when `git`, `git init` it and
/// make the scaffold commit (hardened, hooks off). If the host repo cannot be
/// made, the project's `git_type` is downgraded to `none` (the honesty rule
/// `finish_import` applies). The creation dialog calls it after the project's
/// first connect, so a password-auth host works too; it needs that pooled
/// connection and refuses without one. Idempotent: safe to retry after a
/// dropped connection. A clone never calls it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_project_init_host(
    ctx: Ctx,
    project_id: String,
    scaffold: bool,
    git: bool,
) -> Result<HostInitReport, String> {
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    let target = crate::services::remote::remote_target_for(&project_id)
        .ok_or_else(|| "not a remote project".to_string())?;
    if let Some(refusal) = host_init_refusal(&target.spec) {
        return Err(refusal);
    }
    let sftp = crate::services::remote::pooled_sftp(pool, &project_id)
        .await
        .ok_or_else(|| "the project is not connected; connect first".to_string())?;
    let root = target.spec.remote_path.clone();
    crate::services::sftp::mkdir_on(&sftp, &root).await?;
    let outcome = if scaffold {
        crate::services::remote_scaffold::write_scaffold(&sftp, &root, git).await?
    } else {
        Default::default()
    };
    drop(sftp);
    app_core::rt::try_blocking("project", move || init_host_git_blocking(&target, git, outcome)).await
}

/// The git half of [`remote_project_init_host`]: ssh round trips, on a worker.
fn init_host_git_blocking(
    target: &crate::services::remote::RemoteTarget,
    git: bool,
    outcome: crate::services::remote_scaffold::ScaffoldOutcome,
) -> Result<HostInitReport, String> {
    let mut report = HostInitReport {
        written: outcome.written,
        kept: outcome.kept,
        git: "skipped".to_string(),
        committed: false,
        git_type: String::new(),
    };
    if git {
        match crate::services::remote_scaffold::init_host_repo(target, &outcome.committable) {
            Ok(repo) => {
                report.git = "initialized".to_string();
                report.committed = repo.committed;
            }
            Err(e) => {
                eprintln!(
                    "remote_project_init_host: git init '{}' failed; recording git_type=none so the \
                     project is not labeled git without a repo on the host: {e}",
                    target.spec.remote_path
                );
                report.git = "failed".to_string();
                patch_project_entry_mirrored(
                    &target.project_id,
                    |entry| {
                        downgrade_entry_git_label(entry);
                        Ok(())
                    },
                    |project, ()| downgrade_project_git_label(project),
                )?;
            }
        }
    }
    let entry = crate::services::remote::project_entry(&target.project_id)?;
    report.git_type = entry
        .extra
        .get("git_type")
        .and_then(Value::as_str)
        .unwrap_or("none")
        .to_string();
    Ok(report)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtendProjectRemoteRequest {
    pub project_id: String,
    /// The remote spec to attach. `remote_path` already includes the project
    /// name leaf (the frontend appends it, matching direct remote creation).
    pub remote: RemoteSpec,
}

/// Extend an existing **local** project to remote: attach a `RemoteSpec`, create
/// the empty remote root on the host (best-effort, exactly like `create_project`),
/// and re-point the project into the mount-free remote layout **without uploading
/// any data**. The project keeps its id; its current local directory becomes the
/// local `mirror` (working copy) in place — files never move — and its `directory`
/// becomes a local state dir holding `project.json`. The user pushes files to the
/// (empty) host later via the existing manual sync UI.
///
/// The ssh `mkdir`, the file moves and a scaffold commit run on a worker (the
/// `*_blocking` halves), not on the async runtime's threads, which inline they
/// held for seconds. Only the host-bound state clear between them is async: it
/// waits on the project's sync lock, polled rather than held on a pool thread.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn extend_project_to_remote(
    ctx: Ctx,
    req: ExtendProjectRemoteRequest,
) -> Result<ProjectEntry, String> {
    let manifest = ctx.get::<SyncManifestState>();
    let prep = app_core::rt::try_blocking("project", move || extend_prepare_blocking(req)).await?;
    // This project may have been remote before (detached, and now pointed at a different
    // host — the ordinary way to correct a wrong path). The state dir is keyed by id, so
    // any host-bound state from that earlier life is sitting right here. Clear it before
    // we write the new pairing: a manifest describing the OLD host makes byte-sync refuse
    // to push to the new one while the file tree reports green. Detach clears it too; this
    // is the belt-and-braces that also rescues a project detached by an older build, which
    // could not clear it (`remove_dir` cannot empty a non-empty directory).
    clear_host_bound_state(&prep.req.project_id, manifest).await;
    app_core::rt::try_blocking("project", move || extend_finish_blocking(prep)).await
}

/// What [`extend_prepare_blocking`] read and made, for [`extend_finish_blocking`].
struct ExtendPrep {
    req: ExtendProjectRemoteRequest,
    name: String,
    old_dir: String,
    old_path: PathBuf,
    git_backed: bool,
    project: Project,
    state_dir: PathBuf,
    new_directory: String,
}

/// The guards and reads of [`extend_project_to_remote`], then its first side
/// effects (the remote root, the state dir) — in that order, so a refused or
/// unreadable `project.json` stops extend before anything is touched.
fn extend_prepare_blocking(mut req: ExtendProjectRemoteRequest) -> Result<ExtendPrep, String> {
    // Extending keeps the local tree as the mirror: never remote-only.
    strip_renderer_posture(Some(&mut req.remote));
    let entry = crate::services::remote::project_entry(&req.project_id)?;
    let list = read_projects_list()?;

    // Guard: only local projects can be extended.
    if entry.extra.contains_key("remote") {
        return Err("Project is already remote".to_string());
    }

    // …and not onto a host folder another project already owns. Extend reaches the
    // same end state as a remote import, so it needs the same gate: two projects
    // paired to one host path means two mirrors and two lockstep states driving one
    // tree, each blind to the other. `skip_id` is this project — it is in the list
    // already, and re-pointing it is what the command is for.
    if let Some(conflict) = find_project_conflict(
        &list,
        &ProjectSite::Remote { spec: &req.remote },
        Some(&req.project_id),
    ) {
        return Err(conflict_message(&conflict));
    }

    // The current local tree becomes the mirror (working copy), unchanged.
    let old_dir = entry_directory(&entry)
        .ok_or_else(|| "Project has no local directory".to_string())?;

    // Whether this project carries git — only then is lockstep meaningful. `none`
    // (or a missing tag) means no repo to keep in step, so we leave lockstep off.
    let git_backed = entry
        .extra
        .get("git_type")
        .and_then(Value::as_str)
        .map(|t| t != "none")
        .unwrap_or(false);
    let old_path = PathBuf::from(&old_dir);
    if !old_path.is_dir() {
        return Err(format!("Local directory '{old_dir}' does not exist"));
    }

    // The project.json this moves into the state dir, read before anything is
    // touched: one that is refused or does not parse stops extend cleanly.
    // Read the existing one so tabs/time/created_at/etc. survive.
    let old_project_file = old_path.join("project.json");
    let project = read_project_to_move(&old_project_file)?;

    // Best-effort create the empty remote root — same as create_project. Failure
    // is non-fatal (key/agent-auth hosts may need it to pre-exist; a password-auth
    // host connects and creates it at activation).
    if let Err(e) = asked_of_host(&req.remote, crate::services::ssh_exec::remote_mkdir_p) {
        eprintln!(
            "extend_project_to_remote: remote mkdir '{}' failed (create it on the host if needed): {e}",
            req.remote.remote_path
        );
    }

    // The remote project's `directory` is a local state dir holding project.json.
    let state_dir = remote_project_state_dir(&req.project_id);
    std::fs::create_dir_all(&state_dir).map_err(|e| e.to_string())?;
    let new_directory = state_dir.to_string_lossy().to_string();
    Ok(ExtendPrep {
        name: entry.name.clone(),
        req,
        old_dir,
        old_path,
        git_backed,
        project,
        state_dir,
        new_directory,
    })
}

/// The rest of [`extend_project_to_remote`], after the host-bound state is
/// cleared: the moved `project.json`, the registry entry, lockstep.
fn extend_finish_blocking(prep: ExtendPrep) -> Result<ProjectEntry, String> {
    let ExtendPrep { req, name, old_dir, old_path, git_backed, mut project, state_dir, new_directory } = prep;
    let old_project_file = old_path.join("project.json");

    // Move project.json from the old (now mirror) tree into the state dir, tagging
    // it remote.
    project.id = req.project_id.clone();
    project.name = name;
    project.directory = new_directory.clone();
    project.remote = Some(req.remote.clone());
    project.mirror = Some(old_dir.clone());
    let new_project_file = state_dir.join("project.json");
    storage::write_json(&new_project_file, &project).map_err(|e| e.to_string())?;

    // Update the same projects.json entry in place, preserving every other extra
    // key (categories, git_provider, git_type, description, sandbox, …).
    // Persist the `mirror` pointer to projects.json BEFORE removing the old
    // project.json. If this crashes mid-way, the worst case is a harmless leftover
    // project.json in the mirror — never a lost `mirror` pointer (which would make
    // `mirror_dir` fall back to an empty state dir and desync the lockstep view).
    let updated = patch_projects_list(|list| {
        if let Some(conflict) = find_project_conflict(
            list,
            &ProjectSite::Remote { spec: &req.remote },
            Some(&req.project_id),
        ) {
            return Err(conflict_message(&conflict));
        }
        let entry = list
            .iter_mut()
            .find(|entry| entry.id == req.project_id)
            .ok_or_else(|| format!("project '{}' not found", req.project_id))?;
        if entry.extra.contains_key("remote") {
            return Err("Project is already remote".to_string());
        }
        entry.local_file = new_project_file.to_string_lossy().to_string();
        entry.extra.insert(
            "directory".to_string(),
            Value::String(new_directory.clone()),
        );
        let value = serde_json::to_value(&req.remote).map_err(|e| e.to_string())?;
        entry.extra.insert("remote".to_string(), value);
        entry
            .extra
            .insert("mirror".to_string(), Value::String(old_dir.clone()));
        Ok(entry.clone())
    })?;

    // Extend is an explicit "keep these two in step" action, and at this instant the
    // remote root was just created empty — so the first lockstep sync can only be a
    // one-directional seed (never a divergence). Enable lockstep by default for a
    // git-backed project so the pairing stays live without the user hunting for the
    // toggle; a non-git project has nothing to sync, so it stays off. Best-effort:
    // a write failure just leaves lockstep off (its default), never blocks extend.
    if git_backed {
        // A project scaffolded before initial-commit support (`git init` only) has
        // an unborn HEAD: nothing is committed, so lockstep's `init_pairing` would
        // find no tree to check out and leave the remote empty. Seed a commit of the
        // current mirror tree now (identity-safe, gitignore-honouring) so pairing has
        // committed state to transfer. Repos that already have history are untouched.
        if git_head_unborn(&old_path) {
            git_scaffold_commit(&old_path);
        }
        let state = crate::services::git_peer::GitPeerState {
            enabled: true,
            ..Default::default()
        };
        if let Err(e) = crate::services::git_peer::save_state(&req.project_id, &state) {
            eprintln!(
                "extend_project_to_remote: could not enable lockstep for '{}' \
                 (leaving it off; user can toggle it on): {e}",
                req.project_id
            );
        }
    }

    // Now that the remote wiring is durably recorded, drop the stale project.json
    // from the working copy so the mirror is clean. Best-effort (a leftover is
    // harmless — the state-dir copy is the source of truth).
    let _ = std::fs::remove_file(&old_project_file);
    Ok(updated)
}

/// Detach a **remote** (SSH) project back to a plain local project — the inverse
/// of `extend_project_to_remote`. The project's local mirror (working copy)
/// becomes its `directory` in place; `project.json` moves from the state dir back
/// into that tree; the `remote`/`mirror` extras are dropped. **The remote host's
/// files are never touched** — only the local pointers change. The project keeps
/// its id, tabs, time, categories, git metadata, etc.
///
/// Errors if the project isn't remote, or has no local mirror to fall back to.
///
/// The file moves run on a worker (the `*_blocking` halves); only the
/// host-bound state clear between them is async (the project's sync lock).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn detach_project_from_remote(
    ctx: Ctx,
    project_id: String,
) -> Result<ProjectEntry, String> {
    let manifest = ctx.get::<SyncManifestState>();
    let prep = app_core::rt::try_blocking("project", move || detach_prepare_blocking(project_id)).await?;

    // Drop everything that was bound to the host we are detaching from. Not merely
    // hygiene: the project keeps its id, so a later "extend to remote" — the whole point
    // of detaching, when the old path was wrong — lands on this same state dir and would
    // otherwise inherit a byte-sync manifest whose bases describe the OLD host. See
    // `clear_host_bound_state` for what that silently does to the new one.
    clear_host_bound_state(&prep.project_id, manifest).await;

    app_core::rt::try_blocking("project", move || detach_finish_blocking(prep)).await
}

/// What [`detach_prepare_blocking`] wrote, for [`detach_finish_blocking`].
struct DetachPrep {
    project_id: String,
    mirror: String,
    new_project_file: PathBuf,
    state_local_file: String,
    state_dir: PathBuf,
}

/// The guards of [`detach_project_from_remote`], then `project.json` moved
/// back into the mirror and the saved tabs re-pointed at it.
fn detach_prepare_blocking(project_id: String) -> Result<DetachPrep, String> {
    let entry = crate::services::remote::project_entry(&project_id)?;

    // Guard: only remote projects can be detached.
    if !entry.extra.contains_key("remote") {
        return Err("Project is not remote".to_string());
    }

    // The local mirror (working copy) becomes the project directory again.
    let mirror = entry
        .extra
        .get("mirror")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "Remote project has no local mirror to detach to".to_string())?;
    let mirror_path = PathBuf::from(&mirror);
    if !mirror_path.is_dir() {
        return Err(format!("Local mirror '{mirror}' does not exist"));
    }

    // Move project.json from the state dir back into the (now local) tree,
    // dropping the remote/mirror fields. Read the existing one so tabs/time/
    // created_at/etc. survive.
    let state_local_file = entry.local_file.clone();
    let mut project = read_project_to_move(Path::new(&state_local_file))?;
    project.id = project_id.clone();
    project.name = entry.name.clone();
    project.directory = mirror.clone();
    project.remote = None;
    project.mirror = None;

    let new_project_file = mirror_path.join("project.json");
    storage::write_json(&new_project_file, &project).map_err(|e| e.to_string())?;

    // Re-point the saved tabs at the mirror. While the project was remote its
    // `directory` WAS the state dir, so that is what every tab holds as its cwd —
    // harmless then (the frontend rewrote it at render time, gated on the project
    // being remote), a dangling path the moment it isn't. Left alone, a restored
    // agent relaunches inside the state dir this detach is about to delete, and
    // Claude — which keys its session history by cwd — finds no conversation to
    // `--resume`. The frontend fixes the LIVE tabs (`detachScopeFromRemote`); this
    // fixes the ones on disk, which is what a restart restores from.
    //
    // The layout is keyed by **project id**, which a detach does not change, so
    // there is nothing to move or copy any more — and no stale mirror-side session
    // file to lose the tabs to. (That is what the old code was working around: the
    // layout used to be keyed by `local_file`, so a detach swapped which file was
    // authoritative and the mirror's leftover copy silently won.)
    let state_dir = remote_project_state_dir(&project_id);
    let new_local_file = new_project_file.to_string_lossy().to_string();
    // project-tree-read: ok — the state-dir `TerminalSession`, edited in place
    // by project id through the workspace service (which moves the scope's
    // version, so a client holding the old cwds re-syncs against these); the
    // whole block never touches the project tree.
    if !crate::services::terminal_service::load_terminal_session(&project_id).tab_layout.is_empty() {
        let _ = crate::services::workspace::edit(&project_id, &new_local_file, |session| {
            for tab in session.tab_layout.iter_mut() {
                if let Some(cwd) = rehome_tab_cwd(&tab.cwd, &state_dir, &mirror) {
                    tab.cwd = cwd;
                }
            }
            Ok(())
        });
    }
    Ok(DetachPrep { project_id, mirror, new_project_file, state_local_file, state_dir })
}

/// The rest of [`detach_project_from_remote`], after the host-bound state is
/// cleared: the registry entry re-pointed, then the state dir dropped.
fn detach_finish_blocking(prep: DetachPrep) -> Result<ProjectEntry, String> {
    let DetachPrep { project_id, mirror, new_project_file, state_local_file, state_dir } = prep;
    // Update the projects.json entry in place, preserving every other extra key
    // (categories, git_provider, git_type, description, sandbox, …); only then
    // remove the old state-dir project.json, its session mirror, and the state dir.
    // `.tabtivity/` is why the dir used to survive every detach: `remove_dir` is
    // non-recursive, so it failed on a dir that still held the session mirror, and the
    // project's id was left lying around under `remote-projects/` forever.
    //
    // The final `remove_dir` stays non-recursive ON PURPOSE — `local_loss.json`
    // deliberately outlives a detach (it records what was destroyed in the *local*
    // mirror, and the user may not have seen it yet). A dir that still holds it must
    // survive; `remove_dir` succeeds only once the dir is genuinely empty, which is
    // exactly that distinction.
    repoint_then_drop_state(
        || {
            patch_project_entry(&project_id, |entry| {
                if !entry.extra.contains_key("remote") {
                    return Err("Project is not remote".to_string());
                }
                entry.local_file = new_project_file.to_string_lossy().to_string();
                entry
                    .extra
                    .insert("directory".to_string(), Value::String(mirror));
                entry.extra.remove("remote");
                entry.extra.remove("mirror");
                Ok(entry.clone())
            })
        },
        Path::new(&state_local_file),
        &state_dir,
    )
}

/// The folder's own `project.json` an import adopts, `Ok(None)` when there is
/// none. Read without following a link or waiting on a FIFO; one that is
/// refused — a link, a FIFO, one too large or not UTF-8 — is an error, since
/// the import writes its project over it: taken for blank, a regular file past
/// the size cap would lose its time and description. One that does not parse
/// is replaced by a blank project, as it always was.
fn project_json_to_adopt(path: &Path) -> Result<Option<Project>, String> {
    let Some(text) = storage::read_tree_json_text(path)? else {
        return Ok(None);
    };
    // One that does not read as this app's project file is another tool's
    // (or a damaged one): the import would write over it, so it stops instead.
    serde_json::from_str(&text).map(Some).map_err(|e| {
        format!(
            "{} is not a project file this app wrote ({e}); importing would replace it, so \
             nothing was changed. Rename or move it first.",
            path.display()
        )
    })
}

/// The `project.json` extend or detach moves, or a fresh one when there is
/// none. The original is deleted once the copy is written, so a file that
/// is refused or does not parse is an error, never a blank project (which
/// would lose its time, created_at and description).
fn read_project_to_move(path: &Path) -> Result<Project, String> {
    storage::read_tree_json(path).map(Option::unwrap_or_default)
}

/// A saved tab's cwd under the remote state dir, re-pointed at the same place
/// under `mirror`; `None` for a cwd elsewhere. Compared by path components, so
/// either separator matches on Windows.
fn rehome_tab_cwd(cwd: &str, state_dir: &Path, mirror: &str) -> Option<String> {
    let rest = Path::new(cwd).strip_prefix(state_dir).ok()?;
    if rest.as_os_str().is_empty() {
        Some(mirror.to_string())
    } else {
        Some(Path::new(mirror).join(rest).to_string_lossy().into_owned())
    }
}

/// Detach's last step: `repoint` the registry entry at the mirror, then drop
/// the state-dir `project.json`, its session mirror and (once empty) the
/// state dir. In that order, like extend: a refused patch or a crash leaves
/// a harmless leftover, never a registry entry pointing at a deleted file.
fn repoint_then_drop_state<R>(
    repoint: impl FnOnce() -> Result<R, String>,
    state_local_file: &Path,
    state_dir: &Path,
) -> Result<R, String> {
    let updated = repoint()?;
    let _ = std::fs::remove_file(state_local_file);
    let _ = std::fs::remove_dir_all(state_dir.join(crate::brand::PROJECT_DIR));
    let _ = std::fs::remove_dir(state_dir);
    Ok(updated)
}

// ── Time tracking ─────────────────────────────────────────────────────────

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn get_time_today(project_id: String) -> Result<f64, String> {
    // Efficiency #2: O(1) lookup in the rolling daily-summary file instead of
    // fully deserializing the growing append-only log on every pill hover.
    // Off the window's thread: it is a file read on every project switch.
    app_core::rt::try_blocking("timer", move || crate::schema::time_log::today_secs(&project_id)).await
}

// ── Helpers ───────────────────────────────────────────────────────────────

pub(crate) fn next_position(list: &ProjectsList) -> i64 {
    list.iter().map(|p| p.position).max().unwrap_or(0) + 10
}

fn project_extra(
    directory: String,
    git_type: String,
    git_provider: Option<String>,
    description: Option<String>,
    remote: Option<&RemoteSpec>,
    mirror: Option<&str>,
) -> HashMap<String, Value> {
    let mut extra = HashMap::from([
        ("directory".to_string(), Value::String(directory)),
        ("git_type".to_string(), Value::String(git_type)),
    ]);
    // The hosting badge's own axis (`publish_project` writes the same key) — the
    // pill reads it without sniffing `origin`.
    if let Some(provider) = git_provider {
        extra.insert("git_provider".to_string(), Value::String(provider));
    }
    if let Some(description) = description {
        extra.insert("description".to_string(), Value::String(description));
    }
    // Mirror the remote spec into the pill-list entry (like `directory`/
    // `git_type`) so the frontend can flag remote projects without reading
    // each project.json. Serialization should never fail for a plain struct.
    if let Some(remote) = remote {
        if let Ok(value) = serde_json::to_value(remote) {
            extra.insert("remote".to_string(), value);
        }
    }
    // The chosen local mirror root (remote projects only) — the always-local
    // source of truth `remote_sync::mirror_dir` reads.
    if let Some(mirror) = mirror {
        extra.insert("mirror".to_string(), Value::String(mirror.to_string()));
    }
    extra
}

fn clean_description(description: Option<String>) -> Option<String> {
    description.and_then(|description| {
        let description = description.trim().to_string();
        if description.is_empty() {
            None
        } else {
            Some(description)
        }
    })
}

pub(crate) fn projects_root() -> PathBuf {
    paths::projects_root()
}

/// Copy a tree, leaving git's administrative state behind.
///
/// `.git` is skipped whatever **kind** of entry it is (#23 D3). Testing `is_dir()`
/// first — as this did — let a linked worktree's `.git` *file* through, and that file
/// is one line: `gitdir: <main>/.git/worktrees/<name>`. Copying it produces a second
/// directory claiming the **same** admin entry, so git operations in the copy write
/// into the original's index and HEAD. A directory holding one is likewise not copied
/// into: a nested repo or worktree is not this tree's content to duplicate.
fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    copy_tree_core(src, dst, false)
}

fn chrono_now() -> String {
    storage::iso_now()
}

// ── Tests ─────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests;
