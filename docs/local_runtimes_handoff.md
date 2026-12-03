# Local runtimes — handoff

Running notes of the build of `docs/local_runtimes_plan.md`. Every agent reads
the rules and the notes of the steps before its own, then appends its section.

## Rules for every agent in this run

- **Where you work:** the worktree `.claude/worktrees/local-runtimes` under
  the repo (branch `local-runtimes`, cut from `develop` at b09a24940; your
  brief has the absolute path). Edit, build and commit only there. The main
  checkout two levels up is other sessions' live work: never edit, stage,
  reset or stash anything in it. Never write an absolute home path into a
  tracked file: the privacy check refuses the commit.
- **Steps are serial.** You are the only agent editing code in the worktree.
  A measuring agent (Phase 0) may run beside you; it writes only under the main
  checkout's `tmp/local-runtimes-phase0/`.
- **Your step only.** Implement the agent step named in your brief, from the
  plan's "Organisation" table. Fixed decisions and the user's decisions (U1–U5)
  are not open: an objection goes under "Flagged for user" here, not into code.
- **AGENTS.md applies** (it is loaded for you). The ones that bite here: never
  start or stop the app; new commands are
  `#[cfg_attr(feature = "desktop", tauri::command)]` with a `command_class` row
  and a regenerated `commandClasses.ts`; no app name in code; every display
  string through i18n (`en.ts` holds every key); new, not-live-verified surfaces
  get an `UntestedTag` and a row in `src/lib/untested.ts`; a store never pairs
  `read_json(..).unwrap_or_default()` with a write; a sync command never does
  network I/O (async over a `*_blocking` body); floating surfaces follow the
  `add-menu` skill; backend tests are cross-OS.
- **Reading source:** use the Read tool, or `rtk proxy rg/sed/cat`. A plain
  `rg`/`cat`/`sed` in Bash goes through a hook that can abridge or rewrite what
  it prints. For lint, trust only `rtk proxy npx eslint …`.
- **Gates:** run them on your **uncommitted** tree (after a commit `gates.sh`
  sees no diff and checks nothing): `scripts/gates-job.sh start`, then
  `scripts/gates-job.sh wait <printed directory> --timeout 550` until it exits
  (3 = still running, call it again; 2 = died, NOT verified). The first cargo
  run in this worktree is a full build. Tests known to flake under load are in
  `terminal::host_pty`, `terminal::pty_child`, `services::voice::session` and
  `services::api::api_proxy` (`at_the_limit…`): rerun such a one alone before
  calling it yours. A red gate in code you did not touch at b09a24940 is
  reported here, not fixed.
- **Commit** green work in the worktree with plain `git add <your paths>` +
  `git commit` (never `-A`; the pre-commit privacy scan must pass; no
  institution or lab hostnames anywhere). One commit per coherent unit is fine.
  End each message with
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Never push, never touch
  `develop`.
- **Docs:** one line per new or reshaped load-bearing file in
  `docs/filemap_backend.md` / `docs/filemap_frontend.md` (grep them, never read
  them whole). Design notes for the subsystem go in
  `docs/context/local_runtimes.md` (Phase 0 creates it; add a short section if
  your step fixes something a later reader would get wrong).
- **Before you stop:** append your section below: commits (sha + subject), what
  you chose where the plan left room, gotchas for the next step, gate result
  with test counts, and "Flagged for user". Commit that too. If you run low on
  context, stop at a green commit and say so here and in your final message.
- **Your final message** to the orchestrator: shas, gate result, flagged items,
  anything the next step must know. Short; raw facts.

## Step order

A1 → A2 → C1 → B → C2 → review of C1+C2 → C3 → D → E → final review.
(B moved after C1 only so Phase 0's recorded JSON is there for its fixtures.)

## Phase 0 — measurements

(filled from `docs/context/local_runtimes.md` once Phase 0 reports)

## A1 — seam + generic kind (backend)

**Commits:** `244c618a8` Local runtimes A1: the runtime seam, the generic
OpenAI-compatible kind and its commands; this handoff note in the commit after it.

**What is there** (`src-tauri/src/services/local_runtime/`, `commands/local_runtime.rs`):

- `mod.rs`: `LocalRuntime` trait with all ten questions (`probe`, `list_models`,
  `capabilities`, `resident`, `load`, `unload`, `pull(model, &mut progress)`,
  `delete`, `locality`, `endpoints`), each `Result<Answer<T>, String>`:
  `Err` = transport/answer failure, `Answer::Unsupported(<reason code>)` = the
  runtime cannot say. `RuntimeKind` (4 kinds), `RuntimeRecord` (validated),
  `runtime_of(kind, &base, listener_uid)` = the one place a kind picks its
  implementation (B swaps the native kinds in there), `runtime_for(id)`
  (reads `settings.json` per call, validates, `SERVER_REFUSED` on a server),
  `runtime_for_in(server, settings, id)` (pure twin for tests),
  `validate_base_url(raw, allow_remote)`, `list_in`, `draft`, `add_at`,
  `remove_at`, `probe`, `model_list`.
- `http_local.rs`: `connect(addr, timeout)` and `send_raw` are now what
  Ollama's `connect_ollama`/`ollama_http_send` call (request bytes, errors and
  Ollama's own parsing unchanged). `request(&Target, …)` is the runtimes' path:
  connect (4 s) → `owner_gate` (`ollama_client::owner_gate_for` with the
  record's `listener_uid`) → bounded read (`MAX_RESPONSE_BYTES` 2 MiB) →
  `parse_response` (status line required, chunked decoded). Own test hook
  `http_local::test_http` (handler gets `addr, method, path, body`).
- `openai_compat.rs`: all four kinds answer through it until B. Reads only
  `<prefix>/v1/models`; ids pass `model_id_ok` (`validate_model_name` on the
  exact string, ≤ 128 bytes), first 200, dupes dropped; endpoints = POST `{}`
  to `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, `/infill`, judged
  by `judge_status` (2xx/400/415/422 present, 404/405/501 absent, else
  unknown); locality/resident/load/unload/pull/delete Unsupported without a
  request.
- `ollama.rs`: `Ollama` delegates to `commands::ollama::models_detailed`,
  `ps_entries`, `unload_blocking`, `delete_blocking` (the last two extracted
  from `stop_ollama_model`/`delete_ollama_model`, same bodies),
  `ollama_client::{ollama_status_read, capabilities_of_at, model_context_length,
  model_is_local_at}`. Load/pull answer `ollama_own_commands`, endpoints
  `ollama_own_launch`. Nothing calls it yet besides its parity test.
- `ollama_client::owner_gate_for(addr, named_uid, trusted_pids) ->
  Result<(), loopback_owner::Refusal>`; `owner_gate` wraps it and, for
  `Refusal::Other`, appends "Ollama's setting is ollama_listener_uid." (the
  neutral `describe` no longer names it).
- `schema::settings::{LocalRuntimeSetting, LocalRuntimeEntry}`;
  `Settings::local_runtimes: Option<Vec<LocalRuntimeEntry>>`. `LocalRuntimeEntry`
  is `#[serde(untagged)] Record | Unreadable(Value)`: an entry of the wrong
  shape is kept as written and never makes `settings.json` unreadable.

**Command contract (for A2).** All `invoke` keys camelCase. Every command
first refuses on a hosted server with `local_runtime_server_refused`.

| Command | Args | Returns (TS, `src/types/index.ts`) | Class |
|---|---|---|---|
| `list_local_runtimes` | — | `LocalRuntimeInfo[]` | core |
| `add_local_runtime` | `kind: LocalRuntimeKind`, `baseUrl: string`, `label?: string \| null`, `listenerUid?: number \| null` | `LocalRuntimeInfo` (fresh `id`, status `ok`) | admin |
| `remove_local_runtime` | `id: string` | `boolean` (was there) | admin |
| `probe_local_runtime` | `id: string` | `LocalRuntimeProbe` | core |
| `probe_local_runtime_url` | `kind`, `baseUrl`, `listenerUid?` | `LocalRuntimeProbe` | admin |
| `list_runtime_models` | `id: string` | `RuntimeModelList` | core |

TS types added: `LocalRuntimeSetting`, `LocalRuntimeKind`, `RuntimeAnswer<T>`
(`{state:"known",value}` / `{state:"unsupported",value:<reason>}`),
`LocalRuntimeInfo` (`id, kind, label, baseUrl, listenerUid, remote, status:
"ok"|"unsupported_kind"|"invalid", problem`), `RuntimeEndpointState`,
`LocalRuntimeProbe` (`engine, endpoints, modelCount`), `RuntimeModel` (`id,
size, contextLength`), `RuntimeModelList` (`models, resident`), and
`Settings.local_runtimes`. No invoke wrappers: A2 adds them.

Error strings are `<code>` or `<code>: <English detail>`; match on the prefix:
`local_runtime_server_refused`, `local_runtime_unknown` (no such id),
`local_runtime_unsupported_kind`, `local_runtime_invalid` (bad saved record /
duplicate id), `local_runtime_invalid_url`, `local_runtime_https_refused`,
`local_runtime_remote_refused` (needs "allow a server on another computer" =
`ollama_allow_remote_host`), `local_runtime_invalid_label` (1–48 chars),
`local_runtime_duplicate` (same kind + address saved), `local_runtime_too_many`
(16), `local_runtime_listener_refused` (owner gate; detail = the neutral
`describe` text), `local_runtime_bad_response` (HTTP status only, never the
server's text), `local_runtime_model_not_listed`, and the bare `not_running`.
Unsupported reason codes (`WHY_*`): `engine_unidentified` (generic server
answered but cannot say what it is — a probe with this answer means "up"),
`no_capability_listing`, `no_residency_api`, `no_load_api`, `no_pull_api`,
`no_delete_api`, `locality_unattested`, `ollama_own_commands`,
`ollama_own_launch`.

**Choices where the plan left room**

- A sixth command, `probe_local_runtime_url` (admin), for the Add dialog's
  Probe button: decision 12 makes a saved-id probe `core` and a typed-URL probe
  `admin`, which one command cannot be.
- `base_url` is the server root plus an optional plain path prefix
  (`http://127.0.0.1:12434/engines` for Docker Model Runner); a trailing `/v1`
  is dropped at validation, routes add `/v1/...`. A port is required (decision
  10); a bare `1234` is refused, `0.0.0.0`/`::` read as loopback as Ollama's do.
- Ids are `rt-` + 10 of `[a-z0-9]` from `getrandom`; at read an id must be
  `rt-` + 4–32 of `[a-z0-9]`, not reserved, not `ollama`. Two entries sharing an
  id are both refused.
- Unsupported reasons are codes, not sentences, so A2 words them through i18n
  (as `needs_tools_unsupported`).
- Ollama `capabilities` with an empty list answers `no_capability_listing`
  (empty = "could not ask" in `model_capabilities`), not `false`s.
- `add_local_runtime` does not dial; Add and Probe are separate steps.

**Gotchas for the next steps**

- `local_runtimes` is **not** protected from `patch_settings`/`save_settings`
  the way `agent_api_custom_endpoints` is (plan decision 2 accepts renderer
  writes and validates at read). See "Flagged for user".
- B: put the native adapters behind `runtime_of`; keep `openai_compat` for
  `OpenAiCompat`. A native `locality` may answer `Local` only per decision 5.
- C1: use `runtime_for(id)` for URL/env/config; never pass a runtime address
  to `ollama_client::*` (decision 5).
- `http_local::test_http` and `ollama_client::test_http` are separate hooks.

**Gates (uncommitted tree before `244c618a8`).** `scripts/gates.sh` stopped
at its first gate: `brand` is red on `services/agent/install_fence/tests.rs`
lines 162–163 (`/app/tabtivity` literals), committed in `77ad3d20f` before
this run — not mine, not fixed. I then ran every remaining gate command it had
selected by hand: `git diff --check` clean; `npm run lint` 0 errors
(31 pre-existing warnings, none in my files); `npm run build` ok; `npx vitest
run --changed` ok; `cargo clippy -p tabtivity -p app-serverd --all-targets -D
warnings`, the `--no-default-features --lib` and `app-serverd` variants: clean;
`cargo test -p tabtivity -p app-serverd`: 6764 passed (lib) + 144 + 41 + 1, 0
failed; `cargo test -p tabtivity --no-default-features --lib --test
server_secrets`: 6554 passed, 1 failed = `terminal::pty_child::…signals_and_open_files_match_the_portable_pty_spawn`
(a known load flake; passes 3/3 alone), `local_runtime` 24/24 in that build.
New tests: 23 in `services::local_runtime` + `a_refusal_is_worded_for_any_server`
+ `local_runtimes_round_trip_with_unknown_kinds_and_odd_entries`.
`npm run backend:stale`: the open window predates the build (expected; nothing
restarted). Not run live.

## A2 — runtime tabs + dropdown blocks

## C1 — carrier, vibe, OpenCode, allowlist

## B — native adapters

## C2 — Claude + Codex

## Review of C1 + C2

## C3 — frontend wiring

## D — install / start / download

## E — phone

## Final review

## Flagged for user

- (A1) `local_runtimes` can be written by `patch_settings`/`save_settings`
  (the renderer and a paired browser), unlike `agent_api_custom_endpoints`,
  which those two strip. Plan decision 2 accepts this and validates at read,
  so a written record is still held to loopback/`http`/owner gate. Stripping
  the key there (as for custom endpoints) would make add/remove the only
  writers; say if you want it.
- (A1) `brand` gate is red at the branch base: `services/agent/install_fence/tests.rs`
  162–163 spell the app name (from `77ad3d20f`). It stops `scripts/gates.sh`
  before any other gate for every later step until fixed.
