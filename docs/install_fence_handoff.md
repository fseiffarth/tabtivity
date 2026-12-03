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

## Phase 2: probes in a fence

Branch `worktree-agent-a341b24985c6bae8f` (worktree
`.claude/worktrees/agent-a341b24985c6bae8f`), on `develop` at `b09a24940`.
Nothing is pushed.

### Commits

- `273ee51a4` Install fence: every agent probe runs in a probe fence (steps 1 to 5
  of Phase 2, all of it).
- The commit that adds this section follows it.

### Built, file by file

- `services/agent/install_fence/probe.rs` (+ `probe/tests.rs`): the second mode.
  `ProbeRun { home, work, root, state_dir, user_home }` and
  `wrap_probe(cmd, &ProbeRun)`. Linux: `agent_fence::bwrap_args` with an empty
  tmpfs home, then `mask_state` with three mounts bound back after the mask
  (probe home rw, the warm-up folder rw unless the home holds it, install root
  ro), cargo credentials and local-models-only folders hidden, the toolchain
  hops of the CLI's own launcher (shebang interpreter, venv) ro, and the
  installer's seccomp/Landlock `launcher`. macOS: `sandbox_exec_profile` with
  state hidden and the three paths restored after it. Windows: passthrough.
  `carry_over` copies the original command's environment changes (sets and
  removals, which keeps `PROBE_UNSET` and `probe_env_for` working) and its
  directory onto the wrapped command. No fence on Linux/macOS: an error that
  starts with `PROBE_REFUSAL` ("Probe sandbox:"), checked by `is_refusal`.
- `install_fence.rs`: `toolchain_read_only` is now generic (home, shown dir,
  PATH, programs) with `installer_read_only` for the installer's use;
  `split_command` is `pub(crate)`; re-exports the probe items.
- `agent_fence.rs`: `SeatbeltInputs` gets `restored_ro` and `restored_rw`
  (allowed again after the hidden denials; rendered last, counted in the
  canonical-spelling, stat-only-dir and unix-socket rules). `agent_fence/tests.rs`:
  one struct literal got the two fields.
- `agent_registry.rs`: `into_probe_home` is replaced by `into_probe_fence(cmd,
  spec, cwd)` (async; `spawn_blocking` over the home preparation, the probe
  env and the wrap). `spec` is now `&'static AgentSpec`. A refusal is not
  stored in the version cache (`host_agent_version_says`).
- `commands/agents.rs`: `agent_warmup`, `agent_usage` and `agent_versions`
  use it; a refused version probe is shown on the row (`VersionReport::unread`)
  and not cached. The source scan now covers all five probes
  (`usage_version_warmup_models_and_doctor_spawns_use_the_probe_fence`).
- `model_catalog::list`, `claude_doctor::check`: same shape.
- `docs/filemap_backend.md`: rows for `install_fence`, `model_catalog`,
  `claude_doctor`.
- Phase 1 fix found on the way: `install_fence/tests.rs` spelled the app name in
  a path literal (brand-check failed on develop); now `/app/helper`.

### Choices

- Callers set program, arguments, environment and directory first, then call
  `into_probe_fence`, then set pipes and `process_group` on what comes back:
  wrapping builds a new `Command`, so anything set before is lost except what
  `carry_over` copies. (The old `into_probe_home(&mut cmd, ...)` order did not
  survive.)
- The environment is the process's, not an allowlist: decision 11 keeps the
  probe's own handling, and a probe needs its API keys and proxy settings.
  Only the filesystem view changed.
- `warmup_dir()` (`<state>/agent-cron`) is not under the probe home, so it is a
  second rw mount, as the plan said.
- The refusal text avoids "is not installed" and "unknown agent", which
  `classifyWarmupError` and the usage code read as "CLI missing". No new i18n:
  the text is the backend's English, shown raw where probe errors already are
  (version card note, usage sheet, claude API check, scheduler log). The phone
  still gets `cli_failed` for usage. No `UntestedTag` row, as there is no new UI.
- macOS: `/tmp` stays writable (as in the agent fence), the user's `$TMPDIR` is
  hidden and the probe gets `TMPDIR=<probe home>/.tmp`, created at wrap time.
- Reap with `bwrap` as the leader: `--unshare-pid` and `--die-with-parent` are in
  the argv (asserted), the seccomp launcher `exec`s, so the child pid is bwrap's
  and `kill_on_drop`, `child.kill()` and `reap_child_subtree(pid)` all hit it;
  its sandbox subtree is a host-visible descendant. Unit test:
  `reaping_from_the_leader_pid_takes_the_whole_subtree_below_it` (a plain `sh`
  leader, not a real bwrap).

### Gotchas

- Wrapping drops stdio and process-group settings, so set them after.
- `install_root` may not exist yet (a host-installed CLI); `create_dirs` makes
  it before the ro bind, which would fail on a missing source.
- The probe home's `HOME` env points inside the masked state dir; the bind
  recreates the path inside the tmpfs, so it works only because the mounts are
  re-bound after `mask_state`.

### Gates

`scripts/gates-job.sh` on the tree before the commit: brand-check, `git diff --check`,
clippy for the workspace, the daemon library and `app-serverd` (zero warnings), and
`cargo test -p tabtivity -p app-serverd` (6747 lib tests, 0 failed; 144 + 41 + 1
in the other binaries) all passed. The first run failed brand-check on the Phase 1
test file (fixed above). The daemon-build test run timed out at 1800 s inside the
job (load average ~45, a cold target dir compiling dependencies, no test had
started); rerun by hand on the same tree: `cargo test -p tabtivity
--no-default-features --lib --test server_secrets` 6538 passed, 0 failed, plus
the 1 `server_secrets` test. No frontend change, so lint, build and vitest were
skipped. New tests: 8 in `install_fence/probe/tests.rs` (6 pure, 1 reap, 1
bubblewrap integration that skipped here), and the extended source scan.

### Not verified live

- The bwrap and Seatbelt argv were never run for real from here (nested bwrap
  cannot start in an agent fence): the Linux integration test
  `a_fenced_probe_writes_its_home_and_work_reads_the_install_root_and_sees_nothing_else`
  skipped with a printed reason. Run
  `cargo test -p tabtivity --lib -- install_fence --nocapture` outside a fence
  and check that no "skipped" line is printed.
- No real CLI was probed fenced. Whether each CLI's `--version`, usage, warm-up,
  model list and `claude doctor` work with the home hidden and the state dir
  masked is untested: a CLI that reads a file outside the probe home, the
  toolchain hops and `/` shows a probe error on the version card.
- The refusal display (version card, usage sheet, API check) was not seen.

### Flagged for user

- With no usable bubblewrap or `sandbox-exec`, every probe now fails: version
  chips show the "Probe sandbox: ..." note, usage and the API check show it,
  warm-ups and model lists fail quietly. A refused version probe is not cached.
- A probe that needs a path outside `/`, the probe home, the warm-up folder, the
  install root and the toolchain allowlist (a CLI that reads `~/.config/x`) no
  longer sees it; the probe home was already the CLI's whole config, so this
  should not change answers, but it is the first thing to check.
- macOS probes get `TMPDIR` pointed at `<probe home>/.tmp` (never cleaned).

### Where Phase 3 starts

`docs/install_fence_plan.md` "Phase 3: docs": `docs/threat_model.md` rows
554/555/557 and the Ollama row, a short section in
`docs/context/agent_authority.md`, one AGENTS.md invariant line (use the
`writing-for-agents` skill), and the file-map rows (the probe rows are done).

## Phase 3: docs

Docs only; no code changed. Branch `worktree-agent-aa3ecbfa1e545c3ab`
(worktree `.claude/worktrees/agent-aa3ecbfa1e545c3ab`), on `develop` at
`5a05274f6`. Nothing is pushed. Every claim was checked against
`install_fence.rs`, `install_fence/probe.rs`, `paths.rs`, `into_probe_fence`
and `commands/agents.rs`, not copied from the plan.

### Written

- `docs/threat_model.md` (tier 4 table): the one-click installers row, the
  Update CLI / Codex prefetch row and the Check for CLI update row now say what
  is fenced (installers, updates, removals in the install root, all five
  probes), what the fence sees, the fail-closed refusal plus terminal-tab
  fallback, and what stays open; new row **Install / Upgrade Ollama**; gap 93's
  residual notes that probes are fenced on Linux/macOS. All marked not
  live-verified.
- `docs/context/agent_authority.md`: a section "Install fence and probe fence"
  (modes, mounts, env allowlist, refusal and fallback, install dirs off the host
  PATH, what stays open); two sentences that said the install dirs lead "every
  tab's PATH" and that "no fence mounts" the probe home were corrected.
- `AGENTS.md`: one invariant under "Security / data loss".
- File maps: the `agent_install.rs` row (launcher dirs on an agent's PATH only)
  and the `lib/agents/agentFence.ts` row (the install refusal sentinel). The
  rows for `install_fence.rs` + `probe.rs`, `paths.rs`, `model_catalog.rs`,
  `claude_doctor.rs`, `LocalAgentClisList` + `useLocalAgentClis` and
  `InstallError` already existed and match the code (`useLocalAgentClis.ts` is
  under `src/components/models/`, as the row says).
- `docs/install_fence_plan.md`: the status line (Phases 0-3 built, never live).

### Facts the docs state that differ from the plan's wording

- Ollama: on Linux/macOS the UI types the install script into a visible root tab
  (both Install and Upgrade); `install_ollama` (headless) is the Windows UI path
  (winget) and works on Linux only with passwordless `sudo`. The plan said
  "through `sudo` in a visible tab" for both.
- The probe fence does not clear the environment (decision 11), so the
  environment allowlist is installer mode only.

### Not verified live

Everything in the new text is a statement about code that has never run under
a real bubblewrap or Seatbelt from an agent session (see Phases 1 and 2). The
threat-model status cells say "not live-verified" for the same reason.

### Flagged for user

- Nothing in the code contradicted the plan in a way that looks like a bug.
  The open items are the ones Phases 1 and 2 already flagged: run
  `cargo test -p tabtivity --lib -- install_fence --nocapture` outside a fence
  and check for no "skipped" line; the Run in a terminal tab fallback is
  unfenced by design; `npm uninstall` of a copy outside the install root is
  unfenced; Windows has no fence.
