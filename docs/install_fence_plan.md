# Install fence: agent CLI installers and probes inside a sandbox

> **Status: Phase 0 built** (2026-12-03, uncommitted, not live-verified);
> Phases 1–3 plan only. Phase 0 as built: `paths::extra_path_dirs` lost the
> install dirs; `paths::agent_launch_path` (shims, install dirs, host PATH);
> `with_agent_install_dirs` lets `resolve_executable`, `PathLookup` and
> `resolve_offpath_binary` search the install tree only for a registry CLI's
> name (`agent_registry::is_agent_bin`, Windows launcher extensions allowed);
> both fence wrappers call `agent_fence::set_agent_path` (PATH into the tab's
> env, so tmux panes get it via `new-session -e`); `terminal::build_command`
> gives an unfenced agent (Windows, Host session) the agent PATH and keeps the
> host PATH on every tmux client (also `tmux_local::spawn_detached_with`), so a
> server it starts never hands the agent PATH to shell panes; `agent_shim`
> falls back to the agent PATH. Also beyond the plan: `effective_path` drops
> install-tree dirs from the *inherited* PATH (an app started from its own
> agent tab inherits the agent PATH), and `PathLookup` carries the install
> dirs as a field (`current()` only). Source: the 2026-12-03
> threat-recheck add-on `tmp/threat_recheck_2026_12_03/update_buttons.md`
> (ignored folder). Line numbers are as of develop `9c04e4f90`; re-find them by
> anchor text.

## Why

An agent CLI runs fenced in its tab. Its installer does not: Install / Update /
Update all in Manage CLIs (`commands/agents.rs` `install_agent`,
`update_agent` → `run_installer`) runs the vendor's `curl … | sh`, `npm
install -g` or `pip install` as the user, with only `HOME` and the package
prefixes pointed at `<state_dir>/agents/install` (`agent_install::install_env_for`).
That redirect decides where files go. It confines nothing. A compromised
release, or any transitive npm dependency's `postinstall` (the 2025 npm worm
class: harvest `~/.npmrc`, `~/.ssh`, cloud and GitHub tokens from files and the
environment, then publish), gets the whole account at the moment of the click.
"Update all" does that for about 30 vendors in a row.

Fencing the installer alone does not close it. Tabtivity also runs files from
the install folder outside any fence:

- **Probes** run the installed binary unfenced in the probe home:
  `probe_agent_version` (`agent_registry.rs:788`), `agent_usage`
  (`agents.rs:1866`), `agent_warmup` (`agents.rs:1012`, a whole agent turn),
  `model_catalog::list` (`model_catalog.rs:297`), `claude_doctor::check`
  (`claude_doctor.rs:218`), and `installer_uv` (`agents.rs:479`,
  `uv --version` from the install folder).
- **PATH**: `paths::extra_path_dirs` (`paths.rs:425`) puts
  `agent_install::bin_dirs()` ahead of the host PATH for every
  `command_no_window` spawn (`git`, `curl`, `sh`, …) and every shell tab
  (`terminal/mod.rs:2717`), tmux server (`session_mux/tmux.rs:118`,
  `tmux_local.rs:999`) and phone PTY (`pty_bridge.rs:369`). A fenced installer
  that drops a `git` into `<install>/.local/bin` would be run by the host. This
  is the class of gap 1.

Today none of this escalates, because the installer that writes the folder
already runs unfenced. Once the installer is fenced, these become the escape
routes, so they are part of this plan.

A sibling bug folded in: the Ollama panel's **Install Vibe**
(`commands/ollama.rs:349` `install_vibe`) runs Vibe's installer with the
user's real `HOME`, so it lands in `~/.local/bin`, unlike Manage CLIs. It is
part of a wider special role. The Ollama panel and the intro's local-models
page treat Vibe as *the* local-model runner (its own card, runtime row,
install step and three `vibe_*` commands), although it is one of several CLIs
that drive a local model (`services::local_drivers` `LOCAL_DRIVERS`: OpenCode,
Pi, Claude Code, Codex, Droid, OpenClaw, Cline). The user asked to remove that
special role.

## What changes for the user

- Install / Update / Update all / Remove behave as before on Linux and macOS.
  The run happens in a sandbox that can write only the install folder and sees
  neither the user's home nor Tabtivity's state.
- If the sandbox cannot start (bubblewrap missing or blocked by AppArmor,
  `sandbox-exec` broken), the install is refused. The message says why and
  offers **Run in a terminal tab**, which types the exact command, install-home
  environment included, into a visible root shell tab.
- Windows: unchanged (no fence exists there; its agents already run with full
  rights after the one-time acceptance).
- The Ollama panel and the intro's local-models page list every CLI that can
  drive a local model the same way: name, installed or not, and Install
  (the Manage CLIs installer, fenced). Vibe is one row among them, with no
  card of its own.
- Plain shell tabs no longer find tools that exist only in the install folder
  (for example a `bun` or `uv` an installer brought). Agent CLI names still work
  in shells through the `agent_bin` shims, which launch them fenced.

## Fixed decisions

Implementers do not reopen these. The user decided the first four on
2026-12-03; the rest are routine.

1. **Scope: installers and probes.** Phase 1 fences install, update and
   uninstall. Phase 2 runs every probe of an install-folder binary in a fence
   too. Only the root console's Host session (`PtyOptions.host_session`) still
   runs a CLI unfenced, by design (AGENTS.md "Invariants").
2. **No fence: Windows as today; Linux and macOS refuse.** On Linux and macOS
   a fence that cannot start refuses the run and offers the terminal-tab path.
   There is no silent fallback and no "run anyway" confirm. Windows keeps the
   one-click headless install.
3. **Install dirs off the host PATH.** `effective_path()` no longer contains
   `agent_install::bin_dirs()`. Only fenced agent launches, the shims'
   resolution, CLI detection and the install fence itself see them.
4. **Vibe loses its special role on the install/UI side.** The Ollama
   panel's Vibe card and runtime row and the intro's Vibe install step give
   way to one generic list of local-model CLIs, each installed through
   `install_agent(id)`. `install_vibe`, `install_vibe_blocking`,
   `vibe_install_cmd`, `vibe_install_strategy` and `vibe_is_installed` go. A
   Vibe already in `~/.local/bin` keeps being detected through the registry's
   detection. **Vibe's launch path** (`prepare_local_agent`, outside
   `LOCAL_DRIVERS`; `NewTabMenu`, `localTabSpec`, `TabBar`) is a separate
   plan, `docs/vibe_local_driver_plan.md` (to be written). Until then Vibe
   joins the list as an extra row beside `list_local_drivers`' rows.
   (User, 2026-12-03.)
5. **Writable inside the install fence:** the install root (all of it, since
   installers share `uv`, `bun` and the npm prefix) and a per-run temp dir
   `<install_root>/.tmp/<run-id>` given as `TMPDIR`, removed after the run.
   `/tmp` stays a tmpfs. Large downloads (Codex, Muse ~470 MB) must not fill
   RAM (memory: `/tmp` tmpfs fills).
6. **Hidden inside the install fence:** the user's home (tmpfs over its path,
   as the agent fence does), and the whole state dir except the install root
   (`mask_private_state` with the install root as its one support mount). The
   `agent_bin` shim dir is dropped from the installer's PATH, so an installer
   never launches a nested agent fence.
7. **Readable inside:** `/` read-only, plus the user's toolchain allowlist
   (`configured_read_only_paths`) and the toolchain hops of the programs an
   installer calls (`command_bind_paths` for `sh`, `bash`, `curl`, `tar`,
   `node`, `npm`, `python3`, `pip`, `uv`), so an nvm Node under `~/.nvm` still
   works.
8. **Network stays on** (installers download). The network namespace is
   shared, as in the agent fence. Loopback services stay reachable; the MCP
   lanes need tokens the installer does not have.
9. **Environment is an allowlist.** The installer's `Command` is
   `env_clear()`ed, then given: `install_env()`, the install `PATH`,
   `TMPDIR`, `LANG`/`LC_*`, `TERM`, `TZ`, the proxy variables (`http_proxy`,
   `https_proxy`, `all_proxy`, `no_proxy` in both cases) and CA variables
   (`SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`,
   `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`), plus `NVM_DIR` when set. No
   ambient API keys or tokens reach an installer.
10. **Same hardening as the agent fence** where it applies: the keyring
    seccomp filter and the Landlock scope helper (`seccomp_launcher`,
    `launcher_step`), `--unshare-pid`, `--die-with-parent`, cwd = install
    root.
11. **Probe fence (Phase 2):** each probe runs fenced, with the probe home as
    its one writable home (logins live there), the install root read-only, the
    state dir masked except the probe home and install root, network on. Each
    probe keeps its current environment handling (`probe_env_for`,
    `PROBE_UNSET`, API-key carriers). Only the filesystem view changes.
12. **`installer_uv`'s check moves into the fenced shell line.** The prelude
    compares `uv --version` against `VIBE_MIN_UV` in `sh` inside the fence,
    instead of Tabtivity executing the install folder's `uv` unfenced.
13. **Codex prefetch stays in-process** (`codex_package.rs`). It is
    Tabtivity's own code, with a size cap and a digest check, and executes
    nothing it downloads.
14. **Server mode is untouched.** There the install root is the admin helper's
    (`server_installs_are_the_helpers`), and this plan changes nothing on it.

## Steps

### Phase 0: install dirs off the host PATH (decision 3)

Land this first. It is independently useful and the fence relies on it.

1. `src-tauri/src/paths.rs`: remove `agent_install::bin_dirs()` from
   `extra_path_dirs` (line 425). Add `pub fn agent_launch_path() ->
   Option<OsString>`: the shim dir, the install bin dirs, then
   `effective_path()`. Keep `launch_search_dirs` resolving CLIs through the
   install dirs (it is used for off-PATH CLI resolution).
2. Callers that need the install dirs switch to `agent_launch_path`:
   - the fenced agent PTY spawn's in-fence `PATH` (`terminal/mod.rs:2717`
     only for agent tabs; shell tabs keep `effective_path`);
   - `agent_shim.rs:315` (the shim resolves and launches the real CLI fenced);
   - `launch_prep.rs:1844` (check what it spawns, and switch it only if that
     is an agent launch);
   - `agent_install_path` (`agents.rs:547`), the installer's PATH (minus the
     shim dir, decision 6).
   - Detection (`resolve_spec_path`, `spec_is_installed`, `bin_dirs` users in
     `agent_registry`) already searches the install dirs explicitly. Confirm
     each, so that nothing regresses to "not installed".
3. Tmux servers (`session_mux/tmux.rs:118`, `tmux_local.rs:999`) and the phone
   PTY (`pty_bridge.rs:369`) keep `effective_path`, so they lose the install
   dirs. A tmux-backed agent tab gets its PATH from the fence wrapper, not from
   the server. Verify that with a tmux agent tab.
4. Tests: a unit test that `extra_path_dirs()` holds no dir under
   `install_root()`, and one that a file named `git` in a temp install bin dir
   is not what `command_on_path("git", effective_path())` resolves. Add a
   source-scan test (house style, as in `agents.rs:2800`) that `agent_shim` and
   the agent PTY path use `agent_launch_path`.

### Phase 1: the install fence (decisions 2, 4–10, 12–14)

1. New module `src-tauri/src/services/agent/install_fence.rs`, registered in
   `services/agent/mod.rs`, with a row in `docs/filemap_backend.md`:
   - `pub fn wrap(cmd: Command, run: &InstallRun) -> Result<Command, String>`:
     Linux bubblewrap, macOS `sandbox-exec`, Windows passthrough.
     `InstallRun` carries the install root, the per-run temp dir and the
     programs to bind (decision 7).
   - Linux: build with `agent_fence::bwrap_args` (`home` = the user's home
     path, `home_src = None` → tmpfs; `mounts` = the install root
     read-write), then `mask_private_state(&mut args, state_dir,
     &[install_root_mount])`, then `seccomp_launcher` / `launcher_step` as
     `wrap_pty_options_bwrap` does (`agent_fence.rs:1781`). Expose the
     few `agent_fence` helpers it needs as `pub(crate)`; do not copy them.
   - macOS: `sandbox_exec_profile` (`agent_fence.rs:2403`) with
     `SeatbeltInputs` whose writable set is the install root plus the run's
     temp dir and whose home is hidden. Read `SeatbeltInputs` and
     `docs/agent_fence_cross_os_plan.md` first.
   - Fence unavailable (`bwrap_available()` false, no `bwrap` from
     `paths::system_executable`): `Err` starting with a new sentinel
     `INSTALL_FENCE_UNAVAILABLE` plus `fence_unavailable_message()`.
   - Environment: `env_clear()` plus the allowlist (decision 9), as a pure
     `fn install_env_allowlist(host: impl Fn(&str) -> Option<OsString>) ->
     Vec<(String, OsString)>` with unit tests.
2. `commands/agents.rs`:
   - `into_install_home` (line 523) becomes `into_install_fence`. It sets up
     the per-run temp dir, the allowlisted env and the PATH, then returns
     `install_fence::wrap(...)`. `installer_command` (Unix branch, line 460),
     `update_command` (line 499, including `agy update`) and
     `npm_uninstall_command` (uninstall, around line 882) all go through it.
   - `run_installer` (line 641) removes the run's temp dir when it ends,
     whether the run succeeded or not (a guard type, not a trailing call).
   - Vibe's uv prelude (decision 12): `agent_install::installer_prelude` stops
     taking `probe_uv` and returns a shell fragment that checks
     `uv --version` itself and runs `FRESH_UV` when it is missing a version or
     older than `VIBE_MIN_UV`. Delete `installer_uv`. Unit-test the fragment
     with fake `uv` scripts in a temp dir (sh only, no network).
   - New command `agent_install_terminal_command(id: String) ->
     Result<String, String>`: the `env HOME=… NPM_CONFIG_PREFIX=… PATH=… sh -c
     '<install_cmd>'` line for the terminal-tab fallback, built from
     `install_env()` with `ssh_exec::shell_quote`. Annotate it with
     `#[cfg_attr(feature = "desktop", tauri::command)]` and give it a
     `command_class` row (`Admin`). Regenerate
     `src/lib/transport/commandClasses.ts`. On Windows it returns the
     PowerShell/cmd form with the same variables.
3. Frontend (`src/hooks/useAgentInstaller.ts`, the Manage CLIs row in
   `src/components/settings/AgentsPanel.tsx`, the intro wizard's install
   step): on an error that starts with the sentinel, show the reason and a
   **Run in a terminal tab** button. It calls
   `agent_install_terminal_command` and then `runInstallInTab`. Use new i18n
   keys in `src/lib/i18n/en.ts` (plus de/es/fr/it), an `UntestedTag` pill and a
   row in `src/lib/untested.ts`. Use the shared dialog/notice scheme; no new
   global state.
4. Vibe's special role, install/UI side (decision 4):
   - New shared component `src/components/models/LocalAgentClisList.tsx`
     (one row per CLI: label, installed or not, Install/Update through
     `useAgentInstaller`, with its progress log). Rows: `list_local_drivers`
     (`commands/ollama.rs:4476`, without a model filter) plus a `vibe` row
     until the launch plan lands. Check that every driver id is a registry id
     `find_spec` knows. Map any that is not (for example `droid`) in the
     component. Use the `add-menu` skill only if a menu or popover is added.
   - `src/components/settings/OllamaPanel.tsx`: replace `vibeSection`
     (around line 896), the Vibe runtime row (around line 1259) and
     `vibeInstallBlock` (line 831) with the list. Remove `VIBE_INSTALL_CMD`,
     `VibeInstallStrategy`, the `vibe*` state and `installVibe`.
   - `src/components/layout/intro/LocalModelsPage.tsx`: replace the Vibe
     install step (`installVibe`, `installVibeInTerminal`, the `vibe_*`
     invokes around lines 110 and 290–330) with the same list. `runners`
     (line 285) comes from the list's installed rows, with no Vibe-first
     entry.
   - `src/components/layout/settingsIndex.ts:213`: the `ollama.vibeTitle`
     search entry becomes the list's title key.
   - Backend: remove `install_vibe`, `install_vibe_blocking`,
     `vibe_install_cmd`, `vibe_install_strategy`, `VibeInstallStrategy`,
     `vibe_is_installed`/`vibe_installed` and the `vibe-install-progress`
     event from `commands/ollama.rs`. Remove their `command_class.rs` rows
     (lines 756, 785, 786), the `command_class.rs:39` doc line and their
     registration in `lib.rs`. Regenerate `commandClasses.ts`. Before
     deleting `vibe_installed`, check that the registry's detection of `vibe`
     also finds a host copy in `~/.local/bin`.
   - i18n: new keys for the list in `en.ts` (and de/es/fr/it). Delete the
     `ollama.vibe*`, `ollama.installVibe`, `install.vibeTabLabel` and
     `intro.models.vibeRunner` keys from every language once nothing uses
     them. Add an `UntestedTag` row for the list.
   - Tests: update `src/__tests__` for OllamaPanel and the intro page (grep
     `vibe_is_installed`, `install_vibe`). Add a test that the list renders a
     row per driver plus `vibe`, and that Install calls `install_agent`.
5. Tests:
   - Pure argv tests in `services/agent/install_fence` (Linux shape): the
     install root is `--bind` after the state mask; the user's home is a
     tmpfs; there is no `--bind` of any other path under the state dir or the
     home; `--chdir` is the install root; `--unshare-pid` and
     `--die-with-parent` are present; the seccomp step is in front.
   - A seatbelt profile test next to `agent_fence/seatbelt_tests.rs`: writes
     are allowed only under the install root and the run's temp dir, and the
     home is denied.
   - Source scan: every `Command` that `run_installer` spawns comes from
     `into_install_fence`, and `commands/` holds no `"install.sh"`-style shell
     spawn outside it (the Ollama install/upgrade stays outside, see "Not in
     this plan").
   - A Linux-only integration test, gated on `bwrap_available()` and skipped
     with a printed reason otherwise: run `sh -c 'touch "$HOME/ok";
     touch <user-home>/x; cat <state>/settings.json'` through `wrap` against a
     temp state dir. Expect `ok` created, the other two refused.

### Phase 2: probes in a fence (decisions 1, 11)

1. Generalise the Phase 1 builder into a second mode, `ProbeRun`: probe home
   writable, install root read-only, state dir masked except those two,
   network on, current env kept (decision 11).
2. `agent_registry::into_probe_home` (line 755) is the one place every probe
   passes through. It becomes `into_probe_fence`: same home preparation, then
   it wraps the command. Callers: `probe_agent_version`, `agent_usage`,
   `agent_warmup`, `model_catalog::list`, `claude_doctor::check`. Each keeps
   its timeout, process group and subtree reap. Check that reaping still works
   when the leader is `bwrap` (`--die-with-parent`, plus
   `reap_child_subtree` from the bwrap pid).
3. `warmup_dir()` (line 743) must be inside a writable mount of the probe
   fence. If it is not inside the probe home, add it as a second read-write
   mount.
4. Probe failures in the fence on Linux and macOS (no bwrap) report the fence
   message, the same as a failed probe today; they never fall back unfenced.
   Windows: unchanged.
5. Extend the existing source-scan test at `agents.rs:2800` from "must run in
   the probe home" to "must run in the probe fence", and add
   `model_catalog::list` and `claude_doctor::check` to it.

### Phase 3: docs

- `docs/threat_model.md`: rewrite rows 554/555 (one-click installers, Update
  CLI) to say what is fenced, what the fence sees, and what remains (Host
  session, Windows, Ollama install/upgrade as root). Row 557: the probes are
  fenced. Add a row for **Install/Upgrade Ollama**: ollama.com's script as root
  through `sudo` in a visible tab (winget per-user on Windows), outside this
  plan.
- `docs/context/agent_authority.md`: a short "Install fence" section with the
  mount list and the PATH rule ("nothing outside a fence executes a file from
  the install root, except the Host session").
- AGENTS.md "Invariants" → "Agents": one line. "Agent CLI installers, updates
  and probes run in the install fence on Linux/macOS, and the install root's
  bin dirs are never on a host spawn's PATH." Use the `writing-for-agents`
  skill.
- `docs/filemap_backend.md`: the new module's row.

## Not in this plan

- **Vibe's launch path** (`prepare_local_agent` → a `LOCAL_DRIVERS` row):
  its own plan, `docs/vibe_local_driver_plan.md`.
- **Ollama install/upgrade**: runs as root through `sudo`, so it cannot be
  fenced; it gets the threat-model row only.
- **Custom agent installs, Node/gh/LaTeX installs**: the user's own command in a
  visible shell tab.
- **The Host session** runs a CLI unfenced by design.
- **Windows**: decision 2.
- **Server mode**: decision 14.
- A post-run audit of new launchers in the bin dirs. Decision 3 makes it
  unnecessary for the host. A fenced installer can still replace another CLI's
  launcher in the install root, which then runs fenced: an accepted residual.

## Verification

- Gates: `scripts/gates.sh` for the touched set: the Rust gates (both clippy
  variants, the no-default-features build), `npm run build`, `npm test`,
  `npm run lint`, `scripts/brand-check.sh`. Then `npm run backend:stale`.
- Cross-OS: argv/profile tests are pure. The bwrap integration test is
  Linux-gated. Paths are built with `Path::join`.
- Live matrix (manual, never run by the implementer): on Linux X11/Wayland and
  macOS, Install then Update each of Claude, Codex (with prefetch), OpenCode,
  Antigravity (`agy update`), Vibe (Manage CLIs and the Ollama panel's
  local-model CLI list), one more list row (OpenCode or Pi),
  Cursor, Copilot (npm), Gemini (npm), Aider (curl, uv), SWE-agent (pip);
  Remove one npm CLI; the version chip and usage card after each; a warm-up;
  the model sheet of OpenCode and Codex. Then with `bwrap` renamed away:
  Install refused, **Run in a terminal tab** installs into the install folder.
  Then a shell tab: `claude` still launches (shim), `which uv` no longer points
  into the install folder. Windows: Install and Update unchanged.
- Known installer behaviour to watch in the matrix: Plandex's script asks for
  `sudo` to write `/usr/local/bin` (this already fails headless). Claude's
  `install.sh` runs `claude install` (writes `$HOME/.claude*`, which is the
  install root). Installers that edit shell rc files edit the install root's,
  which is harmless.
