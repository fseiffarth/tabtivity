# A model server on a connected machine, used from Tabtivity — Plan

> **Status: plan only (2026-12-08).** Nothing is built. Drafted from `develop`
> at 66ba00e4f, reviewed the same day, and revised with the user's answers
> U1–U18. This file holds the decisions and the order; the steps (files,
> functions, tests) are in the three part files. All four agree; a
> disagreement is a mistake in the plan, to be fixed in both files.
>
> - `docs/remote_runtime_chat_plan_part1.md` — steps A and 1: the two bug
>   fixes, the tunnelled runtime, the relay, the key
> - `docs/remote_runtime_chat_plan_part2.md` — step 2: agent tabs on the host
> - `docs/remote_runtime_chat_plan_part3.md` — the vLLM adapter, the
>   measurement list (step 0), UI and phone, threat table T1–T21
>
> Related, older and unbuilt: `docs/host_models_plan.md` (model tabs on a
> remote machine's own Ollama). Step 2 builds the same kind of tab with a
> second engine (R1 below).

## Why

The user: *"If connected to a remote machine in Tabtivity and there runs Ollama
or vLLM, I'd like a direct connection via chat in Tabtivity."* And (2026-12-08):
*"several people should use the same running model with different Tabtivity
instances"*; *"I want to use vLLM, it parallelises better."*

Today it takes a hand-made Ports-list forward plus an OpenAI-compatible runtime
record. That forward belongs to one tab and one project, a keyed server cannot
be listed at all, and nothing checks who listens at the far end. Two steps make
it direct:

1. **Step 1 — tunnelled runtime.** Add runtime → *A connected machine*: pick a
   machine and a port. Tabtivity holds an `ssh -L` over the machine's master
   and a relay in front of it. Every runtime agent tab (OpenCode, vibe, Claude
   Code, Codex) and its Chat view work against the remote model. The agent
   runs **here**.
2. **Step 2 — agent on the host.** In a remote project the files are on the
   remote machine. An agent tab that runs **on** the host talks to the model at
   the host's own loopback: agent, model and files in one place, no tunnel in
   the agent's path. This is the default placement in a remote project.

Out of scope: a tool-less plain chat tab (`docs/api_chat_plan.md` Part B).

## User decisions (2026-12-08)

| # | Question | Answer |
|---|---|---|
| U1 | Server and key setup | A **shared vLLM**: several people, each with their own Tabtivity, use one running model. The key and the relay are in v1. |
| U2 | Remote Ollama adapter | **vLLM is the target.** Remote Ollama (part 3 §A.3) is deferred. |
| U3 | Remote listener owner unreadable (a Mac host, `/proc/net/tcp` unreadable) | **Refuse.** |
| U4 | Default placement in a remote project with a mirror | **On the remote host** (step 2); "on this computer" through the tunnel is the second choice. |
| U5 | Where the vLLM listens | **On the machine the user logs in to**, on its loopback. A compute node behind a login host is not in v1. |
| U6 | Which machines a runtime may name | **Project hosts and the header's Machines entries.** For a Machines entry Tabtivity opens and holds a connection of its own (part 1 step 1c). |
| U7 | How the key is treated | **Keep the relay**: agents on this computer get a proxy token, never the key. An agent on the host can read the key; that limit is accepted and written down. |
| U8 | When a Machines entry's connection may open | **It follows the entry's auto-connect**: connected at launch and after a drop without a prompt when auto-connect is on; otherwise on a click. HPC-tagged machines stay click-only. |
| U9 | How the key reaches an agent on the host | **Over SSH's environment channel.** A fallback (a one-time file in memory) is built only if step 0 shows the user's machine drops the variable. |
| U10 | What Add does | **Save, connect and list** in one click, after the confirmation. |
| U11 | Host tabs from a Windows desktop | **Not in v1.** |
| U12 | Where the tunnel ends on this computer | **A private socket**; a fresh local port only if step 0 shows ssh refuses the socket. |
| U13 | How often the relay rechecks the remote port's owner | **Every 60 s under traffic**, and after every failed connection. |
| U14 | A tunnel whose connection dropped and came back | **Reopened by itself** when it was open in this app session and its tabs still run, after the owner check. Nothing opens at launch. |
| U15 | Where the models are offered | **In the + menu**, beside the other agents, once the runtime has connected and listed once; also in the Models view and the header's Models dropdown. |
| U16 | Runtimes on this computer (LM Studio and the like) in the + menu | **Yes, too**: every saved runtime gets a group there, not only the remote ones. |
| U17 | How a server on a connected machine is first found | **From the + menu too**: a row "Find models on <machine>" checks vLLM's port on a click, asks for the key and lists. The Models view's Add stays for another port. |
| U18 | Order of picking in the + menu | **Model first**: the server's group, a model, then the agent. |
| U19 | Title of a runtime's + menu group | **The name plus "models"**: "LM Studio models", "vLLM models · <machine>". |
| U20 | Agents that are not installed, in the + menu | **Hidden** there; an agent blocked for another reason stays greyed with its reason. The Models view shows all. |
| U21 | Tunnel opened through project A, A is deactivated, project B holds the same machine | **It stays** while any connection to the machine is held and something still uses it. |
| U22 | A machine that is a project host and a Machines entry | **The Machines entry's**: its label, and its held connection may carry the tunnel. |
| U23 | Label of a project host that has none | **The project's name**, never the SSH host name. |
| U24 | Removing a runtime while the keyring is locked | **Refused** until it is unlocked; no key is left behind. |
| U25 | A restored tab whose tunnel is closed | **It does not start**; it says the tunnel is down. |
| U26 | A click on such a stopped tab | **Opens the tunnel** (owner check first) and starts it; an automatic wake-up opens nothing. |
| U27 | Where a runtime's tunnel is shown | **On the runtime's status line only**, not in a project's Ports list. |
| U28 | The recheck finds nobody listening | **The tunnel is closed**; the next open checks the owner again. |
| U29 | The question before a runtime's first tunnel | **Once per runtime per app session**, remembered in the window. |
| U30 | Removing the last runtime that names a Machines entry | **Ends that entry's connection**, whoever opened it. |

## The shared-server setup (answer to U1, "what is safer")

Recommended, and what v1 is built for:

- **One account runs the server, bound to loopback**: `vllm serve <model>
  --host 127.0.0.1 --port 8000 --enable-auto-tool-choice --tool-call-parser
  <parser>`, with the key in the `VLLM_API_KEY` environment variable, on the
  shared machine (a dedicated service
  account is best; otherwise one team member's account, in tmux or a systemd
  user unit). Not `0.0.0.0`: that puts prompts on the network in plaintext and
  lets every machine that can route there try the key.
- **The key goes in the environment, not on the command line.** `--api-key
  <key>` is readable by every account on the machine through `ps`, which is
  exactly the group the key is meant to keep out.
- **Each person reaches it through their own SSH login** — step 1's tunnel or
  step 2's host tab. SSH gives encryption and per-person authentication.
- **The record names the server's account** (`remote_listener_uid`; the
  status line offers it by name). Tabtivity's remote owner check then accepts
  that account's listener and refuses anyone else's.
- **The API key keeps other accounts on that machine off the GPU.** Every
  login on the machine can reach its loopback; the key is what separates the
  group from everyone else there. Each person stores it in their own OS
  keychain.
- vLLM batches concurrent requests from all members; nothing in Tabtivity
  needs to coordinate between the instances.

**What it does not protect:**

- The server's operator and root on that machine can read every prompt (vLLM
  can log requests). Everyone holding the key shares the GPU; a single shared
  key cannot tell group members apart (one key per person: to measure, part 3
  §A.5 item 19).
- **A restart is the weak moment.** While the server is down another account
  can bind the port. Tabtivity checks the port's owner before every tunnel
  open, at every spawn, and from the relay under traffic (part 1 decisions
  9–10), and refuses when nobody listens. A tab already running on the host
  (step 2) is not rechecked: it would send its prompts and the key to the new
  listener. Restart the server only when the group knows, or have the
  operator run it as a system service that restarts at once.
- An agent on the host (step 2) can read the key (U7).

## Found on the way (bugs in today's code)

- **B1 — Local models only can accept a remote Ollama (security).**
  `port_forward::pick_local_port` prefers the remote's port number. A
  Ports-list forward or a clicked `http://localhost:11434` link from a remote
  tab binds local `11434` when this machine's Ollama is down. The listener is
  this uid's `ssh`, which `loopback_owner` accepts, so
  `ollama_client::locality_at` reads the **remote** `/api/tags` as local: a
  Local models only project accepts a remote model, and Cut network does not
  stop it. Fix: part 1 step A1 (`Refusal::Forwarded`). Read from the code, not
  reproduced live.
- **B2 — tearing one project's connection down cancels other projects'
  forwards.** `port_forward::close_for_master` cancels every forward on the
  shared `cm-%C` socket. It runs when a project is deactivated, stopped,
  removed or disconnected (not on a plain switch: an active project keeps its
  connection), and then also takes the forwards of another project that still
  pools the same machine. Fix: part 1 step A2 (scoped `close_for_master`).

## Fixed decisions (change any before the build)

1. **One record, no local address.** A host-bound runtime is a
   `local_runtimes` record with `host` (the SSH target key), `remote_port`,
   optional `remote_prefix` and optional `remote_listener_uid`, and **no
   `base_url`**. `host` must match a configured machine (a project host or a
   header Machines entry); anything else makes the record invalid. An older
   build lists the record as invalid and never dials it. Nothing of these
   fields crosses to the phone.
2. **Machines** (U6, U8). A project host is used through its project's
   pooled connection, which lives while the project is active. A header
   Machines entry gets a **machine connection**: opened by a click, or by
   itself (at launch and after a drop) when the entry's auto-connect is on.
   The unattended path never prompts and never touches an HPC-tagged
   machine. It ends by Disconnect, with the last runtime naming it, or at
   quit.
3. **The forward ends in a private Unix socket**, not a local port. Nothing
   is pinned, no "port taken" state exists, another local account or a fenced
   agent cannot reach or squat it, and no forwarded port can pose as a local
   Ollama. Step 0 confirms that the master accepts a socket path; the
   fallback is in part 1 decision 4.
4. **The tunnel opens only on a gesture**: Add, Probe, Connect tunnel, or a
   tab start the user clicked (the + menu included) — with the `port_forward`
   confirmation naming both ends the first time in an app session. Never at
   launch, on a poll, when a menu opens, or from the phone. **A tab restored
   at launch is not a gesture**: it spawns, its requests fail with the
   tunnel-down sentence, and the status offers Connect tunnel. The tunnel
   never dials or prompts; connecting the machine is separate. **One
   exception (U14):** a tunnel that was open in this app session, with tabs
   still running, is reopened when its machine's connection returns, after
   the owner check.
5. **Owners and lifetime.** The runtime's agent tabs plus `runtime:<id>`,
   which Add, Probe and Connect tunnel take and **Disconnect**, runtime
   removal and quit release. The forward ends with the last owner, the last
   connection to its machine, a dead or replaced master, or quit (`close_all`
   in `RunEvent::Exit`, order unchanged).
6. **The remote owner check** (`local_runtime/remote_owner.rs`, shared by
   both steps): the listener rows of the one port, filtered on the remote,
   judged by the pure `loopback_owner::pick_in` under a remote policy (own
   uid, root, system uids, `remote_listener_uid`). It runs before the forward
   opens, at every Probe, at every spawn (tunnel and host tab), and from the
   relay after a failed upstream connect and every 60 s under traffic.
   Another account → refuse, naming it. Unreadable → refuse (U3). **Nobody
   listening → refuse.** An identity probe is never the guard.
7. **The remote end is the machine's loopback only** (U5): the literal the
   owner check chose.
8. **Adapter: vLLM is `openai_compat`** (it already reads `max_model_len`).
   The Add dialog's preset "vLLM, port 8000" maps to it. A thin `vllm` kind
   only if step 0 finds a probe for missing tool support that generates
   nothing (part 3 §A.2).
9. **The key** (U1, U7) lives in the OS keychain only (account
   `runtime-key:<rt-id>`), for host-bound records only; never in
   `settings.json`, argv, an env file, a log, the renderer or the phone;
   deleted with the record. Tabtivity's own requests send it as `Bearer`; a
   401 shows `needs_key` with a key field.
10. **The relay** (U7). Agents on this computer reach the model only through
    a new unmetered, streaming runtime route in `services::api_proxy`: a
    per-tab token in, the key added, the forward's socket as the only
    upstream. The four drivers get the relay's address and the token through
    the C1 carrier (Claude `ANTHROPIC_AUTH_TOKEN`, Codex `env_key`, OpenCode
    `apiKey` from env, vibe its key variable).
11. **Host tabs get the key itself** over ssh `SendEnv`, moved into the CLI's
    variable inside the `-lc` script; only the variable's name is on the
    remote argv. A key that does not arrive stops the tab with a sentence;
    the CLI never starts without it (part 2 decision 9).
12. **Never local.** A host-bound runtime answers `NotLocal("other_machine")`;
    Local models only keeps refusing it. `ollama_allow_remote_host` is not
    this feature's consent; the Add dialog's machine choice and disclosure
    line are.
13. **No process control** for a host-bound record: no Start, Stop, Install,
    Update, Download, Delete.
14. **Desktop window only.** New commands are `Off(DaemonLoopback)`; core
    commands never open a forward. The phone sees id, name, kind and state
    codes; a phone start passes only while the desktop holds the forward. The
    phone lists, attaches and resumes host tabs but does not start them, and
    never connects a machine or touches a key.
15. **Which tabs use step 1:** local projects, the root console, boxes, and a
    plain Remote project's mirror. In a remote project on the runtime's
    machine the launcher offers step 2 first (U4).
16. **One state vocabulary** for a host-bound runtime, defined in part 1 step
    1a and worded in part 3 §B.2: `unsupported_os`, `host_disconnected`,
    `tunnel_down`, `listener_refused`, `owner_unknown`, `not_answering`,
    `needs_key`, `ok`.
17. **The + menu lists the models** (U15, U16). Every saved runtime gets a
    group in the + menu, model × agent, through the funnel "Open with" uses.
    A runtime on this computer is listed when the menu opens (step B, which
    needs nothing of the tunnel). A host-bound runtime shows the list it
    gave last, remembered in the state dir, as "<runtime name> · <machine>":
    opening the menu dials nothing, and picking a row is the gesture that
    opens the tunnel and starts the tab. The same rows stay in the Models
    view and the header's Models dropdown.
18. **A server is found from the + menu** (U17). Each connected machine
    without a host-bound runtime has a row "Find models on <machine>". The
    click runs the owner check for vLLM's port 8000 on that machine's
    loopback — one port, on a click, never a scan — and, for an accepted
    owner, adds the runtime, asks for the key if needed and lists. Nothing
    is saved when nothing is found.

## R1 — step 2 and `host_models_plan.md`

`host_models_plan.md` plans "host-model tabs": an agent tab on a remote
machine that runs against a model on that machine. It has one engine, the
machine's own Ollama. Step 2 builds the same tab with a second engine, a
host-bound runtime record (vLLM), and builds it **first** (U2). Part 2 is the
complete spec for that engine. What each side contributes:

- **From `host_models_plan.md`:** the tab shape (kind `agent`, `hostModel`;
  its decision 1), the home on the host (`<base>/<slug>-agent-home-local`; its
  decision 4), no cloud credential and no MCP lane (its decision 5), the
  listener-uid rule (its decision 6).
- **Different for the vLLM engine** (part 2 says where): the spawn names the
  runtime id and the backend builds the line (its decision 3 recognises an
  Ollama launch from argv, which cannot name a runtime); the runtime's own key
  rides the spawn (its decision 5 forbids any key); the address, model list
  and routes come from the record and step 1's tunnel, not from an Ollama
  probe script.
- **Later:** `host_models_plan.md` phases 1–6 (the Ollama engine, start,
  install, pull, the per-machine Models panel). Its Phase 4 then reuses step
  1's runtime forward instead of its own `models:<project>:<host>` owner.

## Order

| Step | What | Detail in | Risk |
|---|---|---|---|
| A | B1 fix (`Refusal::Forwarded`) + B2 fix (scoped teardown) — **landed** bc8b07927, 0e32263a3 | part 1 steps A1–A2 | security — own reviewer |
| B | The + menu lists saved runtimes on this computer | part 1 step B | low |
| 0 | Measure on the shared machine and on this computer; fixtures scrubbed, privacy-check | part 3 §A.5 | none |
| 1a | Record shape + validation + the state codes | part 1 step 1a | low |
| 1b | Forward registry: socket ends, runtime rows, owners | part 1 step 1b | medium |
| 1c | Machine connection for header Machines entries | part 1 step 1c | security |
| 1d | `remote_owner.rs` (shared) + `tunnel.rs` (open, reopen, last listing) + `http_local` over the socket | part 1 step 1d | security |
| 1e | API key: keychain, `http_local` bearer, `needs_key` | part 1 step 1e | security |
| 1f | Relay: the `api_proxy` runtime route, owner recheck, per-driver token | part 1 step 1f | security |
| 1g | Commands (add, find, tunnel, key) + `command_class` + regenerate `commandClasses.ts` | part 1 step 1g | low |
| 1h | Frontend: Add dialog, status line, the + menu group and "Find models on <machine>", launcher states, i18n, `UntestedTag` rows, phone codes | part 1 step 1h, part 3 §B | low |
| 2 | Host-model tabs, vLLM engine (2a–2f) | part 2 | security |
| — | Docs: `local_runtimes.md`, `port_forwards.md`, `remote_projects.md`, filemap rows, `todo/group-s-agents.md` 🖐️ boxes | part 1 "Docs", part 2 step 2f | — |

- **Steps A and B** are useful on their own and should not wait; neither
  needs the other.
- **Step 0 comes before 1a.** Its answers decide the socket forward, which
  CLIs are offered (`/v1/responses` for Codex, `/v1/messages` for Claude Code,
  each with a tool loop), whether the owner check works on the user's machine,
  and whether `SendEnv` and the host's tmux carry the key.
- **Step 1 can ship before step 2.** Step 2 needs 1a–1e: the record, the
  owner check, the key, and the tunnel, through which the Models view lists
  the models and probes the routes. It does not need the relay (1f).

## Organisation (run of 2026-12-08)

Shape: **contract first, then parallel implementers in worktrees**, merged by
the main agent in dependency order; six implementers (Opus) in three waves
and one reviewer (Fable) after waves 2 and 3. Why: the steps share a few
interfaces (the record, the forward registry, the owner check) and are
otherwise in different files. Handoff: `docs/remote_runtime_chat_handoff.md`.

**Step 0 was not measured before this run** (the user asked for the build
first). The build takes the socket forward of decision 3 without its fallback
and `SendEnv` without the hand-over file; both stay open items for the first
live click-through.

Hot shared files (`src/lib/i18n/`, `src/lib/untested.ts`, the filemaps,
`services::command_class` + `commandClasses.ts`, `src-tauri/src/lib.rs`
command registration) are edited by one agent per wave only, named below;
the others list what they need in the handoff.

| Agent step | Wave | Plan sections | Main files | Hot files |
|---|---|---|---|---|
| I1 + menu | 1 | part 1 step B | `components/tabs/runtimeModelGroups.tsx`, `NewTabMenu.tsx` | i18n, untested, filemap (frontend) |
| I2 record + key | 1 | part 1 steps 1a, 1e | `schema/settings.rs`, `local_runtime/mod.rs`, `http_local.rs`, `remote_credentials.rs` | none |
| I3 registry + owner | 1 | part 1 step 1b, step 1d `remote_owner.rs` | `port_forward.rs`, `local_runtime/remote_owner.rs` | none |
| I4 machine connection | 1 | part 1 step 1c (service and command bodies) | `services/remote.rs`, `commands/remote.rs` | none |
| I5 tunnel + commands | 2 | part 1 step 1d `tunnel.rs`, step 1g | `local_runtime/tunnel.rs`, `commands/local_runtime.rs`, `launch_prep.rs` | command_class, `commandClasses.ts`, `lib.rs`, filemap (backend) |
| I6 relay + wiring | 2 | part 1 step 1f | `api/api_proxy.rs`, `local_runtime/launch.rs` | none |
| I1 continued: frontend | 3 | part 1 step 1h, part 2 step 2c, part 3 §B | `AddRuntimeDialog.tsx`, `RuntimePanel.tsx`, `RuntimeManage.tsx`, stores | i18n, untested, filemap (frontend) |
| I4 continued: host tabs | 3 | part 2 steps 2a, 2b, 2d, 2e | `local_runtime/host_spawn.rs`, `remote_agents.rs`, `ssh_exec.rs`, `remote_transcript/` | filemap (backend) |
| R review | after 2, after 3 | the whole range; security first | — | — |

## Live click-through

Part 1 "Live click-through" (16 items: tunnel, key, the three CLIs, project
switch and deactivate, a Machines entry, Find models from the + menu,
restart, a dropped connection, the Local models only refusals, another
account's server, a server swapped under a running tab) and
part 2 "Live click-through" (9 items: edits land on the host, Chat view, tmux
reattach, no key in `ps`, squatter and empty port refused, wrong machine
refused, phone attach). Plus:

- Shared server: two people (two Tabtivity instances, two SSH logins) on one
  vLLM started by a third account, both streaming at once.

Never run by an agent.

## Open questions

None blocking. Step 0 answers the rest (part 3 §A.5): whether the master
takes a socket forward; whether `/v1/responses` and `/v1/messages` work with a
tool loop; whether `/health` and `/version` stay open under a key; whether the
server takes one key per person; whether the host accepts the key's `SendEnv`
carrier and has tmux 3.0 or newer.

Later, not in v1: a compute node behind a login host; remote Ollama; a host
tab from a Windows desktop (needs a listing over ssh, part 2 decision 12).

## Risks (summary; full lists in the parts)

- The server's operator and root on the shared machine see every prompt
  (inherent to a shared server).
- The remote listener can change after a check: inside the relay's 60 s
  window (step 1), and at any time under a running host tab (step 2).
- An agent on the host holds the key, unfenced (U7).
- `SendEnv` or an old tmux on the host may not carry the key; the fallback is
  planned, not built (part 2 decision 9).
- The machine connection is a new kind of pooled connection; every place that
  walks the pool must be checked against it. Its unattended connect (U8) is
  new background presence on a machine and must never prompt or reach an
  HPC-tagged one.
- The + menu shows a remembered list; a model removed on the server is
  found gone only when it is picked.
- Server-side limits no probe sees: vLLM without a tool-call parser fails the
  first tool turn with a 400.
- Remote CLI versions on the host may lag the verified local ones.
- Project-folder config on the host (`opencode.json`, `.claude/`) is
  attacker-controlled, as for every remote agent tab today.
- Nothing here has ever run live; every step needs the click-through.

## Review record (2026-12-08)

The first merge was reviewed against the code. What changed:

- "Every project switch disconnects" was wrong; B2 and the click-through
  were restated.
- The relay made the pinned local port pointless: the forward now ends in a
  socket, and the port range, "port taken" and "Move to a free port" are
  gone.
- The server's key moved from the command line to the environment; the
  owner check now refuses an empty port and is rerun by the relay.
- Step 2 got one complete spec (part 2) instead of three partial ones; its
  need for the tunnel was added to the order.
- The parts were rewritten to agree with this file; remote Ollama is marked
  deferred in one place.
- Launch-time restore, the `runtime:<id>` owner's release and the
  confirmation's memory were specified.
- The user's answers U8–U18 were added: auto-connect for Machines entries,
  the tunnel's return after a reconnect, every saved runtime's models in the
  + menu (model first), and finding a server from the + menu.
