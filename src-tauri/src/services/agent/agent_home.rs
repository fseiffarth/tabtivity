//! Tabtivity-owned agent homes: one persistent `$HOME` per scope.
//!
//! Every locally-run agent tab sees `<state_dir>/agent-homes/<scope>/` as its
//! home directory instead of the user's (bound over `$HOME` by the Linux
//! fence, `HOME=` on macOS and Windows). A scope is a project, a box
//! (`box:<id>`) or the root console (`root`); the Host session has its own
//! home, `host`, which no fence ever mounts. A scope's local-model tabs
//! (`ollama launch <agent>`, Mistral) get a home of their own beside it,
//! `<scope>.local`, so what an Ollama launch writes into an agent's config and
//! the sessions a local model runs never mix with the scope's own agents'.
//! Homes are per scope rather than
//! per CLI so that config written by an agent in one project (hooks, MCP
//! servers, skills) can only ever run in that project; what the user wants in
//! every project comes from the Tabtivity-wide layer (`services::agent_global`),
//! which no agent can write. Each home holds the
//! agent's own config, transcripts, session stores and trust answers; a
//! CLI's credential file is a copy the per-CLI store keeps in step
//! (`services::agent_auth`), so a login made anywhere sticks everywhere.
//! `~/.cache` of every home is a throwaway tmpfs on Linux.
//!
//! Everything written into a home here runs unfenced against a tree the
//! scope's agent may be rewriting, so it goes through directory handles
//! (`services::home_io`), never a checked path.
//!
//! Design and rationale: `docs/context/agent_authority.md`. AppHandle-free.

use std::io;
use std::path::{Path, PathBuf};

use crate::services::home_io::{HomeDir, HomeFile};
use crate::storage;

/// The directory under the state dir holding every scope's home.
pub const HOMES_DIR: &str = "agent-homes";
/// The scope key of the Host session's home. `storage::is_reserved_scope`
/// reserves it, so no project, box or imported id can take it (a project
/// `host` would otherwise share this unfenced home); `root` is the console's.
pub const HOST_SCOPE_KEY: &str = "host";
/// The key of the probe home: where `/usage`, the `--version` probes and the
/// scheduled warm-up run an agent CLI (`prepare_probe_home`). A scope key never
/// holds a dot (`storage::project_key`), so no project, box or imported id can
/// name it, and it does not end in [`LOCAL_MODEL_SUFFIX`].
pub const PROBE_SCOPE_KEY: &str = "probe.cli";
/// What a scope's local-model home appends to the scope's key. A key is made
/// of `[A-Za-z0-9_-]` only (`storage::project_key`), so no scope's own home
/// can carry it.
pub(crate) const LOCAL_MODEL_SUFFIX: &str = ".local";
/// Written once a home has been seeded, so the one-time imports (an existing
/// per-scope Codex store, the scope's Claude transcripts) never run twice.
/// Its mtime is also when the seeding ran: `services::token_stats` counts no
/// Claude record older than it, so seeded history is not counted per home.
pub(crate) const SEEDED_MARKER: &str = crate::brand::AGENT_HOME_MARKER;

/// `<state_dir>/agent-homes/`.
pub fn homes_root_in(state_dir: &Path) -> PathBuf {
    state_dir.join(HOMES_DIR)
}

pub fn homes_root() -> PathBuf {
    homes_root_in(&storage::state_dir())
}

/// The home of `scope_id` under `state_dir`, keyed by [`storage::project_key`]
/// like the scope's session dir and live-session slice.
pub fn scope_home_in(state_dir: &Path, scope_id: &str) -> PathBuf {
    homes_root_in(state_dir).join(storage::project_key(scope_id))
}

/// The home of a scope (`None` is the root console). A path only; see
/// [`prepare_scope_home`] for the directory itself.
pub fn scope_home(scope_id: Option<&str>) -> PathBuf {
    scope_home_in(&storage::state_dir(), scope_id.unwrap_or(storage::ROOT_SCOPE))
}

/// The home of `scope_id`'s local-model tabs under `state_dir`: the scope's
/// own home's key with [`LOCAL_MODEL_SUFFIX`].
pub fn local_model_home_in(state_dir: &Path, scope_id: &str) -> PathBuf {
    homes_root_in(state_dir).join(format!("{}{LOCAL_MODEL_SUFFIX}", storage::project_key(scope_id)))
}

/// Whether `home` is a scope's local-model home ([`local_model_home_in`]):
/// no scope's own key can end in [`LOCAL_MODEL_SUFFIX`].
pub fn is_local_model_home(home: &Path) -> bool {
    home.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.ends_with(LOCAL_MODEL_SUFFIX))
}

/// The local-model home of a scope (`None` is the root console). A path only;
/// see [`prepare_local_model_home`].
pub fn local_model_home(scope_id: Option<&str>) -> PathBuf {
    local_model_home_in(&storage::state_dir(), scope_id.unwrap_or(storage::ROOT_SCOPE))
}

/// The Host session's home.
pub fn host_home_in(state_dir: &Path) -> PathBuf {
    homes_root_in(state_dir).join(HOST_SCOPE_KEY)
}

pub fn host_home() -> PathBuf {
    host_home_in(&storage::state_dir())
}

/// The probe home under `state_dir`.
pub fn probe_home_in(state_dir: &Path) -> PathBuf {
    homes_root_in(state_dir).join(PROBE_SCOPE_KEY)
}

pub fn probe_home() -> PathBuf {
    probe_home_in(&storage::state_dir())
}

/// Whether `home` is the probe home ([`probe_home_in`]). It holds the shared
/// logins and nothing else Tabtivity places, so a sweep that reads a home's
/// hooks or sessions skips it.
pub fn is_probe_home(home: &Path) -> bool {
    home.file_name().is_some_and(|n| n == PROBE_SCOPE_KEY)
}

/// The Windows variables that name a user's profile, all pointed at `home`:
/// `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, and `HOMEDRIVE` + `HOMEPATH`
/// (which some tools join instead of reading `USERPROFILE`). One set for the
/// live tab (`agent_fence::home_env`), the probe ([`probe_env_for`]) and the
/// installer (`agent_install::install_env_for`), so a CLI is probed,
/// installed and run against the same tree. Empty off Windows. A drive-less
/// `home` (it never is on Windows) leaves `HOMEDRIVE`/`HOMEPATH` out.
pub fn windows_profile_env(windows: bool, home: &Path) -> Vec<(String, String)> {
    if !windows {
        return Vec::new();
    }
    let s = |p: PathBuf| p.to_string_lossy().into_owned();
    let mut env = vec![
        ("USERPROFILE".to_string(), s(home.to_path_buf())),
        ("APPDATA".to_string(), s(home.join("AppData").join("Roaming"))),
        ("LOCALAPPDATA".to_string(), s(home.join("AppData").join("Local"))),
    ];
    if let Some((drive, path)) = split_windows_drive(&home.to_string_lossy()) {
        env.push(("HOMEDRIVE".to_string(), drive));
        env.push(("HOMEPATH".to_string(), path));
    }
    env
}

/// `C:\Users\u` → (`C:`, `\Users\u`); `\\server\share\u` → (`\\server\share`,
/// `\u`); a verbatim `\\?\` prefix is dropped first. A string, not a `Path`,
/// so the Windows shape is testable on every OS.
fn split_windows_drive(path: &str) -> Option<(String, String)> {
    let path = match path.strip_prefix(r"\\?\UNC\") {
        Some(rest) => format!(r"\\{rest}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(path).to_string(),
    };
    let tail = |rest: &str| {
        if rest.is_empty() {
            "\\".to_string()
        } else if rest.starts_with(['\\', '/']) {
            rest.to_string()
        } else {
            format!("\\{rest}")
        }
    };
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Some((path[..2].to_string(), tail(&path[2..])));
    }
    let unc = path.strip_prefix(r"\\")?;
    let mut parts = unc.splitn(3, '\\');
    let (server, share) = (parts.next().filter(|p| !p.is_empty())?, parts.next().filter(|p| !p.is_empty())?);
    let rest = parts.next().unwrap_or("");
    Some((format!(r"\\{server}\{share}"), tail(rest)))
}

/// Per-CLI variables naming the CLI's own home, as (variable, path relative
/// to the scope home). For a CLI that finds its home without the environment
/// on Windows: Codex takes it from the `dirs` crate, which asks the shell for
/// the profile Known Folder and ignores `USERPROFILE`, so only `CODEX_HOME`
/// keeps it in the scope home. Another CLI with such a variable
/// (`KIMI_CODE_HOME`, `COPILOT_HOME`, …) gets a row once it is shown to need
/// one.
pub fn home_override_env(bin: &str) -> &'static [(&'static str, &'static str)] {
    match bin {
        "codex" => &[("CODEX_HOME", ".codex")],
        _ => &[],
    }
}

/// [`home_override_env`] for the command `bin` (a path or a bare name, `.exe`
/// or not) against `home`, Windows only: on Linux and macOS the CLIs read
/// `$HOME`, which the fence already sets. Each folder is created, because
/// Codex refuses a `CODEX_HOME` that does not exist.
pub fn home_override_env_for(windows: bool, home: &Path, bin: &str) -> Vec<(String, String)> {
    if !windows {
        return Vec::new();
    }
    home_override_env(cli_basename(bin))
        .iter()
        .map(|(var, rel)| {
            let dir = rel.split('/').fold(home.to_path_buf(), |p, seg| p.join(seg));
            let _ = std::fs::create_dir_all(&dir);
            ((*var).to_string(), dir.to_string_lossy().into_owned())
        })
        .collect()
}

/// A command's CLI name: the last path segment without `.exe`/`.cmd`.
fn cli_basename(cmd: &str) -> &str {
    let bin = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd);
    [".exe", ".cmd", ".EXE", ".CMD"]
        .iter()
        .find_map(|ext| bin.strip_suffix(ext))
        .unwrap_or(bin)
}

/// The environment that makes a CLI use `home` as its home: `HOME`, the
/// Windows profile set ([`windows_profile_env`]) and the CLI's own home
/// variable ([`home_override_env_for`]). The live tab and the probe both
/// build on it. On Windows the two `AppData` folders the set names are made
/// first ([`create_windows_profile_dirs`]).
pub fn scope_home_env(windows: bool, home: &Path, bin: &str) -> Vec<(String, String)> {
    let mut env = vec![("HOME".to_string(), home.to_string_lossy().into_owned())];
    if windows {
        create_windows_profile_dirs(home);
    }
    env.extend(windows_profile_env(windows, home));
    env.extend(home_override_env_for(windows, home, bin));
    env
}

/// Make the `AppData\Roaming` and `AppData\Local` folders of a prepared
/// `home`: [`windows_profile_env`] points `APPDATA` and `LOCALAPPDATA` at
/// them, and nothing else creates them in an agent home. They must exist
/// before a CLI runs there, for the reasons the installer's home has them
/// (`commands::agents::into_install_fence`): npm and PowerShell write into
/// `%APPDATA%` without creating it, and for a missing `AppData\Local` .NET
/// answers "", so PowerShell — which runs every session hook — puts its module
/// cache relative to the working directory, the user's project. A `home` that
/// is not there yet is left alone: preparing it is its owner's.
fn create_windows_profile_dirs(home: &Path) {
    if !home.is_dir() {
        return;
    }
    for leaf in ["Roaming", "Local"] {
        let _ = std::fs::create_dir_all(home.join("AppData").join(leaf));
    }
}

/// The environment that makes a CLI use `home` as its home
/// ([`scope_home_env`]), plus the per-CLI file-storage switches a spawn gets
/// (`agent_auth::fence_env`) so a login a keyring would hold lands in the
/// file the keeper copies.
pub fn probe_env_for(windows: bool, home: &Path, bin: &str) -> Vec<(String, String)> {
    let mut env = scope_home_env(windows, home, bin);
    let bin = cli_basename(bin);
    env.extend(
        crate::services::agent_auth::fence_env(bin)
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string())),
    );
    env
}

/// Variables that would send a CLI to a config folder other than `$HOME`'s:
/// a probe run drops them so the login it reads is the probe home's.
pub const PROBE_UNSET: &[&str] = &[
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
];

/// The scope id of a local spawn: its project or box, else the root console.
pub fn scope_of(project_id: Option<&str>) -> String {
    project_id.unwrap_or(storage::ROOT_SCOPE).to_string()
}

/// Create `dir` private to the user (`0700` on unix); a no-op when present.
pub(crate) fn create_private_dir(dir: &Path) -> io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(dir)
    }
}

/// What a spawn needs to know about the home it got.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedHome {
    pub dir: PathBuf,
    /// The home was created by this call (its seeding just ran).
    pub fresh: bool,
}

/// Create (or reuse) the home of `scope_id` and bring it up to date: seeded
/// once ([`seed_home`]), the Tabtivity-wide config layer laid in
/// (`services::agent_global`), Tabtivity's session hooks registered, the shared logins
/// linked in, the `.cache` mount point present. `roots` are the scope's
/// writable roots, used only by the one-time transcript seeding. Called at
/// every local agent spawn.
pub fn prepare_scope_home(scope_id: &str, roots: &[PathBuf]) -> io::Result<PreparedHome> {
    let state_dir = storage::state_dir();
    let home = scope_home_in(&state_dir, scope_id);
    crate::services::agent_cache::note_use(&state_dir, &home);
    prepare_home_in(&state_dir, &home, scope_id, roots, Seed::Scope)
}

/// The home of the scope's local-model tabs: same preparation, seeded with
/// only Claude's identity and the scope's folder trust — the scope's Codex
/// and Copilot stores stay its own home's to adopt, and no transcript of the
/// user's is copied in for a model that never wrote one.
pub fn prepare_local_model_home(scope_id: &str, roots: &[PathBuf]) -> io::Result<PreparedHome> {
    let state_dir = storage::state_dir();
    let home = local_model_home_in(&state_dir, scope_id);
    crate::services::agent_cache::note_use(&state_dir, &home);
    prepare_home_in(&state_dir, &home, scope_id, roots, Seed::LocalModel)
}

/// The assistant scope's home (`agent-homes/assistant`, or `assistant.local`
/// for a local-model chat), brought up to date for a chat working in
/// `chat_dir`. Nothing is seeded (no transcript, no identity or trust of the
/// user's), and **the `agent_global` layer is never applied**: the user's
/// everywhere-layer carries MCP servers, skills and hooks, and the assistant
/// may have none of them (plan decision 4). Kept from an ordinary home:
/// Tabtivity's session hooks (turn state needs them) and the shared logins.
/// Left out: the Copilot token setting. Written: Claude's and Codex's folder
/// trust for `chat_dir`, and Claude's onboarding flag, so a fresh home starts
/// without those dialogs.
///
/// `chat_dir` must be a folder below the assistant's `work` folder
/// (`assistant::work_root`), or the call refuses. It is **not created here**
/// (the spawn path decides whether a chat's folder already existed from it).
/// Called at every assistant spawn.
pub fn prepare_assistant_home(local: bool, chat_dir: &Path) -> io::Result<PreparedHome> {
    let state_dir = storage::state_dir();
    let home = if local {
        local_model_home_in(&state_dir, storage::ASSISTANT_SCOPE)
    } else {
        scope_home_in(&state_dir, storage::ASSISTANT_SCOPE)
    };
    crate::services::agent_cache::note_use(&state_dir, &home);
    prepare_assistant_home_in(&state_dir, local, chat_dir)
}

/// [`prepare_assistant_home`] against an explicit state dir.
fn prepare_assistant_home_in(state_dir: &Path, local: bool, chat_dir: &Path) -> io::Result<PreparedHome> {
    let work = crate::services::assistant::work_root(state_dir);
    let plain = chat_dir.components().all(|c| !matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir));
    if !plain || chat_dir == work || !chat_dir.starts_with(&work) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "the chat folder is not below the assistant's work folder"));
    }
    let home = if local {
        local_model_home_in(state_dir, storage::ASSISTANT_SCOPE)
    } else {
        scope_home_in(state_dir, storage::ASSISTANT_SCOPE)
    };
    prepare_home_with(state_dir, &home, storage::ASSISTANT_SCOPE, &[], Seed::Assistant, Some(chat_dir))
}

/// The probe home (`agent-homes/probe.cli`), brought up to date for a run in
/// `cwd` (the warm-up folder). What it gets: the shared logins, placed the way
/// a spawn places them, and Claude's and Codex's folder trust for `cwd` with
/// Claude's onboarding flag, so a print-mode run does not stop at a dialog.
/// What it never gets: the `agent_global` layer, Tabtivity's session hooks,
/// the Copilot token setting, any seeded history. It is never mounted into a
/// tab's fence (a fence mounts its own scope's home only), only into the probe
/// fence of its own runs (`install_fence::wrap_probe`). The login keeper sweeps
/// it with every other home, so a token rotation a probe run caused is adopted
/// and the stored login does not go stale.
pub fn prepare_probe_home(cwd: &Path) -> io::Result<PreparedHome> {
    let state_dir = storage::state_dir();
    crate::services::agent_cache::note_use(&state_dir, &probe_home_in(&state_dir));
    prepare_probe_home_in(&state_dir, cwd)
}

/// [`prepare_probe_home`] against an explicit state dir.
pub(crate) fn prepare_probe_home_in(state_dir: &Path, cwd: &Path) -> io::Result<PreparedHome> {
    let home = probe_home_in(state_dir);
    prepare_home_with(state_dir, &home, PROBE_SCOPE_KEY, &[], Seed::Probe, Some(cwd))
}

/// The Host session's home: same preparation, but nothing is seeded from a
/// fenced scope's state and no transcripts are copied in.
pub fn prepare_host_home() -> io::Result<PreparedHome> {
    let state_dir = storage::state_dir();
    let home = host_home_in(&state_dir);
    crate::services::agent_cache::note_use(&state_dir, &home);
    prepare_home_in(&state_dir, &home, HOST_SCOPE_KEY, &[], Seed::Nothing)
}

/// What a new home's one-time seeding ([`seed_home`]) brings in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Seed {
    /// A scope's own home: everything.
    Scope,
    /// A scope's local-model home: Claude's identity and folder trust only.
    LocalModel,
    /// The Host session's: nothing of a fenced scope's.
    Nothing,
    /// The assistant scope's: nothing seeded, and unlike every other home
    /// neither the `agent_global` layer nor the Copilot setting reaches it
    /// ([`prepare_assistant_home`]).
    Assistant,
    /// The probe home's: nothing seeded, no `agent_global` layer, no hooks, no
    /// Copilot setting ([`prepare_probe_home`]).
    Probe,
}

fn prepare_home_in(
    state_dir: &Path,
    home: &Path,
    scope_id: &str,
    roots: &[PathBuf],
    seed: Seed,
) -> io::Result<PreparedHome> {
    prepare_home_with(state_dir, home, scope_id, roots, seed, None)
}

/// [`prepare_home_in`] plus, for the assistant home, the chat folder the CLIs
/// are told to trust. Written inside the home's preparation lock: two chats
/// starting at once must not lose each other's trust entry in the shared
/// `.claude.json` / `config.toml`.
fn prepare_home_with(
    state_dir: &Path,
    home: &Path,
    scope_id: &str,
    roots: &[PathBuf],
    seed: Seed,
    trust: Option<&Path>,
) -> io::Result<PreparedHome> {
    create_private_dir(&homes_root_in(state_dir))?;
    // One preparation of a home at a time, across processes too: the window
    // and its desktop sidecar share the state dir, and two spawns of one
    // scope must not interleave the seeding, the global layer's merge, the
    // hook registration or the login placement (final review B4). Outside
    // the homes root, so no fence ever sees the lock file.
    let _one_at_a_time = home_lock(state_dir, home)?;
    // A home an older build seeded carries its markers under the old name:
    // bring it to the current names first, or it would count as fresh and be
    // seeded a second time. The launch does this for every home; this covers
    // a home that appeared since. Not reached while the name is unchanged.
    crate::services::brand_migration::agent_homes::migrate_home_at_spawn(&crate::brand::PAIR, state_dir, home);
    let fresh = !home.join(SEEDED_MARKER).is_file();
    create_private_dir(home)?;
    crate::services::agent_install::create_cli_home_dirs(state_dir, home);
    if fresh {
        seed_home(state_dir, home, scope_id, roots, seed);
        std::fs::write(home.join(SEEDED_MARKER), b"")?;
    }
    // Before the logins are linked and the hooks registered: both write
    // where the old fence's leftovers sit.
    for adopted in [".codex", ".copilot"] {
        scrub_fence_leftovers(home, adopted);
    }
    // The tmpfs the Linux fence mounts over it needs a mount point on disk —
    // a directory, not whatever an agent left at the name.
    if HomeDir::open(home, ".cache").is_none() {
        if let Some(stray) = HomeFile::open(home, ".cache") {
            let _ = stray.remove();
        }
        let _ = HomeDir::open(home, ".cache");
    }
    // The user's Tabtivity-wide instructions, skills, hooks and MCP servers,
    // before Tabtivity's own hooks so a merge never displaces those. Never
    // into the assistant's home (plan decision 4).
    if !matches!(seed, Seed::Assistant | Seed::Probe) {
        if let Err(e) = crate::services::agent_global::apply_to_home(state_dir, home) {
            eprintln!("agent_home: apply the global agent config to {}: {e}", home.display());
        }
    }
    // Codex asks the user unless the layer or this home names another reviewer.
    if seed != Seed::Probe {
        if let Err(e) = crate::services::agent_global::default_codex_reviewer(home) {
            eprintln!("agent_home: name Codex's reviewer in {}: {e}", home.display());
        }
        #[cfg(windows)]
        if let Err(e) = crate::services::agent_global::default_codex_windows_sandbox(home) {
            eprintln!("agent_home: choose Codex's Windows sandbox in {}: {e}", home.display());
        }
    }
    // Folder trust for the chat, before the hooks are registered: the
    // assistant's CLIs must not stop at a dialog, and a trust that cannot be
    // written refuses the spawn (nothing is started half-prepared).
    if let Some(dir) = trust {
        trust_chat_folder(home, dir)?;
    }
    // The assistant's Claude may not read the home's login files, not even
    // through an `@` mention (threat recheck 2026-11-04, gap 78); a deny that
    // cannot be written refuses the spawn like the trust above.
    if seed == Seed::Assistant {
        deny_login_reads(home)?;
    }
    // The probe home runs no tab, so it has no turn state to report. It still
    // gets what is not a hook: OpenCode 2's managed service listens on one
    // fixed loopback port shared by every home, so a warm-up's or a version
    // probe's `opencode` must run its own server too (gap 54).
    if seed == Seed::Probe {
        crate::services::opencode_session::disable_service_in_home(home);
    } else {
        crate::services::agent_session::register_hooks_in_home(home);
    }
    // The send skill, after the global layer so a same-named skill there
    // cannot displace it. Not the assistant's: its tool set is pinned and it
    // runs no shell.
    if !matches!(seed, Seed::Assistant | Seed::Probe) {
        crate::services::agent_hint::write_skill_in_home(home);
        // The deck skill follows the experiment: written while it is on,
        // taken out once it is off.
        let decks = storage::load_settings().is_some_and(|s| s.deck_presenter());
        crate::services::agent::deck_skill::sync_in_home(home, decks);
        // The tabs, markup and git routine their servers' instructions point to.
        crate::services::agent::lane_skills::write_in_home(home);
        // The send command where a CLI's own Windows sandbox can read it
        // (`agent_bin::HOME_HELPER_DIR`); the spawn puts it on PATH.
        #[cfg(windows)]
        if let Err(e) = crate::services::agent_bin::install_home_helpers(home) {
            eprintln!("agent_home: write the send command into {}: {e}", home.display());
        }
        // The naming the agent hook asks for on every new conversation must
        // not stop at a permission dialog in a mode that asks for MCP tools
        // (plan mode). Best effort: an unwritable rule costs a prompt only.
        if let Err(e) = allow_tab_naming(home) {
            eprintln!("agent_home: allow tab naming in {}: {e}", home.display());
        }
    }
    // Copilot signs in through a keyring the fence hides: its home gets the
    // plain-text token setting Tabtivity's keeper collects from (`copilot_auth`).
    // That is the scope's own home; Copilot drives no local model.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if !matches!(seed, Seed::LocalModel | Seed::Assistant | Seed::Probe) {
        let _ = crate::services::copilot_auth::prepare_home(scope_id);
    }
    // Without it Claude asks for a keychain this home does not have.
    #[cfg(target_os = "macos")]
    if let Err(e) = crate::services::agent::keychain_shim::install_in(state_dir) {
        eprintln!("agent_home: install the security shim: {e}");
    }
    crate::services::agent_auth::link_into_home(state_dir, home);
    Ok(PreparedHome {
        dir: home.to_path_buf(),
        fresh,
    })
}

/// The cross-process lock of one home's preparation (final review B4): kept
/// outside the homes root, so no fence ever sees the lock file.
fn home_lock(state_dir: &Path, home: &Path) -> io::Result<storage::FileLock> {
    let home_key = home.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    storage::FileLock::exclusive(&crate::services::process_lease::path_in(state_dir, &format!("home-{home_key}")))
}

/// Record Claude's folder trust in `home` for the box roots a spawn passes
/// with `--add-dir` (`agent_fence::add_box_root_args`). Claude 2.1.326+ asks
/// "Adding a new directory" for every added folder without a trust record,
/// and its "Yes, add it" lasts only that session, so each new tab of a box
/// asked again. The roots come from the box record, never from a project
/// folder, and the fence bounds them either way. The tab's own folder is not
/// written: its startup trust dialog stays the user's answer. Under the
/// home's preparation lock, so a concurrent spawn's trust is not lost.
pub fn trust_claude_added_dirs(home: &Path, dirs: &[PathBuf]) -> io::Result<()> {
    trust_claude_added_dirs_in(&storage::state_dir(), home, dirs)
}

fn trust_claude_added_dirs_in(state_dir: &Path, home: &Path, dirs: &[PathBuf]) -> io::Result<()> {
    if dirs.is_empty() {
        return Ok(());
    }
    let _one_at_a_time = home_lock(state_dir, home)?;
    let spellings: Vec<String> = dirs.iter().flat_map(|dir| trust_spellings(dir)).collect();
    let file = HomeFile::open(home, ".claude.json")
        .ok_or_else(|| io::Error::other(format!(".claude.json in {} is not a plain path", home.display())))?;
    trust_claude_json(&file, &spellings)
}

/// A renamed project folder's per-folder CLI settings in `home`, re-pointed
/// from each old path to its new one (`agent_history::repoint_project`):
/// Claude's `.claude.json` `projects.<dir>` entries (the folder's trust
/// answer, its local MCP servers) and Codex's `[projects."<dir>"]` trust.
/// Under the home's preparation lock: the login keeper writes `.claude.json`
/// too. The number of files changed.
pub fn repoint_folder_settings(home: &Path, rewrites: &[(String, String)]) -> io::Result<usize> {
    repoint_folder_settings_in(&storage::state_dir(), home, rewrites)
}

fn repoint_folder_settings_in(state_dir: &Path, home: &Path, rewrites: &[(String, String)]) -> io::Result<usize> {
    use crate::services::agent_history;
    let _one_at_a_time = home_lock(state_dir, home)?;
    let mut changed = 0;
    for rel in [".claude.json", ".codex/config.toml"] {
        let Some(file) = HomeFile::open_existing(home, rel).filter(HomeFile::is_file) else { continue };
        let Some(bytes) = file.read_capped(16 * 1024 * 1024) else { continue };
        let rewritten = if rel.ends_with(".json") {
            let out = agent_history::rewrite_file(rel, bytes.clone(), rewrites);
            (out != bytes).then_some(out)
        } else {
            std::str::from_utf8(&bytes).ok().and_then(|text| agent_history::rewrite_config_text(text, rewrites)).map(String::into_bytes)
        };
        if let Some(out) = rewritten {
            file.write(&out)?;
            changed += 1;
        }
    }
    Ok(changed)
}

/// One-time seeding of a new home:
///
/// - the scope's existing Tabtivity-kept Codex store (`codex-state/<key>`) and
///   Copilot home (`copilot-home/<key>`) move in as `.codex` / `.copilot`, so
///   sessions those tabs had keep resuming;
/// - the Claude transcripts of the scope's own roots are **copied** from the
///   user's `~/.claude/projects`, so every tab that was open before this home
///   existed still resumes; the user's own copy is left untouched;
/// - `.claude.json` gets its identity keys and the `projects` entries under
///   the scope's roots from the user's file, so the first tab is not a fresh
///   install and keeps the folder trust it already had.
///
/// Instructions, skills, hooks and MCP entries of the user's home are not
/// brought in here: they reach every home through the Tabtivity-wide layer
/// (`services::agent_global`) once the user imports them there. A
/// local-model home gets only the `.claude.json` seed ([`Seed`]).
fn seed_home(state_dir: &Path, home: &Path, scope_id: &str, roots: &[PathBuf], seed: Seed) {
    let user_home = crate::paths::home_dir();
    let root_strings = || roots.iter().map(|r| r.to_string_lossy().into_owned()).collect::<Vec<String>>();
    // `Seed::Nothing`, `Seed::Assistant` and `Seed::Probe` bring in nothing.
    if seed == Seed::LocalModel {
        seed_claude_json(&user_home.join(".claude.json"), home, &root_strings());
    }
    if seed == Seed::Scope {
        let key = storage::project_key(scope_id);
        for (legacy, into) in [("codex-state", ".codex"), ("copilot-home", ".copilot")] {
            let src = state_dir.join(legacy).join(&key);
            let dst = home.join(into);
            if src.is_dir() && !dst.exists() {
                if let Err(e) = std::fs::rename(&src, &dst) {
                    eprintln!("agent_home: adopt {}: {e}", src.display());
                }
            }
        }
        let roots = root_strings();
        seed_claude_transcripts(&user_home.join(".claude").join("projects"), home, &roots);
        seed_claude_json(&user_home.join(".claude.json"), home, &roots);
    }
}

/// Where the old fence bound a scope's staged config copies (`--symlink`ed
/// from the store); gone with the per-scope homes.
const LEGACY_STAGE_MOUNT: &str = concat!("/run/", crate::legacy_slug!(), "-agent-config");

/// Drop what the old fence left in an adopted store. Until the per-scope
/// homes, the fence bind-mounted the user's own `~/.codex/<file>`s over the
/// scope's Codex store and `--symlink`ed its `config.toml` into the stage
/// mount; bubblewrap creates a missing file mount point as an empty read-only
/// file, and the link landed on disk because the store was mounted
/// read-write. As the home's `.codex` those are plain files Codex opens for
/// writing on its first start (`session_index.jsonl`, `version.json`,
/// `auth.json`, …) and dies on with `EACCES`, and the dangling link swallowed
/// the hook registration. No CLI writes an empty read-only file of its own;
/// Codex and the login link recreate what they need. Cheap: one directory
/// listing, run at every spawn since existing homes were seeded before this.
/// Through the directory handle: the names are only ever unlinked relative
/// to the `.codex` that was opened, never through a link planted at its path.
fn scrub_fence_leftovers(home: &Path, adopted: &str) {
    let Some(dir) = HomeDir::open_existing(home, adopted) else {
        return;
    };
    for name in dir.names() {
        let Some(file) = dir.file(&name) else { continue };
        let Some(meta) = file.metadata() else { continue };
        let stage_link = meta.is_symlink
            && file.read_link().is_some_and(|target| target.starts_with(LEGACY_STAGE_MOUNT));
        let mount_point = meta.is_file && meta.len == 0 && meta.mode & 0o222 == 0;
        if stage_link || mount_point {
            if let Err(e) = file.remove() {
                eprintln!("agent_home: drop the old fence's {}: {e}", file.path().display());
            }
        }
    }
}

/// Copy every transcript dir of `user_projects` that belongs to one of `roots`
/// into `<home>/.claude/projects`. Dirs the home already has are left alone.
/// Seeding runs when the home has no seeded marker — which an agent can
/// delete — so the copy is written through directory handles like every
/// other write into a home.
pub(crate) fn seed_claude_transcripts(user_projects: &Path, home: &Path, roots: &[String]) {
    let Ok(entries) = std::fs::read_dir(user_projects) else {
        return;
    };
    let Some(dest_root) = HomeDir::open(home, ".claude/projects") else {
        return;
    };
    for entry in entries.flatten() {
        let src = entry.path();
        if !src.is_dir() {
            continue;
        }
        let Some(name) = src.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !crate::services::sandbox::transcript_dir_belongs_to(&src, name, roots) {
            continue;
        }
        if dest_root.file(name).is_some_and(|f| f.exists()) {
            continue;
        }
        let Some(dst) = dest_root.subdir(name) else { continue };
        if let Err(e) = copy_tree(&src, &dst) {
            eprintln!("agent_home: seed transcripts {}: {e}", src.display());
        }
    }
}

/// Recursive copy of regular files and directories into an opened home
/// directory; symlinks are skipped (a transcript tree holds none of Claude's
/// own making).
fn copy_tree(src: &Path, dst: &HomeDir) -> io::Result<()> {
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        if ty.is_dir() {
            let Some(sub) = dst.subdir(&name) else { continue };
            copy_tree(&entry.path(), &sub)?;
        } else if ty.is_file() {
            let Some(to) = dst.file(&name) else { continue };
            to.write(&std::fs::read(entry.path())?)?;
        }
    }
    Ok(())
}

/// Top-level `~/.claude.json` keys that make a home "not a fresh install":
/// who is signed in and that onboarding is done. Nothing that grants a tool.
pub(crate) const CLAUDE_JSON_IDENTITY_KEYS: &[&str] = &[
    "oauthAccount",
    "hasCompletedOnboarding",
    "lastOnboardingVersion",
    "userID",
    "installMethod",
    "autoUpdates",
    "theme",
];

/// Seed `<home>/.claude.json` from the user's file: the identity keys and the
/// `projects` entries at or under `roots` (prompt history, folder trust). The
/// destination is written only when absent (a link there counts as present
/// and is never followed).
pub(crate) fn seed_claude_json(user_file: &Path, home: &Path, roots: &[String]) {
    let Some(dst) = HomeFile::open(home, ".claude.json") else {
        return;
    };
    if dst.exists() {
        return;
    }
    let Some(value) = std::fs::read(user_file)
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
    else {
        return;
    };
    let seeded = filtered_claude_json(&value, roots);
    if let Ok(body) = serde_json::to_vec_pretty(&seeded) {
        let _ = dst.write(&body);
    }
}

/// Pure: the identity keys plus the `projects` map filtered to `roots`.
pub(crate) fn filtered_claude_json(value: &serde_json::Value, roots: &[String]) -> serde_json::Value {
    let mut out = serde_json::Map::new();
    if let Some(obj) = value.as_object() {
        for key in CLAUDE_JSON_IDENTITY_KEYS {
            if let Some(v) = obj.get(*key) {
                out.insert((*key).to_string(), v.clone());
            }
        }
        if let Some(projects) = obj.get("projects").and_then(|p| p.as_object()) {
            let kept: serde_json::Map<String, serde_json::Value> = projects
                .iter()
                .filter(|(cwd, _)| roots.iter().any(|root| Path::new(cwd).starts_with(root)))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            out.insert("projects".into(), serde_json::Value::Object(kept));
        }
    }
    serde_json::Value::Object(out)
}

/// The spellings of `dir` the CLIs may key their folder trust by: the path as
/// the spawn gives it (the fence binds it at the same absolute path, so it is
/// the CLI's cwd), plus its resolved form when a link in the state dir's path
/// makes the two differ. Only existing parents resolve; the folder itself may
/// not exist yet.
fn trust_spellings(dir: &Path) -> Vec<String> {
    let mut out = vec![dir.to_string_lossy().into_owned()];
    let resolved = dir.canonicalize().ok().or_else(|| {
        let (parent, name) = (dir.parent()?, dir.file_name()?);
        Some(parent.canonicalize().ok()?.join(name))
    });
    if let Some(resolved) = resolved.map(|p| p.to_string_lossy().into_owned()) {
        if !out.contains(&resolved) {
            out.push(resolved);
        }
    }
    out
}

/// Write Claude's and Codex's folder-trust entries for the assistant's chat
/// folder into `home`, through directory handles. A config the CLI (or an
/// agent) left unparsable is moved aside and started over: the home holds
/// nothing of the user's.
fn trust_chat_folder(home: &Path, chat_dir: &Path) -> io::Result<()> {
    let dirs = trust_spellings(chat_dir);
    let not_plain = |rel: &str| io::Error::other(format!("{rel} in {} is not a plain path", home.display()));
    let claude = HomeFile::open(home, ".claude.json").ok_or_else(|| not_plain(".claude.json"))?;
    trust_claude_json(&claude, &dirs)?;
    let codex = HomeFile::open(home, ".codex/config.toml").ok_or_else(|| not_plain(".codex/config.toml"))?;
    trust_codex_config(&codex, &dirs)
}

/// Claude's `permissions.deny` rules for `Read` of every login path the
/// registry knows (`agent_auth::registry`), `~/`-relative: a file by its path,
/// a login directory by everything under it. Generated, so a CLI added to the
/// registry is covered without a second list.
pub(crate) fn login_read_deny_rules() -> Vec<String> {
    use crate::services::agent_auth::AuthKind;
    let mut rules: Vec<String> = crate::services::agent_registry::auth_registry()
        .into_iter()
        .flat_map(|(_, paths)| paths.iter())
        .map(|path| match path.kind {
            AuthKind::File | AuthKind::Marker => format!("Read(~/{})", path.rel),
            AuthKind::Dir(_) => format!("Read(~/{}/**)", path.rel),
        })
        .collect();
    rules.sort();
    rules.dedup();
    rules
}

/// Add [`login_read_deny_rules`] to `permissions.deny` of the home's Claude
/// `settings.json`, keeping every other key and rule. Idempotent.
fn deny_login_reads(home: &Path) -> io::Result<()> {
    add_claude_permission_rules(home, "deny", &login_read_deny_rules())
}

/// Claude's `permissions.allow` rules for the cockpit lane's two tools the
/// agent hook (`cockpit_mcp::NAME_HINT`) asks for unprompted: reading and
/// renaming the agent's own tab. Self-only, so a prompt for them guards
/// nothing; the other cockpit tools stay the user's to allow.
pub(crate) fn tab_naming_allow_rules() -> Vec<String> {
    use crate::services::cockpit_mcp::{SERVER_NAME, TOOL_INFO, TOOL_RENAME};
    [TOOL_INFO, TOOL_RENAME].iter().map(|tool| format!("mcp__{SERVER_NAME}__{tool}")).collect()
}

/// Add [`tab_naming_allow_rules`] to `permissions.allow` of the home's Claude
/// `settings.json`. Idempotent.
fn allow_tab_naming(home: &Path) -> io::Result<()> {
    add_claude_permission_rules(home, "allow", &tab_naming_allow_rules())
}

/// Add `rules` to the `list` (`allow`/`deny`) of `permissions` in the home's
/// Claude `settings.json`, keeping every other key and rule. Idempotent; an
/// unparsable file is moved aside and started over.
fn add_claude_permission_rules(home: &Path, list: &str, rules: &[String]) -> io::Result<()> {
    use serde_json::{json, Value};
    let file = HomeFile::open(home, ".claude/settings.json")
        .ok_or_else(|| io::Error::other(format!(".claude/settings.json in {} is not a plain path", home.display())))?;
    let existing = file.read();
    let mut root = match existing.as_deref().map(serde_json::from_slice::<Value>) {
        Some(Ok(v)) if v.is_object() => v,
        Some(_) => {
            file.rename_aside(".unreadable")?;
            json!({})
        }
        None if file.exists() => return Err(io::Error::other(".claude/settings.json cannot be read")),
        None => json!({}),
    };
    let Some(obj) = root.as_object_mut() else { return Ok(()) };
    if !obj.get("permissions").is_some_and(Value::is_object) {
        obj.insert("permissions".into(), json!({}));
    }
    let Some(permissions) = obj.get_mut("permissions").and_then(Value::as_object_mut) else { return Ok(()) };
    if !permissions.get(list).is_some_and(Value::is_array) {
        permissions.insert(list.into(), json!([]));
    }
    let Some(entries) = permissions.get_mut(list).and_then(Value::as_array_mut) else { return Ok(()) };
    for rule in rules {
        if !entries.iter().any(|d| d.as_str() == Some(rule.as_str())) {
            entries.push(Value::String(rule.clone()));
        }
    }
    let body = serde_json::to_vec_pretty(&root).map_err(io::Error::other)?;
    if existing.as_deref() == Some(body.as_slice()) {
        return Ok(());
    }
    file.write(&body)
}

/// `.claude.json`: `projects.<dir>.hasTrustDialogAccepted = true` for each of
/// `dirs`, and `hasCompletedOnboarding = true` unless the file says otherwise
/// (the login keeper puts the user's own value in when it knows one). Every
/// other key stays.
fn trust_claude_json(file: &HomeFile, dirs: &[String]) -> io::Result<()> {
    use serde_json::{json, Value};
    let existing = file.read();
    let mut value = match existing.as_deref().map(serde_json::from_slice::<Value>) {
        Some(Ok(v)) if v.is_object() => v,
        Some(_) => {
            file.rename_aside(".unreadable")?;
            json!({})
        }
        // Present but unreadable (not merely missing): never overwrite blind.
        None if file.exists() => return Err(io::Error::other(".claude.json cannot be read")),
        None => json!({}),
    };
    let Some(root) = value.as_object_mut() else { return Ok(()) };
    root.entry("hasCompletedOnboarding").or_insert(Value::Bool(true));
    if !root.get("projects").is_some_and(Value::is_object) {
        root.insert("projects".into(), json!({}));
    }
    let Some(projects) = root.get_mut("projects").and_then(Value::as_object_mut) else { return Ok(()) };
    for dir in dirs {
        if !projects.get(dir).is_some_and(Value::is_object) {
            projects.insert(dir.clone(), json!({}));
        }
        if let Some(entry) = projects.get_mut(dir).and_then(Value::as_object_mut) {
            entry.insert("hasTrustDialogAccepted".into(), Value::Bool(true));
        }
    }
    let body = serde_json::to_vec_pretty(&value).map_err(io::Error::other)?;
    if existing.as_deref() == Some(body.as_slice()) {
        return Ok(());
    }
    file.write(&body)
}

/// Codex's `config.toml`: `[projects."<dir>"] trust_level = "trusted"` for
/// each of `dirs`, edited in place so the hook blocks and any other table keep
/// their text and order (Codex keys a hook's trust by its position).
fn trust_codex_config(file: &HomeFile, dirs: &[String]) -> io::Result<()> {
    let text = match file.read() {
        Some(bytes) => Some(String::from_utf8_lossy(&bytes).into_owned()),
        None if file.exists() => return Err(io::Error::other("config.toml cannot be read")),
        None => None,
    };
    let edited = text.as_deref().and_then(|t| with_codex_trust(t, dirs));
    let out = match (text.as_deref(), edited) {
        (_, Some(out)) => out,
        // Unparsable or an unexpected shape: start over from nothing.
        (Some(_), None) => {
            file.rename_aside(".unreadable")?;
            with_codex_trust("", dirs).ok_or_else(|| io::Error::other("config.toml cannot be written"))?
        }
        (None, None) => with_codex_trust("", dirs).ok_or_else(|| io::Error::other("config.toml cannot be written"))?,
    };
    if text.as_deref() == Some(out.as_str()) {
        return Ok(());
    }
    file.write(out.as_bytes())
}

/// Pure: `text` with every dir of `dirs` trusted and no MCP server; `None` when
/// `text` is not TOML or `projects` is not a table.
///
/// The assistant's tool set is pinned on argv, but Codex merges `-c` tables
/// into `config.toml` rather than replacing them (`-c mcp_servers={}` leaves a
/// planted server running; probed against 0.162.1), and `[mcp_servers.<name>]`
/// gives the model tools of its own. The assistant registers none (its web
/// lane is not Codex's), so the table is removed at every spawn.
fn with_codex_trust(text: &str, dirs: &[String]) -> Option<String> {
    use toml_edit::{value, DocumentMut, Item, Table};
    let mut doc: DocumentMut = text.parse().ok()?;
    doc.remove("mcp_servers");
    if doc.get("projects").is_none() {
        let mut projects = Table::new();
        projects.set_implicit(true);
        doc.insert("projects", Item::Table(projects));
    }
    let projects = doc.get_mut("projects")?.as_table_like_mut()?;
    for dir in dirs {
        if projects.get(dir).is_none() {
            projects.insert(dir, Item::Table(Table::new()));
        }
        projects.get_mut(dir)?.as_table_like_mut()?.insert("trust_level", value("trusted"));
    }
    Some(doc.to_string())
}

/// The folder of a home's `.codex` that holds the catalogs of Codex tabs on a
/// local runtime other than Ollama.
const CODEX_RUNTIME_CATALOGS: &str = "runtime-catalogs";

/// Where, relative to a home, the catalog of a Codex tab on `model` served by
/// the runtime `runtime_id` lives: `.codex/runtime-catalogs/<id>.<model>.json`,
/// keyed by runtime as well as model (the window differs per runtime), one
/// file per pair ([`crate::services::local_runtime::launch::vibe_home_leaf`]'s
/// leaf, never nested). Built per component, so it joins on every OS.
pub fn codex_runtime_catalog_rel(runtime_id: &str, model: &str) -> PathBuf {
    let leaf = format!("{}.json", crate::services::local_runtime::launch::vibe_home_leaf(runtime_id, model));
    Path::new(".codex").join(CODEX_RUNTIME_CATALOGS).join(leaf)
}

/// Place a Codex tab's runtime wiring in its local-model `home`, after the
/// home was prepared (so after the `agent_global` merge and the hook
/// registration, and under the same lock): the `[model_providers.<id>]` block
/// in `.codex/config.toml` ([`with_codex_runtime_provider`]) and the model
/// catalog. A `[model_providers.rt-…]` block of a runtime `saved` no longer
/// finds is dropped. A config that is not TOML is moved aside and started over
/// with the block and Tabtivity's hooks. Returns the catalog's path relative to
/// the home ([`codex_runtime_catalog_rel`]).
pub fn place_codex_runtime(
    home: &Path,
    codex: &crate::services::local_runtime::launch::CodexRuntime,
    saved: &dyn Fn(&str) -> bool,
) -> io::Result<PathBuf> {
    place_codex_runtime_in(&storage::state_dir(), home, codex, saved)
}

fn place_codex_runtime_in(
    state_dir: &Path,
    home: &Path,
    codex: &crate::services::local_runtime::launch::CodexRuntime,
    saved: &dyn Fn(&str) -> bool,
) -> io::Result<PathBuf> {
    let refused = || io::Error::other("the runtime's provider could not be written into Codex's config");
    if !crate::services::local_runtime::id_ok(&codex.provider_id) || !crate::services::local_drivers::model_name_ok(&codex.model) {
        return Err(refused());
    }
    let _one_at_a_time = home_lock(state_dir, home)?;
    let not_plain = |rel: &str| io::Error::other(format!("{rel} in {} is not a plain path", home.display()));
    let config = HomeFile::open(home, ".codex/config.toml").ok_or_else(|| not_plain(".codex/config.toml"))?;
    // Both files are agent-writable: read no more than the cap, so a file an
    // agent grew is never pulled into memory whole. A config over it is
    // treated as one that is not TOML (moved aside, started over); a catalog
    // over it is just rewritten.
    let text = match config.read_capped(CODEX_RUNTIME_READ_CAP) {
        Some(bytes) => Some(Some(String::from_utf8_lossy(&bytes).into_owned())),
        None if config.metadata().is_some_and(|m| m.is_file && m.len > CODEX_RUNTIME_READ_CAP) => Some(None),
        None if config.exists() => return Err(io::Error::other("Codex's config.toml cannot be read")),
        None => None,
    };
    let block = |t: &str| with_codex_runtime_provider(t, &codex.provider_id, &codex.name, &codex.base_url, codex.env_key.as_deref(), saved);
    match text.as_ref().map(|t| t.as_deref().and_then(block)) {
        Some(Some(out)) => {
            if text.as_ref().and_then(Option::as_deref) != Some(out.as_str()) {
                config.write(out.as_bytes())?;
            }
        }
        // Not TOML, over the cap, or a shape the block cannot be read back
        // from: start over, as the assistant's trust does, and put the hooks back.
        Some(None) => {
            config.rename_aside(".unreadable")?;
            config.write(block("").ok_or_else(refused)?.as_bytes())?;
            crate::services::agent_session::register_hooks_in_home(home);
        }
        None => config.write(block("").ok_or_else(refused)?.as_bytes())?,
    }
    let rel = codex_runtime_catalog_rel(&codex.provider_id, &codex.model);
    let rel_str = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
    let catalog = HomeFile::open(home, &rel_str).ok_or_else(|| not_plain(&rel_str))?;
    if catalog.read_capped(CODEX_RUNTIME_READ_CAP).as_deref() != Some(codex.catalog.as_bytes()) {
        catalog.write(codex.catalog.as_bytes())?;
    }
    Ok(rel)
}

/// The most of a Codex tab's runtime config or catalog read back before it is
/// rewritten ([`place_codex_runtime`]), as the home's other agent-writable
/// files are read.
const CODEX_RUNTIME_READ_CAP: u64 = 16 * 1024 * 1024;

/// Pure: `text` (Codex's `config.toml`) with `[model_providers.<id>]` holding
/// exactly `name = <name>`, `base_url = "<base_url>/v1"` and
/// `wire_api = "responses"` — edited in place, so a second spawn leaves the
/// file byte for byte as the first wrote it and every other table (the hooks,
/// whose trust Codex keys by position, the folder trust, the global layer's
/// keys) keeps its text and order — and with every other runtime block
/// (`rt-…`, a [`crate::services::local_runtime::id_ok`] id) dropped unless
/// `saved` still finds it. Any other key an agent left in the block goes, and
/// so does a top-level `profile` key. Written through `toml_edit`, never by formatting; `id` and `base_url` are
/// checked first (`base_url` the record's canonical root). `env_key` (a
/// runtime on a connected machine: the variable its relay token rides,
/// `api_proxy::RUNTIME_TOKEN_ENV`; the same for a runtime this run started,
/// whose key rides it, gap 163) adds `env_key = "<name>"` — the name only,
/// never the token. `None` when `text` is not TOML, an argument fails its
/// check, or the written block does not read back as exactly that.
pub(crate) fn with_codex_runtime_provider(
    text: &str,
    id: &str,
    name: &str,
    base_url: &str,
    env_key: Option<&str>,
    saved: &dyn Fn(&str) -> bool,
) -> Option<String> {
    use toml_edit::{value, DocumentMut, Item, Table};
    use crate::services::local_runtime::{id_ok, validate_base_url};
    let base_ok = validate_base_url(base_url, true).is_ok_and(|b| b.url() == base_url);
    if !id_ok(id) || !base_ok || name.chars().any(char::is_control) || !env_key.is_none_or(crate::services::local_drivers::env_name_ok) {
        return None;
    }
    let api_base = format!("{base_url}/v1");
    let mut doc: DocumentMut = text.parse().ok()?;
    if !doc.get("model_providers").is_some_and(|p| p.is_table() && !p.as_table().is_some_and(Table::is_dotted)) {
        doc.remove("model_providers");
        let mut providers = Table::new();
        providers.set_implicit(true);
        doc.insert("model_providers", Item::Table(providers));
    }
    let providers = doc.get_mut("model_providers")?.as_table_mut()?;
    let stale: Vec<String> = providers
        .iter()
        .map(|(k, _)| k.to_string())
        .filter(|k| k != id && id_ok(k) && !saved(k))
        .collect();
    for key in stale {
        providers.remove(&key);
    }
    let own_table = providers.get(id).and_then(Item::as_table).is_some_and(|t| !t.is_dotted());
    if !own_table {
        providers.remove(id);
        providers.insert(id, Item::Table(Table::new()));
    }
    let block = providers.get_mut(id)?.as_table_mut()?;
    block.clear();
    block.insert("name", value(name));
    block.insert("base_url", value(api_base.as_str()));
    block.insert("wire_api", value("responses"));
    if let Some(var) = env_key {
        block.insert("env_key", value(var));
    }
    // A top-level `profile` key makes Codex (0.173.0) refuse to start at all
    // (`docs/context/local_runtimes.md`, section 8); with it gone, no
    // `[profiles.*]` table or `<name>.config.toml` is selected, and the tab's
    // `-c model_provider` wins over the file's own `model_provider`.
    doc.remove("profile");
    let out = doc.to_string();
    let check: DocumentMut = out.parse().ok()?;
    let written = check.get("model_providers")?.get(id)?.as_table_like()?;
    let reads_back = check.get("profile").is_none()
        && written.len() == 3 + usize::from(env_key.is_some())
        && written.get("name").and_then(Item::as_str) == Some(name)
        && written.get("base_url").and_then(Item::as_str) == Some(api_base.as_str())
        && written.get("wire_api").and_then(Item::as_str) == Some("responses")
        && written.get("env_key").and_then(Item::as_str) == env_key;
    reads_back.then_some(out)
}

/// Remove a scope's homes for good — a project forgotten or deleted: its own
/// and its local-model tabs'.
pub fn delete_scope_home(scope_id: &str) -> io::Result<()> {
    let state_dir = storage::state_dir();
    for home in [scope_home_in(&state_dir, scope_id), local_model_home_in(&state_dir, scope_id)] {
        if home.exists() {
            std::fs::remove_dir_all(&home)?;
        }
    }
    Ok(())
}

/// Every scope key that has a home, for the login keeper's sweep.
pub(crate) fn existing_homes_in(state_dir: &Path) -> Vec<PathBuf> {
    existing_homes_under(&homes_root_in(state_dir))
}

/// [`existing_homes_in`] for a known homes folder (`<state>/agent-homes`).
pub(crate) fn existing_homes_under(homes_root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(homes_root) else {
        return Vec::new();
    };
    let mut homes: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    homes.sort();
    homes
}

#[cfg(test)]
mod tests;
