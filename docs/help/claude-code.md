---
id: claude-code
title: Claude Code in Tabtivity
keywords: [claude, claude code, anthropic, install, login, sign in, resume, update, trust, mcp]
related: [agent-clis, root-console, scheduled-prompts]
---

Claude Code is Anthropic's coding agent CLI (command `claude`). Tabtivity runs it
in agent tabs, resumes its exact conversation after a restart, and hands it
Tabtivity's help and root tools over MCP.

## Install

No Node.js needed; Claude uses its own native installer.

1. Open **Settings → Agents → Manage CLIs**.
2. On the Claude row click **Install Claude** (or **Run in terminal** to watch
   it in a terminal tab). The command Tabtivity runs:
   - Linux / macOS: `curl -fsSL https://claude.ai/install.sh | bash`
   - Windows (PowerShell): `irm https://claude.ai/install.ps1 | iex`
3. The binary lands in `~/.local/bin/claude`. Tabtivity checks that folder even
   when it is not on PATH. If the row still says not installed, click
   **Re-check**.

## Sign in

1. Open a project, click `+` on its tab bar → **Agents & CLIs** → **Claude**.
2. On first start Claude Code asks how to log in: your Claude subscription or
   an Anthropic Console (API) account. Approve in the browser that opens; if
   none opens, copy the printed link into your browser.
3. The login is stored by Claude itself and used by every Claude tab.
   To switch accounts later type `/login` in a Claude tab.
4. Optional fallback: Settings → Agents → the Claude card's **Claude
   long-lived token** (also under Accounts & keys). **Generate token** opens
   a tab that runs `claude setup-token`; the
   token (it lasts a year) is saved in the system keyring as soon as it shows
   up, or paste one (`sk-ant-oat…`) and **Save**. New Claude tabs use it only
   while there is no shared Claude login, so a tab still starts after the login
   expired or was removed. Tabs on the token have no Remote Control and no
   Claude in Chrome. **Also use on remote hosts** sends the token to a remote
   host's Claude tabs too, over ssh's encrypted environment channel; a host
   with a login of its own keeps it. **Remove** deletes the token. When a
   login has expired, the Chat offers **Sign in** under the last answer, and
   **Continue on saved token** (restarts the tab on the token) when one is saved.
   On the token, the 5-hour and weekly limits under the chat come from Claude's
   answers instead of the account: they appear after the first answer in the
   project (not on Windows). Your own Claude status line stays as it is; one you
   change with `/statusline` shows once the tab is opened again.

## First use

- The tab starts in the project folder. Claude reads the shared `AGENTS.md`
  that Tabtivity scaffolds, as long as the project (or a parent folder) has no
  `CLAUDE.md`; once one exists, Claude reads that instead, so keep an
  `@AGENTS.md` line in it. New projects get no `CLAUDE.md`.
- The first time Claude opens in a folder it asks whether you trust it.
  Answer it yourself; Tabtivity never answers that question for you.
- Permission modes (plan, accept edits, …) are Claude's own: switch them with
  Shift+Tab inside the tab. Tabtivity re-applies the mode Claude last recorded
  when it resumes the conversation.
- In a box scope, Claude gets `--add-dir` for every member folder.
- The facts row under the chat shows how much of the context window is left
  as a percentage; click it, like the usage limits beside it, to switch
  between percent and bar (it turns amber at 10 % or less). The
  figure comes from Claude's own status line when the screen shows one; with
  none, Tabtivity works it out from the last answer and the window size Claude
  reports to its hooks (Claude 2.1.345 and later), and leaves it out until
  the first answer and again after a compaction until the next one. When a
  turn's final answer came from another model than the turn before (a fallback,
  or a switch made outside the `/model` picker), a small model name sits under
  it; a `/model` switch is already marked by its own line.

## Resume

Claude tabs come back on their exact prior conversation after a Tabtivity
restart. Tabtivity records each tab's session through Claude's session hooks,
which it registers in the project's own agent home, never in your personal
Claude configuration.

## Updating

Claude never updates itself inside a Tabtivity tab: its install is read-only
there and its background auto-update is switched off. Update it from Manage
CLIs; a tab already open keeps its version until you restart it. A `claude`
installed outside Tabtivity keeps its own updater. Manage CLIs shows a notice when the
installed version differs from the one Tabtivity was verified against. Nothing is
blocked; it is the first thing to check if a tab misreads a prompt. Manage CLIs
also has **Check for update** on the Claude card and **Check all for updates** /
**Update all** for every installed CLI (see `agent-clis`).

## Check the connection and count tokens

The Claude card in Settings → Agents has an **API connection** fold with
**Check API connection**: it runs `claude doctor`'s connectivity check and
reports the HTTP status and time, or that the API cannot be reached (it needs
a recent enough Claude, and says so when yours is too old). Under Settings →
Experimental, **Claude token counts from trace spans** makes new local Claude
tabs send each request's token counts to Tabtivity over this computer's
loopback, so the usage recap shows them as a separate row beside the
transcript counts. Only the counts, the model and the session are kept, never
prompts or answers.

## Troubleshooting

- **Not in the `+` menu**: install it, then **Re-check** in Manage CLIs. Check
  the Claude row is not turned off there, and in the root console turn on its
  **Root** chip in the Models & agents menu.
- **Tab exits right away with `execvp claude` or "command not found"** (Linux):
  reinstall with the native installer; Tabtivity follows the
  `~/.local/bin/claude` link into `~/.local/share/claude/` automatically.
- **Agent tab refuses to start and mentions bubblewrap** (Linux): install it
  with the offered `sudo apt install bubblewrap` terminal tab; the next tab
  starts without restarting Tabtivity.
- **"Login expired · Please run /login"**: run `/login` in that tab, or close
  and reopen it; new tabs read the current credentials.
- **Claude's own sandbox is unavailable inside Tabtivity's sandbox**: on some Linux
  systems a nested bubblewrap is blocked by AppArmor, so Claude's internal
  sandbox falls back to running unsandboxed inside Tabtivity's outer sandbox.
