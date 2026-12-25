# 10 local models and model runtimes — full threat reanalysis 2026-12-23

HEAD `cdc8abfad`, `develop`. Read-only review; nothing was run live. Paths are under
`src-tauri/src/` unless they start with another folder.

## Coverage

**Files read whole**

- `services/local_runtime/`: `mod.rs`, `http_local.rs`, `process.rs`, `launch.rs`, `tunnel.rs`, `host_spawn.rs`, `remote_owner.rs`, `host_note.rs`, `runtime_key.rs`, `host_bound.rs`, `parallel.rs`, `version.rs`, `install.rs`, `install/omlx.rs`, `install/omlx/trial.rs`, `managed_omlx.rs`, `omlx.rs`, `omlx_models.rs`, `ollama.rs`, `llama_server.rs`, `native.rs`, `lmstudio.rs`, `lemonade.rs`, `openai_compat.rs`
- `services/`: `ollama_local.rs`, `ollama_client.rs`, `ollama_client/source.rs`, `model_allowlist.rs`, `model_queue.rs`, `local_drivers.rs`, `api/api_proxy/runtime_route.rs`, `port_forward/bound_socket.rs`
- `commands/`: `local_runtime.rs`, `local_runtime/managed.rs`, `remote_runtime.rs`, `model_speed.rs`, `ollama/brew_service.rs`, `ollama/desktop_app.rs`, `ollama/hf.rs`
- `src/lib/ollamaStatus.ts`, `src/components/models/ManagedOmlx.tsx`, `src/components/models/OllamaUpgradeButton.tsx`

**Files read in part**

- `commands/ollama.rs` (all but about 3120–3255 and the tail of its tests), `services/model_speed.rs` (all but tests), `services/loopback_owner.rs` (all but tests), `services/port_forward.rs` (135–345, 940–1120), `src-tauri/src-core/src/services/text_completion.rs` (transport), `services/mobile_control/local_models.rs` (all but most tests), `services/local_lane/policy.rs` (1–80), `services/agent/agent_fence.rs` (1080–1290, 2040–2090), `lib.rs` (exit teardown), `docs/context/local_runtimes.md` (188–265, 330–508)
- The model, runtime and gap rows of `docs/threat_model.md`

**Not read, and why**

- The rest of `src/components/models/*`: only searched (install calls, links, raw HTML, key fields). The backend decides everything they send.
- `services/install_fence.rs`, `agent_fence/seatbelt_hidden.rs`: other reviewers' areas. I relied on their call contract.
- Test files, and `docs/context/local_runtimes.md` from line 546 (old measurements).

**Synthetic checks run:** none. The conclusions come from reading the code. The behaviour of Ollama and of the runtime binaries was not exercised.

## What the app starts, and who can reach it

| Server | Address | Authentication | Who else can reach it |
|---|---|---|---|
| `ollama serve` (or the system service) | configured loopback, default `127.0.0.1:11434` | none, Ollama has none | every local account, every fenced agent with a network (F10-1) |
| `llama-server` | `127.0.0.1:<saved port>` | fresh 32-byte key per start, environment only | same peers, but refused without the key |
| `lemond` | `127.0.0.1:<saved port>`, plus a WebSocket port and one child port per model | API key and a separate admin key that nobody is given | same; whether its child gets a key is not measured |
| `lms server` | `127.0.0.1:<saved port>` | none (recorded, gap 163) | every local account and fenced agent |
| managed oMLX (macOS) | prebound loopback socket | fresh key per run | refused without the key |
| server on a connected machine | private Unix socket, folder 0700 | key added by the relay per request; the tab holds a runtime-bound token | processes of your own uid outside a fence |

Nothing in this area is started on a LAN address.

## New findings

### F10-1 Any fenced agent, and on a server any account, can change or delete the shared Ollama models — severity: medium — tier 3 — confidence: confirmed for delete and pull, plausible for replacing a model — platforms: Linux, macOS, Windows (desktop); Linux (server)

- **What an attacker does.** An injected agent in one project sends HTTP requests to `127.0.0.1:11434`. It can delete every installed model, or start pulls until the disk is full. It can also re-create a model under a name you use, with its own system prompt and template. Every later user of that name then runs the changed model: mail summaries and classification, completion, the assistant, and local agent tabs of other projects.
- **Path.**
  1. A normal agent fence keeps the host's network. `--unshare-net` is added only by `insert_local_lane` (`services/agent/agent_fence.rs:1883`), and only for a cut-network project (`:2067-2076`). Threat-model line 671 records the shared network.
  2. Ollama takes management requests without any credential. The app's own calls show it: `DELETE /api/delete` at `commands/ollama.rs:724` and `:1598`, `POST /api/pull` at `:996`, all sent with no key.
  3. Consumers go by name. Mail asks `model_is_local_at` (`services/mail/mail_ai.rs:221`), which checks that the model is listed and not remote. No consumer compares the digest with the one you chose.
- **Why the existing defences do not stop it.** The loopback owner check protects the app from a false Ollama, not Ollama from an agent. The route allowlist that refuses `pull`, `push`, `create`, `copy`, `delete` and `blobs` (`services/local_lane/policy.rs:49-75`) serves cut-network tabs only. On a server the command class `admin` and `model_allowlist` guard the daemon's requests, not a user's shell.
- **Impact.** Loss of downloaded models, a full disk, and influence that crosses from one project's fence into others and into mail processing. No direct code execution: consumers keep their own limits. For runtimes the same exposure was gap 163 (medium, fixed with a key).
- **What is recorded already.** `docs/server.md:200` lists "a user's own shell reaches the shared Ollama past the allowlist". Threat-model line 772 calls that "model use, not admin", which is wrong. `docs/context/local_runtimes.md` mentions "Ollama's open API" in passing. I found no gap for it.
- **Not read or run.** That `/api/create` replaces an existing name is known Ollama behaviour, not checked here.
- **Suggested fix.** First correct line 772 and record the gap. Then:
  - Desktop: remember the digest of each model given a role, and stop with a question when it changes. `services/ollama_client.rs:687-694` already reads the digest.
  - Server: put the shared Ollama behind a socket or port only the daemons can use, and reuse the `OLLAMA_ROUTES` allowlist in front of it.

### F10-2 A model endpoint can grow the app's memory without limit through one endless line — severity: low — tier 4 — confidence: confirmed — platforms: all

- **What an attacker does.** A hostile model endpoint answers a model download or a speed test and never sends a line end. The app keeps appending to one string until memory runs out and the whole app is killed.
- **Path.**
  - Ollama pull: `commands/ollama.rs:965` → `pull_blocking` → unlimited `read_line` for the status line (`:1027`), for each header, with no limit on their number (`:1037`), and for each progress line (`:1060`).
  - Runtime streams: `open_lines_with` → `Chunked::read`, whose chunk-size line uses an unlimited `read_line` (`services/local_runtime/http_local.rs:338`). Callers: the llama.cpp download events and the speed test (`services/model_speed.rs:371`).
- **Who can be that endpoint.** A model server on a compromised connected machine; an Ollama address on another machine that you allowed; off Linux, any local process that takes the port while the server is down.
- **Why the existing defences do not stop it.** `Lines::next_line` and `head_line` are limited to 64 KiB, but the chunk decoder sits below them. The read timeout starts again with every byte received.
- **Impact.** The whole app ends, live tabs included.
- **Suggested fix.** Use the existing `TakeLine::head_line` in `Chunked::read`, and in `pull_blocking` together with the 64-header limit `open_lines_with` already has. Treat an over-long line as `BAD_RESPONSE`.

### F10-3 A crafted chunk size makes the runtime client panic — severity: low — tier 2 — confidence: confirmed by reading — platforms: all

- **What an attacker does.** The same endpoint answers any ordinary request, such as a model list, with the chunk size `ffffffffffffffff`.
- **Path.** `request` → `parse_response` → `dechunk` (`services/local_runtime/http_local.rs:417-433`). `size + 2` wraps to 1 in a release build, so the length test passes and `rest[size..size + 2]` panics. A build with overflow checks panics at the addition.
- **Why the existing defences do not stop it.** The 16 MiB chunk limit exists only in `Chunked::read`, not in this second decoder.
- **Impact.** Small. The profiles do not abort on panic, and every caller I followed runs on a blocking worker, so one call fails. It repeats on each status read.
- **Suggested fix.** Use `size.checked_add(2)?`, or the same 16 MiB limit as `Chunked`.

### F10-4 Model names reported by Ollama enter OpenCode's inline config unchecked — severity: low — tier 3 — confidence: plausible — platforms: all

- **What an attacker does.** A hostile Ollama endpoint reports a loaded model named `{file:…}` or `{env:…}`. OpenCode expands such markers in its config text.
- **Path.** `/api/ps` → `loaded_models` (`services/local_drivers.rs:1014-1029`), which takes any string → `opencode_ollama_config` (`:1053-1108`), which writes it as key, name and whitelist entry → `OPENCODE_CONFIG_CONTENT`.
- **Step not checked.** Whether OpenCode expands markers in object keys and names. The app itself relies on `{env:…}` in this config for the key.
- **Why the existing defences do not stop it.** The requested model is checked, the reported ones are not. The runtime path does refuse bad names (`opencode_runtime_config` returns nothing).
- **Impact.** OpenCode tabs may fail to start, or a file or variable the fenced tab can read ends up in a model name. The endpoint already steers that agent, so the gain is small.
- **Suggested fix.** Filter `loaded_models` through the name check used for the requested model.

## Status of recorded gaps in this area

| Gap | Recorded status | Status now | Evidence (file:line) |
|---|---|---|---|
| 162 | fixed 12-11 | holds on Linux; macOS and Windows still trust the address, as recorded | `services/loopback_owner.rs` `check_connected`; used at `http_local.rs:96-122`, `ollama_client.rs:262-272`, `commands/ollama.rs:989` |
| 163 | fixed 12-11 | holds for llama.cpp and Lemonade; LM Studio has no key, as recorded | `process.rs:424-496`; `tmux_local.rs:473` |
| 169 | low, open | still open; its text is stale: Lemonade's cache is now in the runtime's own folder, not `~/.cache/lemonade` | `process.rs` `plan`; `docs/context/local_runtimes.md`, "Start argv" |
| 170 | low, open | still open | `launch.rs:592-612` (`Pick::Nobody => first`) |
| 174 | low, open | still open | `omlx.rs` `vet_for_tab` lets "not running" pass; `launch.rs:624` |
| 175 | fixed 12-22 on paper | the runtime socket folder is inside the denied ssh control folder; the profile itself is another reviewer's | `tunnel.rs`, `port_forward.rs:202-233` |
| 176 | fixed 12-22 | holds in code; no Mac run. The short window between connect and write stays, as recorded. Windows has no tunnel (`unsupported_os`) | `port_forward.rs:202-233`, `:1025`; `bound_socket.rs`; `http_local.rs:536-551`; `tunnel.rs:312-323`; `runtime_route.rs` (`socket.intact()` before the dial) |
| 179 | low, open | still open | `commands/ollama.rs:4027-4039` judges, the queue waits, then the same address is dialled, also on the retry |
| 180 | low, open | still open | `host_spawn.rs`: owner check at spawn, restore and reattach only |
| 164, 165, 167, 168, 171–173, 177, 178, 181–183 | — | not judged: their code is in other reviewers' areas | — |

## Threat-model rows that are stale, false or missing

- **Line 772 (Shared Ollama): false.** "Only the admin pulls, deletes, loads, stops or starts models" holds for the app's commands only. The residual "model use, not admin" is wrong: a shell can also delete, pull and create (F10-1).
- **Line 671 (fenced agent on Linux): incomplete.** It names the shared network but not that Ollama's management routes are open to the agent.
- **Line 724 (start a runtime): self-contradicting.** Its opening still says "with no API key"; the correction comes only at the end.
- **Gap 169's row: stale path**, see above.
- **Missing: managed oMLX** (`fcc3c3c58`). No row covers installing, starting or downloading models with it. Line 723 names three runtimes only and says macOS has no install for llama.cpp and Lemonade. What the code does: digest-pinned disk image, signature requirement and Gatekeeper check, install and version probe in a fence, server unfenced on the host with a fresh key, outbound network not denied.
- **Line 722 (Install / Upgrade Ollama): correct**, but it does not mention the upgrade and restart choices of `6345ca6b7` (`systemctl`, `launchctl kickstart`, `snap restart`, or ending the process by exact name).

## Invariants checked

| Invariant | Result |
|---|---|
| Tabtivity never edits another app's paths or config | **Broken in unused code.** `ensure_vibe_ollama_model` (`commands/ollama.rs:4340`) appends to your own Vibe `config.toml`. It is registered (`lib.rs:2165`) and class `core`, but no frontend code calls it. Remove it. |
| Installers run only through `install_fence`, fail closed | Holds for llama.cpp, LM Studio, Lemonade and oMLX. Ollama is the recorded exception: it needs root. |
| Never `pkexec` what cannot succeed silently on an unattended path | Holds. `pkexec rm` runs only from a Delete click on listed `*-partial*` files (`commands/ollama.rs:577-665`). The unattended start uses `--no-ask-password` (`:2585`). |
| Keys never on argv or in a written file | Holds: environment slots, `SECRET_ENV`, keychain for saved keys. |
| Local models only projects fail closed | Runtime tabs are refused and the lane narrows routes and models. |
| Raw paths, commands and addresses never reach the phone | Holds in `local_models.rs`: checked names and fixed codes only; no pull or delete. |
| Nothing outlives a clean quit | Holds for `ollama serve`, the runtimes and managed oMLX (`lib.rs:2512-2518`). Exception: the headless Ollama installer, see below. |
| Exec and removal commands are async over blocking bodies | Holds in the files read. |

## Hardening notes (not vulnerabilities)

- **No total time limit on a slow stream.** The speed test (`model_speed.rs:371-381`) waits up to its idle limit per line and never stops after its token limit. A slow endpoint holds the one test slot and the endpoint's queue turn. Give it a total limit, as the llama.cpp download has.
- **Headless Ollama installer** (`commands/ollama.rs:134-230`): no time limit, unlimited line length, all output kept in memory, and the child is not ended at quit. `install.rs:456-487` also has no overall time limit.
- **`run_bounded`** (`process.rs:622-657`) can wait past its limit: it joins the output readers, and a grandchild that keeps the pipe open blocks them.
- **Plain writes into Vibe homes** (`launch.rs:100-118`, `commands/ollama.rs:4218`, `services/agent/agent_privacy.rs:704`) follow links. The fence mounts these files read-only, so an agent cannot plant one there now. Using `services::home_io`, as their siblings do, removes the dependence on that.
- **LM Studio's install script is not pinned** and can write the whole runtime folder, including the binaries of the other runtimes that later start on the host. Recorded in line 723; a separate folder per runtime would close it.
- **Sums of numbers from an endpoint** (`model_speed.rs:197`, the token count in `sse_event`, the layer sizes in `ollama_registry_details`) can overflow and panic in builds with overflow checks. Use saturating addition.
- **Sound as read:** the tunnel relay's exact method and path list; name checks for pulls and deletes in runtimes; registry and Hugging Face reads (HTTPS, size limits); the service drop-in commands (fixed values, quoted path); the upgrade command choice in `source.rs`; the completion transport (no proxy, no redirect, limited size and time).

## Second pass

Same tree (`cdc8abfad`). Result: one new finding (F10-5, medium), F10-4 decided and raised, no way past the lane's route list, installs traced end to end, nothing found in the Models window.

### What was read, and what was run

- **Read whole:** `services/local_lane/{mod,policy,http,server,relay,tabs_socket}.rs`; `local_runtime/install.rs`; `install/omlx.rs`; `services/ollama_client/source.rs`; `ollama_client.rs` 300–1010; `commands/ollama.rs` 3110–3260 (prompt text for completions, pure functions); `docs/context/local_runtimes.md` from line 546; every component in `src/components/models/`.
- **By names only:** the tests in `commands/ollama.rs` (4775–5046) and `local_lane/tests.rs`.
- **Checks run.** The first pass says none; that no longer holds:
  - `work/10/sub/oc.mjs`: a copy of OpenCode's marker replacement, fed hostile names, with files and variables stubbed.
  - Static reading of two installed binaries, Ollama 0.40.25 and OpenCode. Neither was started.
  - **One request that broke the brief:** a `GET /api/version` to the Ollama already running on this machine, to learn its version. It changed nothing and was not repeated.

### F10-5 An agent in a cut-network project can still reach the internet through Ollama's own web search — severity: medium — tier 3 — confidence: code path confirmed by disassembly, not run — platforms: Linux (cut network is Linux only)

- **What an attacker does.** An agent in a Local models only project sends `POST /v1/messages` with a local model and a tool of type `web_search_…`, or `POST /v1/responses` with a web search tool. Its prompt makes the model search for project text. Ollama runs outside the fence and sends that search to `https://ollama.com/api/web_search`. The results come back into the tab.
- **Path.**
  - `ollama_route` allows both routes (`services/local_lane/policy.rs:60`, `:73`). `models_named` (`:166-198`) reads only the model keys, so `server.rs` forwards the `tools` list unread.
  - In Ollama 0.40.25, `AnthropicMessagesMiddleware` tests for the tool. For a cloud model it first checks the cloud status; for a local model it goes straight to the search writer. `runWebSearchLoop` then calls `anthropic.WebSearch`, which checks only `OLLAMA_NO_CLOUD`. `ResponsesMiddleware` does the same through `openai.HasWebSearchTool`.
- **Why the existing defences do not stop it.** The lane refuses `/api/web_search` as a path (its test at `local_lane/tests.rs:260` says so) and refuses cloud models, but the search is a tool inside an allowed request. The app sets `OLLAMA_NO_CLOUD` nowhere.
- **Impact.** Breaks the promise in `docs/context/local_models_only.md:8` that the app's relay is the only way out. Text leaves for ollama.com, and web text, which may carry instructions, comes in. Bounded: the only recipient is ollama.com and whoever serves its search; the attacker does not pick the host.
- **It may happen with no attacker.** The project's own measurements record that Codex sends a `web_search` tool on every request (`docs/context/local_runtimes.md`, section 3.1), and only the assistant chat's launch sets Codex's `web_search`. Claude Code's WebSearch tool may do the same. Neither was run against Ollama.
- **Not checked.** A live request, and whether ollama.com answers without a sign-in. The search text is sent either way.
- **Suggested fix.** In `policy.rs`, beside `models_named`, handle web search tool types on `/v1/messages` and `/v1/responses`, and `web_search_options` on `/v1/chat/completions`, with the same rule for repeated and differently cased keys. For Codex, drop the tool or set `web_search` to disabled at launch: refusing outright could break every Codex request. As a second layer, set `OLLAMA_NO_CLOUD=1` on an `ollama serve` the app starts; it cannot cover a server the app did not start.

### F10-4 decided: real. Now medium on macOS and Windows for the assistant chat, low elsewhere

Marker replacement and loss of the config are **confirmed** on the copied algorithm. What the assistant does afterwards is **plausible**.

- **Path.** `/api/ps` → `loaded_models` (`services/local_drivers.rs:1014-1029`) → `opencode_ollama_config` (`:1053-1108`), where the name becomes an object key, a `name` and a whitelist entry → `OPENCODE_CONFIG_CONTENT`. The assistant takes the same text through `opencode_assistant_provider` (`:1126`) and `opencode_inline_config` (`services/agent/assistant.rs:474`).
- **Which characters survive.** All of them. JSON escaping changes `"`, `\` and control characters. `{`, `}`, `:`, `/`, `~` and `$` pass unchanged.

| Name reported | Effect |
|---|---|
| contains `"`, `\`, `]`, `}` or a newline | none: stays inside its string |
| `{env:NAME}` | replaced by that variable's value, in all three places |
| `{file:path}` | replaced by that file's content, in all three places |
| unclosed `x{env:` or `{file:` | swallows text up to the next `}`; the whole inline config is then invalid and OpenCode drops it |

- **What that changes.**
  - A file or variable the fenced process can read can become a model name. It reaches the endpoint only if that model is listed or used.
  - Losing the config matters most in the assistant chat. That config is the only place that turns OpenCode's built-in tools off, so the shell and file tools would come back, inside the chat's fence, whose home holds the shared logins.
  - I found no way to insert a chosen new key.
- **Precondition.** A hostile endpoint: an allowed remote Ollama, or on macOS and Windows a process that takes the port while Ollama is down. On Linux the owner check stops the second case. That a real Ollama refuses such names was not checked.
- **Step not checked.** Whether OpenCode still finds a model and answers once the config is dropped. A comment near `local_drivers.rs:1038` says OpenCode 2 finds Ollama's models by itself.
- **Suggested fix.** Keep only names that pass `model_name_ok` (`local_drivers.rs:945`) in `loaded_models`, and check `requested` the same way.

### Can a request get past the cut-network route list? No

| Attempt | Result |
|---|---|
| Path encoding, `//`, dot segments, trailing slash, absolute address | refused; matching is exact with no decoding, and the fixed route text is what goes upstream |
| Query string | dropped |
| Other or lower-case method | refused; each route has its own list |
| Chunked or compressed body, `Upgrade`, folded headers, bare CR or LF, differing lengths | refused in `http.rs` `parse_head` |
| Second request on one connection | refused, or judged as part of the one JSON body, which refuses trailing data; the upstream request is rebuilt with a new length and `Connection: close` |
| Repeated or other-case `model` key, cloud model | refused |
| A tool inside an allowed request | **passes: F10-5** |

Hardening: one lane accepts 32 connections with 32 MiB bodies each, so about 1 GiB of memory.

### Installs, end to end

| Item | Source | Check | Where it runs |
|---|---|---|---|
| llama.cpp b12952 (Linux x64) | GitHub release, `ggml-org/llama.cpp` | SHA-256 in the code, before unpacking | install fence; the server then runs unfenced on the host |
| Lemonade 2026.49.0 (Linux x64) | GitHub release, `lemonade-sdk/lemonade` | SHA-256 in the code | same; later fetches its own `llama-server` unpinned (gap 169) |
| LM Studio | `https://lmstudio.ai/install.sh`, piped to `bash` | HTTPS only in the app; the script checks its own download | install fence, in the folder shared with the other runtimes; then the host |
| oMLX 0.8.8 (macOS arm64) | GitHub release, `jundot/omlx` | SHA-256, signature requirement, Gatekeeper; signature again at start | install fence with only a fresh folder; server on the host |
| Test model for oMLX | Hugging Face, fixed revision | names, sizes, digests; again at start | disposable install fence |
| Ollama install and upgrade | `https://ollama.com/install.sh` piped to `sh`; or winget, brew, snap, scoop, choco | HTTPS or the package manager only | **host, unfenced**; root through `sudo`, or an elevated shell for choco |

- **Elevated rights:** only Ollama's install, upgrade and service settings. No other runtime uses `sudo` or `pkexec`.
- **What can be swapped between download and run:**
  - A fenced agent: nothing. No agent fence sees the runtime folder.
  - Another local account: nothing. It cannot write the state folder.
  - LM Studio's unpinned script: the archive or the finished binaries of llama.cpp and Lemonade. Install locks are per kind, and no digest of the installed binary is kept. Known, line 723. A folder per runtime closes it.
  - An unfenced process of your own account: anything. Out of scope.

### The Models window (`src/components/models/`)

No finding. It sends ids, numbers, typed addresses, typed model names and keys as arguments to backend commands. Everything a server returns is drawn as text or a tooltip; no raw HTML and no links. Keys and passwords use password fields and never show a stored value. The commands it opens in a terminal tab (Ollama upgrade, integrated-GPU fix) are built by the backend, not from a server's answer.

### Corrections to the first pass

- **F10-4:** severity and confidence as above.
- **F10-1:** its remark that the lane blocks Ollama's management routes stands, but the lane is not a full seal (F10-5).
- **F10-3:** the fix can copy `dechunk` in `services/local_lane/http.rs:120`, which uses checked addition and a cap.
- **Missing threat-model row:** Ollama's server-side web search.
