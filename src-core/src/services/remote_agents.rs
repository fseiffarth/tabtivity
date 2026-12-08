//! Detect-and-bootstrap recipes for remote agent CLIs.
//!
//! A remote agent (#28b) runs *on* the remote host, so its CLI must exist there.
//! Rather than a separate install step, we fold a tiny POSIX-sh prelude into the
//! remote command (`ssh_exec::remote_command`): inside the remote login shell,
//! `command -v <bin>` is probed and, if missing, a **userspace** (no sudo)
//! installer runs before the agent is exec'd. Progress and any first-run
//! `login` happen live in the PTY; an install failure prints an actionable
//! manual hint and aborts (`exit 127`) before exec.
//!
//! Recipes are matched by the spawn's command base name. Unknown commands get no
//! prelude — we never try to install something we don't recognise.
//!
//! # Why this table exists next to `commands::agents::AGENTS`
//!
//! It is the same question asked in a place that may not reach the answer: this
//! is a `services/` module (`AppHandle`-free, no command layer beneath it), and
//! the string it needs is a *fragment of a remote shell script*, not the
//! platform-dispatched, event-emitting local installer `commands::agents` runs.
//! So the fact is restated here rather than imported upward.
//!
//! Two tables that mean the same thing drift, and this pair already had: this
//! one installed Claude with `npm install -g @anthropic-ai/claude-code` while
//! the shipped registry had moved to the official `install.sh`, so a remote
//! bootstrap and a local one put *different* binaries on two machines the user
//! thinks are running the same agent. The guard against a repeat is a tripwire
//! test in `commands::agents` that fails whenever a row here names a `bin` the
//! registry doesn't have, or an `install` its Unix row disagrees with.
//!
//! **Every recipe must be installable without `sudo`**, which is what decides
//! membership rather than "is it a known agent": a remote is typically a shared
//! login node where the user has a home directory and nothing else. An agent
//! whose only installer needs root belongs in no row at all — an unknown command
//! runs with no prelude and simply reports `command not found`, which is honest,
//! where a prelude would print a password prompt into an agent's PTY.

use crate::brand::SLUG;
/// A known agent CLI and how to detect / install it on a remote host.
pub struct AgentRecipe {
    /// Executable probed with `command -v` and finally exec'd.
    pub bin: &'static str,
    /// POSIX-sh install command, userspace (no sudo), run when `bin` is absent.
    pub install: &'static str,
    /// Hint shown if auto-install fails, so the user can fix it by hand.
    pub manual_hint: &'static str,
}

/// The recipe table. Each `bin`/`install` pair mirrors the same agent's Unix row
/// in `commands::agents::AGENTS` — see the module header for why it is restated
/// and what stops the two from drifting.
///
/// The `npm -g` rows are the ones with a real failure mode worth the hint: a
/// host whose Node came from the system package manager has a root-owned global
/// prefix, so the install fails on permissions with the user's home untouched.
/// nvm/fnm/Volta hosts (the common case on a cluster, and what the login-shell
/// wrap in `ssh_exec::remote_command` exists to pick up) install fine.
static RECIPES: &[AgentRecipe] = &[
    AgentRecipe {
        bin: "claude",
        install: "curl -fsSL https://claude.ai/install.sh | bash",
        manual_hint: "curl -fsSL https://claude.ai/install.sh | bash \
                      (see https://docs.anthropic.com/en/docs/claude-code/setup)",
    },
    AgentRecipe {
        bin: "codex",
        install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        manual_hint: "curl -fsSL https://chatgpt.com/codex/install.sh | sh \
                      (see https://github.com/openai/codex)",
    },
    AgentRecipe {
        bin: "agy",
        install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        manual_hint: "curl -fsSL https://antigravity.google/cli/install.sh | bash \
                      (see https://antigravity.google/docs/cli/install/)",
    },
    AgentRecipe {
        bin: "gemini",
        install: "npm install -g @google/gemini-cli",
        manual_hint: "npm install -g @google/gemini-cli (needs a writable npm \
                      prefix - with a system-packaged Node, install nvm first; \
                      see https://github.com/google-gemini/gemini-cli)",
    },
    AgentRecipe {
        bin: "vibe",
        install: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
        manual_hint: "curl -LsSf https://mistral.ai/vibe/install.sh | bash (see \
                      https://docs.mistral.ai/getting-started/quickstarts/vibe-code/install-cli)",
    },
    AgentRecipe {
        bin: "opencode",
        install: "curl -fsSL https://opencode.ai/v2/install | bash",
        manual_hint: "curl -fsSL https://opencode.ai/v2/install | bash \
                      (see https://opencode.ai/v2/docs/)",
    },
];

/// Look up the recipe for a spawn command, matching on its base name so an
/// absolute path (`/usr/bin/claude`) still resolves. `None` for unknown
/// commands.
pub fn recipe_for(cmd: &str) -> Option<&'static AgentRecipe> {
    let base = cmd.rsplit('/').next().unwrap_or(cmd);
    RECIPES.iter().find(|r| r.bin == base)
}

/// Every recipe, for the tripwire in `commands::agents` that keeps this table and
/// the install registry from disagreeing about one agent.
pub fn recipes() -> &'static [AgentRecipe] {
    RECIPES
}

/// Build the POSIX-sh prelude that guarantees `recipe.bin` is present —
/// installing it userspace if needed — before the caller exec's it, run inside
/// the remote login shell. Probes once, installs if missing, then probes again
/// and aborts with `exit 127` + a manual hint if it is still absent. Returned as
/// a single `;`-joined line so it can be embedded in `$SHELL -lc '<…>'`.
///
/// `hash -r` between the two probes is what makes the second one *mean*
/// something: an installer that drops a binary into a directory already on
/// `PATH` is invisible to a shell that cached the lookup for that name, so
/// without it a successful install could still be reported as a failure.
pub fn bootstrap_prelude(recipe: &AgentRecipe) -> String {
    let AgentRecipe {
        bin,
        install,
        manual_hint,
    } = recipe;
    format!(
        "command -v {bin} >/dev/null 2>&1 || \
         {{ echo '{SLUG}: {bin} not found on remote, installing...'; {install}; \
         hash -r 2>/dev/null || true; }}; \
         command -v {bin} >/dev/null 2>&1 || \
         {{ echo '{SLUG}: {bin} not found and auto-install failed - install it manually: \
         {manual_hint}' >&2; exit 127; }}"
    )
}

/// Launcher dirs (relative to a home) a remote recipe's installer may drop its
/// binary into, put first on `PATH` once an agent folder stands in for the home.
/// A subset of `agent_install::bin_dirs_for`'s Unix list (the rows of agents that
/// have a recipe above); a test there keeps the two from drifting.
pub const LAUNCHER_DIRS: &[&str] = &[".local/bin", "npm/bin", ".bun/bin", ".cargo/bin", ".opencode/bin"];

/// Name of the folder inside a host's agent folder that stands in for `$HOME`.
fn home_leaf() -> String {
    format!("{SLUG}-agent-home")
}

/// Check and normalise the agent folder a user typed for a host: `Ok(None)` for a
/// blank one (cleared), the trimmed absolute path otherwise. It is an absolute
/// path on the *host* (a `~` would be the very home the user is trying to avoid),
/// without control characters or `..` parts, and not the root.
pub fn clean_agent_dir(dir: &str) -> Result<Option<String>, String> {
    let t = dir.trim();
    if t.is_empty() {
        return Ok(None);
    }
    if !t.starts_with('/') {
        return Err("the agent folder must be an absolute path on the machine (starting with /)".into());
    }
    if t.chars().any(char::is_control) {
        return Err("the agent folder contains a control character".into());
    }
    if t.split('/').any(|part| part == "..") {
        return Err("the agent folder must not contain \"..\"".into());
    }
    let t = t.trim_end_matches('/');
    if t.is_empty() {
        return Err("the agent folder must not be the root".into());
    }
    Ok(Some(t.to_string()))
}

/// The folder that stands in for `$HOME` for agents on a host whose agent folder
/// is `dir` (already [`clean_agent_dir`]ed). Everything an agent CLI keeps in its
/// home - the binary an installer drops under `~/.local`, `~/.claude`, `~/.codex`,
/// its login - lands below it.
pub fn agent_home_in(dir: &str) -> String {
    format!("{dir}/{}", home_leaf())
}

/// `s` as one single-quoted POSIX-sh word.
fn sh_word(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The POSIX-sh prelude that points an agent (and the installer in front of it) at
/// `home` instead of the login's home, for a host whose quota the real home
/// cannot take. Run inside the remote login shell, *after* it has set up `PATH`
/// from the real home's profile (so nvm/pyenv still resolve), and before the
/// install probe:
///
/// - `HOME` becomes `home`, kept private to the login: created if missing
///   under `umask 077` (in a subshell, so the agent's own umask stays), then
///   refused unless it is a folder, not a link, and owned by the login (in a
///   folder others can write, another account could have made it first and
///   planted hooks or a binary first on `PATH`), then set to mode 700, which
///   also tightens a home an older build left open. Any failure aborts the
///   tab. Only the home itself is checked: the agent folder above it is the
///   user's choice;
/// - the `XDG_*` bases an environment may pin to the real home are dropped, so
///   they cannot pull a CLI back there;
/// - `.ssh`, `.gitconfig` and `.config/git` of the real home are *linked* in
///   (never copied, never replaced), so `git` and `ssh` inside the agent still
///   find the user's keys and identity;
/// - `npm -g` gets a prefix under `home`, and the launcher dirs
///   ([`LAUNCHER_DIRS`]) come first on `PATH`, so a CLI installed there wins over
///   none and is found on every later launch.
///
/// A CLI already installed in the real home is still found (it stays on `PATH`
/// behind these); it just runs with its login and sessions in `home`.
pub fn home_prelude(home: &str) -> String {
    home_prelude_expr(&sh_word(home))
}

/// The folder name of a host's home for agent tabs on a model server there
/// (`docs/remote_runtime_chat_plan_part2.md` decision 6): the host twin of the
/// local `.local` home, apart from [`home_leaf`]'s, so such a tab never shares
/// a config, a login or a session store with the host's ordinary agent tabs.
fn local_home_leaf() -> String {
    format!("{SLUG}-agent-home-local")
}

/// Where a host home sits: an absolute folder on the host, or a path relative
/// to the login's own home (where SFTP starts, and what `$HOME` is before the
/// swap).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HomeAt {
    /// Below the machine's agent folder (already [`clean_agent_dir`]ed).
    Abs(String),
    /// Below the login's home, by this relative path.
    UnderLogin(String),
}

impl HomeAt {
    /// The path as SFTP takes it: absolute, or relative to the login's home.
    pub fn sftp_path(&self) -> String {
        match self {
            HomeAt::Abs(path) | HomeAt::UnderLogin(path) => path.clone(),
        }
    }

    /// The folder as one POSIX-sh word, evaluated before the swap (so a
    /// relative one is below the login's `$HOME`).
    fn shell_expr(&self) -> String {
        match self {
            HomeAt::Abs(path) => sh_word(path),
            HomeAt::UnderLogin(rel) => format!("\"$HOME\"/{}", sh_word(rel)),
        }
    }
}

/// The home of a host's model-server agent tabs: `<agent folder>/<slug>-agent-home-local`
/// when the machine has an agent folder (`agent_dir`, already
/// [`clean_agent_dir`]ed), else `~/.local/share/<slug>/<slug>-agent-home-local`.
pub fn local_agent_home(agent_dir: Option<&str>) -> HomeAt {
    match agent_dir {
        Some(dir) => HomeAt::Abs(format!("{dir}/{}", local_home_leaf())),
        None => HomeAt::UnderLogin(format!(".local/share/{SLUG}/{}", local_home_leaf())),
    }
}

/// [`home_prelude`] for a [`HomeAt`].
pub fn home_prelude_at(home: &HomeAt) -> String {
    home_prelude_expr(&home.shell_expr())
}

/// [`home_prelude`] with the new home as a shell expression (already quoted).
fn home_prelude_expr(home: &str) -> String {
    let path: String = LAUNCHER_DIRS.iter().map(|d| format!("\"$HOME/{d}\":")).collect();
    format!(
        "__real_home=\"$HOME\"; export HOME={home}; \
         if [ -L \"$HOME\" ]; then echo '{SLUG}: the agent folder is a link, not a folder of this login - remove it or choose another agent folder:' \"$HOME\" >&2; exit 1; fi; \
         (umask 077; mkdir -p \"$HOME\") 2>/dev/null || {{ echo '{SLUG}: cannot create the agent folder' \"$HOME\" >&2; exit 1; }}; \
         if [ ! -d \"$HOME\" ] || [ -L \"$HOME\" ] || [ ! -O \"$HOME\" ]; then echo '{SLUG}: the agent folder is a link or belongs to another account - remove it or choose another agent folder:' \"$HOME\" >&2; exit 1; fi; \
         chmod 700 \"$HOME\" 2>/dev/null || {{ echo '{SLUG}: cannot make the agent folder private' \"$HOME\" >&2; exit 1; }}; \
         unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME; \
         for __l in .ssh .gitconfig .config/git; do \
         if [ -e \"$__real_home/$__l\" ] && [ ! -e \"$HOME/$__l\" ] && [ ! -L \"$HOME/$__l\" ]; then \
         mkdir -p \"$HOME/$(dirname \"$__l\")\" 2>/dev/null && ln -s \"$__real_home/$__l\" \"$HOME/$__l\" 2>/dev/null; fi; done; \
         export NPM_CONFIG_PREFIX=\"$HOME/npm\"; export PATH={path}\"$PATH\"",
    )
}

// ── Agent tabs on a model server of the host (part 2, step 2b) ─────────────

/// One argument the CLI gets after its launch line: plain, or a path below
/// the swapped `$HOME` (known only on the host when the home is the login's).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostArg {
    Plain(String),
    /// `prefix` then `$HOME/rel`, then `suffix`, as one word.
    UnderHome { prefix: String, rel: String, suffix: String },
}

impl HostArg {
    /// The argument as one POSIX-sh word (after the home swap).
    pub fn shell_word(&self) -> String {
        match self {
            HostArg::Plain(arg) => sh_word(arg),
            HostArg::UnderHome { prefix, rel, suffix } => format!("{}\"$HOME\"{}{}", sh_word(prefix), sh_word(&format!("/{rel}")), sh_word(suffix)),
        }
    }
}

/// What an agent tab on the host's model server needs set in its login shell,
/// right before `exec` (decision 7): the home, the files written below it, the
/// variables set and cleared, the arguments after the launch line, and the
/// variable the runtime's key goes into. Holds no secret: the key itself rides
/// ssh's environment channel as `carrier` and is moved by the script.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostWiring {
    pub home: HomeAt,
    /// `(path relative to the home, content)`, each written whole.
    pub files: Vec<(String, String)>,
    pub set: Vec<(String, String)>,
    pub unset: Vec<String>,
    /// Every variable whose name starts with one of these is cleared.
    pub unset_prefixes: Vec<String>,
    pub extra_args: Vec<HostArg>,
    /// The variable the CLI reads the key from, when the runtime has one.
    pub key_var: Option<String>,
    /// The ssh environment channel's name for the key (`LC_*`).
    pub carrier: String,
}

/// Whether `name` is a plain variable name (`[A-Za-z_][A-Za-z0-9_]*`).
fn var_name_ok(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The sentence a tab stops with when its runtime has a key and the host
/// dropped it on the way (sshd `AcceptEnv`, tmux older than 3.0).
pub fn key_not_delivered_sentence() -> String {
    format!(
        "{SLUG}: the model server's API key did not reach this machine (its SSH server or tmux dropped it), so the agent was not started (local_runtime_key_not_delivered)"
    )
}

/// The script of a [`HostWiring`], one `; `-joined POSIX-sh line for the
/// `-lc` script after the home swap and the bootstrap. In order: the key taken
/// off its carrier into a shell variable (the carrier unset, and cleared from
/// a tmux server's environments), the stop of decision 9 when a key is
/// expected and none came; each file written under `umask 077` in a subshell
/// through a fresh `.tmp` (a planted one removed) moved over the old; the
/// unsets, the exports, and last the key into its variable. Every value is
/// single-quoted; no secret is in it. `None` for a variable name that is not
/// plain or a file path that is absolute or climbs.
pub fn host_wiring_script(w: &HostWiring) -> Option<String> {
    host_wiring_parts(w).map(|(intake, rest)| format!("{intake}; {rest}"))
}

/// [`host_wiring_script`] in its two halves, for a caller that runs something
/// between them: the key's intake (off the carrier into a shell variable no
/// child inherits, the carrier unset and cleared from tmux, the stop when a
/// key is expected and none came), and the rest. The carrier is exported in
/// the tab's shell, so whatever runs before the intake has the key in its
/// environment: the intake goes first in the `-lc` script, ahead of the home
/// swap and of the CLI's installer (`ssh_exec::remote_command_with`).
pub fn host_wiring_parts(w: &HostWiring) -> Option<(String, String)> {
    let names = w.set.iter().map(|(k, _)| k.as_str()).chain(w.unset.iter().map(String::as_str)).chain(w.key_var.as_deref()).chain([w.carrier.as_str()]);
    if !names.into_iter().all(var_name_ok) || !w.unset_prefixes.iter().all(|p| var_name_ok(p)) {
        return None;
    }
    let rel_ok = |rel: &str| !rel.is_empty() && !rel.starts_with('/') && rel.split('/').all(|part| !part.is_empty() && part != "." && part != "..");
    if !w.files.iter().all(|(rel, _)| rel_ok(rel)) {
        return None;
    }
    let carrier = &w.carrier;
    let mut parts: Vec<String> = Vec::new();
    parts.push(format!("__rt_key=\"${{{carrier}:-}}\"; unset {carrier}"));
    parts.push(format!(
        "if [ -n \"${{TMUX:-}}\" ]; then tmux set-environment -g -u {carrier} >/dev/null 2>&1; tmux set-environment -u {carrier} >/dev/null 2>&1; fi"
    ));
    if w.key_var.is_some() {
        parts.push(format!("if [ -z \"$__rt_key\" ]; then echo {} >&2; exit 1; fi", sh_word(&key_not_delivered_sentence())));
    }
    let intake = parts.join("; ");
    let mut parts: Vec<String> = Vec::new();
    for (rel, content) in &w.files {
        let path = format!("\"$HOME\"/{}", sh_word(rel));
        let tmp = format!("\"$HOME\"/{}", sh_word(&format!("{rel}.tmp")));
        let dir = rel.rsplit_once('/').map(|(dir, _)| format!("mkdir -p \"$HOME\"/{} && ", sh_word(dir))).unwrap_or_default();
        parts.push(format!(
            "(umask 077; {dir}rm -f {tmp} && printf %s {} > {tmp} && mv -f {tmp} {path}) || {{ echo {} >&2; exit 1; }}",
            sh_word(content),
            sh_word(&format!("{SLUG}: cannot write {rel} in the agent folder")),
        ));
    }
    if !w.unset_prefixes.is_empty() {
        let alternatives = w.unset_prefixes.join("|");
        parts.push(format!(
            "for __v in $(env | awk -F= '/^({alternatives})[A-Za-z0-9_]*=/ {{ print $1 }}'); do unset \"$__v\"; done; unset __v"
        ));
    }
    if !w.unset.is_empty() {
        parts.push(format!("unset {}", w.unset.join(" ")));
    }
    for (k, v) in &w.set {
        parts.push(format!("export {k}={}", sh_word(v)));
    }
    if let Some(var) = &w.key_var {
        parts.push(format!("export {var}=\"$__rt_key\""));
    }
    parts.push("unset __rt_key".to_string());
    Some((intake, parts.join("; ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blank_agent_folder_clears_and_a_good_one_is_trimmed() {
        assert_eq!(clean_agent_dir("  ").unwrap(), None);
        assert_eq!(clean_agent_dir(" /scratch/me/ ").unwrap().as_deref(), Some("/scratch/me"));
    }

    #[test]
    fn a_bad_agent_folder_is_refused() {
        for bad in ["~/agents", "agents", "/", "///", "/a/../b", "/a\nb", "/a\0b"] {
            assert!(clean_agent_dir(bad).is_err(), "{bad:?} was accepted");
        }
    }

    #[test]
    fn the_agent_home_sits_inside_the_folder() {
        assert_eq!(agent_home_in("/scratch/me"), format!("/scratch/me/{SLUG}-agent-home"));
    }

    #[test]
    fn the_home_prelude_swaps_home_and_keeps_the_real_one_reachable() {
        let p = home_prelude("/scratch/it's/h");
        assert!(p.starts_with("__real_home=\"$HOME\"; export HOME='/scratch/it'\\''s/h';"));
        assert!(p.contains("unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME"));
        // git and ssh still see the user's identity, by link and never by copy.
        for linked in [".ssh", ".gitconfig", ".config/git"] {
            assert!(p.contains(linked), "{linked} is not linked in");
        }
        assert!(p.contains("ln -s") && !p.contains("cp "));
        assert!(p.contains("NPM_CONFIG_PREFIX=\"$HOME/npm\""));
        // Launcher dirs lead the PATH; the old PATH stays behind them.
        assert!(p.ends_with("\"$PATH\""));
        assert!(p.contains("export PATH=\"$HOME/.local/bin\":"));
        assert!(!p.contains('\n'));
    }

    /// Threat model gap 122: the home is made private to the login, in a
    /// subshell so the agent's own umask stays, and refused unless it is a
    /// folder of this login - before anything is linked into it.
    #[test]
    fn the_home_prelude_makes_the_home_private_or_refuses_it() {
        let p = home_prelude("/scratch/me/h");
        let create = p.find("(umask 077; mkdir -p \"$HOME\")").expect("created under umask 077 in a subshell");
        let owned = p.find("[ ! -O \"$HOME\" ]").expect("ownership is checked");
        let private = p.find("chmod 700 \"$HOME\"").expect("the home is made private");
        let first_link = p.find("ln -s").expect("links");
        assert!(create < owned && owned < private && private < first_link, "{p}");
        assert!(p.contains("[ -L \"$HOME\" ]") && p.contains("[ ! -d \"$HOME\" ]"));
        // The refusals stop the tab, as a failed mkdir does.
        assert!(p.matches("exit 1;").count() >= 4, "{p}");
        assert!(!p.contains("\numask") && !p.contains("; umask"), "the agent's umask must not change: {p}");
    }

    /// The prelude as `sh` runs it, with `real_home` as the login's home: the
    /// umask before, then the umask after and `ok` if the prelude let it on.
    #[cfg(unix)]
    fn run_prelude(real_home: &std::path::Path, home: &std::path::Path) -> (bool, String) {
        let script = format!("umask 022; umask; {}; umask; echo ok", home_prelude(home.to_str().unwrap()));
        let out = std::process::Command::new("sh").arg("-c").arg(script).env("HOME", real_home).output().unwrap();
        (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned())
    }

    #[cfg(unix)]
    fn mode(path: &std::path::Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn a_fresh_home_is_created_private_and_the_agents_umask_stays() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("real");
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join(".gitconfig"), "[user]\n").unwrap();
        let home = std::path::PathBuf::from(agent_home_in(tmp.path().join("agents").to_str().unwrap()));
        let (ok, out) = run_prelude(&real, &home);
        assert!(ok, "{out}");
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines.len(), 3, "{out}");
        assert_eq!(lines[0], lines[1], "the prelude changed the agent's umask");
        assert_eq!(lines[2], "ok");
        assert_eq!(mode(&home), 0o700);
        assert!(std::fs::symlink_metadata(home.join(".gitconfig")).unwrap().file_type().is_symlink());
    }

    #[cfg(unix)]
    #[test]
    fn a_home_an_older_build_left_open_is_made_private() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let home = std::path::PathBuf::from(agent_home_in(tmp.path().to_str().unwrap()));
        std::fs::create_dir(&home).unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (ok, out) = run_prelude(tmp.path(), &home);
        assert!(ok && out.ends_with("ok\n"), "{out}");
        assert_eq!(mode(&home), 0o700);
    }

    #[cfg(unix)]
    #[test]
    fn a_home_that_is_a_link_is_refused_and_nothing_lands_behind_it() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("real");
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join(".gitconfig"), "[user]\n").unwrap();
        let elsewhere = tmp.path().join("elsewhere");
        std::fs::create_dir(&elsewhere).unwrap();
        let agents = tmp.path().join("agents");
        std::fs::create_dir(&agents).unwrap();
        let home = std::path::PathBuf::from(agent_home_in(agents.to_str().unwrap()));
        std::os::unix::fs::symlink(&elsewhere, &home).unwrap();
        let (ok, out) = run_prelude(&real, &home);
        assert!(!ok && !out.contains("ok"), "{out}");
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0, "something was created behind the link");
        // A link to a folder that does not exist yet is not created either.
        let missing = tmp.path().join("missing");
        std::fs::remove_file(&home).unwrap();
        std::os::unix::fs::symlink(&missing, &home).unwrap();
        let (ok, out) = run_prelude(&real, &home);
        assert!(!ok && !out.contains("ok"), "{out}");
        assert!(!missing.exists(), "the link's target was created");
    }

    #[test]
    fn the_local_model_home_is_its_own_folder_beside_the_agent_home() {
        assert_eq!(local_agent_home(Some("/scratch/me")), HomeAt::Abs(format!("/scratch/me/{SLUG}-agent-home-local")));
        assert_eq!(local_agent_home(None), HomeAt::UnderLogin(format!(".local/share/{SLUG}/{SLUG}-agent-home-local")));
        assert_ne!(local_agent_home(Some("/s")).sftp_path(), agent_home_in("/s"));
        // The relative one is taken below the login's home, before the swap.
        let p = home_prelude_at(&local_agent_home(None));
        assert!(p.starts_with(&format!("__real_home=\"$HOME\"; export HOME=\"$HOME\"/'.local/share/{SLUG}/{SLUG}-agent-home-local';")), "{p}");
        assert_eq!(home_prelude_at(&HomeAt::Abs("/a/b".into())), home_prelude("/a/b"));
    }

    fn wiring(key: bool) -> HostWiring {
        HostWiring {
            home: HomeAt::Abs("/unused".into()),
            files: vec![(".codex/catalogs/rt-abcd.qwen~x+1.json".into(), "{\"it's\": 1}".into())],
            set: vec![("CODEX_HOME".into(), "$HOME/not-expanded".into()), ("OPENCODE_CONFIG_CONTENT".into(), "{\"a\":\"{env:K}\"}".into())],
            unset: vec!["OPENCODE_CONFIG".into()],
            unset_prefixes: vec!["CODEX_".into(), "OPENAI_".into()],
            extra_args: vec![],
            key_var: key.then(|| "RT_KEY_VAR".into()),
            carrier: "LC_TEST_RT_KEY".into(),
        }
    }

    #[test]
    fn the_wiring_script_holds_no_key_and_quotes_every_value() {
        let s = host_wiring_script(&wiring(true)).unwrap();
        assert!(!s.contains('\n'));
        assert!(s.contains("export CODEX_HOME='$HOME/not-expanded'"), "{s}");
        assert!(s.contains("export RT_KEY_VAR=\"$__rt_key\""));
        // The hand-over comes first, the key's variable last.
        let take = s.find("__rt_key=\"${LC_TEST_RT_KEY:-}\"").unwrap();
        let stop = s.find("local_runtime_key_not_delivered").unwrap();
        let unsets = s.find("for __v in").unwrap();
        let key = s.find("export RT_KEY_VAR").unwrap();
        assert!(take < stop && stop < unsets && unsets < key, "{s}");
        // No key expected: no stop.
        assert!(!host_wiring_script(&wiring(false)).unwrap().contains("local_runtime_key_not_delivered"));
        // A name that is not plain, or a path that climbs, builds nothing.
        let mut bad = wiring(true);
        bad.set.push(("A; rm -rf ~".into(), "x".into()));
        assert!(host_wiring_script(&bad).is_none());
        let mut climbs = wiring(true);
        climbs.files = vec![("../x".into(), "y".into())];
        assert!(host_wiring_script(&climbs).is_none());
        climbs.files = vec![("/etc/x".into(), "y".into())];
        assert!(host_wiring_script(&climbs).is_none());
    }

    #[test]
    fn a_home_relative_argument_is_one_word_with_home_expanded() {
        let arg = HostArg::UnderHome { prefix: "model_catalog_json=\"".into(), rel: ".codex/c it's.json".into(), suffix: "\"".into() };
        assert_eq!(arg.shell_word(), "'model_catalog_json=\"'\"$HOME\"'/.codex/c it'\\''s.json''\"'");
        assert_eq!(HostArg::Plain("a b".into()).shell_word(), "'a b'");
    }

    /// The wiring run under `sh` in a temp home, the CLI a stub that prints
    /// what it got.
    #[cfg(unix)]
    fn run_wiring(w: &HostWiring, carrier: Option<&str>, home: &std::path::Path) -> (bool, String, String) {
        let script = format!("{}; echo \"got=${{RT_KEY_VAR:-}} carrier=${{LC_TEST_RT_KEY:-}} codex=${{CODEX_OLD:-}} openai=${{OPENAI_BASE_URL:-}} oc=${{OPENCODE_CONFIG:-}} home=$CODEX_HOME\"", host_wiring_script(w).unwrap());
        let mut command = std::process::Command::new("sh");
        command.arg("-c").arg(script).env("HOME", home).env("CODEX_OLD", "x").env("OPENAI_BASE_URL", "y").env("OPENCODE_CONFIG", "z").env_remove("TMUX");
        match carrier {
            Some(key) => command.env("LC_TEST_RT_KEY", key),
            None => command.env_remove("LC_TEST_RT_KEY"),
        };
        let out = command.output().unwrap();
        (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
    }

    #[cfg(unix)]
    #[test]
    fn the_wiring_moves_the_key_writes_private_files_and_clears_what_could_reaim_the_cli() {
        let tmp = tempfile::tempdir().unwrap();
        let (ok, out, err) = run_wiring(&wiring(true), Some("s3cret"), tmp.path());
        assert!(ok, "{err}");
        assert_eq!(out.trim(), "got=s3cret carrier= codex= openai= oc= home=$HOME/not-expanded");
        assert!(!err.contains("s3cret"));
        let file = tmp.path().join(".codex/catalogs/rt-abcd.qwen~x+1.json");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"it's\": 1}");
        assert_eq!(mode(&file), 0o600);
        assert!(!tmp.path().join(".codex/catalogs/rt-abcd.qwen~x+1.json.tmp").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_key_that_did_not_arrive_stops_before_the_cli() {
        let tmp = tempfile::tempdir().unwrap();
        for carrier in [None, Some("")] {
            let (ok, out, err) = run_wiring(&wiring(true), carrier, tmp.path());
            assert!(!ok && out.is_empty(), "{out}");
            assert!(err.contains(&key_not_delivered_sentence()), "{err}");
        }
        // No key saved: the CLI starts on none (the server answers 401).
        let (ok, out, _) = run_wiring(&wiring(false), None, tmp.path());
        assert!(ok && out.starts_with("got= carrier= "), "{out}");
    }

    #[cfg(unix)]
    #[test]
    fn a_planted_link_is_replaced_never_written_through() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("outside");
        std::fs::write(&outside, "keep").unwrap();
        let dir = tmp.path().join("home/.codex/catalogs");
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("rt-abcd.qwen~x+1.json.tmp")).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("rt-abcd.qwen~x+1.json")).unwrap();
        let (ok, _, err) = run_wiring(&wiring(true), Some("k"), &tmp.path().join("home"));
        assert!(ok, "{err}");
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep");
        assert!(!std::fs::symlink_metadata(dir.join("rt-abcd.qwen~x+1.json")).unwrap().file_type().is_symlink());
    }

    #[test]
    fn recipe_for_matches_base_name() {
        assert!(recipe_for("claude").is_some());
        assert!(recipe_for("/usr/local/bin/claude").is_some());
        assert!(recipe_for("definitely-not-an-agent").is_none());
    }

    /// #28b's open item: the table used to hold `claude` alone, so a Codex or
    /// Gemini tab on a host without the CLI died with a bare "command not found".
    #[test]
    fn the_generalized_agents_all_have_recipes() {
        for bin in ["claude", "codex", "gemini", "agy", "vibe", "opencode"] {
            assert!(recipe_for(bin).is_some(), "{bin} has no remote recipe");
        }
    }

    #[test]
    fn bootstrap_prelude_probes_installs_and_aborts() {
        let r = recipe_for("claude").unwrap();
        let p = bootstrap_prelude(r);
        assert!(p.contains("command -v claude >/dev/null 2>&1"));
        assert!(p.contains("curl -fsSL https://claude.ai/install.sh | bash"));
        assert!(p.contains("exit 127"));
        // Probed twice: once before install, once after to confirm it worked.
        assert_eq!(p.matches("command -v claude").count(), 2);
        // …with the shell's command cache dropped in between, or an install into
        // an already-PATH'd directory would still probe as missing.
        assert!(p.contains("hash -r"));
    }

    /// Every recipe builds a prelude that names its own binary and aborts, so a
    /// row added later cannot quietly ship a prelude that exec's regardless.
    #[test]
    fn every_recipe_builds_an_aborting_prelude() {
        for r in recipes() {
            let p = bootstrap_prelude(r);
            assert_eq!(
                p.matches(&format!("command -v {}", r.bin)).count(),
                2,
                "{} does not probe twice",
                r.bin
            );
            assert!(p.contains("exit 127"), "{} does not abort", r.bin);
            assert!(
                p.contains(r.install),
                "{} does not run its installer",
                r.bin
            );
        }
    }

    /// The prelude is embedded in a remote script, so a recipe carrying a NUL or
    /// a newline would split the line it is spliced into. (Single quotes are
    /// safe: the whole inner string goes through `ssh_exec::shell_quote`.)
    #[test]
    fn recipes_carry_no_line_breaking_characters() {
        for r in recipes() {
            for (what, s) in [
                ("bin", r.bin),
                ("install", r.install),
                ("manual_hint", r.manual_hint),
            ] {
                assert!(
                    !s.contains('\n') && !s.contains('\r') && !s.contains('\0'),
                    "{}'s {what} contains a line break or NUL",
                    r.bin
                );
            }
        }
    }

    /// Every installer must be runnable by an unprivileged user: a remote is
    /// typically a shared login node, and a `sudo` in a prelude would put a
    /// password prompt inside an agent's PTY.
    #[test]
    fn no_recipe_needs_root() {
        for r in recipes() {
            assert!(
                !r.install.contains("sudo") && !r.install.contains("doas"),
                "{} escalates in its installer",
                r.bin
            );
        }
    }
}
