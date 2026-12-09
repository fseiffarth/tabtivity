# Remote runtime chat — part 2: agent tabs on the runtime's own host (step 2)

> **Status: plan only (2026-12-08, rewritten after the review of the same
> day).** Nothing is built. This is the detail for step 2 of
> `docs/remote_runtime_chat_plan.md`. It agrees with that file; a disagreement
> is a mistake in the plan, to be fixed in both. It replaces the earlier draft
> of this part, which planned the tab as a `local_agent`, and it is the
> **vLLM engine** of the host-model tab that `docs/host_models_plan.md`
> introduced. Where the two differ for this engine, this file wins and says
> so.

## Why

In a remote project the files live on the remote machine. A local agent on a
step-1 tunnel works in the mirror, and a remote-only or VM project has no
mirror at all. An agent tab that runs **on** the host, pointed at
`http://127.0.0.1:<port>` there, has agent, model and files in one place, with
no tunnel in the agent's path. It is the default placement in a remote project
(the user's decision U4).

## How remote agent tabs work today

- **Launch.** `launch_prep::prepare` resolves the tab, then
  `ssh_exec::wrap_pty_options` turns it into `ssh -tt <host> 'cd <remote_path>
  && export K=V … && exec "$SHELL" -lc '<home swap; bootstrap; exec cli
  args>''` (`remote_command_in`). The host is `ssh_exec::remote_target_of(opts)`
  (primary or a worker; an unresolvable worker falls back to the primary).
  With persistence on, the exec is wrapped in `tmux new-session -A -D -s
  <name>`.
- **Environment.** Every env var becomes an `export` on the ssh command line,
  except `TERM`/`COLORTERM` and `AGENT_AUTH_ENV`, which are dropped. Secrets
  ride ssh's `SendEnv` channel (`claude_token::REMOTE_ENV`). The exports run
  before `$SHELL -lc`, so the login profile can override them.
- **`SendEnv` is not guaranteed.** `claude_token` documents it: an sshd that
  refuses `LC_*`, or a tmux older than 3.0, drops the variable, and the tab
  then runs on the host's own Claude login. A runtime key has no such
  fallback.
- **Home and config on the host.** The remote CLI runs with the login's own
  `$HOME`, unless the host has an Agent folder (`RemoteSpec::agent_dir`), where
  `remote_agents::home_prelude` swaps `HOME`. Tabtivity writes no file on the
  host for an agent tab today.
- **No fence.** `agent_fence::decide` answers `NotApplicable { "remote host" }`.
- **Chat.** `services/remote/remote_transcript/<cli>.rs` reads transcripts
  over SFTP (`HOST_READER_AGENTS`: no vibe), relative to the login's home or
  the agent home (`remote_transcript::under`).
- **Phone.** `mobile_control::discovery::host_of_tab` lists host tabs of kind
  `agent` and `shell`; a phone launch with `host` and a local model is
  refused (`protocol.rs`).

## Decisions

1. **Tab shape: `host_models_plan.md` decision 1.** Kind `agent`, location
   the machine (`"remote"` or `host:<id>`), plus `hostModel: { driver, model,
   runtimeId }`. `local_agent` keeps meaning "runs here";
   `effectiveTabLocation` and `launch::plan_spawn` are not touched.
2. **The spawn names ids only.** `PtyOptions` gains `host_runtime:
   Option<HostRuntimeAsk { runtime_id, driver, model }>`. The backend reads
   the record and builds the command line, the address, the home and the
   wiring itself at every spawn, restore and resume. A saved `cmd`/`args` of
   such a tab is never run as written. (This replaces `host_models_plan.md`
   decision 3 for this engine: an argv cannot say which runtime is meant.)
3. **Where it may run.** Only where the tab's target key
   (`ssh_exec::remote_target_of(opts)`, the function `wrap_pty_options` uses)
   equals the record's `host`. The record may have been added through a
   project host or a global machine; only the key counts.
4. **Refused:** a container (`sandbox`), a VM project, another host (primary
   or worker), a record that is not host-bound, the assistant, the Host
   session, a login, the server daemon, vibe (no Chat reader on hosts), and a
   URL in argv.
5. **The remote owner check runs at every spawn**, restore and reattach
   included: part 1's `remote_owner::check`, with the same three refusals
   (`listener_refused`, `owner_unknown`, `not_answering`). The address the tab
   gets is the literal the check chose. An identity probe is never the guard.
6. **Its own home on the host: `host_models_plan.md` decision 4.**
   `<base>/<slug>-agent-home-local`, where `<base>` is the machine's Agent
   folder or `~/.local/share/<slug>`, through `home_prelude`. It holds no
   cloud login, and the user's own remote CLI config is never written.
7. **The wiring goes inside the `-lc` script**, after the login profile and
   the home swap, right before `exec`: it sets what the CLI needs and unsets
   what could re-aim it. Nothing of it is on the outer export line.
8. **No cloud credential and no MCP lane** (`host_models_plan.md` decision
   5): no provider key, no Claude token, no `agent_defaults::apply`, never
   `Caller::LocalModel`. **Amended for this engine:** the runtime's own key is
   the one secret that rides the spawn (decision 9).
9. **The key reaches the host over `SendEnv`**, as `LC_<APP>_RT_KEY`, and the
   script moves it into the variable the CLI's wiring names, then unsets the
   carrier. The remote argv carries only the variable's **name**. A record
   with a stored key whose carrier arrives empty stops before `exec` with a
   fixed sentence and the code `local_runtime_key_not_delivered`; it never
   starts the CLI without the key. Step 0 measures whether the user's host
   accepts the carrier (sshd `AcceptEnv`, tmux ≥ 3.0). If it does not, the
   fallback to build is a hand-over file: written by a one-shot over the
   master into a 0700 folder on a memory filesystem (`$XDG_RUNTIME_DIR`, else
   `/dev/shm`), mode 600, read and deleted by the script. It is not built
   unless the measurement asks for it.
10. **The agent on the host can read the key.** It must send it itself, it is
    not fenced, and no relay stands between it and the server. This is the
    stated limit of step 2 (the user's decision U7).
11. **v1 CLIs: OpenCode, Claude Code, Codex**, each only where step 0 found
    its route on the user's vLLM.
12. **The Models view reads the runtime through step 1's tunnel.** Listing,
    the route probe that gates Codex and Claude Code, and the context window
    are `http_local` requests over the forward. Step 2 therefore needs steps
    1a–1e, and is not offered on a Windows desktop in v1 (no forward there).
    A probe over ssh would lift that; it is a follow-up.
13. **Phone v1: list, attach and resume; no start.** A host-model tab is kind
    `agent`, so `host_of_tab` already lists it.
14. **The machine's own Ollama** (`host_models_plan.md` phases 1–6) is the
    second engine of the same tab and is built later (U2).

## Ordered steps

### 2a. Spawn decision (`services/local_runtime/host_spawn.rs`, new; `launch_prep.rs`)

- `plan(opts, record, tab_target: Option<&str>, pin_vm) -> Result<HostPlan,
  String>` (pure). Rules in order: assistant, Host session, login → refused;
  `sandbox` → `NOT_HERE`; `pin_vm` → `NOT_HERE`; no `tab_target` → `NOT_HERE`
  (a host-model tab never runs here); the record is not host-bound →
  refused; `tab_target != record.host` → `NOT_HERE`, naming both machines by
  label; vibe → `DRIVER_NOT_OFFERED`. The model-name and per-driver argv
  checks are the ones `launch::plan_spawn` runs.
- `launch_prep::prepare`: a spawn with `host_runtime` takes this path before
  the lanes. It replaces `cmd` and `args` with the line built from the driver
  table (`LOCAL_DRIVERS` rows, the runtime drivers), skips
  `agent_defaults::apply`, `agent_api_keys::inject_launch` and the Claude
  token, grants no lane, and drops whatever the renderer sent under the
  variable names the wiring sets. `ai_switch::is_ai_spawn` counts it.
- A spawn with `host_runtime` and a local target is refused; a spawn with
  both `host_runtime` and `local_runtime` is refused.
- Tests: the full table; a worker id that no longer resolves is judged as
  the primary; a planted `remote_host_id` never changes `record.host`; the
  renderer's `cmd`, `args` and wiring variables are discarded.

### 2b. Wiring on the host (`host_spawn.rs`, `src-core/.../remote_agents.rs`, `ssh_exec.rs`)

- `HostWiring { home: HomeAt, files: Vec<(rel_path, content)>, set: Vec<(k,
  v)>, unset: Vec<&'static str>, unset_prefixes: Vec<&'static str>,
  extra_args: Vec<String>, key_var: Option<&'static str> }`, built after the
  owner check from `record.remote_base(ip)`:
  - **OpenCode:** `set OPENCODE_CONFIG_CONTENT` (the `opencode_runtime_config`
    shape, with the provider's `apiKey` option read from `key_var` in the
    `{env:…}` form when the record has a key); unset
    `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`.
  - **Claude Code:** the `claude_runtime_env` pairs in `set`;
    `ANTHROPIC_AUTH_TOKEN` is the key variable's value when the record has a
    key, else `placeholder`; unset `CLAUDE_CODE_OAUTH_TOKEN`,
    `CLAUDE_CONFIG_DIR` and every `ANTHROPIC_*` it does not set. Assert that
    `claude_token::inject_remote` skips the tab.
  - **Codex:** files `.codex/config.toml` (only the `[model_providers.<id>]`
    block, from the pure builder `place_codex_runtime` uses, with `env_key`
    when the record has a key) and the catalog file; `set
    CODEX_HOME=$HOME/.codex`; unset prefixes `CODEX_`, `OPENAI_` first;
    `extra_args` for the catalog path.
- `remote_agents::agent_home_in` gains the `-local` variant
  (`host_models_plan.md`).
- `remote_agents::host_wiring_script(&HostWiring) -> String` (pure): the key
  hand-over first (`key_var` from the carrier, carrier unset, the empty-key
  stop of decision 9); each file written with `umask 077`, a planted link
  removed, `printf %s '<quoted>' > f.tmp && mv f.tmp f`; then the unsets and
  exports. All values `sh_word`-quoted. No secret value appears in it.
- `ssh_exec::remote_command_in(…, host: Option<&HostWiring>)`: the `-local`
  home prelude, then the bootstrap recipe of the **driver's** bin, then the
  wiring script, then `exec`. `wrap_pty_options` adds `SendEnv` for the
  carrier, and the tmux path gets the fixed `update-environment` slot the
  Claude token uses.
- Tests: ordering by position in the `-lc` string (home swap < bootstrap <
  wiring < `exec`), tmux and non-tmux; the wiring is not in the outer
  exports; the key's value is in no argv, only its variable name;
  `AGENT_AUTH_ENV` values from `opts.env` stay dropped; a model with `:` and
  `/` quotes into paths and TOML; the script run under `sh` against a stub
  CLI stops with the fixed sentence when a key is expected and the carrier is
  empty (`cfg(unix)`).

### 2c. Frontend: open on the host

- `src/stores/tabs/types.ts`: the `hostModel` field (round-trips; absent =
  old).
- `src/lib/agents/localTabSpec.ts`: `hostModelTabSpec(scope, hostId, driver,
  label, model, runtimeId)` → kind `agent`, the location, the remote cwd,
  `hostModel`, label `<model> · <driver>`, no `hostBoundUid`.
- `src/lib/agents/runtimeOpen.ts`, `RuntimeOpenWith.tsx` and the + menu's
  runtime group (part 1 step 1h): in a remote project with a machine whose
  `targetKey` (`src/lib/remote/machineSync.ts`) equals the runtime's host, a
  pick starts the tab **on <machine>**; when the project has a mirror, **On
  this computer** (step 1) is the second choice in the row's submenu.
  Elsewhere only step 1's entry shows. In a remote-only project the + menu's
  group is the only place local-model rows appear.
- `list_local_drivers` (`launch::row_verdict`): an `on_host` flag treats
  "installed" as the host's business (the bootstrap installs it) and
  withholds vibe with its reason.
- New error keys for `local_runtime_key_not_delivered` and the owner
  refusals; the tab's hover card and Chat header say "<model> on <machine>".
- `UntestedTag` `localRuntime.onHost` on the menu entry and the tab badge; a
  row in `src/lib/untested.ts`.
- Tests (vitest): the spec; the target-key match picks primary or worker and
  nothing on a mismatch; a project without a mirror shows no "On this
  computer"; the persistent tmux name is the one agent tabs get.

### 2d. Chat on the host (`services/remote/remote_transcript/*.rs`)

- For a tab with `hostModel`, the readers take the `-local` home
  (`under(Some(home), …)`): Claude's `projects/`, Codex's `sessions/`,
  OpenCode's db. `agent_host_move` refuses these tabs.
- Tests: the path each reader asks SFTP for, with and without an Agent
  folder.

### 2e. Restore and phone

- Restore (`terminal_service`): `hostModel` survives a load when its three
  ids pass their format checks (`rt-` id, a `LOCAL_DRIVERS` row, a valid
  model name). The line is rebuilt at spawn (decision 2), so a record rebound
  to another host refuses the old tab with `NOT_HERE`.
- Phone (`mobile_control/discovery.rs`): no new listing code. A test pins
  that the row of a host-model tab carries the machine id and the tab label
  only: no address, port, home path, command or key state. `protocol.rs`
  keeps refusing `host` + `local`.

### 2f. Docs

- `docs/context/local_runtimes.md`: "On the runtime's host (step 2)".
- `docs/host_models_plan.md`: mark the parts this step built.
- Help topic for remote runtimes; a file-map row for `host_spawn.rs`.

## Live click-through (the user; never an agent)

1. A remote project on the vLLM machine; the runtime from step 1 is added and
   has its key.
2. Models → the runtime → a model → Open with → OpenCode → **On <machine>**.
   Ask it to list and edit a project file.
   - Expected: the edit lands on the machine.
3. Open the Chat view; quit and restart Tabtivity.
   - Expected: turns appear; the tab reattaches (tmux). Kill its tmux session
     in Sessions, restore: it resumes.
4. Repeat with Claude Code (no login prompt; `/status` shows the custom base
   URL) and Codex.
5. On the machine, `ps -u $USER -o args` while a tab runs.
   - Expected: the key is in no command line.
6. Remove the stored key, open a tab.
   - Expected: the server refuses with 401 in the tab; the Models view reads
     "asks for an API key".
7. Squatter: stop the server, have a second account listen on the port, open
   a tab.
   - Expected: refused, naming that account. With nothing listening: refused
     as not answering.
8. The same runtime from a project on another machine, or from a worker that
   is not the vLLM machine.
   - Expected: refused, naming both machines.
9. Phone: the tab is listed under the machine, attaches, shows no address.

## Risks

- **The agent holds the key** and runs unfenced on a shared machine (decision
  10). A prompt-injected agent can leak the group's key; the group then
  changes it on the server.
- **Check-to-use gap.** The owner check runs at spawn. A server restarted
  during a long tmux session can lose its port to another account; the
  running agent then sends prompts and the key there. No relay closes this
  on the host. The safe server setups are in the main file.
- **`SendEnv` may be refused** by the host's sshd or lost in an old tmux
  (decision 9). The tab stops with a sentence; the fallback is planned, not
  built.
- **Profile overrides.** Mitigated by wiring inside `-lc`; a wrapper or
  alias of the user's own earlier on `PATH` can still change behaviour.
- **Project-folder config.** A project's own `opencode.json` or `.claude/`
  settings on the host are attacker-controlled and can add providers or MCP
  servers, as for every remote agent tab today.
- **Remote argv visibility.** The model name, the port and the Codex and
  OpenCode config text are readable by other users of the host through `ps`.
  Nothing secret rides there.
- **Remote CLI versions** may be older than the verified local ones; a
  wrong-version failure shows in the terminal.
- **Never live.** Every step needs the click-through.
