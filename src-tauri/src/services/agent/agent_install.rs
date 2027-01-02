//! Tabtivity-owned agent CLI installs.
//!
//! An agent CLI Tabtivity installs goes into `<state_dir>/agents/install/`, a
//! home of its own handed to the vendor's installer as `HOME` (with the npm,
//! bun and uv prefixes pointed there too), never into the user's home. Inside
//! every agent fence that tree is read-only and the CLI's own auto-updater is
//! switched off where the CLI has a switch, so an agent cannot replace the
//! binary it runs as; installs and updates run in the install fence of their
//! own (`install_fence`: Manage CLIs → install again), which writes only this
//! tree. A CLI the user installed on the host keeps being detected, is just
//! as read-only in the fence, and is shadowed once reinstalled through
//! Tabtivity: this tree's launcher dirs come first on an agent's PATH
//! (`paths::agent_launch_path`) and in the lookup of an agent CLI's own name.
//! They are never on the host's PATH: no app spawn and no shell tab resolves
//! anything else here (`docs/install_fence_plan.md`, Phase 0).
//!
//! Verified per installer only where noted in `commands::agents`; an
//! installer that ignores these variables lands in the user's home as before.

use std::path::{Path, PathBuf};

use crate::services::process_lease;
use crate::storage;

/// The install home, relative to the state dir.
const INSTALL_DIR: &str = "agents/install";

/// The install home: `<state_dir>/agents/install/` on the desktop; on a
/// server the admin-owned, server-wide root (`<PREFIX>SERVER_CLI_ROOT`,
/// hosted plan §5.1) — read-only to every user, written only by the admin
/// helper's `cli-install` as the CLI account, so no user installs or updates
/// a CLI and no per-user copy exists.
pub fn install_root_in(state_dir: &Path) -> PathBuf {
    crate::services::server::cli_root().unwrap_or_else(|| state_dir.join(INSTALL_DIR))
}

pub fn install_root() -> PathBuf {
    install_root_in(&storage::state_dir())
}

/// The environment an installer runs with on this OS: see [`install_env_for`].
pub fn install_env_in(state_dir: &Path) -> Vec<(String, String)> {
    install_env_for(cfg!(windows), state_dir)
}

/// The environment an installer runs with: its `HOME` and every prefix the
/// common installers honour, all under [`install_root_in`]. On Windows also
/// `USERPROFILE` (what PowerShell's `$HOME` and npm's `~` read there) and
/// `APPDATA` (npm's default global prefix, `%APPDATA%\npm`, and most
/// per-user tool configs) and `LOCALAPPDATA` inside the install home.
/// Antigravity's `install.ps1` writes `$env:LOCALAPPDATA\agy\bin\agy.exe` and
/// Codex's its launcher junction `$env:LOCALAPPDATA\Programs\OpenAI\Codex\bin`;
/// without it both landed in the user's profile, where Update must not touch
/// them. An installer that asks the shell API for the profile folder instead
/// of the environment still lands in the user's profile; that is not
/// reachable from here.
pub fn install_env_for(windows: bool, state_dir: &Path) -> Vec<(String, String)> {
    install_env_under(windows, &install_root_in(state_dir))
}

/// [`install_env_for`] with `root` as the install home: the agents' root, or
/// the runtimes' own (`local_runtime::install::install_root_of`), whichever
/// root the fenced run writes (`install_fence::InstallRun::root`).
pub fn install_env_under(windows: bool, root: &Path) -> Vec<(String, String)> {
    let root = root.to_path_buf();
    let s = |p: PathBuf| p.to_string_lossy().into_owned();
    let mut env: Vec<(String, String)> = vec![
        ("HOME".into(), s(root.clone())),
        ("NPM_CONFIG_PREFIX".into(), s(root.join("npm"))),
        ("BUN_INSTALL".into(), s(root.join(".bun"))),
        ("UV_TOOL_DIR".into(), s(root.join(".local").join("share").join("uv").join("tools"))),
        ("UV_TOOL_BIN_DIR".into(), s(root.join(".local").join("bin"))),
        // `pip install` without `--user` targets the system site-packages.
        ("PIP_USER".into(), "1".into()),
        ("PYTHONUSERBASE".into(), s(root.join(".local"))),
    ];
    env.extend(crate::services::agent_home::windows_profile_env(windows, &root));
    if windows {
        env.extend(WINDOWS_SWITCHES.iter().map(|(k, v)| (k.to_string(), v.to_string())));
    }
    env
}

/// Windows has no fence: the vendors' own switches against editing the user's
/// `Path` and registry, and against prompts. What has none is cleaned up
/// afterwards (`services::install_user_path`).
const WINDOWS_SWITCHES: &[(&str, &str)] = &[
    ("UV_NO_MODIFY_PATH", "1"),
    ("UV_PYTHON_INSTALL_REGISTRY", "0"),
    ("KIMI_NO_MODIFY_PATH", "1"),
    ("MUSE_NO_MODIFY_PATH", "1"),
    ("CODEX_NON_INTERACTIVE", "1"),
];

pub fn install_env() -> Vec<(String, String)> {
    install_env_in(&storage::state_dir())
}

/// Where the installers put their launchers under the install home, on this
/// OS: see [`bin_dirs_for`].
pub fn bin_dirs_in(state_dir: &Path) -> Vec<PathBuf> {
    bin_dirs_for(cfg!(windows), state_dir)
}

/// Where the installers put their launchers under the install home. npm
/// writes its launchers into `<prefix>/bin` on Unix but into `<prefix>`
/// itself on Windows, so the prefix root joins the list there.
pub fn bin_dirs_for(windows: bool, state_dir: &Path) -> Vec<PathBuf> {
    let root = install_root_in(state_dir);
    let mut dirs: Vec<PathBuf> = [
        ".local/bin",
        "npm/bin",
        ".bun/bin",
        ".cargo/bin",
        ".opencode/bin",
        ".openclaw/bin",
        ".grok/bin",
        ".kilo/bin",
        ".kimi-code/bin",
        ".plandex-home-v2/bin",
    ]
    .iter()
    .map(|rel| rel.split('/').fold(root.clone(), |p, seg| p.join(seg)))
    .collect();
    if windows {
        dirs.insert(2, root.join("npm"));
        // The `LOCALAPPDATA` installers' launchers ([`install_env_for`]).
        let local = root.join("AppData").join("Local");
        dirs.push(local.join("agy").join("bin"));
        dirs.push(local.join("Programs").join("OpenAI").join("Codex").join("bin"));
        // Cursor's `install?win32=true` and Meta's `install.ps1` (2442f).
        dirs.push(local.join("cursor-agent"));
        dirs.push(local.join("Programs").join("muse"));
        // Qoder's `qodercli.exe`; on Unix its launcher is in `.local/bin`.
        dirs.push(root.join(".qoder").join("bin").join("qodercli"));
    }
    dirs
}

/// The launcher dirs that exist, for an agent's PATH and an agent CLI's lookup
/// (`paths::agent_launch_path`), never the host's.
pub fn bin_dirs() -> Vec<PathBuf> {
    bin_dirs_in(&storage::state_dir())
        .into_iter()
        .filter(|d| d.is_dir())
        .collect()
}

/// Whether `cmd`, as found on `search_dirs`, is a CLI Tabtivity installed. Pure
/// over the filesystem.
pub fn owns_command_in(state_dir: &Path, cmd: &str, search_dirs: &[PathBuf]) -> bool {
    let found = if cmd.contains('/') {
        Some(PathBuf::from(cmd))
    } else {
        search_dirs.iter().map(|d| d.join(cmd)).find(|c| c.is_file())
    };
    found.is_some_and(|found| owns_path_in(state_dir, &found))
}

/// Whether `path` (as found, or after resolving links) lies in the install
/// home. Pure over the filesystem.
pub fn owns_path_in(state_dir: &Path, path: &Path) -> bool {
    let root = install_root_in(state_dir);
    let real = path.canonicalize().unwrap_or(path.to_path_buf());
    let root_real = root.canonicalize().unwrap_or(root.clone());
    path.starts_with(&root) || real.starts_with(&root_real)
}

pub fn owns_command(cmd: &str, search_dirs: &[PathBuf]) -> bool {
    owns_command_in(&storage::state_dir(), cmd, search_dirs)
}

pub fn owns_path(path: &Path) -> bool {
    owns_path_in(&storage::state_dir(), path)
}

/// The install tree, read-only inside every fence (only when it exists: a
/// `--ro-bind-try` of a missing dir is a no-op, and nothing is created).
pub fn fence_read_only_paths() -> Vec<String> {
    let root = install_root();
    if root.is_dir() {
        vec![root.to_string_lossy().into_owned()]
    } else {
        Vec::new()
    }
}

/// The argv that updates a CLI in place, by registry `id`, for the CLI whose
/// installer cannot: Antigravity's `install.sh` and `install.ps1` stop at
/// "already installed" with exit 0, so running one again changes nothing and
/// reads as success. `agy update` replaces the binary it runs from, and exits
/// non-zero with the reason on stderr when it cannot (1.4.5, 2026-10-30).
const SELF_UPDATE_ARGV: &[(&str, &[&str])] = &[("antigravity", &["update"])];

/// Installers running now, by key: a registry agent id, or `"ollama"` for
/// the Ollama runtime. Two clicks (the setup wizard and Manage CLIs, or a
/// double click) used to start two installers of one CLI side by side,
/// writing the same npm prefix or install script target at once.
static INSTALLS_RUNNING: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Held for the whole run of one install, update or removal
/// ([`begin_install`]); dropping it, however the run ends, lets the next one
/// start. Hand it to [`InstallGuard::run`] with the installer: held in the
/// command's async frame it would be let go when that future is dropped,
/// while the installer on the blocking pool runs on.
#[must_use = "the install lock is released as soon as the guard is dropped"]
pub struct InstallGuard(String);

impl InstallGuard {
    /// Run `work` on the blocking pool with this guard moved in, so the lock
    /// lives exactly as long as `work`.
    pub async fn run<T: Send + 'static>(
        self,
        work: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        app_core::rt::try_blocking("install", move || {
            let held = self;
            let done = work();
            drop(held);
            // Not from a unit test, which has the developer's own state dir.
            if done.is_ok() && !cfg!(test) {
                // What it downloaded is of no use any more. On its own thread:
                // the user's answer does not wait for the deletion.
                std::thread::spawn(crate::services::install_cache::clear);
            }
            done
        })
        .await
    }
}

/// [`begin_install`] then [`InstallGuard::run`]: a refusal comes back before
/// any of `work` runs.
pub async fn run_locked<T: Send + 'static>(
    key: &str,
    label: &str,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    begin_install(key, label)?.run(work).await
}

impl Drop for InstallGuard {
    fn drop(&mut self) {
        let mut running = INSTALLS_RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        running.retain(|k| k != &self.0);
        if running.is_empty() {
            process_lease::release(INSTALLS_LEASE);
        }
    }
}

/// Held (`process_lease`) while this process runs any install, so the other
/// process on this state dir leaves the installers' caches alone.
const INSTALLS_LEASE: &str = "agent-installs";

/// Run `work` while no install runs, here or in another process, and none can
/// start; `None`, without running it, when one does. Keep `work` short: an
/// install that starts meanwhile waits for it.
pub(crate) fn while_no_install_runs<T>(work: impl FnOnce() -> T) -> Option<T> {
    let running = INSTALLS_RUNNING.lock().unwrap_or_else(|e| e.into_inner());
    if !running.is_empty() {
        return None;
    }
    let _free = process_lease::free_to_tear_down(INSTALLS_LEASE)?;
    Some(work())
}

/// Claim the install lock for `key` (an agent id, `"ollama"`), or refuse
/// with "`label` is already being installed" while another install or
/// update of it runs. Keys share one space: the Ollama panel's Vibe install
/// and Manage CLIs' install of `vibe` both take `"vibe"`.
pub fn begin_install(key: &str, label: &str) -> Result<InstallGuard, String> {
    let mut running = INSTALLS_RUNNING.lock().unwrap_or_else(|e| e.into_inner());
    if running.iter().any(|k| k == key) {
        return Err(format!(
            "{label} is already being installed, updated or removed. Wait for that run to finish."
        ));
    }
    if running.is_empty() {
        process_lease::hold(INSTALLS_LEASE);
    }
    running.push(key.to_string());
    Ok(InstallGuard(key.to_string()))
}

/// Run `work` while the caller's install is the only one, and keep another from
/// starting meanwhile; skipped (`false`) when one runs. `work` must be quick:
/// it holds the lock every [`begin_install`] takes.
pub(crate) fn while_alone(work: impl FnOnce()) -> bool {
    let running = INSTALLS_RUNNING.lock().unwrap_or_else(|e| e.into_inner());
    if running.len() > 1 {
        return false;
    }
    work();
    true
}

/// See [`SELF_UPDATE_ARGV`]; `None` means the installer run again is the update.
pub fn self_update_argv(agent_id: &str) -> Option<&'static [&'static str]> {
    SELF_UPDATE_ARGV
        .iter()
        .find(|(id, _)| *id == agent_id)
        .map(|(_, argv)| *argv)
}

/// The oldest `uv` Mistral Vibe's `install.sh` works with: it installs and
/// upgrades `mistral-vibe` with `--python cpython-3.14+gil`, which an older
/// uv cannot fetch (0.5.9: "No download found for request:
/// cpython-3.14-linux-x86_64-gnu"). The script pins uv 0.11.26 (2026-11-07)
/// but installs it only when no `uv` is on PATH at all, so a stale one the
/// user keeps in `~/.local/bin` failed every Update.
const VIBE_MIN_UV: &str = "0.11";

/// A current `uv` into the install home's `~/.local/bin` (`HOME` is the
/// install home; that dir leads the installer's PATH), with Astral's
/// installer. `UV_UNMANAGED_INSTALL` writes no receipt and edits no shell
/// profile, so nothing of the user's uv setup changes.
const FRESH_UV: &str =
    "curl -LsSf https://astral.sh/uv/install.sh | env UV_UNMANAGED_INSTALL=\"$HOME/.local/bin\" sh 2>&1";

/// The shell words that read `uv --version`'s "major minor" into `$1 $2`;
/// nothing when it prints none.
const UV_MAJOR_MINOR: &str = r#"set -- $(uv --version 2>/dev/null | awk '{ if (match($0, /[0-9]+\.[0-9]+/)) { split(substr($0, RSTART, RLENGTH), v, "."); print v[1], v[2]; exit } }'); "#;

/// A shell prefix for `agent_id`'s Unix installer line, or `""`. It runs in
/// the install fence with the installer, so the `uv --version` it asks is the
/// fenced one's, not an unfenced run of whatever sits in the install folder.
/// Only for an installer that needs it. No `uv` at all needs nothing: the
/// installer brings its own.
pub fn installer_prelude(agent_id: &str) -> String {
    if agent_id != "vibe" {
        return String::new();
    }
    uv_prelude(VIBE_MIN_UV, FRESH_UV)
}

/// The fragment of [`installer_prelude`]: when a `uv` is on PATH and reports
/// no version, or one older than `min` (`"<major>.<minor>"`), run `fresh`,
/// and stop when that fails.
fn uv_prelude(min: &str, fresh: &str) -> String {
    let (major, minor) = min.split_once('.').unwrap_or((min, "0"));
    format!(
        "if command -v uv >/dev/null 2>&1; then {UV_MAJOR_MINOR}\
         if [ $# -ne 2 ] || [ \"$1\" -lt {major} ] || {{ [ \"$1\" -eq {major} ] && [ \"$2\" -lt {minor} ]; }}; \
         then {fresh} || exit 1; fi; fi; "
    )
}

/// CLIs, by registry id, whose installer takes any copy on its PATH for its
/// own and then upgrades in the install home, where there is none: Vibe's
/// `install.sh` finds the user's `~/.local/bin/vibe`, runs `uv tool upgrade
/// mistral-vibe` against the install home's `UV_TOOL_DIR` and fails
/// ("`mistral-vibe` is not installed; run `uv tool install`", 2026-11-10).
const INSTALLER_HIDES_HOST_COPY: &[&str] = &["vibe"];

/// Dirs never left off an installer's PATH: without them it has no shell
/// tools at all. A host copy there still reaches the installer.
const SYSTEM_BIN_DIRS: &[&str] = &["/bin", "/sbin", "/usr/bin", "/usr/sbin"];

/// The PATH dirs `agent_id`'s installer runs with: `dirs` minus, for a CLI in
/// [`INSTALLER_HIDES_HOST_COPY`], every dir outside `root` (the install home)
/// that holds `bin`, so the installer installs fresh into the install home
/// instead of upgrading a copy it does not own. Pure over the filesystem.
pub fn installer_path_dirs(agent_id: &str, bin: &str, root: &Path, dirs: Vec<PathBuf>) -> Vec<PathBuf> {
    if !INSTALLER_HIDES_HOST_COPY.contains(&agent_id) {
        return dirs;
    }
    dirs.into_iter()
        .filter(|d| {
            d.starts_with(root)
                || SYSTEM_BIN_DIRS.iter().any(|s| d == Path::new(s))
                || !d.join(bin).is_file()
        })
        .collect()
}

/// The auto-update switch of a CLI, by command basename. Only switches that
/// are documented; a CLI without one simply fails its update on the
/// read-only tree and carries on.
fn autoupdate_off(bin: &str) -> &'static [(&'static str, &'static str)] {
    match bin {
        "claude" => &[("DISABLE_AUTOUPDATER", "1")],
        // Skips both the update check and the V1 → V2 "upgrade major" offer
        // (1.19, 2.1): run in the fence, its installer writes into the agent
        // home, which a restart never runs ahead of the install home.
        "opencode" => &[("OPENCODE_DISABLE_AUTOUPDATE", "1")],
        // It downloads each release into `~/.cache/copilot/pkg`, which is a
        // tmpfs in the fence: "restart to update" then restarted on the old
        // version, every time.
        "copilot" => &[("COPILOT_AUTO_UPDATE", "false")],
        // Its launcher (version 3, 1.4.15–1.4.23; version 4, 1.4.24–1.5.0) forks a background download of
        // the whole ~470 MB binary once its interval has passed, beside itself
        // in a folder the fence keeps read-only. Manage CLIs' Update is the way.
        "muse" => &[("MUSE_NO_AUTO_UPDATE", "1")],
        // Named in the binary (no documentation). Exactly `true`: up to 1.6.1
        // any other value, `1` included, was ignored and a writable copy
        // replaced itself (seen on Linux, 1.6.1, 2026-12-22); 1.6.2 takes `1`
        // and `on` too (1.6.4 logs `1` and `true` as disabled).
        "agy" => &[("AGY_CLI_DISABLE_AUTO_UPDATE", "true")],
        // A start that finds a newer release in its cache opens on "A new Vibe
        // release is available" with "Update now" selected, ahead of `--resume`
        // too: a prompt sent into the tab lands in that dialog (3.1.5, 3.2.0).
        // Its `enable_update_checks` setting; the dialog reads the copy the last
        // session left in `ui_startup_config.json`, so it holds from the second
        // start with the variable on.
        "vibe" => &[("VIBE_ENABLE_UPDATE_CHECKS", "false")],
        _ => &[],
    }
}

/// The CLIs whose auto-update switch an unfenced spawn gets too (Windows,
/// the root console's Host session), where nothing keeps the install
/// read-only: agy replaces its own binary there, behind Manage CLIs' back.
const UNFENCED_AUTOUPDATE_OFF: &[&str] = &["agy"];

/// The auto-update switch of a CLI that has one only as an argument, by
/// command basename: the flag, and the oldest build it was read in, which also
/// names how that CLI's installed build is read.
///
/// Cursor: the hidden top-level `--disable-auto-update` skips the background
/// update its session starts two seconds in (read out of 2026.09.28 and
/// 2026.11.11; there is no environment variable). Without it, a fenced Cursor
/// downloads every new build into the agent home's `~/.local/share/cursor-agent`
/// and can never link it in, as `~/.local/bin` is read-only there.
const AUTOUPDATE_OFF_ARGS: &[(&str, &str, &str)] = &[("cursor-agent", "--disable-auto-update", "2026.09.28")];

/// The argument switch of [`AUTOUPDATE_OFF_ARGS`] for `cmd`, when the build
/// `version` (read from the resolved executable) is one it was read in. An
/// unread or older build gets nothing: the flag is hidden, and a build that
/// does not know it would refuse to start.
fn autoupdate_off_arg(cmd: &str, version: Option<&str>) -> Option<&'static str> {
    let bin = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd);
    let bin = bin.strip_suffix(".exe").unwrap_or(bin);
    let (_, flag, since) = AUTOUPDATE_OFF_ARGS.iter().find(|(b, _, _)| *b == bin)?;
    let version = version?;
    (crate::services::agent_versions::version_cmp(version, since) != std::cmp::Ordering::Less).then_some(*flag)
}

/// [`apply_fence_env`]'s twin for a CLI whose only switch is an argument
/// ([`AUTOUPDATE_OFF_ARGS`]): put it first in a session's `args`. `exe` is the
/// executable `cmd` resolves to, whose `versions/<build>/` folder names the
/// installed build. A subcommand (`cursor-agent login`) is left alone — the
/// first argument names it — and so is an argv that already carries the flag.
pub fn apply_fence_args(cmd: &str, exe: Option<&Path>, args: &mut Vec<String>) {
    if crate::services::agent_fence::runs_subcommand(args) {
        return;
    }
    let version = exe.and_then(crate::services::agent_latest::installed_build);
    let Some(flag) = autoupdate_off_arg(cmd, version.as_deref()) else {
        return;
    };
    if !args.iter().any(|a| a == flag) {
        args.insert(0, flag.to_string());
    }
}

/// Switch off the self-updater of a CLI for a fenced spawn: its install is
/// read-only in every fence, whether Tabtivity or the host installed it (a
/// payload one scope's agent could rewrite would run in every other scope
/// and the user's own shell next). Updates go through Manage CLIs. A value
/// the user set wins.
pub fn apply_fence_env(cmd: &str, env: &mut std::collections::HashMap<String, String>) {
    for (k, v) in autoupdate_off(command_stem(cmd)) {
        env.entry((*k).to_string()).or_insert_with(|| (*v).to_string());
    }
    if command_stem(cmd) == "sweagent" && swe_agent_installed(&storage::state_dir()) {
        // macOS has set `HOME` to the agent home by now; the Linux fence binds
        // that home over the user's own path.
        let home = env.get("HOME").map(PathBuf::from).unwrap_or_else(crate::paths::home_dir);
        let dir = SWE_TRAJECTORIES.iter().fold(home, |p, seg| p.join(seg));
        env.entry("SWE_AGENT_TRAJECTORY_DIR".to_string())
            .or_insert_with(|| dir.to_string_lossy().into_owned());
    }
}

/// SWE-agent's trajectory folder in the agent home. Its own default is beside
/// its clone (`sweagent/__init__.py`), which every fence keeps read-only.
const SWE_TRAJECTORIES: &[&str] = &[".sweagent", "trajectories"];

/// Whether the app's own SWE-agent is installed: only then does a home get the
/// folder and a spawn the variable.
fn swe_agent_installed(state_dir: &Path) -> bool {
    install_root_in(state_dir).join(".local").join("bin").join("sweagent").symlink_metadata().is_ok()
}

/// The folders a CLI needs in the agent `home` before it starts: SWE-agent
/// refuses to import when its trajectory folder is missing. The home is the
/// agent's to write, so nothing is created through a link it left there.
pub(crate) fn create_cli_home_dirs(state_dir: &Path, home: &Path) {
    if !swe_agent_installed(state_dir) {
        return;
    }
    let mut dir = home.to_path_buf();
    for segment in SWE_TRAJECTORIES {
        dir.push(segment);
        match dir.symlink_metadata() {
            Ok(found) if found.is_dir() => {}
            Err(_) if std::fs::create_dir(&dir).is_ok() => {}
            _ => return,
        }
    }
}

/// [`apply_fence_env`] for an unfenced spawn: only the CLIs in
/// [`UNFENCED_AUTOUPDATE_OFF`]. A value the user set wins.
pub fn apply_unfenced_env(cmd: &str, env: &mut std::collections::HashMap<String, String>) {
    if UNFENCED_AUTOUPDATE_OFF.contains(&command_stem(cmd)) {
        apply_fence_env(cmd, env);
    }
}

/// A command's basename without `.exe`.
fn command_stem(cmd: &str) -> &str {
    let bin = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd);
    bin.strip_suffix(".exe").unwrap_or(bin)
}

/// Startup: adopt what an older Tabtivity kept for the Claude login — the
/// stable-inode mirror at `agent-creds/claude/.credentials.json` — into the
/// per-CLI store, once, so every tab stays signed in across the upgrade. The
/// old dir is removed afterwards.
pub fn migrate_legacy_stores() {
    migrate_legacy_stores_in(&storage::state_dir());
}

pub(crate) fn migrate_legacy_stores_in(state_dir: &Path) {
    let old = state_dir.join("agent-creds").join("claude").join(".credentials.json");
    if !old.is_file() {
        return;
    }
    let path = crate::services::agent_auth::file(".claude/.credentials.json");
    let store = crate::services::agent_auth::store_path_in(state_dir, "claude", &path);
    if !store.exists() {
        if let Some(parent) = store.parent() {
            let _ = crate::services::agent_home::create_private_dir(parent);
        }
        if std::fs::rename(&old, &store).is_err() && std::fs::copy(&old, &store).is_err() {
            return;
        }
    }
    let _ = std::fs::remove_dir_all(state_dir.join("agent-creds"));
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_second_install_of_one_key_is_refused_until_the_first_ends() {
        // Keys unique to this test: the lock is process-wide.
        let first = super::begin_install("test-lock-a", "Lock A").unwrap();
        let err = super::begin_install("test-lock-a", "Lock A").err().unwrap();
        assert!(err.contains("Lock A is already being installed, updated or removed"), "{err}");
        // Another key is not held up.
        let other = super::begin_install("test-lock-b", "Lock B").unwrap();
        // Nor does either count as the only one.
        assert!(!super::while_alone(|| panic!("two installs run")));
        drop(first);
        let again = super::begin_install("test-lock-a", "Lock A").unwrap();
        drop((again, other));
        // A run that ends in a panic still lets go.
        let _ = std::panic::catch_unwind(|| {
            let _held = super::begin_install("test-lock-a", "Lock A").unwrap();
            panic!("installer crashed");
        });
        assert!(super::begin_install("test-lock-a", "Lock A").is_ok());
    }

    #[tokio::test]
    async fn an_already_installed_early_return_lets_go_of_the_lock() {
        let out = super::run_locked("test-lock-early", "Early", || Ok("Early is already installed.")).await;
        assert_eq!(out.as_deref(), Ok("Early is already installed."));
        assert!(super::begin_install("test-lock-early", "Early").is_ok());
        // The async-side early return (`install_agent`'s, before `run`) too.
        async fn command(installed: bool) -> Result<&'static str, String> {
            let running = super::begin_install("test-lock-early", "Early")?;
            if installed {
                return Ok("Early is already installed.");
            }
            running.run(|| Ok("installed")).await
        }
        assert_eq!(command(true).await.as_deref(), Ok("Early is already installed."));
        assert!(super::begin_install("test-lock-early", "Early").is_ok());
        // A failed run lets go as well.
        assert!(super::run_locked("test-lock-early", "Early", || Err::<(), _>("boom".into())).await.is_err());
        assert!(super::begin_install("test-lock-early", "Early").is_ok());
    }

    #[tokio::test]
    async fn the_lock_outlives_a_dropped_command_while_the_installer_runs() {
        use std::future::Future;
        let (go, wait) = std::sync::mpsc::channel::<()>();
        let (started, has_started) = std::sync::mpsc::channel::<()>();
        let mut command = Box::pin(super::run_locked("test-lock-drop", "Drop", move || {
            started.send(()).unwrap();
            wait.recv().unwrap();
            Ok(())
        }));
        // Poll once so the installer starts on the blocking pool, then drop the
        // command's future the way a cancelled invoke would.
        let waker = std::task::Waker::noop();
        assert!(command.as_mut().poll(&mut std::task::Context::from_waker(waker)).is_pending());
        has_started.recv().unwrap();
        drop(command);
        let refused = super::begin_install("test-lock-drop", "Drop").err().unwrap();
        assert!(refused.contains("Drop is already being installed"), "{refused}");
        // Once the installer ends, the lock is free again.
        go.send(()).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            if super::begin_install("test-lock-drop", "Drop").is_ok() {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "lock never released");
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }

    #[test]
    fn only_a_cli_whose_installer_cannot_update_has_a_self_update_argv() {
        assert_eq!(super::self_update_argv("antigravity"), Some(&["update"][..]));
        assert_eq!(super::self_update_argv("claude"), None);
    }

    /// What `sh` prints running `prelude` then `echo installer`, with a fake
    /// `uv` (when given) that prints `uv_says` as the only program on PATH
    /// besides the system's. `FRESH` stands for the real uv installer.
    #[cfg(unix)]
    fn run_uv_prelude(uv_says: Option<&str>) -> String {
        let dir = tempfile::tempdir().unwrap();
        if let Some(says) = uv_says {
            let uv = dir.path().join("uv");
            std::fs::write(&uv, format!("#!/bin/sh\necho '{says}'\n")).unwrap();
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&uv, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let line = format!("{}echo installer", super::uv_prelude(super::VIBE_MIN_UV, "echo FRESH"));
        let path = format!("{}:/usr/bin:/bin", dir.path().display());
        let out = std::process::Command::new("/bin/sh")
            .args(["-c", &line])
            .env("PATH", path)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).replace('\n', " ").trim().to_string()
    }

    #[cfg(unix)]
    #[test]
    fn vibe_gets_a_fresh_uv_only_when_the_one_on_path_is_stale() {
        // The reported failure: the user's uv 0.5.9 cannot fetch CPython 3.14.
        assert_eq!(run_uv_prelude(Some("uv 0.5.9 (abc 2024-12-01)")), "FRESH installer");
        assert_eq!(run_uv_prelude(Some("uv 0.10.4")), "FRESH installer");
        // One that prints no version is as good as stale.
        assert_eq!(run_uv_prelude(Some("not a version")), "FRESH installer");
        assert_eq!(run_uv_prelude(Some("uv 0.11.0 (abc 2026-11-07)")), "installer");
        assert_eq!(run_uv_prelude(Some("uv 0.12.1")), "installer");
        assert_eq!(run_uv_prelude(Some("uv 1.0.0")), "installer");
        // No uv at all: Vibe's installer brings its own pinned one.
        assert_eq!(run_uv_prelude(None), "installer");
    }

    #[test]
    fn only_vibe_has_a_uv_prelude_and_it_stops_the_line_when_the_fresh_uv_fails() {
        assert_eq!(super::installer_prelude("claude"), "");
        let vibe = super::installer_prelude("vibe");
        assert!(vibe.contains(super::FRESH_UV) && vibe.contains("|| exit 1"), "{vibe}");
        // The fresh uv writes only into the install home and edits no profile.
        assert!(super::FRESH_UV.contains("UV_UNMANAGED_INSTALL=\"$HOME/.local/bin\""));
    }

    use super::*;

    #[test]
    fn vibe_installer_does_not_see_the_host_copy_on_path() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("install");
        let own = root.join(".local").join("bin");
        let host = tmp.path().join("home").join(".local").join("bin");
        let other = tmp.path().join("other");
        for d in [&own, &host, &other] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(own.join("vibe"), "").unwrap();
        std::fs::write(host.join("vibe"), "").unwrap();
        std::fs::write(other.join("uv"), "").unwrap();
        let dirs = vec![own.clone(), host.clone(), other.clone(), PathBuf::from("/usr/bin")];
        // The reported failure: the host `~/.local/bin/vibe` made the installer
        // upgrade a tool the install home never had. Its own copy stays.
        assert_eq!(
            installer_path_dirs("vibe", "vibe", &root, dirs.clone()),
            vec![own.clone(), other.clone(), PathBuf::from("/usr/bin")]
        );
        // Every other CLI keeps the PATH as it is.
        assert_eq!(installer_path_dirs("claude", "vibe", &root, dirs.clone()), dirs);
    }

    #[test]
    fn swe_agents_trajectory_folder_is_made_in_the_home_only_when_it_is_installed() {
        let tmp = tempfile::tempdir().unwrap();
        let (state, home) = (tmp.path().join("state"), tmp.path().join("home"));
        std::fs::create_dir_all(&home).unwrap();
        let folder = home.join(".sweagent").join("trajectories");
        super::create_cli_home_dirs(&state, &home);
        assert!(!folder.exists());
        let bin = super::install_root_in(&state).join(".local").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("sweagent"), "").unwrap();
        super::create_cli_home_dirs(&state, &home);
        super::create_cli_home_dirs(&state, &home);
        assert!(folder.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn no_folder_is_made_through_a_link_the_agent_left() {
        let tmp = tempfile::tempdir().unwrap();
        let (state, home, outside) = (tmp.path().join("state"), tmp.path().join("home"), tmp.path().join("outside"));
        let bin = super::install_root_in(&state).join(".local").join("bin");
        for dir in [&home, &outside, &bin] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(bin.join("sweagent"), "").unwrap();
        std::os::unix::fs::symlink(&outside, home.join(".sweagent")).unwrap();
        super::create_cli_home_dirs(&state, &home);
        assert!(!outside.join("trajectories").exists());
    }

    #[test]
    fn install_env_points_every_prefix_into_the_install_home() {
        let env = install_env_in(Path::new("/s"));
        let get = |k: &str| env.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone()).unwrap();
        // Compared as paths: on Windows the joins mix `\` and `/`.
        assert_eq!(Path::new(&get("HOME")), Path::new("/s/agents/install"));
        assert_eq!(Path::new(&get("NPM_CONFIG_PREFIX")), Path::new("/s/agents/install/npm"));
        assert_eq!(Path::new(&get("UV_TOOL_BIN_DIR")), Path::new("/s/agents/install/.local/bin"));
        assert!(bin_dirs_in(Path::new("/s")).contains(&PathBuf::from("/s/agents/install/npm/bin")));
    }

    /// A remote host's agent folder puts these dirs first on PATH
    /// (`remote_agents::home_prelude`); each must be a launcher dir the local
    /// install tree knows too, or the two lists name different places.
    #[test]
    fn the_remote_launcher_dirs_are_a_subset_of_the_local_ones() {
        let state = Path::new("/s");
        let root = install_root_in(state);
        let local = bin_dirs_for(false, state);
        for rel in crate::services::remote_agents::LAUNCHER_DIRS {
            let dir = rel.split('/').fold(root.clone(), |p, seg| p.join(seg));
            assert!(local.contains(&dir), "{rel} is not a local launcher dir");
        }
    }

    #[test]
    fn the_windows_installer_env_also_moves_the_profile_and_appdata() {
        let state = Path::new("/s");
        let root = install_root_in(state);
        let get = |env: &[(String, String)], k: &str| env.iter().find(|(key, _)| key == k).map(|(_, v)| PathBuf::from(v));
        let unix = install_env_for(false, state);
        let win = install_env_for(true, state);
        assert_eq!(get(&unix, "USERPROFILE"), None);
        assert_eq!(get(&unix, "APPDATA"), None);
        assert_eq!(get(&win, "USERPROFILE"), Some(root.clone()));
        assert_eq!(get(&win, "APPDATA"), Some(root.join("AppData").join("Roaming")));
        assert_eq!(get(&unix, "LOCALAPPDATA"), None);
        assert_eq!(get(&win, "LOCALAPPDATA"), Some(root.join("AppData").join("Local")));
        // Everything Unix sets, Windows sets the same way.
        for (k, v) in &unix {
            assert_eq!(get(&win, k), Some(PathBuf::from(v)), "{k}");
        }
        // Every variable points into the install home (or is a switch).
        for (k, v) in &win {
            let switch = k == "PIP_USER" || super::WINDOWS_SWITCHES.iter().any(|(s, _)| s == k);
            assert!(switch || Path::new(v).starts_with(&root), "{k}={v}");
        }
        // The vendors' switches go to Windows runs alone.
        for (k, v) in super::WINDOWS_SWITCHES {
            assert!(win.contains(&(k.to_string(), v.to_string())), "{k}");
            assert!(!unix.iter().any(|(key, _)| key == k), "{k}");
        }
        // npm's Windows launchers sit in the prefix root; Unix has no such dir.
        assert!(bin_dirs_for(true, state).contains(&root.join("npm")));
        assert!(!bin_dirs_for(false, state).contains(&root.join("npm")));
        assert!(bin_dirs_for(true, state).contains(&root.join(".local").join("bin")));
        // The `LOCALAPPDATA` installers' launchers come onto PATH from there.
        let local = root.join("AppData").join("Local");
        for dir in [
            local.join("agy").join("bin"),
            local.join("Programs").join("OpenAI").join("Codex").join("bin"),
            local.join("cursor-agent"),
            local.join("Programs").join("muse"),
            root.join(".qoder").join("bin").join("qodercli"),
        ] {
            assert!(bin_dirs_for(true, state).contains(&dir), "{}", dir.display());
            assert!(!bin_dirs_for(false, state).contains(&dir), "{}", dir.display());
        }
    }

    #[test]
    fn a_fenced_spawn_switches_off_the_self_updaters_but_keeps_the_users_value() {
        let mut env = std::collections::HashMap::new();
        apply_fence_env("/s/agents/install/.opencode/bin/opencode", &mut env);
        assert_eq!(env.get("OPENCODE_DISABLE_AUTOUPDATE").map(String::as_str), Some("1"));
        let mut env = std::collections::HashMap::from([("DISABLE_AUTOUPDATER".to_string(), "0".to_string())]);
        apply_fence_env("claude.exe", &mut env);
        assert_eq!(env.get("DISABLE_AUTOUPDATER").map(String::as_str), Some("0"));
        let mut env = std::collections::HashMap::new();
        apply_fence_env("/s/agents/install/npm/bin/copilot", &mut env);
        assert_eq!(env.get("COPILOT_AUTO_UPDATE").map(String::as_str), Some("false"));
        let mut env = std::collections::HashMap::new();
        apply_fence_env("/s/agents/install/.local/bin/muse", &mut env);
        assert_eq!(env.get("MUSE_NO_AUTO_UPDATE").map(String::as_str), Some("1"));
        let mut env = std::collections::HashMap::new();
        apply_fence_env("/s/agents/install/.local/bin/vibe", &mut env);
        assert_eq!(env.get("VIBE_ENABLE_UPDATE_CHECKS").map(String::as_str), Some("false"));
        let mut env = std::collections::HashMap::new();
        apply_fence_env("codex", &mut env);
        assert!(env.is_empty());
        let mut env = std::collections::HashMap::new();
        apply_fence_env("/s/agents/install/AppData/Local/agy/bin/agy.exe", &mut env);
        assert_eq!(env.get("AGY_CLI_DISABLE_AUTO_UPDATE").map(String::as_str), Some("true"));
    }

    #[test]
    fn an_unfenced_spawn_switches_off_only_agys_updater() {
        let mut env = std::collections::HashMap::new();
        apply_unfenced_env(r"C:\s\agents\install\AppData\Local\agy\bin\agy.exe", &mut env);
        assert_eq!(env.get("AGY_CLI_DISABLE_AUTO_UPDATE").map(String::as_str), Some("true"));
        let mut env = std::collections::HashMap::from([("AGY_CLI_DISABLE_AUTO_UPDATE".to_string(), "0".to_string())]);
        apply_unfenced_env("agy", &mut env);
        assert_eq!(env.get("AGY_CLI_DISABLE_AUTO_UPDATE").map(String::as_str), Some("0"));
        for cmd in ["claude.exe", "opencode", "copilot", "muse", "codex"] {
            let mut env = std::collections::HashMap::new();
            apply_unfenced_env(cmd, &mut env);
            assert!(env.is_empty(), "{cmd}");
        }
    }

    #[test]
    fn cursors_updater_is_switched_off_only_on_a_build_known_to_take_the_flag() {
        let flag = Some("--disable-auto-update");
        assert_eq!(autoupdate_off_arg("cursor-agent", Some("2026.09.28-64d2043")), flag);
        assert_eq!(autoupdate_off_arg("/home/u/.local/bin/cursor-agent", Some("2026.11.11-b912975")), flag);
        assert_eq!(autoupdate_off_arg("cursor-agent.exe", Some("2027.01.02-abc")), flag);
        // Older or unread: the flag is hidden, and a build without it refuses to start.
        assert_eq!(autoupdate_off_arg("cursor-agent", Some("2026.09.23-86fc751")), None);
        assert_eq!(autoupdate_off_arg("cursor-agent", None), None);
        assert_eq!(autoupdate_off_arg("claude", Some("2026.10.01")), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_fenced_cursor_session_gets_the_flag_first_and_a_subcommand_does_not() {
        let tmp = tempfile::tempdir().unwrap();
        let build = tmp.path().join("cursor-agent").join("versions").join("2026.11.11-b912975");
        std::fs::create_dir_all(&build).unwrap();
        std::fs::write(build.join("cursor-agent"), "").unwrap();
        let link = tmp.path().join("cursor-agent-link");
        std::os::unix::fs::symlink(build.join("cursor-agent"), &link).unwrap();
        let run = |args: &[&str]| {
            let mut args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
            apply_fence_args("cursor-agent", Some(&link), &mut args);
            args
        };
        assert_eq!(run(&[]), ["--disable-auto-update"]);
        assert_eq!(run(&["--continue"]), ["--disable-auto-update", "--continue"]);
        assert_eq!(run(&["-p", "hello"]), ["--disable-auto-update", "-p", "hello"]);
        assert_eq!(run(&["--disable-auto-update", "-p", "x"]), ["--disable-auto-update", "-p", "x"]);
        assert_eq!(run(&["login"]), ["login"]);
        // An executable outside a `versions/` folder: build unread, nothing added.
        let mut args = vec!["--continue".to_string()];
        apply_fence_args("cursor-agent", Some(tmp.path()), &mut args);
        assert_eq!(args, ["--continue"]);
    }

    #[test]
    fn a_command_is_owned_only_when_it_resolves_inside_the_install_tree() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path();
        let owned_bin = install_root_in(state).join(".local").join("bin");
        let host_bin = tmp.path().join("host-bin");
        std::fs::create_dir_all(&owned_bin).unwrap();
        std::fs::create_dir_all(&host_bin).unwrap();
        std::fs::write(owned_bin.join("claude"), "").unwrap();
        std::fs::write(host_bin.join("codex"), "").unwrap();
        let dirs = vec![host_bin.clone(), owned_bin.clone()];
        assert!(owns_command_in(state, "claude", &dirs));
        assert!(!owns_command_in(state, "codex", &dirs));
        assert!(!owns_command_in(state, "missing", &dirs));
        assert!(owns_command_in(state, &owned_bin.join("claude").to_string_lossy(), &[]));
        // A resolved path (the npm uninstall picks its prefix by this).
        assert!(owns_path_in(state, &owned_bin.join("claude")));
        assert!(!owns_path_in(state, &host_bin.join("codex")));
    }

    #[test]
    fn the_old_claude_mirror_moves_into_the_store_once() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path();
        let old_dir = state.join("agent-creds").join("claude");
        std::fs::create_dir_all(&old_dir).unwrap();
        std::fs::write(old_dir.join(".credentials.json"), "{\"claudeAiOauth\":{}}").unwrap();
        migrate_legacy_stores_in(state);
        let store = crate::services::agent_auth::store_path_in(
            state,
            "claude",
            &crate::services::agent_auth::file(".claude/.credentials.json"),
        );
        assert_eq!(std::fs::read_to_string(&store).unwrap(), "{\"claudeAiOauth\":{}}");
        assert!(!state.join("agent-creds").exists());
        migrate_legacy_stores_in(state);
        assert!(store.is_file());
    }
}
