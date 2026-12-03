use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OsKind {
    Windows,
    Macos,
    Unix,
}

impl OsKind {
    pub fn current() -> Self {
        if cfg!(target_os = "windows") {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::Macos
        } else {
            Self::Unix
        }
    }
}

/// The PATH-lookup executable for `os`: `where` on Windows, `which` elsewhere.
/// `which` does not exist on Windows, so any detection that hardcodes it reports
/// every Windows install as missing.
pub fn path_finder(os: OsKind) -> &'static str {
    match os {
        OsKind::Windows => "where",
        OsKind::Macos | OsKind::Unix => "which",
    }
}

/// Build a [`std::process::Command`] for `bin` that never flashes a console
/// window on Windows. Console tools (TeX engines, `bibtex`, `synctex`, `where`)
/// are GUI-less subprocesses we only read output from; without `CREATE_NO_WINDOW`
/// each invocation pops a transient console window, and a single TeX compile
/// spawns several. No-op on non-Windows targets.
///
/// One of Tabtivity's own helpers ([`TRUSTED_HELPERS`]) is taken from the
/// root-owned system directories first — see [`helper_program`].
pub fn command_no_window(bin: impl AsRef<OsStr>) -> Command {
    let bin = bin.as_ref();
    let path = effective_path();
    let mut cmd = match helper_program(bin) {
        Some(program) => Command::new(program),
        None => command_on_path(bin, path.as_deref()),
    };
    if let Some(path) = path {
        cmd.env("PATH", path);
    }
    hide_command_window(&mut cmd);
    cmd
}

/// `Command::new(bin)` for a bare name the child will look up on `path`,
/// with the lookup done here (Unix). The standard library spawns through
/// `posix_spawn` only when it has nothing to do in the child, and a bare name
/// paired with a changed `PATH` is something: it must search the child's
/// `PATH`, so it falls back to `fork`. A `fork` of this process copies its
/// page tables under the address-space lock while every other thread waits on
/// that lock for its next page fault — measured on a 6 GB process, twelve
/// spawns took 7 s and stalled another thread for 1–2 s at a time; the same
/// twelve by absolute path took 15 ms. The Machines menu's sweep spawns
/// several per host, which froze the window for half a minute.
///
/// The child still sees `bin` as its `argv[0]`. A `PATH` with a relative
/// entry keeps the bare name: that lookup depends on the child's directory.
pub(crate) fn command_on_path(bin: &OsStr, path: Option<&OsStr>) -> Command {
    #[cfg(unix)]
    if let Some(program) = path.and_then(|path| program_on_path(bin, path)) {
        use std::os::unix::process::CommandExt;
        let mut cmd = Command::new(program);
        cmd.arg0(bin);
        return cmd;
    }
    let _ = path;
    Command::new(bin)
}

/// The file `execvp` would run for the bare name `bin` on `path`: the first
/// executable regular file. `None` for a name with a separator, an empty
/// name, a miss, or a `path` with any relative entry.
#[cfg(unix)]
fn program_on_path(bin: &OsStr, path: &OsStr) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    if bin.is_empty() || bin.as_encoded_bytes().contains(&b'/') {
        return None;
    }
    let dirs: Vec<PathBuf> = std::env::split_paths(path).collect();
    if dirs.iter().any(|dir| !dir.is_absolute()) {
        return None;
    }
    dirs.into_iter().map(|dir| dir.join(bin)).find(|candidate| {
        fs::metadata(candidate).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    })
}

pub(crate) fn hide_command_window(_cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW (winbase.h): don't allocate a console for the child.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        _cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

/// True when `bin` resolves on Tabtivity's effective PATH on the current OS.
/// Windows lookup expands PATHEXT and all platforms include supplemental
/// per-user/package-manager directories.
pub fn binary_on_path(bin: &str) -> bool {
    resolve_executable(bin).is_some()
}

/// Tabtivity's own security-relevant helpers: they run with its full authority
/// in project folders and against remote hosts, often in the background. By
/// bare name they would resolve through [`effective_path`], which puts
/// user-writable dirs (`~/.local/bin`, …) first — a planted `~/.local/bin/git`
/// would then run at the next file-tree poll (#861). The last three are
/// Windows' own shells and ACL tool, which Tabtivity runs its one-liners
/// through (agent installers, junctions, `services::private_file`); Unix has
/// no root-owned copy of them, so nothing changes there.
const TRUSTED_HELPERS: &[&str] =
    &["git", "tmux", "ssh", "scp", "sftp", "rsync", "cmd", "powershell", "icacls"];

/// Directories only root can add a program to on a sane Unix install. Each
/// hit is still checked with [`root_owned_file`]. The last two are NixOS's,
/// where `/usr/bin` holds only `env`: its setuid wrappers (`pkexec` works only
/// from there, the store copy has no setuid bit, so the wrappers come first)
/// and the system profile. Both change only through a root `nixos-rebuild`;
/// `~/.nix-profile` and `/etc/profiles/per-user` are the user's choice and
/// stay out.
#[cfg(unix)]
const SYSTEM_BIN_DIRS: &[&str] = &[
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/run/wrappers/bin",
    "/run/current-system/sw/bin",
];

/// Where an administrator-installed copy of a helper lives on Windows, in
/// lookup order: Git for Windows' launcher and tool dirs, the in-box OpenSSH,
/// Windows PowerShell, System32. Each hit is still checked with
/// `services::private_file::admin_locked`, so a variable pointing somewhere
/// the user can write only ever costs the lookup. Pure over the two values.
#[cfg(any(windows, test))]
fn windows_system_bin_dirs(program_files: Option<&OsStr>, system_root: Option<&OsStr>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(pf) = program_files.filter(|p| !p.is_empty()) {
        let git = Path::new(pf).join("Git");
        dirs.push(git.join("cmd"));
        dirs.push(git.join("bin"));
    }
    if let Some(root) = system_root.filter(|r| !r.is_empty()) {
        let system32 = Path::new(root).join("System32");
        dirs.push(system32.join("OpenSSH"));
        dirs.push(system32.join("WindowsPowerShell").join("v1.0"));
        dirs.push(system32);
    }
    dirs
}

/// The first `dir/bin` in `dirs` that `trusted` accepts. Pure over `trusted`.
fn first_trusted_in(
    dirs: &[PathBuf],
    bin: &str,
    trusted: &impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    if bin.is_empty() || bin.contains('/') || bin.contains('\\') {
        return None;
    }
    dirs.iter().map(|dir| dir.join(bin)).find(|cand| trusted(cand))
}

/// An executable only root can have put there or changed: after resolving
/// links, the file and its directory are root-owned and neither is group- or
/// world-writable. (A Homebrew `/usr/local/bin` owned by the user fails this.)
#[cfg(unix)]
fn root_owned_file(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(real) = path.canonicalize() else {
        return false;
    };
    let locked = |p: &Path| {
        std::fs::metadata(p).is_ok_and(|m| m.uid() == 0 && m.mode() & 0o022 == 0)
    };
    std::fs::metadata(&real).is_ok_and(|m| m.is_file() && m.mode() & 0o111 != 0)
        && locked(&real)
        && real.parent().is_some_and(locked)
}

/// `bin` from the root-owned system directories only — never from `PATH` or a
/// per-user directory. `None` when there is no such copy. On Windows the
/// directories are [`windows_system_bin_dirs`], the file is `<bin>.exe`, and
/// "root-owned" means owned by Administrators/SYSTEM/TrustedInstaller with no
/// one else allowed to write it or its folder; a descriptor that cannot be
/// read is `None`, never trusted. The agent fence takes `bwrap` from here and
/// fails closed without it.
pub fn system_executable(bin: &str) -> Option<PathBuf> {
    #[cfg(unix)]
    {
        let dirs: Vec<PathBuf> = SYSTEM_BIN_DIRS.iter().map(PathBuf::from).collect();
        first_trusted_in(&dirs, bin, &root_owned_file)
    }
    #[cfg(windows)]
    {
        if bin.is_empty() {
            return None;
        }
        let dirs = windows_system_bin_dirs(
            std::env::var_os("ProgramFiles").as_deref(),
            std::env::var_os("SystemRoot").as_deref(),
        );
        first_trusted_in(&dirs, &format!("{bin}.exe"), &crate::services::private_file::admin_locked)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = bin;
        None
    }
}

/// `[pkexec, program]` for an elevated spawn, both from [`system_executable`]:
/// pkexec looks a bare name up on the caller's `PATH`, so a planted
/// `~/.local/bin/kill` would run as root once polkit approved. `Err` is the
/// name of the one that has no root-owned copy.
#[cfg(target_os = "linux")]
pub fn pkexec_argv(program: &str) -> Result<[PathBuf; 2], String> {
    elevated_argv(program, system_executable)
}

/// [`pkexec_argv`] over a resolver. Never answers a bare name.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn elevated_argv(program: &str, resolve: impl Fn(&str) -> Option<PathBuf>) -> Result<[PathBuf; 2], String> {
    let pkexec = resolve("pkexec").ok_or_else(|| "pkexec".to_string())?;
    let program_path = resolve(program).ok_or_else(|| program.to_string())?;
    Ok([pkexec, program_path])
}

/// The program to spawn for one of Tabtivity's own helpers ([`TRUSTED_HELPERS`]):
/// its root-owned system copy when there is one. `None` for any other name,
/// and for a helper the system lacks (Homebrew's tmux, a per-user Git for
/// Windows), which then resolves on the effective `PATH` as before.
pub fn helper_program(bin: &OsStr) -> Option<PathBuf> {
    let name = bin.to_str()?;
    if !TRUSTED_HELPERS.contains(&name) {
        return None;
    }
    system_executable(name)
}

/// True when a failed `rename` failed only because source and destination sit
/// on different filesystems or volumes — the one failure a copy-then-delete
/// fallback is the right answer to. Anything else (a file held open on Windows,
/// a permission refusal, a TCC-protected folder on macOS) must surface: a copy
/// would either fail the same way halfway through or succeed and then leave the
/// source behind, i.e. a duplicate the user never asked for.
///
/// `ErrorKind::CrossesDevices` maps both `EXDEV` and `ERROR_NOT_SAME_DEVICE`.
/// The raw-code arms are a belt-and-braces fallback and are deliberately
/// cfg-gated per OS family: raw 17 is `ERROR_NOT_SAME_DEVICE` on Windows but
/// `EEXIST` on Linux and macOS, so comparing it across OSes would turn "the
/// destination already exists" into a silent copy over it.
pub fn is_cross_device(e: &std::io::Error) -> bool {
    if e.kind() == std::io::ErrorKind::CrossesDevices {
        return true;
    }
    #[cfg(unix)]
    {
        // EXDEV is 18 on Linux and macOS alike.
        e.raw_os_error() == Some(18)
    }
    #[cfg(windows)]
    {
        // ERROR_NOT_SAME_DEVICE.
        e.raw_os_error() == Some(17)
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

/// Standard directories macOS package managers (Homebrew, MacTeX) install CLI
/// tools into but which a Finder/Dock-launched GUI app's inherited PATH omits —
/// so a tool can be installed yet unreachable by bare name. The macOS analogue of
/// the per-user dirs in [`launch_search_dirs`].
const MACOS_EXTRA_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/opt/local/bin",
    "/opt/local/sbin",
    "/Library/TeX/texbin",
];

/// Where Ollama.app (ollama.com's `install.sh`, the download, Homebrew's
/// cask) keeps the `ollama` CLI on macOS.
pub const MACOS_OLLAMA_CLI_DIR: &str = "/Applications/Ollama.app/Contents/Resources";

fn supplemental_path_dirs_for(
    os: OsKind,
    home: &Path,
    local_app_data: Option<&OsStr>,
    app_data: Option<&OsStr>,
    program_files: Option<&OsStr>,
) -> Vec<PathBuf> {
    let mut dirs = vec![
        home.join(".local").join("bin"),
        home.join(".cargo").join("bin"),
        home.join(".opencode").join("bin"),
        // OpenClaw's installer puts only its `openclaw` wrapper here (the
        // private Node it bundles lives under `tools/`), so nothing is shadowed.
        home.join(".openclaw").join("bin"),
    ];
    match os {
        OsKind::Macos => {
            dirs.extend(MACOS_EXTRA_DIRS.iter().map(PathBuf::from));
            // Container CLIs a Finder-launched app cannot see: Docker Desktop's
            // per-user install (no admin rights, nothing in /usr/local/bin),
            // OrbStack's, and the CLI inside Docker.app itself. Mac-only on
            // purpose — the common list above is prepended on Linux too, where an
            // extra dir would change which binary wins.
            dirs.push(home.join(".docker").join("bin"));
            dirs.push(home.join(".orbstack").join("bin"));
            dirs.push(PathBuf::from(
                "/Applications/Docker.app/Contents/Resources/bin",
            ));
            // Ollama's own `install.sh` on macOS puts Ollama.app here and links
            // its CLI into /usr/local/bin only through `sudo` when that dir is
            // not the user's — which a headless install has no terminal for.
            dirs.push(PathBuf::from(MACOS_OLLAMA_CLI_DIR));
        }
        OsKind::Windows => {
            if let Some(local) = local_app_data {
                let local = PathBuf::from(local);
                dirs.push(local.join("Microsoft").join("WindowsApps"));
                dirs.push(local.join("Programs").join("Ollama"));
                // Per-user winget install of MiKTeX (`winget install --id
                // MiKTeX.MiKTeX -e`, the command the "Install MiKTeX" button runs) —
                // without this, a fresh install stays invisible to Tabtivity's own
                // process until it's relaunched, since a Windows PATH change made by
                // an installer never reaches an already-running process's env.
                dirs.push(
                    local
                        .join("Programs")
                        .join("MiKTeX")
                        .join("miktex")
                        .join("bin")
                        .join("x64"),
                );
                // Codex's standalone Windows installer (releases.openai.com/codex/
                // install.ps1) writes here and updates the User PATH registry for
                // *future* sessions only — the same "invisible until relaunch" gap.
                dirs.push(
                    local
                        .join("Programs")
                        .join("OpenAI")
                        .join("Codex")
                        .join("bin"),
                );
                dirs.push(local.join("bin"));
                // Where winget links the portable packages it installs; a
                // fresh install is invisible to this process until relaunch.
                dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
            }
            if let Some(roaming) = app_data {
                dirs.push(PathBuf::from(roaming).join("npm"));
            }
            // Machine-wide MiKTeX install (`winget install --scope machine`, or the
            // classic non-winget installer, which defaults here).
            if let Some(pf) = program_files {
                dirs.push(
                    PathBuf::from(pf)
                        .join("MiKTeX")
                        .join("miktex")
                        .join("bin")
                        .join("x64"),
                );
                // The official QEMU Windows installer (qemu.org) puts
                // `qemu-system-*.exe` and `qemu-img.exe` here and adds nothing
                // to PATH; the VM tier resolves them through this.
                dirs.push(PathBuf::from(pf).join("qemu"));
                // Docker Desktop and OpenVPN's installers add their `bin` to the
                // machine PATH for *new* processes only.
                dirs.push(PathBuf::from(pf).join("Docker").join("Docker").join("resources").join("bin"));
                dirs.push(PathBuf::from(pf).join("OpenVPN").join("bin"));
            }
        }
        OsKind::Unix => {}
    }
    dirs
}

/// Directories searched *after* the inherited PATH: install dirs whose tools
/// a version manager on PATH must keep shadowing. `%ProgramFiles%\nodejs` is
/// where winget's `OpenJS.NodeJS.LTS` (the setup wizard's Node install) puts
/// `node.exe`/`npm.cmd`; its MSI adds that dir to the machine PATH for *new*
/// processes only, so without this every npm-based CLI install failed with
/// "npm not found" until Tabtivity was relaunched. Behind PATH, not ahead of
/// it: nvm-windows, Volta or fnm on the inherited PATH still pick the Node.
fn fallback_path_dirs_for(os: OsKind, program_files: Option<&OsStr>) -> Vec<PathBuf> {
    match (os, program_files) {
        (OsKind::Windows, Some(pf)) => vec![PathBuf::from(pf).join("nodejs")],
        _ => Vec::new(),
    }
}

/// [`fallback_path_dirs_for`] this host.
fn fallback_path_dirs() -> Vec<PathBuf> {
    fallback_path_dirs_for(OsKind::current(), std::env::var_os("ProgramFiles").as_deref())
}

/// Directories prepended to every child process PATH. GUI-launched applications
/// commonly miss per-user package directories on every supported OS.
///
/// Never the launcher dirs of Tabtivity's own CLI installs
/// (`agent_install::bin_dirs`): whatever an installer leaves there would
/// otherwise shadow `git`, `sh` or `curl` for every spawn of the app and every
/// shell tab. They lead only an agent's PATH ([`agent_launch_path`]) and the
/// lookup of an agent CLI's own name ([`with_agent_install_dirs`]).
pub fn extra_path_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![crate::services::agent_bin::bin_dir()];
    dirs.extend(supplemental_path_dirs_for(
        OsKind::current(),
        &home_dir(),
        std::env::var_os("LOCALAPPDATA").as_deref(),
        std::env::var_os("APPDATA").as_deref(),
        std::env::var_os("ProgramFiles").as_deref(),
    ));
    if OsKind::current() != OsKind::Windows {
        dirs.extend(nvm_default_node_bin());
    }
    if OsKind::current() == OsKind::Macos {
        dirs.extend(version_manager_dirs(&home_dir(), &|var| std::env::var_os(var)));
    }
    dirs
}

/// The bin and shim dirs of the common version managers (2442y), which a
/// Finder-launched app never sees because only the user's shell rc adds them:
/// Volta, bun, pnpm, fnm's default alias, mise, asdf, pyenv, rbenv. Each
/// honours the manager's own home variable. After Homebrew and the rest of
/// the fixed list, so a tool found there keeps winning; a dir that does not
/// exist costs one failed lookup. macOS only, like the rest of the Mac list
/// (on Linux an extra dir would change which binary wins). Login-shell PATH
/// import, the full fix, is deferred (32z). Pure over `env`.
fn version_manager_dirs(home: &Path, env: &dyn Fn(&str) -> Option<std::ffi::OsString>) -> Vec<PathBuf> {
    let var = |name: &str, default: PathBuf| env(name).filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or(default);
    let mut dirs = vec![
        var("VOLTA_HOME", home.join(".volta")).join("bin"),
        var("BUN_INSTALL", home.join(".bun")).join("bin"),
        var("PNPM_HOME", home.join("Library").join("pnpm")),
    ];
    match env("FNM_DIR").filter(|v| !v.is_empty()) {
        Some(dir) => dirs.push(PathBuf::from(dir).join("aliases").join("default").join("bin")),
        None => {
            for base in [
                home.join("Library").join("Application Support").join("fnm"),
                home.join(".local").join("share").join("fnm"),
                home.join(".fnm"),
            ] {
                dirs.push(base.join("aliases").join("default").join("bin"));
            }
        }
    }
    dirs.push(var("MISE_DATA_DIR", home.join(".local").join("share").join("mise")).join("shims"));
    dirs.push(var("ASDF_DATA_DIR", home.join(".asdf")).join("shims"));
    dirs.push(var("PYENV_ROOT", home.join(".pyenv")).join("shims"));
    dirs.push(var("RBENV_ROOT", home.join(".rbenv")).join("shims"));
    dirs
}

/// `v24.19.0` / `24.19.0` → `(24, 19, 0)`; a missing minor/patch reads as 0.
pub fn parse_node_version(raw: &str) -> Option<(u32, u32, u32)> {
    let mut parts = raw.trim().trim_start_matches('v').splitn(3, '.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().map_or(Some(0), |p| p.parse().ok())?;
    let patch = parts.next().map_or(Some(0), |p| p.parse().ok())?;
    Some((major, minor, patch))
}

/// The `bin` dir of nvm's default Node, the one an interactive shell gets once
/// `nvm.sh` runs from its rc file. Tabtivity's own processes never source that, so
/// without this a Node installed through nvm (the Manage Agents Node helper's
/// route) stays invisible to agent installs and to the helper's recheck, which
/// would keep finding an older system Node instead.
fn nvm_default_node_bin() -> Option<PathBuf> {
    let nvm_dir = std::env::var_os("NVM_DIR")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".nvm"));
    let versions = nvm_dir.join("versions").join("node");
    let installed: Vec<String> = std::fs::read_dir(&versions)
        .ok()?
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .collect();
    let read_alias = |name: &str| {
        std::fs::read_to_string(nvm_dir.join("alias").join(name))
            .ok()
            .map(|s| s.trim().to_string())
    };
    let version = resolve_nvm_version(read_alias("default").as_deref(), &read_alias, &installed)?;
    Some(versions.join(version).join("bin"))
}

/// Which installed nvm version (`v24.19.0` dir name) the `default` alias means.
/// Aliases chain through nvm's alias files (`lts/*` → `lts/jod` → `v22.22.2`);
/// a version prefix (`24`, `v24.19`) takes the newest install it matches. With
/// no default, or one that resolves to nothing installed, the newest install
/// wins — what `nvm.sh` activates when a lone `nvm install --lts` set no alias.
fn resolve_nvm_version(
    default: Option<&str>,
    read_alias: &impl Fn(&str) -> Option<String>,
    installed: &[String],
) -> Option<String> {
    let newest_matching = |prefix: Option<&str>| {
        installed
            .iter()
            .filter(|v| {
                prefix.is_none_or(|p| {
                    let p = p.trim_start_matches('v');
                    let v = v.trim_start_matches('v');
                    v == p || v.starts_with(&format!("{p}."))
                })
            })
            .filter_map(|v| Some((parse_node_version(v)?, v)))
            .max_by_key(|(parsed, _)| *parsed)
            .map(|(_, v)| v.clone())
    };
    let mut alias = default.map(str::to_string);
    for _ in 0..8 {
        let Some(current) = alias.take() else { break };
        // The user pointed nvm back at the OS Node on purpose; add nothing.
        if current == "system" {
            return None;
        }
        if parse_node_version(&current).is_some() {
            return newest_matching(Some(&current)).or_else(|| newest_matching(None));
        }
        alias = read_alias(&current);
    }
    newest_matching(None)
}

/// Prepend [`extra_path_dirs`] to `cmd`'s PATH env.
pub fn augment_command_path(cmd: &mut std::process::Command) {
    if let Some(path) = effective_path() {
        cmd.env("PATH", path);
    }
}

pub fn effective_path() -> Option<std::ffi::OsString> {
    let mut paths = extra_path_dirs();
    paths.extend(inherited_path_dirs());
    paths.extend(fallback_path_dirs());
    std::env::join_paths(&paths).ok()
}

/// This process's own PATH, minus any dir inside the CLI install tree: an app
/// started from one of its own agent tabs (a dev build, a Host session's
/// shell) inherits the agent PATH, and the host's must not carry it on.
fn inherited_path_dirs() -> Vec<PathBuf> {
    let current = std::env::var_os("PATH").unwrap_or_default();
    without_install_tree(std::env::split_paths(&current), &crate::services::agent_install::install_root())
}

/// `dirs` minus every dir inside `install_root`. Pure.
fn without_install_tree(dirs: impl IntoIterator<Item = PathBuf>, install_root: &Path) -> Vec<PathBuf> {
    dirs.into_iter().filter(|dir| !dir.starts_with(install_root)).collect()
}

/// The PATH an agent CLI runs with: the agent shims, then the launcher dirs of
/// Tabtivity's own CLI installs (ahead of any host copy of the same name), then
/// [`effective_path`]'s. Only for a spawn that is an agent: inside a fence the
/// install tree is read-only, and the Host session trusts the CLI it runs
/// anyway. Never for the app's own helpers or a shell tab.
pub fn agent_launch_path() -> Option<std::ffi::OsString> {
    let mut paths = extra_path_dirs();
    let at = usize::from(!paths.is_empty());
    paths.splice(at..at, crate::services::agent_install::bin_dirs());
    paths.extend(inherited_path_dirs());
    paths.extend(fallback_path_dirs());
    std::env::join_paths(&paths).ok()
}

/// Whether `bin` (a bare name, Windows' launcher extension allowed) is an agent
/// CLI of the registry: the only names looked up in the install tree's
/// launcher dirs.
fn is_agent_cli_name(bin: &str) -> bool {
    let stem = bin
        .rsplit_once('.')
        .filter(|(_, ext)| ["exe", "cmd", "bat", "ps1"].contains(&ext.to_ascii_lowercase().as_str()))
        .map_or(bin, |(stem, _)| stem);
    crate::services::agent_registry::is_agent_bin(stem)
}

/// `dirs` with the install tree's launcher dirs in front when `bin` is an agent
/// CLI's name ([`is_agent_cli_name`]), else `dirs` alone: a `git` or `sh` an
/// installer left there is never what the app resolves.
fn with_agent_install_dirs(bin: &str, dirs: &[PathBuf]) -> Vec<PathBuf> {
    with_install_dirs_if(is_agent_cli_name(bin), crate::services::agent_install::bin_dirs, dirs)
}

/// Pure core of [`with_agent_install_dirs`]: `install` is only read for an agent.
fn with_install_dirs_if(agent: bool, install: impl FnOnce() -> Vec<PathBuf>, dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut all = if agent { install() } else { Vec::new() };
    all.extend(dirs.iter().cloned());
    all
}

/// Where an off-PATH launch looks: the extra dirs minus the agent shims,
/// which are never the CLI itself (see `resolve_executable`).
fn launch_search_dirs() -> Vec<PathBuf> {
    let shims = crate::services::agent_bin::bin_dir();
    extra_path_dirs().into_iter().filter(|d| *d != shims).collect()
}

/// Pure resolver: the first existing `bin` across `dirs`, trying each of `exts`
/// (an empty `exts` / `""` entry means no extension expansion). `exists` is
/// injected so this is unit-testable without touching the filesystem.
fn resolve_in_dirs(
    dirs: &[PathBuf],
    bin: &str,
    exts: &[&str],
    exists: &impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    for dir in dirs {
        // Extensions first: npm's Windows global dir holds `claude` (a POSIX
        // sh script `CreateProcess` rejects with error 193) beside `claude.cmd`
        // and `claude.ps1`, and the bare file must not shadow the launchable one.
        for ext in exts {
            if ext.is_empty() {
                continue;
            }
            let cand = dir.join(format!("{bin}.{ext}"));
            if exists(&cand) {
                return Some(cand);
            }
        }
        let base = dir.join(bin);
        if exists(&base) {
            return Some(base);
        }
    }
    None
}

fn windows_extensions(pathext: Option<&OsStr>) -> Vec<String> {
    let value = pathext
        .and_then(OsStr::to_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(".COM;.EXE;.BAT;.CMD;.PS1");
    let mut extensions = value
        .split(';')
        .map(|ext| ext.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|ext| !ext.is_empty())
        .collect::<Vec<_>>();
    // PowerShell scripts are launchable through our explicit dispatcher even
    // though Windows' default PATHEXT usually omits .PS1.
    if !extensions.iter().any(|ext| ext == "ps1") {
        extensions.push("ps1".to_string());
    }
    extensions
}

fn resolve_executable_in_dirs(
    os: OsKind,
    dirs: &[PathBuf],
    bin: &str,
    pathext: Option<&OsStr>,
    exists: &impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    if bin.is_empty() {
        return None;
    }
    if bin.contains('/') || bin.contains('\\') {
        let path = PathBuf::from(bin);
        return exists(&path).then_some(path);
    }
    let exts = if os == OsKind::Windows {
        windows_extensions(pathext)
    } else {
        Vec::new()
    };
    let refs = exts.iter().map(String::as_str).collect::<Vec<_>>();
    resolve_in_dirs(dirs, bin, &refs, exists)
}

/// The directories [`resolve_executable`] walks, in order, for a name that is
/// not an agent CLI's (an agent CLI's name has the install tree's launcher
/// dirs in front, [`with_agent_install_dirs`]).
fn executable_search_dirs() -> Vec<PathBuf> {
    // Never the agent shims in `<state_dir>/bin`: a resolver wants the CLI
    // itself (to probe its version, to bind its install into a fence), and
    // the shim is only a door back to it for shell tabs.
    let shims = crate::services::agent_bin::bin_dir();
    let mut dirs: Vec<PathBuf> = extra_path_dirs().into_iter().filter(|d| *d != shims).collect();
    dirs.extend(inherited_path_dirs().into_iter().filter(|d| *d != shims));
    dirs.extend(fallback_path_dirs());
    dirs
}

/// Resolve a command using the same effective PATH Tabtivity applies at execution.
/// Windows resolution follows PATHEXT, including script shims.
pub fn resolve_executable(bin: &str) -> Option<PathBuf> {
    resolve_executable_in_dirs(
        OsKind::current(),
        &with_agent_install_dirs(bin, &executable_search_dirs()),
        bin,
        std::env::var_os("PATHEXT").as_deref(),
        &|path| path.is_file(),
    )
}

/// The first `bin` in the directories of `path` (a `PATH` value) other than
/// `skip`, by `os`'s rules ([`resolve_executable`]'s: PATHEXT first on
/// Windows). Only `path` is walked, none of the directories this process
/// would add itself: what `command -v` finds for a shell that dropped one
/// directory from its PATH. For the agent shim's own lookup past the shim
/// directory (`services::agent_shim::nested_real_cli`), where the caller's
/// environment is an agent's and the added directories would be read off it.
pub(crate) fn resolve_on_path_skipping(
    os: OsKind,
    path: &OsStr,
    skip: &Path,
    bin: &str,
    pathext: Option<&OsStr>,
    exists: &impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let dirs: Vec<PathBuf> = std::env::split_paths(path).filter(|d| d != skip).collect();
    resolve_executable_in_dirs(os, &dirs, bin, pathext, exists)
}

/// One pass over the search path, for a caller asking about many binaries at
/// once (the whole agent registry, with the UI waiting on the answer).
/// [`resolve_executable`] stats every candidate, `dirs × (1 + PATHEXT)` for a
/// CLI that isn't there; on Windows, with its long PATH, a dozen extensions and
/// a stat that opens a handle through the filesystem filters, the registry came
/// to tens of thousands of opens per list. Here each directory is listed once,
/// the first time a candidate needs it, and only a name its listing holds is
/// stat'ed, so the disk still decides what counts as a file.
///
/// Lives for one question: a listing is a snapshot, and a CLI installed a
/// moment later has to be seen.
pub struct PathLookup {
    dirs: Vec<PathBuf>,
    /// The install tree's launcher dirs, searched first for an agent CLI's
    /// name only ([`with_agent_install_dirs`]).
    agent_dirs: Vec<PathBuf>,
    pathext: Option<OsString>,
    /// By directory, its names through [`listed_name`]; `None` when it can't be
    /// listed, which says nothing (a Unix directory can be searchable and
    /// unreadable), so its candidates go to the stat as before.
    listings: RefCell<HashMap<PathBuf, Option<HashSet<String>>>>,
}

impl PathLookup {
    pub fn current() -> Self {
        Self {
            agent_dirs: crate::services::agent_install::bin_dirs(),
            ..Self::over(executable_search_dirs(), std::env::var_os("PATHEXT"))
        }
    }

    fn over(dirs: Vec<PathBuf>, pathext: Option<OsString>) -> Self {
        Self { dirs, agent_dirs: Vec::new(), pathext, listings: RefCell::default() }
    }

    /// [`resolve_executable`], same dirs and precedence.
    pub fn resolve(&self, bin: &str) -> Option<PathBuf> {
        self.resolve_for(OsKind::current(), bin, &|path| path.is_file())
    }

    fn resolve_for(
        &self,
        os: OsKind,
        bin: &str,
        is_file: &impl Fn(&Path) -> bool,
    ) -> Option<PathBuf> {
        let dirs = with_install_dirs_if(is_agent_cli_name(bin), || self.agent_dirs.clone(), &self.dirs);
        resolve_executable_in_dirs(os, &dirs, bin, self.pathext.as_deref(), &|path| {
            self.may_exist(path) && is_file(path)
        })
    }

    /// `path.exists()`, without the stat when its directory doesn't list it.
    pub fn exists(&self, path: &Path) -> bool {
        self.may_exist(path) && path.exists()
    }

    fn may_exist(&self, path: &Path) -> bool {
        // A bare name is relative to the cwd (an empty PATH entry): nothing to list.
        let (Some(dir), Some(name)) = (path.parent().filter(|d| !d.as_os_str().is_empty()), path.file_name())
        else {
            return true;
        };
        let mut listings = self.listings.borrow_mut();
        let listing = listings.entry(dir.to_path_buf()).or_insert_with(|| list_dir(dir));
        listing.as_ref().is_none_or(|names| names.contains(&listed_name(name)))
    }
}

/// What a listing is matched by: case-folded, because Windows and macOS file
/// names ignore case. A stat of the real path follows any match, so this only
/// has to never miss.
fn listed_name(name: &OsStr) -> String {
    name.to_string_lossy().to_lowercase()
}

fn list_dir(dir: &Path) -> Option<HashSet<String>> {
    match fs::read_dir(dir) {
        Ok(entries) => entries
            .map(|entry| entry.map(|entry| listed_name(&entry.file_name())))
            .collect::<std::io::Result<_>>()
            .ok(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(HashSet::new()),
        Err(_) => None,
    }
}

pub fn resolve_executable_in_dir(dir: &Path, bin: &str) -> Option<PathBuf> {
    resolve_executable_in_dirs(
        OsKind::current(),
        std::slice::from_ref(&dir.to_path_buf()),
        bin,
        std::env::var_os("PATHEXT").as_deref(),
        &|path| path.is_file(),
    )
}

fn command_for_program_for(os: OsKind, program: &Path) -> Command {
    let ext = program
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut cmd = if os == OsKind::Windows && matches!(ext.as_str(), "cmd" | "bat") {
        let mut cmd = Command::new("cmd.exe");
        cmd.args(["/D", "/C"]).arg(program);
        cmd
    } else if os == OsKind::Windows && ext == "ps1" {
        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(program);
        cmd
    } else if os == OsKind::Windows {
        Command::new(program)
    } else {
        // A bare name is looked up here: `augment_command_path` below sets
        // the child's `PATH`, which would otherwise be a `fork` of the app.
        command_on_path(program.as_os_str(), effective_path().as_deref())
    };
    augment_command_path(&mut cmd);
    hide_command_window(&mut cmd);
    cmd
}

/// Build a command for a resolved executable. Windows command/batch shims run
/// through cmd.exe and PowerShell scripts through powershell.exe.
pub fn command_for_program(program: &Path) -> Command {
    command_for_program_for(OsKind::current(), program)
}

/// Spawn a process whose result is intentionally ignored, retaining the Child
/// in a background waiter so it cannot become a zombie or leak process handles.
pub fn spawn_reaped(cmd: Command) -> std::io::Result<u32> {
    spawn_reaped_then(cmd, |_| {})
}

/// [`spawn_reaped`], then `on_exit` runs on the waiter thread with whether the
/// process exited successfully (`false` when waiting on it failed).
pub fn spawn_reaped_then(mut cmd: Command, on_exit: impl FnOnce(bool) + Send + 'static) -> std::io::Result<u32> {
    let mut child: Child = cmd.spawn()?;
    let pid = child.id();
    std::thread::spawn(move || {
        on_exit(child.wait().map(|s| s.success()).unwrap_or(false));
    });
    Ok(pid)
}

/// Resolve a bare tool name to an absolute executable path when it is installed
/// in a well-known per-user location but is NOT on the inherited PATH. Returns
/// `None` when the name already carries a path, already resolves on PATH (so the
/// caller should keep using the bare name), or matches nowhere. This closes the
/// gap where Tabtivity *detects* a tool (ollama/vibe/agent CLIs) yet fails to
/// *launch* it on Windows because winget/uv/npm install dirs aren't on PATH.
pub fn resolve_offpath_binary(bin: &str) -> Option<PathBuf> {
    if bin.is_empty() || bin.contains('/') || bin.contains('\\') {
        return None;
    }
    if binary_on_path(bin) {
        return None;
    }
    resolve_executable_in_dirs(
        OsKind::current(),
        &with_agent_install_dirs(bin, &launch_search_dirs()),
        bin,
        std::env::var_os("PATHEXT").as_deref(),
        &|p| p.is_file(),
    )
}

/// `\\?\C:\dir` -> `C:\dir` and `\\?\UNC\srv\share` -> `\\srv\share`, or `None`
/// when `raw` carries no verbatim prefix or is too long for the plain spelling
/// (a path at or past `MAX_PATH` only works verbatim).
fn strip_verbatim_prefix(raw: &str) -> Option<String> {
    if raw.len() >= 260 {
        return None;
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return Some(format!(r"\\{rest}"));
    }
    let rest = raw.strip_prefix(r"\\?\")?;
    let mut chars = rest.chars();
    let drive = chars.next()?;
    (drive.is_ascii_alphabetic() && chars.next() == Some(':') && chars.next() == Some('\\'))
        .then(|| rest.to_string())
}

/// A `canonicalize`d path spelled the way programs expect. Windows returns
/// `\\?\C:\…`, which `cmd.exe` refuses as a working directory, Git for Windows
/// does not understand in `GIT_CEILING_DIRECTORIES` and the UI would show to the
/// user. Unchanged elsewhere, and for a path only the verbatim form can name.
pub fn without_verbatim_prefix(path: PathBuf) -> PathBuf {
    if !cfg!(windows) {
        return path;
    }
    path.to_str().and_then(strip_verbatim_prefix).map(PathBuf::from).unwrap_or(path)
}

pub fn home_dir() -> PathBuf {
    home_dir_for(OsKind::current(), |key| std::env::var(key).ok())
}

pub fn home_dir_string() -> String {
    home_dir().to_string_lossy().into_owned()
}

pub fn home_dir_for<F>(os: OsKind, mut env: F) -> PathBuf
where
    F: FnMut(&str) -> Option<String>,
{
    match os {
        OsKind::Windows => {
            if let Some(userprofile) = non_empty(env("USERPROFILE")) {
                return PathBuf::from(userprofile);
            }
            if let (Some(drive), Some(path)) =
                (non_empty(env("HOMEDRIVE")), non_empty(env("HOMEPATH")))
            {
                return PathBuf::from(format!("{drive}{path}"));
            }
            PathBuf::from(r"C:\Users\Default")
        }
        OsKind::Macos => env("HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/tmp")),
        OsKind::Unix => env("HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/root")),
    }
}

/// The `~/tabtivity` tree: managed projects ([`projects_root`]), the root
/// workspace, boxes, and the project archive.
///
/// `TABTIVITY_HOME` overrides it so a sandboxed dev instance
/// (`start-tabtivity-dev-sandbox.sh`) keeps its projects and boxes
/// symlink farm out of the daily-driver instance's real tree — an instance
/// reconciling those folders against its own (empty) state must not be looking
/// at another instance's folders. Set it together with `TABTIVITY_STATE_DIR`:
/// overriding only one splits a single instance's world across the sandbox and
/// the real data.
pub fn app_home() -> PathBuf {
    app_home_for(|key| std::env::var(key).ok())
}

pub fn app_home_for<F>(env: F) -> PathBuf
where
    F: FnMut(&str) -> Option<String>,
{
    app_home_in(&crate::brand::PAIR, env, &home_dir())
}

/// [`app_home`] for any brand pair and home. The environment override wins
/// (current name, then the old one). Otherwise an install made by an older
/// build keeps its tree under the old name — it holds the user's projects,
/// and moving it is a step of its own that only the user starts — and
/// everything else gets the current name: `~/<current>` if it exists, else
/// `~/<old>` if that exists, else `~/<current>`. A `~/<current>` with no file
/// in it does not win over a `~/<old>` that has files
/// (`brand_migration::resolve_user_tree`): a stray empty folder must not move
/// the root workspace and orphan the root agents' conversations.
pub fn app_home_in<F>(pair: &crate::brand::Pair, env: F, home: &Path) -> PathBuf
where
    F: FnMut(&str) -> Option<String>,
{
    match pair.env_in("HOME", env) {
        Some(dir) => PathBuf::from(dir),
        None => crate::services::brand_migration::resolve_user_tree(
            pair,
            crate::brand::Name::HOME_DIR_NAME,
            home,
            "home-tree",
        ),
    }
}

pub fn projects_root() -> PathBuf {
    app_home().join("projects")
}

/// The default parent for remote (SSH) projects' local mirrors: a top-level
/// `tabtivity/projects-ssh/` sibling of [`projects_root`], rather than a nested
/// `projects/ssh/` subfolder. Keeps synced remote working copies out of the
/// managed-local-projects tree.
pub fn projects_ssh_root() -> PathBuf {
    app_home().join("projects-ssh")
}

pub fn root_work_dir() -> PathBuf {
    app_home().join("root")
}

/// Id of the retired built-in Trash workspace. Kept only so its leftover
/// `projects.json` entry is dropped.
pub const LEGACY_TRASH_PROJECT_ID: &str = concat!(crate::legacy_slug!(), "-trash");

pub fn boxes_root() -> PathBuf {
    app_home().join("boxes")
}

/// Holding area for deleted projects: `~/tabtivity/archive/<id>/`. A deleted
/// project's local folders (and a restore manifest) move here rather than being
/// erased, so it can be restored or permanently cleared from Settings. Only ever
/// emptied manually from the Settings "Archived projects" panel.
pub fn archive_root() -> PathBuf {
    app_home().join("archive")
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}

/// `Command::output` with a deadline: once `limit` has passed the child is
/// killed and reaped, and that is reported as `TimedOut`. Both pipes are
/// drained on their own threads meanwhile, so a child that fills one cannot
/// block on it. (The phone sidecar's probes: `tmux ls`, `ssh -G`, and the
/// one-shots it runs over a remote host's ssh master.)
///
/// Nothing it starts outlives it:
/// - Unix: the child leads its own process group, and a timeout kills the
///   whole group — `ssh` runs a config's `Match exec` and `ProxyCommand` in
///   children of its own, which killing `ssh` alone would leave running.
/// - Linux: the child gets `SIGKILL` when the process that spawned it dies
///   ([`die_with_parent`]), so a sidecar that quits or is killed mid-probe
///   leaves no `ssh` hanging on a dead master.
///
/// A process that left the group and still holds a pipe cannot hold the call:
/// the readers get a short grace after the child is gone, then whatever they
/// read is all there is.
///
/// Never a `pre_exec` hook here: it forces a `fork` of the whole app
/// ([`command_on_path`] has the numbers), and the Machines sweep runs every
/// `ssh` through this.
pub(crate) fn output_within(command: Command, limit: std::time::Duration) -> std::io::Result<std::process::Output> {
    use app_core::sync::LockExt;
    use std::time::{Duration, Instant};
    type Drained = (std::sync::Arc<std::sync::Mutex<Vec<u8>>>, std::thread::JoinHandle<()>);
    fn drain(pipe: Option<impl std::io::Read + Send + 'static>) -> Drained {
        let bytes = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = bytes.clone();
        let reader = std::thread::spawn(move || {
            let Some(mut pipe) = pipe else { return };
            let mut chunk = [0u8; 8192];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(read) => sink.lock_ok().extend_from_slice(&chunk[..read]),
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
        });
        (bytes, reader)
    }
    fn collect((bytes, reader): Drained) -> Vec<u8> {
        let until = Instant::now() + Duration::from_secs(2);
        while !reader.is_finished() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(2));
        }
        std::mem::take(&mut *bytes.lock_ok())
    }
    #[cfg(target_os = "linux")]
    let mut command = die_with_parent(command);
    #[cfg(not(target_os = "linux"))]
    let mut command = command;
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn()?;
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(2)),
            waited => {
                #[cfg(unix)]
                // SAFETY: no pointers; the group is the child's own
                // (`process_group(0)`) and it is not reaped yet, so its id
                // cannot have been reused. A gone group returns ESRCH.
                unsafe {
                    libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
                }
                let _ = child.kill();
                let _ = child.wait();
                return Err(match waited {
                    Err(error) => error,
                    _ => std::io::Error::new(std::io::ErrorKind::TimedOut, "timed out"),
                });
            }
        }
    };
    Ok(std::process::Output { status, stdout: collect(stdout), stderr: collect(stderr) })
}

/// A program the spawn paths put in front of another (`setpriv`, `setsid`):
/// the root-owned system copy ([`system_executable`]). Test builds also take
/// an unverified one from the same directories: the agent fence shows every
/// root-owned file as `nobody`, which would leave the wrapped paths untested
/// where the tests are written.
#[cfg(target_os = "linux")]
pub(crate) fn spawn_wrapper(bin: &str) -> Option<PathBuf> {
    let found = system_executable(bin);
    #[cfg(test)]
    let found = found.or_else(|| SYSTEM_BIN_DIRS.iter().map(|dir| Path::new(dir).join(bin)).find(|path| path.is_file()));
    found
}

/// Linux: `command` started through the system's `setpriv --pdeathsig KILL`,
/// so its child gets `SIGKILL` when this process dies ([`output_within`]).
/// The kernel sends it when the spawning *thread* ends; `output_within`
/// waits for the child on that thread, so the thread outlives it.
///
/// `setpriv` arms the signal and execs the program (same pid, same process
/// group), so nothing else changes for the caller. It replaces a `pre_exec`
/// `prctl`, which made every such spawn a `fork` of the whole app — see
/// [`command_on_path`] for what that cost. Without a root-owned `setpriv`
/// the command runs unarmed, as on the other OSes.
///
/// The signal is armed when `setpriv` starts, a moment after the spawn: a
/// parent thread that ends within that moment is not covered (a `pre_exec`
/// check of the parent pid was). Callers wait on the child, so theirs never
/// ends first.
///
/// Carried over: program, arguments, environment changes and directory. Not
/// carried over: stdio (set it on the result), `env_clear`, `pre_exec`, uid/gid
/// (no caller uses them), and `arg0` — the program then sees its own path as `argv[0]`.
/// (`services::sheet_reader` execs its own image through `/proc/self/fd/0`
/// rather than `/proc/self/exe`, which would name `setpriv` here.)
#[cfg(target_os = "linux")]
pub(crate) fn die_with_parent(command: Command) -> Command {
    static SETPRIV: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    let Some(setpriv) = SETPRIV.get_or_init(|| spawn_wrapper("setpriv")) else {
        return command;
    };
    // A program that is not there fails the spawn itself (`NotFound`, which
    // callers tell apart); behind the wrapper it would be an exit status.
    if !program_exists(&command) {
        return command;
    }
    let mut armed = Command::new(setpriv);
    armed.args(["--pdeathsig", "KILL", "--"]).arg(command.get_program()).args(command.get_args());
    for (key, value) in command.get_envs() {
        match value {
            Some(value) => armed.env(key, value),
            None => armed.env_remove(key),
        };
    }
    if let Some(dir) = command.get_current_dir() {
        armed.current_dir(dir);
    }
    armed
}

/// Whether `command`'s program is there to run: a path to an executable file,
/// or a bare name found on the `PATH` the child will have. A `PATH` with a
/// relative entry answers no (the lookup depends on the child's directory).
#[cfg(target_os = "linux")]
fn program_exists(command: &Command) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let program = command.get_program();
    if program.as_encoded_bytes().contains(&b'/') {
        let path = match command.get_current_dir() {
            Some(dir) => dir.join(program),
            None => PathBuf::from(program),
        };
        return fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0);
    }
    let path = command
        .get_envs()
        .find(|(key, _)| *key == OsStr::new("PATH"))
        .map(|(_, value)| value.map(OsStr::to_owned))
        .unwrap_or_else(|| std::env::var_os("PATH"));
    path.is_some_and(|path| program_on_path(program, &path).is_some())
}

/// Render a (typically canonicalized) path as the string handed to the frontend.
///
/// `fs::canonicalize` returns *verbatim* paths on Windows — `\\?\C:\proj\file`
/// for a drive path, `\\?\UNC\server\share\...` for a network path. The frontend
/// (`src/lib/paths.ts`) expects NATIVE paths (`C:\proj\file`, `\\server\share`)
/// and prefix-matches `entry.path` against the project directory (stored without
/// the verbatim prefix); the `\\?\` prefix would break that match and `file://`
/// URI building. This strips it. No-op on Unix and for paths lacking the prefix.
pub(crate) fn display_path(p: &Path) -> String {
    let s = p.to_string_lossy();
    #[cfg(target_os = "windows")]
    {
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            // `\\?\UNC\server\share` → `\\server\share`
            return format!(r"\\{rest}");
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    s.into_owned()
}

/// Resolve a path that may not exist yet, for confinement: existing paths
/// canonicalize; a dangling link resolves to where it points; a missing path
/// canonicalizes its deepest existing ancestor and applies the rest lexically.
/// The result never keeps a `..` or a link, so neither `missing/../..` nor a
/// planted link to a not-yet-existing file outside can pass a `starts_with`
/// check. Callers write to the returned path, not the one they joined.
pub(crate) fn canonical_or_new(path: &Path) -> Result<PathBuf, String> {
    resolve_new(path, 0).ok_or_else(|| format!("cannot resolve '{}'", path.display()))
}

fn resolve_new(path: &Path, links: u32) -> Option<PathBuf> {
    // The kernel's own ELOOP bound for a chain of links.
    if links > 40 {
        return None;
    }
    if let Ok(c) = path.canonicalize() {
        return Some(c);
    }
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.file_type().is_symlink() {
            // It exists yet will not canonicalize (an unreadable ancestor).
            return None;
        }
        let link = fs::read_link(path).ok()?;
        let target = match path.parent() {
            Some(parent) => parent.join(link),
            None => link,
        };
        return resolve_new(&target, links + 1);
    }
    let parent = resolve_new(path.parent()?, links)?;
    match path.components().next_back()? {
        std::path::Component::Normal(name) => Some(parent.join(name)),
        std::path::Component::CurDir => Some(parent),
        std::path::Component::ParentDir => parent.parent().map(Path::to_path_buf),
        _ => None,
    }
}

/// Enforce that `target` is inside `root` (relative-path project confinement).
pub(crate) fn enforce_confinement(root: &Path, target: &Path) -> Result<(), String> {
    if !target.starts_with(root) {
        return Err(format!(
            "path '{}' escapes project root '{}'",
            target.display(),
            root.display()
        ));
    }
    Ok(())
}

pub(crate) fn sanitize_name(name: &str) -> String {
    name.trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>()
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// Normalise the caller's scan-exclusion list into the same project-relative,
/// forward-slash spelling the walks build as they descend.
///
/// The list is the user's own (`scan_excluded_paths` in `project.json`, set from
/// the file tree's "Exclude from scans"), so it is whatever they clicked plus
/// whatever survived a hand edit: tolerate `./x`, `/x`, `x/`, and Windows
/// separators rather than silently failing to match one of them.
pub fn excluded_rel_set(excluded: &[String]) -> std::collections::HashSet<String> {
    excluded
        .iter()
        .map(|raw| raw.replace('\\', "/"))
        .map(|rel| {
            rel.trim()
                .trim_matches('/')
                .trim_start_matches("./")
                .to_string()
        })
        .filter(|rel| !rel.is_empty())
        .collect()
}

/// Whether Windows takes the path segment `segment` for a device, on every OS
/// (a project synced to Windows must never carry one): its part before the
/// first dot, trailing spaces dropped, any case, is `CON`, `PRN`, `AUX`,
/// `NUL`, `CONIN$`, `CONOUT$`, or `COM`/`LPT` followed by one of `0`–`9`,
/// `¹`, `²`, `³` (Win32 reads the superscripts as digits). `nul`, `CON.txt`,
/// `com1.tar.gz` and `LPT³` are; `CONSOLE.txt` and `COM10` are not. A file
/// named one can be created handle-relative, but Explorer can neither open
/// nor delete it.
pub fn is_windows_device_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or(segment).trim_end().to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let (Some(prefix), Some(port)) = (stem.get(..3), stem.get(3..)) else {
        return false;
    };
    matches!(prefix, "COM" | "LPT")
        && matches!(port, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::collections::HashMap;

    /// Elevation takes both programs from the resolver, by absolute path, and
    /// refuses when either is missing rather than handing pkexec a bare name.
    #[test]
    fn elevated_argv_never_falls_back_to_a_bare_name() {
        let root = if cfg!(windows) { Path::new(r"C:\sys") } else { Path::new("/sys-bin") };
        let argv = elevated_argv("kill", |bin: &str| Some(root.join(bin))).unwrap();
        assert_eq!(argv, [root.join("pkexec"), root.join("kill")]);
        assert_eq!(elevated_argv("kill", |bin: &str| (bin != "pkexec").then(|| root.join(bin))).unwrap_err(), "pkexec");
        assert_eq!(elevated_argv("kill", |bin: &str| (bin != "kill").then(|| root.join(bin))).unwrap_err(), "kill");
    }

    fn env<'a>(values: &'a [(&str, &str)]) -> impl FnMut(&str) -> Option<String> + 'a {
        let map = values.iter().copied().collect::<HashMap<_, _>>();
        move |key| map.get(key).map(|value| (*value).to_string())
    }

    #[test]
    fn windows_home_prefers_userprofile() {
        let home = home_dir_for(
            OsKind::Windows,
            env(&[
                ("USERPROFILE", r"C:\Users\alice"),
                ("HOMEDRIVE", "D:"),
                ("HOMEPATH", r"\Users\bob"),
            ]),
        );
        assert_eq!(home, PathBuf::from(r"C:\Users\alice"));
    }

    #[test]
    fn windows_home_uses_homedrive_and_homepath() {
        let home = home_dir_for(
            OsKind::Windows,
            env(&[("HOMEDRIVE", "D:"), ("HOMEPATH", r"\Users\bob")]),
        );
        assert_eq!(home, PathBuf::from(r"D:\Users\bob"));
    }

    #[test]
    fn windows_home_has_stable_fallback() {
        let home = home_dir_for(OsKind::Windows, env(&[]));
        assert_eq!(home, PathBuf::from(r"C:\Users\Default"));
    }

    #[test]
    fn unix_home_uses_home() {
        let home = home_dir_for(OsKind::Unix, env(&[("HOME", "/home/alice")]));
        assert_eq!(home, PathBuf::from("/home/alice"));
    }

    #[test]
    fn unix_home_falls_back_to_root() {
        let home = home_dir_for(OsKind::Unix, env(&[]));
        assert_eq!(home, PathBuf::from("/root"));
    }

    #[test]
    fn path_finder_is_where_on_windows_which_elsewhere() {
        assert_eq!(path_finder(OsKind::Windows), "where");
        assert_eq!(path_finder(OsKind::Macos), "which");
        assert_eq!(path_finder(OsKind::Unix), "which");
    }

    /// The install tree's launcher dirs (`agent_install::bin_dirs`) are never
    /// on the host PATH: an installer that left a `git` there would otherwise
    /// run at the app's next `git` (gap 1's class). They lead only an agent's.
    #[test]
    fn the_install_tree_is_on_the_agent_path_only() {
        let state = crate::storage::state_dir();
        let install = crate::services::agent_install::bin_dirs_in(&state);
        let host = extra_path_dirs();
        assert!(install.iter().all(|dir| !host.contains(dir)), "{host:?}");
        let host_path = effective_path().unwrap_or_default();
        assert!(std::env::split_paths(&host_path).all(|dir| !install.contains(&dir)));
        // The agent PATH: the shims first, then every install dir that exists.
        let agent: Vec<PathBuf> = std::env::split_paths(&agent_launch_path().unwrap_or_default()).collect();
        assert_eq!(agent.first(), Some(&crate::services::agent_bin::bin_dir()));
        for (at, dir) in crate::services::agent_install::bin_dirs().iter().enumerate() {
            assert_eq!(agent.get(at + 1), Some(dir));
        }
    }

    /// Only an agent CLI's own name is looked up in the install tree: a planted
    /// `git` there is not what a host lookup finds, the CLI is.
    #[test]
    fn only_an_agent_name_resolves_into_the_install_tree() {
        let install = tempfile::tempdir().unwrap();
        let host = tempfile::tempdir().unwrap();
        for name in ["git", "claude"] {
            fs::write(install.path().join(name), "").unwrap();
        }
        fs::write(host.path().join("git"), "").unwrap();
        let host_dirs = [host.path().to_path_buf()];
        let install_dirs = || vec![install.path().to_path_buf()];
        let resolve = |bin: &str| {
            let dirs = with_install_dirs_if(is_agent_cli_name(bin), install_dirs, &host_dirs);
            resolve_executable_in_dirs(OsKind::Unix, &dirs, bin, None, &|p| p.is_file())
        };
        assert_eq!(resolve("git"), Some(host.path().join("git")));
        assert_eq!(resolve("claude"), Some(install.path().join("claude")));
        assert_eq!(resolve("sh"), None);
        // Not even read for a name that is no agent's.
        let dirs = with_install_dirs_if(false, || panic!("read for a host tool"), &host_dirs);
        assert_eq!(dirs, host_dirs);
    }

    /// An app started from its own agent tab inherits the agent PATH; the host
    /// PATH drops every dir inside the install tree from it.
    #[test]
    fn the_inherited_path_loses_the_install_tree() {
        let root = Path::new("/state").join("agents").join("install");
        let dirs = [root.join(".local").join("bin"), PathBuf::from("/usr/bin"), root.join("npm").join("bin"), PathBuf::from("/state/bin")];
        assert_eq!(without_install_tree(dirs, &root), [PathBuf::from("/usr/bin"), PathBuf::from("/state/bin")]);
    }

    #[test]
    fn agent_cli_names_take_a_windows_launcher_extension() {
        assert!(is_agent_cli_name("claude"));
        assert!(is_agent_cli_name("claude.exe"));
        assert!(is_agent_cli_name("codex.CMD"));
        assert!(!is_agent_cli_name("git"));
        assert!(!is_agent_cli_name("git.exe"));
        assert!(!is_agent_cli_name("claude.sh"));
        assert!(!is_agent_cli_name(""));
    }

    #[test]
    fn resolve_in_dirs_finds_extensionless_match() {
        let dirs = vec![
            PathBuf::from("/opt/bin"),
            PathBuf::from("/home/a/.local/bin"),
        ];
        let present = PathBuf::from("/home/a/.local/bin/vibe");
        let found = resolve_in_dirs(&dirs, "vibe", &[], &|p| p == present);
        assert_eq!(found, Some(present));
    }

    #[test]
    fn resolve_in_dirs_expands_windows_extensions_in_order() {
        let dirs = vec![PathBuf::from(r"C:\Users\a\.local\bin")];
        // Build the expected path via `join` (as `resolve_in_dirs` does) so the
        // separator is correct on every OS: a hardcoded backslash literal only
        // equals `dir.join(..)` on Windows, so it failed on the Linux CI runner.
        let present = dirs[0].join("vibe.exe");
        let found = resolve_in_dirs(&dirs, "vibe", &["exe", "cmd", "bat"], &|p| p == present);
        assert_eq!(found, Some(present));
    }

    #[test]
    fn resolve_in_dirs_prefers_a_windows_extension_over_the_bare_shim_script() {
        let dirs = vec![PathBuf::from("npm")];
        let bare = dirs[0].join("codex");
        let cmd = dirs[0].join("codex.cmd");
        let found = resolve_in_dirs(&dirs, "codex", &["exe", "cmd"], &|p| p == bare || p == cmd);
        assert_eq!(found, Some(cmd));
    }

    #[test]
    fn verbatim_prefixes_are_stripped_only_where_the_plain_spelling_works() {
        assert_eq!(strip_verbatim_prefix(r"\\?\C:\Users\a").as_deref(), Some(r"C:\Users\a"));
        assert_eq!(strip_verbatim_prefix(r"\\?\UNC\srv\share\x").as_deref(), Some(r"\\srv\share\x"));
        assert_eq!(strip_verbatim_prefix(r"C:\Users\a"), None);
        assert_eq!(strip_verbatim_prefix(r"\\?\GLOBALROOT\Device"), None);
        let long = format!(r"\\?\C:\{}", r"dir\".repeat(80));
        assert_eq!(strip_verbatim_prefix(&long), None);
    }

    #[test]
    fn resolve_in_dirs_returns_none_when_absent() {
        let dirs = vec![PathBuf::from("/opt/bin")];
        let found = resolve_in_dirs(&dirs, "nope", &["exe"], &|_| false);
        assert_eq!(found, None);
    }

    #[test]
    fn path_lookup_keeps_search_order_and_skips_what_is_not_a_file() {
        let tmp = tempfile::tempdir().unwrap();
        let (missing, folder, first, second) = (
            tmp.path().join("missing"),
            tmp.path().join("folder"),
            tmp.path().join("first"),
            tmp.path().join("second"),
        );
        // A directory that merely has the binary's name doesn't count.
        fs::create_dir_all(folder.join("tool")).unwrap();
        for dir in [&first, &second] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("tool"), "").unwrap();
        }
        let lookup = PathLookup::over(vec![missing, folder, first.clone(), second], None);
        assert_eq!(lookup.resolve("tool"), Some(first.join("tool")));
        assert_eq!(lookup.resolve("nope"), None);
        assert!(lookup.exists(&first.join("tool")));
        assert!(!lookup.exists(&first.join("nope")));
    }

    #[test]
    fn path_lookup_stats_only_what_a_listing_holds() {
        const PATHEXT: &str = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";
        let tmp = tempfile::tempdir().unwrap();
        let dirs: Vec<PathBuf> = (0..40).map(|i| tmp.path().join(i.to_string())).collect();
        for dir in &dirs {
            fs::create_dir_all(dir).unwrap();
        }
        let installed = dirs[39].join("claude.cmd");
        fs::write(&installed, "").unwrap();
        let bins: Vec<String> =
            std::iter::once("claude".to_string()).chain((0..29).map(|i| format!("cli{i}"))).collect();

        let stats = std::cell::Cell::new(0);
        let is_file = |path: &Path| {
            stats.set(stats.get() + 1);
            path == installed
        };
        // What one registry list cost before: 29 misses over every candidate.
        for bin in &bins {
            resolve_executable_in_dirs(OsKind::Windows, &dirs, bin, Some(OsStr::new(PATHEXT)), &is_file);
        }
        assert!(stats.get() > 29 * 40 * 12, "stats: {}", stats.get());

        stats.set(0);
        let lookup = PathLookup::over(dirs.clone(), Some(PATHEXT.into()));
        let found: Vec<_> = bins.iter().filter_map(|bin| lookup.resolve_for(OsKind::Windows, bin, &is_file)).collect();
        assert_eq!(found, std::slice::from_ref(&installed));
        assert_eq!(stats.get(), 1);
    }

    #[test]
    fn path_lookup_matches_a_name_in_any_case() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("TOOL.CMD"), "").unwrap();
        let lookup = PathLookup::over(vec![tmp.path().to_path_buf()], Some(".EXE;.CMD".into()));
        // Windows' stat ignores case; the listing must not be stricter than it.
        let want = tmp.path().join("tool.cmd");
        assert_eq!(lookup.resolve_for(OsKind::Windows, "tool", &|path| path == want), Some(want));
    }

    #[test]
    fn path_lookup_leaves_a_cwd_relative_candidate_to_the_stat() {
        let lookup = PathLookup::over(vec![PathBuf::new()], None);
        let found = lookup.resolve_for(OsKind::Unix, "tool", &|path| path == Path::new("tool"));
        assert_eq!(found, Some(PathBuf::from("tool")));
    }

    #[cfg(unix)]
    #[test]
    fn path_lookup_stats_in_a_directory_it_cannot_list() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("search-only");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("tool"), "").unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o111)).unwrap();
        let found = PathLookup::over(vec![dir.clone()], None).resolve("tool");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(found, Some(dir.join("tool")));
    }

    #[test]
    fn parse_node_version_reads_node_and_nvm_spellings() {
        assert_eq!(parse_node_version("v22.22.1\n"), Some((22, 22, 1)));
        assert_eq!(parse_node_version("24.19.0"), Some((24, 19, 0)));
        assert_eq!(parse_node_version("24"), Some((24, 0, 0)));
        assert_eq!(parse_node_version("lts/*"), None);
        assert_eq!(parse_node_version("node"), None);
    }

    #[test]
    fn nvm_default_alias_resolution() {
        let installed: Vec<String> = ["v20.11.0", "v22.22.2", "v24.9.0", "v24.19.0"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let aliases = |name: &str| match name {
            "lts/*" => Some("lts/jod".to_string()),
            "lts/jod" => Some("v22.22.2".to_string()),
            _ => None,
        };
        let pick = |default: Option<&str>| resolve_nvm_version(default, &aliases, &installed);
        // A major prefix takes the newest install of that line (numerically).
        assert_eq!(pick(Some("24")).as_deref(), Some("v24.19.0"));
        assert_eq!(pick(Some("v20.11.0")).as_deref(), Some("v20.11.0"));
        // Aliases chain through nvm's alias files.
        assert_eq!(pick(Some("lts/*")).as_deref(), Some("v22.22.2"));
        // No alias, or one naming nothing installed → the newest install.
        assert_eq!(pick(None).as_deref(), Some("v24.19.0"));
        assert_eq!(pick(Some("node")).as_deref(), Some("v24.19.0"));
        assert_eq!(pick(Some("18")).as_deref(), Some("v24.19.0"));
        // `system` means the OS Node: nvm contributes nothing.
        assert_eq!(pick(Some("system")), None);
        assert_eq!(resolve_nvm_version(None, &aliases, &[]), None);
    }

    /// 2442y: the version managers a Finder-launched app cannot see, each at
    /// its default home or the one its variable names.
    #[test]
    fn version_manager_dirs_follow_each_managers_home() {
        let home = Path::new("/Users/alice");
        let none = version_manager_dirs(home, &|_| None);
        for rel in [
            ".volta/bin",
            ".bun/bin",
            "Library/pnpm",
            "Library/Application Support/fnm/aliases/default/bin",
            ".local/share/fnm/aliases/default/bin",
            ".fnm/aliases/default/bin",
            ".local/share/mise/shims",
            ".asdf/shims",
            ".pyenv/shims",
            ".rbenv/shims",
        ] {
            let want = rel.split('/').fold(home.to_path_buf(), |p, c| p.join(c));
            assert!(none.contains(&want), "{rel}: {none:?}");
        }
        let set = |name: &str| match name {
            "VOLTA_HOME" => Some(std::ffi::OsString::from("/v")),
            "FNM_DIR" => Some(std::ffi::OsString::from("/f")),
            "PYENV_ROOT" => Some(std::ffi::OsString::from("/py")),
            "ASDF_DATA_DIR" => Some(std::ffi::OsString::new()),
            _ => None,
        };
        let custom = version_manager_dirs(home, &set);
        assert!(custom.contains(&Path::new("/v").join("bin")));
        assert!(custom.contains(&Path::new("/py").join("shims")));
        assert!(custom.contains(&Path::new("/f").join("aliases").join("default").join("bin")));
        assert!(!custom.iter().any(|d| d.starts_with(home.join(".fnm"))), "FNM_DIR replaces the defaults");
        // An empty variable is the default, not the current directory.
        assert!(custom.contains(&home.join(".asdf").join("shims")));
    }

    #[test]
    fn supplemental_paths_cover_all_supported_os_families() {
        let home = Path::new("/home/alice");
        let unix = supplemental_path_dirs_for(OsKind::Unix, home, None, None, None);
        assert!(unix.contains(&home.join(".local/bin")));
        assert!(unix.contains(&home.join(".cargo/bin")));
        assert!(unix.contains(&home.join(".opencode/bin")));
        assert!(unix.contains(&home.join(".openclaw/bin")));

        let mac = supplemental_path_dirs_for(OsKind::Macos, home, None, None, None);
        assert!(mac.contains(&PathBuf::from("/opt/homebrew/bin")));
        assert!(mac.contains(&PathBuf::from("/Library/TeX/texbin")));
        assert!(mac.contains(&home.join(".docker").join("bin")));
        assert!(mac.contains(&home.join(".orbstack").join("bin")));
        assert!(mac.contains(&PathBuf::from("/Applications/Docker.app/Contents/Resources/bin")));
        assert!(mac.contains(&PathBuf::from(MACOS_OLLAMA_CLI_DIR)));
        assert!(!unix.contains(&PathBuf::from(MACOS_OLLAMA_CLI_DIR)));
        // The container dirs are the Mac's alone: Linux keeps its list unchanged.
        assert!(!unix.contains(&home.join(".docker").join("bin")));
        assert!(!unix.contains(&home.join(".orbstack").join("bin")));

        let windows = supplemental_path_dirs_for(
            OsKind::Windows,
            Path::new(r"C:\Users\alice"),
            Some(OsStr::new(r"C:\Users\alice\AppData\Local")),
            Some(OsStr::new(r"C:\Users\alice\AppData\Roaming")),
            Some(OsStr::new(r"C:\Program Files")),
        );
        assert!(windows
            .iter()
            .any(|path| path.ends_with(Path::new("Microsoft/WindowsApps"))));
        assert!(windows.iter().any(|path| path.ends_with(Path::new("npm"))));
        assert!(windows
            .iter()
            .any(|path| path.ends_with(Path::new("Programs/Ollama"))));
        assert!(windows
            .iter()
            .any(|path| path.ends_with(Path::new("Programs/MiKTeX/miktex/bin/x64"))));
        assert!(windows
            .iter()
            .any(|path| path.ends_with(Path::new("Programs/OpenAI/Codex/bin"))));
        assert!(windows.iter().any(|path| {
            path.starts_with(r"C:\Program Files")
                && path.ends_with(Path::new("MiKTeX/miktex/bin/x64"))
        }));
        assert!(windows.iter().any(|path| path.ends_with(Path::new("Microsoft/WinGet/Links"))));
        assert!(windows.iter().any(|path| path.ends_with(Path::new("Docker/Docker/resources/bin"))));
        assert!(windows.iter().any(|path| path.ends_with(Path::new("OpenVPN/bin"))));
    }

    #[test]
    fn winget_node_is_searched_after_path_on_windows_only() {
        let pf = OsStr::new(r"C:\Program Files");
        assert_eq!(
            fallback_path_dirs_for(OsKind::Windows, Some(pf)),
            vec![PathBuf::from(pf).join("nodejs")]
        );
        assert!(fallback_path_dirs_for(OsKind::Windows, None).is_empty());
        assert!(fallback_path_dirs_for(OsKind::Macos, Some(pf)).is_empty());
        assert!(fallback_path_dirs_for(OsKind::Unix, Some(pf)).is_empty());
        // Never ahead of PATH: a version manager's Node keeps winning.
        let ahead = supplemental_path_dirs_for(OsKind::Windows, Path::new(r"C:\Users\alice"), None, None, Some(pf));
        assert!(!ahead.iter().any(|d| d.ends_with("nodejs")));
    }

    #[test]
    fn windows_resolution_honors_pathext() {
        let dir = PathBuf::from("tools");
        for (ext, expected) in [
            ("EXE", "fmt.exe"),
            ("CMD", "fmt.cmd"),
            ("BAT", "fmt.bat"),
            ("PS1", "fmt.ps1"),
        ] {
            let present = dir.join(expected);
            let pathext = format!(".{ext}");
            let found = resolve_executable_in_dirs(
                OsKind::Windows,
                std::slice::from_ref(&dir),
                "fmt",
                Some(OsStr::new(&pathext)),
                &|path| path == present,
            );
            assert_eq!(found, Some(present));
        }
        let script = dir.join("fmt.ps1");
        let found = resolve_executable_in_dirs(
            OsKind::Windows,
            std::slice::from_ref(&dir),
            "fmt",
            Some(OsStr::new(".EXE;.CMD")),
            &|path| path == script,
        );
        assert_eq!(found, Some(script));
    }

    #[test]
    fn windows_scripts_dispatch_through_their_interpreters() {
        let cmd = command_for_program_for(OsKind::Windows, Path::new(r"C:\tools\fmt.cmd"));
        assert_eq!(cmd.get_program(), "cmd.exe");
        assert!(cmd
            .get_args()
            .any(|arg| arg == OsStr::new(r"C:\tools\fmt.cmd")));

        let ps = command_for_program_for(OsKind::Windows, Path::new(r"C:\tools\fmt.ps1"));
        assert_eq!(ps.get_program(), "powershell.exe");
        assert!(ps
            .get_args()
            .any(|arg| arg == OsStr::new(r"C:\tools\fmt.ps1")));

        let exe = command_for_program_for(OsKind::Windows, Path::new(r"C:\tools\fmt.exe"));
        assert_eq!(exe.get_program(), OsStr::new(r"C:\tools\fmt.exe"));
    }

    /// `command_for_program` sets the child's `PATH`, which would make a bare
    /// name a `fork` of the whole app: the name is resolved first.
    #[cfg(unix)]
    #[test]
    fn a_bare_program_is_resolved_before_its_path_is_set() {
        let cmd = command_for_program(Path::new("sh"));
        assert!(Path::new(cmd.get_program()).is_absolute(), "{:?}", cmd.get_program());
        assert_eq!(Path::new(cmd.get_program()).file_name(), Some(OsStr::new("sh")));
        let kept = command_for_program(Path::new("/no/such/dir/tool"));
        assert_eq!(kept.get_program(), OsStr::new("/no/such/dir/tool"));
    }

    #[cfg(unix)]
    #[test]
    fn spawn_reaped_then_reports_the_exit_to_the_callback() {
        for (bin, want) in [("true", true), ("false", false)] {
            let (tx, rx) = std::sync::mpsc::channel();
            let pid = spawn_reaped_then(Command::new(bin), move |ok| {
                let _ = tx.send(ok);
            })
            .expect("spawn");
            assert!(pid > 0);
            assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(10)), Ok(want), "{bin}");
        }
    }

    /// `ssh` runs a config's `Match exec` in a child of its own: a deadline
    /// that killed `ssh` alone would leave that child running, and the
    /// child's open pipe would hold the readers. The whole group goes.
    #[cfg(target_os = "linux")]
    #[test]
    fn output_within_kills_the_childs_own_children_at_the_deadline() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        let mut hung = Command::new("sh");
        hung.arg("-c").arg(format!("sleep 300 & echo $! > '{}'; wait", pid_file.display()));
        let started = std::time::Instant::now();
        let error = output_within(hung, std::time::Duration::from_millis(300)).expect_err("deadline");
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
        let pid: u32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        // Dead: gone from the table, or a zombie (`Z`) or dying (`X`) task
        // waiting for its new parent. A loaded CI runner (the whole suite
        // in parallel) can take seconds to schedule the killed task's exit,
        // so the wait is generous; a live state is reported on failure.
        let state = |pid: u32| {
            std::fs::read_to_string(format!("/proc/{pid}/stat"))
                .ok()
                .and_then(|stat| stat.rsplit(") ").next().and_then(|rest| rest.chars().next()))
        };
        let gone = |pid: u32| state(pid).is_none_or(|s| matches!(s, 'Z' | 'X' | 'x'));
        let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !gone(pid) && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(gone(pid), "the backgrounded sleep {pid} outlived the deadline (state {:?})", state(pid));
    }

    /// A bare name is spawned by the path `execvp` would pick, so the
    /// standard library can `posix_spawn` it instead of forking the whole app
    /// (`command_on_path`); the child still sees the bare name as `argv[0]`.
    #[cfg(target_os = "linux")]
    #[test]
    fn command_no_window_spawns_a_bare_name_by_its_path() {
        let mut cmd = command_no_window("sh");
        assert!(Path::new(cmd.get_program()).is_absolute(), "{:?}", cmd.get_program());
        assert_eq!(Path::new(cmd.get_program()).file_stem(), Some(OsStr::new("sh")));
        let out = cmd.args(["-c", "cat /proc/$$/cmdline"]).output().expect("sh");
        assert!(out.stdout.starts_with(b"sh\0-c\0"), "{:?}", String::from_utf8_lossy(&out.stdout));
    }

    /// `execvp`'s answer, or none: first executable regular file wins; a
    /// non-executable file, a directory, a name with a separator and a PATH
    /// with a relative entry (cwd-dependent) all leave the lookup to the child.
    #[cfg(unix)]
    #[test]
    fn program_on_path_answers_what_execvp_would_run() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let (plain, dirs, exec) = (root.path().join("plain"), root.path().join("dirs"), root.path().join("exec"));
        for dir in [&plain, &dirs, &exec] {
            fs::create_dir(dir).unwrap();
        }
        fs::write(plain.join("tool"), "").unwrap();
        fs::create_dir(dirs.join("tool")).unwrap();
        fs::write(exec.join("tool"), "").unwrap();
        fs::set_permissions(exec.join("tool"), fs::Permissions::from_mode(0o755)).unwrap();
        let path = std::env::join_paths([&plain, &dirs, &exec]).unwrap();
        assert_eq!(program_on_path(OsStr::new("tool"), &path), Some(exec.join("tool")));
        assert_eq!(program_on_path(OsStr::new("missing"), &path), None);
        assert_eq!(program_on_path(OsStr::new("exec/tool"), &path), None);
        assert_eq!(program_on_path(OsStr::new(""), &path), None);
        let relative = std::env::join_paths([PathBuf::from("bin"), exec.clone()]).unwrap();
        assert_eq!(program_on_path(OsStr::new("tool"), &relative), None);
    }

    /// `setpriv` arms the death signal and then execs the program, so the
    /// child is armed once its name is the program's: a thread that ended
    /// before that would leave nothing to signal.
    #[cfg(target_os = "linux")]
    pub(crate) fn wait_until_armed(child: &std::process::Child, comm: &str) {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::fs::read_to_string(format!("/proc/{}/comm", child.id())).is_ok_and(|name| name.trim() != comm) {
            assert!(std::time::Instant::now() < until, "the wrapper never exec'd {comm}");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    /// A missing program is still the spawn's `NotFound`, not a `setpriv`
    /// exit status; one that is there is wrapped.
    #[cfg(target_os = "linux")]
    #[test]
    fn die_with_parent_wraps_only_a_program_that_is_there() {
        if spawn_wrapper("setpriv").is_none() {
            eprintln!("skipped: no setpriv");
            return;
        }
        for missing in ["no-such-binary-for-this-test", "/no/such/dir/tool"] {
            let mut kept = die_with_parent(Command::new(missing));
            assert_eq!(kept.get_program(), OsStr::new(missing));
            assert_eq!(kept.spawn().expect_err("spawn").kind(), std::io::ErrorKind::NotFound);
        }
        let wrapped = die_with_parent(Command::new("sh"));
        assert_eq!(Path::new(wrapped.get_program()).file_name(), Some(OsStr::new("setpriv")));
    }

    /// The death signal still holds without `pre_exec`: a child started
    /// through `die_with_parent` is killed once its spawning thread is gone.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_die_with_parent_child_dies_with_its_spawning_thread() {
        if spawn_wrapper("setpriv").is_none() {
            eprintln!("skipped: no setpriv");
            return;
        }
        let mut child = std::thread::spawn(|| {
            let mut cmd = Command::new("sleep");
            cmd.arg("30").env("DIE_WITH_PARENT_PROBE", "1");
            let child = die_with_parent(cmd).spawn().unwrap();
            wait_until_armed(&child, "sleep");
            child
        })
        .join()
        .unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                use std::os::unix::process::ExitStatusExt;
                assert_eq!(status.signal(), Some(libc::SIGKILL), "{status:?}");
                return;
            }
            assert!(std::time::Instant::now() < until, "the child outlived its spawning thread");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// Source scan: a `pre_exec` hook makes `Command::spawn` `fork` the whole
    /// app, which on a multi-GB process stalls every other thread (the window
    /// included) for up to seconds per spawn (`command_on_path`). App-process
    /// code spawns without one; the allowed files run in a small process of
    /// their own or say where they do it why they still need it. A pty
    /// slave's `spawn_command` is one too (`portable-pty` runs a hook in it):
    /// `terminal::pty_child` is the one way to start a program in a pty.
    #[test]
    fn no_pre_exec_in_app_process_code() {
        const PRE_EXEC_ALLOWED: &[&str] = &[
            // The shell-tab shim is its own small process.
            "agent_shim.rs",
        ];
        const SPAWN_COMMAND_ALLOWED: &[&str] = &["pty_child.rs"];
        let (mut pre_exec, mut spawn_command) = (Vec::new(), Vec::new());
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut todo = vec![manifest.join("src"), manifest.join("..").join("src-core").join("src")];
        while let Some(dir) = todo.pop() {
            for entry in fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                let name = path.file_name().and_then(OsStr::to_str).unwrap_or_default().to_string();
                if path.is_dir() {
                    if name != "tests" {
                        todo.push(path);
                    }
                    continue;
                }
                if !name.ends_with(".rs") || name == "tests.rs" {
                    continue;
                }
                let text = fs::read_to_string(&path).unwrap();
                // Production code only: stop at the file's test module.
                let body = text.split("#[cfg(test)]").next().unwrap_or_default();
                let body = body.split("#[cfg(all(test").next().unwrap_or_default();
                if body.contains(".pre_exec(") && !PRE_EXEC_ALLOWED.contains(&name.as_str()) {
                    pre_exec.push(path.display().to_string());
                }
                if body.contains(".spawn_command(") && !SPAWN_COMMAND_ALLOWED.contains(&name.as_str()) {
                    spawn_command.push(path.display().to_string());
                }
            }
        }
        assert!(pre_exec.is_empty(), "pre_exec in app-process code (forks the whole app): {pre_exec:?}");
        assert!(spawn_command.is_empty(), "a pty spawn outside terminal::pty_child (forks the whole app): {spawn_command:?}");
    }

    /// A process that leaves the group and keeps a pipe open cannot hold a
    /// call whose child has already answered.
    #[cfg(target_os = "linux")]
    #[test]
    fn output_within_does_not_wait_on_a_pipe_a_runaway_holds() {
        let mut quick = Command::new("sh");
        quick.args(["-c", "printf out; setsid sleep 6 & exit 0"]);
        let started = std::time::Instant::now();
        let out = output_within(quick, std::time::Duration::from_secs(10)).expect("output");
        assert!(out.status.success());
        assert_eq!(out.stdout, b"out", "what came before the grace is kept");
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
    }

    #[cfg(unix)]
    #[test]
    fn fire_and_forget_children_are_reaped() {
        let mut cmd = command_no_window("sh");
        cmd.args(["-c", "exit 0"]);
        let pid = spawn_reaped(cmd).expect("spawn");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while std::time::Instant::now() < deadline {
            let result =
                unsafe { libc::waitpid(pid as libc::pid_t, std::ptr::null_mut(), libc::WNOHANG) };
            if result == -1 {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("background waiter did not reap pid {pid}");
    }

    #[test]
    fn cross_device_is_recognized_by_kind_on_every_os() {
        let e = std::io::Error::from(std::io::ErrorKind::CrossesDevices);
        assert!(is_cross_device(&e));
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(!is_cross_device(&denied));
    }

    #[cfg(unix)]
    #[test]
    fn cross_device_raw_codes_on_unix() {
        // EXDEV.
        assert!(is_cross_device(&std::io::Error::from_raw_os_error(18)));
        // EEXIST — the code Windows uses for ERROR_NOT_SAME_DEVICE. Treating it as
        // cross-device here would copy over an existing destination.
        assert!(!is_cross_device(&std::io::Error::from_raw_os_error(17)));
        // ENOTEMPTY / EACCES.
        assert!(!is_cross_device(&std::io::Error::from_raw_os_error(39)));
        assert!(!is_cross_device(&std::io::Error::from_raw_os_error(13)));
    }

    #[cfg(windows)]
    #[test]
    fn cross_device_raw_codes_on_windows() {
        let not_same_device = std::io::Error::from_raw_os_error(17);
        assert!(is_cross_device(&not_same_device));
        // Checks std's own mapping on the windows-latest job.
        assert_eq!(not_same_device.kind(), std::io::ErrorKind::CrossesDevices);
        // ERROR_SHARING_VIOLATION: a file inside is open — must surface.
        assert!(!is_cross_device(&std::io::Error::from_raw_os_error(32)));
    }

    #[test]
    fn resolve_offpath_binary_ignores_qualified_names() {
        // A name carrying a path separator is already explicit — leave it alone.
        assert_eq!(resolve_offpath_binary("/usr/bin/vibe"), None);
        assert_eq!(resolve_offpath_binary(r"C:\tools\vibe.exe"), None);
        assert_eq!(resolve_offpath_binary(""), None);
    }

    /// #861: a helper planted in a user-writable dir listed first never wins
    /// over the trusted system copy, and a qualified name is not looked up.
    #[test]
    fn a_planted_user_helper_never_shadows_the_system_copy() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("home/.local/bin");
        let system = tmp.path().join("usr/bin");
        for dir in [&user, &system] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("git"), "#!/bin/sh\n").unwrap();
        }
        let trusted = |p: &Path| p.starts_with(&system) && p.is_file();
        let dirs = [user.clone(), system.clone()];
        assert_eq!(first_trusted_in(&dirs, "git", &trusted), Some(system.join("git")));
        assert_eq!(first_trusted_in(&dirs, "bwrap", &trusted), None);
        assert_eq!(first_trusted_in(&dirs, "../usr/bin/git", &trusted), None);
        assert_eq!(first_trusted_in(&dirs, "", &trusted), None);
    }

    #[test]
    fn windows_helpers_are_looked_up_in_the_admin_dirs_in_order() {
        let pf = Path::new(r"C:\Program Files");
        let sys = Path::new(r"C:\Windows").join("System32");
        assert_eq!(
            windows_system_bin_dirs(Some(OsStr::new(r"C:\Program Files")), Some(OsStr::new(r"C:\Windows"))),
            vec![
                pf.join("Git").join("cmd"),
                pf.join("Git").join("bin"),
                sys.join("OpenSSH"),
                sys.join("WindowsPowerShell").join("v1.0"),
                sys.clone(),
            ]
        );
        // An unset or empty variable drops its dirs; it never means "here".
        assert_eq!(windows_system_bin_dirs(None, Some(OsStr::new(""))), Vec::<PathBuf>::new());
        assert_eq!(windows_system_bin_dirs(Some(OsStr::new("")), Some(OsStr::new(r"C:\Windows"))).len(), 3);
    }

    /// NixOS: `pkexec` elevates only as its setuid wrapper, so the wrappers
    /// are looked in before the system profile's plain store copy.
    #[cfg(unix)]
    #[test]
    fn nixos_setuid_wrappers_come_before_the_system_profile() {
        let at = |dir: &str| SYSTEM_BIN_DIRS.iter().position(|d| *d == dir).unwrap();
        assert!(at("/run/wrappers/bin") < at("/run/current-system/sw/bin"));
    }

    #[cfg(unix)]
    #[test]
    fn helpers_come_from_root_owned_system_dirs_only() {
        use std::os::unix::fs::MetadataExt;
        // Not a helper: left to the ordinary PATH lookup.
        assert_eq!(helper_program(OsStr::new("claude")), None);
        assert_eq!(helper_program(OsStr::new("/usr/bin/git")), None);
        // A file this (non-root) user owns is never trusted, wherever it sits.
        let tmp = tempfile::tempdir().unwrap();
        let planted = tmp.path().join("git");
        std::fs::write(&planted, "#!/bin/sh\n").unwrap();
        if std::fs::metadata(&planted).unwrap().uid() != 0 {
            assert!(!root_owned_file(&planted));
        }
        // Whatever the host has: a hit is under a system dir, never home, and
        // the spawned program is that absolute path.
        for bin in TRUSTED_HELPERS.iter().chain(&["bwrap"]) {
            if let Some(found) = system_executable(bin) {
                assert!(SYSTEM_BIN_DIRS.iter().any(|d| found.starts_with(d)), "{found:?}");
                assert!(!found.starts_with(home_dir()), "{found:?}");
                if TRUSTED_HELPERS.contains(bin) {
                    assert_eq!(command_no_window(bin).get_program(), found.as_os_str());
                }
            }
        }
    }

    #[test]
    fn app_home_for_honors_override() {
        let dir = app_home_for(|key| {
            (key == crate::app_env!("HOME")).then(|| concat!("/tmp/", crate::app_slug!(), "-sandbox").to_string())
        });
        assert_eq!(dir, PathBuf::from(concat!("/tmp/", crate::app_slug!(), "-sandbox")));
    }

    /// The leaf this machine's home tree has: the current name, or the old
    /// one where an install made before the rename still keeps its tree there
    /// (the resolution rule itself is tested on a temp home below).
    fn home_tree_leaf() -> String {
        let tree = app_home_in(&crate::brand::PAIR, |_| None, &home_dir());
        let leaf = tree.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        assert!(leaf == crate::brand::HOME_DIR_NAME || leaf == crate::brand::LEGACY_HOME_DIR_NAME, "{tree:?}");
        leaf
    }

    #[test]
    fn app_home_for_ignores_empty_override() {
        // An empty override means unset, same as the state dir's rule.
        let dir = app_home_for(|key| (key == crate::app_env!("HOME")).then(String::new));
        assert_eq!(dir, home_dir().join(home_tree_leaf()));
    }

    /// A fresh machine gets the tree under the current name; an install made
    /// under the old name keeps its tree where it is (moving the user's
    /// projects is a step only the user starts); once both exist the current
    /// one wins unless it holds no file and the old one does; and the old
    /// variable still redirects it.
    #[test]
    fn the_home_tree_is_the_current_name_unless_only_the_old_one_exists() {
        let pair = crate::brand::PAIR;
        let home = tempfile::tempdir().unwrap();
        let current = home.path().join(crate::brand::HOME_DIR_NAME);
        assert_eq!(app_home_in(&pair, |_| None, home.path()), current);
        if !pair.renamed() {
            return;
        }
        let old = home.path().join(crate::brand::LEGACY_HOME_DIR_NAME);
        std::fs::create_dir(&old).unwrap();
        assert_eq!(app_home_in(&pair, |_| None, home.path()), old);
        std::fs::create_dir(&current).unwrap();
        assert_eq!(app_home_in(&pair, |_| None, home.path()), current);
        // A fileless current tree (a stray `mkdir`, an empty `root/`, a box
        // farm's symlink) loses to an old tree with the user's files in it.
        std::fs::create_dir_all(old.join("projects").join("p")).unwrap();
        std::fs::write(old.join("projects").join("p").join("notes.md"), "x").unwrap();
        std::fs::create_dir_all(current.join("root")).unwrap();
        std::fs::create_dir_all(current.join("boxes")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(old.join("projects").join("p").join("notes.md"), current.join("boxes").join("p")).unwrap();
        assert_eq!(app_home_in(&pair, |_| None, home.path()), old);
        // One real file in it and the current tree wins again.
        std::fs::write(current.join("root").join("todo.txt"), "x").unwrap();
        assert_eq!(app_home_in(&pair, |_| None, home.path()), current);
        let old_var = crate::brand::LEGACY.env_name("HOME");
        assert_eq!(
            app_home_in(&pair, |key| (key == old_var).then(|| "/elsewhere".to_string()), home.path()),
            PathBuf::from("/elsewhere")
        );
    }

    #[test]
    fn boxes_root_ends_with_boxes_under_app() {
        let dir = boxes_root();
        let last = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
        assert_eq!(last, "boxes", "boxes_root must end in 'boxes': {dir:?}");
        let parent = dir
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .unwrap_or("");
        assert_eq!(parent, home_tree_leaf(), "boxes_root sits in the home tree");
    }

    #[test]
    fn archive_root_ends_with_archive_under_app() {
        let dir = archive_root();
        let last = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
        assert_eq!(
            last, "archive",
            "archive_root must end in 'archive': {dir:?}"
        );
        let parent = dir
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            .unwrap_or("");
        assert_eq!(parent, home_tree_leaf(), "archive_root sits in the home tree");
    }
}
