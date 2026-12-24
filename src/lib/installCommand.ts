import { useProjectsStore } from "../stores/projects";
import { openTabInRootConsole, useRootOverlayStore } from "../stores/rootOverlay";
import { IS_HOST_MAC, IS_HOST_WINDOWS } from "./platform";
import { translateNow, type TranslationKey } from "./i18n";

/** A supported git-hosting provider, as chosen in the fork-import dropdown and
 *  the publish-to-GitHub/GitLab dialog. */
export type GitHostProvider = "github" | "gitlab";

/** Homebrew's own installer, as brew.sh gives it. */
export const HOMEBREW_BOOTSTRAP =
  '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

/** `text` as one single-quoted shell word. */
function shellWord(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** A tool whose Intel Mac route without Homebrew is named in the message. */
export type MacTool = "tmux" | "gh" | "glab" | "mactex" | "openvpn";

/** What an Intel Mac without Homebrew reads instead of an install: why nothing
 *  ran, and `tool`'s own official route. */
export function intelMacNote(tool: MacTool): string {
  return `${translateNow("install.homebrewAppleSiliconOnly")} ${translateNow(`install.intelMac.${tool}`)}`;
}

/** A `brew …` line for a Mac that may have no Homebrew (2442t): installs it
 *  first when `brew` is missing, puts it on this shell's PATH, then runs
 *  `command`. Homebrew's installer aborts on a Mac that is not `arm64`, so on
 *  an Intel Mac the line shows `note` and stops instead; one that has `brew`
 *  runs `command` as usual. The processor is asked with `sysctl`: a terminal
 *  under Rosetta says `x86_64` on Apple silicon, so there the installer (which
 *  reads `uname -m`) and Apple silicon's brew (which refuses to install under
 *  Rosetta) both run through `arch -arm64`. Typed into zsh (the default shell)
 *  or bash 3.2: no `!`, which bash would expand. Call it at click or render
 *  time: the note is in the language of the moment. */
export function withHomebrew(command: string, note: string = translateNow("install.homebrewAppleSiliconOnly")): string {
  const shellenv = 'eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"';
  const sysctl = (name: string) => `[ "$(sysctl -n ${name} 2>/dev/null)" = 1 ]`;
  const install = `if ${sysctl("hw.optional.arm64")}; then arch -arm64 ${HOMEBREW_BOOTSTRAP} && ${shellenv}; else echo ${shellWord(note)}; false; fi`;
  const rosetta = `if ${sysctl("sysctl.proc_translated")} && [ "$(command -v brew)" = /opt/homebrew/bin/brew ]; then brew() { arch -arm64 /opt/homebrew/bin/brew "$@"; }; fi`;
  return `{ command -v brew >/dev/null 2>&1 || { ${install}; }; } && { ${rosetta}; ${command}; }`;
}

/** The Mac's git comes with Apple's Command Line Tools; their installer is the
 *  system's own dialog, so no Homebrew is needed for it (2442t). */
export const MAC_GIT_INSTALL = "xcode-select --install";

/** `command` for a Mac that may have no Command Line Tools: asks for them when
 *  no developer folder holds a git, shows `note`, waits until Apple's installer
 *  is done, then runs `command`. Ctrl+C ends the wait and the line. Runs in zsh
 *  and in the Mac's bash 3.2, typed: no `!`, which bash would expand. */
export function withCommandLineTools(command: string, note: string): string {
  const quoted = shellWord(note);
  const ready = 'clt() { d=$(xcode-select -p 2>/dev/null) && [ -x "$d/usr/bin/git" ]; }';
  return `${ready}; { clt || { ${MAC_GIT_INSTALL}; echo ${quoted}; until clt; do sleep 3; done; }; } && ${command}`;
}

/** Installs tmux, which persistent local terminals and phone terminals run in
 *  (2442r). A Mac ships without it. */
export function tmuxInstallCmd(): string {
  return IS_HOST_MAC ? withHomebrew("brew install tmux", intelMacNote("tmux")) : "sudo apt-get install -y tmux";
}

/** Installs Tailscale, which carries the phone's connection. The Linux line
 *  stops on a failed download (`curl … | sh` would exit 0 on empty input and
 *  go on to `sudo`) and makes the user's own account the operator, so
 *  `tailscale serve` needs no `sudo`; the Mac gets Tailscale's own package,
 *  which serves Intel Macs too. No `!`, which bash would expand. */
export function tailscaleInstall(): { command: string; shellKind: InstallShellKind } {
  if (IS_HOST_WINDOWS) {
    return { command: "winget install --id Tailscale.Tailscale -e --source winget", shellKind: "default" };
  }
  if (IS_HOST_MAC) {
    return {
      command: 'd=$(mktemp -d) && curl -fL -o "$d/Tailscale.pkg" https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg && sudo installer -pkg "$d/Tailscale.pkg" -target / && open /Applications/Tailscale.app',
      shellKind: "bash",
    };
  }
  return {
    command: 's=$(if command -v curl >/dev/null; then curl -fsSL https://tailscale.com/install.sh; else wget -qO- https://tailscale.com/install.sh; fi) && sh -c "$s" && sudo tailscale up --operator="$(id -un)"',
    shellKind: "bash",
  };
}

/** The line under the Install Tailscale button: what comes after the click on
 *  this host. Signing in stays with the user. */
export function tailscaleInstallNextKey(): TranslationKey {
  if (IS_HOST_WINDOWS) return "mobile.installTailscaleNextWindows";
  return IS_HOST_MAC ? "mobile.installTailscaleNextMac" : "mobile.installTailscaleNextLinux";
}

/** OS-appropriate install command for a hosting provider's own CLI — the tool
 *  that actually talks to the host's API (`gh repo`/`glab repo`, forking,
 *  publishing), which plain `git` cannot do. Shared by the fork-import banner
 *  (`ProjectDialog`) and the publish banner (`ProjectPill`'s `PublishWindow`)
 *  so the two don't carry separate copies that can drift. */
export const PROVIDER_CLI_INSTALL: Record<GitHostProvider, { bin: string; cmd: string }> = {
  github: {
    bin: "gh",
    get cmd() {
      if (IS_HOST_WINDOWS) return "winget install --id GitHub.cli -e --source winget";
      return IS_HOST_MAC ? withHomebrew("brew install gh", intelMacNote("gh")) : "sudo apt-get install -y gh";
    },
  },
  gitlab: {
    bin: "glab",
    get cmd() {
      if (IS_HOST_WINDOWS) return "winget install --id GitLab.GLab -e --source winget";
      return IS_HOST_MAC ? withHomebrew("brew install glab", intelMacNote("glab")) : "sudo apt-get install -y glab";
    },
  },
};

/** The CLI's own sign-in command. Run in a visible terminal (via
 *  `runInstallInTab`) rather than headlessly — both `gh auth login` and `glab
 *  auth login` are interactive (a browser handoff, or a pasted one-time code). */
export function providerAuthLoginCmd(provider: GitHostProvider): string {
  return provider === "gitlab" ? "glab auth login" : "gh auth login";
}

/**
 * One-click "install in a terminal tab" helper.
 *
 * Tabtivity's policy is that any install-via-command flow (Ollama models, agent
 * CLIs, and external tools like a LaTeX/TeX distribution or sshfs) must be a
 * single click that opens a fresh terminal tab and *runs* the command — never a
 * "copy this command and run it yourself" manual step.
 *
 * The command is typed into the freshly-spawned shell via the tab's
 * `initialInput`; `TerminalView` submits it with a trailing CR once the shell is
 * ready, so the install actually executes. Interactive prompts (a `sudo`
 * password, MiKTeX's installer, etc.) are answered directly in that visible
 * terminal — Tabtivity never has to handle them.
 *
 * The tab opens in the **root** scope (installs are machine-global, not project
 * scoped). The active project is deliberately left unchanged — switching scope
 * from a settings click would be jarring. Instead the install is surfaced in the
 * **root console** (`layout/RootOverlay`), which floats over whatever is open
 * with the install's tab in front, so the user watches the install — and answers
 * its prompts — right where they clicked. The console's panes are attach-only
 * views, so closing it leaves the install running in its root tab. That tab
 * pulses in the console's strip until the user clicks it, so it stands out
 * among the console's other tabs.
 */
export type InstallShellKind = "bash" | "powershell" | "default";

/** Explicit terminal program for an installer shell. Shell-specific syntax must
 * never be submitted to the host's unrelated default shell. */
export function installShellCommand(shellKind: InstallShellKind): string {
  if (shellKind === "bash") return "/bin/bash";
  if (shellKind === "powershell") return "powershell.exe";
  return "";
}

/** The shell a container image build (`sandbox_preflight`'s `build_command`)
 *  runs in. The backend quotes the Dockerfile directory as `'…'` for exactly
 *  these two shells; the Windows default shell is cmd.exe, which does not treat
 *  `'` as a quote, so it must never be `"default"`. */
export function containerBuildShell(windows: boolean = IS_HOST_WINDOWS): InstallShellKind {
  return windows ? "powershell" : "bash";
}

/** The shell for an install command the user typed themselves (a custom agent).
 *  On Windows the default shell is cmd.exe, which cannot run PowerShell syntax
 *  such as `irm https://… | iex`, so a command that reads as PowerShell goes to
 *  PowerShell; everything else (`npm install -g …`, `pip …`) keeps the host's
 *  default. Elsewhere the default shell is already the user's own. */
export function customInstallShell(
  command: string,
  windows: boolean = IS_HOST_WINDOWS,
): InstallShellKind {
  const looksLikePowerShell = /\|\s*iex\b|\b(?:irm|iwr|Invoke-[A-Za-z]+)\b|\$env:|\$\(|\bSet-[A-Za-z]+\b/i.test(command);
  return windows && looksLikePowerShell ? "powershell" : "default";
}

export function runInstallInTab(
  label: string,
  command: string,
  shellKind: InstallShellKind,
): void {
  const rootDir = useProjectsStore.getState().rootDir ?? "";
  openTabInRootConsole({
    label,
    cmd: installShellCommand(shellKind),
    cwd: rootDir, // empty resolves to ~/tabtivity/root on the backend
    kind: "shell",
    initialInput: command,
  }, (tab) => useRootOverlayStore.getState().markInstallTab(tab.key));
}

/**
 * Per-OS command that installs Node.js (and with it `npm`). Most agent CLIs
 * install via `npm install -g …`, so when `npm` is missing the Manage Agents
 * panel (and the intro wizard) offers this first. nvm installs Node without administrator rights and
 * works identically on Linux and macOS; Windows uses winget (present on Windows
 * 10/11) and runs in either PowerShell or Command Prompt.
 */
export const NODE_INSTALL: Record<
  "windows" | "macos" | "linux",
  { command: string; shellKey: TranslationKey; shellKind: InstallShellKind }
> = {
  linux: {
    command:
      'curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm install --lts && nvm alias default "$(nvm current)"',
    shellKey: "install.shellBash",
    shellKind: "bash",
  },
  macos: {
    command:
      'curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm install --lts && nvm alias default "$(nvm current)"',
    shellKey: "install.shellBash",
    shellKind: "bash",
  },
  windows: {
    command: "winget install OpenJS.NodeJS.LTS",
    shellKey: "install.shellPowerShellOrCmd",
    shellKind: "default",
  },
};

/* `nvm install` leaves an existing `default` alias alone, so an old default
 * would still be "too old": the line points it at the version just installed,
 * which the user's own terminals then use too (said beside the button). */

/** {@link NODE_INSTALL} for `os` as it is run: on a Mac nvm stops without the
 *  Command Line Tools, so the line gets those first. */
export function nodeInstall(os: keyof typeof NODE_INSTALL, t: (key: TranslationKey) => string) {
  const install = NODE_INSTALL[os];
  if (os !== "macos") return install;
  return { ...install, command: withCommandLineTools(install.command, t("install.macToolsWait")) };
}

export const NODE_DOWNLOAD_URL = "https://nodejs.org/en/download";

/** Backend `NodeRuntimeStatus` (`node_runtime_status`). */
export interface NodeRuntimeStatus {
  npm: boolean;
  /** `node --version`, e.g. `v22.22.1`; null when Node is absent. */
  version: string | null;
  min_major: number;
  too_old: boolean;
}
