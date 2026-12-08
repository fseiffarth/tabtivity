# Remote runtime chat: part 3 of 3 (adapters, UI, threats)

> **Status: plan only (2026-12-08, revised after the review of the same
> day).** No code was written. This is the shared detail for
> `docs/remote_runtime_chat_plan.md`: the server adapter, the measurement
> list, the UI and phone surfaces, and the threat table. It agrees with that
> file and with parts 1 and 2; a disagreement is a mistake in the plan, to be
> fixed in both. Out of scope: the tool-less chat tab
> (`docs/api_chat_plan.md` Part B).

Terms used here: a **host-bound runtime** is a saved runtime record that names
a configured machine and a port on it, rather than a URL on this computer. Its
**forward** is the `-L` that `services/port_forward.rs` opens for it, ending
in a private socket on this computer. The **relay** is the `api_proxy` route
agents on this computer use to reach it.

---

## A. Server adapters

### A.1 What the runtime seam needs from a server (read from the code)

`local_runtime/mod.rs` `LocalRuntime` and the drivers in `local_runtime/launch.rs`
use these answers:

| Need | Where it is used | `openai_compat` today |
|---|---|---|
| Something answers | `probe()` reads `GET <prefix>/v1/models`; non-2xx, non-JSON or an `error` body is an error | yes |
| Engine identity | `EngineInfo` in the status line | `Unsupported(engine_unidentified)` |
| Model list | `models_in`: `data[].id`, each must pass `model_id_ok` (the injection defence), capped | yes |
| Context window | `context_of` reads `context_length`, `max_context_length`, **`max_model_len`** (vLLM's), `meta.n_ctx_train` | yes, which covers vLLM already |
| Tool capability | vibe keeps its tools unless the runtime says none; the phone's `model_lacks_tools` | never said |
| Loaded state | `resident()` / Load and Unload rows | `Unsupported(no_residency_api)` |
| API routes | `probe_routes` POSTs `{}` to `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/infill`; `judge_answer` (400/422 present, 404/405/501 absent, otherwise unknown) gates each driver (Codex needs responses, Claude Code needs messages) | yes |
| Locality | `Local models only`, "is it local?" | never `Local` (decision 5) |
| Auth | none: `http_local::write_request` sends no `Authorization` header | **a keyed server cannot even be listed** |

### A.2 vLLM: decision

**v1: a host-bound vLLM is the `openai_compat` kind.** It already reads
`max_model_len`, which on vLLM is the serving window (`--max-model-len`), not
the trained maximum, so `Capabilities.context_length`, Claude Code's
`CLAUDE_CODE_MAX_CONTEXT_TOKENS` and OpenCode's `limit.context` come out right
without new code. The route probe decides per driver whether chat, responses
and messages exist.

**A thin `vllm` kind comes after the measurement (A.5), not before**, and only
if the measurement shows these hold. It would wrap `OpenAiCompat` and add:

- identity: `GET /version` (`{"version": …}`) plus `owned_by: "vllm"` in the
  listing;
- residency: every listed base model is loaded (one model per process; LoRA
  entries carry `parent`), so `resident = listed` and Load/Unload are
  `Unsupported(no_load_api)`;
- tools: `Some(false)` when the server was started without
  `--enable-auto-tool-choice --tool-call-parser …`. This is the reason the
  kind is worth having: without it an agent's first tool turn gets a 400
  ("auto" tool choice requires …) and the tab fails without saying why. Only
  if a probe exists that generates nothing (see A.5 item 8);
- never copy `root` (the model path on the remote) or `permission` out of the
  listing, as the native adapters never pass on `model_path`.

Adding a kind means touching `RuntimeKind::ALL`, `kind_name`, the TS
`RUNTIME_KINDS` / `kindLabelKey`, and the phone's `RUNTIME_KINDS` in
`services/mobile_control/local_models.rs` plus `mobile-web` (an unknown kind
reads `other` there).

Facts about vLLM I am sure of: `vllm serve` default port 8000;
`--served-model-name`; `--max-model-len`; `/health` (200, empty body);
`/version`; `/v1/models` with `max_model_len`; `/v1/chat/completions`;
`/v1/completions`; tool calling only with `--enable-auto-tool-choice` and a
`--tool-call-parser`; `--api-key` (or `VLLM_API_KEY`) guards the `/v1` routes
with `Authorization: Bearer`. **To measure**: whether `/v1/responses` and the
Anthropic `/v1/messages` (+ `count_tokens`) exist in the user's version and work
with a tool loop; whether `x-api-key` is accepted on `/v1/messages`; whether
`/health` and `/version` stay open under `--api-key`; the default bind address
(believed `0.0.0.0`, which matters for the UI hint in B.1); what `POST {}`
answers (400 vs 422; both read as present).

### A.3 Deferred: Ollama on the remote

**Not in v1** (the user's decision U2: vLLM is the target). No step of parts 1
or 2 builds anything of this section, and no `ollama_server` kind, preset,
fixture or `untested.ts` row is added in v1. The design is kept for the later
build.

**A new native kind, `ollama_server`, valid only on a host-bound record.** Not
`openai_compat` over Ollama's `/v1`, and not the existing `local_runtime/ollama.rs`.

Why not `openai_compat` over `/v1`:

- **Cloud models.** A remote Ollama can list `:cloud` models, which send every
  prompt to a third party. `/api/tags` marks them (the existing rule:
  "`/api/tags` drops entries naming a remote"); `/v1/models` does not. A
  generic adapter would offer them as if they were the user's own GPU.
- **The window.** `/v1/models` carries no context length and an OpenAI request
  cannot set `num_ctx`; the model runs at the server's default
  (`OLLAMA_CONTEXT_LENGTH` or Ollama's own pick). An agent's system prompt and
  tools are about 11 000 tokens, so a 4096 window truncates silently.
  `/api/ps` (`context_length` of the loaded runner) and `/api/show` (trained
  maximum) say what the agent will get.
- Tools, thinking and vision are in `/api/show` `capabilities`.

Why not the existing `local_runtime/ollama.rs`: it is the implicit Ollama, bound
to `ollama_host` and delegating to `commands::ollama` (the unload hold, the
global locality cache, `ollama launch`). A second Ollama must not ride any of
that: `ollama launch` and `identify_local_launch` are the verified **local**
launch that Local models only trusts.

The `ollama_server` adapter: a native adapter over `http_local::request` with
the record's own `Target` (so the owner gate is the runtime's, not Ollama's).
It reuses the **pure** parsers of `ollama_client` / `commands::ollama` (the
`/api/tags` cloud filter, `ps_entries`, capability reading), never their
networked functions.

- `probe`: `/api/version`. Not a strong identity (Lemonade fakes `0.16.1`), only a label.
- `list_models`: `/api/tags`, cloud entries dropped, ids through `model_id_ok`.
- `capabilities`: `/api/show`, plus the loaded window from `/api/ps`.
- `resident`: `/api/ps`.
- `load` / `unload` / `pull` / `delete`: `Unsupported` in v1. Load is a
  candidate later, but whether a `/v1` request reuses a runner loaded through
  `/api/generate` with a different `num_ctx` is to measure. Pulling onto
  someone else's disk or quota stays out.
- `locality`: never `Local` (A.6).
- `endpoints`: `probe_routes`, the same one the generic kind uses.

Agents launch through the runtime drivers (direct wiring, `rt-…` provider id),
never through `ollama launch`. The token is not `ollama`: `id_ok` already
refuses that id, and `EngineInfo.engine == "ollama"` means the implicit one.

### A.4 API key (vLLM `--api-key`)

**Decided: the key and the relay are in v1** (the user's decisions U1 and U7).
What the key does: it keeps other accounts on the shared machine off the GPU.
It does not protect prompts: whoever holds the port receives the key with
them, which is why the owner checks exist.

- The key lives in the OS keychain only (`remote_credentials`' service,
  account `runtime-key:<rt-id>`), never in `settings.json`, an argv, an env
  file, a log, the renderer or the phone API, and it is removed with the
  record. Keys exist for host-bound records only.
- A 401 from the listing maps to `needs_key`, with a key field.
- Tabtivity's own requests (`http_local`) send `Authorization: Bearer`, read
  from the keychain per request.
- **Agents on this computer never see it** (step 1). They get a per-tab
  proxy token and the address of the runtime route in `services::api_proxy`
  (part 1 step 1f): the paths the drivers need, unmetered, streamed, with the
  forward's socket as the only upstream.
- **Agents on the host get the key itself** (step 2), over `SendEnv`, never
  on the remote argv (part 2 decisions 9–10). They can read it; that is the
  stated limit of step 2.
- **On the server, the key belongs in the environment**: the
  `VLLM_API_KEY` variable, not `--api-key …`. A command line is readable by every
  account on the machine through `ps`, which is the group the key is meant to
  keep out. The Add dialog's hint and the help topic say so.

### A.5 Measurement checklist for vLLM (the user runs it on the remote)

Same shape as `docs/context/local_runtimes.md` Phase 0. Every recorded body goes
into `src-tauri/src/services/local_runtime/fixtures/vllm/` with a `README.md`
row naming the request, status and vLLM version. **Scrub before committing**:
host names, user names, `root` paths, `/scratch/...` or `/home/...`, served names
that identify the institution. Add the literals to `.git/info/privacy-denylist`
and run `scripts/privacy-check.sh`.

The answers come before step 1a: they decide the forward's local end (item
15), which CLIs are offered (items 4 and 9), how the key reaches a host tab
(items 16–17) and whether the owner check works on the user's machine (item
13).

Server variants (same model, quiet GPU):
(a) `vllm serve <model> --host 127.0.0.1 --port 8000 --served-model-name m --max-model-len 32768`;
(b) (a) + `--enable-auto-tool-choice --tool-call-parser <parser for the model>`;
(c) (b) with a test key in the `VLLM_API_KEY` environment variable (and once with
`--api-key`, to confirm both guard the same routes);
(d) (a) without `--served-model-name` (default id).

1. `vllm --version`, `GET /version`, `GET /health`, `GET /ping`: status and body.
2. `GET /v1/models` on (a), (d), and with two served names: `id`, `owned_by`,
   `root`, `parent`, `max_model_len`. On (d), does the id pass `model_id_ok`
   (an HF id with `/`, or an absolute path)?
3. `GET /models` (no `/v1`): alias or 404.
4. `POST {}` (JSON) to `/v1/chat/completions`, `/v1/completions`,
   `/v1/responses`, `/v1/messages`, `/v1/messages/count_tokens`, `/infill`,
   `/v1/nope`: status and body (the input to `judge_answer`).
5. `GET` on a POST route (405?), `OPTIONS` (only to confirm it is not used).
6. On (c): unauthenticated `GET /v1/models`, `/health`, `/version`, `/metrics`;
   `POST /v1/messages` with `x-api-key` and with `Authorization: Bearer`.
7. Tools, on (a) and (b): `POST /v1/chat/completions` with one function tool,
   `tool_choice: "auto"`, `max_tokens: 1`; again with `tool_choice` omitted.
8. A probe that generates nothing: the request of item 7 with an invalid
   field (`messages: []` or `max_tokens: 0`). Does the tool-choice refusal
   still come first? If yes, the `vllm` kind gets `tools: Some(false)` for free.
9. One real tool round trip, streamed, over each route that item 4 found:
   chat completions (OpenCode, vibe), `/v1/responses` (Codex), `/v1/messages`
   (Claude Code).
10. A request longer than `max_model_len`: the error shape.
11. Through the forward from this computer: what `http_local` reads when vLLM is
    down but the forward is up (ssh accepts, then the channel open fails, and
    the client probably sees EOF with no status line). This maps to
    `not_running`, not `bad_response`. Also what an agent CLI sees when the
    master dies mid-stream.
12. On the remote: `ss -ltn` for the bind address of `vllm serve` without
    `--host`.
13. On the remote: `awk '$4=="0A"' /proc/net/tcp /proc/net/tcp6` filtered to
    port 8000 (hex `1F40`), and `id -u`: the listener's uid column equals
    the user's (the input to the remote owner check, C/T2). Note whether
    `/proc/net/tcp` is readable on the login node.
14. The decision-7 agent task (`local_runtimes.md` §3) with OpenCode, Codex,
    Claude Code and vibe through the forward.
15. On this computer, with a master open to the machine: `ssh -O forward -L
    <dir>/t.sock:127.0.0.1:8000 <target>`, then `curl --unix-socket
    <dir>/t.sock http://x/v1/models`, then `-O cancel` with the same spec.
    Does the master take a socket path, what mode does the socket get, and is
    the file gone after the cancel? (Part 1 decision 4; a "no" selects the
    TCP fallback.) Also: that the pid `-O check` reports is the master's.
16. `ssh -o SendEnv=LC_X_TEST <target> 'printf %s "${LC_X_TEST:-}"'` with the
    variable set: does the host's sshd accept an `LC_*` name it does not know?
    (Distributions differ: some accept `LC_*`, some only a fixed list.)
17. On the machine: `tmux -V` (the key's tmux hand-over needs 3.0 or newer).
18. On the machine: `id -nu <the server account's uid>` works for an
    ordinary login (the owner refusal names the account).
19. Whether the server accepts more than one key (one per person), so a
    leaked key can be withdrawn without changing everyone's.

Items for a remote Ollama are part of the deferred §A.3 build, not of v1.

### A.6 Locality

A host-bound runtime answers `locality` with
`Known(Locality::NotLocal("other_machine"))` (a new reason code, worded "runs on
<host>"), whatever its kind. It is never `Local`, so the Local models only gate
keeps refusing it (C/T8).

---

## B. UI, strings, phone

All strings go through `src/lib/i18n` (`useT()`; `en.ts` holds every key). New
surfaces get `UntestedTag` pills and rows in `src/lib/untested.ts`. Dialogs and
menus use the shared frames (`add-menu` skill). No new global store:
`src/stores/localRuntimes.ts` grows the host-bound fields, and connection state
comes from `stores/remote/remoteStatus` / `portForwards`.

### B.1 Add runtime: "On a connected machine"

`src/components/models/AddRuntimeDialog.tsx` gets a first choice, **Where**:
*This computer* (today's form, unchanged) or *A connected machine*. The second
shows:

- **Machine**: a `Dropdown` from `remote_runtime_hosts` (part 1 step 1g):
  the hosts of remote projects and the header's Machines entries, one row per
  target. A project host that is not connected is listed disabled with
  "Connect it first" (its project's connect flow is the gesture). A Machines
  entry that is not connected has a **Connect** button: that click opens the
  machine connection (part 1 step 1c) and may ask for the password.
- **Server**: vLLM · Other OpenAI-compatible. Both are `openai_compat`.
- **Port**: pre-filled per server (vLLM 8000, Other: empty) while the user
  has not typed one.
- **On the machine**: fixed text "127.0.0.1 on <host label>".
- **Server account** (optional): for a server another account runs. Normally
  left empty: when the owner check refuses, the status line names the account
  it found and offers to use it.
- **API key** (optional): stored in the keychain on Add; the field never
  shows a stored value.
- **Name**: optional; the default name is "<server> on <host label>", from
  the machine's display label and never the SSH host name.
- A standing line, not a toggle: "Prompts and every file an agent reads are
  sent to <host label>." For vLLM: "Start it with `--host 127.0.0.1`; tools
  need `--enable-auto-tool-choice --tool-call-parser`; give the key as
  `VLLM_API_KEY`, not on the command line."
- **Add** saves the record, opens the forward and lists (one gesture). The
  first forward of a runtime asks once, through the `port_forward`
  confirmation, naming both ends: "this computer → 127.0.0.1:8000 on <host>".
  The record is saved even when the open fails; the status line says why.

Keys (`localRuntime.*`): `where.label`, `where.thisComputer`, `where.connected`,
`host.label`, `host.connectFirst`, `host.connect`, `host.none`,
`host.loopbackOnly`, `server.vllm`, `server.other`, `host.account`,
`host.key`, `host.disclosure`, `host.vllmHint`, `host.defaultName`,
`forward.confirm`.

### B.2 Status of a host-bound runtime

The runtime's tab in the Models view (`RuntimePanel`, `RuntimeManage`) gets a
status line with one state. The codes are part 1 step 1a's `HostInfo.state`,
the only vocabulary; they are checked in this order:

| State | Shown | Action |
|---|---|---|
| `unsupported_os` | "This computer cannot reach a model on another machine yet" | none |
| `host_disconnected` | "<host> is not connected" | **Connect…** (a project host: its project's connect flow; a Machines entry: the machine connection; HPC rules apply) |
| `tunnel_down` | "Not connected to the server on <host>" | **Connect tunnel** (opens the forward; a gesture) |
| `listener_refused` | "Account <name> is listening on port 8000 on <host>; nothing was sent" | **Use this account's server** (stores its uid in the record), Refresh |
| `owner_unknown` | "Cannot read who is listening on port 8000 on <host>; nothing was sent" | Refresh |
| `not_answering` | "Nothing answers on port 8000 on <host>" | Refresh |
| `needs_key` | "The server asks for an API key" | key field |
| `ok` | engine · version · model count · "on <host> · port 8000" | Refresh, **Disconnect**, change or remove the key |

Rows for the forward in the Ports list (`PortForwardList`) are labelled with the
runtime's name, so every open tunnel stays visible in one place. Process,
Install, Update, Download and Delete never show for a host-bound record: Tabtivity
never starts, installs or deletes anything on another machine here, and
`local_runtime::process` / `install` refuse such a record in the backend too.

Keys: `localRuntime.status.unsupportedOs`, `.hostDisconnected`,
`.tunnelDown`, `.listenerRefused`, `.ownerUnknown`, `.notAnswering`,
`.needsKey`, `.onHost`, `localRuntime.connect`, `localRuntime.connectTunnel`,
`localRuntime.disconnect`, `localRuntime.useAccount`;
`localRuntime.why.otherMachine`.

### B.3 Where agents start from

- **the + menu** (`components/tabs/NewTabMenu.tsx`; the user's decisions
  U15 and U16): every saved runtime gets a group with model × agent rows
  (part 1 step B: runtimes on this computer). Once a host-bound runtime has
  listed its models, it gets the same group, titled "<runtime name> ·
  <machine>", from the remembered listing. **Opening the menu never dials a
  machine or opens a forward**; picking a row is the gesture (part 1 step
  1h). Untested row `localRuntime.newTab`. The flow is model first (U18):
  the server's group, a model, then the agent that drives it.
- **"Find models on <machine>"** in the + menu (U17): one row per connected
  machine without a host-bound runtime. The click checks vLLM's port on that
  machine, asks for the key if the server wants one, and lists the models
  (part 1 steps 1g and 1h). The Models view's Add stays for another port.
  Untested row `localRuntime.findOnMachine`.

The other surfaces are unchanged, with one extra state each:

- the header Models dropdown's runtime block (`src/components/layout/LocalModelMenu.tsx`,
  untested row `localRuntime.block`): a host-bound runtime gets its block with a
  machine glyph and the host label. **Opening the dropdown never opens a forward.**
  Without a forward it reads "Not connected" with the **Manage <name>…** door;
- "Open with …" on a model row (`RuntimeOpenWith.tsx`, `lib/agents/runtimeOpen.ts`)
  and the agent rows from `list_local_drivers`: the blocked reasons
  `host_disconnected` and `tunnel_down`, next to `needs_responses_api` and
  the others. In a remote project on the runtime's machine the menu offers
  **On <machine>** first and **On this computer** second (part 2 step 2c);
- an agent tab on a host-bound runtime shows "<model> on <host>" in its hover
  and Chat view header, so where prompts go is always visible. The Chat view
  itself needs nothing: it reads the CLI's own transcript.

Starting a tab opens the forward (the click is the gesture) over a live
connection only. A tab restored at launch opens nothing (part 1 decision 5).

`untested.ts` rows: `localRuntime.newTab` (step B),
`localRuntime.findOnMachine`, `localRuntime.hostAdd`, `localRuntime.hostStatus`,
`localRuntime.hostKey`, `localRuntime.machineConnect`,
`localRuntime.hostBlock`, `localRuntime.hostTab`, `localRuntime.onHost`, and
`localRuntime.vllm` if A.2's kind is built.

### B.4 Phone

**Minimal: nothing new beyond what the existing runtime list already carries.**
`mobile_control::local_models` already sends runtimes as `rt-…` id, name, kind
and state codes, never an address, and the ＋ sheet's `MobileRuntimeLaunch`
starts runtime tabs. A host-bound runtime rides that list:

- state: `running` when the forward is up and answering, else `down`; a blocked
  agent row says `not_running`. No new codes in v1;
- **the phone never opens a forward.** There is no `mobile_control` route for
  forwards (`port_forwards.md` rule 7). A phone start of a tab on a host-bound
  runtime passes only while the desktop already holds its forward; otherwise
  the backend refuses it with `not_running`;
- the phone sees the user's runtime name, not the host name or port. The default
  name uses the host's display label (B.1), which the user chose;
- the phone never connects a machine and never sees or sets a key;
- a host-model tab (step 2) is an ordinary host agent tab to the phone: it is
  listed, attached and resumed, never started there;
- if A.2 adds a kind, add it to `RUNTIME_KINDS` on both sides.

---

## C. Threats

Owners: **S1** = step 1 (forward, relay), **S2** = step 2 (agent on the
remote), **P3** = this part (adapter, UI).

| # | Threat | Mitigation the plan carries | Owner |
|---|---|---|---|
| T1 | **Local squatter.** A fenced agent or another account takes the forward's local end: before it is bound, or after it ends while agent tabs still hold an address. | The forward ends in a Unix socket in a private 0700 folder that no fence mounts (part 1 decision 4): no local port exists to take. Agents hold only the relay's address and a per-tab token; the relay's port stays the app's for the whole run and is bound again at the next start (`api_proxy_port`). Without a forward the relay answers `tunnel_down` and sends nothing anywhere. If step 0 forces the TCP fallback: a port picked per open, held-only-by-the-master checked on every connect. | S1 |
| T2 | **Remote port squatter.** On a shared machine the remote loopback is shared by every account. Another account binds the port while the server is down or restarting and receives prompts, files and the key. | The remote owner check (`remote_owner.rs`): one exchange over the master, the listener rows filtered **on the remote** to the one port, judged by `loopback_owner::pick_in` against the remote `id -u`, root, system uids and the uid the record names. It runs before the forward opens, at every Probe, at every spawn (S2 too), and from the relay after a failed upstream connect and every 60 s under traffic. Unreadable → refuse (U3). **Nobody listening → refuse**: a down server is the squatter's chance. Residual: a swap inside the relay's 60 s (S1), and any swap during a running host tab (S2, no relay there). | S1, S2 (shared helper) |
| T3 | **A tunnel opened without the user seeing it.** | Forwards open only on a gesture: Add, Probe, Connect tunnel, or a tab start the user clicked (`user_started`). Never at app launch (the launch restore pass opens nothing), when the + menu, header dropdown or Models view opens, on a poll, or from the phone. One exception the user chose (U14): a tunnel that was open in this app session, with owners still alive, is reopened when its machine's connection returns, after the owner check. The first forward asks with both ends named; every runtime forward is listed in the Ports list under the runtime's name; the agent tab shows "on <host>". | S1, P3 |
| T4 | **Auto-dial or prompting on connect.** | The forward never dials: `open_via`'s `master_alive` + a live connection + `ControlMaster=no ProxyCommand=false`. A disconnected machine is a state with a **Connect…** button that runs the normal connect gesture. There is no reconnect loop for runtimes, and nothing here may cause a password or VPN prompt unasked (AGENTS.md: auto-connect never prompts). | S1 |
| T5 | **`hpc_hosts` / `careful_hosts`.** Background load on a login node; an unasked reading of other users' data. | On an HPC-tagged host: no standing poll through the forward. The status is read when the runtime's tab opens and on Refresh; the dropdown shows the last reading. The remote owner check reads one port's listener rows only, per gesture or per request under traffic. Tabtivity never starts a server there. Every dial goes through `ssh_common::authorize_dial` as today. S2: a remote agent tab is a tab, which is not gated. | S1, S2, P3 |
| T6 | **Host names and paths leaking** into fixtures, docs, logs or the phone. | The record stores the machine's target key (`user@host:port`) in `settings.json`, which stays in the masked state dir like `projects.json` and `global_machines.json`; it never crosses to the phone, a fixture or an export. Adapters copy named fields only (vLLM `root` never passes). Fixtures are scrubbed, the user's literals go in `.git/info/privacy-denylist`, `scripts/privacy-check.sh` runs before landing, and docs say "the user's remote host". ssh stderr (which can carry the host) stays in the desktop UI; the phone gets codes. | S1, P3 |
| T7 | **Daemon / browser client exposure** (`command_class`). A daemon's loopback is not the browser user's. | Every command that opens or closes a runtime forward, a machine connection or touches a key is `Off(DaemonLoopback)`, like `port_forward_*`. A server has no runtimes (`runtime_for` → `SERVER_REFUSED`), host-bound ones included. Core commands (`list_local_runtimes`, `probe_local_runtime`, `list_runtime_models`) **never open a forward**: they use an existing one or answer `tunnel_down`. Regenerate `src/lib/transport/commandClasses.ts`. | S1 |
| T8 | **"Local models only" and a model on another machine.** Worse, the sibling that exists today (bug B1): a Ports-list forward on local `11434` makes the default `ollama_host` reach the **remote** Ollama. Its listener is this uid's ssh, so the locality check passes and a locked project (and Cut network) would send files off the machine. | Host-bound runtimes stay refused in locked projects (`agent_privacy::runtime_not_allowed`, worded "runs on <host>"); `locality` is `NotLocal("other_machine")`. A runtime forward has no local port at all (T1). **And for every forward** (step A): the Ollama locality gates refuse a loopback listener the registry holds, and on Linux one held by an `ssh` executable (`Refusal::Forwarded`). The second half is a denylist: another forwarder is not caught. | step A, S1 |
| T9 | **Inferring remoteness.** A host-bound record must never read as loopback. | The record carries its host binding explicitly and has no `base_url`. `remote`, the disclosure and the gates read the binding. S2 decides "the tab runs on the runtime's machine" by target-key equality between `ssh_exec::remote_target_of(opts)` and the record's `host`, never by comparing addresses or paths. | S1, S2 |
| T10 | **`ollama_allow_remote_host` bypassed.** The tunnel turns another machine into loopback. | That setting is not this feature's consent. The host-bound Add (machine named, disclosure line) is. A forward's local end is never written into `ollama_host` or a custom endpoint; step A's `Forwarded` refusal backs that up. | S1, P3 |
| T11 | **A cloud model behind the remote server** (a LiteLLM-style proxy on the remote). | `openai_compat` and `vllm` never claim locality; the disclosure names the host, not "your GPU". | P3 |
| T12 | **API key exposure.** | Keychain only (`runtime-key:<rt-id>`); never `settings.json`, argv, an env file, a log, the renderer or the phone; deleted with the record. S1: agents get a proxy token through `api_proxy`, never the key. S2: the key rides `SendEnv` and only its variable name is on the remote argv; the agent on the host can read it (T20). Server side: the key is given as `VLLM_API_KEY`, not on the command line. | P3, S1, S2 |
| T13 | **A remote end that is not loopback** (vLLM on a compute node behind the login node). Plaintext between the nodes, and its owner cannot be judged. | v1: loopback on the connected machine only (U5); the forward's remote end is the literal the owner check chose, so `normalize_remote_host`'s plain names are not reachable for a runtime. | S1 |
| T14 | **Phone** starting a tab or reading a runtime. | No forward route, no machine connection, no key; codes only; a start needs an existing forward (B.4). | P3 |
| T15 | **Model ids from a remote listing** become argv, TOML and paths. | The existing `model_id_ok` / `validate_model_name` allowlist; an id that fails (an absolute path served as the id) is hidden, and the UI hints `--served-model-name`. | P3 (existing) |
| T16 | **Step 2 config on the remote.** Writing Codex's provider block into the user's own remote `~/.codex/config.toml` breaks "Tabtivity never edits another app's paths or config". On the remote, `localhost` may resolve to `::1` (a squatter on the other family). | Host-model tabs get their wiring through env or a Tabtivity-owned home on the remote, never the user's CLI config. The address is the literal the remote owner check judged. | S2 |
| T17 | **Lifetime.** A forward, a machine connection or a key outliving the app, the connection or the record. | `close_all` in `RunEvent::Exit`; the scoped `close_for_master` in `teardown_pooled`; forwards and the key removed with the runtime; the socket file unlinked on cancel. A runtime forward is owned by `runtime:<id>` plus its tabs. A machine connection ends on Disconnect, with the last runtime naming it, with its registry entry, or at quit. | S1 |
| T18 | **A machine connection that dials on its own** (U6, U8). A connection Tabtivity holds for a header Machines entry connects at launch and after a drop when the entry's `auto_connect` is on. | The unattended path exists only for an `auto_connect` entry a runtime names, carries no `user_dial` (so `authorize_dial` refuses an HPC-tagged machine), uses key, agent or a saved password in BatchMode, never raises a password, passphrase or VPN prompt, and keeps the project reconnect's back-off. Every other entry connects on a click only; nothing connects from the phone. | S1 |
| T19 | **The relay as a new door.** An unmetered, streaming route in the app's own process. | The route passes only the listed paths, forwards no query, keeps the proxy's body and socket bounds, takes a 256-bit per-tab token bound to runtime, scope and tab, and has exactly one upstream: the runtime's forward socket. It cannot be pointed at another address. | S1 |
| T20 | **The key on the shared host** (step 2). The agent there is unfenced and must send the key itself. | Stated limit (U7), shown in the help topic. The key never touches the remote argv or a persistent file. A leak is answered on the server (change the key; one key per person if step 0 item 19 allows it). | S2 |
| T21 | **"Find models" as a probe** (U17). A menu row that looks for a server could scan a machine or talk to whoever holds the port. | It runs only on a click, on a connected machine, for one fixed port on the loopback, as one owner check over the existing master. No HTTP request and no key are sent before the owner is accepted; another account's listener is shown by name and used only after the user says so; nothing is saved when nothing is found. The port never comes from the renderer. | S1 |

---

## Questions answered (2026-12-08)

The five questions this part asked are settled in
`docs/remote_runtime_chat_plan.md`: the remote end is the connected machine's
loopback (U5); the key and the relay are in v1 (U1, U7); a model on another
machine never counts as local; an unreadable remote owner refuses (U3).

## Corrections to the brief's facts

- `openai_compat` already reads vLLM's `max_model_len` (`context_of`), so
  vLLM's window works without a new kind.
- `http_local` sends no `Authorization` header: a keyed vLLM cannot be listed
  today, not only launched.
- `local_runtime/ollama.rs` is the implicit Ollama bound to `ollama_host`; it
  cannot serve a second, per-address Ollama.
- `port_forward::pick_local_port` prefers the remote's port number locally;
  `OpenRequest` and the confirmation are keyed by project, while a runtime is
  keyed by host. The Ports list can already forward a remote `11434` onto the
  local default Ollama address (T8).
- A project keeps its pooled connection while it is active, on screen or
  not; only deactivate, stop, remove, disconnect and logout drop it
  (`stores/projects.ts` `dropRemotePool`).
