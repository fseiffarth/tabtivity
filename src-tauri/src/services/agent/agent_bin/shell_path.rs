//! The agent shims first on a macOS shell tab's PATH, whatever its startup
//! files did.
//!
//! A shell tab starts with the shim folder in front, but tmux runs its shell
//! as a login shell: `/etc/zprofile` (`path_helper`) and `brew shellenv` put
//! `/usr/local/bin` and `/opt/homebrew/bin` before it, and a typed `claude`
//! was then the user's own copy, unfenced on the real home. A startup hook of
//! ours puts the folder back in front before every prompt, so a later
//! `nvm use` or `source ~/.zshrc` does not undo it. No file of the user's is
//! touched:
//!
//! - **zsh** reads `$ZDOTDIR/.zshenv` first. The tab's `ZDOTDIR` is a folder of
//!   ours whose only file, that one, gives the variable its own value back,
//!   sources the user's `.zshenv` and registers the hook. Every later startup
//!   file, the history file and any child process see the user's `ZDOTDIR`.
//! - **bash** (3.2 included) takes `PROMPT_COMMAND` from its environment.
//!
//! Not covered: fish, a `.bashrc` that assigns `PROMPT_COMMAND` instead of
//! extending it, a login zsh started inside the tab, and a CLI run by its
//! absolute path. Debian's `/etc/profile` has the same effect on Linux
//! (#2364); the hook would work there, but only macOS gets it so far.

use std::path::Path;

use crate::brand::DISPLAY;
use crate::quote::posix as quote;
use crate::terminal::PtyOptions;

/// The user's own `ZDOTDIR` for the zsh hook to restore; absent when unset.
const USER_ZDOTDIR: &str = crate::app_env!("ZDOTDIR");

/// Below the shim folder, so it is read-only wherever that is.
const DIR: &str = "shell";
const BASH_HOOK: &str = "prompt.bash";

/// Give a **local shell tab** the hook of its shell. Runs once the launch is
/// resolved and before the tmux wrap, which carries `opts.env` into the
/// session. A tab whose hook files cannot be written keeps its plain start.
pub fn apply(opts: &mut PtyOptions) {
    if !cfg!(target_os = "macos") || !opts.args.is_empty() {
        return;
    }
    let shell = if opts.cmd.is_empty() { crate::terminal::default_shell() } else { opts.cmd.clone() };
    let inherited = |name: &str| opts.env.get(name).cloned().or_else(|| std::env::var(name).ok());
    match hook_env(&super::bin_dir(), &shell, inherited) {
        Ok(env) => opts.env.extend(env),
        Err(e) => eprintln!("agent_bin: shell tab hook: {e}"),
    }
}

/// The variables that start `shell` with its hook, after writing the hook's
/// file under `shims`; none for a shell without one.
fn hook_env(
    shims: &Path,
    shell: &str,
    inherited: impl Fn(&str) -> Option<String>,
) -> std::io::Result<Vec<(String, String)>> {
    let dir = shims.join(DIR);
    let name = Path::new(shell).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut env = Vec::new();
    match name.as_str() {
        "zsh" => {
            std::fs::create_dir_all(&dir)?;
            super::write_script(&dir, ".zshenv", zshenv(shims).as_bytes())?;
            env.push(("ZDOTDIR".to_string(), dir.to_string_lossy().into_owned()));
            env.extend(inherited("ZDOTDIR").map(|own| (USER_ZDOTDIR.to_string(), own)));
        }
        "bash" => {
            std::fs::create_dir_all(&dir)?;
            super::write_script(&dir, BASH_HOOK, bash_hook(shims).as_bytes())?;
            // Silent when the file is gone (the app removed, the shell still up).
            let ours = format!(". {} \"$?\" 2>/dev/null", quote(&dir.join(BASH_HOOK).to_string_lossy()));
            let line = match inherited("PROMPT_COMMAND").filter(|own| !own.trim().is_empty()) {
                Some(own) => format!("{}; {ours}", own.trim_end().trim_end_matches(';')),
                None => ours,
            };
            env.push(("PROMPT_COMMAND".to_string(), line));
        }
        _ => {}
    }
    Ok(env)
}

/// Our `.zshenv`. The hook is registered before the user's file runs, which
/// may change any option or return early. `emulate -L` keeps it working under
/// the user's options; zsh restores `$?` around both hook kinds.
fn zshenv(shims: &Path) -> String {
    format!(
        "# {DISPLAY} shell tab: your own startup files, then the agent shims first on PATH (services::agent_bin::shell_path).\n\
         if [[ -n \"${{{USER_ZDOTDIR}+x}}\" ]]; then\n\
         \x20   export ZDOTDIR=\"${USER_ZDOTDIR}\"\n\
         \x20   unset {USER_ZDOTDIR}\n\
         else\n\
         \x20   unset ZDOTDIR\n\
         fi\n\
         if [[ -o interactive ]]; then\n\
         \x20   {hook}() {{\n\
         \x20       emulate -L zsh\n\
         \x20       local shims={shims}\n\
         \x20       [[ \"$path[1]\" == \"$shims\" ]] || path=(\"$shims\" \"${{(@)path:#$shims}}\")\n\
         \x20   }}\n\
         \x20   typeset -ga precmd_functions preexec_functions\n\
         \x20   precmd_functions+=({hook})\n\
         \x20   preexec_functions+=({hook})\n\
         fi\n\
         if [[ -r \"${{ZDOTDIR-$HOME}}/.zshenv\" ]]; then\n\
         \x20   source \"${{ZDOTDIR-$HOME}}/.zshenv\"\n\
         fi\n",
        hook = HOOK_FN,
        shims = quote(&shims.to_string_lossy()),
    )
}

const HOOK_FN: &str = concat!("_", crate::app_slug!(), "_shims_first");

/// What bash's `PROMPT_COMMAND` sources, with the last status as `$1`, which
/// it hands on to whatever the user's files appended after it.
fn bash_hook(shims: &Path) -> String {
    format!(
        "# {DISPLAY} shell tab: the agent shims first on PATH (services::agent_bin::shell_path).\n\
         {hook}() {{\n\
         \x20   local shims={shims} rest\n\
         \x20   case $PATH in\n\
         \x20       \"$shims\"|\"$shims\":*) ;;\n\
         \x20       *)\n\
         \x20           rest=:$PATH:\n\
         \x20           rest=${{rest//:\"$shims\":/:}}\n\
         \x20           rest=${{rest#:}}\n\
         \x20           PATH=$shims:${{rest%:}}\n\
         \x20           ;;\n\
         \x20   esac\n\
         \x20   return \"$1\"\n\
         }}\n\
         {hook} \"$1\"\n",
        hook = HOOK_FN,
        shims = quote(&shims.to_string_lossy()),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    /// A home whose login files put a "Homebrew" folder first, as
    /// `path_helper` and `brew shellenv` do, with a `claude` in it and in the
    /// shim folder.
    struct Tab {
        root: tempfile::TempDir,
    }

    impl Tab {
        fn new() -> Self {
            let tab = Tab { root: tempfile::tempdir().unwrap() };
            for (dir, says) in [(tab.shims(), "shim"), (tab.brew(), "homebrew")] {
                std::fs::create_dir_all(&dir).unwrap();
                let bin = dir.join("claude");
                std::fs::write(&bin, format!("#!/bin/sh\necho ran={says}\n")).unwrap();
                std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            std::fs::create_dir_all(tab.home()).unwrap();
            tab
        }
        fn shims(&self) -> PathBuf { self.root.path().join("Application Support").join("it's bin") }
        fn brew(&self) -> PathBuf { self.root.path().join("homebrew") }
        fn home(&self) -> PathBuf { self.root.path().join("home") }

        fn write(&self, dir: &Path, name: &str, text: &str) {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(name), text).unwrap();
        }

        /// Type `lines` into a login `shell` started as the tab would be.
        /// `None` when the machine has no such shell.
        fn type_into(&self, shell: &str, inherited: &[(&str, &str)], lines: &str) -> Option<String> {
            let program = crate::paths::resolve_executable(shell)?;
            let inherited: HashMap<_, _> = inherited.iter().copied().collect();
            let env = hook_env(&self.shims(), &format!("/bin/{shell}"), |name| inherited.get(name).map(|v| v.to_string())).unwrap();
            let mut child = Command::new(program)
                .args(["-l", "-i"])
                .current_dir(self.home())
                .env_clear()
                .env("HOME", self.home())
                .env("PATH", format!("{}:/usr/bin:/bin", self.shims().display()))
                .env("TERM", "dumb")
                .envs(inherited)
                .envs(env)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .ok()?;
            std::io::Write::write_all(&mut child.stdin.take().unwrap(), format!("{lines}\n").as_bytes()).unwrap();
            let out = child.wait_with_output().unwrap();
            Some(format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
        }

        fn brew_first(&self) -> String {
            format!("PATH=\"{}:$PATH\"\n", self.brew().display())
        }
    }

    #[test]
    fn a_typed_cli_in_zsh_is_the_shim_after_the_users_startup_files() {
        let tab = Tab::new();
        let home = tab.home();
        tab.write(&home, ".zshenv", "echo env-ran\nsetopt ksh_arrays sh_word_split\n");
        tab.write(&home, ".zprofile", &format!("echo profile-ran\n{}", tab.brew_first()));
        tab.write(&home, ".zshrc", "echo rc-ran\nHISTFILE=${ZDOTDIR:-$HOME}/.zsh_history\nprecmd() { echo \"status=$?\"; }\n");
        let lines = format!(
            "claude\necho \"dot=${{ZDOTDIR-unset}} hist=$HISTFILE left=${{{USER_ZDOTDIR}-none}}\"\n\
             source ~/.zprofile\nclaude\nfalse\necho \"path=$PATH\"",
        );
        let Some(out) = tab.type_into("zsh", &[], &lines) else { return };
        for line in ["env-ran", "profile-ran", "rc-ran"] {
            assert!(out.contains(line), "{line}: {out}");
        }
        assert_eq!(out.matches("ran=shim").count(), 2, "{out}");
        assert!(!out.contains("ran=homebrew"), "{out}");
        assert!(out.contains(&format!("dot=unset hist={}/.zsh_history left=none", home.display())), "{out}");
        assert!(out.contains("status=1"), "the prompt still sees the last status: {out}");
        let path = out.lines().find_map(|l| l.split_once("path=")).unwrap().1;
        assert_eq!(path.matches("it's bin").count(), 1, "moved, not doubled: {path}");
        assert!(path.contains("homebrew") && path.contains("/usr/bin"), "{path}");
    }

    #[test]
    fn a_zdotdir_of_the_users_own_stays_theirs() {
        let tab = Tab::new();
        let own = tab.root.path().join("my zsh");
        tab.write(&own, ".zshrc", &format!("echo own-rc\n{}", tab.brew_first()));
        tab.write(&tab.home(), ".zshrc", "echo wrong-rc\n");
        let lines = "claude\necho \"dot=$ZDOTDIR\"";
        // Set before the tab started, and set by the user's own `.zshenv`.
        let Some(out) = tab.type_into("zsh", &[("ZDOTDIR", own.to_str().unwrap())], lines) else { return };
        let set_there = {
            tab.write(&tab.home(), ".zshenv", &format!("export ZDOTDIR='{}'\n", own.display()));
            tab.type_into("zsh", &[], lines).unwrap()
        };
        for out in [out, set_there] {
            assert!(out.contains("own-rc") && !out.contains("wrong-rc"), "{out}");
            assert!(out.contains("ran=shim") && !out.contains("ran=homebrew"), "{out}");
            assert!(out.contains(&format!("dot={}", own.display())), "{out}");
        }
    }

    #[test]
    fn a_typed_cli_in_bash_is_the_shim_and_the_users_prompt_command_runs() {
        let tab = Tab::new();
        let profile = format!(
            "{}PROMPT_COMMAND=\"$PROMPT_COMMAND; echo \\\"after=\\$?\\\"\"\n",
            tab.brew_first(),
        );
        tab.write(&tab.home(), ".bash_profile", &profile);
        let lines = "claude\nfalse\necho \"path=$PATH\"";
        let Some(out) = tab.type_into("bash", &[("PROMPT_COMMAND", "echo inherited; ")], lines) else { return };
        assert!(out.contains("inherited"), "{out}");
        assert!(out.contains("ran=shim") && !out.contains("ran=homebrew"), "{out}");
        assert!(out.contains("after=0"), "{out}");
        let path = out.lines().find_map(|l| l.split_once("path=/")).unwrap().1;
        assert_eq!(path.matches("it's bin").count(), 1, "{path}");
        assert!(path.contains("homebrew") && path.contains("/usr/bin"), "{path}");
        // Alone, the status a later entry sees is the last command's.
        let out = tab.type_into("bash", &[], "false").unwrap();
        assert!(out.contains("after=1"), "{out}");
    }

    #[test]
    fn only_a_shell_with_a_hook_gets_variables() {
        let dir = tempfile::tempdir().unwrap();
        let names = |shell: &str| {
            let env = hook_env(dir.path(), shell, |_| None).unwrap();
            env.into_iter().map(|(name, _)| name).collect::<Vec<_>>()
        };
        assert_eq!(names("/bin/zsh"), ["ZDOTDIR"]);
        assert_eq!(names("/opt/homebrew/bin/bash"), ["PROMPT_COMMAND"]);
        for other in ["/opt/homebrew/bin/fish", "/bin/sh", ""] {
            assert!(names(other).is_empty(), "{other}");
        }
    }

    #[test]
    fn only_a_plain_macos_shell_launch_is_changed() {
        let launch = |cmd: &str, args: &[&str]| {
            let mut opts: PtyOptions = serde_json::from_value(serde_json::json!({
                "id": "t", "cmd": cmd, "args": args, "cwd": "", "cols": 80, "rows": 24,
            }))
            .expect("options");
            apply(&mut opts);
            opts.env.contains_key("ZDOTDIR")
        };
        assert_eq!(launch("/bin/zsh", &[]), cfg!(target_os = "macos"));
        assert!(!launch("/bin/zsh", &["-c", "true"]));
        assert!(!launch("ssh", &["host"]));
        assert!(!launch("claude", &[]));
    }
}
