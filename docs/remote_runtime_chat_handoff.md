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
