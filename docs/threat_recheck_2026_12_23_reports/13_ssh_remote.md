# 13 SSH, remote machines, what a remote host can do — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`. Paths are below `src-tauri/src/` unless they start with another top folder.

## Coverage

**Files read whole (non-test parts):** `services/remote/{ssh_common,ssh_exec,sftp,tar_stream,host_search,remote_credentials,remote_scaffold,remote_import,agent_host_move,remote_transcript}.rs`, `services/remote/ssh_exec/control_dir.rs`, `services/remote/remote_transcript/{holders,codex}.rs`, `services/{remote,connect,port_forward,hpc_mode}.rs`, `services/port_forward/bound_socket.rs`, `services/agent/agent_fence/seatbelt_hidden.rs`, `services/mobile_control/host_live.rs` (non-test), `commands/{ssh,remote,remote_unpair,global_machines,slurm,connect,port_forward,remote_runtime,credentials}.rs`, `schema/global_machine.rs`, `quote.rs`, `src-core/src/services/remote_agents.rs`, `src/lib/remote/{remoteConnect,hostSessionTab,hostKey,hostKeyOnce,loginTarget,remoteAutoReconnect,hostBound,remoteImages,closeRemoteTab,portForward}.ts`.

**Read in part:** `remote_usage.rs` (1–430), `remote_transcript/{agy,muse,copilot,opencode}.rs` (up to 400/300/330/760), `commands/hpc_ws.rs` (1–1060), `commands/project_transfer.rs` (tar packing, `adopt_imported_entry`), `services/git/git_peer.rs` (ref and sha parsers only; the rest is reviewer 14's), `local_runtime/{remote_owner,host_spawn,tunnel}.rs` (most of each), `commands/terminal.rs` (remote attachment), `duscan.rs` (`parse_du_output`), `lib.rs` (Exit arm), `commands/openvpn.rs` (silent-connect question), `vpnAutoConnect.ts`, `carefulHost.ts`, `fileSide.ts`, `hpcGuard.ts` (first part), `docs/context/remote_credentials.md` (165–260), `port_forwards.md`, `multi_host_remote.md`. Of the third-party crates: the packet reader of `openssh-sftp-client-lowlevel` 0.7.3, the answer parser of `openssh-sftp-protocol` 0.25.0, the session start of `openssh-sftp-client` 0.15.10.

**Not read:** `mobile_control/host_files.rs`, `local_runtime/{host_bound,host_note}.rs`, `agent/claude_token.rs`, `services/openvpn.rs` (grepped only), `src/lib/remote/{divergedRows,machineSync,remoteHosts}.ts`, `src/lib/remote/hpc/{hpcHost,hpcWorkspace,slurmSubmit}.ts`, the connection parts of `docs/remote_sync_guide.md`, `docs/context/{hpc_careful_mode,remote_projects,remote_autoconnect}.md`. Reason: budget.

**Synthetic checks run** (loopback only, throwaway keys, nothing of the user's touched; `work/13/`):
- `jump_askpass.sh` + `minissh.py` + `shim.sh`: hostile jump host against real OpenSSH 10.2p1 with the app's argv and a copy of its askpass shim. Confirms F13-1 on Linux.
- `name_count.rs`: a replica of the SFTP crate's name-count allocation. Confirms the abort in F13-2 on Linux. It is not a run of the crate or of the app.
- `hostkey_type_swap.sh`: an impostor offering another key *type* for a known host is refused under `accept-new` and `yes`; no password sent. Refuted, no finding (older OpenSSH not tested).

Nothing was run on Windows or macOS.

## New findings

### F13-1 A jump host is handed the target's password — severity: medium — tier 1 — confidence: confirmed (Linux, by test), plausible (macOS same code; Windows by reading) — platforms: all, Windows weakest
- You reach machine T through a jump host J in your ssh config and saved (or typed) T's password in the app. J is compromised, or run by somebody else. J refuses your key and asks for a password. The app answers J with **T's** password. With auto-connect on, that happens with nobody at the desk.
- Without the bug J only relays encrypted traffic, so this is a real gain for J. It also happens by accident: any jump that refuses the key once receives T's password in its login attempt.
- Path:
  1. Password path: `services/remote/ssh_common.rs:400-439` (`ssh_password_base_args`), `:514-551` (`ssh_password_master_base_args`). Callers: `services/remote/sftp.rs:229` ff (pool, from `services/remote.rs:865`, with the saved password read at `:855-863`), `commands/ssh.rs:512` ff (probe, connect).
  2. The secret and the shim go into ssh's environment: `ssh_common.rs:978-989` (`SSH_ASKPASS`, `SSH_ASKPASS_REQUIRE=force`, the secret).
  3. With `ProxyJump` (or an `ssh` in `ProxyCommand`) OpenSSH starts a second ssh for J. It inherits the environment, and none of the `-o` options of the first command.
  4. The Unix shim answers any prompt containing `'s password:` (`ssh_common.rs:1177-1194`). It does not look at which `user@host` asks, so `alice@J's password:` is answered with T's secret. <!-- privacy-check: ok — prompt text or a placeholder in a finding, no credential -->
- Why the defences do not stop it:
  - `SINGLE_PROMPT_OPTS` (`ssh_common.rs:893-898`) and the refusal to build a shim without them bind only the outer ssh.
  - J's ssh may use keyboard-interactive, where J writes the prompt. The match is unanchored (`*"'s password:"*`), so the text `bob@target's password: ` was answered in the test. Other text was refused. <!-- privacy-check: ok — prompt text or a placeholder in a finding, no credential -->
  - `guard_first_contact` (`:1699-1708`) looks at T's host key only.
  - The Windows shim answers every prompt (`:1309-1313`), a server-written one included.
- Impact: theft of a login password, unattended once auto-connect is on.
- Suggested fix:
  - Pass the expected prompt to the shim and compare it exactly: `<user>@<host>'s password: `, with user and host as `ssh -G` resolves them. An anchored match also refuses keyboard-interactive, whose prompts OpenSSH prefixes with `(user@host) `. <!-- privacy-check: ok — prompt text or a placeholder in a finding, no credential -->
  - On Windows, where the shim cannot see the prompt, refuse the password path when `ssh -G` reports a `proxyjump` or `proxycommand`. The app already runs `ssh -G` in `resolve_host_port`.
  - `docs/context/remote_credentials.md:184` ("leaving `ssh` exactly one prompt it can raise") is false with a jump host.

### F13-2 A hostile host can abort the whole app with one 13-byte SFTP answer — severity: medium — tier 1 — confidence: confirmed on Linux for the allocation (replica) and by reading for the path; not run against the real app — platforms: Linux; Windows plausible; macOS probably survives
- A compromised host answers the app's SFTP session with a "name list" packet that claims four billion entries. The library reserves memory for all of them before reading one. The allocation fails and the process aborts, taking every terminal, agent tab and unsaved edit of every project. On an auto-connect machine it can repeat at each start.
- Path:
  1. Every pooled connect opens SFTP: `services/remote.rs:865` → `services/remote/sftp.rs:415` → `:357-360` (`Sftp::new`).
  2. `Sftp::new` itself sends a request when the server advertises the `limits` extension (`openssh-sftp-client-0.15.10/src/sftp.rs`, `set_limits`), so the host needs no listing or click.
  3. The read task parses whatever packet type comes back for a pending id: `openssh-sftp-client-lowlevel-0.7.3/src/read_end.rs:198` ff.
  4. `openssh-sftp-protocol-0.25.0/src/response.rs:213-216`: `let len: u32 = …; Vec::<NameEntry>::with_capacity(len as usize)`.
- Measured: the packet asks for 191 GiB; "memory allocation of 206158430160 bytes failed", exit 134, on a 122 GiB machine with default overcommit. A failed allocation aborts; it is not a panic that `catch_unwind` or a task boundary holds.
- Why the defences do not stop it: `HANDSHAKE_TIMEOUT` bounds time only. The size limits of gaps 84 and 86 sit above the library.
- In the same reader: the packet length is an unchecked `u32`, `len - 5` and `len - 4` can wrap, and a DATA answer longer than requested is accepted. One answer can so exceed any cap the app sets per read, up to 4 GiB.
- Impact: denial of service of the whole app, loss of unsaved work; no code execution.
- Suggested fix: put a small framing guard between ssh's stdout and `Sftp::new` in `sftp.rs:357`. It refuses a packet above a fixed size (for example 1 MiB) or shorter than its header, and a name count larger than the packet can hold. Or patch the crate the same way and report it upstream.

### F13-3 Remote command output is read with no size or time limit, once unattended after a connect — severity: low — tier 1 — confidence: confirmed by reading — platforms: all
- A hostile host answers one of the app's helper commands with endless output, or never ends it. Memory grows until the system kills something, or a worker thread stays blocked for good.
- Path: `services/remote/ssh_exec.rs:1488` (`run_remote_shell` → `.output()`), also under `run_remote_script` (`:1513`).
  - **Unattended:** `commands/remote.rs:154-177` spawns `check_usage` after every connect → `services/remote/remote_usage.rs:190`. It is skipped for a host marked or known as careful, but runs on a host nobody has answered for ("that first probe is what teaches us what the host is").
  - **Attended or while a view is open:** `commands/monitor.rs:59`, `commands/network.rs:674`, `commands/slurm.rs:96`, `commands/python.rs:445`, `commands/hpc_ws.rs:1032`, `commands/remote.rs:522,576,611,637`, `commands/project_transfer.rs:1116`, `services/launch_prep.rs:2430`, `services/remote/worker_sync.rs:418,608`, `services/remote/agent_host_move.rs:244`, `services/git/git_peer.rs:1537`, and the `du` reads at `ssh_exec.rs:1564,1592,1611`. `duscan::parse_du_output` has a line cap, but it applies after everything is in memory.
- Two siblings: `paths::output_within` (`paths.rs:1157`) bounds time, not bytes; `list_dir_raw_on` (`sftp.rs:574`) collects a listing with no entry cap.
- Why the defences do not stop it: gap 84 closed two SFTP readers, not this one. `ServerAliveInterval` does not help against a host that is alive.
- Impact: availability only.
- Suggested fix: let `run_remote_shell` run through `git_bounded::run` with a default `stdout_cap` and timeout, as `run_remote_script_within` (`:1520`) and `host_search` do; larger limits for the `du` callers. Cap the entries of a listing.

### F13-4 One stalling host freezes the Chat view of tabs on every other host — severity: low — tier 1 — confidence: confirmed by reading — platforms: all
- A host that accepts an SFTP request and never answers holds a process-wide lock. The Reader, Chat and phone view of every other host's tab of the same CLI then wait behind it.
- Path: `MIRRORS` is one global async mutex per CLI, held across SFTP reads that have no timeout: Claude `services/remote/remote_transcript.rs:158`, locked at `:306` and `:474`; Codex `remote_transcript/codex.rs:72,119`; Copilot `remote_transcript/copilot.rs:102,150`.
- Impact: availability of a view, across machines that should not affect each other.
- Suggested fix: the per-tab lock that `agy.rs:140` and `muse.rs:97` already use, and a timeout around the copy.

## Status of recorded gaps in this area

"Holds" means the fix is present in the code as read; none was run live.

| Gap | Recorded status | Status now | Evidence |
|---|---|---|---|
| 3 | fixed | holds for the name rule; mirror writes are reviewer 14's | `sftp.rs:557-564` (one component, no `/`, `\`, NUL, `..`), used in `list_dir_raw_on` `:574` |
| 35 | fixed | options present; rest is reviewer 14's | `remote_sync.rs:1590-1591` |
| 74 | fixed | holds | `project_transfer.rs:2046` (allowlist), `:2203-2208` (no unattended connect, code sync off), `:2227` |
| 84 | fixed | holds for its two readers; the class is open elsewhere (F13-2, F13-3), and one oversize DATA answer can pass the per-read bound | `remote_transcript.rs:117,426,680`, `agent_host_move.rs:53,82,296` |
| 85 | fixed | holds | `commands/ssh.rs:548-558` (`LogLevel=ERROR`), `:826` ff |
| 86 | fixed | host-copy export part holds; pull part is reviewer 14's | `project_transfer.rs:1216,1328` |
| 97 | fixed | preview token present; not re-traced | `mobile_control/diverged.rs:67-89` |
| 118 | fixed | not re-checked (phone area) | — |
| 122 | fixed | holds | `src-core/src/services/remote_agents.rs` `home_prelude_expr`: umask 077 in a subshell, link and owner refused, mode 700, before any link is made |
| 123 | fixed | holds | `git_peer.rs:405,420,436,462,524,1072` |
| 139 | low, open | still open | `commands/terminal.rs:419,509`: an upload lands in a fresh private folder in the host's `/tmp` |
| 149 | low, open | still open | `git_peer.rs:3122-3126` reads `remote.origin.url` as is |
| 150 | low, open | still open | `ssh_exec.rs:1471-1482`: POSIX quoting handed straight to the login shell, no `sh -c` |
| 161 | fixed | constant and its use present; not re-traced | `git_peer.rs:79,4580,4606` |
| 170 | low, open | still open (reviewer 10 owns it) | — |
| 175 | fixed on paper, no Mac | holds on paper. The denial is the last rule of the one profile builder, covers the folder itself, both `/tmp` spellings, link, connect and bind. Linux location and mode hold too. No macOS CI result was looked at | `agent_fence.rs:2592-2593`, `seatbelt_hidden.rs:28-60`, `control_dir.rs:113-125` |
| 176 | fixed, not live | holds on paper; the recorded window between check and connect remains | `bound_socket.rs:36-48`, `tunnel.rs` `live_row` |
| 180 | low, open | still open: owner judged at spawn, restore and reattach only | `host_spawn.rs` `launch`, `launch_with` |

## Threat-model rows that are stale, false or missing

- **Missing: a jump host as an attacker.** No row or gap mentions `ProxyJump`, `ProxyCommand` or the askpass shim's answer to a second host (F13-1). Row 718 "Saved remote password / login PTY" is marked ✅ and needs that exception.
- **Missing: the SFTP library as an attack surface.** No mention of it anywhere in the model; every host-facing size limit sits above it (F13-2).
- **Missing: remote command output.** The model bounds host search (row 640) and transcripts (row 639), not `run_remote_shell` (F13-3).
- **Row 693 (Remote agent folder) is stale:** it still says "created under the host's umask with no ownership test (gap 122)"; fixed 2026-11-19.
- **Row 608 (Machine connections) is stale:** it still says the Mac socket is within a fenced agent's reach (gap 175); fixed on paper 2026-12-22.
- **Row 639** points to gap 84 as a live size problem; reword to what is left (F13-2, F13-4).

## Invariants checked

| Invariant | Result |
|---|---|
| Passwords never persisted by default; opt-in to the OS keychain keyed by host target | holds: `remote_credentials.rs`, saved only on an explicit remember; accounts are `ssh:user@host:port` |
| Remote/VPN auto-connect never prompts | holds by reading: a locked keychain is not asked, `vpnAutoConnect.ts` asks first. What the silent ssh path *hands out* is F13-1 |
| Never `pkexec` a connect that cannot succeed silently | holds for the launch path: `commands/openvpn.rs` `vpn_can_connect_silently` fails to `false`, checked in `vpnAutoConnect.ts` before the connect. `services/openvpn.rs` itself was only grepped |
| What runs or where comes from `projects.json` | holds: every remote command resolves its target from the registry (`remote_target_for_host`) |
| No sync command with `.output()` | holds in this area: all are `async` over a blocking body |
| Option injection through host, user, path | holds: `validate_arg` `ssh_common.rs:38-52`, `ssh_target` `:368-393` (no `@`, no whitespace) |
| Remote paths quoted | holds for POSIX shells; fish is gap 150 |
| Port forwards bind loopback only, closed on quit | holds: `port_forward.rs`; `close_all` runs before `disconnect_all` in the Exit arm |
| Host names of files confined | holds: `is_single_component_name`, `clean_rel` |

## Hardening notes (not vulnerabilities)

- An ssh master with `ControlPersist` can stay up to 600 s after a quit by design. It sits badly with "nothing outlives a clean quit"; either exit masters on quit or state the exception.
- `ssh_target` accepts shell metacharacters in a host name. They matter only if the user's own ssh config puts `%h` into a `ProxyCommand` on an old OpenSSH. Imported machine rows pass only `validate_arg`; an allowlist of host characters would close it.
- `resolve_host_port` and `resolve_identity_files` run `ssh -G` without a time limit, while `host_live` uses one; a `Match exec` that hangs parks the caller.
- Agent and X11 forwarding follow the user's ssh config on login and host tabs (`ssh_pty_args`, `interactive_login_args`). Worth one sentence in the help text.
- `tar_stream.rs`: extension headers in a row are not counted by the entry limit, so a hostile stream can loop without end (time, not memory).
- `services/connect.rs` `download_ticket` reads the answer without a size cap.
- `slurm.rs`: `sbatch --parsable '<file>'` has no `--`; a file named like an option changes only a job on that same host.
- `parse_tmux_ls` (`ssh_exec.rs:866`) passes session names to the window without removing direction-changing characters.
- A transcript moved back from a host is resumed by the local fenced agent, so a hostile host writes that agent's history. Inherent to the feature; worth a line in the model.

## Second pass

S = `src-tauri/src`. Reading and grep only; no new experiment was run, no host contacted, and the app was not run. The two experiments cited below are those of the first pass.

**Now read whole:** `S/services/mobile_control/host_files.rs` (non-test), `diverged.rs`, `S/services/local_runtime/host_bound.rs`, `host_note.rs`, `S/services/agent/claude_token.rs` (non-test), `S/quote.rs`, `S/commands/tex/host.rs`; `src/lib/remote/` `divergedRows`, `machineSync`, `remoteHosts`, `machineLabel`, `hpc/{hpcGuard,hpcHost,hpcWorkspace,slurmSubmit,slurm}`, `vpn/{vpnAutoConnect,vpnConnect,vpnGate}`; `src/lib/mobileDiverged.ts`; `docs/context/{hpc_careful_mode,remote_projects,remote_autoconnect}.md`; `docs/remote_sync_guide.md` sections 1 and 4 to 6.
**Still not read:** `S/services/openvpn.rs` (grep only). `git_peer.rs`, `remote_sync.rs`, `ssh_exec.rs` were read in the ranges this area needs, not whole.

### F13-1, exact statement (severity unchanged: medium)

- **Outer ssh:** `BatchMode=no`, `ConnectTimeout=10`, `StrictHostKeyChecking=accept-new`, `PreferredAuthentications=password`, `PubkeyAuthentication=no`, `NumberOfPasswordPrompts=1`, plus the Control options (`ssh_common.rs:400–439`, `514–551`). Environment: `SSH_ASKPASS`, `SSH_ASKPASS_REQUIRE=force` and the secret's variable (`978–989`).
- **What produces it:** the user's ssh config has a `ProxyJump`, or an `ssh` inside `ProxyCommand`, for the target. OpenSSH starts a second ssh for the jump. That child inherits the environment and none of the `-o` options above. `REQUIRE=force` makes it call the askpass program without a terminal. The Unix shim (`1177–1194`) answers any prompt that contains `'s password:` and does not compare user or host, so a jump that refuses the key and offers password, or keyboard-interactive with a prompt of its own choosing, receives the target's password. The Windows shim (`1309–1313`) does not look at the prompt at all. <!-- privacy-check: ok — prompt text or a placeholder in a finding, no credential -->
- **What would refute it:** an OpenSSH that drops the variables or passes the options on to the jump child; a shim that compares the whole expected prompt. It also does not happen with no jump host, with `BatchMode yes` for the jump, or with both `PasswordAuthentication no` and `KbdInteractiveAuthentication no` for the jump. A working key on the jump avoids it only while the jump is honest.
- **Measured:** Linux, OpenSSH 10.2p1, a copy of the shim against a synthetic server. Not measured: macOS, Windows, the app itself.

### F13-2, exact statement (severity unchanged: medium)

- **Where:** crate `openssh-sftp-protocol` 0.25.0, `src/response.rs:213–216`, the `SSH_FXP_NAME` arm of the `Response` deserialiser: `Vec::<NameEntry>::with_capacity(len)` with `len` a 32-bit count taken from the wire.
- **Reached from:** `openssh-sftp-client-lowlevel` 0.7.3 `ReadEnd::read_in_one_packet_pinned` (`src/read_end.rs:198`), entered from `openssh-sftp-client` 0.15.10 `Sftp::new` → `init` → `set_limits`, so already while a session opens. Declared at `src-tauri/Cargo.toml:193`.
- **Size:** 48 bytes × 4,294,967,295 = 206,158,430,160 bytes (about 192 GiB) **requested** from a 13-byte packet. The allocation is refused, not obtained, and Rust's allocation-failure handler aborts the process (exit 134; overcommit mode 0, 122 GiB of memory). This was a replica of the parser, not the app.
- **What would refute it:** a count check before that line in the version really linked, or an allocator that grants the request lazily (overcommit mode 1, probably macOS).
- **Addition:** the phone sidecar uses the same crate through `sftp::open_mux_session` (`S/services/remote/sftp.rs:432`, called from `host_files.rs:150` `HostFiles::session`). A hostile host can abort the sidecar the same way when the phone opens its files. The fix must cover both processes; both use the same dependency, so one patched crate does.

### Additions to F13-3 and F13-4 (severities unchanged: low)

- **F13-3:** more unbounded reads. `host_files.rs:335` `read_rows` collects a whole folder listing before `MAX_ENTRIES` is applied; `S/services/brand_migration/project.rs:454` `on_remote_connect` is a second unattended one after a connect (skipped on careful hosts); `launch_prep.rs:2428–2430` at a tab spawn; `remote_sync.rs:1815` `rsync_pull_dir`; `install_agent_remote`. Bounded, so not affected: the agent-binary probe, the host TeX build, the rsync version probe, the lockstep probe and ancestry scripts, `remote_mkdir_p`, `remote_git_init`, host search, the git version probe (`git_hardened.rs:1246`).
- **F13-4:** the phone has the same shape. `HostFiles` keeps one lock for all hosts and holds it across `ssh -G` and a session open of up to 15 s, so one stalling host delays the phone's file view of every other host. This one is time-limited.

### F13-5 A remote host can fill the local disk through three uncapped SFTP downloads, one of them unattended — severity: low — tier 1 (lockstep), tier 4 (the other two) — confidence: confirmed by reading — platforms: all

- **Attacker:** a compromised remote host. For the unattended path: a project with git lockstep whose host is connected.
- **Path:** `sftp::download_file_streaming_on` (`S/services/remote/sftp.rs:949`) copies until the host says end of file. It has no size limit, time limit or free-space check. Callers:
  - `git_peer.rs:2956` `move_bundle`: when the host announces a new ref, the pass downloads the bundle into the mirror's `.git/`. No click.
  - `worker_sync.rs:665` `pull_outputs`: the size the user confirmed is the host's own number and is not enforced afterwards.
  - `commands/vm.rs:313` and `356` "Download to…": the same.
- **Why the defence does not stop it:** gap 86's fix (`pull_space_refusal`, `remote_sync.rs:2272`, and the size limit in `pull_file_any_size`, `1170`) covers only the manual folder pull.
- **Impact:** a full disk, possibly the one with the app's state; a lockstep pass that never ends. No code execution. Rated like gap 86.
- **Smallest fix:** give the function a `max_bytes` argument. Pass the listed size for outputs and "Download to…", check `pull_space_refusal` first, and for the bundle cap by free space and stop on lack of progress.
- **Overlap:** the bundle's *link-following* write at this same place is recorded gap 126 (medium, open). It is still open at this HEAD: `File::create` at `sftp.rs:963` follows a planted link. Fix both together. Because a host-supplied bundle can land in any file the user can write, gap 126 is a fence escape with a hostile host; its owner should reconsider "medium".

### F13-6 The saved year-long Claude token is sent to every remote host that starts a Claude tab, also to one that does not need it — severity: low — tier 1 after the token was saved — confidence: confirmed by reading — platforms: all

- **Path:** `launch_prep.rs:1749` calls `claude_token::inject_remote` (`S/services/agent/claude_token.rs:270`), which puts the token in the ssh environment channel for each remote Claude tab. The setting is on when absent (`S/schema/settings.rs:1587`). Whether the host has its own login is decided by a shell line **on the host** (`remote_export_line`, `295`), after the token has arrived.
- **Impact:** a compromised host, or its administrator, obtains a token that lasts a year, even if the user logged in there separately and never meant to share this one. The local path checks for a shared login first; the remote path does not.
- **What limits it:** the user saved the token, the setting is visible, and its help says that the token is sent over ssh. It says that a host *uses* it only without its own login, which can be read as "a host with a login does not get it". Not sent for local-model, private or host-runtime tabs.
- **Not recorded:** the threat model has no row for this token. `docs/context/agent_authority.md:555` describes the design.
- **Smallest fix:** ask the host over the existing connection whether it lacks a login, and send only then; or a choice per host. At the least, a row in the model and a clearer help text. A lying host can still claim to have no login, so only the choice per host closes it.

### F13-7 With an older local rsync, a hostile host may add files that were not asked for to a folder pull — severity: low — tier 4 — confidence: plausible (from knowledge of rsync releases, not tested) — platforms: Linux, macOS with a third-party rsync

- **Path:** the fast path accepts any rsync from 3.0 at both ends (`remote_sync.rs:1489`, `1526`). As far as I know, a receiving rsync checks the sender's file list against its own request only since 3.2.5. Before that the list in `--files-from` is a request, not a limit, and names such as `.git/hooks/…` below the pulled folder would be written.
- **Limits:** manual folder pull only (`commands/sync.rs` `try_rsync_pull`). The destination is confined to the mirror, and links are refused. The pulled folder would have to contain a `.git` for the worst case.
- **What would refute it:** a run with a patched sender against an older receiver that refuses the extra name. The rsync here is 3.5.2, so it was not tried. Some distributions carry the fix under an older version number.
- **Smallest fix:** require 3.2.5 or later locally in `rsync_fast_path`; otherwise use the SFTP path that exists. Gap 35's text should name this residual.

### Gaps traced again

| Gap | Result |
|---|---|
| 35 | The recorded flags are in place (`remote_sync.rs:1584–1605`), destination confined, free space checked before the transfer. Residual as F13-7. |
| 97 | Holds. The preview token binds project, operation, sorted paths, fingerprint and expiry; the window recomputes the fingerprint and refuses. Small residual: `freshStatus` stops waiting after 8 s and uses the last known rows, so with a stalling host both the preview and the resolve can rest on the same old listing. |
| 118 | Holds at both ends. Sidecar `mobile_control/host.rs:2250` checks the archived tab's kind and creatability; the window (`src/components/mobile/MobileBridgeHost.tsx:1800`) repeats scope, `phoneMayCreate` and `phoneReachesTab`. |
| 161 | Holds. `lockstep_loop` (`git_peer.rs:4807`) skips the poll on a tagged host, holds ref moves for 5 minutes and re-reads the tags each time. |
| 126 | Still open, see F13-5. |

**Correction to the first pass:** the gap table there marks 97 and 161 "not re-traced" and 118 "not re-checked", and the coverage section lists files as not read; this section replaces both. No first-pass finding is withdrawn, and no severity changes.

### Remote command strings

"Quoted" means single-quoted by `quote.rs` (`posix`/`shell_quote`) or a wrapper of it, unless said otherwise.

| Call site | Input from | Quoted how | Verdict |
|---|---|---|---|
| `ssh_exec.rs:531, 560, 598–605, 639, 670` | `projects.json` path, env values, argv, session ids | each quoted, the script again for `-lc`; env names checked by `is_valid_env_key` | ok |
| `ssh_exec.rs:389–454` tmux wrap | app session name | quoted | ok |
| `ssh_exec.rs:720–726, 805` kill, rename | session names the host listed; user's new name | quoted; new name validated | ok |
| `ssh_exec.rs:1342–1346, 1471–1482` git | paths, refs, agent-chosen file names | quoted, read by the login shell | ok for POSIX shells; fish is gap 150 |
| `ssh_exec.rs:1538, 1558, 1591, 1610, 1628` | remote path | validated and quoted | ok |
| `ssh_exec.rs:1647–1653` `remote_git_init` | remote path | quoted | ok; operator order, see notes |
| `ssh_exec.rs:1754` `quote_join` | argv, typed in a local shell tab | quoted | ok |
| `host_search.rs:96–131, 228` | user's query, root, names | quoted, `--` before the query | ok |
| `git_peer.rs:379, 1443, 1537, 1564, 2212` | constants, remote path, hex object names | quoted; names hex-checked | ok |
| `git_hardened.rs:1246` | constant version probe | nothing to quote | ok, bounded |
| `remote_usage.rs:190`, `monitor.rs:59`, `network.rs:674`, `python.rs:445`, `worker_sync.rs:418, 608`, `project_transfer.rs:1116`, `git.rs:2615`, `remote_sync.rs:1773` | constant scripts, project path | path quoted by the wrapper | ok; several unbounded (F13-3) |
| `project_transfer.rs:1058, 1255, 1261` | remote path, exclude names | quoted | ok |
| `agent_host_move.rs:244` | session ids | shape-checked and quoted | ok |
| `launch_prep.rs:2428`, `brand_migration/project.rs:462` | app session names, project path | quoted | ok; unbounded |
| `slurm.rs:256, 262` | script path | quoted, no `--` | ok; hardening |
| `hpc_ws.rs:246, 549–606, 655, 844–866, 1032` | user's values; ids and paths the host listed | validated and quoted | ok |
| `terminal.rs:509–532` | app-made random folder, safe name | quoted | ok |
| `tex/host.rs:70–89`, `tex.rs:1237` | file inside the project root | quoted at both shell levels | ok |
| `agents.rs:158, 203, 228–232, 257` | built-in agent registry | program names quoted | ok |
| `git_publish.rs:762, 882–883` | path, repository name; visibility | quoted; visibility a fixed word | ok |
| `src-core` `remote_agents.rs:182–400` | relative paths, variable names | own `sh_word`, same rule; names checked | ok |
| `src/lib/remote/hpc/slurm.ts` `buildTailCommand` | log path the host printed | `shellQuote`, typed on that same host | ok, no gain for the host |
| `slurm.ts` `buildInteractiveCommand` | the user's own fields | not quoted | ok, user's own input |
| `pythonRun.ts:61–86`, `shellScriptRun.ts` `shellRunCommand` | file name, possibly host-supplied, typed in the tab | quoted; control characters pass | no gain, see notes |

### Remote output used locally

| Parser | Used locally as | Verdict |
|---|---|---|
| `parse_refs`, `parse_head`, `known_shas` (`git_peer.rs:402–462`) | git arguments | ok: object names must be hex; ref names only after `refs/…/` |
| probe and ancestry blocks (`git_peer.rs`) | decision per branch | ok, bounded |
| lockstep bundle | file in the mirror's `.git/`, `git fetch` | F13-5; gap 126 |
| `parse_tmux_ls` (`ssh_exec.rs:866`) | shown; name quoted back to the same host | ok; format characters pass |
| `parse_session_agent` (`ssh_exec.rs:780`) | which agent to resume | ok: uuid and built-in list |
| `parse_report` (`remote_usage`) | display; can only turn careful mode on | ok; unbounded |
| `parse_remote_snapshot` (`monitor`, `network`) | display | ok; unbounded |
| `parse_remote_probe` (`python.rs`) | interpreter path, typed at the prompt | ok; see notes |
| `parse_du_output`, `remote_dir_size` | sizes shown | ok; line cap applied after reading all |
| `host_search` hits | relative paths to open | ok: `clean_rel` |
| SFTP listings, sync walker | names joined on the mirror | ok: `is_single_component_name`; no entry cap |
| `parse_outputs_listing` (`worker_sync.rs:561`) | relative paths below `outputs/<label>` in the state folder, sizes | paths ok (`..`, rooted and `:` refused; the folder is not mounted in a fence); sizes trusted, F13-5 |
| `parse_rsync_version` | choice of the fast path | ok; F13-7 is about the local version |
| tar stream (`tar_stream.rs`) | names and data | ok: `host_rel`, limits |
| transcripts (`agent_host_move`, mirror) | file in the agent's home, Chat view | ok: uuid names, 512 MiB; F13-2 and F13-4 apply to the transport |
| `read_host_build` (`tex/host.rs`) | log text shown; the PDF path is the app's own | ok |
| `slurm`, `hpc_ws` parsers | ids, dates, paths; sent back quoted | ok |
| `remote_owner`, `default_dir`, connection probe | display, default folder | ok; gap 85 |
| `host_note.rs` account name | text in the agent's note | ok; format characters pass |
| `host_files` rows | names for the phone | ok: `valid_segment`, resolved path re-checked, sealed tokens; no entry cap |

### More hardening notes

- `remote_git_init` (`ssh_exec.rs:1647–1653`) builds `cd P && git rev-parse … || <init>`. If the `cd` fails, the init runs in the login's home folder on the host. Write `cd P && { … || …; }`.
- A file name with a line break or a line-editor control character is typed raw into the shell tab by "Run" (`initialInputForPty`, `src/lib/terminal/terminalControl.ts:107`). The user is about to run that same file, so an attacker gains nothing; refusing control characters would still be right.
- `host_note.rs` removes control characters but not direction-changing ones from the host's account name.
- "Download to…" (`commands/vm.rs:356`) writes through an existing link of the same name in the chosen folder. It matters if the user chooses a project folder where a fenced agent planted one; `confined_mirror_path` plus a create-new or replace write would close it.
- An interpreter path that the host listed can be pinned by the user and is then also used for a local run. It needs the user's choice, and that run executes synced code anyway.

### Rows the threat model lacks

The Claude token on remote hosts (F13-6); worker outputs and "Download to…" sizes (F13-5); the rsync version residual in gap 35 (F13-7).
