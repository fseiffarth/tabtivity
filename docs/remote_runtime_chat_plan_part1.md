# A model on a connected machine, used from this computer (step 1: tunnelled runtime) — Plan

> **Status: plan only (2026-12-08, rewritten after the review of the same
> day).** Nothing is built. This is the detail for steps A and 1 of
> `docs/remote_runtime_chat_plan.md`. It agrees with that file; a disagreement
> is a mistake in the plan, to be fixed in both. Code facts come from `develop`
> at 66ba00e4f. Step 2 is `…_part2.md`; adapters, UI, threats and the
> measurement list are `…_part3.md`.

## What the survey found

- **Masters are per SSH target, not per project.** The socket is `cm-%C`
  (`ssh_exec::control_dir`), shared by every project, worker and remote tab on
  the same `user@host:port`. The pool is keyed `(project, host)`
  (`remote::conn_key`). With `ControlMaster=auto` and `ControlPersist` the
  master is a separate background process; the pooled `ssh` child is only its
  first channel (`remote::teardown_pooled`).
- **A forward lives in the master.** `port_forward` runs `ssh -O forward -L`,
  so the master binds the local end. `OpenRequest` and the Ports confirmation
  are keyed by project; a runtime is keyed by machine.
- **Global machines have no master.** `ssh_connect` uses `ControlMaster=no`
  (`ssh_common::control_reuse_opts`). A green Machines lamp means the machine
  authenticates. Step 1c adds a connection for them.
- **A project keeps its connection while it is active.**
  `stores/projects.ts` `dropRemotePool` runs on deactivate, stop, remove,
  disconnect and logout, never on a plain switch: a project that is active but
  not on screen keeps its pooled entry. `teardown_pooled` then calls
  `port_forward::close_for_master`, which cancels **every** forward on the
  socket, including those of another project that still pools the same
  machine (bug B2).
- **The ssh master passes the loopback owner gate.** It runs as this uid,
  unfenced, so `loopback_owner::judge` gives `Placement::Here`. The gate sees
  ssh's own listener and nothing about who listens at the remote end.
- **That acceptance is a hole today (bug B1).** `pick_local_port` prefers the
  remote's port number. A Ports forward of a remote `11434` binds local `11434`
  when this machine's Ollama is down. `ollama_client::locality_at` and
  `owner_gate` then read the **remote** `/api/tags` as local. Read from the
  code, not reproduced live.
- **Which tabs use a tunnel.** `effectiveTabLocation` pins every `local_agent`
  tab to `"local"`, and `launch::plan_spawn` refuses a runtime tab that would
  run on a host or in a container. A tunnel serves tabs in local projects, the
  root console, boxes and a plain Remote project's mirror.
- **Locked projects already refuse every runtime tab**
  (`agent_privacy::gate_with`). `openai_compat` is never `Locality::Local`.
- **A runtime record needs `base_url`** (`schema::settings::LocalRuntimeSetting`,
  a required string). An entry without it is kept as written, listed as
  invalid and never dialled.
- **`services::api_proxy` already relays with a per-tab token**: 256-bit
  tokens bound to scope, tab and tmux session, a path allowlist, streamed
  answers, the port of the last run bound again. Its custom-endpoint route is
  metered and Chat Completions only.

## Decisions

1. **A host-bound runtime is a `local_runtimes` record with no `base_url`.**
   Its fields: `id`, `kind`, `label`, `host` (the target key,
   `ssh_common::target_key`, `user@host:port`), `remote_port`, optional
   `remote_prefix` and optional `remote_listener_uid`. There is no local
   address to store: agents hold the relay's address (decision 8) and the app
   dials the forward's socket (decision 4). An older build lists such a record
   as invalid and never dials it.
2. **The host is a configured machine**: a project host in `projects.json`
   (`remote::ssh_addresses_of`) or a global machine in `global_machines.json`
   (`commands::global_machines::load_all`), matched by target key. A record
   naming anything else is invalid and never used. Both stores live in the
   masked state dir.
3. **A global machine gets a machine connection** (the user's decisions U6
   and U8): a pooled connection that belongs to no project. It opens on a
   click, and by itself only for an entry whose `auto_connect` is on, never
   prompting. Rules in step 1c. A project host uses the project's own pooled
   entry, as today.
4. **The forward's local end is a Unix socket**, `rt-<id>.sock` in a new
   0700 folder beside the control sockets (`ssh_exec::control_dir()`). No
   local TCP port exists, so nothing is pinned, nothing can be squatted from
   another account or from a fence, and no port leaks into the Ollama locality
   gates. The folder is never mounted into a fence. If step 0 shows that
   `ssh -O forward` refuses a socket path, the fallback is a TCP port picked
   per open (never the remote's number, never Ollama's) guarded by
   `loopback_owner::check_held_only_by(port, master_pid)` on every connect;
   nothing else in this plan changes.
5. **A forward opens only on a gesture.** The gestures: Add, Probe, Connect
   tunnel, and a tab start the user clicked (the + menu and "Open with"
   included). Never at launch, on a poll, when a menu opens, or from the
   phone. A tab restored by the launch-time restore pass is **not** a
   gesture: it spawns, its requests get the relay's `tunnel_down` answer, and
   the status chip offers Connect tunnel. The spawn request carries
   `user_started: true` only from the new-tab funnel and from a restore the
   user clicked; absent means no.
   **One exception (U14): a tunnel that was open in this app session comes
   back with its connection.** When the machine's connection returns (a
   click or a silent reconnect) and the forward's owners are still alive,
   `tunnel.rs` reopens it after the owner check, without asking again. At
   launch no forward was open in this session, so nothing opens.
6. **The forward never dials or prompts.** It needs a live connection to the
   machine (a project's pooled entry or the machine connection) and a master
   that answers `-O check`, and goes through `port_forward::open_via`
   (`-F none`, `ControlMaster=no`, `ProxyCommand=false`). Connecting the
   machine is a separate gesture, the normal connect flow.
7. **Owners and lifetime.** The runtime's agent tabs (PTY ids) own the
   forward, plus `runtime:<id>`, which Add, Probe and Connect tunnel take and
   which is released by **Disconnect** on the runtime's status line, by
   removing the runtime, or at quit. The forward ends with its last owner,
   when the last connection to its machine goes, when the master dies or is
   replaced, or at quit. The first forward of a runtime asks once through the
   `port_forward` confirmation, naming both ends; the answer is remembered for
   the app session only, in the backend.
8. **Agents reach the model only through a relay.** A new runtime route in
   `services::api_proxy` takes a per-tab token, adds the key, and forwards to
   the forward's socket. Tabs never see the key or the socket. With no forward
   the relay answers `local_runtime_tunnel_down`; it never falls back to
   another address.
9. **Owner gates.**
   - *There:* `local_runtime/remote_owner.rs` (step 1d) reads who listens on
     the remote port and judges it with `loopback_owner::pick_in` under a
     remote policy (own uid, root, system uids, `remote_listener_uid`).
     Refused → `listener_refused`; unreadable → `owner_unknown` (U3);
     **nobody listening → `not_answering`, and no forward opens** (unlike a
     local runtime, a down server on a shared machine is the squatter's
     chance). It runs before the forward opens, at every Probe, at every
     spawn, and from the relay (decision 10).
   - *Here:* the socket folder is private and holds only what the registry's
     master bound; the app dials a socket only while its registry row exists
     and the master answers.
10. **The relay rechecks the remote owner.** It reruns the check before
    forwarding a request when the previous upstream connect failed or ended
    without a status line, and when the last check is older than 60 s. A
    refusal cancels the forward and sets `listener_refused`. This is work per
    request, not a poll: an idle runtime runs nothing.
11. **The locality gates refuse a forwarded listener** (bug B1's fix).
    `ollama_client::owner_gate`, `locality_at` and `agent_privacy` refuse a
    loopback port the `port_forward` registry holds, on every OS; on Linux
    they also refuse a listener whose holder is an `ssh` executable, which
    covers the user's own `ssh -L 11434:…`. The second half is a denylist:
    another forwarder (`socat`, an IDE's port forward) is not caught.
12. **The API key lives in the OS keychain only** (`remote_credentials`'
    service, account `runtime-key:<rt-id>`), never in `settings.json`, argv,
    an env file, a log, the renderer or the phone; deleted with the record.
    Keys exist for host-bound records only.
13. **The remote end is the machine's own loopback** (U5). A compute node
    behind a login host is not in v1; `normalize_remote_host` is restricted to
    the literal the owner check chose (`127.0.0.1` or `::1`).
14. **Never local.** A host-bound runtime answers
    `NotLocal("other_machine")`; Local models only keeps refusing it.
15. **No process control.** `local_runtime::process` and `install` refuse a
    host-bound record.
16. **Desktop window only.** The new commands are `Off(DaemonLoopback)`. The
    phone sees id, name, kind and state codes.

## Step A — the two bugs (landed 2026-12-08)

> **Landed** as bc8b07927 (A1) and 0e32263a3 (A2), by another session, from
> the earlier draft of this plan. As built, and what later steps build on:
> `loopback_owner::Refusal::Forwarded` and `Placement::Forwarded` (a listener
> held by an `ssh` process, `held_by_ssh`); `port_forward::is_forward_local_port`;
> `pick_local_port` never takes Ollama's port; forward owners record the
> `(project, host)` connection they came in through, and
> `remote::teardown_pooled` calls `port_forward::close_for_connection` when
> another pooled connection still rides the master (`close_for_master`
> otherwise). The two subsections below are the plan as it was written;
> where they name a different function, the code wins.

### A1. Forwarded listeners are not local (`loopback_owner.rs`, `ollama_client.rs`, `agent_privacy.rs`, `port_forward.rs`)

- `port_forward::is_forward_local_port(port) -> bool` over the registry.
- `ollama_client::owner_gate`, and with it `locality_at` and every Ollama
  locality verdict, refuses a port for which it is true: a new
  `Refusal::Forwarded` with its own `describe` wording.
- On Linux it also refuses a listener whose holders include an executable
  with file stem `ssh`: a pure `held_by_ssh(holders)` over `proc::Held.exe`.
- Ollama listings in the UI are unaffected; only locality and agent wiring
  refuse.
- Tests (pure): the gate refuses a registry port and an ssh holder; `Fenced`
  and the existing `judge` tables are unchanged.

### A2. A teardown keeps other projects' forwards (`port_forward.rs`, `remote.rs`)

- `close_for_master(path, project_id, socket_still_pooled)`. When another
  pool entry still rides the socket, only the departing project's rows are
  cancelled; otherwise everything on the socket goes, as today.
- `remote::disconnect_host`, `disconnect_project` and `disconnect_all` compute
  `shares_socket(entries, path)` (pure) and pass it through `teardown_pooled`.
- The `RunEvent::Exit` order is unchanged: `port_forward::close_all` runs
  before `remote::disconnect_all`; its test stays.
- Tests, through the `Mux` seam: a scoped close keeps another project's rows;
  the last entry on a socket takes everything; `other_master` drops the row.

## Step B — saved runtimes in the + menu (needs nothing of the tunnel)

Today the desktop + menu's local group lists Ollama models only; a saved
runtime (LM Studio, llama.cpp, Lemonade, an OpenAI-compatible address) is
started from the Models view's "Open with" and the header's Models dropdown.
The phone's + sheet already lists runtime groups (`RuntimeGroups`). The user's
decision U16 puts them in the desktop + menu too. This step covers runtimes
on this computer; step 1h feeds the same groups with host-bound runtimes.

- `components/tabs/runtimeModelGroups.tsx`, a sibling of `localModelGroup`,
  built with the shared menu frames (`add-menu` skill): one group per saved
  runtime, titled with the runtime's name. Its rows are model × agent, with
  the verdicts of `list_local_drivers` and their reasons, as "Open with"
  shows them. A pick goes through `lib/agents/runtimeOpen.ts`
  `openModelOnRuntime`, the funnel "Open with" uses; no second launch path.
- **Where the list comes from.** Runtimes from `useLocalRuntimesStore`. The
  models of a runtime on this computer are listed when the menu opens (a
  loopback request through the owner gate, like the header dropdown's
  refresh) and kept in the store for the session, so the menu paints at once
  and fills in. A runtime that does not answer shows one row, "Not running",
  that opens its tab in the Models view.
- **Where the groups show:** wherever a runtime tab may start in the scope.
  Not in a Local models only project (`agent_privacy::gate_with` refuses
  every runtime tab), not in a remote-only or VM project (no tab runs here;
  step 2 adds host-bound groups there).
- Long lists are capped as the Ollama group caps them, with a door to the
  Models view.
- i18n keys under `localRuntime.newTab.*`; `UntestedTag`
  `localRuntime.newTab` on the group title, with a row in
  `src/lib/untested.ts`.
- Tests (vitest): one group per runtime; a pick calls `openModelOnRuntime`
  with the runtime id and model; a blocked agent row carries its reason; no
  group in a Local models only, remote-only or VM project; a runtime that
  does not answer shows the one row.

## Step 0 — measure (no code)

Part 3 §A.5 holds the list. It must be finished before step 1a starts: its
answers decide the socket forward (decision 4), which CLIs are offered, and
how the key reaches a host tab.

## Step 1a — record shape (`schema/settings.rs`, `local_runtime/mod.rs`)

- A host-bound entry parses as its own typed shape, tried when `base_url` is
  absent: `{ id, kind, label?, host, remote_port, remote_prefix?,
  remote_listener_uid?, …extra }`. An entry with both `base_url` and `host`
  is invalid.
- `RuntimeRecord` gains `host: Option<HostBinding { spec: RemoteSpec,
  target_key, remote_port, remote_prefix, remote_listener_uid, source:
  ProjectHost | GlobalMachine(id) }>`. The spec is resolved at read from the
  configured machine whose target key matches (decision 2); a pure form takes
  the two address lists.
- `validate_record` for a host-bound record: `kind` is `openai_compat` (v1),
  `remote_port` is not 0, `remote_prefix` passes the existing prefix rule,
  `host` passes `validate_arg`.
- `add_at` duplicate rule: the same `kind`, `host` and `remote_port`.
- `RuntimeInfo` gains `host: Option<HostInfo { label, remote_port, state,
  has_key, source }>`; `remote` is `true` for a host-bound record. `state` is
  one of the codes in the table below. The label is the machine's display
  label, never the SSH host name.
- `RuntimeRecord::remote_base(ip) -> BaseUrl`: the loopback literal,
  `remote_port` and the prefix, for step 2.

| `state` | Meaning |
|---|---|
| `unsupported_os` | This desktop cannot forward (Windows) |
| `host_disconnected` | No live connection to the machine |
| `tunnel_down` | Connected, no forward |
| `listener_refused` | Another account holds the remote port |
| `owner_unknown` | The remote port's owner cannot be read |
| `not_answering` | Nothing listens on the remote port, or it does not answer |
| `needs_key` | The server answered 401 |
| `ok` | Listed |

Tests (pure, cross-OS): round-trip with and without the fields; an older
parser's view (no `base_url` → invalid, kept as written); the validation
table; an unconfigured target; duplicate detection.

## Step 1b — forward registry (`services/port_forward.rs`)

- `Forward.local` becomes `LocalEnd::Port(u16) | LocalEnd::Socket(PathBuf)`;
  `forward_spec` and `cancel_args` render either. A socket path is built by
  the backend only, must be absolute, hold no `:`, and fit `sun_path` (104
  bytes, the macOS limit), else the open refuses.
- `Forward.scope` is `Project | Runtime(id)`. A runtime row is keyed by
  machine and runtime id; it never joins a Ports-list forward of the same
  remote port. The Ports list names it after the runtime and shows no local
  port.
- `OpenRequest` gains `local: LocalWish::Pick | LocalWish::Socket(PathBuf)`
  and a scope. A socket open has no retry on another port. A leftover socket
  file with no live row is unlinked before the open; the file is unlinked
  after a cancel.
- New: `close_owner(owner)`, `row_for_runtime(id) -> Option<(LocalEnd,
  master_pid, control_path)>`.
- Tests, through the `Mux` seam: the argv of a socket forward and its cancel;
  a runtime row does not join a project row; it survives one project's
  teardown while the socket is still pooled (A2); a leftover file is
  unlinked; `other_master` drops the row; the Exit-order source scan is
  unchanged.

## Step 1c — machine connection for global machines (`services/remote.rs`, `commands/remote.rs`)

- `RemotePoolState` gains a second map, `machines`, keyed by the global
  machine's id, holding the same `PooledRemote` (opened with
  `sftp::open_pooled_session`, so it is the same master and the same
  teardown). Project-keyed readers never see it.
- `remote::connect_machine(pool, machine_id, password)` resolves the address
  with `global_machines::find_by_id`, never from the caller. It is a click
  only: it takes `user_dial`, so an HPC-tagged machine is allowed, and the
  entry holds the standing dial authorization like a project entry. A saved
  password is read from the keychain as `connect_host` does.
- **Unattended only for `auto_connect` entries (U8).** An entry with
  `auto_connect: true` that a host-bound runtime names is connected once at
  launch and again after a drop, with the eligibility bar and back-off the
  project reconnect uses (`lib/remote/remoteAutoReconnect.ts`,
  `stores/projects.ts` `autoConnectPrimary`), driven from
  `stores/remote/globalMachines.ts`. That path carries no `user_dial`:
  `authorize_dial` refuses an HPC-tagged machine, which therefore stays
  click-only. It uses key or agent auth or a saved password, in BatchMode; it
  never raises a password, passphrase or VPN prompt, and a failure leaves
  `host_disconnected` without a dialog. Every other entry connects on a click
  only. Nothing connects from the phone.
- **Lifetime:** from the click until **Disconnect**, until the last runtime
  naming the machine is removed, until the machine leaves the registry, or
  quit (`disconnect_all` drains both maps). The header's Machines list shows
  "connected for <runtime name>".
- `remote::live_spec_for_target(pool, target_key) -> Option<RemoteSpec>`
  looks in both maps and reaps dead entries as `connected_targets` does.
  `shares_socket` (A2) counts machine entries.
- Commands `machine_connection_open(machineId, password)` and
  `machine_connection_close(machineId)`: desktop only, `Off(DaemonLoopback)`.
- Windows: refused, as every forward is.
- Tests: the address comes from the registry, not the caller; an unknown id
  is refused before ssh; the unattended path is taken only for an
  `auto_connect` entry a runtime names, is refused for an HPC-tagged machine
  and never passes a password it was not given from the keychain; a source
  scan that no mobile path calls `connect_machine`; teardown releases the
  dial authorization; quit drains the map.

## Step 1d — owner gate there, and the tunnel (`local_runtime/remote_owner.rs`, `local_runtime/tunnel.rs`; both new, AppHandle-free)

**`remote_owner.rs`** (shared with step 2):

- `PROBE_SCRIPT`, a constant: `id -u`; the `LISTEN` rows of
  `/proc/net/tcp{,6}` **filtered on the remote** to the one port; the
  `UID_MIN`/`SYS_UID_MAX` lines of `/etc/login.defs`; and `id -nu <uid>` for
  each listener uid found. Nothing else of the table leaves the host.
- `parse_probe(out) -> Result<RemoteTables, Unreadable>` (pure).
- `judge(tables, port, named_uid) -> Pick`: `loopback_owner::pick_in` over
  `[127.0.0.1, ::1]` with `Policy { own_uid: remote uid, named_uid,
  system_max, server: false }` and placement `Here`.
- `check(spec, record) -> Result<IpAddr, OwnerRefusal>` over
  `ssh_exec::run_remote_script_within` (BatchMode, master reuse, never
  prompts), about 8 s. `OwnerRefusal` is `Refused { uid, account }`,
  `Unknown` or `Nobody`.
- Tests (pure, cross-OS fixtures): own uid passes; another uid is refused
  with its account name; a named uid and a system uid pass; a squatter on
  `[::1]:P` beside the server on `127.0.0.1:P` picks `127.0.0.1`; a squatter
  on both refuses; nothing listening → `Nobody`; missing sections or a
  macOS-style answer → `Unknown`.

**`tunnel.rs`:**

- `open(id, owner, live_spec) -> Result<HostState, String>`, blocking. In
  order: `!port_forward::SUPPORTED` → `unsupported_os`; `live_spec` is `None`
  → `host_disconnected`; `remote_owner::check` (decision 9);
  `resolve_control_path`; `port_forward::open_via` with the socket path, the
  remote end `<picked literal>:<remote_port>` and the runtime scope.
- `status(id)` reads the registry row and `master_alive`. It spawns nothing
  beyond `-O check`.
- `wanted`: the forwards of this app session and their living owners, kept
  when a dead master takes the registry row. `reopen_for_target(target_key,
  live_spec)` runs after `remote::connect_host` and `connect_machine`
  succeed: for each wanted runtime on that machine with an owner left, the
  owner check, then `open` (U14). Disconnect, runtime removal and the last
  owner's end clear the entry. It is empty at launch.
- **Last listing.** A successful listing of a host-bound runtime (model ids,
  windows, routes, time) is kept in `<state_dir>/runtime-listings.json`
  (`patch_json`, removed with the record) and served as
  `HostInfo.last_listing`. The + menu reads it (step 1h); nothing is dialled
  to show it.
- `runtime_for` integration: for a host-bound record `RuntimeRecord::target()`
  is `Target::Socket(path)` from the registry row. With no row every request
  answers `local_runtime_tunnel_down` before connecting.
- `http_local` gains the socket dial (`std::os::unix::net::UnixStream`,
  `cfg(unix)`); its owner gate for a socket target is "a registry row exists
  and its master answers".
- `process.rs`: `start`, `install`, `update` and `installed_version` refuse a
  host-bound record (`local_runtime_remote_no_process`).
- Tests (pure): `open` over fakes for each state; `runtime_for` with no row;
  the process refusals; a request over a socket pair; `reopen_for_target`
  reopens only a wanted forward with a living owner, runs the owner check
  first and does nothing at launch; the last listing round-trips and goes
  with the record.

## Step 1e — the key (`services/remote_credentials.rs`, `http_local.rs`, commands)

- `runtime_key::{set, get, clear}(id)` over the keychain account
  `runtime-key:<rt-id>`. The value is never returned to the renderer;
  `HostInfo.has_key` says whether one is stored.
- `http_local` sends `Authorization: Bearer` for a host-bound record, read
  per request (off the async workers: Secret Service can block).
- A 401 from the listing maps to `needs_key`, not `bad_response`.
- `remove_local_runtime` clears the key.
- Tests: the header is sent only for a host-bound record; a 401 maps to
  `needs_key`; removal clears the account; a source scan that the key never
  reaches a log, a `RuntimeInfo` or an error string.

## Step 1f — the relay (`services/api_proxy.rs`, `local_runtime/launch.rs`)

**The route.** `http://127.0.0.1:<proxy port>/runtime/<rt-id>/…`:

- a grant bound to the runtime id, scope and tab, issued as `issue` does
  today, revoked with the tab or its tmux session;
- the token is taken off `Authorization` or `x-api-key`; both are removed
  before forwarding, and `Authorization: Bearer <key>` is added when a key is
  stored;
- paths: `GET /v1/models`, `POST /v1/chat/completions`, `/v1/responses`,
  `/v1/messages`, `/v1/messages/count_tokens`, each only if step 0 found it;
  no query is forwarded; the body bound and socket limits are the proxy's;
- unmetered: no budget, no `NoUsage` refusal; answers stream chunk by chunk
  through the existing `relay`;
- upstream: the socket of `port_forward::row_for_runtime(id)`
  (`reqwest::ClientBuilder::unix_socket`; check that the pinned 0.13 carries
  it, else a small hyper client over `tokio::net::UnixStream`). No row →
  `503` with `local_runtime_tunnel_down`;
- the owner recheck of decision 10.

**The drivers** (`launch::saved_endpoint` and the four wirings). For a
host-bound record the endpoint is the relay's address, and the token rides
the C1 carrier (`agent_exec`), never an argv or a config file:

| CLI | Address | Token |
|---|---|---|
| Claude Code | `ANTHROPIC_BASE_URL` | `ANTHROPIC_AUTH_TOKEN` (replaces `placeholder`) |
| Codex | `[model_providers.<id>] base_url` | `env_key` naming the carrier variable |
| OpenCode | provider `baseURL` | the provider's `apiKey` option, read from the carrier variable (`{env:…}` form) |
| vibe | its base URL setting | its key variable |

`plan_spawn` is unchanged: a host-bound record is a runtime that runs here.
A spawn with `user_started` calls `tunnel::open` with the PTY id as owner
before `prepare_spawn`; without it the spawn opens nothing (decision 5). The
PTY teardown's `close_for_tab` releases the owner.

Tests: the token never appears in argv or a written config; each driver's
wiring names the relay; a request without a row gets `tunnel_down`; a
refused recheck cancels the forward; the path allowlist; a stream passes
through unbuffered; a source scan that the launch-restore pass never sets
`user_started`.

## Step 1g — commands (`commands/local_runtime.rs`, `services/command_class.rs`)

- `remote_runtime_hosts(ctx) -> Vec<{ source, project_id?, host_id?,
  machine_id?, label, connected }>`: project hosts and global machines,
  deduplicated by target key.
- `add_remote_runtime(ctx, kind, source ids, remote_port, remote_prefix,
  label, remote_listener_uid)`: resolves the target in the backend, writes
  the record with `patch_json`, then opens with owner `runtime:<id>` and
  probes. The record is saved even when the open fails, so the status says
  why.
- `find_remote_runtime(ctx, source ids)` (the + menu's "Find models on
  <machine>", U17): for a connected machine only. It runs
  `remote_owner::check` for the one preset port, vLLM's `8000`, on the
  machine's loopback: one exchange, one port, on a click — not a scan. An
  accepted owner → the steps of `add_remote_runtime` (`openai_compat`, port
  8000). Another account → nothing is saved; the answer names the account so
  the dialog can offer "Use this account's server", which calls again with
  its uid. Nobody listening or an unreadable owner → nothing is saved and the
  answer says so. No HTTP request is sent before the owner is accepted.
- `open_runtime_tunnel(ctx, id)` (Connect tunnel, Probe),
  `close_runtime_tunnel(ctx, id)` (Disconnect),
  `set_runtime_key(ctx, id, key)`, `clear_runtime_key(ctx, id)`,
  `set_runtime_listener_uid(ctx, id, uid)`.
- `probe_local_runtime` and `list_runtime_models` stay `Core` and open
  nothing: with no row they answer `tunnel_down`.
- Each new command: `#[cfg_attr(feature = "desktop", tauri::command)]`, takes
  `Ctx`, `async` over a `*_blocking` body, classed `Off(DaemonLoopback)`;
  regenerate `commandClasses.ts`. No `MODEL_ARG` rows.
- Tests: signature scans (no `spec`, `bind`, `control`, `path` or
  `AppHandle`); reserved and unknown ids are refused before ssh; the classes;
  `find_remote_runtime` over fakes saves a record only for an accepted owner,
  never takes a port from the caller, and refuses a machine that is not
  connected.

## Step 1h — frontend (shape in part 3 §B)

- `AddRuntimeDialog.tsx`: the "Where" switch, the machine list with Connect
  for a machine that is not connected, presets, port, the optional server
  account, the key field, the disclosure line.
- `RuntimePanel.tsx` / `RuntimeManage.tsx`: one status line per `state`, with
  Connect…, Connect tunnel, Disconnect, the key field for `needs_key`, and
  for `listener_refused` the account's name with "Use this account's server".
  Install, start, stop and update are hidden.
- **The + menu** (step B's `runtimeModelGroups`; U15): the same groups, fed
  with host-bound runtimes. One group per host-bound runtime that has listed
  at least once, titled "<runtime name> · <machine>", built from
  `HostInfo.last_listing`, never from a request: opening the menu dials
  nothing for it. Picking a row is the gesture: it opens the tunnel if
  needed, checks that the model is still listed, and starts the tab. A
  runtime that never listed is not in the menu. A Local models only project
  shows no such group.
- **"Find models on <machine>"** (U17): one + menu row per connected machine
  that has no host-bound runtime yet (project hosts and connected Machines
  entries; more than three machines collapse into one row that opens the Add
  dialog). The click calls `find_remote_runtime`, then shows one small dialog
  (`useDialogs()`, shared frames): the confirmation naming both ends; the key
  field when the server answers 401; "Use this account's server" when
  another account holds the port; or "No model server on port 8000 on
  <machine>" with a door to the Add dialog for another port. On success the
  dialog lists the models with the same model → agent rows, so the tab can
  be started at once; from then on the group is in the + menu. Nothing is
  checked on a machine until the row is clicked. `UntestedTag`
  `localRuntime.findOnMachine`.
- Store and lib (`stores/localRuntimes.ts`, `lib/agents/localRuntimes.ts`,
  `types/index.ts`): the new calls and fields; refresh on changes of the
  remote status store; never a bare `listen()`.
- i18n keys and `untested.ts` rows as part 3 §B lists them.
- Phone (`mobile_control/local_models.rs`): every new state maps to the
  phone's existing codes (part 3 §B.4); no host, port, label or key state
  crosses.
- TS tests: the machine mode sends ids and numbers, no URL; the presets; a
  disconnected machine offers Connect; one line per state; no process
  buttons; the key field never shows a stored value; the + menu shows a
  group only after a first listing, calls nothing when it opens, and hides
  the group in a Local models only project; the Find row shows only for a
  connected machine without a runtime, and each of its four outcomes shows
  its dialog.

## Docs

- `docs/context/local_runtimes.md`: a "Host-bound runtimes" section.
- `docs/context/port_forwards.md`: runtime rows, socket ends, the scoped
  close, gesture-only opens.
- `docs/context/remote_projects.md`: the machine connection, one paragraph.
- File-map rows for `tunnel.rs` and `remote_owner.rs`.
- `todo/group-s-agents.md`: 🖐️ boxes with the four platform child pairs.

## Live click-through (the user; never an agent)

1. With a remote project connected on the vLLM machine: Models → Add runtime
   → *A connected machine*, pick it, *vLLM*, Add.
   - Expected: the confirmation names both ends; the Ports list shows the
     forward under the runtime's name; the status asks for the key.
2. Enter the key.
   - Expected: the model lists with its window.
3. Open the model with OpenCode in a local project; ask it to list the folder.
   - Expected: the Chat view streams. `env` inside the tab shows a token, not
     the key.
4. Repeat with Claude Code, then Codex. Routes the probe found absent are
   greyed.
5. Switch to another project and back.
   - Expected: nothing changes; the tab keeps working.
6. Deactivate the remote project.
   - Expected: the status reads "not connected"; the tab's next prompt fails
     with the tunnel-down sentence.
7. Activate it again, press **Connect tunnel**.
   - Expected: the same tab works again without a restart.
8. Global machine: add a second runtime on a header Machines entry that has
   no project, press Connect.
   - Expected: one login, the runtime lists; Disconnect ends the connection.
     After a restart: with auto-connect on for that entry it is connected
     again without a prompt (the tunnel is not open yet); with it off, it
     stays disconnected until Connect is pressed.
8a. On a connected machine with no runtime saved, open the + menu and click
    **Find models on <machine>**.
    - Expected: one confirmation, the key is asked, the models are listed
      and one can be opened at once; the + menu now has the server's group.
      On a machine without a server: "No model server on port 8000", and
      nothing was saved.
9. Quit and start the app with a runtime tab open.
   - Expected: the tab is restored, no forward is open, the chip offers
     Connect tunnel. The + menu still lists the runtime's models; picking one
     opens the tunnel and starts the tab.
9a. With a tab running, cut the network for a minute, then restore it.
   - Expected: once the machine is connected again (by itself for an
     auto-connect entry or project, else after Connect…), the tunnel is back
     without a click and the tab's next prompt works.
10. Forward a remote `11434` from the Ports list while the local Ollama is
    stopped, then open a Local models only project's Ollama tab.
    - Expected: refused as forwarded (step A).
11. Try the host-bound model in a Local models only project.
    - Expected: refused, naming the runtime.
12. A server started by another account: Add.
    - Expected: the status names that account and offers "Use this account's
      server"; nothing was sent before the choice.
13. Stop the server while a tab is open; let a second account bind the port;
    send a prompt.
    - Expected: the prompt fails, the status reads "another account", the
      forward is gone.
14. Close every tab on the runtime, press Disconnect, quit.
    - Expected: no socket file is left in the forward folder.

## Risks

- **The remote listener can change between checks.** The relay rechecks
  after a failed connect and every 60 s under traffic; a swap inside that
  window is not seen.
- **The master's lifetime is not ours.** `ControlPersist` and keepalive
  deaths drop the forward without a teardown. `other_master` and the
  `-O check` before use catch it; the state reads `tunnel_down`.
- **A crash leaves agents with dead tokens** (as for every keyed agent): the
  CLI must be restarted.
- **macOS:** the socket path limit is 104 bytes; the forward folder must be
  short. No `/proc` owner check exists there; the private folder is the gate.
- **Server gaps no probe sees.** vLLM without a tool-call parser fails at
  tool use (part 3 §A.2).
- **Downgrade.** An older build lists the record as invalid.
- **The machine connection is a second kind of pooled entry.** Every place
  that walks the pool (teardown, quit, `shares_socket`, the reconciler) must
  be checked against it. Its unattended connect is new background presence
  on a machine: it must keep the project reconnect's back-off and never
  touch an HPC-tagged machine.
- **The + menu shows a remembered list.** A model removed on the server
  since the last listing is still shown until a pick finds it gone.
