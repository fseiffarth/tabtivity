# Remote runtime chat — handoff

Run of 2026-12-08, from `docs/remote_runtime_chat_plan.md` (Organisation
section). One section per agent step: commits, choices, gotchas, gate status
with test counts, hot-file edits still owed, and "Flagged for user".

## Not measured

Step 0 (part 3 §A.5) was not run before the build. Open until the first live
click-through: the socket forward over a master (item 15), `SendEnv` and the
host's tmux version (items 16–17), the vLLM routes (items 4, 9).

## Step A

Landed before this run by another session: bc8b07927 (A1), 0e32263a3 (A2).

## Wave 1 (merged on `rrc/integration`)

Not run live. Each branch passed the gates its diff selected; the merged tree
gets its full gate run after wave 3.

| Step | Commits | Built |
|---|---|---|
| I1, step B | 4da18fba7 | `components/tabs/runtimeModelGroups.tsx` (+ menu groups per saved runtime, model then agent), in `NewTabMenu.tsx` **and** `TabBar.tsx`; `stores/localRuntimes.ts` `listings`/`listModels`; `AddTabMenuList` gained `onOpenMore`, `note`, group `id`/`untested` |
| I2, steps 1a + 1e | 12d16e809 | `schema/settings.rs` `LocalRuntimeHostSetting`; `local_runtime/host_bound.rs`, `runtime_key.rs`, `host_note.rs`; `http_local` tunnel dial + Bearer; process refusals |
| I3, step 1b + owner check | 7e2c7e7eb, 97a6ce40a | `port_forward.rs` socket ends and runtime rows; `local_runtime/remote_owner.rs` |
| I4, step 1c | 8f4995899 | `services/remote.rs` machine connections; commands `machine_connection_open`/`_close`, `machine_connections` |

### As built: what waves 2 and 3 code against

Read the signatures in the files; these are the points that differ from the
plan text or that two steps must agree on.

- **Record.** `RuntimeRecord.host: Option<HostBinding>` (`spec`, `target_key`,
  `remote_port`, `remote_prefix`, `remote_listener_uid`, `source`). A
  host-bound record's `base` is a placeholder (`127.0.0.1:0`, not loopback):
  nothing may dial or write it. `remote_base(ip)` gives the address on the
  host. A Machines entry wins over a project host on the same target key.
- **Seams left for the tunnel** in `host_bound.rs`: `host_target(id) ->
  Option<PathBuf>` (returns `None`) and `host_state(id) -> HostState`
  (`unsupported_os` on Windows, else `tunnel_down`). `HostInfo` has no
  `last_listing` yet.
- **Requests.** `http_local::Target.tunnel: Option<Tunnel { runtime_id,
  socket }>`; `dial` answers `local_runtime_tunnel_down` without a socket and
  never falls back to TCP. The Bearer line is read per request
  (`runtime_key::get`, blocking: keep it off async workers). A 401 on the
  listing is `local_runtime_needs_key` for a tunnel target only.
- **Key.** `runtime_key::{set, set_for, get, has, clear}`; host-bound records
  only; `remove_at` clears key and note.
- **Forward.** `port_forward::open_runtime(spec, control_path, connection,
  runtime_id, owner, remote, remote_port)` (blocking, never dials);
  `row_for_runtime(id) -> Option<RuntimeRow { socket, master_pid,
  control_path, target_key, connection, remote, remote_port }>`;
  `runtime_owners`, `close_owner`, `close_runtime`. The socket lives in
  `<control_dir>/rt` (0700, checked on reuse). The remote end is exactly
  `127.0.0.1` or `::1`. A runtime row ignores a shared connection's departure
  and goes with the master (decision 7); `RuntimeRow.connection` is stored and
  no rule reads it.
- **Owner check.** `remote_owner::check(spec, port, named_uid)` and
  `check_on(spec, control_path, port, named_uid)` → `Ok(IpAddr)` or
  `OwnerRefusal::{Refused { uid, account }, Unknown, Nobody}` with `code()`.
  It runs over `ssh_exec::host_mux_args` (the literal socket, `-F none`), not
  `run_remote_script_within`, which can open a fresh login on a dead master.
- **Machine connection.** `remote::connect_machine(pool, id, password,
  MachineDial)`, `disconnect_machine`, `is_machine_connected`,
  `connected_machine_targets`, `live_spec_for_target(pool, target_key) ->
  Option<LiveTarget { spec, control_path, conn_key }>` (project entries first;
  the caller still runs `-O check`), `machine_conn_key`, `conn_rider`,
  `runtime_names_target`. The unattended path refuses an HPC-tagged machine
  with the HPC guard sentinel: a background driver treats that as "stay off"
  and shows no "connect anyway" dialog.

### Owed by later steps

- `docs/filemap_backend.md` rows (wave 2, I5): `services/port_forward.rs`
  (runtime forwards, socket ends), `services/remote.rs` (machine map),
  `commands/remote.rs` (three commands), `commands/global_machines.rs`
  (remove/update disconnect), new rows for `local_runtime/host_bound.rs`,
  `runtime_key.rs`, `host_note.rs`, `remote_owner.rs`.
- `launch.rs` (I6): `prepare_spawn`, `write_vibe_home` and `agent_endpoint`
  write `record.base.url()`; for a host-bound record that must be the relay's
  address.
- Step 1g (I5): end a machine connection when the last runtime naming it is
  removed.
- Wave 3 frontend: `PortForwardRow` gains `runtimeId?` and an optional
  `localPort`, and a runtime row never shows in a project's Ports list; the
  Machines menu lamp, the unattended driver and its back-off.

### Flagged for user (wave 1)

- + menu: the group title is the runtime's name alone; agents that are not
  installed are listed greyed with their reason.
- A runtime tunnel outlives the deactivation of the project that opened it
  while another connection to the same machine is pooled.
- A project host without a label shows its SSH host name in the Models view.
- Removing a runtime while the keyring is locked is refused.
- macOS: a fenced agent can delete the tunnel's socket file (it cannot read
  or bind it); the control sockets have the same exposure.
- Two tests flaked under load, neither in this feature's code:
  `local_runtime::process` quit tests (a freed port taken by another test) and
  `mobile_control::host::tests::every_project_type_says_its_host_folder_and_create_verdict`
  (a random id that happens to contain `t-vm`).

## Wave 2 — I5

Branch `rrc/i5-tunnel`, one commit (see `git log`). Step 1d's `tunnel.rs`
half, step 1g, the `user_started` hook. Not run live.

### As built: what wave 3 and the host-tab step call

- **`services::local_runtime::tunnel`** (AppHandle-free; `Env` seam, `Session`
  per test): `open(record, owner, Option<&LiveTarget>) -> Result<HostState,
  String>` (blocking; `ok` = tunnel up; `Err` = ssh refused the forward or the
  record is not host-bound); `open_accepted(record, owner, &live, ip)` (after
  the caller's own owner check); `status(id)`, `host_target(id)` (both behind
  `host_bound::host_state` / `host_target`); `note_listing(id, &Result<(),
  String>)`, `after_listing(record, &listed, routes)`; `owner_gone(owner)`
  (called by `port_forward::close_for_tab`); `close(id)`; `on_removed(id)`;
  `reopen_for_target(&live, target_key)`, `reopen_after_connect(pool, key)`
  (spawned at the end of `remote::hold_connection`, so every pooled connect
  path is covered); `spawn_opens`, `open_for_spawn(pty_id, local_runtime,
  user_started, pool)`; last listing `remember_listing[_at]`,
  `last_listing[_at]`, `forget_listing_at` in `<state_dir>/runtime-listings.json`.
  `runtime_owner(id)` = `runtime:<id>`; a tab's owner is its **PTY id**
  (what `close_for_tab` releases), not `tab:<id>`.
- **`HostInfo`** gained `note?: { uid, account? }` (only with
  `listener_refused`) and `lastListing?: { models: [{ id, contextLength? }],
  routes?: { chat?, responses?, messages? } (booleans), at }` (seconds).
- **`PtyOptions.user_started`**: `#[serde(default, alias = "userStarted",
  skip_serializing)]`; the opts object is snake_case, so send
  `user_started: true`. Honoured only with the window's pool
  (`commands::terminal::pty_spawn`); the phone's sidecar passes no pool.
  `TerminalSpawnInputs.userStarted?` added (TS, not in the spawn key).
- **Commands** (`commands/remote_runtime.rs`, all `Off(DaemonLoopback)`,
  server refused first). The machine is `RuntimeMachine`:
  `{ source: "project", projectId, hostId? }` or `{ source: "machine", machineId }`.
  - `remote_runtime_hosts() -> [{ source: "project"|"machine", projectId?,
    hostId?, machineId?, label, connected, hasRuntime }]` (Machines entries
    first, one row per target key).
  - `add_remote_runtime({ kind, machine, remotePort, remotePrefix?, label?,
    remoteListenerUid? }) -> { runtime: RuntimeInfo, problem? }`.
  - `find_remote_runtime({ machine, remoteListenerUid? }) -> { found: "added",
    runtime, problem? } | { found: "other_account", uid, account? } |
    { found: "nobody" } | { found: "owner_unknown" }`; error
    `local_runtime_host_disconnected` when not connected.
  - `open_runtime_tunnel({ id }) -> { runtime, problem? }`;
    `close_runtime_tunnel({ id }) -> bool`; `set_runtime_key({ id, key }) ->
    { runtime, problem? }` (lists again only over an open tunnel);
    `clear_runtime_key({ id })`; `set_runtime_listener_uid({ id, uid|null })`
    (a change cancels the tunnel: the next open checks again).
  - `remove_local_runtime` now takes `Ctx` (payload unchanged): closes the
    tunnel, drops wanted/listing/note, and ends the Machines entry's machine
    connection when no saved runtime names that machine any more.
  - `probe_local_runtime` / `list_runtime_models` open nothing; for a
    host-bound record they record the outcome (and the listing).

### Choices

- Owner of a tab is the bare PTY id (the brief's `tab:<pty id>` would not be
  released by `close_for_tab`).
- `status` cannot read the pool (sync, no `Ctx`): with no row it answers the
  last open's refusal (`host_disconnected` included), else `tunnel_down`; a
  reconnect of the machine clears a remembered `host_disconnected`.
- Disconnect cancels the forward whatever its owners (`close_runtime`) and
  drops the wanted entry, as the brief says; running tabs then get
  `tunnel_down`.
- A machine connection is ended with the last runtime naming it whoever
  opened it: machine connections exist only to carry these tunnels
  (decision 2). A project host's pooled connection is never touched.
- One owner check in Find (`open_accepted` reuses its literal).

### Owed

- I6 / main agent: `local_runtime/launch/tests.rs` got one mechanical
  `user_started: false,` (new `PtyOptions` field); any new `PtyOptions`
  literal needs it too.
- Wave 3: set `user_started: true` in `TerminalView`'s spawn opts only from the
  new-tab funnel and a clicked restore; i18n for the states, `note`,
  `found` answers and `local_runtime_host_disconnected` /
  `local_runtime_unknown_machine` / `local_runtime_not_host_bound`; the
  first-forward confirmation naming both ends (decision 7 of part 1) is not
  built in the backend.

### Flagged for user (wave 2, I5)

- A spawn that fails after its tunnel opened keeps the tab id as an owner
  until Disconnect, removal, a later teardown of that id, or quit.
- `status`/`host_target` run one `ssh -O check` per host-bound runtime with a
  row, at each `list_local_runtimes` and each request.
- Changing the server account cancels the runtime's open tunnel.

## Wave 2 — I6

Step 1f: the relay route and the four CLIs wired to it. Branch `rrc/i6-relay`,
one commit on `rrc/integration` (`feat(remote runtime): relay route and
drivers (1f)`). Rules: `docs/context/agent_authority.md`, "The runtime route".

### As built

- `api_proxy::GrantRoute { Provider(Provider), Runtime(String) }`;
  `Grant.provider` became `Grant.route`. A provider route matches only
  `Provider(p)`; the runtime route only `Runtime(<its id>)`.
- `api_proxy::issue_runtime(runtime_id: &str, scope: &str, tab: &str, tmux: Option<&str>) -> Option<(String, String)>`
  (token, relay base); `None` when the proxy is not running here or the id is
  no runtime id. Revoked like every grant (`on_tab_gone`, tmux sweep, quit).
- `api_proxy::revoke_runtime(runtime_id: &str)`: every grant of that runtime.
- `api_proxy::runtime_base_url(runtime_id: &str) -> Option<String>`:
  `http://127.0.0.1:<port>/runtime/<id>`.
- `api_proxy::{RUNTIME_TOKEN_ENV = "LOCAL_RUNTIME_TOKEN", RUNTIME_TOKEN_CARRIER, RELAY_DOWN = "local_runtime_relay_down"}`.
  The carrier is appended to `tmux_local::SECRET_ENV` (slot 8653) and the
  variable to `agent_exec::targets()`.
- `api_proxy/runtime_route.rs`: the route (allowlist, socket client, owner
  recheck book `Rechecks` with an injected clock, `Backend` trait with the
  `Live` impl over `runtime_for`, `row_for_runtime`, `runtime_key::get`,
  `check_on`, `close_runtime`, `host_note`). New refusal codes:
  `local_runtime_relay_unauthorized`, `_relay_forbidden`,
  `_relay_not_forwarded`, `_unsupported_os`, `_owner_check` (retryable),
  `_owner_unknown`, `_not_answering`, `_relay_too_large`, `_relay_body_timeout`,
  `_relay_bad_body`, `_relay_busy`; existing ones reused (`TUNNEL_DOWN`,
  `LISTENER_REFUSED`, `NEEDS_KEY`, `UNKNOWN_RUNTIME`).
- `local_runtime::launch`: `trait Relay { fn base(&self, id) -> Result<String, String>; fn token(&self, id, scope, tab, tmux_session: Option<&str>) -> Result<String, String>; }`,
  `LiveRelay`, `NoRelay`,
  `agent_wiring(record: &RuntimeRecord, relay: &dyn Relay) -> Result<(String, bool), String>`,
  `prepare_spawn_via(opts, server, lookup, remote_project, share, capabilities, relay: &dyn Relay)`.
  `prepare_spawn_with` keeps its signature (uses `NoRelay`);
  `prepare_spawn` uses `LiveRelay`. `plan_spawn` is unchanged.
- `write_vibe_home(share, record, base_url: &str, model, tools)` (new
  `base_url`); `CodexRuntime.env_key: Option<String>`;
  `local_drivers::vibe_runtime_config(.., tools, key_env: Option<&str>)`,
  `opencode_runtime_config(.., context, key_env: Option<&str>)`,
  `local_drivers::env_name_ok(&str) -> bool`;
  `agent_home::with_codex_runtime_provider(text, id, name, base_url, env_key: Option<&str>, saved)`.
- Host-bound tab wiring: Claude `ANTHROPIC_BASE_URL=<relay>`, the token under
  `ANTHROPIC_AUTH_TOKEN`'s carrier (the placeholder removed); Codex
  `base_url = "<relay>/v1"` + `env_key = "LOCAL_RUNTIME_TOKEN"`; OpenCode
  `baseURL <relay>/v1` + `apiKey "{env:LOCAL_RUNTIME_TOKEN}"`; vibe
  `api_base <relay>/v1` + `api_key_env_var = "LOCAL_RUNTIME_TOKEN"`. The
  token rides the carrier only.

### Owed edits (files outside I6's scope)

- `docs/filemap_backend.md`, a new row: `services/api/api_proxy/runtime_route.rs` | the API proxy's relay to a runtime on a connected machine: `/runtime/<id>/…` with a runtime-bound token, exact allowlist, the forward's Unix socket only, the runtime's key added, the remote owner rechecked (60 s, after a failure).
- Runtime removal (`commands`/I5): call `api_proxy::revoke_runtime(id)`, so a
  tab started before never reaches a runtime saved later under the id (the
  route also refuses an id that is no longer a host-bound record).
- `docs/context/local_runtimes.md`: the tab wiring above, if that file
  documents per-CLI wiring for host-bound records.

### Flagged for user (I6)

- The brief's rule wins over the plan's: a spawn with no forward open is
  refused (`local_runtime_tunnel_down`) before anything is written, so a
  restored tab on a closed tunnel does not start until it is connected; the
  plan had it start and fail per request.
- tmux < 3.2 drops every carrier (`launch_prep`), so a runtime tab there gets
  `401 local_runtime_relay_unauthorized` from the relay on every request.
- Under concurrent traffic, a request arriving while another request's owner
  check runs (about once a minute, up to 8 s) gets a retryable `503
  local_runtime_owner_check` rather than waiting.
- Nobody listening on the remote port (server stopped) also closes the forward
  after a failed connection: the user connects it again after restarting the
  server.
- Not run live: no Tabtivity was started; every check is a unit test (the
  socket tests use a temporary Unix socket and a fixed owner-check backend).

## Review 1

Backend security review of `develop...rrc/integration` under `src-tauri/` and
`docs/`, on `rrc/review-1` (from `e107e9025`). Nothing was run live.

### Fixed

- `5211e88fd` **Lock order in `port_forward::open_via`.** It dropped a dead or
  replaced master's rows with `discard(registry.lock_ok().take_where(..))`:
  the registry guard lived until the end of that statement, so it was held
  while `discard` waited for `SOCKET_FILES`. `open_runtime_via` holds
  `SOCKET_FILES` and then takes the registry, so a project forward opened on a
  reconnected machine while a runtime tunnel opened (U14's reopen does exactly
  that) could stop both for good, and with them every reader of the
  process-wide registry (tab teardown, the forwarded-port locality gate, the
  Ports list). The rows are taken in a statement of their own. Test:
  `port_forward::tests::a_project_open_never_waits_for_the_socket_files_under_the_registry_lock`.
- `316ba8291` **The app's own requests sent the key without an owner
  recheck.** A listing, a probe and a tab start's reading of the model go to
  the forward's socket with `Authorization: Bearer <key>`; only the relay
  reran the remote owner check. An idle open forward was used hours after its
  last check: once the server stopped, whoever bound its port got the key the
  next time the + menu listed the runtime. `RuntimeRecord::target` now goes
  through `tunnel::checked_target` (owner check again when the last accepted
  one is older than 60 s; anything but the accepted owner at the forward's own
  end closes the forward before a dial). `host_bound::host_target` takes the
  record now. Tests: `tunnel::tests::the_apps_own_requests_recheck_an_idle_forwards_owner_and_a_refusal_closes_it`,
  `an_idle_forward_closes_when_its_owner_is_unreadable_gone_or_at_the_other_literal`,
  `a_checked_target_is_the_records_own_forward_only`.

### Confirmed, not fixed

- **A failed spawn keeps its tunnel owner** (already in I5's list).
  `launch_prep::prepare` opens the tunnel for the PTY id
  (`tunnel::open_for_spawn`) before steps that can still fail; no failure path
  releases that owner, so the forward stays until Disconnect, removal or quit,
  and the id stays in the wanted map (U14 reopens for it). Not fixed here:
  the release belongs in `launch_prep`/`commands/terminal.rs`, which the
  host-tab step is editing. Proposed: `port_forward::close_for_tab(&id)` when
  `prepare` or the spawn after it fails.
- **Removing an unreadable record leaves its machine connected.**
  `remove_local_runtime` reads the machine from `runtime_for`, which fails for
  a record that no longer validates, so a Machines entry's connection that
  only this runtime named is not ended. Low; proposed: read the saved `host`
  key from the raw entry for the "last runtime naming it" test.

### Not confirmed (needs a Mac or a live run)

- **macOS: the socket folder is in the shared `/tmp`, which the Seatbelt fence
  leaves writable.** On macOS the control dir is in practice
  `/tmp/<slug>-ssh-<uid>` (the default state dir does not fit `sun_path`). The profile
  denies connecting to and binding sockets under `/tmp` but allows file writes
  there and both in the scope's private temp dir. A fenced agent could bind a
  socket in its private temp dir and rename it onto `rt/rt-<id>.sock` (or link
  to it: the relay does not `lstat` the path): the relay and the app's listing
  would then send it the key and other tabs' prompts. The same rename, the
  other way, would move the master's `cm-…` socket to where the agent may
  connect, which is older than this feature. Proposed: add the control dir to
  the Seatbelt profiles' `hidden` paths (every builder).
- Two app instances on one state dir share `rt-<id>.sock`: the second's
  "unlink the leftover, then forward" removes the first's live socket.
- `runtime_socket_dir_in` creates a missing control dir with the default mode
  (the `rt` folder itself is `0700` and checked).
- `Zeroizing` covers the relay's own copies of the key only; `reqwest`'s
  header copy and `http_local`'s request buffer are not wiped.

### Flagged for user (review 1)

- The new recheck means the first listing more than a minute after the last
  check runs one remote owner exchange (one `ssh` over the open master, up to
  8 s), also when the + menu opens, also on an HPC-tagged machine. It runs
  only while a forward is open and never from the status poll.
- An owner check that cannot be read (an `ssh` hiccup) closes the forward for
  every tab on it, from the relay as before and now from a listing too. The
  user connects again by hand; U14 reopens only when the machine's connection
  comes back. Whether "unreadable" should refuse the one request and keep the
  forward is a decision, not changed here.
- The macOS item above: decide whether the control dir is hidden from the
  Seatbelt fence before the feature is offered on macOS.

## Wave 3 — host tabs

Branch `rrc/i4b-host-tabs`, one commit (see `git log`). Part 2 steps 2a, 2b,
2d, 2e and the phone mapping of part 1 step 1h. Backend only; step 2c (the
UI) is another agent's. Not run live.

### As built: what step 2c calls

- **Spawn payload** (`PtyOptions`, snake_case opts object):
  `host_runtime: { runtime_id: "rt-…", driver: "opencode"|"claude"|"codex",
  model: "<id>" }` (camel `hostRuntime` / `runtimeId` accepted too). Ids only:
  the backend replaces `cmd`/`args` with the driver table's line (keeping a
  valid `--session-id`/`--resume <uuid>` for Claude, `--continue` /
  `--session ses_…` for OpenCode), drops the renderer's wiring variables,
  and sets `agent: true`, `local_model: false`. Send it on a remote
  project's tab (not `local_only`, not `sandbox`), with `local_runtime`
  unset. TS: `TerminalSpawnInputs.hostRuntime?` (type only; not in
  `terminalSpawnKey` yet — 2c decides).
- **Tab record**: `kind: "agent"` + `hostModel: { driver, model, runtimeId }`
  (and the usual `cmd` = the driver id). A load keeps `hostModel` only when
  `kind` is `agent`, `cmd` equals `driver`, the driver is one of the three,
  `runtimeId` has the id shape and `model` passes `model_name_ok`; a folder
  copy or bundle never brings one. The phone lists, attaches and resumes such
  a tab like any host tab; it is not movable and never started headless.
- **Which runtime is on a project's host**: `runtime_hosts_for_project({
  projectId }) -> [{ runtimeId, hostId }]` (`hostId` `primary` or a worker
  id; by target key; `Off(DaemonLoopback)`; empty for a local or VM project).
- **Readers** (`agent_tab_transcript`, `agent_tab_model`, `agent_tab_limit`,
  `agent_tab_last_prompt`, `agent_tab_recent_prompts`,
  `claude_folder_trusted`): new optional `hostModel: true` reads below the
  `-agent-home-local` home. A spawn of this process notes its launch id too,
  so the readers find it unasked while the tab lives.
- **`HostInfo.source`** for a project host is now `{ kind: "project_host",
  projectId, hostId }` (`hostId` `primary` or the worker's id; the first
  project in list order with a host on that target), so Connect can find the
  machine by ids; `{ kind: "global_machine", id }` is unchanged.
- **Machine names**: a project host without a label is named by its
  project's name (the first project on that machine), in `HostInfo.label`,
  `machine_label()` and `remote_runtime_hosts`; never its SSH host name (only
  a nameless project leaves it). A Machines entry keeps its label, else its
  host name.
- **Refusal codes** (error prefix, English after `": "`):
  `local_runtime_server_refused`, `local_runtime_unsupported_os`,
  `local_runtime_launch_refused` (assistant, Host session, login, a URL in
  argv, with `local_runtime` too), `local_runtime_not_here` (container, VM,
  runs here, another machine — names both, not ssh-wrapped),
  `local_runtime_unknown`, `local_runtime_not_host_bound`,
  `local_runtime_driver_not_offered` / `_driver_not_wired`,
  `local_runtime_invalid_model`, `local_runtime_api_missing` (a route the
  last listing found absent), `local_runtime_host_disconnected`,
  `local_runtime_listener_refused` (names the account and uid),
  `local_runtime_owner_unknown`, `local_runtime_not_answering`. On the host
  the tab itself can stop with `local_runtime_key_not_delivered` (printed in
  the terminal).

### Choices and deviations

- `ssh_exec::remote_command_in` keeps its signature; `remote_command_with` /
  `wrap_pty_options_with` take the wiring (no churn at the other callers).
- Codex: the provider is a `-c model_providers.<id>={…}` override and the
  catalog a file in the home's `.codex` named by `-c model_catalog_json`;
  `config.toml` is never written, so Codex's own folder trust in it survives.
- The key goes into a shell variable first and into its CLI variable last,
  so the `ANTHROPIC_*` / `CODEX_*` / `OPENAI_*` clears cannot erase it; the
  carrier is unset and cleared from tmux's environments.
- `api_missing` only when the last listing says the route is absent; unknown
  lets the spawn through.
- Phone: `needs_key` maps to `refused` (a 401 is not "down").
- Review fixes in this branch: a spawn that opened its runtime's tunnel and
  then failed (in `prepare` or in the PTY spawn after it) releases the PTY id
  as owner (`launch_prep::TunnelClaim`, kept at `commit`; left alone while a
  process of that id still runs); `remove_local_runtime` reads the machine
  off the raw saved entry (`saved_target_of`, `machine_to_end`), so a record
  that no longer validates still ends its Machines entry's connection.

### Owed

- `local_runtime/launch/tests.rs`: one mechanical `host_runtime: None,`.
- Step 2c: send `host_runtime` / save `hostModel`, pass `hostModel: true` to
  the readers, i18n for the codes above.

### Flagged for user (wave 3)

- Step 0 not measured: the first live run must confirm the host's sshd
  accepts `LC_*` via `AcceptEnv` (else every keyed tab stops with
  `key_not_delivered`) and that its tmux is 3.0+ (older: the same stop).
- A locked keyring starts a keyed runtime's tab keyless: the server answers
  401.
- Owner check and the CLI's first request are seconds apart; a listener that
  swaps in between is not caught.
- Codex's `-c` provider and catalog overrides, and Claude's trust dialog in
  the fresh `-local` home (it asks once per folder), are unverified on a
  real host.

## Review 2

Second and final review, on `rrc/review-2` (from `d6f106e25`): the host tabs
(wave 3), the security gestures of the first frontend commit (`7e4ddee10`)
and the seams the merges made. Nothing was run live; the tmux behaviour below
was probed against tmux 3.6 on a private socket.

### Fixed

- `3f4e9754a` **The Local models only gate let a host tab through when its line
  was not an agent's.** `agent_privacy::gate_with` and `gate` returned early
  unless `is_agent(opts)` or `local_runtime` was set. The host step runs after
  the gate and builds the agent's line from `host_runtime` whatever `cmd` the
  payload names, so `{ cmd: "bash", agent: false, host_runtime }` was not
  judged and then started an agent. Reachable only with a payload the UI does
  not send, in a project that is both locked and remote (`check_enable`
  refuses the lock on a remote project, so only one that became remote
  afterwards; `gate_with` already has a `remote` case for it). The gate now judges
  every `host_runtime` spawn and refuses it by name before `vet`;
  `SpawnCheck::of` counts it as an agent. Test:
  `agent_privacy::tests::a_host_model_tab_is_refused_in_a_locked_project_whatever_its_line_says`.
- `ce1c1fdff` **The CLI's installer ran with the server's key in its
  environment.** The carrier is exported in the tab's `-lc` shell; the script
  took the key off it only after the home swap and the bootstrap, so on a host
  without the CLI `curl … | bash` (and what it starts) inherited the key.
  `remote_agents::host_wiring_parts` splits the script; `remote_command_with`
  runs the intake first, so a tab whose key did not arrive also stops before
  anything is installed. Tests: `ssh_exec::tests::the_key_comes_off_its_carrier_before_the_installer_can_run`,
  `nothing_started_after_the_intake_inherits_the_key` (under `sh`).
- `ae9d3632f` **A reattached host tab left the key in the tmux session's
  environment.** tmux copies an `update-environment` variable into the session
  at every attach; the script that clears it runs only when the session is
  made. After a restore or reconnect `tmux show-environment -t <session>`
  printed the key, and every later pane of the session got it. The client now
  appends `set-environment -t <session> -u <carrier>` after `new-session`.
  Test: `ssh_exec::tests::a_reattached_host_model_tab_leaves_no_key_in_the_session_environment`
  (the command's shape; the behaviour was probed by hand, create then
  reattach).

### Settled from review 1

- A failed spawn releases its tunnel owner: `launch_prep::TunnelClaim`, kept
  by `PreparedLaunch::commit`, not released while a live process of the id
  exists.
- Removing an unreadable record ends its machine's connection:
  `remove_local_runtime` reads the machine off the raw entry
  (`saved_target_of`).

### Confirmed, not fixed

- **An automatic wake keeps `userStarted`** (`src/`, the frontend agent's
  area, in progress there). `relaunchTabInScope` spreads the tab, so a tab the
  user started in this run is respawned by `wakeStoppedForInput` or
  `restartLocalTabs` with `user_started: true` and may open its runtime's
  tunnel unattended (U26: an automatic wake-up opens nothing). No prompt can
  come of it. Proposed: `relaunchTabInScope` drops the flag unless its caller
  passes it, and only the click's wake does.
- **The relay grant and the tunnel owner are taken before the spawn's
  generation.** `tunnel::open_for_spawn` (`launch_prep.rs` ~1220) and the
  relay token (`launch::prepare_spawn`, ~1231) run before
  `SpawnGeneration::begin` (~1334). A refusal in between (the session
  resolver, an unknown fence scope) leaves the grant in the map: nobody holds
  its token, the tab's next spawn reuses it, its close revokes it. Harmless as
  it stands; see the race below.

### Not confirmed

- **A late teardown of the previous spawn can revoke the new spawn's relay
  token.** Same ordering: until `begin_spawn`, a kill of the old PTY of the
  same id still counts as current (`agent_fence::on_tab_gone`), revokes the
  tab's grants and drops it as tunnel owner. A relaunch of a relay tab whose
  old teardown lands in that window would start with a dead token (the relay
  refuses it: fails closed). Whether the window is hit in practice was not
  measured. Proposed: begin the generation before the tunnel open.
- **OpenCode and Codex on the host get no proxy bypass.** Claude's wiring sets
  `NO_PROXY`/`no_proxy` to the loopback names; the other two leave the host's
  own proxy variables as its profile set them. On a host whose profile exports
  `http_proxy` without a loopback exception, a CLI that honours it would send
  the request for `127.0.0.1:<port>`, key included, to the site's proxy.
  Whether these two CLIs do was not run.
- The saved Claude token's slot (8700) is copied at every attach the same way
  as the runtime key's was; older than this feature, not probed, not changed.

### Weak tests

- `launch_prep`'s `a_failed_spawn_releases_the_tunnel_owner_it_took` swaps in
  a recording release function, so `release_tunnel_owner`'s live-process rule
  is never run; `prepare_claims_the_tunnel_right_after_opening_it` is a
  source scan.
- No test starts `prepare` with `host_runtime` end to end; the host step's
  place after the gate is held only by the gate's own test now.

### Flagged for user (review 2)

- A project folder on the host can read the key: the agent there is unfenced
  (decision 10), and a project-level CLI config or hook in that folder runs
  with the key in its environment.
- The owner check is at spawn only. A host tab runs for hours; if the server
  stops and another account binds its port, the CLI sends it the key and the
  prompts. A recheck for live host tabs would be new work.
- Proxy bypass for OpenCode and Codex on the host (above): setting `NO_PROXY`
  replaces the host's own exceptions for everything the agent runs there, as
  Claude's wiring already does. Decide which way.
- The first-forward question is remembered in the window only
  (`runtimeTunnelConfirm.ts` says so); the plan had it in the backend.
- A refused reattach (owner check) starts nothing but leaves the session that
  still runs on the host as it is.

## Landing (2026-12-11)

`develop` (52 commits ahead, at `f3501749d`) merged into `rrc/integration`
(`92086a3f7`), then the branch merged into `develop`. Nothing was run live.

- **Conflicts**: the Models view files (develop's speed test and runtime
  install cards), `AddTabMenuList.tsx` (develop's `meta` beside the group
  `id`; both sides had added a group `untested` field, one is kept),
  `TerminalView.tsx` props, `stores/localRuntimes.ts`, both file maps and the
  agents todo.
- **Where the two sides meet**: develop's speed test (`services::model_speed`)
  reaches a runtime through `RuntimeRecord::target`, so on a connected machine
  it goes over the forward with the key and the owner recheck, and fails with
  `local_runtime_tunnel_down` when no forward is open (a test opens none). Its
  queue ticket was keyed by the target's address, which for such a runtime is
  the machine's loopback port: it now queues under `runtime:<id>`
  (`queue_endpoint`). The "+" menu's tested rate (`meta`) is shown for the
  Ollama group only; runtime groups do not show one.
- **Help**: `docs/help/local-models.md` gained "A model server on another
  machine (vLLM)".
- **Gates** on the merged tree: `gates.sh --all` (brand, whitespace, lint,
  three Clippy variants, `cargo test --workspace`, the daemon's test build),
  `npm run build`, and the whole `npm test` (1409 files, 15000 tests) pass.

Still open, unchanged by the landing: step 0 ("Not measured" above), every
"Flagged for user" list, review 2's "Confirmed, not fixed" (the relay grant
taken before the spawn's generation) and "Not confirmed" items, and both
click-throughs of the plan.
