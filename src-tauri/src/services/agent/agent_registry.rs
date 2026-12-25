//! The built-in agent-CLI registry (`AGENTS`): every agent Tabtivity can launch
//! as a tab, its binary, label, resume args, install command and login paths,
//! plus the lookups over it and the "is it installed / which version" probes
//! a spawn consults. Moved down from `commands::agents` (S5), which keeps the
//! install/usage commands and re-exports these names.

use crate::services::agent_auth::{dir as auth_dir, file as auth_file, AuthPath, DirNames};
use crate::services::agent_auth::marker as auth_marker;

/// Antigravity's login. On Windows `agy` keeps the token in the Credential
/// Manager (checked 2026-12-15 on 1.5.31), once per user, and writes no token
/// file: only an empty `~/.gemini/antigravity-unified-session`, and it reads
/// the credential store only in a home that has that file. Without the marker
/// shared, every new scope home asked for a sign-in again.
///
/// macOS's login keychain follows `$HOME` instead, one per scope, so there
/// `agent_auth::fence_env` turns on `agy`'s own file store (1.6.2): the token
/// file, or `…-unified` where its flag file lies beside it. In the bubblewrap
/// fence `agy` reaches no keyring and keeps the token file by itself.
const ANTIGRAVITY_AUTH: &[AuthPath] = if cfg!(target_os = "macos") {
    &[
        auth_file(".gemini/antigravity-cli/antigravity-oauth-token"),
        auth_file(".gemini/antigravity-cli/antigravity-oauth-token-unified"),
        auth_marker(".gemini/antigravity-cli/antigravity-oauth-token-unified-session"),
    ]
} else if cfg!(windows) {
    &[
        auth_file(".gemini/antigravity-cli/antigravity-oauth-token"),
        auth_marker(".gemini/antigravity-unified-session"),
    ]
} else {
    &[auth_file(".gemini/antigravity-cli/antigravity-oauth-token")]
};

/// Cursor's login file: another folder on each OS (its bundle, 2026.12.15).
/// macOS keeps it in the keychain unless `agent_auth::fence_env` says file; the
/// `.config` path stays shared there for a container's Linux CLI.
const CURSOR_AUTH: &[AuthPath] = if cfg!(target_os = "macos") {
    &[auth_file(".cursor/auth.json"), auth_file(".config/cursor/auth.json")]
} else if cfg!(windows) {
    &[auth_file("AppData/Roaming/Cursor/auth.json")]
} else {
    &[auth_file(".config/cursor/auth.json")]
};

/// A single installable agent CLI.
#[derive(Clone, Copy)]
pub(crate) struct AgentSpec {
    /// Stable id used by the frontend and `install-progress` events.
    pub(crate) id: &'static str,
    /// Human-readable label.
    pub(crate) label: &'static str,
    /// Binary name to probe on `PATH` (`where` on Windows, `which` elsewhere).
    /// Also the agent tab's `cmd`, which is how a restored tab is known to be
    /// an agent (the frontend's generated `agentCliTable.ts`).
    pub(crate) bin: &'static str,
    /// How a launch of this CLI is told about Tabtivity's MCP lanes
    /// (`root_mcp::wire_named_cli`).
    pub(crate) mcp: McpWiring,
    /// How a restarted tab of this CLI gets its conversation back.
    pub(crate) resume: Resume,
    /// Official non-interactive install command (Linux/macOS, run in `sh`).
    pub(crate) install_cmd: &'static str,
    /// Official non-interactive install command on Windows, when one exists.
    /// `None` means there is no one-line Windows installer — the UI then points
    /// at `docs` instead. Commands using `irm`/`iex` are PowerShell-only; plain
    /// `npm`/`python` commands run in either PowerShell or Command Prompt (see
    /// `windows_shell`).
    pub(crate) install_cmd_windows: Option<&'static str>,
    /// Extra home-relative paths to check when the PATH lookup misses (PATH gaps).
    pub(crate) extra_paths: &'static [&'static str],
    /// Docs URL shown when automatic install isn't possible.
    pub(crate) docs: &'static str,
    /// Where this CLI keeps its sign-in under `$HOME` (Linux survey
    /// 2026-09-25): shared across every Tabtivity agent home by
    /// `services::agent_auth`. Only files that hold a credential and can
    /// never name a command. A config that mixes both (Continue's
    /// `config.yaml`, Crush's `crush.json`, Cline's `providers.json`) stays
    /// per scope, and so does a file the CLI loads as its environment —
    /// Vibe's `.vibe/.env`, Aider's `.aider/oauth-keys.env` and `.env`,
    /// mini-swe-agent's `.config/mini-swe-agent/.env` — since one
    /// `GIT_CONFIG_*` line in it runs a command (threat recheck 2026-10-08,
    /// gap 16; `agent_auth::RETIRED`). A login kept in a database beside
    /// other state (Kiro, Kilo, OpenClaw) or in the keyring (Copilot:
    /// `services::copilot_auth`) is per scope too. A login folder lists the
    /// file names it shares (`agent_auth::DirNames`).
    pub(crate) auth_paths: &'static [AuthPath],
}

/// How a restarted agent tab brings its conversation back — the frontend's
/// `RESUMABLE_AGENTS`, generated from this table (`agent_clis_ts`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Resume {
    /// No per-session resume: the tab is not kept across a restart.
    No,
    /// Relaunch with these args, [`SESSION_ID`] replaced by the tab's session
    /// id. Two styles: an id the launch captured (Claude), or the CLI's own
    /// "continue the cwd's most recent session" flag — each agent tab starts in
    /// its project directory, so that session IS the tab's (two tabs of one
    /// agent in one project cannot be told apart on restore). Empty args: the
    /// backend injects them at spawn from a hook record (Codex).
    Args(&'static [&'static str]),
}

/// How one launch of a CLI names an MCP server of Tabtivity's
/// (`root_mcp::wire_named_cli`): always per launch, never in the CLI's own
/// config, and always naming the token's variable, never its value — the
/// argv and env end up in a launcher script on disk. A form is listed only
/// once the real binary was seen connecting with the token filled in.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum McpWiring {
    /// No per-launch way the CLI takes (or one not verified yet): the tab gets
    /// each lane's token/URL env pair, which the `<slug>-mcp` command reads.
    None,
    /// `--mcp-config <json>` last in argv, `${VAR}` in the header (Claude).
    ClaudeFlag,
    /// `-c mcp_servers.<name>.…` overrides first in argv (Codex).
    CodexOverrides,
    /// `--additional-mcp-config <json>` first in argv, once per server,
    /// `${VAR}` in the header (Copilot 1.0.110, 2026-11-14).
    CopilotFlag,
    /// An `mcp` entry merged into the `OPENCODE_CONFIG_CONTENT` inline config,
    /// `{env:VAR}` in the header (OpenCode 2.3.0's TUI, 2026-11-14).
    OpenCodeInline,
}

/// How `bin` takes an MCP server for one launch; [`McpWiring::None`] for a
/// binary the registry does not know.
pub(crate) fn mcp_wiring(bin: &str) -> McpWiring {
    AGENTS.iter().find(|a| a.bin == bin).map_or(McpWiring::None, |a| a.mcp)
}

/// The placeholder a [`Resume::Args`] entry uses for the tab's session id.
pub(crate) const SESSION_ID: &str = "{sessionId}";

/// The registry's login paths, for `services::agent_auth`.
pub fn auth_registry() -> Vec<(&'static str, &'static [AuthPath])> {
    AGENTS.iter().map(|a| (a.id, a.auth_paths)).collect()
}

/// CLIs whose Unix installer cannot work on a Mac: Kiro's mounts a disk image
/// and writes into `/Applications`, which the install fence rightly refuses. A
/// copy the user installed is still detected and launched.
const NO_MACOS_INSTALLER: &[&str] = &["kiro"];

/// The one-line installer of `spec` on `os`, or `None` where there is none:
/// no install, update or reinstall is offered, and every install path refuses.
pub(crate) fn install_cmd_for(spec: &AgentSpec, os: crate::paths::OsKind) -> Option<&'static str> {
    use crate::paths::OsKind;
    match os {
        OsKind::Windows => spec.install_cmd_windows,
        OsKind::Macos if NO_MACOS_INSTALLER.contains(&spec.id) => None,
        OsKind::Macos | OsKind::Unix => Some(spec.install_cmd).filter(|cmd| !cmd.is_empty()),
    }
}

/// `spec`'s installer on `os`, or the refusal every install, update and
/// terminal run answers with where there is none.
pub(crate) fn require_installer(spec: &AgentSpec, os: crate::paths::OsKind) -> Result<&'static str, String> {
    install_cmd_for(spec, os).ok_or_else(|| {
        format!("{} has no one-line installer for this system. See {}.", spec.label, spec.docs)
    })
}

/// The agent an install on another machine names, whose OS is not known here:
/// refused only for one with no Unix installer at all.
pub(crate) fn remote_spec(id: &str) -> Result<&'static AgentSpec, String> {
    let spec = find_spec(id).ok_or_else(|| format!("unknown agent: {id}"))?;
    require_installer(spec, crate::paths::OsKind::Unix)?;
    Ok(spec)
}

/// A Unix install line that needs `uv`: brought into `~/.local/bin` (in an
/// install run, the install home's) when none is on PATH, with Astral's
/// installer, which there edits no profile. In a subshell, so a line run in the
/// user's own shell leaves its PATH alone.
macro_rules! with_uv {
    ($rest:literal) => {
        concat!(
            r#"(PATH="$PATH:$HOME/.local/bin"; command -v uv >/dev/null 2>&1 || "#,
            r#"curl -LsSf https://astral.sh/uv/install.sh | env UV_UNMANAGED_INSTALL="$HOME/.local/bin" sh; "#,
            $rest,
            ")"
        )
    };
}

/// The built-in agent registry. The order here is the order the UI lists them.
pub(crate) const AGENTS: &[AgentSpec] = &[
    AgentSpec {
        id: "claude",
        label: "Claude",
        bin: "claude",
        mcp: McpWiring::ClaudeFlag,
        // `--resume <launch id>`; the backend upgrades the id to the live one
        // after `/clear` (`launch_prep`).
        resume: Resume::Args(&["--resume", SESSION_ID]),
        install_cmd: "curl -fsSL https://claude.ai/install.sh | bash",
        install_cmd_windows: Some("irm https://claude.ai/install.ps1 | iex"),
        extra_paths: &[".local/bin/claude"],
        docs: "https://docs.anthropic.com/en/docs/claude-code/setup",
        auth_paths: &[auth_file(".claude/.credentials.json")],
    },
    AgentSpec {
        id: "codex",
        label: "Codex",
        bin: "codex",
        mcp: McpWiring::CodexOverrides,
        // Codex mints its own session id: the tab's id is only the
        // `<APP>_TAB_UID` key, and `terminal::resolve_codex_session` injects
        // `codex resume <live id>` at spawn — no args from here.
        resume: Resume::Args(&[]),
        install_cmd: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        install_cmd_windows: Some("irm https://chatgpt.com/codex/install.ps1 | iex"),
        extra_paths: &[".local/bin/codex"],
        docs: "https://github.com/openai/codex",
        auth_paths: &[auth_file(".codex/auth.json")],
    },
    AgentSpec {
        id: "antigravity",
        label: "Google Antigravity",
        bin: "agy",
        mcp: McpWiring::None,
        // `-c`/`--continue` resumes the most recent conversation.
        resume: Resume::Args(&["--continue"]),
        install_cmd: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        // The script hands its arguments to `agy install`, which otherwise
        // edits the user's PATH and shell profile.
        install_cmd_windows: Some("& ([scriptblock]::Create((irm https://antigravity.google/cli/install.ps1))) --skip-path --skip-aliases"),
        extra_paths: &[".local/bin/agy", "AppData/Local/agy/bin/agy"],
        docs: "https://antigravity.google/docs/cli/install/",
        auth_paths: ANTIGRAVITY_AUTH,
    },
    AgentSpec {
        id: "gemini",
        label: "Google Gemini",
        bin: "gemini",
        mcp: McpWiring::None,
        // `--resume` takes "latest" (or an index), not the uuid its launch
        // `--session-id` minted: continue-last like the others.
        resume: Resume::Args(&["--resume", "latest"]),
        install_cmd: "npm install -g @google/gemini-cli",
        install_cmd_windows: Some("npm install -g @google/gemini-cli"),
        extra_paths: &[".local/bin/gemini"],
        docs: "https://github.com/google-gemini/gemini-cli",
        auth_paths: &[auth_file(".gemini/oauth_creds.json")],
    },
    AgentSpec {
        id: "vibe",
        label: "Mistral",
        bin: "vibe",
        mcp: McpWiring::None,
        // Vibe mints its own id; the backend replaces this fallback with
        // `--resume <live id>` once its post-agent hook has recorded a turn.
        resume: Resume::Args(&["--continue"]),
        install_cmd: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
        // Mistral ships no `install.ps1`; this is `install.sh`'s own sequence
        // in PowerShell (verified 2026-11-15, vibe 3.1.2, uv 0.13.8): a uv
        // into the install home's `.local\bin` (`UV_UNMANAGED_INSTALL`: no
        // receipt, the user's PATH untouched), a GIL CPython 3.14 (no cp314t
        // wheels), then the tool. `--upgrade` makes a rerun the Update. uv
        // is called by path: the fresh one is not on this session's PATH.
        install_cmd_windows: Some(
            r#"$env:UV_UNMANAGED_INSTALL = "$env:USERPROFILE\.local\bin"; irm https://astral.sh/uv/install.ps1 | iex; $uv = "$env:USERPROFILE\.local\bin\uv.exe"; & $uv python install cpython-3.14; & $uv tool install --upgrade --python cpython-3.14+gil mistral-vibe"#,
        ),
        extra_paths: &[".local/bin/vibe", ".cargo/bin/vibe"],
        docs: "https://docs.mistral.ai/getting-started/quickstarts/vibe-code/install-cli",
        // `~/.vibe/.env` is loaded as environment: per scope. Mistral's OIDC
        // login (3.2.2+, `$VIBE_HOME/oidc_tokens.json` 0600, plus
        // `auth_mechanism.json`, which says OIDC is the mechanism: the tokens
        // alone are ignored on a fresh home) is JSON that names no command
        // and no path, so it is shared like the other CLIs' logins. 3.2.4 on
        // Windows (keyring mode) keeps the bundle encrypted in
        // `oidc_tokens.sealed.json` instead, its key in the user's Credential
        // Manager: the same file shared, the key already is.
        auth_paths: &[
            auth_file(".vibe/oidc_tokens.json"),
            auth_file(".vibe/oidc_tokens.sealed.json"),
            auth_file(".vibe/auth_mechanism.json"),
        ],
    },
    AgentSpec {
        id: "kiro",
        label: "Kiro",
        // `kiro-cli`, not `kiro`: this installer is the renamed Amazon Q
        // Developer CLI and it keeps that executable name (the `q`/`q chat`
        // entry points still work too). Probing `kiro` reported every
        // installed Kiro as missing, and launched a tab on a command that is
        // not there.
        bin: "kiro-cli",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "curl -fsSL https://cli.kiro.dev/install | bash",
        // Kiro documents `irm 'https://cli.kiro.dev/install.ps1' | iex` for
        // Windows, but that script runs a per-machine MSI into Program Files
        // (elevation, outside the install home): left to the user (2442f).
        install_cmd_windows: None,
        extra_paths: &[".local/bin/kiro-cli"],
        docs: "https://kiro.dev/docs/cli/installation/",
        auth_paths: &[],
    },
    AgentSpec {
        id: "cline",
        label: "Cline",
        bin: "cline",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "npm install -g cline",
        install_cmd_windows: Some("npm install -g cline"),
        extra_paths: &[],
        docs: "https://docs.cline.bot/getting-started/installing-cline",
        // `~/.cline/data/settings/providers.json` holds the login but also
        // the provider config: per scope.
        auth_paths: &[],
    },
    AgentSpec {
        id: "aider",
        label: "Aider",
        bin: "aider",
        mcp: McpWiring::None,
        // No per-session resume (only `--restore-chat-history`).
        resume: Resume::No,
        // Use Aider's official uv-based one-liners. Unlike the pip bootstrap,
        // these do not assume the host provides a `python` alias (many Linux
        // distributions only ship `python3`) or permits writes to its
        // distro-managed Python environment.
        install_cmd: "curl -LsSf https://aider.chat/install.sh | sh",
        // `installer_command` already supplies the PowerShell process and
        // execution-policy override, so this is the body of Aider's documented
        // `powershell ... -c "..."` command.
        install_cmd_windows: Some("irm https://aider.chat/install.ps1 | iex"),
        extra_paths: &[".local/bin/aider"],
        docs: "https://aider.chat/docs/install.html",
        // `~/.aider/oauth-keys.env` is loaded as environment: per scope.
        auth_paths: &[],
    },
    AgentSpec {
        id: "opencode",
        label: "OpenCode",
        bin: "opencode",
        mcp: McpWiring::OpenCodeInline,
        resume: Resume::Args(&["--continue"]),
        // OpenCode 2, the only release supported: `opencode.ai/install` and
        // npm `opencode-ai` only ever serve 1.x. The V2 script replaces a 1.x
        // binary in place (same `~/.opencode/bin`); on Windows the 1.x
        // package goes first, as both packages link an `opencode` launcher.
        install_cmd: "curl -fsSL https://opencode.ai/v2/install | bash",
        install_cmd_windows: Some("npm uninstall -g opencode-ai && npm install -g @opencode/cli"),
        extra_paths: &[".opencode/bin/opencode", ".local/bin/opencode"],
        docs: "https://opencode.ai/docs/",
        auth_paths: &[auth_file(".local/share/opencode/auth.json")],
    },
    AgentSpec {
        id: "cursor-agent",
        label: "Cursor",
        bin: "cursor-agent",
        mcp: McpWiring::None,
        resume: Resume::Args(&["--continue"]),
        install_cmd: "curl https://cursor.com/install -fsS | bash",
        // Cursor's native Windows installer (its CLI install docs, 2442f): it
        // writes `cursor-agent.*` and `agent.*` into `%LOCALAPPDATA%\cursor-agent`
        // (`agent_install::bin_dirs_for`).
        install_cmd_windows: Some("irm 'https://cursor.com/install?win32=true' | iex"),
        extra_paths: &[".local/bin/cursor-agent"],
        docs: "https://cursor.com/docs/cli/installation",
        auth_paths: CURSOR_AUTH,
    },
    AgentSpec {
        id: "copilot",
        label: "Copilot",
        bin: "copilot",
        mcp: McpWiring::CopilotFlag,
        resume: Resume::Args(&["--continue"]),
        install_cmd: "npm install -g @github/copilot",
        install_cmd_windows: Some("npm install -g @github/copilot"),
        extra_paths: &[".local/bin/copilot"],
        docs: "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
        auth_paths: &[],
    },
    AgentSpec {
        id: "droid",
        label: "Droid",
        bin: "droid",
        mcp: McpWiring::None,
        // `--resume` with no id loads the cwd's most recent session.
        resume: Resume::Args(&["--resume"]),
        install_cmd: "curl -fsSL https://app.factory.ai/cli | sh",
        install_cmd_windows: Some("irm https://app.factory.ai/cli/windows | iex"),
        extra_paths: &[".local/bin/droid"],
        docs: "https://docs.factory.ai/cli/getting-started/overview",
        auth_paths: &[auth_file(".factory/auth.v2.json")],
    },
    AgentSpec {
        id: "grok",
        label: "Grok",
        bin: "grok",
        mcp: McpWiring::None,
        // Grok Build: `-c/--continue` takes the cwd's most recent session;
        // its `--resume <id>` wants Grok's own id, which a launch cannot supply.
        resume: Resume::Args(&["--continue"]),
        // xAI's own Grok Build, not `@xai-official/grok` — the third-party
        // client this row used to install. Both install as `grok`, which is
        // what made the wrong one invisible: a stale 0.0.34 that keeps no
        // conversation, where the vendor CLI has shipped 1.0.x since Aug 2026.
        install_cmd: "curl -fsSL https://x.ai/cli/install.sh | bash",
        // The same CLI's Windows installer (docs.x.ai/build/overview, 2442e):
        // `%USERPROFILE%\.grok\bin\grok.exe`, the install home's `.grok/bin`.
        install_cmd_windows: Some("irm https://x.ai/cli/install.ps1 | iex"),
        extra_paths: &[".grok/bin/grok"],
        docs: "https://docs.x.ai/build/overview",
        auth_paths: &[auth_file(".grok/auth.json")],
    },
    AgentSpec {
        id: "qwen",
        label: "Qwen",
        bin: "qwen",
        mcp: McpWiring::None,
        resume: Resume::Args(&["--continue"]),
        install_cmd: "npm install -g @qwen-code/qwen-code",
        install_cmd_windows: Some("npm install -g @qwen-code/qwen-code"),
        extra_paths: &[".local/bin/qwen"],
        docs: "https://github.com/QwenLM/qwen-code",
        auth_paths: &[auth_file(".qwen/oauth_creds.json")],
    },
    AgentSpec {
        id: "openclaw",
        label: "OpenClaw",
        bin: "openclaw",
        mcp: McpWiring::None,
        resume: Resume::No,
        // OpenClaw's own local-prefix installer, not `npm install -g openclaw`:
        // the package demands Node >=24.16, newer than most distro Node, and a
        // system-wide npm prefix is root-owned (EACCES). This one fetches a
        // private Node 24 and installs both under `~/.openclaw` — no root, no
        // onboarding prompt, nothing added to shell rc files.
        install_cmd: "curl -fsSL --proto '=https' --tlsv1.2 https://openclaw.ai/install-cli.sh | bash",
        // The Windows installer onboards interactively unless told not to, and
        // on a Node it rejects runs `winget install OpenJS.NodeJS.LTS`: that
        // replaces the machine's Node, and Restart Manager Ctrl+C's every
        // console running it. So its `-NodeOnly` step puts a private Node in
        // the launcher dir first, where the main run finds it.
        install_cmd_windows: Some(
            "$env:OPENCLAW_NO_ONBOARD='1'; $s=irm https://openclaw.ai/install.ps1; $n=Join-Path $env:USERPROFILE '.openclaw\\bin'; if (-not (Test-Path (Join-Path $n 'node.exe'))) { & ([scriptblock]::Create($s)) -NodeOnly -NodePrefix $n }; $env:PATH=$n+';'+$env:PATH; $s | iex",
        ),
        extra_paths: &[".openclaw/bin/openclaw", ".local/bin/openclaw"],
        docs: "https://docs.openclaw.ai",
        auth_paths: &[],
    },
    AgentSpec {
        id: "auggie",
        label: "Auggie",
        bin: "auggie",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "npm install -g @augmentcode/auggie",
        install_cmd_windows: Some("npm install -g @augmentcode/auggie"),
        extra_paths: &[],
        docs: "https://docs.augmentcode.com/cli/overview",
        auth_paths: &[auth_file(".augment/session.json")],
    },
    AgentSpec {
        id: "kilo",
        label: "Kilo Code",
        bin: "kilo",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "curl -fsSL https://kilo.ai/cli/install | bash",
        install_cmd_windows: Some("npm install -g @kilocode/cli"),
        extra_paths: &[".kilo/bin/kilo"],
        docs: "https://kilo.ai/docs/code-with-ai/platforms/cli",
        auth_paths: &[],
    },
    AgentSpec {
        id: "continue",
        label: "Continue.dev",
        // `cn`, not `continue`: the package is @continuedev/cli and the
        // executable it installs is the two-letter one.
        bin: "cn",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "npm install -g @continuedev/cli",
        install_cmd_windows: Some("npm install -g @continuedev/cli"),
        extra_paths: &[],
        docs: "https://docs.continue.dev/cli/quickstart",
        auth_paths: &[],
    },
    AgentSpec {
        id: "junie",
        label: "JetBrains Junie",
        bin: "junie",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "curl -fsSL https://junie.jetbrains.com/install.sh | bash",
        install_cmd_windows: Some("npm install -g @jetbrains/junie-cli"),
        extra_paths: &[".local/bin/junie"],
        docs: "https://junie.jetbrains.com/docs/junie-cli.html",
        auth_paths: &[auth_file(".junie/secure_credentials.json")],
    },
    AgentSpec {
        id: "codebuddy",
        label: "CodeBuddy",
        bin: "codebuddy",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "npm install -g @tencent-ai/codebuddy-code",
        install_cmd_windows: Some("npm install -g @tencent-ai/codebuddy-code"),
        extra_paths: &[],
        docs: "https://www.codebuddy.ai/docs/cli/README",
        auth_paths: &[auth_dir(".local/share/CodeBuddyExtension/Data/Public/auth", DirNames::CodeBuddyInfo)],
    },
    AgentSpec {
        id: "goose",
        label: "Goose",
        bin: "goose",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash",
        // Goose's PowerShell install, as its installation docs give it (2442f):
        // `goose.exe` lands in `%USERPROFILE%\.local\bin`, the install home's.
        // `CONFIGURE=false` here and above: the scripts otherwise end in
        // `goose configure` (and a PATH question), which nobody can answer in a
        // headless run; under `set -eu` that reported a good install as failed.
        install_cmd_windows: Some("$env:CONFIGURE='false'; Invoke-WebRequest -Uri \"https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1\" -OutFile \"download_cli.ps1\"; .\\download_cli.ps1"),
        extra_paths: &[".local/bin/goose"],
        docs: "https://github.com/aaif-goose/goose",
        auth_paths: &[auth_file(".config/goose/secrets.yaml")],
    },
    AgentSpec {
        id: "pi",
        label: "Pi",
        bin: "pi",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "npm install -g @earendil-works/pi-coding-agent",
        install_cmd_windows: Some("npm install -g @earendil-works/pi-coding-agent"),
        extra_paths: &[],
        docs: "https://github.com/earendil-works/pi/tree/main/packages/coding-agent",
        auth_paths: &[auth_file(".pi/agent/auth.json")],
    },
    AgentSpec {
        id: "plandex",
        label: "Plandex",
        bin: "plandex",
        mcp: McpWiring::None,
        resume: Resume::No,
        // No installer: `plandex.ai`, which served the script and the version
        // it downloads, no longer resolves (checked 2026-12-22).
        install_cmd: "",
        install_cmd_windows: None,
        extra_paths: &[],
        docs: "https://github.com/plandex-ai/plandex",
        auth_paths: &[auth_file(".plandex-home-v2/auth.json")],
    },
    AgentSpec {
        id: "swe-agent",
        label: "SWE-agent",
        bin: "sweagent",
        mcp: McpWiring::None,
        resume: Resume::No,
        // PyPI has no `swe-agent`, its `sweagent` is a 2024 placeholder, and
        // the program needs its repository beside it (`config/`, `tools/`): the
        // documented install is an editable one from a clone.
        install_cmd: with_uv!(r#"d="$HOME/.local/share/SWE-agent"; if [ -d "$d/.git" ]; then git -C "$d" pull --ff-only; else git clone --depth 1 https://github.com/SWE-agent/SWE-agent.git "$d"; fi && uv tool install --upgrade --python 3.12 --editable "$d""#),
        install_cmd_windows: None,
        extra_paths: &[".local/bin/sweagent"],
        docs: "https://swe-agent.com/latest/installation/source/",
        auth_paths: &[],
    },
    AgentSpec {
        id: "mini-swe-agent",
        label: "mini-SWE-agent",
        bin: "mini",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: with_uv!("uv tool install --upgrade --python 3.12 mini-swe-agent"),
        // Vibe's Windows route to uv: `pip install --user` puts its scripts in
        // a `Python3XY` folder no launcher dir covers.
        install_cmd_windows: Some(
            r#"$env:UV_UNMANAGED_INSTALL = "$env:USERPROFILE\.local\bin"; irm https://astral.sh/uv/install.ps1 | iex; $uv = "$env:USERPROFILE\.local\bin\uv.exe"; & $uv tool install --upgrade --python 3.12 mini-swe-agent"#,
        ),
        extra_paths: &[".local/bin/mini"],
        docs: "https://mini-swe-agent.com/latest/quickstart/",
        // `~/.config/mini-swe-agent/.env` is loaded as environment: per scope.
        auth_paths: &[],
    },
    AgentSpec {
        id: "crush",
        label: "Crush",
        bin: "crush",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "npm install -g @charmland/crush",
        install_cmd_windows: Some("npm install -g @charmland/crush"),
        extra_paths: &[],
        docs: "https://github.com/charmbracelet/crush",
        auth_paths: &[],
    },
    AgentSpec {
        id: "amp",
        label: "Amp",
        bin: "amp",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "npm install -g @ampcode/cli",
        install_cmd_windows: Some("npm install -g @ampcode/cli"),
        extra_paths: &[],
        docs: "https://ampcode.com/",
        auth_paths: &[auth_file(".local/share/amp/secrets.json")],
    },
    AgentSpec {
        id: "kimi",
        label: "Kimi Code",
        bin: "kimi",
        mcp: McpWiring::None,
        resume: Resume::No,
        // `/kimi-code/`, not the bare host path: that one serves the
        // deprecated Python `kimi-cli` (whose own installer renames it to
        // `kimi-legacy` when Kimi Code lands beside it). Both put `kimi` in
        // `~/.kimi-code/bin`.
        install_cmd: "curl -LsSf https://code.kimi.com/kimi-code/install.sh | bash",
        install_cmd_windows: Some("Invoke-RestMethod https://code.kimi.com/kimi-code/install.ps1 | Invoke-Expression"),
        extra_paths: &[".kimi-code/bin/kimi", ".local/bin/kimi"],
        docs: "https://code.kimi.com/kimi-code",
        auth_paths: &[auth_dir(".kimi-code/credentials", DirNames::Json)],
    },
    AgentSpec {
        id: "qoder",
        label: "Qoder",
        // The CLI itself. `qoder` is the vendor's launcher script, which the
        // installer leaves in `~/.qoder/entry` and which may start the Qoder
        // IDE instead; typed in a shell tab it gets this CLI's shim
        // (`agent_bin::VENDOR_ALIASES`).
        bin: "qodercli",
        mcp: McpWiring::None,
        resume: Resume::No,
        install_cmd: "curl -fsSL https://qoder.com/install | bash",
        // The script hands its arguments to `qodercli install`.
        install_cmd_windows: Some("& ([scriptblock]::Create((irm https://qoder.com/install.ps1))) --skip-path"),
        // Windows: `qodercli.exe` in a folder of the same name (1.2.5).
        extra_paths: &[".local/bin/qodercli", ".qoder/bin/qodercli/qodercli"],
        docs: "https://docs.qoder.com/cli/installation",
        auth_paths: &[auth_file(".qoder/.auth")],
    },
    AgentSpec {
        id: "muse",
        label: "Meta Muse Code",
        bin: "muse",
        mcp: McpWiring::None,
        // The folder's latest session (1.4.15); `muse_session::resolve` aims
        // it at the Resume menu's pick, or drops it where there is none.
        resume: Resume::Args(&["resume", "--last"]),
        install_cmd: "curl -fsSL https://dev.meta.ai/install.sh | bash",
        // Meta's Windows installer (dev.meta.ai/docs/muse-code, 2442f): a
        // `muse.cmd` in `%LOCALAPPDATA%\Programs\muse` (`agent_install::bin_dirs_for`).
        install_cmd_windows: Some("irm https://dev.meta.ai/install.ps1 | iex"),
        extra_paths: &[".local/bin/muse"],
        docs: "https://dev.meta.ai",
        auth_paths: &[auth_file(".config/muse/auth.json")],
    },
];

pub(crate) fn find_spec(id: &str) -> Option<&'static AgentSpec> {
    AGENTS.iter().find(|a| a.id == id)
}

/// Every agent CLI's binary name — the registry as a plain set, for callers that
/// only need "is this command an agent?".
///
/// It exists so `services::sandbox::is_agent_cmd` (which decides whether a spawn
/// is containerized under `SandboxScope::Agents`) reads the *same* table the +
/// menu lists from. A hand-copied second list is how an agent added here would
/// silently start running outside the container.
pub fn agent_bins() -> Vec<&'static str> {
    AGENTS.iter().map(|a| a.bin).collect()
}

/// Whether `bin` is a registry CLI's binary name: the one test
/// `paths::resolve_executable` applies before it searches the install tree's
/// launcher dirs (`agent_install::bin_dirs`), which no other name resolves to.
pub fn is_agent_bin(bin: &str) -> bool {
    AGENTS.iter().any(|a| a.bin == bin)
}

/// The launch args that bring a resumable built-in agent tab's conversation
/// back (`Resume`), or `None` for a CLI with no per-session resume or a
/// command the registry does not list.
pub fn resume_args_for_bin(bin: &str, session_id: &str) -> Option<Vec<String>> {
    match AGENTS.iter().find(|a| a.bin == bin)?.resume {
        Resume::No => None,
        Resume::Args(args) => Some(
            args.iter()
                .map(|a| if *a == SESSION_ID { session_id.to_string() } else { (*a).to_string() })
                .collect(),
        ),
    }
}

/// Whether a built-in agent tab running `bin` resumes across a restart.
pub fn is_resumable_bin(bin: &str) -> bool {
    AGENTS.iter().any(|a| a.bin == bin && a.resume != Resume::No)
}

/// `src/lib/agents/agentCliTable.ts`: the registry as the frontend's static
/// table, for the synchronous paths that cannot await `list_agents` (a
/// restored tab's kind, its resume args, the + menu's rows). One source, so a
/// CLI added here restores as an agent rather than a shell.
/// `the_generated_agent_cli_table_ts_is_current` holds the file to this.
pub fn agent_cli_table_ts() -> String {
    fn quoted(s: &str) -> String {
        serde_json::to_string(s).expect("a string serializes")
    }
    let mut out = String::from(
        "// Generated from src-tauri/src/services/agent/agent_registry.rs (`AGENTS`) — do not edit.\n\
         // Regenerate: UPDATE_AGENT_CLI_TABLE=1 cargo test --manifest-path src-tauri/Cargo.toml -q --lib -- the_generated_agent_cli_table_ts_is_current\n\
         //\n\
         // The built-in agent CLIs in menu order: registry id, the binary a tab\n\
         // runs (its `cmd`), display name, and the args that resume a restarted\n\
         // tab (`null`: not resumable; `SESSION_ID_ARG` stands for the tab's\n\
         // session id). Read through `lib/agents/agentClis.ts`.\n\n\
         export const SESSION_ID_ARG = ",
    );
    out.push_str(&quoted(SESSION_ID));
    out.push_str(
        ";\n\n\
         export interface AgentCliRow {\n\
         \x20 readonly id: string;\n\
         \x20 readonly bin: string;\n\
         \x20 readonly label: string;\n\
         \x20 readonly resume: readonly string[] | null;\n\
         }\n\n\
         export const AGENT_CLI_ROWS: readonly AgentCliRow[] = [\n",
    );
    for a in AGENTS {
        let resume = match a.resume {
            Resume::No => "null".to_string(),
            Resume::Args(args) => {
                format!("[{}]", args.iter().map(|x| quoted(x)).collect::<Vec<_>>().join(", "))
            }
        };
        out.push_str(&format!(
            "  {{ id: {}, bin: {}, label: {}, resume: {resume} }},\n",
            quoted(a.id),
            quoted(a.bin),
            quoted(a.label)
        ));
    }
    out.push_str("];\n");
    out
}

/// The registry's display name for an agent CLI's binary ("claude" → "Claude"),
/// or `None` for a command the registry does not list. It lets a surface say
/// which agent a tab runs without publishing the command itself — the phone's
/// tab list is one (`services::mobile_control::discovery`).
pub fn agent_label_for_bin(bin: &str) -> Option<&'static str> {
    AGENTS.iter().find(|a| a.bin == bin).map(|a| a.label)
}

/// The registry's display name for an agent id ("claude" → "Claude").
pub fn agent_label_for_id(id: &str) -> Option<&'static str> {
    AGENTS.iter().find(|a| a.id == id).map(|a| a.label)
}

/// The registry id of the agent whose binary is `bin` — what the settings'
/// `disabled_agents` list names (`SettingsSubPanels`' Manage CLIs switches).
pub fn agent_id_for_bin(bin: &str) -> Option<&'static str> {
    AGENTS.iter().find(|a| a.bin == bin).map(|a| a.id)
}

/// Where `spec`'s binary actually lives — on `PATH` (including Tabtivity's
/// supplemental Windows/macOS fallback dirs) or in one of its well-known
/// per-user install locations — or `None` when it isn't installed. The single
/// resolver behind both `spec_is_installed` and `uninstall_agent` (removal
/// deletes exactly the file detection found, never a guess).
///
/// PATH lookup goes through the shared cross-platform helper (`where` on Windows,
/// `which` elsewhere): `which` does not exist on Windows, so probing it directly
/// reported every Windows install — Claude included — as missing.
pub(crate) fn resolve_spec_path(spec: &AgentSpec) -> Option<std::path::PathBuf> {
    crate::paths::resolve_executable(spec.bin)
        .or_else(|| spec_path_in_homes(spec, &install_homes(), &|path| path.exists()))
}

/// Tabtivity's own install home first, then the user's.
fn install_homes() -> [std::path::PathBuf; 2] {
    [crate::services::agent_install::install_root(), crate::paths::home_dir()]
}

/// The half of [`resolve_spec_path`] past `PATH`: `spec`'s well-known per-user
/// install locations under `homes`.
pub(crate) fn spec_path_in_homes(
    spec: &AgentSpec,
    homes: &[std::path::PathBuf],
    exists: &impl Fn(&std::path::Path) -> bool,
) -> Option<std::path::PathBuf> {
    homes.iter().find_map(|home| spec.extra_paths.iter().find_map(|rel| {
        let base = home.join(rel);
        if exists(&base) {
            return Some(base);
        }
        // On Windows the extra paths omit the executable extension that the
        // installer actually writes (e.g. `.local/bin/claude` → `claude.exe`).
        if cfg!(target_os = "windows") {
            for ext in ["exe", "cmd", "bat", "ps1"] {
                let cand = base.with_extension(ext);
                if exists(&cand) {
                    return Some(cand);
                }
            }
        }
        None
    }))
}

/// Every registry CLI on this machine with where it lives, in registry order:
/// [`resolve_spec_path`] for all of them in one pass (`paths::PathLookup`), for
/// whatever asks about the whole registry. A plain loop over the resolver is
/// what made listing agents slow on Windows.
pub(crate) fn installed_specs() -> Vec<(&'static AgentSpec, std::path::PathBuf)> {
    let lookup = crate::paths::PathLookup::current();
    let homes = install_homes();
    AGENTS
        .iter()
        .filter_map(|spec| {
            let path = lookup
                .resolve(spec.bin)
                .or_else(|| spec_path_in_homes(spec, &homes, &|path| lookup.exists(path)))?;
            Some((spec, path))
        })
        .collect()
}

/// True when an agent's binary is reachable on `PATH` or in one of its
/// well-known user install locations.
pub(crate) fn spec_is_installed(spec: &AgentSpec) -> bool {
    resolve_spec_path(spec).is_some()
}

/// Sync install probe for callers outside the agent registry (e.g. the local-
/// model drivers in `services::local_drivers`). Looks `bin` up in the registry first so
/// it reuses the known user install locations; falls back to a bare PATH lookup
/// for binaries the registry doesn't track (e.g. Droid).
pub fn binary_is_installed(bin: &str) -> bool {
    AGENTS
        .iter()
        .find(|a| a.bin == bin)
        .map(spec_is_installed)
        .unwrap_or_else(|| crate::paths::binary_on_path(bin))
}

/// Resolve an agent by registry `id` *or* binary name. The schedule is keyed by
/// whatever the settings panel handed it (the id), while the + menu's tab
/// specs speak in binaries (`agy`, `gpte`); accepting both means a schedule
/// written by either surface finds its agent.
pub(crate) fn find_spec_by_id_or_bin(agent: &str) -> Option<&'static AgentSpec> {
    find_spec(agent).or_else(|| AGENTS.iter().find(|a| a.bin == agent))
}

/// The folder every warm-up runs in. A print-mode agent records its session
/// under its working directory (Claude keys `~/.claude/projects/` by cwd), so
/// the run gets a directory of its own under Tabtivity's state dir rather than a
/// project's: it must not show up in any project's resume list, and it must
/// not be able to read anything a project holds. Nothing else lives here.
pub(crate) fn warmup_dir() -> Result<std::path::PathBuf, String> {
    let dir = crate::storage::state_dir().join("agent-cron");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// Run `cmd`, an agent CLI started for a probe (`/usage`, `--version`, the
/// warm-up, the model listing, `claude doctor`), in Tabtivity's probe home
/// instead of the user's own `$HOME`, and in the probe fence where there is one
/// (`services::install_fence::wrap_probe`): the home
/// (`agent_home::prepare_probe_home`: the stored logins, no hooks, no global
/// layer) is prepared off the async worker, `cmd` gets its environment
/// ([`apply_probe_home`]), and the whole command is wrapped. `cmd` must have its
/// program, arguments, environment and directory (`cwd`, the warm-up folder)
/// already: a fence's command is built from them, so what a caller sets
/// afterwards on the returned command is only its pipes, its process group and
/// the like. Refuses, rather than falling back to the real home or to no
/// fence, when the home cannot be prepared or Linux or macOS has no working
/// fence (an error that starts with `install_fence::PROBE_REFUSAL`); Windows
/// has no fence and runs it as before.
pub(crate) async fn into_probe_fence(
    mut cmd: std::process::Command,
    spec: &'static AgentSpec,
    cwd: &std::path::Path,
) -> Result<std::process::Command, String> {
    let cwd = cwd.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let home = crate::services::agent_home::prepare_probe_home(&cwd).map_err(|e| format!("probe home: {e}"))?;
        apply_probe_home(&mut cmd, spec, &home.dir);
        let run = crate::services::install_fence::ProbeRun::new(
            &crate::storage::state_dir(),
            &crate::paths::home_dir(),
            &home.dir,
            &cwd,
        );
        crate::services::install_fence::wrap_probe(cmd, &run)
    })
    .await
    .map_err(|e| format!("probe home: {e}"))?
}

/// Give `cmd` the environment of the probe home `home`: its `HOME` (and the
/// Windows equivalents), and none of the variables that would point the CLI
/// at the user's own config folder.
pub(crate) fn apply_probe_home(cmd: &mut std::process::Command, spec: &AgentSpec, home: &std::path::Path) {
    use crate::services::agent_home as homes;
    for var in homes::PROBE_UNSET {
        cmd.env_remove(var);
    }
    cmd.envs(homes::probe_env_for(cfg!(windows), home, spec.bin));
}

/// Ask one agent CLI what version it is, once.
///
/// Same spawn shape as the usage read above and for the same reasons: argv
/// (never a shell line), stdin closed so a CLI that ignores `--version` and
/// opens its TUI has nothing to read, its own process group, `kill_on_drop` so
/// the timeout actually reaps, and the state dir as cwd so no project folder's
/// first-run trust prompt gets in the way of a question that has nothing to do
/// with that folder.
pub(crate) async fn probe_agent_version(
    spec: &'static AgentSpec,
    path: &std::path::Path,
) -> Result<String, String> {
    use crate::services::agent_versions as versions;

    let argv = versions::version_argv(spec.id)
        .ok_or_else(|| format!("{} has no known version flag", spec.label))?;
    let cwd = warmup_dir()?;

    let mut std_cmd = crate::paths::command_no_window(path);
    std_cmd.args(&argv).envs(versions::version_env(spec.id).iter().copied()).current_dir(&cwd);
    let std_cmd = into_probe_fence(std_cmd, spec, &cwd).await?;
    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    let output = match tokio::time::timeout(versions::VERSION_TIMEOUT, async {
        cmd.spawn()
            .map_err(|e| format!("cannot start {}: {e}", path.display()))?
            .wait_with_output()
            .await
            .map_err(|e| format!("{} did not run: {e}", spec.label))
    })
    .await
    {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Err(error),
        Err(_) => {
            return Err(format!(
                "{} did not answer within {}s",
                spec.label,
                versions::VERSION_TIMEOUT.as_secs()
            ))
        }
    };
    versions::version_text(
        &String::from_utf8_lossy(&output.stdout),
        &String::from_utf8_lossy(&output.stderr),
        output.status.code(),
    )
}

/// Whether the host's `codex` takes `--no-daemon` at launch, from the version
/// store alone — a tab spawn never waits on a probe. A missing or day-old entry
/// is refreshed in the background (one probe at a time, however many tabs a
/// relaunch restores at once), so it is the *next* Codex tab that benefits;
/// until then this answers from what the store holds, or no.
pub(crate) fn codex_takes_no_daemon() -> bool {
    use std::sync::atomic::AtomicBool;
    static PROBING: AtomicBool = AtomicBool::new(false);
    host_agent_version_says("codex", &PROBING, crate::services::agent_versions::codex_takes_no_daemon)
}

/// Whether the host's `agy` has the quota JSON `agy usage --json` is read for
/// (1.5.29 and later), read the same way as [`codex_takes_no_daemon`].
pub(crate) fn antigravity_reads_usage_json() -> bool {
    use std::sync::atomic::AtomicBool;
    static PROBING: AtomicBool = AtomicBool::new(false);
    host_agent_version_says("antigravity", &PROBING, crate::services::agent_versions::antigravity_usage_json)
}

/// Whether the host's `agy` sends the status-line payload
/// `antigravity_line` reads (1.5.29 and later), read the same way.
pub(crate) fn antigravity_sends_status_line() -> bool {
    use std::sync::atomic::AtomicBool;
    static PROBING: AtomicBool = AtomicBool::new(false);
    host_agent_version_says("antigravity", &PROBING, crate::services::agent_versions::antigravity_status_line_json)
}

/// Whether the host's `vibe` takes `--session-id` (3.2.3 on) — read the same
/// way, never waiting on a probe.
pub(crate) fn vibe_takes_session_id() -> bool {
    use std::sync::atomic::AtomicBool;
    static PROBING: AtomicBool = AtomicBool::new(false);
    host_agent_version_says("vibe", &PROBING, crate::services::agent_versions::vibe_takes_session_id)
}

/// Whether the host's `agy` has `agy login` (1.5.28 and later): the sign-in
/// tab runs `login --no-browser` and the signed-in check asks `login --status`
/// only then. Read like [`codex_takes_no_daemon`], never waiting on a probe.
pub(crate) fn antigravity_has_login_command() -> bool {
    use std::sync::atomic::AtomicBool;
    static PROBING: AtomicBool = AtomicBool::new(false);
    host_agent_version_says("antigravity", &PROBING, crate::services::agent_versions::antigravity_has_login)
}

/// The sign-in ways that depend on the host's CLI version, the one answer the
/// desktop's sign-in tabs (`agent_sign_in_ways`) and the phone (`/status`'s
/// `sign_in_ways`) read, so both start the same launch
/// (`src/lib/agents/signInLaunch.ts`). A field is absent from the JSON of a
/// build that predates it, and means today's launch there.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
pub struct SignInWays {
    /// Antigravity signs in with `agy login --no-browser` (1.5.28 and later)
    /// instead of a plain launch that signs in as it starts.
    pub antigravity_login: bool,
}

pub fn sign_in_ways() -> SignInWays {
    SignInWays { antigravity_login: antigravity_has_login_command() }
}

/// Answer `check` from the version store's entry for `agent`, refreshing a
/// missing or day-old entry in the background (one probe per agent at a time).
pub(crate) fn host_agent_version_says(
    agent: &'static str,
    probing: &'static std::sync::atomic::AtomicBool,
    check: fn(Option<&crate::services::agent_versions::Seen>) -> bool,
) -> bool {
    use crate::services::agent_versions as versions;
    use std::sync::atomic::Ordering;

    let store = versions::load();
    let seen = store.get(agent);
    let path = find_spec(agent).and_then(resolve_spec_path);
    let stale = !seen.is_some_and(|seen| {
        path.as_deref()
            .is_some_and(|path| versions::fresh_for_path(seen, versions::PROBE_TTL, path))
    });
    if stale && !probing.swap(true, Ordering::SeqCst) {
        if let Some(spec) = find_spec(agent).filter(|_| path.is_some()) {
            let path = path.expect("checked above");
            app_core::rt::spawn(async move {
                let result = probe_agent_version(spec, &path).await;
                // A missing fence says nothing about the CLI: not kept.
                if !result.as_ref().is_err_and(|e| crate::services::install_fence::is_refusal(e)) {
                    versions::remember(spec.id, result, &path);
                }
                probing.store(false, Ordering::SeqCst);
            });
        } else {
            probing.store(false, Ordering::SeqCst);
        }
    }
    check(seen)
}

/// The identity of the executable `agent` (registry id or binary name) runs as
/// on this host — what `services::model_rows` keys a CLI build by. `None` for
/// an unknown or missing CLI.
pub fn installed_source(agent: &str) -> Option<(&'static str, crate::services::agent_versions::VersionSource)> {
    let spec = find_spec_by_id_or_bin(agent)?;
    let path = resolve_spec_path(spec)?;
    Some((spec.id, crate::services::agent_versions::version_source(&path)?))
}

#[cfg(test)]
mod installer_tests;
