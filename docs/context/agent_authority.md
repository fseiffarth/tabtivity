# Agent authority axes

Referenced from `AGENTS.md`.

**Agent authority has three axes Tabtivity owns**, and they compose: the project
container `sandbox` (OS containment), the tab's `location` (where the process
runs), and the default-on local-agent filesystem `fence`. All three are
properties of the *process* — where it runs and what it can reach — which is
what makes them Tabtivity's to decide.

A fourth thing looks like an axis and is narrower: the **root MCP caller
class** (`root_mcp::Caller`, `docs/context/root_console.md` §Mail). It is fixed
at spawn with the token and decides which of Tabtivity's *own* tools exist for an
agent — a root tab writes mail drafts and never reads mail; only a `Reader`, an
agent in a `mail_reader` VM whose egress is the default allowlisting proxy,
reads. It composes with the axes above rather than replacing them: the class is
only handed out where `location` is that VM.

## The permission mode is not one of them

An agent's permission mode — Claude's plan / accept-edits / bypass, Codex's
sandbox and approval policy, Gemini's approval mode — belongs to the agent, and
is set inside the agent's own CLI. Tabtivity launches the plain command and passes
no mode flag.

There was a fourth axis here: an experimental per-tab **Plan/Auto** toggle
(`agent_mode_toggle`, `components/tabs/agentModes.ts`, `TabEntry.agentMode`),
which folded `--permission-mode`/`--approval-mode` into the tab's `args`. It is
gone, and the two reasons it went are worth keeping written down, because they
are what a reimplementation would run into again:

- **A mode was a launch flag, so every flip respawned the PTY.** Changing a
  running session's mode meant killing it and relaunching it on `--resume`,
  which is survivable for the conversation and not for the terminal scrollback
  or a turn in flight. The agent's own in-TUI switch (Claude's shift+tab) costs
  none of that, because it never restarts anything.
- **It made the tab layout a second authority record.** A user who set a mode
  inside the CLI and a `TabEntry.agentMode` saying otherwise are two answers to
  one question, and the layout's answer is the one that got re-applied on
  restart — so Tabtivity could quietly put a resumed session into a mode nobody
  had asked for.

The mode a user sets in-session still survives a relaunch, but through the
agent rather than through the layout: `services::agent_session` re-applies the
mode Claude's own Stop hook recorded onto the `--resume` respawn (a shift+tab
cycle fires no hook event, which is why the record exists at all). An explicit
`--permission-mode` on a custom agent's argv outranks it, and anything outside
the known mode set is discarded.

Tabtivity Mobile is unaffected: the phone's mode sheet
(`mobile-web/src/terminal/agentModes.ts`) never used launch flags. It presses
Shift+Tab and verifies each step against the mode the TUI itself prints — which
is the same thing a person does, through the CLI. The desktop bridge's
`modes` list is now always empty, so a phone can no longer request a *launch*
mode; changing a running session's mode is untouched.

## The local-agent filesystem fence

### Reevaluation, 2026-09-26

The fence reduces filesystem access, but **does not currently provide a strong
boundary against a malicious agent**. Host-side consumers of agent-written
state belong to the boundary too. Per-scope homes alone do not make those
consumers safe. This review covered the Linux mount/filter planner, terminal
and shell-shim launch paths, global config writes, shared-login reconciliation,
and Copilot's keeper. It was not a full container, remote or MCP audit.

Confirmed and repaired using temporary fixtures:

- **Host file overwrite:** `agent_global::write_replacing` opened a predictable
  temporary name with `fs::write`. A symlink planted in a scope home caused the
  next global-config apply to overwrite its host target. Copilot's
  `write_private` had the same pattern. Both now use an exclusively created
  `NamedTempFile`, write through its handle and rename it into place. Claude
  identity writes and the credential-copy fallback also use this helper.
- **Host file disclosure through the login keeper:** a symlink at
  `.codex/auth.json`, or a `.codex` directory symlink, let `reconcile_home_in`
  copy host-only bytes into the shared login store. Tests reproduced both
  cases. Reconciliation now checks parent directories and uses an opened
  regular file with `O_NOFOLLOW | O_NONBLOCK` on Unix. Copilot's reads and
  directory checks use the same helpers. These checks reject planted links;
  they do **not** close the directory races below.
- **Owned CLI launch failure:** the final state mask hid `agents/install`
  after the early read-only allowlist mount. The install tree is now an
  explicit read-only support mount restored after that mask, with an argv
  ordering regression test. Actual mount execution was not possible here.

The four items that review left open were closed on 2026-09-26 (tracked in
`todo/group-o-security.md`; none run live):

1. **Parent-directory races in host filesystem operations — fixed.**
   `contained_path` (a checked path, then path-based I/O) is gone. Every
   unfenced write into a scope home — the global-layer apply and its
   manifest and backups, hook registration for Claude, Codex and Vibe,
   the login keeper, Copilot's keeper and settings, the scrub of the old
   fence's leftovers, the `.cache` mount point, and the one-time seeding
   (which an agent can force by deleting the seeded marker) — goes through
   `services::home_io`: the file's directory is opened once by an
   `openat(O_DIRECTORY | O_NOFOLLOW)` walk from the home, and reads,
   exclusive-temporary writes, `renameat`, `unlinkat` and `fchmod` are all
   relative to that handle. A directory the agent swaps for a link after
   the open moves with the handle; the write lands in it, never at the
   link's target. Adversarial tests rename the directory away and plant a
   link between the open and the write (`home_io`, `agent_global`,
   `agent_session`, `agent_home`). Windows keeps path-based checks behind
   the same API: it has no fence, so the race is not a boundary there.
2. **Writable host-installed CLI payloads — removed.** A CLI's install is
   read-only in every fence, whoever installed it: `updatable_install_dirs`,
   the Copilot `pkg/` payload and the private per-tab `~/.local/bin` copy
   with its carry-back (#861's machinery) are gone. The CLI's own updater is
   switched off for every fenced spawn where it has a switch (Claude's
   `DISABLE_AUTOUPDATER`); a CLI without one fails its update on the
   read-only tree and carries on. Updating a host-installed CLI is a
   reinstall through Manage CLIs (Tabtivity-owned from then on) or an update
   outside Tabtivity. This is the self-update widening of 2026-09-13 taken
   back: the payload was one every scope and the user's own shell executed
   next.
3. **Terminal injection from shell shims — the drain now covers the shim.**
   `agent_shim::run` no longer `exec`s into the fence: it runs the fenced
   CLI as its child on the same terminal, waits, and discards whatever is
   left in the terminal's input queue (`tcflush`) before the shell reads
   again — the same drain a fenced tmux pane runs before its trailing
   shell. Ctrl+C reaches the child (the shim ignores it while waiting, the
   child gets the default back); the child's exit status is passed through.
   On Linux the fence's pid namespace dies with the CLI, so nothing fenced
   can add to the queue after the drain; on macOS a process the agent left
   behind could, which is the limit the pane drain has there too. Denying
   the injecting ioctls at the fence's seccomp boundary was not done. (Since
   done on Linux, and written into the macOS profile, not run on a Mac: see
   "Composition" below.)
4. **Shared login integrity — mediated.** The per-CLI login store is no
   longer hard-linked into the homes: every home holds a **copy** at the
   CLI's own path, and the keeper (every 5 s, at every spawn and at every
   tab end) reconciles each home against the store. The store records,
   per home, the digest of what it last placed there (`.placed/`, in the
   store, where no agent can forge it), so a copy the tab changed — by
   rename or in place — is told from a copy the store has moved past. Such
   a write is adopted only through the account guard; a refused one is
   overwritten with the store's copy. A pass adopts from every home first
   and places into every home after, so a login made anywhere reaches every
   other home in one pass. A hard link from an older Tabtivity is replaced by
   a copy on the first pass. Login directories (Kimi, CodeBuddy) are
   reconciled file by file, only for the file names each CLI writes its
   login under (2026-10-08), and no longer bind-mounted. The cost is that a
   token refresh reaches the other running tabs one pass later instead of
   at once. Tests cover in-place and rename rotations, the refused account
   through both, the Host home, the hard-link migration and directories.

The existing network/environment limits also remain: inherited API keys are
not filtered, loopback/LAN/internet and abstract sockets are reachable, and
X11 access is still an unaudited route to host interaction (#2321). macOS is
a weaker boundary (files, launches, unix sockets; Mach services including the
keychain stay reachable, see "Composition" below); Windows
has no OS fence. The review did not establish containment on either platform.

Three new regressions failed on the original code (temporary-link overwrite,
login-file disclosure, login-directory disclosure) and passed after the
repairs. Further tests cover Claude identity replacement, Copilot temporary
links and directory links, and owned-install mount ordering. The existing
kernel seccomp test also runs in the Rust suite. A standalone bubblewrap
probe failed with “No permissions to create a new namespace”, even outside
Codex's command sandbox, so no full fence or Tabtivity window was tested live.

### Current implementation

`services::agent_fence` is the third axis, and since 2026-09-25 (#2335) it is
the **only mode** a local agent runs in: there is no per-project or global
"off" any more. On Linux, a locally-running agent that is not already in a
project container is launched under an outer `bubblewrap` boundary. The host
root remains visible read-only so compilers and system tools still work;
`/tmp`, `/run` and `~/.cache` are private; the kernel keyring is denied (a
seccomp filter makes `add_key`/`request_key`/`keyctl` fail with `EPERM`, and
`/proc/keys` is masked) because Tabtivity's saved secrets are cached there in the
login session keyring every process inherits — the private `/run` alone hid
only the Secret Service, and until 2026-09-25 a fenced agent could read every
saved SSH, VPN and mail password; abstract Unix sockets outside the fence
are refused (`services::fence_scope`, since 2026-09-28): bubblewrap unshares
only the pid namespace, so the host's network namespace — and with it
`@/tmp/.X11-unix/X0`, the systemd/D-Bus buses and IDE daemons — stayed
reachable, and on an X11 host that ran `xhost +local:` or
`+si:localuser:$USER` a fenced agent could log keystrokes and type into
unfenced windows. Tabtivity's own binary (`tabtivity --fence-scope`) enters
Landlock's `LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET` and execs bwrap; sockets the
agent creates itself still work and the network is untouched. It is
best-effort per host — skipped below Landlock ABI 6 (Linux 6.12) or for a
setuid bwrap, where `no_new_privs` would strip bwrap's privileges — and fails
closed where used. `--unshare-net` would have closed the same hole but cut
the agents off the network; and `$HOME` is not the user's home
at all but the scope's **Tabtivity-owned agent home**
(`services::agent_home`, `<state_dir>/agent-homes/<project_key(scope)>/`),
bound over the home path. A local-model tab (`PtyOptions.local_model`) gets
the scope's second home, `<project_key(scope)>.local` — no scope key can
contain a `.` — so the config an `ollama launch` writes into its agent and
the sessions a local model runs stay apart from the scope's own agents';
same fence, same roots, seeded with only `.claude.json`. A third kind, the **probe home** `agent-homes/probe.cli` (`prepare_probe_home`), is not a scope's: `/usage`, the `--version` probes and the scheduled warm-up run the CLI there (`HOME` set, `CLAUDE_CONFIG_DIR`/`CODEX_HOME`/`XDG_*_HOME` dropped) so the usage shown comes from the stored login and the user's own `~/.claude` is never touched (gap 93). Those runs are fenced too (probe fence, below). It gets the shared logins, folder trust for `agent-cron` and the onboarding flag; no `agent_global` layer, no session hooks, no Copilot setting, nothing seeded. No scope's fence mounts it (only the probe fence does), the login keeper sweeps it like every home, and `codex_hook_state` skips it. An update (`update_command`) keeps `HOME` = the install home and refuses a binary outside it. The owning project is mounted read-write. If it
belongs to project boxes, every box folder and member root is added
read-write; membership in several boxes produces the union. A `box:<id>` tab
receives that box's roots directly. Claude also receives `--add-dir` and
Gemini receives `--include-directories`, so their own working-dir checks
agree with the OS boundary. Each Claude spawn also records folder trust in
its home's `.claude.json` for exactly the roots it passes with `--add-dir`
(`agent_home::trust_claude_added_dirs`): Claude 2.1.326+ otherwise asks
"Adding a new directory" for each one on every new tab, and that answer only
lasts for the session. Trust for the tab's own folder is never written, so
its startup dialog is still the user's to answer. Codex receives no automatic `--add-dir`: that
flag requests extra writable roots, and Codex warns and ignores it when its
own effective permissions are read-only or managed. A root-console agent's
fence is `~/tabtivity/root` read-write and, only with
`root_fence_projects_readable` on (default off), every project, box folder
and remote mirror read-only through the allowlist's channel — a widening,
since one poisoned project can then reach the others through an agent with
open network.

**Why a home per scope, not per CLI, and not the user's.** Everything a CLI
keeps under `$HOME` — its config with MCP servers and hooks, its skills and
plugins, its transcripts and session stores, its folder-trust answers — now
lives in the scope's home. Every CLI of a scope shares the same writable
roots, so one home per scope adds no authority; but an agent in project A
must not be able to plant an MCP server, hook or skill that runs in project
B or in the root console (which holds the root MCP token) — the threat-model
gap 7 class — so the homes are per scope and other scopes' homes are
unreachable (the state dir is masked inside the fence; on macOS the whole
`agent-homes/` tree is denied and only the own home re-allowed). Two files
pierce the Linux mask read-only so an agent can diagnose a crash:
`crash.log` and the frozen dev build's log (`agent_fence::diagnostic_logs`;
regular files only, never through a symlink; Seatbelt still hides both). The user's
own `~/.claude`, `~/.codex`, `~/.gemini` and the rest are never mounted, so
the whole apparatus that used to protect them — the per-entry deny lists,
the staged shadow copies of hook-registration files, the credential mirror,
the per-project transcript stage and its harvest — is gone. Tabtivity registers
its session hooks in each home's `settings.json` / `config.toml` /
`hooks.toml` at every spawn, so it no longer edits another app's config. What
Tabtivity reads back out of a home (transcripts, Codex's SQLite, Copilot's
config) is agent-written and treated as attacker-controlled, as before.

**Agent-written files are read and set up without trusting the path.** A
plain read blocks forever on a FIFO, so every small record the host reads
out of agent reach — the live-session slice, `.git/commondir` and the `.git`
pointer, Vibe's `meta.json`, transcript tails (including the phone's
transcript and changes reads, and Claude's subagent `.meta.json`), Codex's
rollout heads — goes through `home_io::open_regular` / `read_record`
(`O_NOFOLLOW | O_NONBLOCK`, a regular file on the opened inode, records
capped at 64 KiB; Vibe's `meta.json`, which embeds the system prompt and
tool schemas, at 16 MiB; gap 29). The
local-model home `<state_dir>/vibe_local/<model>` is writable to every
running tab of that model, so its read-only control paths (`config.toml`,
`hooks.toml`, `.env`, `AGENTS.md`, the tool/plugin/skill/agent/prompt
folders) are created through a handle on that home (`HomeFile::ensure`),
pinned by inode, and re-`lstat`-ed as the fence wrapper's last step; any
change refuses the spawn (`agent_fence::verify_control_pins`, gap 30).
Tabtivity's own reset of `hooks.toml` is written in place
(`HomeFile::write_in_place`): a rename would give it a new inode, refusing a
second tab of the model starting at the same time, and would detach the
read-only bind in the model's running tabs. bubblewrap and Seatbelt still open the paths by name after that check: the
remaining window is the gap's stated residual.

A home is seeded once: the scope's existing Tabtivity-kept Codex store and
Copilot home move in, the Claude transcripts of the scope's own roots are
**copied** from the user's `~/.claude/projects` (so every tab open before the
change still resumes; the user's copy stays), and `.claude.json` gets its
identity keys plus the `projects` entries under the roots. Instructions,
skills, hooks and MCP entries of the user's home are not seeded per scope.
Forgetting or deleting a project deletes its home.

**The Tabtivity-wide layer.** Per-scope homes meant the user's own CLAUDE.md,
RTK hook and Codex MCP servers reached no agent; the user asked for "one
global Tabtivity" instead, and chose a layer over one shared home (2026-09-25),
because a shared home would give back exactly the gap-7 path above.
`services::agent_global` keeps a home-shaped tree at
`<state_dir>/agent-global/` that the user fills (Settings → Manage CLIs → Accounts & keys → Global agent
config: one-click import from `~/.claude`, `~/.codex`, `~/.gemini` without
logins, transcripts, folder trust or Tabtivity's own hooks; or "Open folder").
The import also takes the hook and plugin files the other CLIs read
(`.cursor/hooks.json`, `.factory/hooks.json`, `.vibe/hooks.toml`,
`.copilot/hooks/`, `.config/opencode/plugins/`, `.pi/agent/extensions/`,
`.gemini/hooks/`, every top-level `.md` of `.codex`/`.gemini`), so what the
user wired into their agents on their side — `rtk init -g --agent …` — reaches
every agent. Tabtivity never installs or registers such a tool itself: it comes
from the user's own setup, through this import (2026-09-26).
Local-model homes (`<scope>.local`) get the layer without rtk: its files,
its `@RTK.md` import lines and every hook entry naming it are left out
there, and taken back out of a local home an older build filled; the user
chose it (2026-11-25) — its rewritten output and instructions cost a small
model more than they save.
At every spawn, before Tabtivity's hooks are registered, its plain files are
copied over the home's (a scope file replaced the first time is kept in
`.tabtivity-global-backup/`) and its fragments of the files the CLIs write
themselves (`.claude/settings.json`, `.claude.json`, `.codex/config.toml`,
`.gemini/settings.json`, OpenCode's `.config/opencode/opencode.json` — where
Tabtivity adds its instructions file per home, and the Manage CLIs cache-warming
switch writes `warming` — and the Cursor/Droid/Vibe hook files) are merged: objects recurse, arrays gain elements,
scalars take the layer's value. A per-home manifest records what was placed
and merged, so the next spawn first takes exactly that back out — a key the
user drops from the layer leaves every home, while a model a tab picked
stays. The layer is never mounted into a fence (it is in the masked state
dir, and in `private_state_paths` for Seatbelt), so a fenced agent can edit
only its own scope's copy, and the next spawn restores it. The writes go by
rename and refuse a symlinked directory inside the home: the home is
agent-writable and the merge runs unfenced.

**One login per CLI.** Credential files would otherwise have to be entered
once per scope (Cursor asked at every new tab; a login made inside a fenced
tab used to die with the tmpfs). `services::agent_auth` keeps each CLI's
login file once, in `<state_dir>/agent-auth/<cli>/`, and every home carries
a **copy** of it at the CLI's own path — until 2026-09-26 a hard link to the
store's inode, which let any in-place write reach every scope before the
account guard saw it (reevaluation item 4). The keeper (every 5 s, and at
every spawn and tab end) adopts a copy the tab changed — a login or refresh,
in place or rotated by rename — into the store, through the account guard,
and places the store's bytes into every other home; what it last placed per
home is recorded in the store (`.placed/`), which is how a tab's write is
told from a stale copy. Which paths are shared is the registry's
`auth_paths` column (`commands::agents`, Linux survey 2026-09-25): only
files that hold a credential and can never name a command. The survey missed
Pi: its `auth.json` runs a key that starts with `!` through a shell on every
read, so a fenced tab could have planted a command that ran in every other
scope and unfenced in the Host session (2026-09-26). The keeper now refuses
a Pi login whose key is not a literal (`agent_auth::names_command`) and shows
why in the Agents view, the same way as a refused account. A config that
mixes both (Continue's `config.yaml`, Crush's `crush.json`, Cline's
`providers.json`), a file the CLI loads as its environment (Vibe's
`.vibe/.env`, Aider's `.aider/oauth-keys.env` and `.env`, mini-swe-agent's
`.config/mini-swe-agent/.env`), a login in a database beside other state
(Kiro, Kilo, OpenClaw) or one in the keyring stays per scope. Vibe's own
OIDC login (3.2.2+: `.vibe/oidc_tokens.json` and `.vibe/auth_mechanism.json`,
JSON naming no command) is shared; its `.vibe/.env` is not, and
`retire_shared_paths_in` then drops only that leaf from the store. The dotenv
files and Cline's `providers.json` were shared until 2026-10-08 (threat
recheck gap 16): a fenced agent could write `GIT_CONFIG_*` →
`core.fsmonitor=<cmd>` into `~/.vibe/.env` and have it run in every other
scope's fence and unfenced in the Host session. There is no content
validator for them; they left the shared set, and those CLIs sign in once
per scope. At startup, before the import and the keeper,
`agent_auth::retire_shared_paths_in` drops their store dirs; every scope
and local-model home keeps the copy it holds, and the Host home's copy is
renamed aside to `<name>.pre-scope` (`.1`, `.2`, … when taken; through the
`home_io` handle, never replacing a file) where the bytes are the store's or
what the store last placed there (a copy that differs from both is the Host
session's own write and stays). Nothing is deleted: an adopted Host login
and a placed copy leave the same record, so the cleanup cannot tell a login
the user made in the Host session from one Tabtivity put there, and the
rename keeps the former's settings for the user to copy back. No CLI loads
a `.pre-scope` name and no allowlist admits one. If the rename fails, the
store dir stays so the next start can tell again.
Content planted before the fix stays in the fenced homes it already
reached. A user who wants one key everywhere puts the file into the
Tabtivity-wide layer (`<state_dir>/agent-global/`, "Open folder"), which no
agent can write; the store's copy is not moved there, since an agent may
have written it. Directories that hold a login (Kimi, CodeBuddy) are
reconciled file by file and only for an allowlist of names
(`agent_auth::DirNames`, read off the published bundles): Kimi's
`<name>.json`, CodeBuddy's `<authId>.info` minus its logout backups. A
temporary, a `.logged-out` marker, a backup or a planted file stays in the
home it was written in; the import copies the folder one level deep under
the same allowlist, and the startup cleanup removes unlisted names from the
store and renames a home's copy aside (`<name>.pre-scope`) where it still
matches what the store placed there.
Where a file names an account
(Codex's `account_id`; Claude's via the `.claude.json` identity the store
also keeps), the store records it at first adoption and a later file naming
another account is **not** adopted — the store's copy is put back over it,
Settings shows the refusal, and switching accounts is Sign out then log in
again (the same rule `copilot_auth` had). The fence also sets the per-CLI
"keep your login in a file" variables (`GEMINI_FORCE_FILE_STORAGE`,
`FACTORY_DISABLE_KEYRING`, …), since the keyring is not reachable inside
it (`agent_auth::fence_env`; on macOS also Cursor's and Antigravity's, see
"Logins on macOS" below). Settings → Manage CLIs → Accounts & keys → Agent logins imports a login this computer
already holds (the one safe direction) and signs out. An older Tabtivity's
Claude mirror (`agent-creds/`) is adopted into the store at startup. The
first start after the upgrade also runs both imports once
(`agent_auth::import_once_in`, `agent_global::import_once_in`, marker files
in the state dir): every login the store lacks, and the global layer if it is
empty — the user asked not to have to remember it. Never repeated, so a
Sign out or a file removed from the layer stays.

**A fresh install is asked instead** (`services::agent_import_offer`,
2026-11-15). Silently copying credentials, and hooks and MCP servers that run
code, was right for an upgrade that only kept what the user already had in
Tabtivity; on a new install nobody asked for it. `startup_in` runs the silent
imports only when the state dir shows an earlier run (an import marker, an
agent home, a stored login, an older build's stores, a registered project, or
`onboarding_seen`). Otherwise it writes `.agent_import_offer` and imports
nothing; the first-run wizard's *Already on this computer* page
(`intro/ComputerPage.tsx`) lists what `offer_in` found and `answer_in`
imports what stayed ticked. Either answer writes both import markers. Rules
that must hold: the pending marker outranks every sign of an earlier run (a
fresh install that opened a tab before answering has agent homes); if the
marker cannot be written the question is closed unanswered, never left to a
later silent import; an answer takes only what the offer lists; a fresh
install with nothing to import is closed at once, so a login that appears
later is never taken behind the user's back. The wizard may be skipped: the
question then stays open and the Settings import buttons are the way in.

**Installs are read-only in the fence.** A CLI installed through Manage CLIs
goes into `<state_dir>/agents/install` (`services::agent_install`: the
installer's `HOME` plus the npm, bun, uv and pip prefixes), its launcher
dirs lead an agent's PATH ahead of host copies (`paths::agent_launch_path`;
never a shell tab's or a host spawn's, see "Install fence and probe fence"),
and the tree is read-only in every fence; updates run by installing again. A CLI the user installed
on the host is still detected, and since 2026-09-26 it is read-only in the
fence too — every hop of its launcher chain (`command_bind_paths`), never
its `~/.local/share/<tool>` payload read-write (reevaluation item 2; the
private `~/.local/bin` copy and carry-back of #861 went with it). The CLI's
own updater is switched off for every fenced spawn where it has a switch
(Claude's `DISABLE_AUTOUPDATER`); one without a switch fails its update on
the read-only tree and carries on. Updating such a CLI is a reinstall
through Manage CLIs or an update outside Tabtivity. Whether each vendor's
installer honours the prefixes is not verified per installer.

**Cleanup after an install** (`services::install_cleanup`, 2027-01-01). Codex's
installer never removes a release (13 of them, 7.3 GB) and the npm and uv caches
of the install root only save a re-download (6.2 GB). A run that worked drops
both: all Codex releases but the current one, the newest other and any in use;
the caches only while no other install runs. In use is read from the process
table, because Windows renames a folder under the program running from it
(tried 2027-01-01). Skipped for releases on a server, where other users'
programs are not readable. Installs run in a terminal tab clean up nothing; the
next one through Manage CLIs does.

**Install fence and probe fence** (`services::install_fence`, 2026-12-03;
built, never run live; plan and handoff: `docs/install_fence_plan.md`,
`docs/install_fence_handoff.md`). The install root is the one place a vendor's
code writes before the fence ever sees it, so it is the weakest moment of an
agent's life: an installer, or any npm dependency's `postinstall`, ran with the
user's whole account, while the CLI it installed would later run fenced. That
is the 2025 npm-worm class (harvest `~/.ssh`, cloud and GitHub tokens, publish).
Redirecting `HOME` to the install root decides where files go and confines
nothing, so the same primitives as the agent fence now wrap the run:

- *Installer mode* (Install, Update, Update all, an npm removal of a copy in the
  install root): writes only the install root and a per-run temp dir below it
  (`TMPDIR`, removed by a guard; `/tmp` stays a tmpfs so a large download does
  not fill RAM). The user's home and the state dir are hidden but for the
  root; `/` and the toolchain hops of the programs an installer calls are
  read-only, so an nvm Node still works. The network is on. The environment is
  cleared to an allowlist (locale, terminal, time zone, proxy and CA variables,
  `NVM_DIR`, plus the install home's own `HOME` and prefixes): no ambient API
  key or token reaches an installer. The `agent_bin` shim dir is off its PATH,
  so it never starts a nested agent fence.
- *Probe mode* (`--version`, usage, warm-up, model list, `claude doctor`; all
  through `agent_registry::into_probe_fence`): the installed binary is a file
  the install root holds, so it is untrusted too. It writes only the probe home
  (`agent-homes/probe.cli`, where the logins live) and the warm-up folder;
  the install root is read-only; the user's home and the rest of the state dir
  are hidden. The probe keeps its own environment (it needs its API keys and
  proxy), so only the filesystem view changes.
- Both: bubblewrap with the keyring seccomp filter and the Landlock scope
  helper on Linux, a Seatbelt profile on macOS, `--unshare-pid` and
  `--die-with-parent`, so a reap from the leader takes the subtree. Windows has
  no fence and runs both as before.
- **Fail closed.** On Linux and macOS a fence that cannot start refuses the run
  (`INSTALL_FENCE_UNAVAILABLE` for an install, `PROBE_REFUSAL` for a probe);
  neither falls back unfenced, and there is no "run anyway". The install
  refusal offers **Run in a terminal tab** (`agent_install_terminal_command`),
  which types the same line, install-home environment included, into a visible
  root shell tab. That tab is the user's own terminal: unfenced, with the
  user's rights, in view. A refused version probe is shown on the version card
  and never cached.
- **Install dirs are off the host PATH.** A fenced installer can plant any file
  in the root, so `effective_path` (every `command_no_window` spawn, shell tab,
  tmux server and phone PTY) never holds the install tree's launcher dirs, and
  drops them from an inherited PATH too (an app started from its own agent tab
  inherits the agent PATH). Only `agent_launch_path` has them, for an agent's
  spawn (fenced, or the Host session and Windows, which trust the CLI they
  run); elsewhere the tree is searched only for a registry CLI's own name
  (`with_agent_install_dirs`), so a planted `git` or `sh` is never what the app
  resolves. A CLI name typed in a shell tab still works through the shims,
  which launch it fenced. The rule: nothing outside a fence executes a file
  from the install root except the registry CLI itself, and the Host session
  runs that unfenced by design.
- **The install root is data in every fence** (gap 164, 2026-12-11). Every
  fence binds the hops of the program it runs (`command_bind_paths`), and a
  file in the root once chose them: a `pyvenv.cfg` `home = ~/.ssh/bin` or a
  link to `~/secret/x` made the probe fence, that CLI's agent fences and
  Tabby's show the folder read-only to the installer's code, network on. Now,
  once the walk reaches a file in an install root (`install_data_roots`: the
  agents' and the local runtimes'), a link, a `#!` path or a `pyvenv.cfg` line
  leads out of it only to a folder outside the home or into a toolchain home
  of `INSTALL_ROOT_TOOLCHAINS` (uv's Pythons, nvm/fnm/Volta/pnpm/mise/asdf
  Node versions, bun, cargo and rustup, pyenv, conda), checked as spelled and
  as resolved so a folder link in the root does not pass; anything else ends
  the walk unbound. A bare `#!/usr/bin/env node` is looked up on the PATH
  afresh: the user's PATH picks it, not the root. One walk serves the probe
  (`install_fence::toolchain_read_only`), the installer and the agent fence on
  both OSes (`agent_cli_bind_paths`, Tabby included; it adds no hops inside the
  agents' root, which is mounted whole). A CLI the user installed on the host
  is followed as before. A launcher in the root that needs a toolchain off the
  list fails to start in the fence: add it to the list, not a setting.

What stays open: a fenced installer can still replace another CLI's launcher in
the root, which then runs fenced (accepted); the vendor's installer script, the
Ollama install/upgrade (root through `sudo`, so it cannot be fenced) and custom
agent installs are outside this; a CLI that needs a path beyond `/`, its probe
home, the warm-up folder and the toolchain allowlist sees an error on its
version card, not the file. Server mode is unchanged (its install root is the
admin helper's).

**Shell tabs.** They are still the user's terminals and are never fenced —
but a CLI typed into one now reaches the same fence: `<state_dir>/bin` holds
one shim per registry CLI at the front of every tab's PATH, plus any second
name a vendor's installer leaves beside it (`VENDOR_ALIASES`: OpenCode's
`opencode2` execs the real binary next to it, so it needs the same shim)
(`services::agent_bin`), a script that execs `tabtivity --agent-shim <cli>`
(`services::agent_shim`), which builds the calling tab's fence from
`TABTIVITY_SCOPE` — same scope home, same shared logins — and runs it as its
child on the same terminal, draining the terminal's input queue once the
CLI has exited and before the shell reads again (reevaluation item 3).
`TABTIVITY_SCOPE`, `TABTIVITY_AGENT_FENCE`, `TABTIVITY_AGENT_UNFENCED` and
`TABTIVITY_HOST_SESSION` are only ever Tabtivity's: `launch_prep::prepare` drops each one (and the other
control variables) from a tab's incoming env and sets the scope itself, so a
persisted layout cannot name another scope or switch the shim off (gap 17).
Inside a fence the shim steps aside to the real CLI, skipping its own
directory only to *find* it: the CLI runs with PATH unchanged, so
`tabtivity-send` (same directory) stays reachable. Exporting the trimmed PATH
hid it from every fenced tab from 2026-09-25 to 2026-09-29. There is no bypass flag;
running the binary by absolute path is the user's own shell, real home, none
of Tabtivity's logins. `paths::resolve_executable` never returns a shim, so
version probes and the fence's own install binding see the real CLI.

**macOS and Windows.** Seatbelt cannot redirect a path, so a fenced Mac agent
gets `HOME=<scope home>` by environment with `GIT_CONFIG_GLOBAL`, `CARGO_HOME`,
`RUSTUP_HOME` and `DOCKER_CONFIG` passed through to the user's (only when
present and unset), the user's home hidden as before and the whole
`agent-homes/` tree denied except the own home. Windows has no fence; its
agent tabs still use the same Tabtivity-owned homes and shared logins through
`HOME`/`USERPROFILE`, with the user's full rights, accepted once
(`agent_fence_platform_accepted`). Neither is compiled or run here.
The Windows shell-tab shim is a `<cli>.cmd` that asks
`tabtivity --agent-shim-env <cli>` for the scope's environment and the real
CLI (2442d). An agent's own environment there carries
`TABTIVITY_AGENT_UNFENCED=<shim dir>` (agent tab, Host session, a CLI the shim
started): a CLI the agent types in its own shell gets the real CLI and keeps
its environment, as inside a fence. That is decided from the marker alone,
because the agent home's `APPDATA` no longer leads to Tabtivity's state dir.
With `LOCALAPPDATA` moved, every Windows home also filled an npm cache of its
own (2.8 GB in one, 2027-01-01). `services::npm_cache` points
`npm_config_cache` at `<state_dir>/agent-cache/npm` for all of them, and at
startup takes the old caches' downloads away. Windows only: behind a fence, a
cache every project can write would let one project's agent change what another
installs (npm trusts the cache's index unless a lockfile names the hash).

**The Host session.** For work that is not a project's — repairing Firefox,
the printer, the machine — a fence cannot serve (bubblewrap sets
no-new-privs, so `sudo`/`pkexec` fail). The root console's `+` menu has a
"Host session — unfenced" group: an agent with the user's full rights, warned
in the entry, a red HOST badge on the tab, never a project default, never
startable from the phone (its create path has no such flag). It runs in its
own home, `<state_dir>/agent-homes/host`, which no fence ever mounts, so
nothing fenced can plant config it runs; it shares the logins (credential
files only). After a restart it comes back **paused** — a "Resume unfenced"
card, never an automatic respawn (`TabEntry.hostSessionPaused`). The CLI's
own permission prompts apply; Tabtivity injects no mode. The decision is
`FenceDecision::NotApplicable { reason: "host session" }`, honoured only with
no `project_id`.

The configured `agent_fence_paths` allowlist restores selected toolchain and
config paths of the user's home read-only inside the agent home; credentials
are deliberately absent from its defaults. Independently of that list, the
fence follows the agent binary's own symlink chain on the host and binds
every directory hop under the user's home read-only (`command_bind_paths`):
the native Claude installer leaves `~/.local/bin/claude` pointing into
`~/.local/share/claude/versions/`, and with only `~/.local/bin` restored the
link dangles inside the sandbox and bubblewrap fails with `execvp claude: No
such file or directory`. Copilot signs in through the keyring, which the
fence hides (on macOS the login keychain follows the scope's `$HOME` instead); `services::copilot_auth` holds the sign-in in Tabtivity's own
keyring entry and hands it to each fenced Copilot as `COPILOT_GITHUB_TOKEN`
(its `~/.copilot` of the scope home gets Copilot's `storeTokenPlaintext`, the
keeper moves a `/login` token out of the file within seconds). A harvested
token replaces a stored one only once GitHub rejects the stored one.

Claude's long-lived token (`claude setup-token`, `services::claude_token`)
is a fallback, not a second login: kept in the keyring (`agent-token:claude`),
handed to a Claude spawn as `CLAUDE_CODE_OAUTH_TOKEN` (through its carrier)
only while `agent_auth` holds no shared Claude login. The token is
inference-only — Claude refuses Remote Control and Claude in Chrome on it —
so a full login always wins, and a token spawn gets no `--remote-control`.
Unlike an API key it reaches the agent process, as the shared credentials
file already does. Remote tabs get it over ssh's `SendEnv` channel, used only
by a host whose own `~/.claude/.credentials.json` holds no token.

`claude -p "/usage"` prints no limits on the token (2.1.355: a cost summary, no
error), but Claude still hands them to its status-line command after each
answer. So a local tab that gets the token also gets `--settings` with a
status-line script of ours (`services::claude_limits`): it records the figures
in the scope's live-session slice, then runs the user's own status line on the
same payload. No settings file is changed; a tab on the shared login, a project
with a status line of its own and Windows get none. The record is
agent-writable, so it is only displayed; resets, warm-ups and auto-continue
keep to `agent_usage`.

"No shared login" is read from the file, not from its presence (2026-11-23).
Claude ends a login whose refresh token was refused by rewriting the record
in place with both tokens empty (`expiresAt: 0`; checked on 2.1.330), so the
file stays and holds nothing: `agent_auth::claude_login_live` calls that, a
record whose tokens have both run out, and a file with no `claudeAiOauth`
no login — the Agents view shows it signed out and the token goes to the
next Claude spawn. Until then an ended record counted as a login and the
token was never handed out. The same day the keeper stopped spreading such a
record: every scope home refreshes on its own copy (Claude's refresh lock is
per home), a refresh rotates the refresh token, and a tab that refreshed
within a keeper pass of another home's refresh was refused and ended its
copy — which the keeper adopted and placed over the fresh login in every
home, signing every Claude tab out. An ended copy is now adopted only when
it ends the login the store holds (the bytes it last placed in that home,
`ended_behind_the_store`); otherwise the store's login goes back over it.
The token is in a tab's environment from its start, so a tab already running
when the login really ends still shows "Login expired" until it is opened
again.

Provider API keys (`services::agent_api_keys`, `docs/api_chat_plan.md` Parts
A and C) take the same keychain route: one key per provider under
`remote_credentials`' service (account `agent-key:<provider>`), never in a
file — and since C2 never in an agent process either. `services::api_proxy`,
a loopback listener of its own (started in `setup`, stopped in the
`RunEvent::Exit` teardown), holds the keys, cached in memory and re-read after
a save or remove. A keyed spawn gets a **proxy token** — 32 random bytes,
memory only, bound to provider + scope + tab — as the CLI's credential
variable (`ANTHROPIC_AUTH_TOKEN` for Claude, which takes it without its
custom-key dialog; `GEMINI_API_KEY`), and the CLI's base-URL variable
(`ANTHROPIC_BASE_URL`, `GOOGLE_GEMINI_BASE_URL`) set plain to
`http://127.0.0.1:<port>/<provider>`. Only CLIs an environment variable can
point at the proxy keep a row (Claude, Gemini; Vibe is out). Codex gets a
launch-only provider in its argv; OpenCode, which reads no base-URL variable,
gets each keyed provider in its inline config (`OPENCODE_CONFIG_CONTENT`:
`baseURL` at the proxy and the key field naming the token variable as
`{env:<token var>}`, so the token stays out of the tmux argv), which outranks
a key or Claude login in its `auth.json` (checked on 1.19.3 and 2.1.3). The proxy refuses a browser request (`Origin`) or another `Host`,
needs a live token of the route's provider (`x-api-key`, `Authorization:
Bearer`, `x-goog-api-key` or `key=`, one value), forwards only the provider's
allowlisted paths (`/v1/messages`, `count_tokens`, `/v1/models`; Gemini's
`models/<m>:generateContent` family) and query parameters (`beta`, `alt`,
model-list paging — never `key` or a method override) to its one fixed HTTPS
host with the incoming credentials, hop-by-hop and method-override headers
and `accept-encoding` stripped and the real key added in the provider's
header, never follows a redirect, bounds the body (32 MiB, 256 MiB held over
all sockets), drops a socket idle for 60 s between requests (64 at most),
streams the answer through chunk by chunk, answers its own refusals in the
provider's error shape (`x-should-retry: false`), and logs nothing. A token
dies with its tab (`agent_fence::on_tab_gone` → `api_proxy::on_tab_gone`,
for the tab's newest spawn only: a kill that lands after a remount began
respawning the id is stale and leaves the respawn's token, see "Spawn
generations" below);
one bound to a local tmux session lives while that session does (a project
switch or reload kills only the client) — revoked when Tabtivity kills the
session, following a rename, and swept once a minute otherwise — a respawn of
the tab gets the same token back, and every token goes at quit — a clean quit
also ends Tabtivity's tmux sessions; after a crash a re-attached agent holds a
dead token, refused by the restarted proxy on the port it remembers
(`<state_dir>/api-proxy-port`), so its requests do not reach whatever else
took the port. Injection happens inside both fence wraps and in
`launch_prep`'s Host-session and fence-less-platform arms, only while the
proxy runs in that process — so the `agent_bin` shim (a CLI typed into a
shell tab, its own process) gets nothing and stays on its login. Only CLIs
listed in `agent_api_key_clis` get a token — unless the tab picked for itself
(`PtyOptions::api_key`, `agent_api_keys::with_pick`: the ＋ menu's "(API)" rows
`true`, its plain rows `false`; persisted on the tab, dropped by the
untrusted-layout sanitizer so an adopted folder or imported bundle cannot
spend the key); never a remote, container or
local-model spawn, nor a subcommand (a sign-in tab); a credential or base URL
the user set wins. On Linux and macOS the token travels under an app-named
carrier (`<APP>_AGENT_SECRET_<VAR>`, `agent_api_keys::CARRIERS`), and only the
carriers are in `tmux_local::SECRET_ENV`: on no tmux argv or launcher script,
and the `update-environment` slots that stay on the user's default tmux server
name no variable of theirs. Tabtivity's own binary maps a carrier to the CLI's
variable and removes every carrier just before the agent runs
(`services::agent_exec`, `--agent-exec`; `--fence-scope` maps the same way):
the fence's first step in front of bwrap or `sandbox-exec`, in front of the
CLI for a Host session; Windows (no tmux) sets the CLI's name directly. That
step runs outside the fence, so a carrier sets only a CLI credential variable
(`agent_exec::targets`) — never `LD_PRELOAD`, `PATH` or `BASH_ENV` — and
every other mode of the binary drops any carrier it inherited at start. On
tmux < 3.2 every carrier is dropped rather than put on the argv, and the proxy
base URL beside it too. The unfenced login shell a fenced pane leaves behind
starts with `env -u` over every `SECRET_ENV` name; the Host session's (the
user's own shell) drops the carriers only. A keyed local Claude tab skips
`--remote-control`, which a gateway credential or base URL refuses. Gemini
still needs its own `/auth` pick. **What is left:** a project's own CLI
config (`ANTHROPIC_BASE_URL` in `.claude/settings.json`, Gemini's `.env`) can
still point the CLI at another host — which then receives only the token,
worthless off this machine and dead with the tab; and the agent can spend
through its token while the tab lives — up to the monthly limit (C3).

**The runtime route** (`api_proxy/runtime_route.rs`, remote-runtime plan step
1f). A tab on a runtime on a connected machine reaches its server only at
`http://127.0.0.1:<port>/runtime/<rt-id>`, with a token bound to that runtime
id, scope and tab (`api_proxy::issue_runtime`; revoked like every grant, and
by `revoke_runtime`). A provider token never opens it, its token never opens a
provider route or another runtime's. It forwards exactly `GET /v1/models` and
`POST /v1/chat/completions`, `/v1/responses`, `/v1/messages`,
`/v1/messages/count_tokens` under the record's `remote_prefix`, never a query
(dropped, not refused: Claude adds `?beta=true`); any other method or path, a
`..` or an encoded slash is refused before anything is read or dialled. Its one
upstream is the Unix socket of `port_forward::row_for_runtime` — never TCP,
never the record's placeholder `127.0.0.1:0`; no row is `503
local_runtime_tunnel_down`, and Windows answers `local_runtime_unsupported_os`.
The tab's `Authorization`/`x-api-key` are stripped like a provider request's;
`Authorization: Bearer <key>` is added when `runtime_key` holds one (read per
request off the async workers, held for that request only). It is unmetered,
with the proxy's body and socket bounds, streams chunk by chunk, answers its
own refusals in one shape both SDKs read (`error.code` the state code), and
logs nothing. **Owner recheck** (decision 10): `remote_owner::check_on` runs
again before the first forward, at most once every 60 s per runtime under
traffic, and at once after an upstream connection failure; the request that
finds it due waits for its own check (fail closed), one that finds another
request's check running gets a retryable `503 local_runtime_owner_check` and
never waits. A refused owner (noted in `host_note`), an unreadable one, nobody
listening, or an accepted address other than the forward's remote end closes
the forward and refuses the request. The tabs: Claude Code gets the relay as
`ANTHROPIC_BASE_URL` and the token under `ANTHROPIC_AUTH_TOKEN`'s carrier;
Codex (its provider's `env_key`), OpenCode (its provider key field, as an
`{env:…}` reference) and vibe (`api_key_env_var`) name `LOCAL_RUNTIME_TOKEN`, whose carrier (`api_proxy::RUNTIME_TOKEN_CARRIER`)
is in `SECRET_ENV` and `agent_exec::targets`. A spawn with no forward open is
refused (`local_runtime_tunnel_down`) before anything is written. The fence is
unchanged: a runtime tab keeps the host network as a metered-proxy tab does.

**Spawn generations** (gap 18, 2026-10-08). PTY ids are reused: a pane
remount respawns the same id while the unmount's un-awaited `pty_kill` is
still tearing the old PTY down. That teardown used to clear the respawn's
fence registration, API proxy tokens, MCP tokens and turn binding. Every
spawn now takes a sequence number in `launch_prep::prepare` before any grant
(`agent_fence::begin_spawn`); the PTY entry and its output route carry it,
`PreparedLaunch::commit` registers it (`register_tab(id, scope, seq)`, the
scope only for a fenced tab), and a spawn dropped uncommitted hands it back
(`abandon_spawn`). Every teardown names the spawn it ends
(`launch_prep::on_tab_gone(id, seq)` from `pty_kill`, `pty_kill_scope`,
`kill_all`; `agent_fence::on_tab_gone(id, seq)` from the reader task's end).
Only the id's newest spawn takes the shared per-tab state (the Codex
tracking and in-container process record too); a stale teardown forgets
its own registration and nothing else. Two spawns of one id prepared at
once may finish out of order, so `spawn_pty` puts a PTY in the registry
only while its spawn is still the newest (`insert_current_spawn`): an older
one never replaces the newer one's PTY. A spawn dropped uncommitted with no
earlier spawn live runs the rest of the tab's teardown itself (MCP tokens,
turn binding, Codex tracking, in-container process), as no PTY is left for
a kill to take. The push preflight no longer
reads this registry at all: its fence scope rides on the push identity
(`docs/context/git_push_mcp.md`).

**Spending limit** (`services::api_usage`, `api_meter`, `api_prices`; plan
C3). A key is saved only beside a monthly USD limit
(`Settings::agent_api_limits`; `agent_api_key_set` refuses without one). The
proxy meters every billed request (Anthropic `POST /v1/messages`; Gemini
`generateContent`, `streamGenerateContent`, embeddings — counting and model
reads are free and never refused) in its `usage_tap`/`usage_end` seam: a
streaming JSON scanner with bounded state reads only the usage object of the
top-level answer (Anthropic `usage` at the root or under `message`, Gemini
`usageMetadata` at the root of each response) — a `usage` key inside a tool
call's arguments or the text is never read, so an agent cannot make the model
print a cheaper usage; counts are cumulative, so each field keeps its maximum;
what was reported is charged when a stream fails or the client leaves, plus
an estimate for what was not (an Anthropic answer without its
`message_delta`, a Gemini stream that did not end cleanly, a request the
client left before its answer began — the handler's `Pending` guard —, an
unreadable usage object): output by elapsed time at
`ANTHROPIC_TOKENS_PER_SEC`/`GEMINI_TOKENS_PER_SEC`, capped by the request's
`max_tokens` (Anthropic) or the provider's output cap, unreported input as
body bytes / 3 up to a context window, the request's fast/US flags — so an
agent cannot read an answer and hang up before its count to spend for free.
An answer naming two models (server-side fallback) is priced at the dearer.
The
model comes from the answer (Gemini: `modelVersion`, else the request path);
one the table does not know is priced at the provider's highest current rate
and flagged. The ledger (`agent-api-usage.json`, no secrets, UTC month) is
in-process memory written atomically (throttled, and in `stop_for_exit`); a
clock that goes back keeps the later month; a corrupt file is moved aside and
the restart is shown, never silent. Enforcement sits after the key check and
before the body is read: spent ≥ limit, or no limit set (a key saved before
limits existed), answers 429 in the provider's shape (`rate_limit_error` /
`RESOURCE_EXHAUSTED`, `x-should-retry: false`) naming the app's budget and
Manage CLIs. Requests in flight count (gap 9, 2026-10-04, not live): after
the body is read each billed request reserves its worst case
(`api_meter::Meter::worst_case` — whole output cap, input bytes/3 as 1-hour
cache writes — the model's whole context window when the body names input
by URL, file, cache or a fetch/search tool (#2343 follow-up, 2026-10-05,
`names_input_by_reference`) — ten grounding queries if a Gemini body may
ground) in
`api_usage::Book::reserve`; spent + held + this one past the limit answers
429 (same shapes, a "could cost more than is left" message). The
`Reservation` drops after the actual charge, or with the meter on a connect
error, an upstream failure or a client that leaves — it never outlives the
request; reservations are memory-only (micro-dollars), the ledger file is
unchanged. The overshoot is now only what an answer costs past its
reservation. The limit is read from `settings.json` per request (re-parsed
when its mtime or size changes, and at least every 10 s), so raising it takes
effect at once. Gemini Search/Maps grounding is metered (gap 8): the meter
counts `candidates[i].groundingMetadata.webSearchQueries` (keyed hash per
query and candidate, max over responses), priced per query ($14/1,000, 3.x)
or per grounded prompt ($35/1,000, 2.5), unknown models $35/1,000 per query;
an unsettled answer whose body may ground counts at least ten. Not metered:
spend outside Tabtivity — the help recommends a provider-side limit too.

Composition is explicit:

- A project container is already the stronger boundary, so the fence is skipped.
- An agent running over SSH is outside the local kernel's reach, so the fence is
  not enforced and the UI says “remote host”. A local-only tab of a remote project
  runs in and is fenced to its local mirror.
- macOS enforces through a `sandbox-exec` Seatbelt profile built from the same
  mount planners as the Linux fence: writes are denied outside the roots and
  the agent's own state, the rest of `$HOME` is hidden. Seatbelt cannot
  redirect a path, so the scope home is the agent's `HOME` by environment rather
  than bound over the user's. What is in that home is as on Linux: the
  hook-registration files are writable there and re-registered at every spawn
  (the hook scripts and `<state_dir>/bin` are write-denied), and `.claude.json`
  is the copy filtered to the scope's roots, seeded when the home is created;
  the user's own stays hidden. Device writes are denied too, except
  `/dev/null`, `/dev/zero`, `/dev/tty`, `/dev/dtracehelper` and `/dev/fd`; other terminals' `/dev/ttys*` stay denied, so a fenced agent cannot
  write into another tab's terminal. The repo's git control files
  (`git_guard`) are write-denied and each `.git` is denied as a `literal`
  (no rename or replace, its contents stay writable) — the Seatbelt form of
  the Linux re-mounts; the agent push preflight gets the same profile shape,
  narrower (`one_shot_command`).
- Beyond files, the macOS profile (2442n, 2026-11-15, and 2442ae, 2026-12-22;
  **never run on a Mac**; CI's macOS runner, Intel macOS 15, runs
  `agent_fence::seatbelt_tests::real`) also closes the following. The
  `(allow default)` escapes are one list, `SEATBELT_ESCAPE_DENIALS`
  (`agent_fence/seatbelt_escape.rs`), carried by every Seatbelt profile (agent
  tabs, CLI installers and probes, the push preflight) and by the startup
  probe, so a Mac that refuses a rule starts no agent. CI's macOS runner
  (Intel, macOS 15) runs them for real since 2026-12-24:
  - **No launch outside the sandbox:** `(deny lsopen)` (`open`, `open -a
    Terminal x.command`) and `(deny appleevent-send)` (`osascript`, Terminal's
    `do script`). Linux reaches no display, session bus or portal, so
    `xdg-open` starts nothing there either; on both, a CLI's sign-in prints
    its URL in the tab for the user to click (the localhost callback is TCP
    and still works).
  - **No launchd job** (`(deny job-creation)`): meant to stop `launchctl
    submit`/`bootstrap` starting a job outside the sandbox. Shown in CI.
  - **No looking at other processes** (`(deny process-info*)`, then `(allow
    process-info* (target same-sandbox))`): there is no pid namespace, and
    another agent's process can hold a token in its environment. CI showed that
    this leaves the `KERN_PROCARGS2` sysctl open, which hands out any of the
    user's processes' arguments and environment: the kernel asks about it as
    `sysctl-read` of `kern.procargs2.<pid>`. So `(deny sysctl-read
    (sysctl-name-prefix "kern.procargs"))` closes it. Shown in CI 2026-12-24:
    processes outside the sandbox are refused, the fence's own stay readable.
  - **No typed-ahead keystrokes** (`TIOCSTI`, see the tmux bullet below). The
    rule sits under `(if (defined? 'TIOCSTI) …)`: a macOS whose profile
    language lacks the name goes without it, silently.
  - **No ssh-agent, no shared-temp sockets:** `SSH_AUTH_SOCK` /
    `SSH_AGENT_PID` are unset by a `/bin/sh` step *inside* the profile (it
    holds whatever a tmux server's `update-environment` adds), and no unix
    socket under `/tmp`, `/var/folders` (both spellings), the user's home or
    `/var/run/docker.sock` can be connected to, nor one made in the shared
    temps — the launchd listener the ssh-agent sits behind, the default tmux
    server (an unfenced `tmux new-window` otherwise), Docker. Sockets under
    the roots, the shown support paths, the scope home and the private temp
    stay reachable; `mDNSResponder` and syslog are outside all of these.
    The connect denial alone was not enough for a socket whose folder the
    agent may write: moving or linking a socket is a file write, and the
    connect rule follows the path a socket has at that moment. So the ssh
    control folder (gap 175) and the tmux socket folder (gap 196) are denied
    whole, last in the profile (`seatbelt_hidden.rs`). A fenced process gets
    `TMUX_TMPDIR` in its private temp; a tab gets it from the shell step
    inside the sandbox, never through `PtyOptions.env`, because the app's
    own tmux client runs with that env outside the sandbox and would open
    its server in the agent's folder.
  - **Private temp:** `TMPDIR` is `<user $TMPDIR>/<slug>-tmp/<hash>` (0700,
    per scope), the user's own `$TMPDIR` is hidden, `/tmp` stays writable for
    tools that name it (files only), and the per-user cache dir (`…/C`,
    clang's module cache) stays writable. macOS's `mktemp` never reads
    `$TMPDIR` (it asks `confstr(_CS_DARWIN_USER_TEMP_DIR)`, the hidden dir),
    so a `mktemp` shim in `<state_dir>/bin` gives a fenced call without a
    template one in `$TMPDIR` (`agent_bin::mktemp_shim_script`). An installer's
    run gets that shim alone, in its own temp dir (`install_fence::RunTmp`). One-shots
    (push preflight) hide the whole state dir and do not see the shim.
  - Every rule is written under each path's resolved spelling too (2442w), so
    a project below a symlink (`~/work` → another volume) or `/var` vs
    `/private/var` matches. An **allow** rule follows no link that sits at or
    inside a path the agent may write (`resolve_spelling`,
    `SeatbeltInputs::planted`): Seatbelt lets an agent rename its root or its
    home away and leave a link there, which Linux's mount points do not, and
    the next profile must not allow that link's target. So a project whose
    folder is *itself* a symlink gets no write access on a Mac (open the real
    folder instead); denials follow every link.
  - The folders between a hidden region (the home, a hidden path) and
    something shown inside it answer `lstat` and nothing else
    (`stat_only_dirs`, `(allow file-read-metadata (literal …))`): `realpath`,
    git and Node resolve a path one folder at a time, so a project at
    `~/code/app` needs `~/code`, and the private temp dir needs the hidden
    `$TMPDIR` above it. Linux shows the same folders as empty mount parents.
  - **Still open on macOS:** Mach services (keychain below, pasteboard,
    `trustd`); no pid namespace as such (the rule above limits what an agent
    learns about a process, it does not hide the process table the way Linux
    does); whether `lsopen` is also enforced when a client speaks to
    `launchservicesd` directly rather than through LaunchServices is
    unverified; a socket reached by a relative path or through a symlink
    whose resolved target Seatbelt matches is unverified; other files in
    `/tmp` stay readable and writable. Apple Silicon and macOS versions newer
    than CI's need a check by hand.
- The macOS fence's largest gap is Mach. The profile starts from
  `(allow default)`, so mach services stay reachable — `securityd` among them.
  A fenced agent can therefore ask the keychain for any item whose access list
  trusts the requesting tool (`/usr/bin/security` included). The Linux fence
  hides the keyring (Secret Service and kernel keyring alike); the macOS one
  does not, so treat login-keychain items as reachable from a fenced Mac agent
  that names the user's keychain. The keychain *file* itself stays unreadable
  (it sits under the hidden `$HOME`).
- **Logins on macOS** (2026-12-22, not run on a Mac). The default login keychain
  follows `$HOME`, and an agent's `$HOME` is its scope's home, where there is
  none. So the CLIs are kept off it, and one sign-in covers every scope through
  the shared files as on Linux:
  - Cursor (`AGENT_CLI_CREDENTIAL_STORE=file`, `~/.cursor/auth.json`) and
    Antigravity (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`, the token file) have a
    switch.
  - Claude has none. Its keychain calls go through `security` on PATH, so
    `keychain_shim` puts one in front in `<state_dir>/bin`: for the
    `Claude Code-…` items of an agent home a read answers "no such item" and a
    write fails, and Claude keeps `~/.claude/.credentials.json`. Denying
    `/usr/bin/security` in the profile would break the sign-in: Claude skips
    the write after a read that failed any other way. A probe, whose fence
    hides that folder, is shown a copy alone in `bin/probe`. A Console login's
    API key (the item `Claude Code`) has no file and still needs a keychain.
  - Copilot's `/login` token goes through `copilot_auth` as in the Linux fence.
    With no pid namespace, only the `kern.procargs` denial above keeps another
    agent from reading the token in that process's environment.
- Windows has no fence; the status says so rather than presenting a false
  guarantee, and the first local agent spawn is refused
  (`FenceDecision::PlatformUnaccepted`) until the user accepts once that
  agents there run with their full rights (`agent_fence_platform_accepted`).
  AppContainer, the one unprivileged sandbox Windows offers, was rejected: it
  cuts loopback for the contained process unless an admin adds an exemption,
  and every Tabtivity MCP endpoint (`root_mcp`, git push, schedule, help), the
  local-model endpoint and the agents' own OAuth callbacks are `127.0.0.1`.
  It also blocks Credential Manager and `%TEMP%`. Low integrity / restricted
  tokens block writes but not reads, and hidden reads are the point. Two
  candidates for a real Windows fence: the Linux fence unchanged inside
  WSL2, and a dedicated low-privilege Windows user whose account cannot read
  the user's profile — see todo #2327 (c) and (d) for what must be verified
  first.
  Until then a Claude tab there has a guard rail, `services::scope_guard`: a
  `PreToolUse` hook that refuses a call naming a path outside the scope's
  roots, home and temp folder. It rides on a launch `--settings` file under the
  state dir, not in the home or the project, so neither can drop it; a spawn
  that cannot get it is refused. It reads the call, not what a started program
  does, so the status stays "unfenced" and nothing may rely on it as a boundary.
- Shell/script tabs are the user's terminals and are never fenced; a
  registry CLI typed into one runs through the shim, fenced (above).
- A persistent (tmux) agent tab keeps an **unfenced** login shell after the
  agent exits, on the same terminal. Where the kernel still honours `TIOCSTI`
  (Linux before 6.2 or with `dev.tty.legacy_tiocsti=1`), a fenced agent could
  queue keystrokes on its own terminal and exit, and that shell would run
  them. On Linux the fence's seccomp program (`agent_fence::keyring_seccomp_filter`)
  fails `ioctl` `TIOCSTI` and `TIOCLINUX` with `EPERM`, so the queue stays empty
  (the earlier input-queue drain between agent and shell, `tmux_local::FENCE_INPUT_DRAIN`,
  is gone; the trailing shell is plain `exec "$SHELL" -l`). bubblewrap's
  `--new-session` would also block it, but it detaches the agent from its
  controlling terminal, so it never gets `SIGWINCH` and a TUI stops reflowing
  on resize. On macOS the Seatbelt profile denies `TIOCSTI` (2442ae, under a
  `defined?` guard, not run on a Mac).

Fenced Linux Codex gets no sandbox-backend override. Its own bubblewrap
cannot nest under the fence on Ubuntu: the outer bwrap runs under the stacked
`bwrap//&unpriv_bwrap` AppArmor profile, which denies the uid-map write of a
second user namespace (`unshare -Ur` fails inside the fence, so does a nested
`bwrap`). Tabtivity briefly forced Codex's Landlock backend instead
(`-c features.use_legacy_landlock=true`, 2026-09-14), but Codex 0.154.0
prints a deprecation warning for that key on every start and its legacy
backend refuses workspace-write outright ("permission profiles requiring
direct runtime enforcement are incompatible with --use-legacy-landlock")
unless `sandbox_workspace_write.exclude_slash_tmp` is also set — a policy
narrowing Tabtivity must not choose for the agent. So the flag was dropped
(2026-09-15): inside the fence Codex's sandbox fails to spawn, Codex reports
that and asks to run the command outside its sandbox — which is still inside
Tabtivity's fence — and the user answers per command or once per session. The
Landlock opt-in that used to be suggested here is gone too: Codex's
linux-sandbox README (checked 2026-09-28) says the legacy Landlock backend was
removed and `features.use_legacy_landlock` must be turned off.

Letting Codex's bubblewrap nest was re-evaluated on 2026-09-28 (Ubuntu 26.04,
bubblewrap 0.11.1) and rejected, because it cannot be limited to the fence:
- Nothing inside the fence can widen it. The agent runs as
  `bwrap//&unpriv_bwrap` with `NoNewPrivs: 1`. Under no-new-privs AppArmor
  only allows transitions to a stack that keeps the current label, and
  `unpriv_bwrap`'s `audit deny capability` outranks any allow, including one
  in `local/unpriv_bwrap`. A profile "for Codex's bwrap only" is therefore
  impossible.
- Tabtivity cannot start its outer bwrap under a looser profile either:
  `kernel.apparmor_restrict_unprivileged_unconfined=1` stops an unconfined
  process from `change_onexec`-ing into a profile that allows user namespaces.
- What is left is a profile attached to a root-owned launcher path. Every
  process of the same uid can exec that launcher with arbitrary arguments, so
  it reopens capable user namespaces for the whole account (browser included).
  That is the aa-exec/busybox bypass class Ubuntu closed in 2025, not a
  fence-only exception.
- Even with the namespace allowed, a nested `bwrap --proc` would probably
  fail: the fence's `/proc` carries bwrap's read-only overmounts
  (`/proc/sys`, …), which become locked in the nested namespace and fail the
  kernel's `mnt_already_visible` check. This part is inferred, not run.

The way out that keeps a check on each escalation is Codex's own: auto-review
(`approval_policy = "on-request"` with `approvals_reviewer = "auto_review"`),
where a reviewer agent answers the sandbox-boundary requests instead of the
user. Whether it covers the "sandbox failed, retry outside it" request fenced
Codex raises is not confirmed. Manage CLIs has a switch for it on the Codex card
(`agent_global::set_codex_auto_review`). The switch writes
only `approvals_reviewer` into the layer's `.codex/config.toml`. The approval
policy stays Codex's; auto-review needs `on-request`, Codex's default. So this
is the user's own Codex config reaching every home, not a mode Tabtivity picks.
Switched off it writes `user`, and a home that names no reviewer gets `user` at
each preparation (`default_codex_reviewer`; every home but the probe one):
since 0.180.0 a missing key means automatic review in a signed-in session that
can write the project, while the switch reads "off".

On Windows a home whose config says `windows.sandbox = "elevated"` but holds no
`.codex/.sandbox/setup_marker.json` gets `features.prefer_mxc = true`
(`default_codex_windows_sandbox`). The elevated setup is per Codex home, so each
project raised its own UAC prompt; unseen from the phone, every command failed
with error 1223. MXC needs no setup, and the `elevated` value stays for a
Windows without it. `windows.sandbox = "mxc"` was not used: it fails outright
where MXC is missing. Homes already set up, and a `prefer_mxc` the home names,
stay.

The fence-tool probe caches success, but retries failure on the next request.
Installing bubblewrap therefore allows the next tab to start without restarting
Tabtivity. The project menu reports the policy for **new spawns**, not an inspection
of already-running tabs; existing tabs retain their original mounts/profile.

Cargo toolchains remain readable, but `credentials` and `credentials.toml` under
`~/.cargo` and an inherited or tab-specific `CARGO_HOME` are hidden by default.
Linux masks existing files after all root/toolchain mounts; macOS adds final
read/write denials, including canonical aliases. The global
`agent_fence_cargo_credentials` opt-in restores the prior visibility through
allowed paths when publishing needs registry tokens. It does not filter
inherited environment variables or touch agent login credentials.

Every CLI's `skills`, `plugins`, hooks and shell snapshots are simply files
in the scope's own home now: an agent may rewrite them, and the rewrite runs
in that scope's fence and nowhere else. This does not turn the fence into
project confidentiality: the scope's own transcripts are readable to every
CLI of the scope, and readable host trees outside the hidden home can still
be visible.

The boundary is filesystem-only: network access is shared. A nested bubblewrap
cannot run under the outer boundary on Linux systems with the
`bwrap-userns-restrict` AppArmor profile, so Claude Code's own bubblewrap sandbox
falls back to unsandboxed execution *inside* Tabtivity's outer fence. Docker commands
also cannot work there because `/run` is private and the Docker socket is hidden.
The agent-state mounts deliberately reuse `services::sandbox`: narrowed auth and
resume state, immutable hook scripts and `<state_dir>/bin` commands (including
`tabtivity-send`, prepended to PATH inside containers too), writable staged copies of hook-registration
config, and per-root Claude transcript permissions. That keeps the hook-repointing
and cross-project transcript protections identical across the two containment
mechanisms.

What the Linux fence does and does not stop (code read 2026-09-25, not tested
live). **Network:** `bwrap_args` has no `--unshare-net`, so a fenced agent
reaches loopback services (Vite, Ollama, CUPS, Tabtivity's MCP server, which
relies on its bearer tokens), the LAN, the internet and cloud metadata. That is
intended. **Home:** the scope's agent home, never the user's; `~/.cache` a tmpfs.
**Host processes:** `--unshare-pid` plus a fresh `--proc` mean
`/proc/1` is the fence's own bwrap. Host PIDs are absent, so there is no
`/proc/<host-pid>/root` to walk into. **Inherited descriptors:** none cross.
Rust opens files close-on-exec, and tmux closes stray fds in the panes it spawns.
`portable-pty` also closed every fd above 2 before exec (`close_random_fds`),
but only on the path that forks the whole app; on Linux `terminal::pty_child`
starts the program with `posix_spawn` through `setsid --ctty` and closes
nothing, so a non-close-on-exec fd in the app would now cross (macOS and a
Linux without `setsid` keep the old path).
**Environment:** not filtered (no `--clearenv`). An API key exported in the
shell that launched Tabtivity reaches every fenced agent. **Display:** `DISPLAY`
is kept, and the abstract X11 socket is reachable through the shared network
namespace. Hiding `/tmp/.X11-unix` does not close it (#2321). On a Wayland
session only Xwayland clients are exposed, because the Wayland socket under
`/run/user` is hidden.

**A layout written before the toggle was removed still carries its `agentMode`,
and `loadFromLayout` ignores it.** No migration strips the field: the frontend
no longer projects it, so the next layout save overwrites the entry without it.
Nothing reads it in the meantime, so a stale `"agentMode":"auto"` in an old
`terminals.json` cannot put a restored tab into a mode — which is the property
the removal was for.
