//! Filesystem fence for locally-running agent tabs (Linux and macOS).
//!
//! The project container remains the stronger, opt-in boundary.  For ordinary
//! local agent tabs this module wraps the agent in the OS's unprivileged
//! sandbox: `bubblewrap` on Linux (the host root is read-only, the scope's
//! Tabtivity-owned agent home (`services::agent_home`) is bound over `$HOME`,
//! `/tmp`, `/run` and `~/.cache` are private, and only the owning project plus
//! every box it belongs to is mounted read-write) and `sandbox-exec` on macOS
//! (a Seatbelt profile that denies writes outside the same roots and hides the
//! user's `$HOME` — see [`sandbox_exec_profile`] for what it can and cannot
//! mirror). The fence is the only mode: there is no per-project or global
//! "off". Remote-host tabs, containerized tabs and the explicit Host session
//! are not fenced and reported honestly by [`status_for_scope`]; Windows has no
//! fence and says so. A CLI typed into a shell tab reaches the same fence
//! through the shims in `agent_bin` (`--agent-shim`).

use std::collections::{HashMap, HashSet};
use app_core::sync::LockExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

use crate::schema::boxes::BoxesList;
use crate::schema::projects::{ProjectEntry, ProjectsList};
use crate::terminal::PtyOptions;
use crate::{paths, storage};

/// A package the fence may ask the user to install. Only bubblewrap for now: it
/// is the one missing tool that makes Tabtivity fail closed.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallPkg {
    Bubblewrap,
}

/// The distribution's own install command for `pkg`, chosen from an
/// `os-release` file: its `ID` first, then each `ID_LIKE` entry in order.
/// `None` for a distribution this does not recognize — the pill runs this
/// command with one click, and another package manager's command is worse than
/// no button.
#[cfg(any(target_os = "linux", test))]
pub fn package_install_cmd(os_release: &str, pkg: InstallPkg) -> Option<String> {
    let field = |key: &str| {
        os_release.lines().find_map(|line| {
            let (k, v) = line.split_once('=')?;
            (k.trim() == key)
                .then(|| v.trim().trim_matches(|c| c == '"' || c == '\'').to_ascii_lowercase())
        })
    };
    let mut ids: Vec<String> = field("ID").into_iter().collect();
    if let Some(like) = field("ID_LIKE") {
        ids.extend(like.split_whitespace().map(str::to_string));
    }
    let package = match pkg {
        InstallPkg::Bubblewrap => "bubblewrap",
    };
    ids.iter().find_map(|id| {
        let manager = match id.as_str() {
            "debian" | "ubuntu" | "linuxmint" | "pop" | "elementary" | "raspbian" | "kali"
            | "zorin" | "neon" => "sudo apt install -y",
            "fedora" | "rhel" | "centos" | "rocky" | "almalinux" | "nobara" => {
                "sudo dnf install -y"
            }
            "arch" | "manjaro" | "endeavouros" | "cachyos" => "sudo pacman -S --needed",
            "suse" | "sles" => "sudo zypper install -y",
            other if other.starts_with("opensuse") => "sudo zypper install -y",
            _ => return None,
        };
        Some(format!("{manager} {package}"))
    })
}

/// The install command for the fence tool on this machine, or `None` when there
/// is nothing honest to offer: not Linux (macOS ships `sandbox-exec`, Windows
/// has no fence), or a distribution [`package_install_cmd`] does not know.
pub fn fence_install_cmd() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        static CMD: OnceLock<Option<String>> = OnceLock::new();
        CMD.get_or_init(|| {
            let release = std::fs::read_to_string("/etc/os-release")
                .or_else(|_| std::fs::read_to_string("/usr/lib/os-release"))
                .unwrap_or_default();
            package_install_cmd(&release, InstallPkg::Bubblewrap)
        })
        .clone()
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

/// The spawn refusal when the fence tool is missing — one wording for both
/// places that refuse (`pty_spawn`'s decision and the bubblewrap wrapper).
pub fn fence_unavailable_message() -> String {
    let tool = fence_tool_name();
    if cfg!(target_os = "macos") {
        return format!(
            "Agent sandbox: {tool} is unavailable on this Mac, so this agent was not started. Open the project in a container, or use a Host session from the root console."
        );
    }
    if cfg!(windows) {
        // There is no fence to install here (see `platform_fenceable`): a
        // one-shot command that needs one is refused, and a package manager
        // line would send the user after something that does not exist.
        return "Agent sandbox: Windows has no agent sandbox, so this action was not started. Run it in a container project instead.".to_string();
    }
    match fence_install_cmd() {
        Some(cmd) => format!(
            "Agent sandbox: {tool} is unavailable, so this agent was not started. Install it with `{cmd}`."
        ),
        None => format!(
            "Agent sandbox: {tool} is unavailable, so this agent was not started. Install the {tool} package with your distribution's package manager."
        ),
    }
}

/// The sandboxing tool this OS's fence is built on, for messages.
pub fn fence_tool_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "sandbox-exec"
    } else {
        "bubblewrap"
    }
}

/// Whether this OS has a fence implementation at all: Linux (bubblewrap) and
/// macOS (sandbox-exec). Windows has no fence: AppContainer is the one
/// unprivileged sandbox there, and it cuts loopback, which every Tabtivity MCP
/// endpoint, local model and agent sign-in needs (`docs/context/agent_authority.md`).
/// Agents there run unfenced, the pill says so, and the first one is refused
/// until the user accepts that ([`platform_accepted`]).
pub fn platform_fenceable() -> bool {
    cfg!(any(target_os = "linux", target_os = "macos"))
}

/// Whether the user has accepted, once, that agents on this fence-less
/// platform run with their full rights (`Settings::agent_fence_platform_accepted`).
pub fn platform_accepted() -> bool {
    settings().agent_fence_platform_accepted()
}

/// The marker `pty_spawn`'s refusal carries when a fence-less platform has not
/// been accepted yet. The frontend (`lib/agents/agentFence.ts`) matches it,
/// asks, and retries; no other refusal starts with it.
pub const PLATFORM_UNACCEPTED_SENTINEL: &str = crate::app_env!("FENCE_PLATFORM_UNACCEPTED");

/// The spawn refusal on a fence-less platform nobody has accepted yet.
pub fn platform_unaccepted_message() -> String {
    format!(
        "{PLATFORM_UNACCEPTED_SENTINEL} Agent sandbox: {} has no agent sandbox, so this agent would run with your full rights. Accept that once in the prompt {app} shows, or open the project in a container.",
        platform_reason(), app = crate::brand::DISPLAY
    )
}

/// The backend authority decision.  `Unavailable` is fail-closed at spawn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FenceDecision {
    Fenced { roots: Vec<PathBuf> },
    NotApplicable { reason: &'static str },
    /// No fence exists on this platform and the user has not yet accepted
    /// that agents run with their full rights. Refused at spawn, like
    /// `Unavailable`; the frontend asks and retries.
    PlatformUnaccepted,
    /// The fence tool is missing or unusable. The install advice is not carried
    /// here: it depends on the distribution, and [`fence_unavailable_message`]
    /// reads it, which keeps this decision pure.
    Unavailable,
}

// The mount/symlink planners below feed the bubblewrap fence (Linux) and the
// Seatbelt profile inputs (macOS, `sandbox_exec_inputs`); Windows has no fence.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BindMount {
    pub src: String,
    pub dst: String,
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentFenceStatus {
    pub enforced: bool,
    pub reason: String,
    pub roots: Vec<String>,
    pub bwrap_available: bool,
    /// The one-click install for the missing fence tool on this distribution;
    /// `None` when the tool works or there is no command worth running.
    pub install_cmd: Option<String>,
}

/// Default read-only host paths made visible inside the otherwise-empty home.
pub const DEFAULT_PATHS: &[&str] = crate::schema::settings::DEFAULT_AGENT_FENCE_PATHS;

pub(crate) fn basename(cmd: &str) -> &str {
    let base = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd);
    base.strip_suffix(".exe").unwrap_or(base)
}

pub fn is_agent(opts: &PtyOptions) -> bool {
    opts.agent
        || crate::services::sandbox::is_agent_cmd(&opts.cmd)
        || crate::services::sandbox::HOST_BOUND_LOCAL_AGENT_CMDS.contains(&basename(&opts.cmd))
}

/// The reason a Host session's decision carries (`docs/context/agent_authority.md`).
pub const HOST_SESSION_REASON: &str = "host session";

/// Pure decision matrix.  Root resolution and remote detection are passed in so
/// the policy is testable without touching the state directory. `fenceable` is
/// [`platform_fenceable`], `platform_ok` is [`platform_accepted`] (only read
/// when there is no fence to build) and `tool_ok` is [`bwrap_available`] (the
/// fence tool probe, whichever tool that is on this OS). There is no "off":
/// the fence is the only mode a local agent runs in, and the one unfenced
/// spawn is the explicit Host session of the root console.
pub fn decide(
    opts: &PtyOptions,
    roots: Vec<PathBuf>,
    remote_run: bool,
    fenceable: bool,
    platform_ok: bool,
    tool_ok: bool,
) -> FenceDecision {
    if !is_agent(opts) {
        return FenceDecision::NotApplicable { reason: "shell" };
    }
    if opts.sandbox {
        return FenceDecision::NotApplicable {
            reason: "container",
        };
    }
    if remote_run {
        return FenceDecision::NotApplicable {
            reason: "remote host",
        };
    }
    if opts.host_session && opts.project_id.is_none() {
        return FenceDecision::NotApplicable {
            reason: HOST_SESSION_REASON,
        };
    }
    if !fenceable {
        // A platform without a fence gets the choice, made once for the
        // machine rather than assumed.
        return if platform_ok {
            FenceDecision::NotApplicable { reason: "platform" }
        } else {
            FenceDecision::PlatformUnaccepted
        };
    }
    if !tool_ok {
        return FenceDecision::Unavailable;
    }
    FenceDecision::Fenced { roots }
}

/// The project's folder ([`ProjectEntry::directory`]); `None` leaves the
/// project without a fence root, so the callers fail closed.
pub(crate) fn entry_directory(entry: &ProjectEntry) -> Option<PathBuf> {
    entry.directory().map(PathBuf::from)
}

pub(crate) fn entry_mirror(entry: &ProjectEntry) -> Option<PathBuf> {
    entry
        .extra
        .get("mirror")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn dedupe_paths(paths: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|p| seen.insert(p.clone()))
        .collect()
}

/// Pure root computation.  Explicit remote mirrors are included here; the
/// state-backed wrapper below adds legacy projects' derived default mirrors.
/// A `local_only` tab of a remote-only project has no tree to work in, so it
/// gets no roots at all (`None`: the spawn is refused, never bound to a stale
/// `extra["mirror"]` or the state dir) — the spawn guard refuses it earlier,
/// this keeps the fence closed if that guard were ever bypassed.
pub fn compute_fence_roots(
    boxes: &BoxesList,
    projects: &ProjectsList,
    scope_id: &str,
    local_only: bool,
) -> Option<Vec<PathBuf>> {
    // Before any lookup: a record with the assistant's id yields nothing.
    if is_assistant_scope(scope_id) {
        return Some(Vec::new());
    }
    if let Some(box_id) = crate::services::box_store::box_id_of_scope(scope_id) {
        return crate::services::box_store::compute_box_allowed_roots(boxes, projects, box_id)
            .map(dedupe_paths)
            .map(|roots| drop_planted(roots, boxes, projects));
    }

    let project = projects.iter().find(|p| p.id == scope_id)?;
    let is_remote = project.extra.contains_key("remote");
    if local_only && crate::services::remote::entry_is_remote_only(project) {
        return None;
    }
    let own = if is_remote && local_only {
        entry_mirror(project).or_else(|| entry_directory(project))?
    } else {
        entry_directory(project)?
    };
    // A local-models-only project's tabs get its own folder and no box root:
    // a box's other members are read by cloud agents (`agent_privacy`).
    let locked = crate::services::agent_privacy::is_locked(project);
    let mut roots = vec![own.clone()];
    for b in boxes
        .iter()
        .filter(|b| !locked && b.member_ids.iter().any(|id| id == scope_id))
    {
        if let Some(box_roots) =
            crate::services::box_store::compute_box_allowed_roots(boxes, projects, &b.id)
        {
            roots.extend(box_roots);
        }
    }
    let roots = drop_planted(dedupe_paths(roots), boxes, projects);
    // Callers take the first root to be the project's own: without it, no roots.
    roots.first().is_some_and(|first| *first == own).then_some(roots)
}

/// `roots` without any reached through a link planted inside a registered
/// root: the fence binds a root at its own path, so such a root would bind
/// wherever the link was pointed. Dropped, never rewritten to its real path.
fn drop_planted(roots: Vec<PathBuf>, boxes: &BoxesList, projects: &ProjectsList) -> Vec<PathBuf> {
    crate::services::fs_confine::drop_planted_roots(
        roots,
        &crate::services::fs_confine::registered_roots(projects, boxes),
        &crate::services::fs_confine::keep_clear_roots(),
    )
}

/// The roots a fenced `local_only` tab of project `id` works in, from lists —
/// what `roots_for_scope(Some(id), true)` binds, for the mail `attach`
/// same-roots rule (`services::mail_attach`). A remote project's own root is
/// its local mirror (the explicit one, else the default under `state_dir`),
/// never its `directory`, which names a path on another machine and, in a
/// legacy entry, typically the user's home. Remote box members contribute
/// their mirrors and not their `directory` strings either: the root fence's
/// project view ([`root_project_read_only_paths`]) exposes neither, and this
/// must not be wider than what the calling root tab can read.
pub fn attach_roots(
    boxes: &BoxesList,
    projects: &ProjectsList,
    id: &str,
    state_dir: &Path,
) -> Option<Vec<PathBuf>> {
    if crate::services::box_store::box_id_of_scope(id).is_some() || is_assistant_scope(id) {
        return None;
    }
    let mut roots = compute_fence_roots(boxes, projects, id, true)?;
    // A remote member's local copy (`None` for a remote-only one, which a
    // remote-only `id` itself never reaches: `compute_fence_roots` refused it).
    let mirror = |p: &ProjectEntry| crate::services::remote::local_copy_in(p, state_dir);
    let project = projects.iter().find(|p| p.id == id)?;
    if project.extra.contains_key("remote") {
        roots[0] = mirror(project)?;
    }
    let remote_dirs: Vec<PathBuf> = projects
        .iter()
        .filter(|p| p.extra.contains_key("remote"))
        .filter_map(entry_directory)
        .collect();
    let own = roots.remove(0);
    roots.retain(|r| !remote_dirs.contains(r));
    for b in boxes.iter().filter(|b| b.member_ids.iter().any(|m| m == id)) {
        for m in &b.member_ids {
            if let Some(p) = projects.iter().find(|p| &p.id == m && p.extra.contains_key("remote")) {
                roots.extend(mirror(p));
            }
        }
    }
    roots.insert(0, own);
    Some(dedupe_paths(roots))
}

fn read_lists() -> (BoxesList, ProjectsList) {
    let boxes = storage::read_json(&storage::state_dir().join("boxes.json")).unwrap_or_default();
    let projects = crate::services::remote::projects().map(|list| ProjectsList::clone(&list)).unwrap_or_default();
    (boxes, projects)
}

/// The scope id `commands::terminal` hands the wrappers for a root-console
/// spawn (`project_id` is `None`); a project id is a UUID, a box scope is
/// `box:<id>`, so the literal collides with neither.
pub const ROOT_SCOPE: &str = "root";

/// Whether `scope_id` is the chat assistant's scope (`storage::ASSISTANT_SCOPE`,
/// `docs/done/assistant_plan.md`), under any spelling that names the same directory
/// (`Assistant`, `assistant `: the id becomes a path under the state dir, and a
/// case-folding filesystem or the key reduction would otherwise let it share
/// the scope's state). The assistant has no fence roots at all: it is neither a
/// project nor a box, so every place that turns a scope id into roots meets this
/// first, before any `projects.json` lookup (a planted entry with that id must
/// never yield a directory).
pub(crate) fn is_assistant_scope(scope_id: &str) -> bool {
    storage::is_assistant_scope(scope_id)
}

/// The read-only host paths a scope's fence shows on top of its home:
/// `configured` is the user's `agent_fence_paths` toolchain allowlist, read
/// lazily. The assistant gets none of it (and `configured` is not even read).
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn read_only_for_scope(scope_id: &str, configured: impl FnOnce() -> Vec<String>) -> Vec<String> {
    if is_assistant_scope(scope_id) {
        Vec::new()
    } else {
        configured()
    }
}

/// The assistant's one writable support mount: the spawn's own chat folder,
/// `<state_dir>/assistant/work/<uid>` (`docs/done/assistant_plan.md`, decision 17),
/// so a chat cannot see its siblings. `cwd` must be exactly one uuid-shaped
/// component below the work folder; it is never created here (the spawn gate,
/// `launch_prep::ensure_chat_dir`, is the one creator, mode `0700`) and must
/// already be a real directory: a link, a file or a missing folder is refused.
/// A support mount rather than a fence root because `mask_private_state` hides
/// the state dir after the roots are bound and only support mounts are re-bound
/// through it (and the Seatbelt `writable` list is built from the same mounts).
#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub(crate) fn assistant_chat_mount(state_dir: &Path, cwd: &Path) -> std::io::Result<BindMount> {
    let work = crate::services::assistant::work_root(state_dir);
    let mut parts = cwd.strip_prefix(&work).map_err(|_| std::io::Error::other("not below the work folder"))?.components();
    let uid = match (parts.next(), parts.next()) {
        (Some(std::path::Component::Normal(uid)), None) => uid.to_string_lossy().into_owned(),
        _ => return Err(std::io::Error::other("not exactly one folder below the work folder")),
    };
    if !crate::services::agent_session::is_uuid_shaped(&uid) {
        return Err(std::io::Error::other("not a chat folder name"));
    }
    if std::fs::symlink_metadata(&work).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(std::io::Error::other("the work folder is a link"));
    }
    if !std::fs::symlink_metadata(cwd).is_ok_and(|m| m.is_dir()) {
        return Err(std::io::Error::other("the chat folder is missing or not a folder"));
    }
    let path = cwd.to_string_lossy().into_owned();
    Ok(BindMount { src: path.clone(), dst: path, read_only: false })
}

/// The writable mounts a scope gets beyond the common ones of
/// [`agent_state_mounts`]: none, except the assistant's own chat folder. Like
/// the live-session slice they are re-bound after the state mask.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn scope_extra_mounts(scope_id: &str, state_dir: &Path, cwd: &str) -> Result<Vec<BindMount>, String> {
    if !is_assistant_scope(scope_id) {
        return Ok(Vec::new());
    }
    let chat = assistant_chat_mount(state_dir, Path::new(cwd)).map_err(|e| format!("Agent sandbox: the assistant's chat folder: {e}"))?;
    Ok(vec![chat])
}

/// Fail-closed shape check for an assistant spawn, before either wrapper
/// builds anything: no roots, the scope home is the assistant's own (or its
/// local-model twin) and the working directory is a plain path below the
/// `work` folder. Anything else is a bug upstream, never widened or guessed.
/// Other scopes pass untouched.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn check_assistant_spawn(
    scope_id: &str,
    roots: &[PathBuf],
    scope_home: &Path,
    cwd: &str,
    state_dir: &Path,
) -> Result<(), String> {
    if !is_assistant_scope(scope_id) {
        return Ok(());
    }
    let refuse = |why: &str| Err(format!("Agent sandbox: the assistant scope {why}; it was not started."));
    if !roots.is_empty() {
        return refuse("takes no project or box roots");
    }
    let own_homes = [
        crate::services::agent_home::scope_home_in(state_dir, storage::ASSISTANT_SCOPE),
        crate::services::agent_home::local_model_home_in(state_dir, storage::ASSISTANT_SCOPE),
    ];
    if !own_homes.iter().any(|home| home == scope_home) {
        return refuse("was given another scope's home");
    }
    let cwd = Path::new(cwd);
    let work = crate::services::assistant::work_root(state_dir);
    let plain = cwd.components().all(|c| !matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir));
    if !plain || cwd == work || !cwd.starts_with(&work) {
        return refuse("must work in a chat folder below its work folder");
    }
    Ok(())
}

/// `Settings::root_fence_projects_readable`: what a **root** agent's fence
/// exposes read-only on top of `~/tabtivity/root` — every local project's
/// directory, every box folder, and every remote project's local mirror (the
/// explicit one, else the default under the state dir, which the private-state
/// mask keeps hidden); a remote-only project has none and adds nothing. Pure,
/// so the planner test drives it with lists.
///
/// Deliberately **not** routed through `roots_for_scope`: every root it
/// returns becomes a read-write `--bind`. These go down the read-only channel
/// (`extra_ro` on Linux, `readable` on macOS), and the masks are spliced after
/// all binds, so the state dir and credential masks still win. Empty while
/// the switch is off, and never consulted for a project scope.
pub fn root_project_read_only_paths(
    settings: &crate::schema::Settings,
    projects: &ProjectsList,
    boxes: &BoxesList,
    state_dir: &Path,
) -> Vec<String> {
    if !settings.root_fence_projects_readable() {
        return Vec::new();
    }
    let mut paths: Vec<PathBuf> = Vec::new();
    for p in projects {
        // A local-models-only project is not readable by a cloud agent
        // (`agent_privacy`); the root fence masks it as well.
        if crate::services::agent_privacy::is_locked(p) {
            continue;
        }
        if p.extra.contains_key("remote") {
            paths.extend(crate::services::remote::local_copy_in(p, state_dir));
        } else if let Some(dir) = entry_directory(p) {
            paths.push(dir);
        }
    }
    paths.extend(boxes.iter().filter_map(|b| b.folder.as_deref()).map(PathBuf::from));
    dedupe_paths(paths)
        .into_iter()
        .filter(|p| p.is_absolute())
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// [`root_project_read_only_paths`] against the live state, for tab `tab`
/// spawning in `scope_id`; empty for any project or box scope. Records the
/// paths this argv binds ([`take_root_projects_granted`]), so the spawn path
/// hands the tab's MCP session exactly what its fence got rather than a second
/// read of a setting or a project list that may have changed in between.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn root_project_read_only_paths_for(tab: &str, scope_id: &str) -> Vec<String> {
    let mut grants = root_project_grants().lock_ok();
    grants.remove(tab);
    if scope_id != ROOT_SCOPE {
        return Vec::new();
    }
    let settings = settings();
    let (boxes, projects) = read_lists();
    let paths = root_project_read_only_paths(&settings, &projects, &boxes, &storage::state_dir());
    if settings.root_fence_projects_readable() {
        grants.insert(tab.to_string(), paths.iter().map(PathBuf::from).collect());
    }
    paths
}

fn root_project_grants() -> &'static Mutex<HashMap<String, Vec<PathBuf>>> {
    static GRANTS: OnceLock<Mutex<HashMap<String, Vec<PathBuf>>>> = OnceLock::new();
    GRANTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The project paths the fence just built for root tab `tab` binds read-only,
/// consumed once by the spawn path; `None` when the switch was off. Also
/// `None` on a platform with no fence wrapper (the spawn path treats an
/// unfenced root agent separately).
pub fn take_root_projects_granted(tab: &str) -> Option<Vec<PathBuf>> {
    root_project_grants().lock_ok().remove(tab)
}

/// State-backed roots used by spawn.  Unknown project/box scopes return `None`
/// and are refused by the caller.
pub fn roots_for_scope(scope_id: Option<&str>, local_only: bool) -> Option<Vec<PathBuf>> {
    let Some(scope_id) = scope_id else {
        return Some(vec![storage::root_work_dir()]);
    };
    // The assistant has no roots (its work folder is a support mount, see
    // `assistant_work_mount`), matched before `projects.json` is read.
    if is_assistant_scope(scope_id) {
        return Some(Vec::new());
    }
    let (boxes, projects) = read_lists();
    let mut roots = compute_fence_roots(&boxes, &projects, scope_id, local_only)?;

    if let Some(box_id) = crate::services::box_store::box_id_of_scope(scope_id) {
        roots = crate::services::box_store::box_allowed_roots(box_id)?;
    } else {
        let project = projects.iter().find(|p| p.id == scope_id)?;
        if local_only && project.extra.contains_key("remote") {
            roots[0] = crate::services::remote::local_copy_in(project, &storage::state_dir())?;
        }
        let locked = crate::services::agent_privacy::is_locked(project);
        for b in boxes
            .iter()
            .filter(|b| !locked && b.member_ids.iter().any(|id| id == scope_id))
        {
            roots.extend(crate::services::box_store::box_allowed_roots(&b.id)?);
        }
    }
    Some(drop_planted(dedupe_paths(roots), &boxes, &projects))
}

fn settings() -> crate::schema::Settings {
    storage::read_json(&storage::settings_path()).unwrap_or_default()
}

/// Whether a local agent started now runs fenced on this machine: a fence
/// exists here and its tool works. What `root_mcp_status`'s `review_enforced`
/// and the phone's root access ask.
pub fn enforced_here() -> bool {
    platform_fenceable() && bwrap_available()
}

pub fn configured_read_only_paths() -> Vec<String> {
    let home = paths::home_dir();
    let settings = settings();
    let mut seen = HashSet::new();
    settings
        .agent_fence_paths()
        .into_iter()
        .filter_map(|raw| {
            let value = raw.trim();
            if value.is_empty() {
                return None;
            }
            let path = if value == "~" {
                home.clone()
            } else if let Some(rest) = value.strip_prefix("~/") {
                home.join(rest)
            } else {
                PathBuf::from(value)
            };
            path.is_absolute()
                .then(|| path.to_string_lossy().into_owned())
        })
        .filter(|p| seen.insert(p.clone()))
        .collect()
}

/// Directories the fence must restore read-only for `cmd` to be launchable
/// at all: the directory the command is found in on `path_dirs`, plus the
/// directory of every symlink hop down to the real executable. The empty home
/// tmpfs hides everything under `home`, so an installer's `~/.local/bin/claude`
/// → `~/.local/share/claude/versions/<v>` link would otherwise dangle inside
/// the sandbox and `bwrap` fails with `execvp claude: No such file or
/// directory`. Only hops under `home` matter (the host root is already visible
/// read-only), and directories already covered by `visible` are skipped.
///
/// A script's `#!` interpreter is followed the same way, and a Python entry
/// point in a venv (`uv tool`, pipx — Mistral's `vibe`) brings the whole venv
/// plus the base interpreter's prefix from `pyvenv.cfg`: the venv's
/// `bin/python` links into `~/.local/share/uv/python/…`, and without it the
/// kernel reports the missing interpreter as the script itself not found.
///
/// An install root is data (gap 164): an installer, or an npm dependency's
/// `postinstall`, wrote every file in it. Once the walk reaches a file inside
/// one of `data_roots`, a link hop, an interpreter path on a `#!` line or a
/// `pyvenv.cfg` `home =` line is followed out of the root only into a folder
/// outside the user's home (already visible read-only) or into one of the
/// toolchain homes of [`INSTALL_ROOT_TOOLCHAINS`]; anything else ends the
/// walk there and nothing of it is bound. A bare `#!/usr/bin/env node` name
/// is looked up on `path_dirs` afresh: the user's PATH picks it, not the root.
///
/// Pure over the filesystem: it reads links but never mounts anything, and a
/// command that cannot be found on the host yields nothing — bubblewrap then
/// reports the same not-found error the shell would.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
pub(crate) fn command_bind_paths(
    cmd: &str,
    path_dirs: &[PathBuf],
    home: &Path,
    visible: &[String],
    data_roots: &[PathBuf],
) -> Vec<String> {
    let walk = BindWalk { path_dirs, home, visible, data: DataRoots::new(home, data_roots) };
    let mut out: Vec<String> = Vec::new();
    walk.collect(cmd, false, &mut out, 0);
    // A venv root makes its own `bin/` hop redundant.
    let all = out.clone();
    out.retain(|d| !all.iter().any(|o| o != d && Path::new(d).starts_with(o)));
    out
}

/// The toolchain homes, relative to the user's home, that a program inside an
/// install root may lead into (a link, a `#!` path, a `pyvenv.cfg` `home =`):
/// where a launcher an installer wrote legitimately finds its interpreter —
/// uv's managed Pythons; nvm's, fnm's, Volta's, pnpm's, mise's and asdf's
/// Node versions; bun, Rust, pyenv and conda. Interpreter installs only, never
/// a config or credential folder; the cargo credential mask applies after.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
pub(crate) const INSTALL_ROOT_TOOLCHAINS: &[&str] = &[
    ".local/share/uv/python",
    ".nvm/versions",
    ".local/share/fnm/node-versions",
    ".fnm/node-versions",
    "Library/Application Support/fnm/node-versions",
    ".volta/tools/image",
    ".local/share/pnpm",
    "Library/pnpm",
    ".local/share/mise/installs",
    ".asdf/installs",
    ".bun/bin",
    ".cargo/bin",
    ".rustup/toolchains",
    ".pyenv/versions",
    "anaconda3",
    "miniconda3",
];

/// The install roots every fence treats as data for [`command_bind_paths`]:
/// the agents' (`agent_install`) and the local runtimes' (`local_runtime`).
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
pub(crate) fn install_data_roots(state_dir: &Path) -> Vec<PathBuf> {
    vec![
        crate::services::agent_install::install_root_in(state_dir),
        crate::services::local_runtime::install::install_root_of(state_dir),
    ]
}

/// [`command_bind_paths`] for an agent CLI in a scope's fence, the assistant's
/// included: the install roots are data, and the agents' root, which
/// `add_install_mount` mounts whole, adds no hops of its own.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
pub(crate) fn agent_cli_bind_paths(
    cmd: &str,
    search_dirs: &[PathBuf],
    home: &Path,
    visible: &[String],
    state_dir: &Path,
) -> Vec<String> {
    let mut visible = visible.to_vec();
    let root = crate::services::agent_install::install_root_in(state_dir);
    if root.is_dir() {
        visible.push(root.to_string_lossy().into_owned());
    }
    command_bind_paths(cmd, search_dirs, home, &visible, &install_data_roots(state_dir))
}

/// The install roots and the toolchain list, each as spelled and as resolved,
/// so a link inside a root cannot pass a home folder off as either.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
struct DataRoots {
    roots: Vec<PathBuf>,
    real_roots: Vec<PathBuf>,
    homes: Vec<PathBuf>,
    toolchains: Vec<PathBuf>,
}

#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
impl DataRoots {
    fn new(home: &Path, roots: &[PathBuf]) -> Self {
        let homes: Vec<PathBuf> = std::iter::once(home.to_path_buf()).chain(std::fs::canonicalize(home).ok()).collect();
        let toolchains = homes
            .iter()
            .flat_map(|h| INSTALL_ROOT_TOOLCHAINS.iter().map(move |rel| rel.split('/').fold(h.clone(), |p, seg| p.join(seg))))
            .collect();
        let roots: Vec<PathBuf> = roots.iter().map(|r| normalize_lexically(r)).collect();
        let real_roots = roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).collect();
        Self { roots, real_roots, homes, toolchains }
    }

    /// Whether the file `path` lies in an install root, as spelled or resolved.
    fn holds(&self, path: &Path) -> bool {
        self.roots.iter().any(|r| path.starts_with(r))
            || path
                .parent()
                .and_then(|dir| std::fs::canonicalize(dir).ok())
                .is_some_and(|dir| self.real_roots.iter().any(|r| dir.starts_with(r)))
    }

    /// Whether a walk that came through an install root may go on to, and
    /// bind, `dir`: resolved, it lies in a root; or both as spelled and as
    /// resolved it lies in a toolchain home or outside the user's home. A
    /// folder that does not resolve is refused.
    fn admits(&self, dir: &Path) -> bool {
        let Ok(real) = std::fs::canonicalize(dir) else {
            return false;
        };
        let toolchain_or_outside =
            |p: &Path| !self.homes.iter().any(|h| p.starts_with(h)) || self.toolchains.iter().any(|t| p.starts_with(t));
        self.real_roots.iter().any(|r| real.starts_with(r))
            || (toolchain_or_outside(&real)
                && (self.roots.iter().any(|r| dir.starts_with(r)) || toolchain_or_outside(dir)))
    }
}

/// One [`command_bind_paths`] walk.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
struct BindWalk<'a> {
    path_dirs: &'a [PathBuf],
    home: &'a Path,
    visible: &'a [String],
    data: DataRoots,
}

#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
impl BindWalk<'_> {
    fn push(&self, dir: &Path, out: &mut Vec<String>) {
        let covered = self.visible.iter().any(|v| dir == Path::new(v) || dir.starts_with(v));
        if dir.starts_with(self.home) && dir != self.home && !covered {
            let dir = dir.to_string_lossy().into_owned();
            if !out.contains(&dir) {
                out.push(dir);
            }
        }
    }

    /// Walk `cmd`; `from_root` when an install root's file named it by path.
    fn collect(&self, cmd: &str, mut from_root: bool, out: &mut Vec<String>, depth: usize) {
        let start = if cmd.contains('/') {
            Some(normalize_lexically(Path::new(cmd)))
        } else {
            self.path_dirs.iter().map(|dir| dir.join(cmd)).find(|cand| cand.is_file())
        };
        let Some(mut cur) = start else {
            return;
        };
        // A symlink loop is not launchable anyway; bound the walk instead of hanging.
        for _ in 0..40 {
            from_root |= self.data.holds(&cur);
            if let Some(dir) = cur.parent() {
                if from_root && !self.data.admits(dir) {
                    return;
                }
                self.push(dir, out);
            }
            match std::fs::read_link(&cur) {
                Ok(target) => {
                    let joined = match cur.parent() {
                        Some(dir) if !target.is_absolute() => dir.join(&target),
                        _ => target,
                    };
                    cur = normalize_lexically(&joined);
                }
                Err(_) => break,
            }
        }
        if let Some(venv) = python_venv_root(&cur) {
            if from_root && !self.data.admits(&venv) {
                return;
            }
            self.push(&venv, out);
            if let Some(prefix) = venv_base_prefix(&venv, self.home) {
                if !from_root || self.data.admits(&prefix) {
                    self.push(&prefix, out);
                }
            }
        }
        // `#!/usr/bin/env node` → `node`; an interpreter chain deeper than this
        // is not something an installer writes. A path on the line is the
        // script's own pick; a bare name, the PATH's.
        if depth < 4 {
            if let Some(interp) = shebang_interpreter(&cur) {
                let carried = from_root && interp.contains('/');
                self.collect(&interp, carried, out, depth + 1);
            }
        }
    }
}

/// `<venv>` when `exe` sits in `<venv>/bin` next to a `pyvenv.cfg`.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
fn python_venv_root(exe: &Path) -> Option<PathBuf> {
    let bin = exe.parent()?;
    let venv = bin.parent()?;
    (bin.file_name()? == "bin" && venv.join("pyvenv.cfg").is_file()).then(|| venv.to_path_buf())
}

/// The base interpreter's install prefix (`home = <prefix>/bin` in
/// `pyvenv.cfg`): its stdlib sits in `<prefix>/lib`. Never the home itself or
/// `~/.local`, which a venv made from a `pip --user` Python would name.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
fn venv_base_prefix(venv: &Path, home: &Path) -> Option<PathBuf> {
    let cfg = std::fs::read_to_string(venv.join("pyvenv.cfg")).ok()?;
    let bin = cfg.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;
        (key.trim() == "home").then(|| normalize_lexically(Path::new(value.trim())))
    })?;
    let prefix = if bin.file_name()? == "bin" { bin.parent()? } else { &bin };
    (prefix.is_absolute() && prefix != home && prefix != home.join(".local"))
        .then(|| prefix.to_path_buf())
}

/// The interpreter a `#!` script names, as a path or (behind `env`) a bare
/// command for `path_dirs`. Anything that is not a script yields nothing.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
fn shebang_interpreter(exe: &Path) -> Option<String> {
    use std::io::Read;
    let mut head = [0u8; 256];
    let n = std::fs::File::open(exe).ok()?.read(&mut head).ok()?;
    let line = head[..n].strip_prefix(b"#!")?;
    let line = &line[..line.iter().position(|b| *b == b'\n').unwrap_or(line.len())];
    let line = std::str::from_utf8(line).ok()?;
    let mut words = line.split_whitespace();
    let interp = words.next()?;
    if basename(interp) == "env" {
        words.find(|w| !w.starts_with('-') && !w.contains('=')).map(str::to_string)
    } else {
        Some(interp.to_string())
    }
}

/// Collapse `.` and `..` without touching the filesystem, so a relative link
/// target like `../share/claude/versions/2.1.251` yields a clean mount path.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
fn normalize_lexically(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Give a fenced agent the agent PATH (`paths::agent_launch_path`: the shims,
/// then Tabtivity's own CLI installs) unless the tab set one. It goes into the
/// tab's environment, not just the spawn's, so a tmux pane (exported on its
/// command line, `tmux_local::tab_path`)
/// and the shim's lookup past itself inside the fence see it too: the host's
/// own PATH no longer carries the install tree.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub(crate) fn set_agent_path(opts: &mut PtyOptions) {
    if opts.env.contains_key("PATH") {
        return;
    }
    if let Some(path) = paths::agent_launch_path() {
        opts.env.insert("PATH".to_string(), path.to_string_lossy().into_owned());
    }
}

/// PATH as the fenced command will see it: an explicit per-tab override wins,
/// otherwise the agent PATH [`set_agent_path`] gives it.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn command_search_dirs(opts: &PtyOptions) -> Vec<PathBuf> {
    let path = opts
        .env
        .get("PATH")
        .map(std::ffi::OsString::from)
        .or_else(paths::agent_launch_path)
        .unwrap_or_default();
    // The shell-tab shims are not the CLI; the real install is what gets bound.
    let shims = crate::services::agent_bin::bin_dir();
    std::env::split_paths(&path).filter(|d| *d != shims).collect()
}

/// Cache successful probes only: installing/unblocking the tool must let the
/// next tab start without restarting Tabtivity. Serialize probes across callers.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn probe_until_available(cache: &Mutex<bool>, probe: impl FnOnce() -> bool) -> bool {
    let mut available = cache.lock_ok();
    if !*available {
        *available = probe();
    }
    *available
}

/// Probe the actual unprivileged sandbox operation, rather than merely
/// checking that a binary named `bwrap` exists. On macOS the probe is the
/// equivalent `sandbox-exec` no-op profile (the tool ships with the OS, but a
/// managed Mac can have it policy-blocked). The name is kept for the frontend's
/// `bwrap_available` field, which on macOS means "sandbox-exec works".
pub fn bwrap_available() -> bool {
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        false
    }
    #[cfg(target_os = "macos")]
    {
        static AVAILABLE: Mutex<bool> = Mutex::new(false);
        probe_until_available(&AVAILABLE, || {
            // With the escape denials (2442n): a Mac that refuses them starts
            // no agent rather than one that can launch outside the fence.
            let profile = format!("(version 1)\n(allow default)\n{SEATBELT_ESCAPE_DENIALS}");
            crate::paths::command_no_window("/usr/bin/sandbox-exec")
                .args(["-p", &profile, "/usr/bin/true"])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        })
    }
    #[cfg(target_os = "linux")]
    {
        static AVAILABLE: Mutex<bool> = Mutex::new(false);
        probe_until_available(&AVAILABLE, || {
            // Root-owned system copy only (#861): a `bwrap` planted in a
            // user-writable PATH dir would be the fence itself. None: closed.
            let Some(bwrap) = crate::paths::system_executable("bwrap") else {
                return false;
            };
            let probe = crate::paths::command_no_window(bwrap)
                .args([
                    "--ro-bind",
                    "/",
                    "/",
                    "--dev",
                    "/dev",
                    "--proc",
                    "/proc",
                    "--unshare-pid",
                    "--die-with-parent",
                    "--",
                    "/bin/true",
                ])
                .output();
            match probe {
                Ok(out) if out.status.success() => true,
                Ok(out) => {
                    report_probe_failure(&String::from_utf8_lossy(&out.stderr));
                    false
                }
                Err(e) => {
                    report_probe_failure(&e.to_string());
                    false
                }
            }
        })
    }
}

/// Say once per process why a `bwrap` that *exists* still could not sandbox —
/// on stderr, which is the window's log or the sidecar's journal. The refusal
/// the user sees stays the install advice, which is right for the common case;
/// this is for the other one, where the binary is fine and the *process* is
/// not, and nothing else in the log would ever say so.
#[cfg(target_os = "linux")]
fn report_probe_failure(stderr: &str) {
    static REPORTED: std::sync::Once = std::sync::Once::new();
    REPORTED.call_once(|| {
        let label = std::fs::read_to_string("/proc/self/attr/current").ok();
        eprintln!("agent_fence: {}", probe_failure_note(stderr, label.as_deref()));
    });
}

/// The log line for a failed probe: bwrap's own words and this process's
/// AppArmor label. A label under Ubuntu's `unprivileged_userns` profile is
/// named for what it is — the process already sits in a user namespace that
/// denies every capability (a systemd unit with a mount-namespace directive
/// puts a user service there, see `commands::mobile_control::systemd_unit`),
/// so no bwrap it spawns can ever create a sandbox, whatever is installed.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn probe_failure_note(stderr: &str, apparmor_label: Option<&str>) -> String {
    let detail = match stderr.trim() {
        "" => "no output",
        words => words,
    };
    let label = apparmor_label
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .unwrap_or("unknown");
    let mut note = format!(
        "bubblewrap is installed but its probe failed (AppArmor label of this process: {label}): {detail}"
    );
    if label.contains("unprivileged_userns") {
        note.push_str(
            " — this process already runs inside a user namespace AppArmor confines, so nothing it starts can create a sandbox; a systemd user unit with a mount-namespace directive (ProtectSystem=, ProtectHome=, PrivateTmp=, …) lands there on Ubuntu",
        );
    }
    note
}

#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
fn mount_pair(pair: &str, read_only: bool) -> Option<BindMount> {
    let (src, dst) = pair.split_once(':')?;
    Some(BindMount {
        src: src.to_string(),
        dst: dst.to_string(),
        read_only,
    })
}

/// The local-model tabs' own state: `<state_dir>/vibe_local`, where
/// `commands::ollama::prepare_local_agent` writes one `VIBE_HOME` per model
/// (`config.toml` naming the Ollama provider and the active model, `logs/`,
/// `.env`).
///
/// Unmounted it is hidden like everything else under the `$HOME` tmpfs, and a
/// fenced Mistral/vibe tab found no config at all: it fell back to vibe's cloud
/// default and opened asking for `MISTRAL_API_KEY` — "the local model doesn't
/// work", on every fenced scope, most visibly the root console, which has no
/// per-project fence override to turn off.
///
/// Only the spawn's **own** home, and only for a spawn whose `VIBE_HOME` names
/// one ([`local_model_home`]). Mounting the whole directory into every fenced
/// tab let any agent — a Claude tab in some project — plant a hook, tool or
/// config there that the next local-model tab ran, possibly unfenced or in the
/// root console's fence (threat model gap 7). Inside the home, everything
/// vibe loads code, hooks, env, instructions or config from is read-only
/// ([`LOCAL_MODEL_CONTROL`]); vibe keeps writing its logs, history, cache and
/// trusted-folder list beside them.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub(crate) fn local_model_mounts(home: Option<&Path>) -> Result<(Vec<BindMount>, Vec<ControlPin>), String> {
    let Some(home) = home else {
        return Ok((Vec::new(), Vec::new()));
    };
    // Tabtivity's hook alone, whatever an earlier tab left in the file. First,
    // so a missing file exists before it is pinned; a rewrite goes in place
    // (same inode), so another spawn of the model rewriting it after these
    // pins does not refuse this one, and running tabs keep their bind.
    if let Err(e) = crate::services::agent_session::register_vibe_hook_in(home) {
        eprintln!("agent_fence: reset local vibe hooks: {e}");
    }
    let pins = local_model_control_paths(home)?;
    let path = home.to_string_lossy().into_owned();
    let mut mounts = vec![BindMount {
        src: path.clone(),
        dst: path,
        read_only: false,
    }];
    // Placed after the home mount, so they shadow it.
    mounts.extend(pins.iter().map(|pin| {
        let p = pin.path.to_string_lossy().into_owned();
        BindMount {
            src: p.clone(),
            dst: p,
            read_only: true,
        }
    }));
    Ok((mounts, pins))
}

/// What vibe reads from `VIBE_HOME` that makes it run or trust something:
/// `config.toml` (MCP servers, enabled tools), `hooks.toml`, `.env`,
/// `AGENTS.md`, and the user tool/plugin/skill/agent/prompt dirs.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
const LOCAL_MODEL_CONTROL: &[(&str, bool)] = &[
    ("config.toml", false),
    ("hooks.toml", false),
    (".env", false),
    ("AGENTS.md", false),
    ("tools", true),
    ("plugins", true),
    ("skills", true),
    ("agents", true),
    ("prompts", true),
];

/// One [`LOCAL_MODEL_CONTROL`] path as [`local_model_control_paths`] left it,
/// with the `(device, inode)` its handle saw (`None` on Windows, where this
/// only runs in tests).
#[cfg(any(target_os = "linux", target_os = "macos", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ControlPin {
    pub path: PathBuf,
    ino: Option<(u64, u64)>,
}

/// Every [`LOCAL_MODEL_CONTROL`] path in `home`, created empty where missing:
/// a path that doesn't exist can't be mounted read-only, and one the agent
/// could create would be as good as writable. An empty `.env` or `AGENTS.md`
/// changes nothing (vibe skips a blank instructions file).
///
/// Another running tab of the same model can write this folder while the
/// spawn sets it up (gap 30), so every step goes through a handle on `home`
/// (`services::home_io`): a link, FIFO or socket at a control name is
/// unlinked relative to the handle — never followed — and the file or folder
/// made with `O_CREAT | O_NOFOLLOW` / `mkdirat`. Each path's identity comes
/// from a handle opened on it, for [`verify_control_pins`] to compare just
/// before the fence argv is built. Any path that cannot be set up refuses the
/// spawn: an unmounted control path would stay writable to the agent.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub(crate) fn local_model_control_paths(home: &Path) -> Result<Vec<ControlPin>, String> {
    let refuse = |what: &Path, why: &dyn std::fmt::Display| {
        format!(
            "Agent sandbox: could not prepare the local model's {} ({why}), so this agent was not started.",
            what.display()
        )
    };
    let dir = crate::services::home_io::HomeDir::open_existing(home, "")
        .ok_or_else(|| refuse(home, &"not a folder"))?;
    let mut out = Vec::new();
    for &(name, is_dir) in LOCAL_MODEL_CONTROL {
        let file = dir.file(name).ok_or_else(|| refuse(&home.join(name), &"bad name"))?;
        let meta = file.ensure(is_dir).map_err(|e| refuse(&file.path(), &e))?;
        out.push(ControlPin { path: file.path(), ino: meta.ino });
    }
    Ok(out)
}

/// Re-`lstat` each pinned control path and refuse unless the inode there is
/// still the one set up (fail closed). bubblewrap and Seatbelt take the paths
/// by name, so this runs as the last step before the fence argv is built; the
/// window between it and the sandbox opening the path remains (gap 30's
/// residual).
#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub(crate) fn verify_control_pins(pins: &[ControlPin]) -> Result<(), String> {
    for pin in pins {
        let now = std::fs::symlink_metadata(&pin.path).ok();
        let same = now.is_some_and(|m| {
            #[cfg(unix)]
            let ino = {
                use std::os::unix::fs::MetadataExt;
                Some((m.dev(), m.ino()))
            };
            #[cfg(not(unix))]
            let ino = None;
            !m.file_type().is_symlink() && ino == pin.ino
        });
        if !same {
            return Err(format!(
                "Agent sandbox: the local model's {} changed while this tab was starting, so this agent was not started. Start it again; if this keeps happening, close the model's other tabs first.",
                pin.path.display()
            ));
        }
    }
    Ok(())
}

/// The spawn's own local-model home: its `VIBE_HOME`, when that is a direct
/// child of `<state_dir>/vibe_local` and an existing directory. The value comes
/// from the renderer, so this is the only shape a read-write mount is built
/// from; anything else mounts nothing.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub(crate) fn local_model_home(
    env: &std::collections::HashMap<String, String>,
    state_dir: &Path,
) -> Option<PathBuf> {
    let candidate = PathBuf::from(env.get("VIBE_HOME")?);
    let child = candidate.strip_prefix(state_dir.join("vibe_local")).ok()?;
    let mut parts = child.components();
    let one = matches!(parts.next(), Some(std::path::Component::Normal(_))) && parts.next().is_none();
    let real_dir = std::fs::symlink_metadata(&candidate).is_ok_and(|m| m.is_dir());
    (one && real_dir).then_some(candidate)
}

/// The support mounts every fenced tab gets on top of its scope home
/// (`services::agent_home`, bound over `$HOME`): the scope's own live-session
/// slice at the canonical path the hook script writes, the hook scripts and
/// Tabtivity's commands read-only and the spawn's own local-model home.
/// Everything else an agent keeps — config, transcripts, session stores, its
/// copy of the shared logins — is simply in the home.
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
fn agent_state_mounts(
    scope_id: &str,
    env: &std::collections::HashMap<String, String>,
    cwd: &str,
) -> Result<(Vec<BindMount>, Vec<ControlPin>), String> {
    let state_dir = storage::state_dir();
    let live_root = crate::services::agent_session::live_sessions_dir();
    let live_own = crate::services::agent_session::project_live_sessions_dir(scope_id);
    let _ = std::fs::create_dir_all(&live_own);
    let mut mounts = vec![BindMount {
        src: live_own.to_string_lossy().into_owned(),
        dst: live_root.to_string_lossy().into_owned(),
        read_only: false,
    }];
    mounts.extend(scope_extra_mounts(scope_id, &state_dir, cwd)?);
    mounts.extend(
        crate::services::sandbox::ro_mounts_for_hooks(&state_dir.join("hooks"))
            .into_iter()
            .filter_map(|m| mount_pair(&m, true)),
    );
    let (local, pins) = local_model_mounts(local_model_home(env, &state_dir).as_deref())?;
    mounts.extend(local);
    let bin = crate::services::agent_bin::bin_dir();
    let _ = std::fs::create_dir_all(&bin);
    let bin = bin.to_string_lossy().into_owned();
    mounts.push(BindMount { src: bin.clone(), dst: bin, read_only: true });
    // Logins are per-home copies in the home itself (`services::agent_auth`);
    // nothing shared is bound in.
    add_install_mount(&mut mounts, &state_dir);
    Ok((mounts, pins))
}

/// Installs live inside private state, so they must be explicit support mounts
/// restored after the final state mask, not just entries in the early allowlist.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn add_install_mount(mounts: &mut Vec<BindMount>, state_dir: &Path) {
    let root = crate::services::agent_install::install_root_in(state_dir);
    if root.is_dir() {
        let root = root.to_string_lossy().into_owned();
        mounts.push(BindMount { src: root.clone(), dst: root, read_only: true });
    }
}

/// Both Cargo credential spellings, including an explicit CARGO_HOME and
/// canonical aliases. Read-only toolchain mounts must not disclose tokens.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub(crate) fn cargo_credential_paths(home: &Path, cargo_home: Option<&Path>, cwd: &Path, allow_credentials: bool) -> Vec<String> {
    if allow_credentials {
        return Vec::new();
    }
    let mut homes = vec![home.join(".cargo")];
    if let Some(path) = cargo_home {
        homes.push(if path.is_absolute() { path.to_owned() } else { cwd.join(path) });
    }
    let mut paths = Vec::new();
    for home in homes {
        for name in ["credentials", "credentials.toml"] {
            let path = home.join(name);
            paths.push(path.clone());
            if let Ok(canonical) = path.canonicalize() {
                paths.push(canonical);
            }
        }
    }
    dedupe_paths(paths).into_iter().map(|p| p.to_string_lossy().into_owned()).collect()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn hidden_cargo_credentials(opts: &PtyOptions) -> Vec<String> {
    let cargo_home = opts.env.get("CARGO_HOME").map(PathBuf::from)
        .or_else(|| std::env::var_os("CARGO_HOME").map(PathBuf::from));
    cargo_credential_paths(&paths::home_dir(), cargo_home.as_deref(), Path::new(&opts.cwd),
        settings().agent_fence_cargo_credentials.unwrap_or(false))
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn mask_cargo_credentials(args: &mut Vec<String>, hidden: Vec<String>) {
    let separator = args.iter().position(|arg| arg == "--").unwrap();
    let masks = hidden.into_iter()
        .filter(|p| Path::new(p).is_file())
        .flat_map(|path| ["--ro-bind".to_string(), "/dev/null".to_string(), path]);
    args.splice(separator..separator, masks);
}

/// Re-mount the repo's git control files over the read-write roots (#158):
/// each pinned `.git` onto itself first (a mount point cannot be renamed away
/// and replaced by a `gitdir:` pointer), then the control files read-only, so
/// the agent can commit but cannot plant a hook or a `core.fsmonitor` for the
/// next unsandboxed git to run. Placed before `--`, after every root bind.
#[cfg(any(target_os = "linux", test))]
fn guard_git_control(args: &mut Vec<String>, guard: crate::services::git_guard::GuardPaths) {
    let separator = args.iter().position(|arg| arg == "--").unwrap();
    let path = |p: std::path::PathBuf| p.to_string_lossy().into_owned();
    let pins = guard.pinned.into_iter().map(path).flat_map(|p| ["--bind".to_string(), p.clone(), p]);
    let read_only = guard
        .read_only
        .into_iter()
        .map(path)
        .flat_map(|p| ["--ro-bind".to_string(), p.clone(), p]);
    let binds: Vec<String> = pins.chain(read_only).collect();
    args.splice(separator..separator, binds);
}

/// `(audit arch, nr mask, [add_key, request_key, keyctl], ioctl)` for the native
/// architecture and the 32-bit one its kernel also runs: a 32-bit binary
/// reaches the same keyring through the compat table. x32 is x86-64's `arch`
/// with bit 30 set in `nr` and shares its numbers, hence the mask.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const KEYRING_SYSCALLS: &[(u32, u32, [u32; 3], u32)] = &[
    (0xC000_003E, 0xBFFF_FFFF, [248, 249, 250], 16),
    (0x4000_0003, u32::MAX, [286, 287, 288], 54),
];
#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
const KEYRING_SYSCALLS: &[(u32, u32, [u32; 3], u32)] = &[
    (0xC000_00B7, u32::MAX, [217, 218, 219], 29),
    (0x4000_0028, u32::MAX, [309, 310, 311], 54),
];
#[cfg(all(target_os = "linux", target_arch = "riscv64"))]
const KEYRING_SYSCALLS: &[(u32, u32, [u32; 3], u32)] = &[(0xC000_00F3, u32::MAX, [217, 218, 219], 29)];
#[cfg(all(
    target_os = "linux",
    not(any(target_arch = "x86_64", target_arch = "aarch64", target_arch = "riscv64"))
))]
const KEYRING_SYSCALLS: &[(u32, u32, [u32; 3], u32)] = &[];

/// The seccomp program every fenced agent runs under (bwrap `--seccomp`): the
/// kernel keyring syscalls `add_key`, `request_key` and `keyctl` fail with
/// `EPERM`, and so does `ioctl` with `TIOCSTI` (push a byte into a terminal's
/// input queue) or `TIOCLINUX` (paste the console selection); everything else
/// is allowed. `None` on an architecture without a table, which the fence
/// refuses rather than launching without it.
///
/// The two terminal requests are the same on every architecture in the table
/// (the generic `asm-generic/ioctls.h` numbers). A fenced process shares its
/// controlling terminal with whatever started it (the pane after the agent
/// exits, the user's shell), and `TIOCSTI` types into it; kernels from 6.2 can
/// switch it off with `dev.tty.legacy_tiocsti` but most distributions leave it
/// on. `ioctl`'s request is an `unsigned int`: only the low half of the
/// argument is compared.
///
/// Only Tabtivity needs the keyring. Its saved secrets (`remote_credentials`) are
/// cached there in front of the Secret Service, in the login session keyring
/// every process inherits, bubblewrap included. The private `/run` hides the
/// Secret Service's socket but nothing reached by syscall, so without this a
/// fenced agent could read every saved SSH, VPN and mail password and the mail
/// store key. No agent gets a keyring of its own either.
///
/// Classic BPF over `seccomp_data` (`nr` at offset 0, `arch` at 4, `args[1]`
/// at 24). An architecture outside the table gets `EPERM` for every syscall.
#[cfg(target_os = "linux")]
pub(crate) fn keyring_seccomp_filter() -> Option<Vec<u8>> {
    const LD_W_ABS: u16 = 0x20;
    const ALU_AND_K: u16 = 0x54;
    const JMP_JEQ_K: u16 = 0x15;
    const RET_K: u16 = 0x06;
    const ALLOW: u32 = 0x7fff_0000;
    // SECCOMP_RET_ERRNO | EPERM (1). A literal: `libc` is a Unix-only dependency
    // and this also compiles into the Windows test build.
    const EPERM: u32 = 0x0005_0000 | 1;
    fn op(code: u16, jt: u8, jf: u8, k: u32) -> [u8; 8] {
        let mut out = [0u8; 8];
        out[..2].copy_from_slice(&code.to_ne_bytes());
        out[2] = jt;
        out[3] = jf;
        out[4..].copy_from_slice(&k.to_ne_bytes());
        out
    }
    // `TIOCSTI` and `TIOCLINUX` (`asm-generic/ioctls.h`).
    const DENIED_IOCTLS: [u32; 2] = [0x5412, 0x541C];
    // The low half of `args[1]`, the `ioctl` request (every architecture in the
    // table is little-endian).
    const ARG1_LOW: u32 = 24;
    if KEYRING_SYSCALLS.is_empty() {
        return None;
    }
    let mut prog = vec![op(LD_W_ABS, 0, 0, 4)];
    for (arch, mask, keyring, ioctl) in KEYRING_SYSCALLS {
        let mut body = vec![op(LD_W_ABS, 0, 0, 0)];
        if *mask != u32::MAX {
            body.push(op(ALU_AND_K, 0, 0, *mask));
        }
        // Layout from here: the keyring checks, the `ioctl` check, an allow,
        // then the request checks, an allow and the deny every match jumps to.
        let first = body.len();
        let ioctl_at = first + keyring.len();
        let deny_at = ioctl_at + 1 + 1 + 1 + DENIED_IOCTLS.len() + 1;
        let jump = |at: usize, to: usize| (to - at - 1) as u8;
        for (i, nr) in keyring.iter().enumerate() {
            body.push(op(JMP_JEQ_K, jump(first + i, deny_at), 0, *nr));
        }
        body.push(op(JMP_JEQ_K, 1, 0, *ioctl));
        body.push(op(RET_K, 0, 0, ALLOW));
        body.push(op(LD_W_ABS, 0, 0, ARG1_LOW));
        for (i, request) in DENIED_IOCTLS.iter().enumerate() {
            body.push(op(JMP_JEQ_K, jump(ioctl_at + 3 + i, deny_at), 0, *request));
        }
        body.push(op(RET_K, 0, 0, ALLOW));
        body.push(op(RET_K, 0, 0, EPERM));
        debug_assert_eq!(body.len(), deny_at + 1);
        // Another architecture skips this block with `arch` still loaded.
        prog.push(op(JMP_JEQ_K, 0, body.len() as u8, *arch));
        prog.extend(body);
    }
    prog.push(op(RET_K, 0, 0, EPERM));
    Some(prog.concat())
}

/// The shell script that hands bwrap the filter: bwrap takes a seccomp program
/// only as a descriptor, and no spawn path here can pass one (portable-pty
/// closes inherited descriptors, tmux starts the command from its server), so
/// the shell opens it at the last moment and `exec`s: the process is bwrap from
/// then on. `$1` is the filter file, `$0` the program, the rest its argv.
#[cfg(any(target_os = "linux", all(test, unix)))]
const SECCOMP_LAUNCHER: &str = "f=$1; shift; exec \"$0\" \"$@\" 9<\"$f\"";

/// `(cmd, args)` that run bwrap with `argv` under [`keyring_seccomp_filter`],
/// through `step` — Tabtivity's binary and its mode, [`launcher_step`] — when
/// there is one; the step execs bwrap with descriptor 9 still open.
#[cfg(any(target_os = "linux", all(test, unix)))]
pub(crate) fn seccomp_launcher(
    bwrap: &str,
    step: Option<(&str, &str)>,
    filter: &Path,
    argv: Vec<String>,
) -> (String, Vec<String>) {
    let filter = filter.to_string_lossy().into_owned();
    let mut args = vec!["-c".to_string(), SECCOMP_LAUNCHER.to_string()];
    match step {
        Some((helper, mode)) => args.extend([helper.to_string(), filter, mode.to_string(), bwrap.to_string()]),
        None => args.extend([bwrap.to_string(), filter]),
    }
    args.extend(["--seccomp".to_string(), "9".to_string()]);
    args.extend(argv);
    ("/bin/sh".to_string(), args)
}

/// The step in front of bwrap, as `(binary, mode)`: `--fence-scope` where this
/// kernel and bwrap take the Landlock scope (it maps carriers too), else
/// `--agent-exec` when the spawn carries a secret for `agent_exec` to map,
/// else none. `scope_helper` is `fence_scope::helper_for`'s answer.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn launcher_step(
    scope_helper: Option<String>,
    carries: bool,
    running_binary: impl FnOnce() -> String,
) -> Option<(String, &'static str)> {
    match scope_helper {
        Some(helper) => Some((helper, "--fence-scope")),
        None if carries => Some((running_binary(), crate::services::agent_exec::MODE_FLAG)),
        None => None,
    }
}

/// Write the filter where the launcher reads it: in the state dir, which the
/// fence masks, rewritten atomically at every spawn so a file edited on disk
/// never becomes the next agent's filter. Fails closed.
#[cfg(target_os = "linux")]
fn write_keyring_filter() -> Result<PathBuf, String> {
    write_keyring_filter_in(&storage::state_dir())
}

/// [`write_keyring_filter`] in `dir` (the install fence's tests use a temp one).
#[cfg(target_os = "linux")]
pub(crate) fn write_keyring_filter_in(dir: &Path) -> Result<PathBuf, String> {
    use std::io::Write as _;
    let prog = keyring_seccomp_filter()
        .ok_or_else(|| "Agent sandbox: no keyring filter for this CPU architecture".to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Agent sandbox: {e}"))?;
    let path = dir.join("agent-fence-seccomp.bpf");
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| format!("Agent sandbox: keyring filter: {e}"))?;
    tmp.write_all(&prog).map_err(|e| format!("Agent sandbox: keyring filter: {e}"))?;
    tmp.persist(&path).map_err(|e| format!("Agent sandbox: keyring filter: {e}"))?;
    Ok(path)
}

/// NixOS's current system profile, put back under the fence's private `/run`.
#[cfg(any(target_os = "linux", test))]
const NIXOS_SYSTEM_PROFILE: &str = "/run/current-system";

/// Pure bubblewrap argv builder.  Later mounts intentionally shadow earlier
/// ones: the scope home (or, with no `home_src`, an empty tmpfs) replaces the
/// user's home and hides everything in it, selected toolchain paths and
/// Tabtivity's support dirs are restored, and project/box roots finally become
/// read-write. `~/.cache` is a tmpfs over the home either way.
#[cfg(any(target_os = "linux", test))]
#[allow(clippy::too_many_arguments)]
pub(crate) fn bwrap_args(
    home: &str,
    home_src: Option<&str>,
    cwd: &str,
    cmd: &str,
    cmd_args: &[String],
    roots: &[PathBuf],
    extra_ro: &[String],
    mounts: &[BindMount],
) -> Vec<String> {
    let mut args = vec![
        "--ro-bind".into(),
        "/".into(),
        "/".into(),
        "--dev".into(),
        "/dev".into(),
        "--proc".into(),
        "/proc".into(),
        // The keyring's names (logins, hosts) are listed here even where the
        // seccomp filter denies every keyring call.
        "--ro-bind".into(),
        "/dev/null".into(),
        "/proc/keys".into(),
        "--ro-bind".into(),
        "/dev/null".into(),
        "/proc/key-users".into(),
        "--tmpfs".into(),
        "/tmp".into(),
        "--tmpfs".into(),
        "/run".into(),
        "--ro-bind-try".into(),
        "/run/systemd/resolve".into(),
        "/run/systemd/resolve".into(),
        // NixOS keeps every system program (and nix-ld's loader behind
        // `/lib64/ld-linux*`) under this link into the store; the store is
        // already readable through `/`, so it shows nothing new. Skipped elsewhere.
        "--ro-bind-try".into(),
        NIXOS_SYSTEM_PROFILE.into(),
        NIXOS_SYSTEM_PROFILE.into(),
    ];
    match home_src {
        Some(src) => args.extend(["--bind".into(), src.into(), home.into()]),
        None => args.extend(["--tmpfs".into(), home.into()]),
    }
    args.extend(["--tmpfs".into(), format!("{home}/.cache")]);
    for path in extra_ro {
        args.extend(["--ro-bind-try".into(), path.clone(), path.clone()]);
    }
    for mount in mounts {
        args.push(if mount.read_only {
            "--ro-bind".into()
        } else {
            "--bind".into()
        });
        args.push(mount.src.clone());
        args.push(mount.dst.clone());
    }
    for root in roots {
        let root = root.to_string_lossy().into_owned();
        args.extend(["--bind-try".into(), root.clone(), root]);
    }
    args.extend([
        "--unshare-pid".into(),
        "--die-with-parent".into(),
        "--chdir".into(),
        cwd.into(),
        "--".into(),
        cmd.into(),
    ]);
    args.extend(cmd_args.iter().cloned());
    args
}

/// Shadow the whole Tabtivity state tree, including its canonical alias. Explicit
/// tool mounts are restored afterwards; future private files stay hidden too.
/// Also the paths mail `attach` never reads from (`services::mail_attach`), on
/// every platform.
pub(crate) fn private_state_paths(state_dir: &Path) -> Vec<PathBuf> {
    let mut paths = vec![state_dir.to_path_buf()];
    if let Ok(real) = state_dir.canonicalize() { paths.push(real); }
    // A private store may itself be a symlink outside the state tree.
    for name in ["calendar.json", "projects.json", "settings.json", "boxes.json", "root_mcp", "mail",
        "time_summary.json", "usage_stats.json", "remote-projects", "sessions",
        crate::services::checkpoints::store::DIR, "checkpoints.json",
        crate::services::agent_global::GLOBAL_DIR] {
        paths.push(state_dir.join(name));
        if let Ok(real) = state_dir.join(name).canonicalize() { paths.push(real); }
    }
    paths.sort(); paths.dedup();
    paths
}

/// The app's own diagnostic logs, shown read-only through the state mask so an
/// agent asked "why did it crash" can read them: `crash.log` (crash, panic,
/// webview and frontend-error entries) and the frozen dev build's
/// `<dev-bin>.log` (the launcher's stdout/stderr). Only regular files are
/// listed — never a symlink, which would expose wherever it points. Each is
/// rewritten in place (`state_gc::cap_crash_log` trims without a rename; the
/// launcher rotates its log before the app starts), so the bind stays live
/// for the tab's lifetime.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn diagnostic_logs(state_dir: &Path) -> Vec<PathBuf> {
    ["crash.log".to_string(), format!("{}.log", crate::brand::DEV_BIN_NAME)]
        .into_iter()
        .map(|name| state_dir.join(name))
        .filter(|p| std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_file()))
        .collect()
}

/// Splice `items` into bubblewrap's `args` just before its `--` (at the end
/// when there is none yet): after every mount made so far, so nothing bound
/// earlier can re-expose what they hide.
#[cfg(any(target_os = "linux", test))]
fn splice_before_command(args: &mut Vec<String>, items: Vec<String>) {
    let separator = args.iter().position(|s| s == "--").unwrap_or(args.len());
    args.splice(separator..separator, items);
}

#[cfg(any(target_os = "linux", test))]
pub(crate) fn mask_private_state(args: &mut Vec<String>, state_dir: &Path, mounts: &[BindMount]) {
    mask_state(args, state_dir, mounts, true);
}

/// [`mask_private_state`] with `logs` choosing whether the app's diagnostic
/// logs show through the mask. The install fence shows none: its one view of
/// the state dir is the install root (`install_fence`).
#[cfg(any(target_os = "linux", test))]
pub(crate) fn mask_state(args: &mut Vec<String>, state_dir: &Path, mounts: &[BindMount], logs: bool) {
    let mut mask = Vec::new();
    for path in private_state_paths(state_dir) {
        if path.is_dir() { mask.extend(["--tmpfs".into(), path.to_string_lossy().into_owned()]); }
        else if path.exists() { mask.extend(["--ro-bind".into(), "/dev/null".into(), path.to_string_lossy().into_owned()]); }
    }
    // Only Tabtivity's explicit agent support mounts and its diagnostic logs
    // (read-only) may pierce the state mask. Project roots and user allowlists
    // are intentionally never restored here.
    for m in mounts.iter().filter(|m| Path::new(&m.dst).starts_with(state_dir)) {
        mask.extend([if m.read_only { "--ro-bind" } else { "--bind" }.into(), m.src.clone(), m.dst.clone()]);
    }
    for log in diagnostic_logs(state_dir).into_iter().filter(|_| logs) {
        let log = log.to_string_lossy().into_owned();
        mask.extend(["--ro-bind".into(), log.clone(), log]);
    }
    splice_before_command(args, mask);
}

/// Hide each local-models-only project's folder (`agent_privacy::mask_dirs`)
/// under an empty tmpfs, spliced in last like [`mask_private_state`]'s masks:
/// no allowlist, parent project or box root bound before can re-expose it.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn mask_local_models_only(args: &mut Vec<String>, dirs: &[PathBuf]) {
    let mask: Vec<String> = dirs.iter().flat_map(|d| ["--tmpfs".to_string(), d.to_string_lossy().into_owned()]).collect();
    splice_before_command(args, mask);
}

/// What a host's `/etc/claude-code` is, as far as the fence's mounts are concerned.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostClaudeDir {
    /// A folder: it can be covered with an empty tmpfs in place.
    Folder,
    /// Nothing there: the fence root is read-only, so the folder is added by an
    /// overlay of `/etc`.
    Missing,
}

/// Where Claude Code reads its machine-wide managed settings on Linux. It reads
/// `managed-settings.json` and the drop-in folder `managed-settings.d/` here
/// (strace of 2.1.319), and nowhere else on this platform; the environment override
/// of the path is compiled out of the release build.
#[cfg(any(target_os = "linux", test))]
const CLAUDE_MANAGED_DIR: &str = "/etc/claude-code";

/// The bubblewrap arguments that put `file` at `/etc/claude-code/managed-settings.json`
/// read-only, with no `managed-settings.d/` beside it and nothing writable in the
/// folder, so a drop-in the agent adds cannot be merged over it. `layer` is the
/// folder that holds `claude-code/managed-settings.json` (the overlay source used
/// when the host has no `/etc/claude-code`).
///
/// A folder on the host is covered with a tmpfs (hiding an administrator's own
/// policy and drop-ins inside this fence), the file bound into it and the tmpfs
/// remounted read-only. Without one bubblewrap cannot create a mount point in the
/// read-only `/etc` of the root bind, so `/etc` is overlaid read-only with `layer`
/// as a second source. Built, not run, here (the sandbox of this session forbids a
/// nested namespace): the argv shape is a unit test.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn managed_claude_args(host: HostClaudeDir, file: &Path, layer: &Path) -> Vec<String> {
    let s = |p: &Path| p.to_string_lossy().into_owned();
    let dest = format!("{CLAUDE_MANAGED_DIR}/managed-settings.json");
    match host {
        HostClaudeDir::Folder => vec![
            "--tmpfs".into(),
            CLAUDE_MANAGED_DIR.into(),
            "--ro-bind".into(),
            s(file),
            dest,
            "--remount-ro".into(),
            CLAUDE_MANAGED_DIR.into(),
        ],
        HostClaudeDir::Missing => vec![
            "--overlay-src".into(),
            "/etc".into(),
            "--overlay-src".into(),
            s(layer),
            "--ro-overlay".into(),
            "/etc".into(),
        ],
    }
}

/// Write `settings` where only Tabtivity can (`<state>/claude_managed/<digest>/claude-code/
/// managed-settings.json`, content-addressed so tabs of different models never share
/// a name) through the guarded file helpers, and say what [`managed_claude_args`] and
/// [`verify_control_pins`] need: the file, its layer folder and its pin. The file is
/// outside the project and the agent homes; the fence binds it read-only.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn write_managed_claude(state_dir: &Path, settings: &str) -> Result<(PathBuf, PathBuf, ControlPin), String> {
    let refuse = |why: &dyn std::fmt::Display| {
        format!("Agent sandbox: could not prepare the Claude Code settings the fence pins ({why}), so this agent was not started.")
    };
    let digest = crate::digest::sha256_hex(settings.as_bytes());
    let root = state_dir.join("claude_managed");
    let rel = format!("{digest}/claude-code/managed-settings.json");
    let file = crate::services::home_io::HomeFile::open(&root, &rel).ok_or_else(|| refuse(&"a link or file is in the way"))?;
    if file.read().as_deref() != Some(settings.as_bytes()) {
        file.write(settings.as_bytes()).map_err(|e| refuse(&e))?;
    }
    let meta = file.ensure(false).map_err(|e| refuse(&e))?;
    let path = file.path();
    Ok((path, root.join(&digest), ControlPin { path: file.path(), ino: meta.ino }))
}

/// [`HostClaudeDir`] of this machine; an `/etc/claude-code` that is not a folder (a
/// file, a link) refuses, since no mount can be placed over it safely.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn host_claude_dir(path: &Path) -> Result<HostClaudeDir, String> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => Ok(HostClaudeDir::Folder),
        Ok(_) => Err(format!(
            "Agent sandbox: {} is not a folder, so the sandbox cannot pin Claude Code's settings there and this agent was not started.",
            path.display()
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(HostClaudeDir::Missing),
        Err(e) => Err(format!("Agent sandbox: {} could not be looked at ({e}), so this agent was not started.", path.display())),
    }
}

/// A bubblewrap version as `--version` prints it: `(major, minor, patch)`.
#[cfg(any(target_os = "linux", test))]
pub(crate) type BwrapVersion = (u32, u32, u32);

/// The first bubblewrap with `--overlay-src` / `--ro-overlay`, which the pinned Claude
/// settings need on a host with no `/etc/claude-code` ([`managed_claude_args`]).
#[cfg(any(target_os = "linux", test))]
const OVERLAY_MIN_BWRAP: (u32, u32) = (0, 8);

/// The version in bubblewrap's `--version` output (`bubblewrap 0.11.1`): the first line
/// must start with `bubblewrap`; major and minor are required, a missing patch is 0
/// and a suffix after the digits (`0.9.0-rc1`) is dropped. Anything else is `None`.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_bwrap_version(out: &str) -> Option<BwrapVersion> {
    let rest = out.lines().next()?.trim().strip_prefix("bubblewrap")?;
    // A separator, not a longer program name.
    let rest = rest.strip_prefix(char::is_whitespace)?.trim();
    let num = |s: &str| s.chars().take_while(char::is_ascii_digit).collect::<String>().parse::<u32>().ok();
    let mut parts = rest.split('.');
    let major = num(parts.next()?)?;
    let minor = num(parts.next()?)?;
    let patch = parts.next().and_then(num).unwrap_or(0);
    Some((major, minor, patch))
}

/// Whether the bubblewrap found can build the mounts [`managed_claude_args`] chose for
/// `host`: the overlay form (no `/etc/claude-code` on the host) needs
/// [`OVERLAY_MIN_BWRAP`]. An older one, or one whose version could not be read, is
/// refused here by name, because bubblewrap's own answer is a bare "unknown option".
/// The tmpfs form uses options bubblewrap has had for years and is not checked.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn overlay_bwrap_check(host: HostClaudeDir, version: Option<BwrapVersion>) -> Result<(), String> {
    if host != HostClaudeDir::Missing {
        return Ok(());
    }
    let (major, minor) = OVERLAY_MIN_BWRAP;
    let need = format!("Agent sandbox: pinning Claude Code to the local model needs bubblewrap {major}.{minor} or newer on this machine");
    match version {
        Some(v) if (v.0, v.1) >= OVERLAY_MIN_BWRAP => Ok(()),
        Some((a, b, c)) => Err(format!(
            "{need}, and the installed bubblewrap is {a}.{b}.{c}, so this agent was not started. Update the bubblewrap package, or use another local agent."
        )),
        None => Err(format!(
            "{need}, and the installed version could not be read, so this agent was not started. Update the bubblewrap package, or use another local agent."
        )),
    }
}

/// The version of the bubblewrap at `bwrap` (`--version`), asked once per binary file:
/// the answer is kept until the file's modification time or size changes (an upgrade).
/// `None` when it cannot be run or its output is not a version, which
/// [`overlay_bwrap_check`] treats as too old.
#[cfg(target_os = "linux")]
fn bwrap_version(bwrap: &Path) -> Option<BwrapVersion> {
    type Key = (Option<std::time::SystemTime>, u64);
    static CACHE: Mutex<Option<(Key, BwrapVersion)>> = Mutex::new(None);
    let meta = std::fs::metadata(bwrap).ok()?;
    let key: Key = (meta.modified().ok(), meta.len());
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((cached, version)) = cache.as_ref() {
        if *cached == key {
            return Some(*version);
        }
    }
    let out = paths::command_no_window(bwrap).arg("--version").output().ok().filter(|o| o.status.success())?;
    let version = parse_bwrap_version(&String::from_utf8_lossy(&out.stdout))?;
    *cache = Some((key, version));
    Some(version)
}

/// Put the pinned Claude settings into a fence argv: right after the root bind, before
/// any mount under `/etc`.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn insert_managed_claude(args: &mut Vec<String>, managed: Vec<String>) {
    let at = args
        .windows(3)
        .position(|w| w[0] == "--ro-bind" && w[1] == "/" && w[2] == "/")
        .map_or(0, |i| i + 3);
    args.splice(at..at, managed);
}

/// Put a cut fence's local lane into the argv (`services::local_lane`): the relay
/// binary and the sockets bound under the fence's private `/run` (right after the
/// `--tmpfs /run`, so they are not covered by it, and before the home is replaced,
/// since their sources live under the user's real state dir), `--unshare-net`, and
/// the relay in front of the CLI's own command. Unix only; built, not run, here
/// (the sandbox of this session forbids a nested namespace): the argv shape is a
/// unit test.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn insert_local_lane(args: &mut Vec<String>, binds: Vec<String>, prefix: Vec<String>) -> Result<(), String> {
    let run = args
        .windows(2)
        .position(|w| w[0] == "--tmpfs" && w[1] == "/run")
        .ok_or("Agent sandbox: the fence has no private /run to bind the local model lane into, so this agent was not started.")?;
    args.splice(run + 2..run + 2, binds);
    // systemd-resolved's varlink socket (mode 0666) answers `ResolveHostname` for any
    // local user, from any network namespace: left in the fence it is a DNS channel out.
    // A fence with no network has no use for the resolver's folder, so it is not shown.
    while let Some(at) = args.windows(3).position(|w| w[0] == "--ro-bind-try" && w[1] == "/run/systemd/resolve" && w[2] == "/run/systemd/resolve") {
        args.drain(at..at + 3);
    }
    let pid = args
        .iter()
        .position(|a| a == "--unshare-pid")
        .ok_or("Agent sandbox: the fence argv has no pid namespace to put the network namespace beside, so this agent was not started.")?;
    args.insert(pid + 1, "--unshare-net".into());
    let separator = args.iter().position(|s| s == "--").ok_or("Agent sandbox: the fence argv has no command.")?;
    args.splice(separator + 1..separator + 1, prefix);
    Ok(())
}

/// Hide the project config a local-model CLI would load from a verified tab's own
/// folder (`agent_privacy::project_config_masks`): a file is bound over with
/// `/dev/null`, a folder covered with an empty tmpfs, spliced in last like the
/// other masks so nothing bound before can re-expose it.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn mask_project_config(args: &mut Vec<String>, masks: &[crate::services::agent_privacy::ConfigMask]) {
    let mask: Vec<String> = masks
        .iter()
        .flat_map(|m| {
            let path = m.path.to_string_lossy().into_owned();
            if m.dir { vec!["--tmpfs".to_string(), path] } else { vec!["--ro-bind".to_string(), "/dev/null".to_string(), path] }
        })
        .collect();
    splice_before_command(args, mask);
}

/// Unset each of `names` inside the fence (bubblewrap's own `--unsetenv`), so a
/// provider key the app itself inherited never reaches a verified local tab.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn unset_env_in_fence(args: &mut Vec<String>, names: &[String]) {
    let unset: Vec<String> = names.iter().flat_map(|n| ["--unsetenv".to_string(), n.clone()]).collect();
    splice_before_command(args, unset);
}

/// Open `tab`'s local lane and splice it into `args` ([`insert_local_lane`]).
/// The endpoint is the one the gate verified for the tab; the tools socket is
/// there when this process serves an MCP listener.
#[cfg(target_os = "linux")]
fn add_local_lane(args: &mut Vec<String>, tab: &str) -> Result<(), String> {
    let verified = crate::services::agent_privacy::verified_launch(tab)
        .ok_or("Agent sandbox: the local model lane has no verified endpoint for this tab, so it was not started. Open it again.")?;
    let mcp_port = crate::services::root_mcp::runtime().map(|r| r.port);
    let lane = crate::services::local_lane::open(tab, &storage::state_dir(), &verified.endpoint, mcp_port)?;
    let exe = crate::services::fence_scope::running_binary();
    crate::services::local_lane::relay_exe_check(Path::new(&exe), std::env::var("APPIMAGE").ok().as_deref())?;
    insert_local_lane(args, lane.binds(Path::new(&exe)), lane.command_prefix())
}

/// Rewrite a local agent spawn into its outer bubblewrap boundary.
///
/// The agent's argv passes through untouched. Codex in particular gets no
/// sandbox-backend override: its own bubblewrap cannot nest under this fence
/// on Ubuntu (the stacked `unpriv_bwrap` AppArmor profile denies the uid-map
/// write of a second user namespace), and the Landlock fallback that used to
/// be forced here (`features.use_legacy_landlock`) is deprecated upstream and
/// warns on every start, so Codex is left to report the failed sandbox and
/// ask, as it does anywhere else its sandbox cannot spawn.
#[cfg(target_os = "linux")]
pub fn wrap_pty_options_bwrap(
    opts: &mut PtyOptions,
    roots: &[PathBuf],
    scope_id: &str,
    scope_home: &Path,
) -> Result<(), String> {
    if !bwrap_available() {
        return Err(fence_unavailable_message());
    }
    let bwrap = crate::paths::system_executable("bwrap").ok_or_else(fence_unavailable_message)?;
    // A hosted server's shared project: no agent starts on agent
    // instructions from other members this user has not reviewed (plan
    // §6.5 gate 2); a no-op everywhere else.
    crate::services::server::share::spawn_gate(roots)?;
    check_assistant_spawn(scope_id, roots, scope_home, &opts.cwd, &storage::state_dir())?;
    // A local-models-only project: only a spawn `agent_privacy::gate` verified
    // (it left its stamp) runs in, or from, its folder — and then without any
    // key. The shell-tab shim never passed the gate and is refused here.
    let locked_project = crate::services::agent_privacy::fence_gate(opts, scope_id)?;
    set_agent_path(opts);
    // Before `opts.cmd` and `opts.args` become bwrap's below.
    let agent_cmd = opts.cmd.clone();
    let (mounts, control_pins) = agent_state_mounts(scope_id, &opts.env, &opts.cwd)?;
    let support_mounts = mounts.clone();
    // The user's toolchain allowlist, except in the assistant's fence.
    let mut extra_ro = read_only_for_scope(scope_id, configured_read_only_paths);
    // A root agent's read-only view of the projects (a switch, default off):
    // the same channel as the allowlist, so the state mask below still wins.
    extra_ro.extend(root_project_read_only_paths_for(&opts.id, scope_id));
    let search_dirs = command_search_dirs(opts);
    // The CLI's own install — Tabtivity's (`agent_install`) or the host's — is
    // read-only in the fence, every hop of it: a payload one scope's agent
    // could rewrite would run in every other scope and the user's own shell
    // next. Updates run through Manage CLIs (a reinstall) or outside Tabtivity;
    // the CLI's own updater is switched off below where it has a switch.
    // What an installer left in the install root never picks a home folder
    // for this fence (gap 164).
    let visible = extra_ro.clone();
    extra_ro.extend(agent_cli_bind_paths(
        &agent_cmd,
        &search_dirs,
        &paths::home_dir(),
        &visible,
        &storage::state_dir(),
    ));
    // Inject before the fence copies argv: Codex needs provider overrides.
    // A hosted server's administrator's key, for a CLI this user runs on it
    // (plan §5.4): checked against the keeper's offer here (a withdrawn key
    // fails the spawn), delivered below as a proxy grant like the user's own
    // key (#2389); a no-op everywhere else.
    if locked_project.is_none() {
        let admin = crate::services::server::agent_keys::admin_for_spawn(&agent_cmd)?;
        let (tab, tmux) = (opts.id.clone(), crate::services::api_proxy::tmux_binding(opts.tmux_session.as_deref()));
        let binding = crate::services::agent_api_keys::Binding { tab: &tab, scope: scope_id, tmux: tmux.as_deref() };
        crate::services::agent_api_keys::inject_launch(opts, admin, binding);
        // Claude's long-lived token where no shared login holds one (not on
        // a server administrator's key).
        if admin.is_none() {
            crate::services::claude_token::inject_launch(opts);
        }
        // Claude's trace spans as a token source (experimental, off by default).
        crate::services::claude_otel::inject_launch(opts, scope_id);
    }
    // A self-updater switched off only by a flag (Cursor), like the env ones below.
    let agent_exe = if agent_cmd.contains('/') {
        Some(PathBuf::from(&agent_cmd))
    } else {
        search_dirs.iter().map(|dir| dir.join(&agent_cmd)).find(|cand| cand.is_file())
    };
    crate::services::agent_install::apply_fence_args(&agent_cmd, agent_exe.as_deref(), &mut opts.args);
    let mut args = bwrap_args(
        &paths::home_dir_string(),
        Some(&scope_home.to_string_lossy()),
        &opts.cwd,
        &opts.cmd,
        &opts.args,
        roots,
        &extra_ro,
        &mounts,
    );
    // A verified local Claude Code tab: Claude Code re-reads the project's and the
    // user's settings while it runs, so a file the agent writes mid-session would move
    // the next request. The managed-settings file outranks both; it holds the endpoint
    // and the model the gate checked and is bound read-only where Claude reads it.
    let mut managed_pins = Vec::new();
    if locked_project.is_some() {
        if let Some(settings) = crate::services::agent_privacy::claude_managed_for(opts)? {
            let host = host_claude_dir(Path::new(CLAUDE_MANAGED_DIR))?;
            // The overlay form needs bubblewrap 0.8: say so, not "unknown option".
            overlay_bwrap_check(host, bwrap_version(&bwrap))?;
            let (file, layer, pin) = write_managed_claude(&storage::state_dir(), &settings)?;
            insert_managed_claude(&mut args, managed_claude_args(host, &file, &layer));
            managed_pins.push(pin);
        }
    }
    // Final masks follow every allowlist/project bind, so none re-exposes a
    // token. Missing files need no mask (their parent is read-only/hidden).
    mask_cargo_credentials(&mut args, hidden_cargo_credentials(opts));
    guard_git_control(
        &mut args,
        crate::services::git_guard::guard_paths(roots, Some(Path::new(&opts.cwd))),
    );
    // Last: overlapping roots and allowlists must not reopen private stores.
    mask_private_state(&mut args, &storage::state_dir(), &support_mounts);
    // Every local-models-only project's folder but this scope's own, hidden
    // in whatever way it was bound (a parent project, the allowlist).
    let locked_masks = crate::services::agent_privacy::mask_dirs_now((scope_id != ROOT_SCOPE).then_some(scope_id))?;
    mask_local_models_only(&mut args, &locked_masks);
    note_fence_view(
        &opts.id,
        crate::services::agent_privacy::FenceView {
            visible: roots.iter().cloned().chain(extra_ro.iter().map(PathBuf::from)).collect(),
            masked: locked_masks,
        },
    );
    if locked_project.is_some() {
        // The CLI reads config from the folder it works in, and the folder is
        // attacker-controlled: a project `.claude/settings.json` `env` beats the
        // environment `ollama launch` set, and would re-aim the tab at a cloud
        // provider.
        mask_project_config(&mut args, &crate::services::agent_privacy::project_config_masks(roots, Path::new(&opts.cwd))?);
        unset_env_in_fence(&mut args, &crate::services::agent_privacy::unset_names(opts.env.keys()));
    }
    // A hosted server's shared hubs: all hidden but this scope's own
    // project's, read-only (plan §6.3); a no-op everywhere else.
    crate::services::server::share::apply_fence(&mut args, roots);
    // Cut network (phase 2): the verified tab's fence has no network. Its only way
    // out is the local lane: sockets served by this process, bound in beside the
    // relay binary that is the fence's command and listens on the ports the CLI was
    // configured with. The lane is opened last, so a refusal above leaves none.
    let lane_tab = match &locked_project {
        Some(project) if crate::services::agent_privacy::fence_cut(project, &opts.id)? => Some(opts.id.clone()),
        _ => None,
    };
    if let Some(tab) = &lane_tab {
        if let Err(e) = add_local_lane(&mut args, tab) {
            crate::services::local_lane::close(tab);
            return Err(e);
        }
    }
    let close_lane = |e: String| {
        if let Some(tab) = &lane_tab {
            crate::services::local_lane::close(tab);
        }
        e
    };
    let filter = write_keyring_filter().map_err(close_lane)?;
    opts.env
        .insert(crate::app_env!("AGENT_FENCE").to_string(), "1".to_string());
    // Keep the CLI's login in its file: the keyring is not reachable here.
    crate::services::agent_auth::apply_fence_env(&agent_cmd, &mut opts.env);
    crate::services::agent_install::apply_fence_env(&agent_cmd, &mut opts.env);
    // The fence hides the keyring Copilot signs in through; Tabtivity holds the
    // sign-in for it instead (`copilot_auth`).
    crate::services::copilot_auth::inject_env(&agent_cmd, &mut opts.env);
    // A proxy token and base URL for a CLI the user switched on for a key
    // (`agent_api_keys`, `api_proxy`), the token under its app-named carrier.
    // The step in front of bwrap maps it to the CLI's variable (`agent_exec`);
    // bwrap keeps the environment and the launcher `exec`s, so it reaches the
    // CLI. Hence the launcher last: the step is needed whenever the
    // environment carries something.
    let step = launcher_step(
        crate::services::fence_scope::helper_for(&bwrap),
        crate::services::agent_exec::has_carriers(&opts.env),
        crate::services::fence_scope::running_binary,
    );
    // Last before the argv: the local model's control paths still hold the
    // inodes set up above (gap 30).
    verify_control_pins(&control_pins).map_err(close_lane)?;
    verify_control_pins(&managed_pins).map_err(close_lane)?;
    (opts.cmd, opts.args) = seccomp_launcher(
        &bwrap.to_string_lossy(),
        step.as_ref().map(|(helper, mode)| (helper.as_str(), *mode)),
        &filter,
        args,
    );
    Ok(())
}

/// Everything the macOS profile needs to know, resolved by
/// [`sandbox_exec_inputs`] and rendered by [`sandbox_exec_profile`] — split so
/// the rendering is pure and its invariants are unit tested on any OS.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct SeatbeltInputs {
    pub home: String,
    /// Read-write roots: the project / box member trees.
    pub roots: Vec<String>,
    /// Read-write directories and files outside the roots (agent state the
    /// resume machinery needs, the live-session record, temp dirs).
    pub writable: Vec<String>,
    /// Read-only paths inside `$HOME` that stay visible (everything else under
    /// home is hidden, like the empty home tmpfs on Linux).
    pub readable: Vec<String>,
    /// Paths that must never be written even though a broader allow covers
    /// them: the agents' hook-registration files and the hook scripts, and the
    /// repo's git control files (`git_guard`, #158).
    pub protected: Vec<String>,
    /// Paths that must not be renamed, removed or replaced while what is inside
    /// them stays writable: each guarded `.git` directory (`git_guard`'s
    /// "pinned" — on Linux a bind mount onto itself). Denied as a `literal`,
    /// which matches the directory entry and none of its children.
    pub pinned: Vec<String>,
    /// Final read/write denials, after all broad toolchain/root grants.
    pub hidden: Vec<String>,
    /// The scope's own agent home, allowed last: it sits inside the hidden
    /// `agent-homes/` tree, which keeps every other scope's home unreadable.
    pub own_home: Option<String>,
    /// The scope's private temp dir, the agent's `TMPDIR` (2442n): inside the
    /// user's per-user temp dir, which is hidden, so it is allowed after the
    /// hidden denials, like `own_home`. Sockets may be made and reached here.
    pub private_tmp: Option<String>,
    /// Read-only paths shown again after the hidden denials (the install fence's
    /// probe mode shows the install root inside the hidden state dir).
    pub restored_ro: Vec<String>,
    /// Read-write paths allowed again after the hidden denials, as `own_home`
    /// and `private_tmp` are (the probe mode's probe home and warm-up folder).
    pub restored_rw: Vec<String>,
    /// The resolved spelling of a path above where it differs from the
    /// lexical one (2442w): Seatbelt matches the path the kernel resolved, so
    /// a project reached through a symlink, or `/var` for `/private/var`,
    /// needs a rule under both. Every rule is rendered for each spelling.
    /// Filled by [`add_canonical_spellings`].
    pub canonical: std::collections::BTreeMap<String, String>,
    /// The paths whose resolved spelling no *allow* rule is rendered under: a
    /// symlink on them sits where a fenced agent can write, so the agent may
    /// have put it there to have the next profile allow its target. Denials
    /// still follow it. Filled by [`add_canonical_spellings`].
    pub planted: std::collections::BTreeSet<String>,
}

/// The temp trees every process of the user shares: `/tmp` and the per-user
/// dirs under `/var/folders` (`$TMPDIR` among them), both spellings. No unix
/// socket in them is reachable from the fence (the ssh-agent's launchd
/// listener, the default tmux server, every other app's), as Linux's private
/// `/tmp` reaches none (2442n).
#[cfg(any(target_os = "macos", test))]
const SEATBELT_SHARED_TEMPS: [&str; 4] = ["/private/tmp", "/tmp", "/private/var/folders", "/var/folders"];

/// The Docker daemon's socket, which Linux's private `/run` hides too: a
/// fenced agent that reaches it mounts the user's home into a container.
#[cfg(any(target_os = "macos", test))]
const SEATBELT_DOCKER_SOCKETS: [&str; 2] = ["/private/var/run/docker.sock", "/var/run/docker.sock"];

/// Starting a program outside the sandbox (2442n): `open`, `open -a
/// Terminal x.command` and every other LaunchServices launch (`lsopen`), and
/// `osascript` / Apple Events driving another app (`appleevent-send`, e.g.
/// Terminal's `do script`). Linux's fence reaches no display, session bus or
/// portal, so `xdg-open` there starts nothing either: a CLI's sign-in prints
/// its URL in the tab for the user to click, on both. Also the probe profile of
/// [`bwrap_available`], so a Mac that refuses either rule starts no agent
/// (fail closed) instead of one without it.
#[cfg(any(target_os = "macos", test))]
pub(crate) const SEATBELT_ESCAPE_DENIALS: &str = "(deny lsopen)\n(deny appleevent-send)\n";

#[cfg(any(target_os = "macos", test))]
impl SeatbeltInputs {
    /// `path` (trailing `/` dropped), then its resolved spelling if it has
    /// one — for an `allow` rule only when no link on it could be the agent's
    /// ([`SeatbeltInputs::planted`]).
    fn spellings(&self, path: &str, allow: bool) -> Vec<String> {
        let path = trim_sbpl_path(path);
        let mut out = vec![path.to_string()];
        if allow && self.planted.contains(path) {
            return out;
        }
        if let Some(real) = self.canonical.get(path) {
            if real != path {
                out.push(real.clone());
            }
        }
        out
    }

    /// One `(<head> (<filter> "<path>"))` line per spelling of each path; a
    /// `head` that opens a parenthesis of its own (`… (remote unix-socket`)
    /// gets it closed.
    fn push_rules<'a>(&self, p: &mut String, head: &str, filter: &str, paths: impl Iterator<Item = &'a String>) {
        let close = ")".repeat(1 + head.matches('(').count());
        let allow = head.starts_with("allow");
        for path in paths {
            for spelled in self.spellings(path, allow) {
                p.push_str(&format!("({head} ({filter} {}){close}\n", sbpl_string(&spelled)));
            }
        }
    }

    /// Where a fenced agent may write: the roots, the writable support paths,
    /// its home and its temp dir.
    fn granted(&self) -> impl Iterator<Item = &String> {
        self.roots
            .iter()
            .chain(&self.writable)
            .chain(self.own_home.iter())
            .chain(self.private_tmp.iter())
            .chain(&self.restored_rw)
    }

    /// The folders between a hidden region (the user's home, a `hidden` path)
    /// and something shown inside it, which answer `lstat` and nothing else.
    /// `realpath`, git and Node resolve a path one folder at a time and fail
    /// on the first they may not stat: a project at `~/code/app` needs
    /// `~/code`, the private temp dir needs the user's `$TMPDIR` above it. No
    /// listing and no file in them is opened by this; Linux shows the same
    /// folders as the empty parents of its mounts.
    fn stat_only_dirs(&self) -> std::collections::BTreeSet<String> {
        let homes = self.spellings(&self.home, false);
        let denied: Vec<String> = self.hidden.iter().flat_map(|path| self.spellings(path, false)).chain(homes.clone()).collect();
        let shown = self.readable.iter().chain(&self.restored_ro).chain(self.granted());
        let mut dirs = std::collections::BTreeSet::new();
        for spelled in shown.flat_map(|path| self.spellings(path, true)) {
            let mut at = spelled.as_str();
            while let Some((parent, _)) = at.rsplit_once('/') {
                // The home itself already answers (rendered with its denial).
                if !parent.is_empty() && !homes.iter().any(|home| home == parent) && denied.iter().any(|dir| sbpl_path_within(parent, dir)) {
                    dirs.insert(parent.to_string());
                }
                at = parent;
            }
        }
        dirs
    }
}

/// A rule path without its trailing `/` (`$TMPDIR` ends in one), `/` kept.
#[cfg(any(target_os = "macos", test))]
fn trim_sbpl_path(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() { "/" } else { trimmed }
}

/// Whether `path` is `dir` or inside it. ASCII case is ignored, as the default
/// macOS volume does; on a case-sensitive one that only refuses more.
#[cfg(any(target_os = "macos", test))]
fn sbpl_path_within(path: &str, dir: &str) -> bool {
    let (path, dir) = (path.to_ascii_lowercase(), dir.to_ascii_lowercase());
    dir == "/" || path == dir || path.strip_prefix(&dir).is_some_and(|rest| rest.starts_with('/'))
}

/// The most links one path is followed through, as the kernel's `MAXSYMLINKS`.
#[cfg(any(target_os = "macos", test))]
const SEATBELT_LINK_HOPS: usize = 32;

/// macOS's own links at the volume root, each to `/private/<name>`. They sit
/// in `/`, which no user can write, so they are never an agent's — though
/// `/tmp` itself is a path the fence lets an agent write.
#[cfg(any(target_os = "macos", test))]
const SEATBELT_SYSTEM_LINKS: [&str; 3] = ["/var", "/tmp", "/etc"];

/// `path` as the kernel resolves it, which is the spelling Seatbelt matches
/// (2442w): every symlink on it followed, one component at a time. `read_link`
/// answers the target of a link at an already resolved location and `None`
/// for anything else, a missing entry included, so a path that does not exist
/// yet still resolves through the links above it.
///
/// `None` for a relative path, a loop, and for a link that sits at or inside
/// one of `refuse_in`. That last one is why this is not `canonicalize`: a
/// fenced agent can rename a folder it may write (its root, its home) away
/// and leave a link in its place, and a profile that then allowed the link's
/// target would hand the agent the user's home at its next start. Linux has
/// no twin of this: there a root is a mount point, which cannot be renamed.
#[cfg(any(target_os = "macos", test))]
fn resolve_spelling(path: &str, read_link: &dyn Fn(&str) -> Option<String>, refuse_in: &[String]) -> Option<String> {
    if !path.starts_with('/') {
        return None;
    }
    // A stack: the next component is the last element.
    let parts = |text: &str| -> Vec<String> { text.split('/').filter(|c| !c.is_empty()).rev().map(str::to_string).collect() };
    let mut pending = parts(path);
    let mut resolved: Vec<String> = Vec::new();
    let mut hops = 0;
    while let Some(name) = pending.pop() {
        match name.as_str() {
            "." => {}
            ".." => {
                resolved.pop();
            }
            _ => {
                let at = format!("/{}", resolved.iter().chain(std::iter::once(&name)).cloned().collect::<Vec<_>>().join("/"));
                let Some(target) = read_link(&at) else {
                    resolved.push(name);
                    continue;
                };
                hops += 1;
                let system = SEATBELT_SYSTEM_LINKS.contains(&at.as_str());
                if hops > SEATBELT_LINK_HOPS || (!system && refuse_in.iter().any(|dir| sbpl_path_within(&at, dir))) {
                    return None;
                }
                if target.starts_with('/') {
                    resolved.clear();
                }
                pending.extend(parts(&target));
            }
        }
    }
    Some(format!("/{}", resolved.join("/")))
}

/// [`resolve_spelling`], then macOS's own `/var`, `/tmp`, `/etc` →
/// `/private/…` links for a path `read_link` showed no link on (a test's fake
/// filesystem, a link that could not be read): they are the system's, so the
/// second spelling is safe to name without looking.
#[cfg(any(target_os = "macos", test))]
fn resolved_spelling(path: &str, read_link: &dyn Fn(&str) -> Option<String>, refuse_in: &[String]) -> Option<String> {
    let path = trim_sbpl_path(path);
    let real = resolve_spelling(path, read_link, refuse_in)?;
    if real != path {
        return Some(real);
    }
    let system = SEATBELT_SYSTEM_LINKS.into_iter().any(|top| sbpl_path_within(path, top));
    Some(if system { format!("/private{path}") } else { real })
}

/// Record the resolved spelling of every path in `inputs` (2442w), and which
/// of the allowed paths must not be allowed under it
/// ([`SeatbeltInputs::planted`]): those reached through a link at or inside a
/// place the agent may write, by that place's spelled or resolved location.
/// `read_link` is the filesystem's (`seatbelt_read_link`).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn add_canonical_spellings(inputs: &mut SeatbeltInputs, read_link: &dyn Fn(&str) -> Option<String>) {
    let follow = |path: &str| resolved_spelling(path, read_link, &[]);
    // Where a link may be the agent's: each granted path as spelled and where
    // its own entry really sits (the resolved parent plus its name) — not
    // where it resolves, since a folder renamed away and replaced by a link
    // resolves to a place the agent could never write.
    let mut reach: Vec<String> = Vec::new();
    for path in inputs.granted() {
        let path = trim_sbpl_path(path);
        reach.push(path.to_string());
        if let Some((parent, leaf)) = path.rsplit_once('/') {
            let parent = follow(if parent.is_empty() { "/" } else { parent });
            reach.extend(parent.map(|parent| format!("{}/{leaf}", parent.trim_end_matches('/'))));
        }
    }
    let allowed: Vec<String> = inputs.granted().chain(&inputs.readable).chain(&inputs.restored_ro).cloned().collect();
    for path in allowed {
        let path = trim_sbpl_path(&path);
        if resolved_spelling(path, read_link, &reach).is_none() {
            inputs.planted.insert(path.to_string());
        }
    }
    let paths: Vec<String> = std::iter::once(&inputs.home)
        .chain(&inputs.roots)
        .chain(&inputs.writable)
        .chain(&inputs.readable)
        .chain(&inputs.protected)
        .chain(&inputs.pinned)
        .chain(&inputs.hidden)
        .chain(inputs.own_home.iter())
        .chain(inputs.private_tmp.iter())
        .chain(&inputs.restored_ro)
        .chain(&inputs.restored_rw)
        .cloned()
        .collect();
    for path in paths {
        let path = trim_sbpl_path(&path);
        if let Some(real) = follow(path).filter(|real| real != path) {
            inputs.canonical.insert(path.to_string(), real);
        }
    }
}

/// The target of the symlink at `path`, for [`add_canonical_spellings`].
#[cfg(any(target_os = "macos", all(test, unix)))]
pub(crate) fn seatbelt_read_link(path: &str) -> Option<String> {
    std::fs::read_link(path).ok().map(|target| target.to_string_lossy().into_owned())
}

/// The user's per-user cache dir (`…/C`, the sibling of `$TMPDIR`'s `…/T`):
/// clang's module cache and other system caches are written there by path,
/// not through `TMPDIR`, so it stays writable.
#[cfg(any(target_os = "macos", test))]
fn darwin_user_cache_dir(user_tmpdir: &str) -> Option<String> {
    let t = trim_sbpl_path(user_tmpdir);
    let parent = t.strip_suffix("/T")?;
    parent.contains("/folders/").then(|| format!("{parent}/C"))
}

/// Where a scope's private temp dir lives (2442n): `<user $TMPDIR>/<slug>-tmp/
/// <hash of the scope>`, so it is the user's own 0700 temp tree, cleaned by
/// macOS like the rest of it, and short enough that a unix socket made in it
/// stays under the 104-byte `sun_path` limit. Without a usable `$TMPDIR`
/// (absolute), the scope's stage dir. Pure.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn seatbelt_private_tmp(user_tmpdir: Option<&str>, stage: &Path, scope_id: &str) -> PathBuf {
    let hash: String = crate::digest::sha256_hex(scope_id.as_bytes()).chars().take(12).collect();
    match user_tmpdir.filter(|t| t.starts_with('/')) {
        Some(t) => Path::new(trim_sbpl_path(t)).join(format!("{}-tmp", crate::app_slug!())).join(hash),
        None => stage.join("tmp"),
    }
}

/// Create the private temp dir (0700) and refuse one that is not a plain
/// directory of this user's (a link planted by an earlier, less fenced agent).
#[cfg(target_os = "macos")]
fn ensure_private_tmp(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .map_err(|e| format!("Agent sandbox: private temp dir: {e}"))?;
    let meta = std::fs::symlink_metadata(dir).map_err(|e| format!("Agent sandbox: private temp dir: {e}"))?;
    // SAFETY: getuid has no preconditions.
    let uid = unsafe { libc::getuid() };
    if !meta.file_type().is_dir() || meta.uid() != uid {
        return Err(format!("Agent sandbox: {} is not a private directory, so this agent was not started.", dir.display()));
    }
    Ok(())
}

/// The argv `sandbox-exec -f <profile>` runs (2442n): a `/bin/sh` step inside
/// the sandbox drops `SSH_AUTH_SOCK` and sets `TMPDIR` to the scope's private
/// temp dir, then execs the CLI. Inside the profile, so it holds whatever env a
/// tmux server adds to the pane (`update-environment` carries
/// `SSH_AUTH_SOCK`); `"$@"` keeps a path with `=` or spaces one word.
/// Tested where there is a `/bin/sh` to run the step, so not built for a
/// Windows test run (dead code there).
#[cfg(any(target_os = "macos", all(test, unix)))]
pub(crate) fn seatbelt_argv(profile: &str, private_tmp: &str, cmd: &str, args: &[String]) -> Vec<String> {
    let mut argv = vec![
        "-f".to_string(),
        profile.to_string(),
        "/bin/sh".to_string(),
        "-c".to_string(),
        SEATBELT_ENV_STEP.to_string(),
        "sh".to_string(),
        private_tmp.to_string(),
        cmd.to_string(),
    ];
    argv.extend(args.iter().cloned());
    argv
}

/// The shell step of [`seatbelt_argv`]: `$1` is the private temp dir.
#[cfg(any(target_os = "macos", all(test, unix)))]
const SEATBELT_ENV_STEP: &str = "unset SSH_AUTH_SOCK SSH_AGENT_PID; TMPDIR=$1; export TMPDIR; shift; exec \"$@\"";

/// `HOME` and the pass-throughs a fence that cannot redirect a path sets
/// (macOS Seatbelt, Windows): the agent's home is the scope home, while git's
/// global config and the toolchain homes stay the user's, read-only where the
/// platform can say so. Only variables the user has not set themselves.
/// `cmd` is the agent's command: on Windows its own home variable
/// (`agent_home::home_override_env`, Codex's `CODEX_HOME`) joins the set.
pub fn home_env(scope_home: &Path, user_home: &Path, cmd: &str) -> Vec<(String, String)> {
    let user_appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    home_env_for(cfg!(windows), scope_home, user_home, user_appdata.as_deref(), cmd)
}

/// [`home_env`] with the OS and the user's own `%APPDATA%` as parameters.
/// The profile set is the probe's and the installer's
/// (`agent_home::scope_home_env`), so a CLI that keeps state under
/// `%APPDATA%` or `%LOCALAPPDATA%` (Goose) runs against the tree it was
/// probed in. The user's per-user Python packages stay importable
/// (`PYTHONUSERBASE`): with `APPDATA` moved, a CLI installed with
/// `pip install --user` would otherwise no longer find its own modules.
pub fn home_env_for(
    windows: bool,
    scope_home: &Path,
    user_home: &Path,
    user_appdata: Option<&Path>,
    cmd: &str,
) -> Vec<(String, String)> {
    let mut env = crate::services::agent_home::scope_home_env(windows, scope_home, cmd);
    let python_base = user_appdata.filter(|_| windows).map(|a| a.join("Python"));
    let pass_through = [
        ("GIT_CONFIG_GLOBAL", Some(user_home.join(".gitconfig"))),
        ("CARGO_HOME", Some(user_home.join(".cargo"))),
        ("RUSTUP_HOME", Some(user_home.join(".rustup"))),
        ("DOCKER_CONFIG", Some(user_home.join(".docker"))),
        ("PYTHONUSERBASE", python_base),
    ];
    for (var, path) in pass_through {
        let Some(path) = path else { continue };
        if path.exists() && std::env::var_os(var).is_none() {
            env.push((var.to_string(), path.to_string_lossy().into_owned()));
        }
    }
    env
}

/// Quote a path for the Seatbelt profile language: a Scheme string literal.
#[cfg(any(target_os = "macos", test))]
fn sbpl_string(path: &str) -> String {
    let mut out = String::with_capacity(path.len() + 2);
    out.push('"');
    for c in path.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Render the Seatbelt profile. Pure.
///
/// What it mirrors from the bubblewrap fence, and what it cannot:
/// - **Writes** are denied everywhere except the roots, the agent's own state
///   dirs, temp, and the live-session record — the same set Linux bind-mounts
///   read-write. Rules are evaluated last-match-wins, so the per-file
///   `protected` denials come after the directory allows that would otherwise
///   cover them.
/// - **Reads** under `$HOME` are denied except the listed `readable` paths and
///   the roots, which is the empty-home posture Linux gets from a tmpfs. The
///   home directory's own metadata stays readable so path resolution works.
/// - **Not mirrored:** the writable *shadow copies* of the hook-registration
///   files. Seatbelt can allow or deny a path but cannot redirect one, so those
///   files are simply read-only here — an agent that tries to rewrite its own
///   `settings.json` gets `EPERM` and carries on, rather than writing into a
///   throwaway copy. The hook scripts they point at are read-only in both.
/// - **Devices** fall under the write denial like any other path, except the
///   handful every ordinary tool writes to: `/dev/null` and `/dev/zero`, the
///   controlling terminal `/dev/tty` (git and ssh prompt through it),
///   `/dev/dtracehelper`, and `/dev/fd/*` (process substitution). Other
///   terminals' `/dev/ttys*` stay denied on purpose — allowing them would let a
///   fenced agent write into *another* tab's terminal. The agent's own PTY is an
///   inherited descriptor and needs no path rule.
/// - **Launches outside the sandbox** are denied: LaunchServices (`open`) and
///   Apple Events (`osascript`), [`SEATBELT_ESCAPE_DENIALS`].
/// - **Unix sockets** in the shared temp trees, the user's home and Docker's are
///   out of reach, the ssh-agent's among them ([`seatbelt_socket_rules`]);
///   `SSH_AUTH_SOCK` is unset and `TMPDIR` is the scope's own
///   ([`seatbelt_argv`]), the user's `$TMPDIR` hidden.
/// - TCP/UDP networking and process spawning are left at the platform
///   default, as bubblewrap leaves them (it unshares only the pid namespace).
/// - **Not mirrored:** Mach services stay reachable (the login keychain through
///   `securityd`, the pasteboard), there is no pid namespace, and `launchctl`
///   can still submit a job to the user's launchd domain — see
///   `docs/context/agent_authority.md` (macOS).
#[cfg(any(target_os = "macos", test))]
const SEATBELT_DEVICE_WRITES: &str = "(allow file-write* (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\") (subpath \"/dev/fd\"))\n";

#[cfg(any(target_os = "macos", test))]
pub(crate) fn sandbox_exec_profile(inputs: &SeatbeltInputs) -> String {
    let mut p = String::from("(version 1)\n(allow default)\n");
    p.push_str(SEATBELT_ESCAPE_DENIALS);
    seatbelt_socket_rules(&mut p, inputs);
    // Reads: hide $HOME, then restore what the agent needs to see.
    for home in inputs.spellings(&inputs.home, false) {
        p.push_str(&format!(
            "(deny file-read* (subpath {}))\n(allow file-read-metadata (literal {}))\n",
            sbpl_string(&home),
            sbpl_string(&home)
        ));
    }
    let shown = inputs.readable.iter().chain(&inputs.roots).chain(&inputs.writable);
    inputs.push_rules(&mut p, "allow file-read*", "subpath", shown);
    // Writes: nothing, then the roots and the agent's own state.
    p.push_str("(deny file-write*)\n");
    p.push_str(SEATBELT_DEVICE_WRITES);
    inputs.push_rules(&mut p, "allow file-write*", "subpath", inputs.roots.iter().chain(&inputs.writable));
    // Last, so they win over the directory allows above.
    inputs.push_rules(&mut p, "deny file-write*", "subpath", inputs.protected.iter());
    inputs.push_rules(&mut p, "deny file-write*", "literal", inputs.pinned.iter());
    inputs.push_rules(&mut p, "deny file-read* file-write*", "subpath", inputs.hidden.iter());
    for dir in inputs.stat_only_dirs() {
        p.push_str(&format!("(allow file-read-metadata (literal {}))\n", sbpl_string(&dir)));
    }
    inputs.push_rules(&mut p, "allow file-read* file-write*", "subpath", inputs.private_tmp.iter());
    inputs.push_rules(&mut p, "allow file-read* file-write*", "subpath", inputs.own_home.iter());
    inputs.push_rules(&mut p, "allow file-read*", "subpath", inputs.restored_ro.iter());
    inputs.push_rules(&mut p, "allow file-read* file-write*", "subpath", inputs.restored_rw.iter());
    p
}

/// Whether `path` is one of [`SEATBELT_SHARED_TEMPS`] or inside one.
#[cfg(any(target_os = "macos", test))]
fn in_shared_temp(path: &str) -> bool {
    let path = trim_sbpl_path(path);
    SEATBELT_SHARED_TEMPS
        .iter()
        .any(|t| path == *t || path.strip_prefix(t).is_some_and(|rest| rest.starts_with('/')))
}

/// Unix sockets (2442n), the twin of what Linux's private `/tmp`, `/run` and
/// empty home leave reachable: no socket in the shared temp trees, the user's
/// home or Docker's, except under a path the fence shows anyway (the roots,
/// the read-only and writable support paths outside the shared temps), then
/// the hidden paths again, then the scope's private temp dir and own home.
/// Making a socket in a shared temp tree is denied too, so an agent cannot
/// stand in for a server a user process will look for there (tmux's default).
/// Local sockets the system needs (`/var/run/mDNSResponder` for DNS, syslog)
/// are outside all of these and stay reachable.
#[cfg(any(target_os = "macos", test))]
fn seatbelt_socket_rules(p: &mut String, inputs: &SeatbeltInputs) {
    const DENY_OUT: &str = "deny network-outbound (remote unix-socket";
    const ALLOW_OUT: &str = "allow network-outbound (remote unix-socket";
    let temps: Vec<String> = SEATBELT_SHARED_TEMPS.iter().map(|t| t.to_string()).collect();
    let docker: Vec<String> = SEATBELT_DOCKER_SOCKETS.iter().map(|t| t.to_string()).collect();
    inputs.push_rules(p, DENY_OUT, "subpath", temps.iter());
    inputs.push_rules(p, "deny network-bind (local unix-socket", "subpath", temps.iter());
    inputs.push_rules(p, DENY_OUT, "subpath", std::iter::once(&inputs.home));
    // `subpath`, which matches the socket itself: the one path filter both
    // Codex's and Anthropic's shipped profiles put inside `(remote
    // unix-socket …)`. Nobody here can try whether `literal` parses there,
    // and a profile that does not parse starts no agent on any Mac.
    inputs.push_rules(p, DENY_OUT, "subpath", docker.iter());
    let shown = inputs
        .roots
        .iter()
        .chain(&inputs.readable)
        .chain(&inputs.writable)
        .filter(|path| !in_shared_temp(path));
    inputs.push_rules(p, ALLOW_OUT, "subpath", shown);
    inputs.push_rules(p, DENY_OUT, "subpath", inputs.hidden.iter());
    inputs.push_rules(
        p,
        ALLOW_OUT,
        "subpath",
        inputs.private_tmp.iter().chain(inputs.own_home.iter()).chain(inputs.restored_rw.iter()),
    );
    inputs.push_rules(p, "allow network-bind (local unix-socket", "subpath", inputs.private_tmp.iter());
}

/// The Seatbelt form of `git_guard`'s re-mounts (#158): the control files
/// join `protected`, each `.git` joins `pinned`. Seatbelt has no mount order,
/// so both are explicit denials rendered after the root allows.
#[cfg(any(target_os = "macos", test))]
fn seatbelt_git_guard(inputs: &mut SeatbeltInputs, guard: crate::services::git_guard::GuardPaths) {
    let text = |p: PathBuf| p.to_string_lossy().into_owned();
    inputs.pinned.extend(guard.pinned.into_iter().map(text));
    inputs.protected.extend(guard.read_only.into_iter().map(text));
}

/// Temp dirs a fenced process may write besides its private `TMPDIR`
/// ([`SeatbeltInputs::private_tmp`]): the shared `/tmp`, for tools that name
/// it outright (its sockets stay out of reach, [`seatbelt_socket_rules`]), and
/// the user's cache dir beside `$TMPDIR` (`…/C`: clang's module cache). Not
/// the user's `$TMPDIR` itself — that is hidden ([`seatbelt_user_tmp_hidden`]),
/// as Linux shows a fenced agent an empty `/tmp` (2442n).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn seatbelt_temp_dirs(tmpdir: Option<String>) -> Vec<String> {
    let mut dirs: Vec<String> = ["/private/tmp", "/tmp"].into_iter().map(str::to_string).collect();
    dirs.extend(tmpdir.as_deref().and_then(darwin_user_cache_dir));
    dirs
}

/// The user's own `$TMPDIR`, hidden from the fence (2442n): other apps' and
/// the user's temp files live there. The scope's private temp dir inside it is
/// allowed again after the hidden denials.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn seatbelt_user_tmp_hidden(tmpdir: Option<&str>) -> Vec<String> {
    tmpdir
        .filter(|t| t.starts_with('/') && trim_sbpl_path(t) != "/")
        .map(|t| trim_sbpl_path(t).to_string())
        .into_iter()
        .collect()
}

/// The profile inputs of [`one_shot_command`] on macOS. Pure, so the Linux
/// test run checks them. Narrower than a tab's [`sandbox_exec_inputs`] in the
/// same way the Linux one-shot is narrower than its PTY fence: the roots
/// read-write, the allowlist read-only, the scope's private temp dir as
/// `TMPDIR` and the user's own `$TMPDIR` hidden (Linux: a private `/tmp`), the
/// git control files guarded, Cargo credentials and the **whole** state dir
/// hidden — no tool mount has to pierce it, since no agent home, live-session
/// record or launcher is granted (`own_home: None`).
#[cfg(any(target_os = "macos", test))]
#[allow(clippy::too_many_arguments)]
pub(crate) fn one_shot_seatbelt_inputs(
    home: &str,
    state_dir: &Path,
    roots: &[PathBuf],
    readable: Vec<String>,
    guard: crate::services::git_guard::GuardPaths,
    cargo_hidden: Vec<String>,
    tmpdir: Option<String>,
    private_tmp: &Path,
) -> SeatbeltInputs {
    let mut inputs = SeatbeltInputs {
        home: home.to_string(),
        roots: roots.iter().map(|r| r.to_string_lossy().into_owned()).collect(),
        writable: seatbelt_temp_dirs(tmpdir.clone()),
        readable,
        hidden: cargo_hidden
            .into_iter()
            .chain(private_state_paths(state_dir).into_iter().map(|p| p.to_string_lossy().into_owned()))
            .chain(seatbelt_user_tmp_hidden(tmpdir.as_deref()))
            .collect(),
        private_tmp: Some(private_tmp.to_string_lossy().into_owned()),
        ..SeatbeltInputs::default()
    };
    seatbelt_git_guard(&mut inputs, guard);
    inputs
}

/// The writable and read-only paths a list of support mounts means for
/// Seatbelt, which cannot substitute a path: the agent reaches the store dirs
/// through the symlinks `agent_auth` puts in its home, so the sources are what
/// needs allowing.
#[cfg(any(target_os = "macos", test))]
fn seatbelt_mount_paths(mounts: &[BindMount]) -> (Vec<String>, Vec<String>) {
    let (read_only, writable): (Vec<&BindMount>, Vec<&BindMount>) = mounts.iter().partition(|m| m.read_only);
    (
        writable.into_iter().map(|m| m.src.clone()).collect(),
        read_only.into_iter().map(|m| m.src.clone()).collect(),
    )
}

/// The pure assembly of a scope's Seatbelt inputs from what the planners
/// resolved: the roots, the writable and read-only paths, the protected ones
/// and the hidden Cargo credentials. Hides the private state children and the
/// whole `agent-homes/` tree, then allows the scope's own home last. Roots may
/// be empty (the assistant's profile): the profile then names the home, the
/// writable support mounts and nothing else under the user's home.
#[cfg(any(target_os = "macos", test))]
#[allow(clippy::too_many_arguments)]
fn seatbelt_scope_inputs(
    home: String,
    state_dir: &Path,
    scope_home: &Path,
    roots: &[PathBuf],
    writable: Vec<String>,
    readable: Vec<String>,
    protected: Vec<String>,
    cargo_hidden: Vec<String>,
) -> SeatbeltInputs {
    let homes_root = crate::services::agent_home::homes_root_in(state_dir);
    SeatbeltInputs {
        home,
        roots: roots.iter().map(|r| r.to_string_lossy().into_owned()).collect(),
        writable,
        readable,
        protected,
        pinned: Vec::new(),
        hidden: cargo_hidden.into_iter().chain(
            private_state_paths(state_dir).into_iter().filter(|p| {
                // Deny private children on macOS: Seatbelt cannot restore a
                // tool mount through a final deny of the whole state directory.
                p != state_dir && state_dir.canonicalize().as_ref().ok() != Some(p)
            }).map(|p| p.to_string_lossy().into_owned())
        ).chain(std::iter::once(homes_root.to_string_lossy().into_owned())).collect(),
        own_home: Some(scope_home.to_string_lossy().into_owned()),
        ..SeatbeltInputs::default()
    }
}

/// Resolve the profile inputs for a scope from the same mount planners the
/// bubblewrap fence uses, so the two fences agree on what an agent may touch.
#[cfg(target_os = "macos")]
fn sandbox_exec_inputs(
    opts: &PtyOptions,
    roots: &[PathBuf],
    scope_id: &str,
    scope_home: &Path,
) -> Result<(SeatbeltInputs, Vec<ControlPin>), String> {
    let home = paths::home_dir_string();
    let state_dir = storage::state_dir();
    check_assistant_spawn(scope_id, roots, scope_home, &opts.cwd, &state_dir)?;
    let (mounts, control_pins) = agent_state_mounts(scope_id, &opts.env, &opts.cwd)?;
    let (mut writable, mut readable) = seatbelt_mount_paths(&mounts);
    let mut protected: Vec<String> = Vec::new();
    protected.push(state_dir.join("hooks").to_string_lossy().into_owned());
    // A local-model home is writable, its control files are not (gap 7):
    // Seatbelt has no mount order, so a read-only path inside a writable one
    // has to be denied explicitly. The same paths `agent_state_mounts` set up.
    protected.extend(control_pins.iter().map(|pin| pin.path.to_string_lossy().into_owned()));
    protected.push(crate::services::agent_bin::bin_dir().to_string_lossy().into_owned());
    let user_tmp = std::env::var_os("TMPDIR").map(|dir| dir.to_string_lossy().into_owned());
    writable.extend(seatbelt_temp_dirs(user_tmp.clone()));
    // The app's own logs, read-only through the hidden state, as on Linux.
    readable.extend(diagnostic_logs(&state_dir).into_iter().map(|p| p.to_string_lossy().into_owned()));
    readable.extend(read_only_for_scope(scope_id, configured_read_only_paths));
    readable.extend(root_project_read_only_paths_for(&opts.id, scope_id));
    readable.extend(crate::services::agent_install::fence_read_only_paths());
    let search_dirs = command_search_dirs(opts);
    // The CLI's own install is read-only here as on Linux, whoever installed
    // it; its updater is switched off where it has a switch.
    // Nor does an install root's file pick a home folder here (gap 164).
    let visible = readable.clone();
    readable.extend(agent_cli_bind_paths(
        &opts.cmd,
        &search_dirs,
        &paths::home_dir(),
        &visible,
        &state_dir,
    ));
    let mut inputs = seatbelt_scope_inputs(
        home,
        &state_dir,
        scope_home,
        roots,
        writable,
        readable,
        protected,
        hidden_cargo_credentials(opts),
    );
    // The repo's git control files, as the bubblewrap fence re-mounts them.
    seatbelt_git_guard(
        &mut inputs,
        crate::services::git_guard::guard_paths(roots, Some(Path::new(&opts.cwd))),
    );
    // Every local-models-only project's folder but this scope's own.
    let locked_masks = crate::services::agent_privacy::mask_dirs_now((scope_id != ROOT_SCOPE).then_some(scope_id))?;
    inputs.hidden.extend(locked_masks.iter().map(|p| p.to_string_lossy().into_owned()));
    // The user's `$TMPDIR` hidden, the scope's own temp dir in its place.
    inputs.hidden.extend(seatbelt_user_tmp_hidden(user_tmp.as_deref()));
    let private_tmp = seatbelt_private_tmp(user_tmp.as_deref(), &crate::services::sandbox::stage_dir(scope_id), scope_id);
    ensure_private_tmp(&private_tmp)?;
    inputs.private_tmp = Some(private_tmp.to_string_lossy().into_owned());
    note_fence_view(
        &opts.id,
        crate::services::agent_privacy::FenceView {
            visible: inputs.roots.iter().chain(&inputs.readable).chain(&inputs.writable).map(PathBuf::from).collect(),
            masked: locked_masks,
        },
    );
    Ok((inputs, control_pins))
}

/// Rewrite a local agent spawn into its `sandbox-exec` boundary (macOS). The
/// profile is written per scope under the sandbox stage dir and handed to
/// `sandbox-exec -f`; the command is resolved to an absolute path first so the
/// exec inside the sandbox never depends on PATH lookup.
#[cfg(target_os = "macos")]
pub fn wrap_pty_options_sandbox_exec(
    opts: &mut PtyOptions,
    roots: &[PathBuf],
    scope_id: &str,
    scope_home: &Path,
) -> Result<(), String> {
    if !bwrap_available() {
        return Err(
            "Agent sandbox: sandbox-exec is unavailable on this Mac, so this agent was not started. Open the project in a container, or use a Host session from the root console."
                .to_string(),
        );
    }
    // See the Linux wrapper: only a verified spawn runs in a local-models-only
    // project, and then without any key.
    let locked_project = crate::services::agent_privacy::fence_gate(opts, scope_id)?;
    // Seatbelt cannot bind a file to Claude Code's managed-settings path, so a verified
    // Claude tab (which re-reads its settings mid-session) is not started here.
    if locked_project.is_some() && crate::services::agent_privacy::claude_managed_for(opts)?.is_some() {
        return Err(crate::services::agent_privacy::CLAUDE_NOT_PINNABLE.to_string());
    }
    // Seatbelt's network denial and the local lane are phase 3: a project with Cut
    // network on starts nothing here (the gate refused already; this repeats it).
    if let Some(project) = &locked_project {
        if crate::services::agent_privacy::fence_cut(project, &opts.id)? {
            return Err(format!("{}: {}", crate::services::agent_privacy::REFUSAL, crate::services::agent_privacy::CUT_NETWORK_UNAVAILABLE));
        }
    }
    set_agent_path(opts);
    let (mut inputs, control_pins) = sandbox_exec_inputs(opts, roots, scope_id, scope_home)?;
    if locked_project.is_some() {
        // As on Linux: the folder's own CLI config is denied (Seatbelt has no
        // empty mount, so the CLI meets a denied read where Linux shows an empty file).
        inputs.hidden.extend(
            crate::services::agent_privacy::project_config_masks(roots, Path::new(&opts.cwd))?
                .into_iter()
                .map(|m| m.path.to_string_lossy().into_owned()),
        );
    }
    // Every path also under the spelling Seatbelt matches (2442w).
    add_canonical_spellings(&mut inputs, &seatbelt_read_link);
    let private_tmp = inputs.private_tmp.clone().ok_or("Agent sandbox: no private temp dir")?;
    let profile = sandbox_exec_profile(&inputs);
    let stage = crate::services::sandbox::stage_dir(scope_id);
    std::fs::create_dir_all(&stage).map_err(|e| format!("Agent sandbox: {e}"))?;
    let profile_path = stage.join("fence.sb");
    std::fs::write(&profile_path, profile).map_err(|e| format!("Agent sandbox: {e}"))?;
    let resolved = if opts.cmd.contains('/') {
        PathBuf::from(&opts.cmd)
    } else {
        paths::resolve_executable(&opts.cmd).unwrap_or_else(|| PathBuf::from(&opts.cmd))
    };
    // Last before the argv: the local model's control paths still hold the
    // inodes set up above (gap 30).
    verify_control_pins(&control_pins)?;
    let agent_cmd = opts.cmd.clone();
    if locked_project.is_none() {
        let admin = crate::services::server::agent_keys::admin_for_spawn(&agent_cmd)?;
        let (tab, tmux) = (opts.id.clone(), crate::services::api_proxy::tmux_binding(opts.tmux_session.as_deref()));
        let binding = crate::services::agent_api_keys::Binding { tab: &tab, scope: scope_id, tmux: tmux.as_deref() };
        crate::services::agent_api_keys::inject_launch(opts, admin, binding);
        // Claude's long-lived token where no shared login holds one (not on
        // a server administrator's key).
        if admin.is_none() {
            crate::services::claude_token::inject_launch(opts);
        }
        // Claude's trace spans as a token source (experimental, off by default).
        crate::services::claude_otel::inject_launch(opts, scope_id);
    }
    crate::services::agent_install::apply_fence_args(&agent_cmd, Some(&resolved), &mut opts.args);
    // Inside the profile: no ssh-agent, the scope's own TMPDIR (2442n).
    let args = seatbelt_argv(&profile_path.to_string_lossy(), &private_tmp, &resolved.to_string_lossy(), &opts.args);
    opts.env.remove("SSH_AUTH_SOCK");
    opts.env.insert("TMPDIR".to_string(), private_tmp.clone());
    opts.cmd = "/usr/bin/sandbox-exec".to_string();
    opts.args = args;
    opts.env.insert(crate::app_env!("AGENT_FENCE").to_string(), "1".to_string());
    crate::services::hook_shell::name_live_slice(&mut opts.env, scope_id);
    // Seatbelt cannot redirect a path: the agent's home is the scope home by
    // environment, with the user's git config and toolchains passed through.
    for (k, v) in home_env(scope_home, &paths::home_dir(), &agent_cmd) {
        opts.env.entry(k).or_insert(v);
    }
    crate::services::agent_auth::apply_fence_env(&agent_cmd, &mut opts.env);
    crate::services::agent_install::apply_fence_env(&agent_cmd, &mut opts.env);
    crate::services::copilot_auth::inject_env(&agent_cmd, &mut opts.env);
    // A proxy token and base URL for a CLI the user switched on for a key
    // (`agent_api_keys`, `api_proxy`), the token under its app-named carrier;
    // `agent_exec` in front of sandbox-exec maps it to the CLI's variable, and
    // sandbox-exec passes the environment through. The step runs outside the
    // Seatbelt profile, which need not grant Tabtivity's binary.
    crate::services::agent_exec::wrap(opts)?;
    Ok(())
}

/// What [`one_shot_command`] answers for the assistant's scope: push hooks and
/// mail attach never run inside it.
const ASSISTANT_NO_ONE_SHOT: &str = "Agent sandbox: the assistant scope runs no one-shot commands.";

/// Whether an agent launch runs one of the CLI's subcommands (`claude auth
/// login`, a sign-in tab) rather than a session: its first argument is not a
/// flag. The session flags Tabtivity adds (`--add-dir`, `--remote-control`,
/// `--name`) belong to the session command, and a subcommand refuses them.
pub fn runs_subcommand(args: &[String]) -> bool {
    args.first().is_some_and(|arg| !arg.starts_with('-'))
}

pub fn box_root_arg(cmd: &str) -> Option<&'static str> {
    match basename(cmd) {
        "claude" => Some("--add-dir"),
        "gemini" => Some("--include-directories"),
        _ => None,
    }
}

/// Add agent-native working roots without duplicating an existing flag/value.
/// Codex's `--add-dir` asks for extra writable roots and is ignored with a
/// warning under read-only or managed permissions. Its mode belongs to Codex,
/// so the outer fence supplies box access without adding that flag.
///
/// Returns the roots now named by the flag (added here or already there), so
/// a Claude spawn can record their folder trust in its home
/// (`agent_home::trust_claude_added_dirs`): Claude 2.1.326+ otherwise asks
/// "Adding a new directory" for each of them on every new tab.
pub fn add_box_root_args(opts: &mut PtyOptions, roots: &[PathBuf], own_dir: &Path) -> Vec<PathBuf> {
    if roots.len() <= 1 || runs_subcommand(&opts.args) {
        return Vec::new();
    }
    let Some(flag) = box_root_arg(&opts.cmd) else {
        return Vec::new();
    };
    let mut named = Vec::new();
    for root in roots.iter().filter(|root| root.as_path() != own_dir) {
        named.push(root.clone());
        let value = root.to_string_lossy().into_owned();
        let already = opts
            .args
            .windows(2)
            .any(|pair| pair[0] == flag && pair[1] == value);
        if !already {
            opts.args.push(flag.to_string());
            opts.args.push(value);
        }
    }
    named
}

fn platform_reason() -> &'static str {
    if cfg!(windows) {
        "Windows"
    } else {
        "this platform"
    }
}

pub fn status_for_scope(scope_id: &str) -> AgentFenceStatus {
    // Not a project: no roots to compute, and no pill to draw for it.
    if is_assistant_scope(scope_id) {
        let available = bwrap_available();
        return AgentFenceStatus {
            enforced: false,
            reason: "assistant scope".to_string(),
            roots: Vec::new(),
            bwrap_available: available,
            install_cmd: if available { None } else { fence_install_cmd() },
        };
    }
    let mut opts = PtyOptions {
        login: None,
        assistant: None,
        id: "agent-fence-status".to_string(),
        cmd: "claude".to_string(),
        args: Vec::new(),
        env: HashMap::new(),
        cwd: String::new(),
        cols: 80,
        rows: 24,
        local_only: false,
        sandbox: false,
        agent: true,
        project_id: Some(scope_id.to_string()),
        remote_host_id: None,
        tmux_session: None,
        tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        schedule_target_id: None,
        host_session: false,
        api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    };
    crate::services::sandbox::enforce_spawn_authority(&mut opts);
    let remote_run =
        !opts.local_only && crate::services::remote::remote_target_for(scope_id).is_some();
    let roots = roots_for_scope(Some(scope_id), opts.local_only);
    let root_strings = roots
        .as_ref()
        .map(|r| r.iter().map(|p| p.to_string_lossy().into_owned()).collect())
        .unwrap_or_default();
    let available = bwrap_available();
    let install_cmd = if available { None } else { fence_install_cmd() };
    let Some(roots) = roots else {
        return AgentFenceStatus {
            enforced: false,
            reason: "unknown project or box".to_string(),
            roots: root_strings,
            bwrap_available: available,
            install_cmd,
        };
    };
    let decision = decide(
        &opts,
        roots,
        remote_run,
        platform_fenceable(),
        platform_accepted(),
        available,
    );
    let (enforced, reason) = match decision {
        FenceDecision::Fenced { .. } => (true, "enforced".to_string()),
        // Accepted or not, the pill states the same fact; the acceptance is
        // asked for at spawn, where declining still has a tab to write into.
        FenceDecision::NotApplicable { reason: "platform" }
        | FenceDecision::PlatformUnaccepted => (false, platform_reason().to_string()),
        FenceDecision::NotApplicable { reason } => (false, reason.to_string()),
        FenceDecision::Unavailable => (false, format!("{} unavailable", fence_tool_name())),
    };
    AgentFenceStatus {
        enforced,
        reason,
        roots: root_strings,
        bwrap_available: available,
        install_cmd,
    }
}

/// One PTY id's spawn generations (gap 18). Ids are reused: a pane remount
/// respawns the same id while the unmount's kill may still be on its way, and
/// that kill's teardown used to clear the respawn's fence registration, its
/// API proxy tokens and its turn binding. Every spawn now gets a sequence
/// number when [`begin_spawn`] runs (in `launch_prep::prepare`, before any
/// grant), and every teardown names the spawn it ends ([`on_tab_gone`]).
#[derive(Default)]
struct TabSpawns {
    /// The newest spawn begun for the id, committed or not.
    latest: u64,
    /// The spawn whose process exists ([`register_tab`]).
    live: Option<LiveSpawn>,
}

struct LiveSpawn {
    seq: u64,
    /// The fence scope it runs in; `None` for an unfenced tab.
    scope_id: Option<String>,
    /// The `VIBE_HOME` it was spawned with ([`note_vibe_home`]): a local
    /// model's conversations are not cleared while a tab of it runs.
    vibe_home: Option<PathBuf>,
    /// What its fence showed ([`note_live_fence_view`]): which live tabs a newly
    /// locked project's folder must be taken from.
    view: Option<crate::services::agent_privacy::FenceView>,
    /// The local tmux session the spawn runs in ([`note_live_tmux`]): a tab the phone
    /// started headless has no PTY in the registry, only this session.
    tmux: Option<String>,
}

fn tab_spawns() -> &'static Mutex<HashMap<String, TabSpawns>> {
    static TABS: OnceLock<Mutex<HashMap<String, TabSpawns>>> = OnceLock::new();
    TABS.get_or_init(|| Mutex::new(HashMap::new()))
}

static SPAWN_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// A fresh spawn sequence number, never 0. The PTY's output route uses the
/// same number (`terminal::spawn_pty`), so the reader task's end names the
/// spawn it belonged to.
pub fn next_spawn_seq() -> u64 {
    SPAWN_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
}

/// A spawn of `tab_id` starts: from here on a teardown of any earlier spawn
/// of the id leaves the shared per-tab state alone. Returns the spawn's
/// sequence number, which the PTY entry, [`register_tab`] and the teardown
/// carry. A spawn that never commits hands it back through [`abandon_spawn`].
pub fn begin_spawn(tab_id: &str) -> u64 {
    let seq = next_spawn_seq();
    tab_spawns()
        .lock_ok()
        .entry(tab_id.to_string())
        .or_default()
        .latest = seq;
    seq
}

/// The process of spawn `seq` exists; `scope_id` is the fence scope it runs
/// in (`None`: unfenced). Whether `seq` is still the tab's newest spawn —
/// `false` when it was torn down already or a newer spawn has begun, and then
/// nothing is recorded.
pub fn register_tab(tab_id: &str, scope_id: Option<&str>, seq: u64) -> bool {
    match tab_spawns().lock_ok().get_mut(tab_id) {
        Some(spawns) if spawns.latest == seq => {
            spawns.live = Some(LiveSpawn { seq, scope_id: scope_id.map(str::to_string), vibe_home: None, view: None, tmux: None });
            true
        }
        _ => false,
    }
}

/// Record the `VIBE_HOME` the live spawn `seq` of `tab_id` runs with
/// (`launch_prep`'s commit, after [`register_tab`]). Nothing when `seq` is not
/// the live spawn.
pub fn note_vibe_home(tab_id: &str, seq: u64, home: &Path) {
    let mut map = tab_spawns().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(live) = map.get_mut(tab_id).and_then(|s| s.live.as_mut()).filter(|l| l.seq == seq) {
        live.vibe_home = Some(home.to_path_buf());
    }
}

fn pending_fence_views() -> &'static Mutex<HashMap<String, crate::services::agent_privacy::FenceView>> {
    static VIEWS: OnceLock<Mutex<HashMap<String, crate::services::agent_privacy::FenceView>>> = OnceLock::new();
    VIEWS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The fence just built for `tab` shows `view` (called by the wrappers; the
/// spawn path takes it with [`take_fence_view`] and attaches it to the live
/// spawn once the process exists).
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn note_fence_view(tab: &str, view: crate::services::agent_privacy::FenceView) {
    pending_fence_views().lock_ok().insert(tab.to_string(), view);
}

/// The view [`note_fence_view`] recorded for `tab`'s spawn, consumed once.
pub fn take_fence_view(tab: &str) -> Option<crate::services::agent_privacy::FenceView> {
    pending_fence_views().lock_ok().remove(tab)
}

/// Attach `view` to the live spawn `seq` of `tab_id`. Nothing when `seq` is not
/// the live spawn.
pub fn note_live_fence_view(tab_id: &str, seq: u64, view: crate::services::agent_privacy::FenceView) {
    let mut map = tab_spawns().lock_ok();
    if let Some(live) = map.get_mut(tab_id).and_then(|s| s.live.as_mut()).filter(|l| l.seq == seq) {
        live.view = Some(view);
    }
}

/// Record the tmux session the live spawn `seq` of `tab_id` runs in. Nothing when
/// `seq` is not the live spawn.
pub fn note_live_tmux(tab_id: &str, seq: u64, session: &str) {
    let mut map = tab_spawns().lock_ok();
    if let Some(live) = map.get_mut(tab_id).and_then(|s| s.live.as_mut()).filter(|l| l.seq == seq) {
        live.tmux = Some(session.to_string());
    }
}

/// Every live spawn that runs in a tmux session: the tab, the session and what its
/// fence showed (`None` for an unfenced one or a spawn whose view was not recorded).
/// The switch reads this to find agents no PTY of the registry holds (a headless
/// phone-started tab).
pub fn live_tmux_tabs() -> Vec<crate::services::agent_privacy::KnownSession> {
    tab_spawns()
        .lock_ok()
        .iter()
        .filter_map(|(tab, s)| {
            let live = s.live.as_ref()?;
            Some(crate::services::agent_privacy::KnownSession {
                tab: tab.clone(),
                tmux: live.tmux.clone()?,
                view: live.view.clone(),
            })
        })
        .collect()
}

/// Every live fenced tab and what its fence shows, for
/// `agent_privacy::tabs_seeing`.
pub fn live_fence_views() -> Vec<(String, crate::services::agent_privacy::FenceView)> {
    let map = tab_spawns().lock_ok();
    map.iter().filter_map(|(id, s)| Some((id.clone(), s.live.as_ref()?.view.clone()?))).collect()
}

/// The tabs whose live process was spawned with `VIBE_HOME` = `home`: a
/// local model's tabs, which "Clear conversations"
/// (`commands::ollama::clear_local_model_conversations`) waits for.
pub fn live_tabs_in_vibe_home(home: &Path) -> Vec<String> {
    let map = tab_spawns().lock().unwrap_or_else(|e| e.into_inner());
    let mut tabs: Vec<String> = map
        .iter()
        .filter(|(_, s)| s.live.as_ref().and_then(|l| l.vibe_home.as_deref()) == Some(home))
        .map(|(id, _)| id.clone())
        .collect();
    tabs.sort();
    tabs
}

/// Whether spawn `seq` is still the newest one begun for `tab_id` and not torn
/// down. A spawn that is not may not put its process in the PTY registry
/// (`PtyRegistry::insert_current_spawn`): a newer spawn of the id owns the
/// tab's grants.
pub fn is_current_spawn(tab_id: &str, seq: u64) -> bool {
    tab_spawns()
        .lock_ok()
        .get(tab_id)
        .is_some_and(|s| s.latest == seq)
}

/// The newest spawn begun for `tab_id` that is not torn down, if any — one
/// still being prepared or opened included.
pub fn latest_spawn(tab_id: &str) -> Option<u64> {
    tab_spawns().lock_ok().get(tab_id).map(|s| s.latest)
}

/// Whether a process of `tab_id` exists (a spawn registered and not torn
/// down): a failed respawn then leaves what that process owns alone.
pub fn has_live_spawn(tab_id: &str) -> bool {
    tab_spawns().lock_ok().get(tab_id).is_some_and(|spawns| spawns.live.is_some())
}

/// Spawn `seq` failed before its process existed: the id falls back to the
/// spawn still live under it, or, with none, is gone (its proxy tokens too).
/// Whether the id is gone — then the caller ends its MCP tokens and turn
/// binding as well (`launch_prep::SpawnGeneration`), as no later kill finds a
/// PTY to tear down.
pub fn abandon_spawn(tab_id: &str, seq: u64) -> bool {
    let mut map = tab_spawns().lock_ok();
    let Some(spawns) = map.get_mut(tab_id) else { return false };
    if spawns.latest != seq {
        return false;
    }
    if let Some(live) = spawns.live.as_ref().map(|l| l.seq) {
        spawns.latest = live;
        return false;
    }
    map.remove(tab_id);
    drop(map);
    untrack_host_agent_tab(tab_id);
    crate::services::agent_privacy::forget(tab_id);
    // A cut tab's lane sockets go with it (a respawn of the id opens its own).
    #[cfg(unix)]
    crate::services::local_lane::close(tab_id);
    crate::services::api_proxy::on_tab_gone(tab_id);
    crate::services::claude_otel::on_tab_gone(tab_id);
    true
}

/// The scope the live spawn of a fenced tab runs in.
#[cfg(test)]
pub(crate) fn fenced_scope_of_tab(tab_id: &str) -> Option<String> {
    tab_spawns()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(tab_id)
        .and_then(|s| s.live.as_ref())
        .and_then(|l| l.scope_id.clone())
}

/// A one-shot command inside the fence of `scope_id`, for work Tabtivity runs on
/// a fenced tab's behalf (an agent-requested push's `pre-push` preflight,
/// `services::git_push_mcp`). Built from the same primitives as the tab's own
/// boundary — project and box roots read-write, the allowlist read-only, the
/// git control files guarded, Cargo credentials and the private state masked —
/// but *narrower*: no agent home, live-session or launcher mounts, and none of
/// the per-tab registry state the PTY wrapper keeps. Fails closed like the
/// rest of the fence: no working bubblewrap (macOS: `sandbox-exec`), no
/// command. Windows has no fence and answers the same refusal.
#[cfg(target_os = "linux")]
pub fn one_shot_command(scope_id: &str, cmd: &str, args: &[String], cwd: &Path) -> Result<std::process::Command, String> {
    if is_assistant_scope(scope_id) {
        return Err(ASSISTANT_NO_ONE_SHOT.to_string());
    }
    if !bwrap_available() {
        return Err(fence_unavailable_message());
    }
    let bwrap = crate::paths::system_executable("bwrap").ok_or_else(fence_unavailable_message)?;
    let roots = roots_for_scope((scope_id != ROOT_SCOPE).then_some(scope_id), false)
        .ok_or_else(|| format!("Agent sandbox: unknown project or box scope '{scope_id}'"))?;
    let extra_ro = configured_read_only_paths();
    let home = paths::home_dir();
    let mut argv = bwrap_args(
        &paths::home_dir_string(),
        None,
        &cwd.to_string_lossy(),
        cmd,
        args,
        &roots,
        &extra_ro,
        &[],
    );
    let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from);
    mask_cargo_credentials(&mut argv, cargo_credential_paths(&home, cargo_home.as_deref(), cwd,
        settings().agent_fence_cargo_credentials.unwrap_or(false)));
    guard_git_control(&mut argv, crate::services::git_guard::guard_paths(&roots, Some(cwd)));
    mask_private_state(&mut argv, &storage::state_dir(), &[]);
    mask_local_models_only(&mut argv, &crate::services::agent_privacy::mask_dirs_now((scope_id != ROOT_SCOPE).then_some(scope_id))?);
    crate::services::server::share::apply_fence(&mut argv, &roots);
    let filter = write_keyring_filter()?;
    let scope = crate::services::fence_scope::helper_for(&bwrap);
    let step = scope.as_deref().map(|helper| (helper, "--fence-scope"));
    let (cmd, argv) = seccomp_launcher(&bwrap.to_string_lossy(), step, &filter, argv);
    let mut command = crate::paths::command_no_window(cmd);
    command.args(argv);
    command.env(crate::app_env!("AGENT_FENCE"), "1");
    Ok(command)
}

/// macOS: the same one-shot boundary as a `sandbox-exec` profile
/// ([`one_shot_seatbelt_inputs`]), written as `preflight.sb` beside the
/// scope's `fence.sb` and run as `sandbox-exec -f <profile> <cmd> <args>` in
/// `cwd`. `HOME` stays the user's (reads under it are denied except the
/// allowlist, as the Linux one-shot's empty home shows only the allowlist).
#[cfg(target_os = "macos")]
pub fn one_shot_command(scope_id: &str, cmd: &str, args: &[String], cwd: &Path) -> Result<std::process::Command, String> {
    if is_assistant_scope(scope_id) {
        return Err(ASSISTANT_NO_ONE_SHOT.to_string());
    }
    if !bwrap_available() {
        return Err(fence_unavailable_message());
    }
    let roots = roots_for_scope((scope_id != ROOT_SCOPE).then_some(scope_id), false)
        .ok_or_else(|| format!("Agent sandbox: unknown project or box scope '{scope_id}'"))?;
    let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from);
    let user_tmp = std::env::var_os("TMPDIR").map(|dir| dir.to_string_lossy().into_owned());
    let stage = crate::services::sandbox::stage_dir(scope_id);
    let private_tmp = seatbelt_private_tmp(user_tmp.as_deref(), &stage, scope_id);
    ensure_private_tmp(&private_tmp)?;
    let mut inputs = one_shot_seatbelt_inputs(
        &paths::home_dir_string(),
        &storage::state_dir(),
        &roots,
        configured_read_only_paths(),
        crate::services::git_guard::guard_paths(&roots, Some(cwd)),
        cargo_credential_paths(&paths::home_dir(), cargo_home.as_deref(), cwd,
            settings().agent_fence_cargo_credentials.unwrap_or(false)),
        user_tmp,
        &private_tmp,
    );
    inputs.hidden.extend(
        crate::services::agent_privacy::mask_dirs_now((scope_id != ROOT_SCOPE).then_some(scope_id))?
            .into_iter()
            .map(|p| p.to_string_lossy().into_owned()),
    );
    add_canonical_spellings(&mut inputs, &seatbelt_read_link);
    std::fs::create_dir_all(&stage).map_err(|e| format!("Agent sandbox: {e}"))?;
    let profile_path = stage.join("preflight.sb");
    std::fs::write(&profile_path, sandbox_exec_profile(&inputs)).map_err(|e| format!("Agent sandbox: {e}"))?;
    let mut command = crate::paths::command_no_window("/usr/bin/sandbox-exec");
    command.arg("-f").arg(&profile_path).arg(cmd).args(args).current_dir(cwd);
    command.env(crate::app_env!("AGENT_FENCE"), "1");
    // No ssh-agent and the scope's own temp dir, as in a tab (2442n).
    command.env_remove("SSH_AUTH_SOCK").env_remove("SSH_AGENT_PID").env("TMPDIR", &private_tmp);
    Ok(command)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn one_shot_command(scope_id: &str, _cmd: &str, _args: &[String], _cwd: &Path) -> Result<std::process::Command, String> {
    if is_assistant_scope(scope_id) {
        return Err(ASSISTANT_NO_ONE_SHOT.to_string());
    }
    Err(fence_unavailable_message())
}

/// Spawn `seq` of `tab_id` is gone (closed, exited, or the app is quitting).
/// Only the tab's newest spawn takes the shared per-tab state with it: its
/// registration, its host-agent tracking and its API proxy tokens. A stale
/// teardown — a kill that lands after a respawn of the same id began — only
/// forgets its own registration and answers `false`, and the caller then
/// leaves the tab's MCP tokens and turn binding alone too
/// (`launch_prep::on_tab_gone`). An id with nothing registered counts as
/// current: no spawn of it is in flight.
pub fn on_tab_gone(tab_id: &str, seq: u64) -> bool {
    let removed = {
        let mut map = tab_spawns().lock_ok();
        match map.get_mut(tab_id) {
            None => None,
            Some(spawns) if spawns.latest == seq => map.remove(tab_id).and_then(|s| s.live),
            Some(spawns) => {
                if spawns.live.as_ref().is_some_and(|l| l.seq == seq) {
                    spawns.live = None;
                }
                return false;
            }
        }
    };
    let was_fenced = removed.is_some_and(|l| l.scope_id.is_some());
    untrack_host_agent_tab(tab_id);
    crate::services::agent_privacy::forget(tab_id);
    // A cut tab's lane sockets go with it (a respawn of the id opens its own).
    #[cfg(unix)]
    crate::services::local_lane::close(tab_id);
    // Its API proxy tokens go with it (those of a tmux-held agent once the
    // session is gone too).
    crate::services::api_proxy::on_tab_gone(tab_id);
    crate::services::claude_otel::on_tab_gone(tab_id);
    // A tab's end is when a login it made lands in its home: carry it to the
    // other scopes now rather than at the keeper's next tick. Off-thread —
    // this runs on the PTY's teardown path.
    if was_fenced {
        std::thread::spawn(crate::services::agent_auth::reconcile_now);
    }
    true
}

/// A local agent tab whose agent runs on the host — not in a container, not on
/// a remote — tracked whatever the spawn decided about the fence. The decision
/// is not the answer: a respawn onto a surviving local tmux session
/// (`new-session -A`) reattaches the process already running there, so a tab
/// started before the fence was switched on stays unfenced through every
/// relaunch. [`live_unfenced_by_scope`] asks the process itself.
#[derive(Debug, Clone)]
pub struct HostAgentTab {
    pub scope_id: String,
    /// The agent command before any wrapping, matched against the processes
    /// under the tab.
    pub agent_cmd: String,
    pub tmux_session: Option<String>,
}

fn host_agent_tabs() -> &'static Mutex<HashMap<String, HostAgentTab>> {
    static TABS: OnceLock<Mutex<HashMap<String, HostAgentTab>>> = OnceLock::new();
    TABS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn track_host_agent_tab(tab_id: &str, tab: HostAgentTab) {
    host_agent_tabs().lock_ok().insert(tab_id.to_string(), tab);
}

/// A respawn under the same id that no longer runs an agent on the host (it
/// moved into a container, or became a shell) must stop being counted.
pub fn untrack_host_agent_tab(tab_id: &str) {
    host_agent_tabs().lock_ok().remove(tab_id);
}

/// What one tab's agent process turned out to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveFence {
    Fenced,
    Unfenced,
    /// No process of the agent under the tab: it exited, or it has not
    /// started yet. Not counted either way.
    Idle,
}

/// One process under a tab's root, reduced to what [`classify_live`] reads.
#[derive(Debug, Clone)]
pub struct ProcView {
    pub argv0: String,
    pub argv1: Option<String>,
    /// Whether it runs in Tabtivity's own mount namespace. bubblewrap always
    /// unshares it, so a fenced agent never does.
    pub host_ns: bool,
}

/// Interpreters that run an agent as their first argument (`node …/bin/gemini`).
const AGENT_INTERPRETERS: &[&str] = &["node", "bun", "deno", "python", "python3", "sh", "bash"];

fn runs_agent(agent: &str, proc_: &ProcView) -> bool {
    let first = basename(&proc_.argv0);
    first == agent
        || (AGENT_INTERPRETERS.contains(&first)
            && proc_.argv1.as_deref().is_some_and(|a| basename(a) == agent))
}

/// Judge a tab by its **agent** process, not by the tree around it: the fence's
/// own `bwrap` parent sits in the host namespace, and an unfenced agent may
/// start sandboxed children of its own (Codex does), which sit outside it.
/// Any copy of the agent in the host namespace makes the tab unfenced.
pub fn classify_live(agent_cmd: &str, procs: &[ProcView]) -> LiveFence {
    let agent = basename(agent_cmd);
    let mut found = false;
    for proc_ in procs.iter().filter(|p| runs_agent(agent, p)) {
        if proc_.host_ns {
            return LiveFence::Unfenced;
        }
        found = true;
    }
    if found {
        LiveFence::Fenced
    } else {
        LiveFence::Idle
    }
}

/// Parse `tmux list-panes -a -F '#{session_name}\t#{pane_pid}'`. A session
/// with several panes keeps its first, which is the one Tabtivity created.
pub fn parse_tmux_pane_pids(out: &str) -> HashMap<String, u32> {
    let mut panes = HashMap::new();
    for line in out.lines() {
        if let Some((session, pid)) = line.split_once('\t') {
            if let Ok(pid) = pid.trim().parse() {
                panes.entry(session.to_string()).or_insert(pid);
            }
        }
    }
    panes
}

/// Per scope, how many live host agent tabs run outside the fence right now.
/// `pid_of` answers the registry's leader pid for a tab id, and `None` for a
/// tab that is no longer live. Linux only: elsewhere there is no namespace to
/// read, and an empty answer is "unknown", never "all fenced" — the pill still
/// shows a scope whose policy is off.
#[cfg(target_os = "linux")]
pub fn live_unfenced_by_scope(pid_of: impl Fn(&str) -> Option<u32>) -> HashMap<String, u32> {
    let tabs: Vec<(String, HostAgentTab)> = host_agent_tabs()
        .lock_ok()
        .iter()
        .map(|(id, tab)| (id.clone(), tab.clone()))
        .collect();
    let mut counts = HashMap::new();
    if tabs.is_empty() {
        return counts;
    }
    // A tmux tab's registry pid is the tmux *client*; its agent lives under
    // the server's pane — each session's *first* pane, the app's own, in one
    // `list-panes -a`. tmux argv on purpose (`SessionMux::pane` reads the
    // active pane, one call each), so it runs only where the mux is tmux.
    let panes = if tabs.iter().any(|(_, t)| t.tmux_session.is_some())
        && crate::services::session_mux::mux().kind() == crate::services::session_mux::MuxKind::Tmux
    {
        crate::services::session_mux::tmux::TmuxMux::default()
            .command()
            .args(["list-panes", "-a", "-F", "#{session_name}\t#{pane_pid}"])
            .output()
            .ok()
            .map(|o| parse_tmux_pane_pids(&String::from_utf8_lossy(&o.stdout)))
            .unwrap_or_default()
    } else {
        HashMap::new()
    };
    let Ok(own_ns) = std::fs::read_link("/proc/self/ns/mnt") else {
        return counts;
    };
    // The shared process table (`services::proc_table`): a 15 s marker reads
    // a tree at most a second old as well as a walk of its own.
    let table = crate::services::proc_table::snapshot();
    let children = table.children();
    for (tab_id, tab) in tabs {
        let Some(leader) = pid_of(&tab_id) else {
            continue;
        };
        let root = tab
            .tmux_session
            .as_deref()
            .and_then(|s| panes.get(s).copied())
            .unwrap_or(leader);
        let mut procs = Vec::new();
        let mut queue = vec![root];
        let mut seen = HashSet::new();
        while let Some(pid) = queue.pop() {
            if !seen.insert(pid) {
                continue;
            }
            if let Some(view) = proc_view(pid, &own_ns) {
                procs.push(view);
            }
            if let Some(kids) = children.get(&pid) {
                queue.extend(kids);
            }
        }
        if classify_live(&tab.agent_cmd, &procs) == LiveFence::Unfenced {
            *counts.entry(tab.scope_id).or_insert(0) += 1;
        }
    }
    counts
}

#[cfg(not(target_os = "linux"))]
pub fn live_unfenced_by_scope(_pid_of: impl Fn(&str) -> Option<u32>) -> HashMap<String, u32> {
    HashMap::new()
}

#[cfg(target_os = "linux")]
fn proc_view(pid: u32, own_ns: &Path) -> Option<ProcView> {
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let mut argv = raw
        .split(|b| *b == 0)
        .map(|a| String::from_utf8_lossy(a).into_owned());
    let argv0 = argv.next().filter(|a| !a.is_empty())?;
    let ns = std::fs::read_link(format!("/proc/{pid}/ns/mnt")).ok()?;
    Some(ProcView {
        argv0,
        argv1: argv.next(),
        host_ns: ns == own_ns,
    })
}

/// The project pill's fence marker: what the running tabs actually are.
#[derive(Debug, Clone, Serialize)]
pub struct AgentFenceMark {
    /// Live agent tabs whose agent process runs outside the fence right now
    /// (started before the fence became the only mode, and kept alive by a
    /// tmux reattach).
    pub live_unfenced: u32,
}

pub fn marks_for_scopes(
    scope_ids: &[String],
    live_unfenced: &HashMap<String, u32>,
) -> HashMap<String, AgentFenceMark> {
    scope_ids
        .iter()
        .map(|id| {
            let mark = AgentFenceMark {
                live_unfenced: live_unfenced.get(id).copied().unwrap_or(0),
            };
            (id.clone(), mark)
        })
        .collect()
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod seatbelt_tests;
