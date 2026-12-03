# Install fence: handoff

Working notes between the phases of `docs/install_fence_plan.md`. Each phase
adds a section. Branch `worktree-agent-a23e99059813eed3e` (worktree
`.claude/worktrees/agent-a23e99059813eed3e`), on `develop` at `286496bc5`
(Phase 0). Nothing is pushed.

## Phase 1: the install fence

### Commits

- `968a1c74d` Install fence: agent installers run in a sandbox that writes only
  their install folder (steps 1 to 5 of Phase 1, all of it).
- The commit that adds this file follows it.

### Built, file by file

Backend:

- `src-tauri/src/services/agent/install_fence.rs` (+ `install_fence/tests.rs`).
  `wrap(cmd, &InstallRun)` per OS. Linux: bubblewrap from
  `agent_fence::bwrap_args` (`home_src = None`, so a tmpfs home; the install
  root is the one rw mount), then `mask_state` (the state dir masked, the root
  re-bound after it), cargo credentials always hidden, locked projects hidden
  (`agent_privacy::mask_dirs_now`), toolchain ro binds for the programs an
  installer needs (`INSTALL_PROGRAMS`: sh, bash, curl, tar, node, npm,
  python3, pip, uv), and the seccomp/Landlock launcher
  (`launcher(...)`, keyring filter via `write_keyring_filter_in`). macOS:
  `sandbox_exec_profile` with `SeatbeltInputs` (state hidden, root allowed
  last through `own_home`, run tmp as `private_tmp`). Windows: passthrough.
  `command_env` / `install_env_allowlist` (pure, `env_clear` plus an
  allowlist), `RunTmp` (a temp dir under the root, removed by `Drop`;
  `sweep_stale` removes ones a dead app left). No fence on Linux/macOS: `Err`
  starting with `INSTALL_FENCE_UNAVAILABLE` (an `app_env!` name) plus
  `unavailable_message`.
- `agent_fence.rs`: helpers made `pub(crate)` (no copies); new
  `mask_state(.., logs: bool)` (the body of `mask_private_state`);
  `write_keyring_filter_in(dir)`.
- `agent_install.rs`: `installer_prelude(agent_id) -> String`. Only Vibe has
  one: a shell fragment that checks `uv --version` itself and runs `FRESH_UV`
  when it is missing or older than `VIBE_MIN_UV`, stopping the line when the
  fresh install fails. `installer_uv` and `probe_uv` are gone. Tested with fake
  `uv` scripts (sh only).
- `commands/agents.rs`: `into_install_home` is now `into_install_fence`,
  used by `installer_command`, `update_command` (including `agy update`) and
  `npm_uninstall_command`. `run_installer` creates the `InstallTmp` guard.
  `agent_install_path` no longer carries the shim dir. New command
  `agent_install_terminal_command(id, action: Option<String>)` (class
  `Admin`; `action = "remove"` gives the removal line): the
  `env HOME=… PATH=… sh -c '<line>'` form on Unix, the PowerShell or cmd form
  with the same variables on Windows.
- `commands/ollama.rs`, `lib.rs`, `services/command_class.rs`,
  `src/lib/transport/commandClasses.ts`: `install_vibe`,
  `install_vibe_blocking`, `vibe_install_cmd`, `vibe_install_strategy`,
  `vibe_is_installed`/`vibe_installed` and the `vibe-install-progress` event
  removed, with their rows and registrations. Vibe's launch path
  (`prepare_local_agent`) is untouched.

Frontend:

- `src/components/common/InstallError.tsx`: the failure line of an install,
  update or removal. An ordinary failure is as before. The sentinel shows the
  reason and **Run in a terminal tab** (`agent_install_terminal_command`, then
  `runInstallInTab`). Wired into `AgentsPanel` (which remembers whether the
  last run was an install or a removal) and the intro's `AgentsPage` (which
  drops its unfenced Run in terminal / Run with sudo fallbacks for this case).
- `src/components/models/LocalAgentClisList.tsx` + `useLocalAgentClis.ts`:
  one row per `list_local_drivers` entry (read with no model) plus `vibe`,
  with installed state, Install through `useAgentInstaller`, the live log and
  the failure. Replaces the Ollama panel's Vibe card, runtime row and install
  block, and the intro page's Vibe step. The runners line comes from the
  installed rows. Every driver id is a registry id (`find_spec`).
- `lib/agents/agentFence.ts`: `INSTALL_FENCE_UNAVAILABLE`,
  `installFenceRefusal`. `settingsIndex.ts`: the search entry is
  `localClis.title`. `docs/help/settings-links.md` regenerated.
- i18n (en/de/es/fr/it): `localClis.*`, `installFence.*`; `intro.models.noDrivers`
  reworded; the `ollama.vibe*`, `ollama.installVibe`, `install.vibeTabLabel`,
  `intro.models.vibeRunner` keys deleted from all five.
- `lib/untested.ts`: rows `localClis.list` and `installFence.refusal`; the
  `desktop.intro.localModelsInlineInstall` text no longer names Vibe.
- Docs: rows in `docs/filemap_backend.md` and `docs/filemap_frontend.md`.

### Choices within the fixed decisions

- The install root sits under the state dir, so on Linux the state dir is a
  tmpfs and the root is bound back after it (the plan's "bound after the
  state mask"). On macOS the whole state dir is denied and the root allowed
  last. The per-run tmp lives under the root, so on macOS `/tmp` is not
  writable for an installer.
- `into_install_fence` sets stdin to null on the wrapped command (wrapping
  drops the original `Command`'s stdin setting).
- `npm_uninstall_command` is fenced only for a copy in the install home
  (`tmp = Some`); a global copy elsewhere is removed as before, since it is
  not Tabtivity's tree.
- The seatbelt profile test and the pure argv tests live in
  `install_fence/tests.rs`, not next to `agent_fence/seatbelt_tests.rs`.
- The list reads `list_agents` for installed state; a registry id it does not
  know has no row (none is missing today).
- The source scan has two tests in `commands/agents.rs`: every builder wraps
  in `into_install_fence` and `run_installer` spawns only a builder's
  command; no other `commands/` module (Ollama excepted) names an installer
  script.

### Gotchas

- `PathLookup` remembers a path it saw missing: a test that creates a file
  after a first lookup needs a fresh `PathLookup`.
- The Linux integration tests (`a_fenced_installer_writes_its_home_and_its_tmp_and_nothing_else`,
  `a_fenced_installer_sees_only_the_allowlisted_environment`) skip with a
  printed reason when bubblewrap cannot start, which is the case inside an
  agent's own fence. They skipped here: see "Not verified live".
- `/var/tmp` is used for the integration test dirs because the fence's
  `/tmp` is a tmpfs.
- Tests that stub `invoke` to answer nothing hand the list `null`; the hook
  treats a non-array as empty.

### Gates

`scripts/gates-job.sh` full pass on the committed tree (all selected gates):
brand-check, `git diff --check`, `npm run lint` (errors only), `npm run build`,
vitest, `cargo test -p tabtivity -p app-serverd` (6739 tests, 0 failed),
clippy for the workspace, the daemon library and `app-serverd`, and the daemon
build's test run (`--no-default-features --lib --test server_secrets`). The
first run found 13 vitest failures (the list hook given `null`, and the
settings-links doc) and one Rust test failure (a stale `PathLookup`); all fixed
and the full run repeated green. Vitest ran `--changed`; the last full vitest
count was 10309 tests. `npm run backend:stale` reports the open window is
behind the tree, as expected: nothing was restarted.

### Not verified live

- The bubblewrap and Seatbelt argv were never run for real from an agent
  session: nested bubblewrap cannot start here, so both Linux integration
  tests skipped. Run them once outside a fence:
  `cargo test -p tabtivity --lib -- install_fence --nocapture` and check for
  no "skipped" line. macOS and Windows were not run at all (the profile is
  only string-tested).
- No real vendor installer was run. Whether each installer (Claude, Codex,
  Antigravity, Vibe's uv, npm ones, Cursor) finishes inside the fence, with the
  toolchain binds and the env allowlist, is untested. The first live install
  of each CLI is the check.
- The UI (list, refusal, terminal-tab button) was not clicked through.

### Flagged for user

- Run the two Linux integration tests outside a fence (above) before relying
  on the Linux fence; an installer that needs a program not in
  `INSTALL_PROGRAMS` will fail with a "not found" inside the fence.
- With no usable bubblewrap or sandbox-exec, install, update and remove are
  refused until the user clicks Run in a terminal tab, which runs unfenced with
  the user's own rights. That is the plan's decision, but it is a visible
  behaviour change on any machine where the fence cannot start.
- macOS: the run tmp is under the install root, so an installer that insists on
  a writable `/tmp` fails there.
- `npm uninstall` of a CLI outside the install home still runs unfenced.
- The Windows install path is unchanged (no fence); Windows tests were adapted
  to pass the new `InstallTmp` and compile-checked only on Linux.

### Where Phase 2 starts

`docs/install_fence_plan.md` Phase 2 (probes in a fence). The fence builder to
reuse is `install_fence::wrap` / `bwrap_argv` and `agent_fence::mask_state`.
